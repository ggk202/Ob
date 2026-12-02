import {
  HELIOS_CARRIER,
  KESTREL_CORVETTE,
  SPECTER_DRONE,
  VANGUARD_CRUISER,
} from '../data/shipSchema.ts';
import {
  type GravityBody,
  type OrbitalElements,
  PHYSICAL_CONSTANTS,
  type ShipState,
  type SimulationState,
  type TrajectorySample,
  type Vec3,
} from './types.ts';

const MAX_VERLET_SUBSTEP_SEC = 1.0;
const MAX_SUBSTEPS_PER_TICK = 2500;
const MAX_PREDICT_SUBSTEP_SEC = 10.0;
const SOFTENING_SQ_M2 = 1.0; // Prevents division by zero at r = 0

function cloneVec3(v: Vec3): Vec3 {
  return { x: v.x, y: v.y, z: v.z };
}

function computeAccelerations(bodies: GravityBody[], ships: ShipState[]): void {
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

  // N-body gravity acting on ships from all bodies simultaneously
  for (let s = 0; s < ships.length; s++) {
    const ship = ships[s];
    let ax = 0;
    let ay = 0;
    let az = 0;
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
}

function verletSubstep(bodies: GravityBody[], ships: ShipState[], dt: number): void {
  const halfDt = 0.5 * dt;
  const halfDtSq = 0.5 * dt * dt;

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

  // 2. Compute new accelerations a(t + dt)
  computeAccelerations(bodies, ships);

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
}

export function createInitialSimulationState(): SimulationState {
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

  // Place Kestrel-01 in a mildly eccentric, 12-degree inclined LEO orbit (550 km x 880 km)
  const periapsisAltM = 550_000;
  const apoapsisAltM = 880_000;
  const rp = EARTH_RADIUS_M + periapsisAltM;
  const ra = EARTH_RADIUS_M + apoapsisAltM;
  const semiMajor = 0.5 * (rp + ra);
  const speedPeriapsis = Math.sqrt(EARTH_MU * (2.0 / rp - 1.0 / semiMajor));
  const inclinationRad = (12 * Math.PI) / 180;

  const ship: ShipState = {
    id: 'kestrel-01',
    name: 'Kestrel-01',
    blueprintId: KESTREL_CORVETTE.id,
    position: {
      x: earth.position.x + rp,
      y: earth.position.y,
      z: earth.position.z,
    },
    velocity: {
      x: earth.velocity.x,
      y: earth.velocity.y + speedPeriapsis * Math.sin(inclinationRad),
      z: earth.velocity.z - speedPeriapsis * Math.cos(inclinationRad),
    },
    acceleration: { x: 0, y: 0, z: 0 },
    // Rotate +inclinationRad about +X so local -Z points directly along initial prograde velocity
    orientation: {
      x: Math.sin(inclinationRad * 0.5),
      y: 0,
      z: 0,
      w: Math.cos(inclinationRad * 0.5),
    },
    dryMassKg: KESTREL_CORVETTE.dryMassKg,
    propellantMassKg: KESTREL_CORVETTE.propulsion.propellantCapacityKg,
    coreTempK: 340,
    radiatorDeployed: 1.0,
  };

  const vanguard: ShipState = {
    id: 'vanguard-01',
    name: 'Vanguard-01',
    blueprintId: VANGUARD_CRUISER.id,
    position: {
      x: earth.position.x + rp + 185,
      y: earth.position.y + 38,
      z: earth.position.z + 110,
    },
    velocity: {
      x: earth.velocity.x,
      y: earth.velocity.y + speedPeriapsis * Math.sin(inclinationRad),
      z: earth.velocity.z - speedPeriapsis * Math.cos(inclinationRad),
    },
    acceleration: { x: 0, y: 0, z: 0 },
    orientation: {
      x: Math.sin(inclinationRad * 0.5),
      y: 0,
      z: 0,
      w: Math.cos(inclinationRad * 0.5),
    },
    dryMassKg: VANGUARD_CRUISER.dryMassKg,
    propellantMassKg: VANGUARD_CRUISER.propulsion.propellantCapacityKg,
    coreTempK: 390,
    radiatorDeployed: 1.0,
  };

  const helios: ShipState = {
    id: 'helios-01',
    name: 'Helios-01',
    blueprintId: HELIOS_CARRIER.id,
    position: {
      x: earth.position.x + rp - 340,
      y: earth.position.y - 68,
      z: earth.position.z + 210,
    },
    velocity: {
      x: earth.velocity.x,
      y: earth.velocity.y + speedPeriapsis * Math.sin(inclinationRad),
      z: earth.velocity.z - speedPeriapsis * Math.cos(inclinationRad),
    },
    acceleration: { x: 0, y: 0, z: 0 },
    orientation: {
      x: Math.sin(inclinationRad * 0.5),
      y: 0,
      z: 0,
      w: Math.cos(inclinationRad * 0.5),
    },
    dryMassKg: HELIOS_CARRIER.dryMassKg,
    propellantMassKg: HELIOS_CARRIER.propulsion.propellantCapacityKg,
    coreTempK: 420,
    radiatorDeployed: 1.0,
  };

  const specter: ShipState = {
    id: 'specter-01',
    name: 'Specter-01',
    blueprintId: SPECTER_DRONE.id,
    position: {
      x: earth.position.x + rp - 255,
      y: earth.position.y - 24,
      z: earth.position.z + 142,
    },
    velocity: {
      x: earth.velocity.x,
      y: earth.velocity.y + speedPeriapsis * Math.sin(inclinationRad),
      z: earth.velocity.z - speedPeriapsis * Math.cos(inclinationRad),
    },
    acceleration: { x: 0, y: 0, z: 0 },
    orientation: {
      x: Math.sin(inclinationRad * 0.5),
      y: 0,
      z: 0,
      w: Math.cos(inclinationRad * 0.5),
    },
    dryMassKg: SPECTER_DRONE.dryMassKg,
    propellantMassKg: SPECTER_DRONE.propulsion.propellantCapacityKg,
    coreTempK: 315,
    radiatorDeployed: 1.0,
  };

  const bodies = [earth, moon];
  const ships = [ship, vanguard, helios, specter];
  computeAccelerations(bodies, ships);

  return {
    simTimeSec: 0,
    paused: false,
    timeWarp: 1,
    bodies,
    ships,
    activeShipId: ship.id,
    referenceBodyId: 'earth',
  };
}

export function stepSimulation(state: SimulationState, simDtSec: number): void {
  if (state.paused || simDtSec <= 0) return;

  const substeps = Math.min(
    MAX_SUBSTEPS_PER_TICK,
    Math.max(1, Math.ceil(simDtSec / MAX_VERLET_SUBSTEP_SEC))
  );
  const dt = simDtSec / substeps;

  for (let i = 0; i < substeps; i++) {
    verletSubstep(state.bodies, state.ships, dt);
    state.simTimeSec += dt;
  }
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
    orientation: { ...sourceShip.orientation },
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
      verletSubstep(bodies, ships, subDt);
    }
    elapsed += sampleDt;
    pushSample(elapsed);
  }

  return samples;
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
