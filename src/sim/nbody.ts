import {
  getShipBlueprint,
  HELIOS_CARRIER,
  KESTREL_CORVETTE,
  type ShipBlueprint,
  SPECTER_DRONE,
  VANGUARD_CRUISER,
} from '../data/shipSchema.ts';
import { getForwardAlignmentErrorRad, getShipForwardWorld, stepShipAttitude } from './attitude.ts';
import { stepShipThermal } from './thermal.ts';
import {
  type ClosestApproachInfo,
  type Faction,
  type GravityBody,
  type HardpointRuntimeState,
  type ManeuverPlan,
  type ManeuverPrediction,
  type OrbitalElements,
  PHYSICAL_CONSTANTS,
  type ProjectileState,
  type Quat,
  type ScenarioId,
  type ShipState,
  type SimulationState,
  type TacticalLogEntry,
  type TrajectorySample,
  type Vec3,
} from './types.ts';
import {
  addScaledVec3,
  addVec3,
  clamp,
  cloneQuat,
  cloneVec3,
  computeOrbitalRTNFrame,
  crossVec3,
  distanceVec3,
  dotVec3,
  lengthVec3,
  normalizeVec3,
  quatFromUnitVectors,
  scaleVec3,
  subVec3,
} from './vec3.ts';

const MAX_VERLET_SUBSTEP_SEC = 0.5;
const MAX_SUBSTEPS_PER_TICK = 2500;
const MAX_PREDICT_SUBSTEP_SEC = 8.0;
const SOFTENING_SQ_M2 = 1.0; // Prevents division by zero at r = 0
const BURN_ALIGNMENT_TOL_RAD = (5.0 * Math.PI) / 180;
const MAX_LOG_ENTRIES = 24;

export function pushTacticalLog(
  state: SimulationState,
  category: TacticalLogEntry['category'],
  text: string
): void {
  state.tacticalLog.push({
    id: state.nextEntitySeq++,
    simTimeSec: state.simTimeSec,
    category,
    text,
  });
  if (state.tacticalLog.length > MAX_LOG_ENTRIES) {
    state.tacticalLog.splice(0, state.tacticalLog.length - MAX_LOG_ENTRIES);
  }
}

export function buildInitialHardpoints(
  blueprint: ShipBlueprint
): Record<string, HardpointRuntimeState> {
  const map: Record<string, HardpointRuntimeState> = {};
  for (const hp of blueprint.hardpoints) {
    let maxAmmo = 0;
    if (hp.kind === 'railgun') {
      maxAmmo = blueprint.weapons.railgun?.ammoPerMount ?? 0;
    } else if (hp.kind === 'pdc') {
      maxAmmo = blueprint.weapons.pdc?.ammoPerMount ?? 0;
    } else if (hp.kind === 'vls') {
      maxAmmo = blueprint.weapons.torpedo?.cellsPerBank ?? 0;
    }
    map[hp.id] = {
      id: hp.id,
      cooldownSec: 0,
      ammo: maxAmmo,
      maxAmmo,
      aimWorldDir: null,
      firing: false,
    };
  }
  return map;
}

export interface CreateShipOptions {
  id: string;
  name: string;
  blueprint: ShipBlueprint;
  faction: Faction;
  position: Vec3;
  velocity: Vec3;
  orientation: Quat;
  coreTempK?: number;
  radiatorDeployed?: number;
  radiatorTarget?: number;
  targetShipId?: string | null;
  parentCarrierId?: string;
}

export function createShipState(opts: CreateShipOptions): ShipState {
  const rcsThrustMask: Record<string, number> = {};
  let dockCount = 0;
  for (const hp of opts.blueprint.hardpoints) {
    if (hp.kind === 'rcs') rcsThrustMask[hp.id] = 0;
    if (hp.kind === 'dock') dockCount++;
  }
  // Only carriers (multiple dock bays) hold parasite drones; Specter has 1 dorsal collar `hp_dock_01`
  const dockedBays = dockCount > 1 ? Array.from({ length: dockCount }, () => true) : [];

  return {
    id: opts.id,
    name: opts.name,
    blueprintId: opts.blueprint.id,
    faction: opts.faction,
    destroyed: false,
    position: cloneVec3(opts.position),
    velocity: cloneVec3(opts.velocity),
    acceleration: { x: 0, y: 0, z: 0 },
    orientation: cloneQuat(opts.orientation),
    angularVelocity: { x: 0, y: 0, z: 0 },
    attitudeMode: 'manual',
    targetShipId: opts.targetShipId ?? null,
    dryMassKg: opts.blueprint.dryMassKg,
    propellantMassKg: opts.blueprint.propulsion.propellantCapacityKg,
    throttle: 0,
    manualThrottle: 0,
    rcsThrustMask,
    coreTempK: opts.coreTempK ?? 340,
    radiatorDeployed: opts.radiatorDeployed ?? 1.0,
    radiatorTarget: opts.radiatorTarget ?? opts.radiatorDeployed ?? 1.0,
    thermalThrottled: false,
    armorIntegrity: { nose: 1, flank: 1, aft: 1 },
    hullIntegrity: 1,
    maneuver: null,
    autoPdEnabled: true,
    laserFireActive: false,
    hardpoints: buildInitialHardpoints(opts.blueprint),
    dockedBays,
    parentCarrierId: opts.parentCarrierId,
  };
}

/**
 * Computes Augmented Proportional Navigation (APN) homing thrust acceleration for an armed torpedo.
 */
function computeTorpedoGuidanceAccel(
  proj: ProjectileState,
  ships: readonly ShipState[],
  dtSec: number
): Vec3 {
  if (proj.kind !== 'torpedo' || !proj.armed || proj.fuelDvRemainingMps <= 0.1) {
    return { x: 0, y: 0, z: 0 };
  }
  const target = proj.targetShipId
    ? ships.find((s) => s.id === proj.targetShipId && !s.destroyed)
    : undefined;

  let thrustDir: Vec3;
  if (target) {
    const rRel = subVec3(target.position, proj.position);
    const vRel = subVec3(target.velocity, proj.velocity);
    const dist = lengthVec3(rRel);
    if (dist > 1) {
      const los = scaleVec3(rRel, 1 / dist);
      // Closing velocity along LOS
      const closing = -dotVec3(vRel, los);
      // Line-of-sight angular rate vector: omega_los = (r x v) / r^2
      const omegaLos = scaleVec3(crossVec3(rRel, vRel), 1 / (dist * dist));
      // Lateral proportional navigation command perpendicular to LOS
      const navGain = 4.2;
      const latAccel = scaleVec3(crossVec3(omegaLos, los), navGain * Math.max(closing, 140));
      // Combine pure intercept pursuit + lateral zero-effort-miss steering
      const pursuitAccel = scaleVec3(los, proj.thrustMps2);
      const combined = addVec3(pursuitAccel, latAccel);
      thrustDir = normalizeVec3(combined, los);
    } else {
      thrustDir = normalizeVec3(proj.velocity, { x: 0, y: 0, z: -1 });
    }
  } else {
    thrustDir = normalizeVec3(proj.velocity, { x: 0, y: 0, z: -1 });
  }

  const dvStep = Math.min(proj.thrustMps2 * dtSec, proj.fuelDvRemainingMps);
  const actualAccel = dtSec > 1e-9 ? dvStep / dtSec : 0;
  return scaleVec3(thrustDir, actualAccel);
}

function computeAccelerations(
  bodies: GravityBody[],
  ships: ShipState[],
  projectiles: ProjectileState[] = [],
  shipThrustAccels?: Vec3[],
  projThrustAccels?: Vec3[]
): void {
  for (let i = 0; i < bodies.length; i++) {
    bodies[i].acceleration.x = 0;
    bodies[i].acceleration.y = 0;
    bodies[i].acceleration.z = 0;
  }

  // Mutual N-body gravity between massive bodies
  for (let i = 0; i < bodies.length; i++) {
    const bi = bodies[i];
    for (let j = i + 1; j < bodies.length; j++) {
      const bj = bodies[j];
      const dx = bj.position.x - bi.position.x;
      const dy = bj.position.y - bi.position.y;
      const dz = bj.position.z - bi.position.z;
      const r2 = dx * dx + dy * dy + dz * dz + SOFTENING_SQ_M2;
      const invR3 = 1.0 / (r2 * Math.sqrt(r2));

      const aiScale = bj.mu * invR3;
      const ajScale = bi.mu * invR3;

      bi.acceleration.x += dx * aiScale;
      bi.acceleration.y += dy * aiScale;
      bi.acceleration.z += dz * aiScale;

      bj.acceleration.x -= dx * ajScale;
      bj.acceleration.y -= dy * ajScale;
      bj.acceleration.z -= dz * ajScale;
    }
  }

  // N-body gravity + finite propulsion thrust acting on ships
  for (let s = 0; s < ships.length; s++) {
    const ship = ships[s];
    let ax = shipThrustAccels ? shipThrustAccels[s].x : 0;
    let ay = shipThrustAccels ? shipThrustAccels[s].y : 0;
    let az = shipThrustAccels ? shipThrustAccels[s].z : 0;
    for (let b = 0; b < bodies.length; b++) {
      const body = bodies[b];
      const dx = body.position.x - ship.position.x;
      const dy = body.position.y - ship.position.y;
      const dz = body.position.z - ship.position.z;
      const r2 = dx * dx + dy * dy + dz * dz + SOFTENING_SQ_M2;
      const invR3 = 1.0 / (r2 * Math.sqrt(r2));
      const scale = body.mu * invR3;
      ax += dx * scale;
      ay += dy * scale;
      az += dz * scale;
    }
    ship.acceleration.x = ax;
    ship.acceleration.y = ay;
    ship.acceleration.z = az;
  }

  // N-body gravity + torpedo propulsion acting on projectiles
  for (let p = 0; p < projectiles.length; p++) {
    const proj = projectiles[p];
    let ax = projThrustAccels ? projThrustAccels[p].x : 0;
    let ay = projThrustAccels ? projThrustAccels[p].y : 0;
    let az = projThrustAccels ? projThrustAccels[p].z : 0;
    for (let b = 0; b < bodies.length; b++) {
      const body = bodies[b];
      const dx = body.position.x - proj.position.x;
      const dy = body.position.y - proj.position.y;
      const dz = body.position.z - proj.position.z;
      const r2 = dx * dx + dy * dy + dz * dz + SOFTENING_SQ_M2;
      const invR3 = 1.0 / (r2 * Math.sqrt(r2));
      const scale = body.mu * invR3;
      ax += dx * scale;
      ay += dy * scale;
      az += dz * scale;
    }
    proj.acceleration.x = ax;
    proj.acceleration.y = ay;
    proj.acceleration.z = az;
  }
}

/**
 * Computes each ship's active thrust acceleration for this substep (either executing a ManeuverPlan
 * or responding to manual throttle) and consumes real Tsiolkovsky propellant mass.
 */
function prepareShipThrustStep(
  state: SimulationState,
  dt: number
): Vec3[] {
  const accels: Vec3[] = new Array(state.ships.length);
  for (let i = 0; i < state.ships.length; i++) {
    const ship = state.ships[i];
    if (ship.destroyed || ship.propellantMassKg <= 0.1) {
      ship.throttle = 0;
      if (ship.maneuver?.executing) {
        ship.maneuver = null;
        ship.attitudeMode = 'manual';
        pushTacticalLog(state, 'maneuver', `${ship.name.toUpperCase()} burn aborted: propellant depleted`);
      }
      accels[i] = { x: 0, y: 0, z: 0 };
      continue;
    }

    const bp = getShipBlueprint(ship.blueprintId);
    const thermalScale = ship.thermalThrottled ? 0.35 : 1.0;
    const wetMassKg = ship.dryMassKg + ship.propellantMassKg;
    const maxAccel = (bp.propulsion.mainThrustN * thermalScale) / wetMassKg;

    let cmdThrottle = 0;
    if (ship.maneuver?.executing) {
      const plan = ship.maneuver;
      const remMag = lengthVec3(plan.remainingDvWorld);
      if (remMag <= 0.08) {
        ship.maneuver = null;
        ship.throttle = 0;
        ship.attitudeMode = 'manual';
        pushTacticalLog(state, 'maneuver', `${ship.name.toUpperCase()} maneuver burn complete`);
        accels[i] = { x: 0, y: 0, z: 0 };
        continue;
      }

      // Ensure ship keeps slewing toward burn vector
      ship.attitudeMode = 'burn';
      if (state.simTimeSec >= plan.burnStartSimSec) {
        const alignErr = getForwardAlignmentErrorRad(ship, plan.remainingDvWorld);
        if (alignErr <= BURN_ALIGNMENT_TOL_RAD) {
          cmdThrottle = clamp(remMag / Math.max(maxAccel * dt, 1e-6), 0, 1);
        } else {
          cmdThrottle = 0;
        }
      }
    } else {
      cmdThrottle = clamp(ship.manualThrottle, 0, 1);
    }

    const effectiveThrottle = cmdThrottle * thermalScale;
    ship.throttle = effectiveThrottle;

    if (effectiveThrottle > 1e-4) {
      const thrustN = bp.propulsion.mainThrustN * effectiveThrottle;
      const massFlowKgPerSec =
        thrustN / (bp.propulsion.ispSeconds * PHYSICAL_CONSTANTS.STANDARD_GRAVITY);
      const dm = Math.min(ship.propellantMassKg, massFlowKgPerSec * dt);
      const actualFraction = massFlowKgPerSec * dt > 1e-9 ? dm / (massFlowKgPerSec * dt) : 1;
      ship.propellantMassKg = Math.max(0, ship.propellantMassKg - dm);

      const fwd = getShipForwardWorld(ship);
      const aMag = (thrustN * actualFraction) / Math.max(wetMassKg - 0.5 * dm, ship.dryMassKg);
      accels[i] = scaleVec3(fwd, aMag);

      if (ship.maneuver?.executing) {
        ship.maneuver.remainingDvWorld = addScaledVec3(
          ship.maneuver.remainingDvWorld,
          fwd,
          -aMag * dt
        );
        if (lengthVec3(ship.maneuver.remainingDvWorld) <= 0.08) {
          ship.maneuver = null;
          ship.throttle = 0;
          ship.attitudeMode = 'manual';
          pushTacticalLog(state, 'maneuver', `${ship.name.toUpperCase()} maneuver burn complete`);
        }
      }
    } else {
      accels[i] = { x: 0, y: 0, z: 0 };
    }
  }
  return accels;
}

function verletSubstep(
  bodies: GravityBody[],
  ships: ShipState[],
  projectiles: ProjectileState[],
  dt: number,
  shipThrustAccels?: Vec3[],
  projThrustAccels?: Vec3[]
): void {
  const halfDt = 0.5 * dt;
  const halfDtSq = 0.5 * dt * dt;

  // Refresh start-of-step accelerations if thrust vectors changed
  if (shipThrustAccels || projThrustAccels) {
    computeAccelerations(bodies, ships, projectiles, shipThrustAccels, projThrustAccels);
  }

  // 1. Update positions using current velocity and acceleration
  for (let i = 0; i < bodies.length; i++) {
    const b = bodies[i];
    b.position.x += b.velocity.x * dt + b.acceleration.x * halfDtSq;
    b.position.y += b.velocity.y * dt + b.acceleration.y * halfDtSq;
    b.position.z += b.velocity.z * dt + b.acceleration.z * halfDtSq;
  }

  for (let i = 0; i < ships.length; i++) {
    const s = ships[i];
    s.position.x += s.velocity.x * dt + s.acceleration.x * halfDtSq;
    s.position.y += s.velocity.y * dt + s.acceleration.y * halfDtSq;
    s.position.z += s.velocity.z * dt + s.acceleration.z * halfDtSq;
  }

  for (let i = 0; i < projectiles.length; i++) {
    const p = projectiles[i];
    p.prevPosition.x = p.position.x;
    p.prevPosition.y = p.position.y;
    p.prevPosition.z = p.position.z;
    p.position.x += p.velocity.x * dt + p.acceleration.x * halfDtSq;
    p.position.y += p.velocity.y * dt + p.acceleration.y * halfDtSq;
    p.position.z += p.velocity.z * dt + p.acceleration.z * halfDtSq;
    p.ageSec += dt;
    if (p.kind === 'torpedo' && !p.armed && p.ageSec >= 0.6) {
      p.armed = true;
    }
    if (p.kind === 'torpedo' && projThrustAccels) {
      const aMag = lengthVec3(projThrustAccels[i]);
      p.fuelDvRemainingMps = Math.max(0, p.fuelDvRemainingMps - aMag * dt);
    }
  }

  // Save a(t) before computing a(t + dt)
  const prevBodyAx = new Float64Array(bodies.length);
  const prevBodyAy = new Float64Array(bodies.length);
  const prevBodyAz = new Float64Array(bodies.length);
  for (let i = 0; i < bodies.length; i++) {
    prevBodyAx[i] = bodies[i].acceleration.x;
    prevBodyAy[i] = bodies[i].acceleration.y;
    prevBodyAz[i] = bodies[i].acceleration.z;
  }

  const prevShipAx = new Float64Array(ships.length);
  const prevShipAy = new Float64Array(ships.length);
  const prevShipAz = new Float64Array(ships.length);
  for (let i = 0; i < ships.length; i++) {
    prevShipAx[i] = ships[i].acceleration.x;
    prevShipAy[i] = ships[i].acceleration.y;
    prevShipAz[i] = ships[i].acceleration.z;
  }

  const prevProjAx = new Float64Array(projectiles.length);
  const prevProjAy = new Float64Array(projectiles.length);
  const prevProjAz = new Float64Array(projectiles.length);
  for (let i = 0; i < projectiles.length; i++) {
    prevProjAx[i] = projectiles[i].acceleration.x;
    prevProjAy[i] = projectiles[i].acceleration.y;
    prevProjAz[i] = projectiles[i].acceleration.z;
  }

  // 2. Compute new accelerations a(t + dt)
  computeAccelerations(bodies, ships, projectiles, shipThrustAccels, projThrustAccels);

  // 3. Complete velocity step: v(t + dt) = v(t) + 0.5 * (a(t) + a(t + dt)) * dt
  for (let i = 0; i < bodies.length; i++) {
    const b = bodies[i];
    b.velocity.x += (prevBodyAx[i] + b.acceleration.x) * halfDt;
    b.velocity.y += (prevBodyAy[i] + b.acceleration.y) * halfDt;
    b.velocity.z += (prevBodyAz[i] + b.acceleration.z) * halfDt;
  }

  for (let i = 0; i < ships.length; i++) {
    const s = ships[i];
    s.velocity.x += (prevShipAx[i] + s.acceleration.x) * halfDt;
    s.velocity.y += (prevShipAy[i] + s.acceleration.y) * halfDt;
    s.velocity.z += (prevShipAz[i] + s.acceleration.z) * halfDt;
  }

  for (let i = 0; i < projectiles.length; i++) {
    const p = projectiles[i];
    p.velocity.x += (prevProjAx[i] + p.acceleration.x) * halfDt;
    p.velocity.y += (prevProjAy[i] + p.acceleration.y) * halfDt;
    p.velocity.z += (prevProjAz[i] + p.acceleration.z) * halfDt;
  }
}

export function createInitialSimulationState(scenario: ScenarioId = 'formation'): SimulationState {
  const {
    EARTH_MU,
    EARTH_MASS_KG,
    EARTH_RADIUS_M,
    MOON_MU,
    MOON_MASS_KG,
    MOON_RADIUS_M,
    EARTH_MOON_DISTANCE_M,
  } = PHYSICAL_CONSTANTS;

  const muTotal = EARTH_MU + MOON_MU;
  const vRelMoon = Math.sqrt(muTotal / EARTH_MOON_DISTANCE_M);
  const earthMassFraction = MOON_MU / muTotal;
  const moonMassFraction = EARTH_MU / muTotal;

  const earth: GravityBody = {
    id: 'earth',
    name: 'Earth',
    mu: EARTH_MU,
    massKg: EARTH_MASS_KG,
    radiusM: EARTH_RADIUS_M,
    color: 0x3b82f6,
    position: { x: -EARTH_MOON_DISTANCE_M * earthMassFraction, y: 0, z: 0 },
    velocity: { x: 0, y: 0, z: vRelMoon * earthMassFraction },
    acceleration: { x: 0, y: 0, z: 0 },
  };

  const moon: GravityBody = {
    id: 'moon',
    name: 'Moon',
    mu: MOON_MU,
    massKg: MOON_MASS_KG,
    radiusM: MOON_RADIUS_M,
    color: 0x94a3b8,
    position: { x: EARTH_MOON_DISTANCE_M * moonMassFraction, y: 0, z: 0 },
    velocity: { x: 0, y: 0, z: -vRelMoon * moonMassFraction },
    acceleration: { x: 0, y: 0, z: 0 },
  };

  // Mildly eccentric, 12-degree inclined LEO orbit (550 km x 880 km)
  const periapsisAltM = 550_000;
  const apoapsisAltM = 880_000;
  const rp = EARTH_RADIUS_M + periapsisAltM;
  const ra = EARTH_RADIUS_M + apoapsisAltM;
  const semiMajor = 0.5 * (rp + ra);
  const speedPeriapsis = Math.sqrt(EARTH_MU * (2.0 / rp - 1.0 / semiMajor));
  const inclinationRad = (12 * Math.PI) / 180;

  const progradeVel: Vec3 = {
    x: earth.velocity.x,
    y: earth.velocity.y + speedPeriapsis * Math.sin(inclinationRad),
    z: earth.velocity.z - speedPeriapsis * Math.cos(inclinationRad),
  };

  // Rotate +inclinationRad about +X so local -Z points directly along initial prograde velocity
  const progradeQuat: Quat = {
    x: Math.sin(inclinationRad * 0.5),
    y: 0,
    z: 0,
    w: Math.cos(inclinationRad * 0.5),
  };

  const ships: ShipState[] = [];

  if (scenario === 'formation') {
    ships.push(
      createShipState({
        id: 'kestrel-01',
        name: 'Kestrel-01',
        blueprint: KESTREL_CORVETTE,
        faction: 'blue',
        position: { x: earth.position.x + rp, y: earth.position.y, z: earth.position.z },
        velocity: progradeVel,
        orientation: progradeQuat,
        coreTempK: 340,
        targetShipId: 'vanguard-01',
      }),
      createShipState({
        id: 'vanguard-01',
        name: 'Vanguard-01',
        blueprint: VANGUARD_CRUISER,
        faction: 'red',
        position: {
          x: earth.position.x + rp + 185,
          y: earth.position.y + 38,
          z: earth.position.z + 110,
        },
        velocity: progradeVel,
        orientation: progradeQuat,
        coreTempK: 390,
        targetShipId: 'kestrel-01',
      }),
      createShipState({
        id: 'helios-01',
        name: 'Helios-01',
        blueprint: HELIOS_CARRIER,
        faction: 'blue',
        position: {
          x: earth.position.x + rp - 340,
          y: earth.position.y - 68,
          z: earth.position.z + 210,
        },
        velocity: progradeVel,
        orientation: progradeQuat,
        coreTempK: 420,
        targetShipId: 'vanguard-01',
      }),
      createShipState({
        id: 'specter-01',
        name: 'Specter-01',
        blueprint: SPECTER_DRONE,
        faction: 'blue',
        position: {
          x: earth.position.x + rp - 255,
          y: earth.position.y - 24,
          z: earth.position.z + 142,
        },
        velocity: progradeVel,
        orientation: progradeQuat,
        coreTempK: 315,
        targetShipId: 'vanguard-01',
      })
    );
  } else {
    // 'duel': Blue Force (Helios + Kestrel + Specter) vs Red Force OpFor (Vanguard ~10.5 km ahead!)
    const proDir = normalizeVec3(subVec3(progradeVel, earth.velocity));
    const retroQuat = quatFromUnitVectors({ x: 0, y: 0, z: -1 }, scaleVec3(proDir, -1));

    const heliosPos: Vec3 = {
      x: earth.position.x + rp,
      y: earth.position.y,
      z: earth.position.z,
    };
    const kestrelPos: Vec3 = {
      x: heliosPos.x + 150,
      y: heliosPos.y + 42,
      z: heliosPos.z - 190,
    };
    const specterPos: Vec3 = {
      x: heliosPos.x - 110,
      y: heliosPos.y + 24,
      z: heliosPos.z - 260,
    };
    // Station OpFor Vanguard 10.4 km downrange along prograde arc + 750 m radial offset, closing gently
    const vanguardPos = addVec3(
      addScaledVec3(heliosPos, proDir, 10_400),
      { x: 750, y: 260, z: 0 }
    );
    const vanguardVel = addScaledVec3(progradeVel, proDir, -18);

    ships.push(
      createShipState({
        id: 'kestrel-01',
        name: 'Kestrel-01',
        blueprint: KESTREL_CORVETTE,
        faction: 'blue',
        position: kestrelPos,
        velocity: progradeVel,
        orientation: progradeQuat,
        coreTempK: 350,
        targetShipId: 'vanguard-01',
      }),
      createShipState({
        id: 'vanguard-01',
        name: 'Vanguard-01',
        blueprint: VANGUARD_CRUISER,
        faction: 'red',
        position: vanguardPos,
        velocity: vanguardVel,
        orientation: retroQuat,
        coreTempK: 410,
        targetShipId: 'helios-01',
      }),
      createShipState({
        id: 'helios-01',
        name: 'Helios-01',
        blueprint: HELIOS_CARRIER,
        faction: 'blue',
        position: heliosPos,
        velocity: progradeVel,
        orientation: progradeQuat,
        coreTempK: 425,
        targetShipId: 'vanguard-01',
      }),
      createShipState({
        id: 'specter-01',
        name: 'Specter-01',
        blueprint: SPECTER_DRONE,
        faction: 'blue',
        position: specterPos,
        velocity: progradeVel,
        orientation: progradeQuat,
        coreTempK: 325,
        targetShipId: 'vanguard-01',
      })
    );
  }

  const bodies = [earth, moon];
  const projectiles: ProjectileState[] = [];
  computeAccelerations(bodies, ships, projectiles);

  const state: SimulationState = {
    scenario,
    simTimeSec: 0,
    paused: false,
    timeWarp: 1,
    opforAiEnabled: false, // Passive until toggled per user preference
    bodies,
    ships,
    projectiles,
    activeBeams: [],
    impacts: [],
    tacticalLog: [],
    activeShipId: ships[0].id,
    referenceBodyId: 'earth',
    nextEntitySeq: 1,
  };

  pushTacticalLog(
    state,
    'system',
    scenario === 'duel'
      ? 'ORBITAL DUEL INITIALIZED — OPFOR VANGUARD-01 AT 10.4 KM (AI PASSIVE)'
      : 'FORMATION SHOWCASE INITIALIZED — 4 VESSELS + 8 DOCKED SPECTERS IN LEO'
  );
  return state;
}

export interface StepSimulationHooks {
  /** Optional per-substep combat/collision callback executed with substep dtSec. */
  onSubstep?: (state: SimulationState, dtSec: number) => Map<string, number> | void;
}

export function stepSimulation(
  state: SimulationState,
  simDtSec: number,
  hooks?: StepSimulationHooks
): void {
  if (state.paused || simDtSec <= 0) return;

  // Use ultra-fine substeps when projectiles are in flight (swept collision accuracy),
  // moderate substeps during finite engine burns, and 0.5 s during pure free-drift orbits.
  const hasProjectiles = state.projectiles.length > 0;
  const hasActiveBurns = state.ships.some((s) => s.throttle > 0.01 || s.maneuver?.executing);
  const maxStep = hasProjectiles ? 0.05 : hasActiveBurns ? 0.25 : MAX_VERLET_SUBSTEP_SEC;

  const substeps = Math.min(
    MAX_SUBSTEPS_PER_TICK,
    Math.max(1, Math.ceil(simDtSec / maxStep))
  );
  const dt = simDtSec / substeps;
  const refBody = state.bodies.find((b) => b.id === state.referenceBodyId) ?? state.bodies[0];

  for (let i = 0; i < substeps; i++) {
    // 1. Attitude & RCS control
    for (const ship of state.ships) {
      stepShipAttitude(ship, refBody, state.ships, dt);
    }

    // 2. Main engine thrust & Tsiolkovsky propellant burn
    const shipThrustAccels = prepareShipThrustStep(state, dt);

    // 3. Torpedo APN guidance thrust
    const projThrustAccels = state.projectiles.map((p) =>
      computeTorpedoGuidanceAccel(p, state.ships, dt)
    );

    // 4. Velocity Verlet N-body step
    verletSubstep(state.bodies, state.ships, state.projectiles, dt, shipThrustAccels, projThrustAccels);
    state.simTimeSec += dt;

    // 5. Weapons, swept collisions & laser heat
    const extraHeatMap = hooks?.onSubstep?.(state, dt);

    // 6. Stefan-Boltzmann thermal balance & radiator movement
    for (const ship of state.ships) {
      const laserHeatW = extraHeatMap?.get(ship.id) ?? 0;
      stepShipThermal(ship, dt, laserHeatW);
    }

    // 7. Age and prune visual impact bursts
    for (let k = state.impacts.length - 1; k >= 0; k--) {
      state.impacts[k].ageSec += dt;
      if (state.impacts[k].ageSec >= state.impacts[k].durationSec) {
        state.impacts.splice(k, 1);
      }
    }
  }
}

/**
 * Converts a ManeuverPlan's RTN delta-v components into a float64 world-space delta-v vector
 * at the ship's state at burn start.
 */
export function computeBurnDvWorld(
  shipPos: Vec3,
  shipVel: Vec3,
  bodyPos: Vec3,
  bodyVel: Vec3,
  plan: Pick<ManeuverPlan, 'progradeMps' | 'normalMps' | 'radialMps'>
): Vec3 {
  const rtn = computeOrbitalRTNFrame(shipPos, shipVel, bodyPos, bodyVel);
  return {
    x:
      rtn.prograde.x * plan.progradeMps +
      rtn.normal.x * plan.normalMps +
      rtn.radialOut.x * plan.radialMps,
    y:
      rtn.prograde.y * plan.progradeMps +
      rtn.normal.y * plan.normalMps +
      rtn.radialOut.y * plan.radialMps,
    z:
      rtn.prograde.z * plan.progradeMps +
      rtn.normal.z * plan.normalMps +
      rtn.radialOut.z * plan.radialMps,
  };
}

/**
 * Arms and starts executing the planned RTN maneuver burn on the specified ship.
 */
export function startManeuverExecution(
  state: SimulationState,
  shipId: string,
  progradeMps: number,
  normalMps: number,
  radialMps: number,
  leadTimeSec: number
): ManeuverPlan | null {
  const ship = state.ships.find((s) => s.id === shipId && !s.destroyed);
  if (!ship) return null;
  const totalDv = Math.hypot(progradeMps, normalMps, radialMps);
  if (totalDv < 0.25) return null;

  const refBody = state.bodies.find((b) => b.id === state.referenceBodyId) ?? state.bodies[0];

  // Propagate a tiny shadow copy forward by leadTimeSec so the burn vector matches the RTN frame at ignition
  let burnShipPos = cloneVec3(ship.position);
  let burnShipVel = cloneVec3(ship.velocity);
  let burnBodyPos = cloneVec3(refBody.position);
  let burnBodyVel = cloneVec3(refBody.velocity);

  if (leadTimeSec > 0.5) {
    const pred = propagatePairShadow(state, ship.id, null, leadTimeSec);
    if (pred) {
      burnShipPos = pred.shipPos;
      burnShipVel = pred.shipVel;
      burnBodyPos = pred.bodyPos;
      burnBodyVel = pred.bodyVel;
    }
  }

  const dvWorld = computeBurnDvWorld(burnShipPos, burnShipVel, burnBodyPos, burnBodyVel, {
    progradeMps,
    normalMps,
    radialMps,
  });

  const plan: ManeuverPlan = {
    progradeMps,
    normalMps,
    radialMps,
    leadTimeSec,
    burnStartSimSec: state.simTimeSec + Math.max(0, leadTimeSec),
    executing: true,
    remainingDvWorld: dvWorld,
    initialDvMps: totalDv,
  };

  ship.maneuver = plan;
  ship.attitudeMode = 'burn';
  ship.manualThrottle = 0;

  pushTacticalLog(
    state,
    'maneuver',
    `${ship.name.toUpperCase()} BURN ARMED: ${totalDv.toFixed(1)} m/s (T+${leadTimeSec.toFixed(0)}s)`
  );
  return plan;
}

export function abortManeuverExecution(state: SimulationState, shipId: string): void {
  const ship = state.ships.find((s) => s.id === shipId);
  if (!ship || !ship.maneuver) return;
  ship.maneuver = null;
  ship.throttle = 0;
  ship.attitudeMode = 'manual';
  pushTacticalLog(state, 'maneuver', `${ship.name.toUpperCase()} maneuver burn aborted`);
}

function propagatePairShadow(
  state: SimulationState,
  shipId: string,
  targetShipId: string | null,
  durationSec: number
): {
  shipPos: Vec3;
  shipVel: Vec3;
  targetPos: Vec3 | null;
  targetVel: Vec3 | null;
  bodyPos: Vec3;
  bodyVel: Vec3;
} | null {
  const sourceShip = state.ships.find((s) => s.id === shipId);
  if (!sourceShip) return null;
  const targetShip = targetShipId ? state.ships.find((s) => s.id === targetShipId) : undefined;
  const refIndex = state.bodies.findIndex((b) => b.id === state.referenceBodyId);
  const bIdx = refIndex >= 0 ? refIndex : 0;

  const bodies: GravityBody[] = state.bodies.map((b) => ({
    ...b,
    position: cloneVec3(b.position),
    velocity: cloneVec3(b.velocity),
    acceleration: cloneVec3(b.acceleration),
  }));

  const shadowShips: ShipState[] = [
    {
      ...sourceShip,
      position: cloneVec3(sourceShip.position),
      velocity: cloneVec3(sourceShip.velocity),
      acceleration: cloneVec3(sourceShip.acceleration),
      orientation: cloneQuat(sourceShip.orientation),
      angularVelocity: { x: 0, y: 0, z: 0 },
      rcsThrustMask: {},
      hardpoints: {},
      dockedBays: [],
      armorIntegrity: { ...sourceShip.armorIntegrity },
    },
  ];
  if (targetShip) {
    shadowShips.push({
      ...targetShip,
      position: cloneVec3(targetShip.position),
      velocity: cloneVec3(targetShip.velocity),
      acceleration: cloneVec3(targetShip.acceleration),
      orientation: cloneQuat(targetShip.orientation),
      angularVelocity: { x: 0, y: 0, z: 0 },
      rcsThrustMask: {},
      hardpoints: {},
      dockedBays: [],
      armorIntegrity: { ...targetShip.armorIntegrity },
    });
  }

  computeAccelerations(bodies, shadowShips);
  const steps = Math.max(1, Math.ceil(durationSec / MAX_PREDICT_SUBSTEP_SEC));
  const subDt = durationSec / steps;
  for (let i = 0; i < steps; i++) {
    verletSubstep(bodies, shadowShips, [], subDt);
  }

  return {
    shipPos: shadowShips[0].position,
    shipVel: shadowShips[0].velocity,
    targetPos: targetShip ? shadowShips[1].position : null,
    targetVel: targetShip ? shadowShips[1].velocity : null,
    bodyPos: bodies[bIdx].position,
    bodyVel: bodies[bIdx].velocity,
  };
}

/**
 * Computes an analytical first-order orbital intercept burn in RTN coordinates so the active ship
 * closes to a tactical standoff near `targetShipId` in `flightTimeSec` seconds.
 */
export function solveInterceptBurn(
  state: SimulationState,
  shipId: string,
  targetShipId: string,
  leadTimeSec = 15,
  flightTimeSec = 180
): { progradeMps: number; normalMps: number; radialMps: number } | null {
  const source = state.ships.find((s) => s.id === shipId);
  const target = state.ships.find((s) => s.id === targetShipId && !s.destroyed);
  if (!source || !target || source.id === target.id) return null;

  // Propagate both vessels to burn ignition time and to desired intercept time (free-drift)
  const atBurn = propagatePairShadow(state, shipId, targetShipId, Math.max(0.1, leadTimeSec));
  const atIntercept = propagatePairShadow(
    state,
    shipId,
    targetShipId,
    Math.max(0.1, leadTimeSec) + Math.max(20, flightTimeSec)
  );
  if (!atBurn || !atIntercept || !atIntercept.targetPos) return null;

  // Required average velocity correction over flightTimeSec (with gentle Clohessy-Wiltshire radial coupling damp)
  const missAtIntercept = subVec3(atIntercept.targetPos, atIntercept.shipPos);
  const distNow = distanceVec3(atBurn.shipPos, atBurn.targetPos ?? atBurn.shipPos);
  // Aim ~450 m short of target center so the player intercepts into clean visual combat range without colliding
  const standoffM = Math.min(450, distNow * 0.15);
  const missMag = lengthVec3(missAtIntercept);
  const adjustedMiss =
    missMag > standoffM
      ? scaleVec3(missAtIntercept, (missMag - standoffM) / missMag)
      : missAtIntercept;

  const dvWorld = scaleVec3(adjustedMiss, 1 / Math.max(20, flightTimeSec));

  // Project required world delta-v into RTN frame at burn ignition
  const rtn = computeOrbitalRTNFrame(
    atBurn.shipPos,
    atBurn.shipVel,
    atBurn.bodyPos,
    atBurn.bodyVel
  );

  // Clamp to UI slider envelope (-500..+500 m/s)
  return {
    progradeMps: clamp(Math.round(dotVec3(dvWorld, rtn.prograde) * 10) / 10, -500, 500),
    normalMps: clamp(Math.round(dotVec3(dvWorld, rtn.normal) * 10) / 10, -300, 300),
    radialMps: clamp(Math.round(dotVec3(dvWorld, rtn.radialOut) * 10) / 10, -300, 300),
  };
}

export interface PredictTrajectoryOptions {
  durationSec: number;
  steps: number;
  referenceBodyId?: string;
}

/**
 * Integrates a shadow copy of the full Earth-Moon N-body system forward with Velocity Verlet
 * and returns the ship's predicted positions in the reference body's moving frame.
 */
export function predictTrajectory(
  state: SimulationState,
  shipId: string,
  options: PredictTrajectoryOptions
): TrajectorySample[] {
  const sourceShip = state.ships.find((s) => s.id === shipId);
  if (!sourceShip || options.steps <= 0 || options.durationSec <= 0) {
    return [];
  }

  const refId = options.referenceBodyId ?? state.referenceBodyId;
  const bodies: GravityBody[] = state.bodies.map((b) => ({
    ...b,
    position: cloneVec3(b.position),
    velocity: cloneVec3(b.velocity),
    acceleration: cloneVec3(b.acceleration),
  }));

  const refIndex = bodies.findIndex((b) => b.id === refId);
  if (refIndex === -1) return [];

  const shadowShip: ShipState = {
    ...sourceShip,
    position: cloneVec3(sourceShip.position),
    velocity: cloneVec3(sourceShip.velocity),
    acceleration: cloneVec3(sourceShip.acceleration),
    orientation: cloneQuat(sourceShip.orientation),
    angularVelocity: { x: 0, y: 0, z: 0 },
    rcsThrustMask: {},
    hardpoints: {},
    dockedBays: [],
    armorIntegrity: { ...sourceShip.armorIntegrity },
  };
  const ships = [shadowShip];
  computeAccelerations(bodies, ships);

  const samples: TrajectorySample[] = [];
  const pushSample = (t: number) => {
    const refBody = bodies[refIndex];
    samples.push({
      timeSec: t,
      relativePosition: {
        x: shadowShip.position.x - refBody.position.x,
        y: shadowShip.position.y - refBody.position.y,
        z: shadowShip.position.z - refBody.position.z,
      },
    });
  };

  pushSample(0);

  const sampleDt = options.durationSec / options.steps;
  const substepsPerSample = Math.max(1, Math.ceil(sampleDt / MAX_PREDICT_SUBSTEP_SEC));
  const subDt = sampleDt / substepsPerSample;

  let elapsed = 0;
  for (let i = 0; i < options.steps; i++) {
    for (let s = 0; s < substepsPerSample; s++) {
      verletSubstep(bodies, ships, [], subDt);
    }
    elapsed += sampleDt;
    pushSample(elapsed);
  }

  return samples;
}

/**
 * Predicts a post-burn N-body trajectory for a planned RTN impulse at `leadTimeSec` and computes
 * closest approach telemetry against `targetShipId` (if locked).
 */
export function predictManeuverTrajectory(
  state: SimulationState,
  shipId: string,
  plan: Pick<ManeuverPlan, 'progradeMps' | 'normalMps' | 'radialMps' | 'leadTimeSec'>,
  options: PredictTrajectoryOptions & { targetShipId?: string | null }
): ManeuverPrediction | null {
  const sourceShip = state.ships.find((s) => s.id === shipId);
  if (!sourceShip || options.steps <= 0 || options.durationSec <= 0) {
    return null;
  }

  const totalDvMps = Math.hypot(plan.progradeMps, plan.normalMps, plan.radialMps);
  const refId = options.referenceBodyId ?? state.referenceBodyId;
  const refIndex = state.bodies.findIndex((b) => b.id === refId);
  if (refIndex === -1) return null;

  const bodies: GravityBody[] = state.bodies.map((b) => ({
    ...b,
    position: cloneVec3(b.position),
    velocity: cloneVec3(b.velocity),
    acceleration: cloneVec3(b.acceleration),
  }));

  const targetShip = options.targetShipId
    ? state.ships.find((s) => s.id === options.targetShipId && !s.destroyed)
    : undefined;

  const shadowShip: ShipState = {
    ...sourceShip,
    position: cloneVec3(sourceShip.position),
    velocity: cloneVec3(sourceShip.velocity),
    acceleration: cloneVec3(sourceShip.acceleration),
    orientation: cloneQuat(sourceShip.orientation),
    angularVelocity: { x: 0, y: 0, z: 0 },
    rcsThrustMask: {},
    hardpoints: {},
    dockedBays: [],
    armorIntegrity: { ...sourceShip.armorIntegrity },
  };
  const ships: ShipState[] = [shadowShip];
  let shadowTarget: ShipState | null = null;
  if (targetShip && targetShip.id !== sourceShip.id) {
    shadowTarget = {
      ...targetShip,
      position: cloneVec3(targetShip.position),
      velocity: cloneVec3(targetShip.velocity),
      acceleration: cloneVec3(targetShip.acceleration),
      orientation: cloneQuat(targetShip.orientation),
      angularVelocity: { x: 0, y: 0, z: 0 },
      rcsThrustMask: {},
      hardpoints: {},
      dockedBays: [],
      armorIntegrity: { ...targetShip.armorIntegrity },
    };
    ships.push(shadowTarget);
  }

  computeAccelerations(bodies, ships);

  const samples: TrajectorySample[] = [];
  let burnApplied = false;
  let burnPointRelative: Vec3 = subVec3(shadowShip.position, bodies[refIndex].position);
  let closestApproach: ClosestApproachInfo | null = null;

  const applyBurnIfDue = (t: number) => {
    if (burnApplied || t + 1e-6 < plan.leadTimeSec) return;
    burnApplied = true;
    const refBody = bodies[refIndex];
    burnPointRelative = subVec3(shadowShip.position, refBody.position);
    const dvWorld = computeBurnDvWorld(
      shadowShip.position,
      shadowShip.velocity,
      refBody.position,
      refBody.velocity,
      plan
    );
    shadowShip.velocity = addVec3(shadowShip.velocity, dvWorld);
  };

  const recordSample = (t: number) => {
    const refBody = bodies[refIndex];
    const shipRel = subVec3(shadowShip.position, refBody.position);
    samples.push({ timeSec: t, relativePosition: shipRel });

    if (shadowTarget && t >= plan.leadTimeSec) {
      const dist = distanceVec3(shadowShip.position, shadowTarget.position);
      if (!closestApproach || dist < closestApproach.distanceM) {
        closestApproach = {
          distanceM: dist,
          timeSec: t,
          shipRelativePos: shipRel,
          targetRelativePos: subVec3(shadowTarget.position, refBody.position),
        };
      }
    }
  };

  applyBurnIfDue(0);
  recordSample(0);

  const sampleDt = options.durationSec / options.steps;
  const substepsPerSample = Math.max(1, Math.ceil(sampleDt / MAX_PREDICT_SUBSTEP_SEC));
  const subDt = sampleDt / substepsPerSample;

  let elapsed = 0;
  for (let i = 0; i < options.steps; i++) {
    for (let s = 0; s < substepsPerSample; s++) {
      verletSubstep(bodies, ships, [], subDt);
      elapsed += subDt;
      applyBurnIfDue(elapsed);
    }
    recordSample(elapsed);
  }

  return {
    samples,
    burnPointRelative,
    totalDvMps,
    closestApproach,
  };
}

/**
 * Computes Keplerian orbital elements of a ship relative to a primary gravity body.
 */
export function computeOrbitalElements(
  ship: ShipState,
  refBody: GravityBody
): OrbitalElements {
  const rx = ship.position.x - refBody.position.x;
  const ry = ship.position.y - refBody.position.y;
  const rz = ship.position.z - refBody.position.z;
  const r = Math.sqrt(rx * rx + ry * ry + rz * rz);

  const vx = ship.velocity.x - refBody.velocity.x;
  const vy = ship.velocity.y - refBody.velocity.y;
  const vz = ship.velocity.z - refBody.velocity.z;
  const vSq = vx * vx + vy * vy + vz * vz;
  const speedMps = Math.sqrt(vSq);

  const mu = refBody.mu;
  const specificEnergy = 0.5 * vSq - mu / r;

  // h = r x v
  const hx = ry * vz - rz * vy;
  const hy = rz * vx - rx * vz;
  const hz = rx * vy - ry * vx;
  const hSq = hx * hx + hy * hy + hz * hz;

  // e = (v x h) / mu - r / |r|
  const vCrossHx = vy * hz - vz * hy;
  const vCrossHy = vz * hx - vx * hz;
  const vCrossHz = vx * hy - vy * hx;

  const invR = 1.0 / r;
  const ex = vCrossHx / mu - rx * invR;
  const ey = vCrossHy / mu - ry * invR;
  const ez = vCrossHz / mu - rz * invR;
  const eccentricity = Math.sqrt(ex * ex + ey * ey + ez * ez);

  const semiMajorAxisM =
    Math.abs(specificEnergy) > 1e-9 ? -mu / (2.0 * specificEnergy) : Infinity;

  const rp = hSq / (mu * (1.0 + eccentricity));
  const periapsisAltM = rp - refBody.radiusM;

  let apoapsisAltM: number | null = null;
  let periodSec: number | null = null;
  if (eccentricity < 0.999999 && Number.isFinite(semiMajorAxisM) && semiMajorAxisM > 0) {
    const ra = semiMajorAxisM * (1.0 + eccentricity);
    apoapsisAltM = ra - refBody.radiusM;
    periodSec = 2.0 * Math.PI * Math.sqrt((semiMajorAxisM * semiMajorAxisM * semiMajorAxisM) / mu);
  }

  return {
    altitudeM: r - refBody.radiusM,
    speedMps,
    semiMajorAxisM,
    eccentricity,
    periapsisAltM,
    apoapsisAltM,
    periodSec,
  };
}
