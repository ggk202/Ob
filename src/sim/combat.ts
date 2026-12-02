import { getShipBlueprint, SPECTER_DRONE, type HardpointDef } from '../data/shipSchema.ts';
import { getShipForwardWorld } from './attitude.ts';
import { createShipState, pushTacticalLog } from './nbody.ts';
import { injectHeatPulseJ } from './thermal.ts';
import type {
  ArmorIntegrity,
  ImpactEvent,
  ProjectileState,
  ShipState,
  SimulationState,
  Vec3,
} from './types.ts';
import {
  addScaledVec3,
  clamp,
  distanceVec3,
  dotVec3,
  lengthVec3,
  localPointToWorld,
  multiplyQuat,
  normalizeVec3,
  quatFromAxisAngle,
  quatRotateVec,
  scaleVec3,
  segmentPointDistanceSq,
  subVec3,
} from './vec3.ts';

const SPECTER_DOCK_OFFSET_Y = 1.85;
const SPECTER_DOCK_OFFSET_Z = 0.5;
const DRONE_EJECT_SPEED_MPS = 6.5;

function hpPosWorld(ship: ShipState, hp: HardpointDef): Vec3 {
  return localPointToWorld(ship.position, ship.orientation, {
    x: hp.position[0],
    y: hp.position[1],
    z: hp.position[2],
  });
}

function hpDirWorld(ship: ShipState, hp: HardpointDef): Vec3 {
  return normalizeVec3(
    quatRotateVec(ship.orientation, {
      x: hp.direction[0],
      y: hp.direction[1],
      z: hp.direction[2],
    })
  );
}

/**
 * Checks whether a world-space unit direction `toTargetDir` falls inside a hardpoint's
 * firing hemisphere / cone (`hp.direction` + `hp.arcDeg`).
 */
export function isDirectionInHardpointArc(
  ship: ShipState,
  hp: HardpointDef,
  toTargetDir: Vec3
): boolean {
  const nominalWorld = hpDirWorld(ship, hp);
  const halfConeRad = (((hp.arcDeg ?? 180) * 0.5) * Math.PI) / 180;
  const minDot = Math.cos(Math.min(halfConeRad, Math.PI));
  return dotVec3(nominalWorld, toTargetDir) >= minDot - 0.04;
}

/**
 * Computes first-order ballistic lead direction from origin (moving with shooterVel)
 * to intercept target (moving with targetVel) using projectile speed `muzzleSpeedMps`.
 */
export function computeLeadDirection(
  originPos: Vec3,
  shooterVel: Vec3,
  targetPos: Vec3,
  targetVel: Vec3,
  muzzleSpeedMps: number
): Vec3 {
  const r = subVec3(targetPos, originPos);
  const v = subVec3(targetVel, shooterVel);
  const dist = lengthVec3(r);
  if (dist < 1) return { x: 0, y: 0, z: -1 };
  const tof = dist / Math.max(100, muzzleSpeedMps);
  // Two-step fixed-point refinement for moving intercept
  const p1 = addScaledVec3(r, v, tof);
  const tof2 = lengthVec3(p1) / Math.max(100, muzzleSpeedMps);
  const p2 = addScaledVec3(r, v, tof2);
  return normalizeVec3(p2);
}

/**
 * Computes directional armor facing ('nose' | 'flank' | 'aft') for an impact arriving
 * along `incomingDirWorld` (pointing FROM shooter TO target).
 */
export function classifyArmorFacing(
  target: ShipState,
  incomingDirWorld: Vec3
): keyof ArmorIntegrity {
  const fwd = getShipForwardWorld(target);
  // If incoming ray travels opposite target's nose (-fwd), it hits the nose Whipple / aerobrake shield
  const cosHeadOn = dotVec3(scaleVec3(incomingDirWorld, -1), fwd);
  if (cosHeadOn > 0.55) return 'nose';
  if (cosHeadOn < -0.55) return 'aft';
  return 'flank';
}

/**
 * Applies kinetic, warhead, or laser ablative energy (MJ) against a ship's directional armor and hull.
 */
export function applyDamageToShip(
  state: SimulationState,
  target: ShipState,
  energyMJ: number,
  incomingDirWorld: Vec3,
  impactPosWorld: Vec3,
  kind: ImpactEvent['kind'],
  sourceLabel?: string
): void {
  if (target.destroyed || energyMJ <= 0) return;
  const bp = getShipBlueprint(target.blueprintId);
  const facing = classifyArmorFacing(target, incomingDirWorld);
  const armorMm = bp.armorMm[facing];
  const currentArmor = target.armorIntegrity[facing];

  // Armor pool scales with physical thickness (e.g., Helios 420 mm PICA-X shield absorbs massive frontal hits!)
  const armorPoolMJ = Math.max(80, armorMm * 6.5);
  const armorMitigation = currentArmor * clamp(armorMm / (armorMm + 95), 0.15, 0.86);

  const absorbedMJ = energyMJ * armorMitigation;
  const hullLeakMJ = energyMJ - absorbedMJ;

  target.armorIntegrity[facing] = clamp(currentArmor - absorbedMJ / armorPoolMJ, 0, 1);
  target.hullIntegrity = clamp(target.hullIntegrity - hullLeakMJ / bp.hullHpMJ, 0, 1);

  if (kind !== 'laser_ablation' || Math.random() < 0.25) {
    state.impacts.push({
      id: state.nextEntitySeq++,
      position: impactPosWorld,
      normal: scaleVec3(incomingDirWorld, -1),
      kind,
      radiusM: kind === 'torpedo' ? 28 : kind === 'kinetic' ? 14 : 6,
      ageSec: 0,
      durationSec: kind === 'torpedo' ? 1.4 : kind === 'kinetic' ? 0.75 : 0.3,
    });
  }

  if (sourceLabel && kind !== 'laser_ablation') {
    pushTacticalLog(
      state,
      'damage',
      `${target.name.toUpperCase()} ${facing.toUpperCase()} HIT (${sourceLabel}) — HULL ${Math.round(target.hullIntegrity * 100)}%`
    );
  }

  if (target.hullIntegrity <= 0 && !target.destroyed) {
    target.destroyed = true;
    target.throttle = 0;
    target.manualThrottle = 0;
    target.laserFireActive = false;
    target.maneuver = null;
    state.impacts.push({
      id: state.nextEntitySeq++,
      position: { ...target.position },
      normal: { x: 0, y: 1, z: 0 },
      kind: 'ship_kill',
      radiusM: bp.boundingRadiusM * 2.2,
      ageSec: 0,
      durationSec: 2.6,
    });
    pushTacticalLog(state, 'damage', `${target.name.toUpperCase()} CRITICAL HULL FAILURE — VESSEL DESTROYED`);
  }
}

/**
 * Fires all ready railgun hardpoints on `shipId`, adding recoil delta-v and thermal load.
 */
export function fireRailgunSalvo(state: SimulationState, shipId: string): number {
  const ship = state.ships.find((s) => s.id === shipId && !s.destroyed);
  if (!ship) return 0;
  const bp = getShipBlueprint(ship.blueprintId);
  const spec = bp.weapons.railgun;
  if (!spec) return 0;

  const target = ship.targetShipId
    ? state.ships.find((s) => s.id === ship.targetShipId && !s.destroyed)
    : undefined;

  let firedCount = 0;
  for (const hp of bp.hardpoints) {
    if (hp.kind !== 'railgun') continue;
    const rt = ship.hardpoints[hp.id];
    if (!rt || rt.cooldownSec > 0 || rt.ammo <= 0) continue;

    const muzzlePos = hpPosWorld(ship, hp);
    const boreDir = hpDirWorld(ship, hp);
    let fireDir = boreDir;

    if (target) {
      const leadDir = computeLeadDirection(
        muzzlePos,
        ship.velocity,
        target.position,
        target.velocity,
        spec.muzzleSpeedMps
      );
      // Slight fine magnetic trim within hardpoint gimbal cone (or generous 12 deg auto-lead for smooth playability)
      const trimLimitCos = Math.cos((Math.max(hp.arcDeg ?? 4, 12) * Math.PI) / 180);
      if (dotVec3(boreDir, leadDir) >= trimLimitCos) {
        fireDir = leadDir;
      }
    }

    const slugVel = addScaledVec3(ship.velocity, fireDir, spec.muzzleSpeedMps);
    const proj: ProjectileState = {
      id: `slug-${state.nextEntitySeq++}`,
      kind: 'railgun',
      ownerShipId: ship.id,
      faction: ship.faction,
      targetShipId: target?.id ?? null,
      position: addScaledVec3(muzzlePos, fireDir, 2.0),
      prevPosition: muzzlePos,
      velocity: slugVel,
      acceleration: { x: 0, y: 0, z: 0 },
      ageSec: 0,
      maxLifeSec: 12.0,
      fuelDvRemainingMps: 0,
      thrustMps2: 0,
      armed: true,
      hp: 1000,
      damageMJ: spec.damageMJ,
    };
    state.projectiles.push(proj);

    // Physical recoil momentum conservation
    const wetMass = ship.dryMassKg + ship.propellantMassKg;
    const recoilDv = (spec.slugMassKg * spec.muzzleSpeedMps) / wetMass;
    ship.velocity = addScaledVec3(ship.velocity, fireDir, -recoilDv);

    injectHeatPulseJ(ship, spec.wasteHeatJ);
    rt.ammo -= 1;
    rt.cooldownSec = spec.cooldownSec;
    firedCount++;
  }

  if (firedCount > 0) {
    pushTacticalLog(
      state,
      'weapon',
      `${ship.name.toUpperCase()} RAILGUN SALVO ×${firedCount} (${(spec.muzzleSpeedMps / 1000).toFixed(1)} km/s)`
    );
  }
  return firedCount;
}

/**
 * Cold-launches `count` homing anti-ship torpedoes from available `hp_vls_*` banks on `shipId`.
 */
export function fireTorpedoSalvo(state: SimulationState, shipId: string, count = 1): number {
  const ship = state.ships.find((s) => s.id === shipId && !s.destroyed);
  if (!ship) return 0;
  const bp = getShipBlueprint(ship.blueprintId);
  const spec = bp.weapons.torpedo;
  if (!spec) return 0;

  const target = ship.targetShipId
    ? state.ships.find((s) => s.id === ship.targetShipId && !s.destroyed)
    : state.ships.find((s) => s.id !== ship.id && s.faction !== ship.faction && !s.destroyed);

  let launched = 0;
  for (const hp of bp.hardpoints) {
    if (hp.kind !== 'vls' || launched >= count) continue;
    const rt = ship.hardpoints[hp.id];
    if (!rt || rt.cooldownSec > 0 || rt.ammo <= 0) continue;

    const launchPos = hpPosWorld(ship, hp);
    const ejectDir = hpDirWorld(ship, hp);
    const torpVel = addScaledVec3(ship.velocity, ejectDir, spec.ejectSpeedMps);

    const proj: ProjectileState = {
      id: `torp-${state.nextEntitySeq++}`,
      kind: 'torpedo',
      ownerShipId: ship.id,
      faction: ship.faction,
      targetShipId: target?.id ?? null,
      position: addScaledVec3(launchPos, ejectDir, 2.5),
      prevPosition: launchPos,
      velocity: torpVel,
      acceleration: { x: 0, y: 0, z: 0 },
      ageSec: 0,
      maxLifeSec: 120.0,
      fuelDvRemainingMps: spec.deltaVMps,
      thrustMps2: spec.thrustMps2,
      armed: false,
      hp: 32,
      damageMJ: spec.damageMJ,
    };
    state.projectiles.push(proj);

    rt.ammo -= 1;
    rt.cooldownSec = spec.cooldownSec;
    launched++;
  }

  if (launched > 0) {
    pushTacticalLog(
      state,
      'weapon',
      `${ship.name.toUpperCase()} TORPEDO LAUNCH ×${launched}${target ? ` -> ${target.name.toUpperCase()}` : ''}`
    );
  }
  return launched;
}

/**
 * Detaches a folded Specter stealth drone from a carrier's `hp_dock_01..08` bay, fires cold-gas
 * radial separation thrusters, unfolds its side radiators from +/-76 deg to 0 deg, and spawns
 * it as a full controllable N-body vessel in `state.ships`.
 */
export function deployDockedDrone(
  state: SimulationState,
  carrierId: string,
  bayIndex?: number
): { ship: ShipState; bayIdx: number; dockHardpointId: string } | null {
  const carrier = state.ships.find((s) => s.id === carrierId && !s.destroyed);
  if (!carrier || carrier.dockedBays.length === 0) return null;

  const idx =
    bayIndex !== undefined
      ? carrier.dockedBays[bayIndex]
        ? bayIndex
        : -1
      : carrier.dockedBays.findIndex((occupied) => occupied);
  if (idx < 0) return null;

  const carrierBp = getShipBlueprint(carrier.blueprintId);
  const dockHps = carrierBp.hardpoints.filter((h) => h.kind === 'dock');
  const dockHp = dockHps[idx];
  if (!dockHp) return null;

  // Mark bay empty
  carrier.dockedBays[idx] = false;

  // Compute exact flush docked pose in carrier local space matching tryMountDockedSpecters:
  // dockHp local +Y = dockHp.direction (radial out); Specter is rotated pi around Z inside dockHp
  // with local offset (0, +1.85, +0.50).
  const radLocal: Vec3 = {
    x: dockHp.direction[0],
    y: dockHp.direction[1],
    z: dockHp.direction[2],
  };
  const spawnLocalPos: Vec3 = {
    x: dockHp.position[0] + radLocal.x * SPECTER_DOCK_OFFSET_Y,
    y: dockHp.position[1] + radLocal.y * SPECTER_DOCK_OFFSET_Y,
    z: dockHp.position[2] + radLocal.z * SPECTER_DOCK_OFFSET_Y + SPECTER_DOCK_OFFSET_Z,
  };

  const spawnWorldPos = localPointToWorld(carrier.position, carrier.orientation, spawnLocalPos);
  const radialOutWorld = normalizeVec3(quatRotateVec(carrier.orientation, radLocal));

  // Dock roll angle phi maps (0, 1, 0) -> (radLocal.x, radLocal.y, 0); +pi flips dorsal collar onto clamp
  const dockRollRad = Math.atan2(-radLocal.x, radLocal.y) + Math.PI;
  const localDroneQuat = quatFromAxisAngle({ x: 0, y: 0, z: 1 }, dockRollRad);
  const spawnWorldQuat = multiplyQuat(carrier.orientation, localDroneQuat);

  const spawnWorldVel = addScaledVec3(carrier.velocity, radialOutWorld, DRONE_EJECT_SPEED_MPS);

  const existingSpecters = state.ships.filter((s) => s.blueprintId === SPECTER_DRONE.id).length;
  const callsignNum = String(existingSpecters + 1).padStart(2, '0');
  const droneId = `specter-${callsignNum}-${state.nextEntitySeq++}`;
  const droneName = `Specter-${callsignNum}`;

  const drone = createShipState({
    id: droneId,
    name: droneName,
    blueprint: SPECTER_DRONE,
    faction: carrier.faction,
    position: spawnWorldPos,
    velocity: spawnWorldVel,
    orientation: spawnWorldQuat,
    coreTempK: 305,
    radiatorDeployed: 0.0, // Starts folded flush at +/-76 deg!
    radiatorTarget: 1.0,   // Immediately unfolds side radiators upon separation!
    targetShipId: carrier.targetShipId,
    parentCarrierId: carrier.id,
  });

  // Trigger brief cold-gas separation RCS puffs on the newly released drone
  for (const rcsKey of Object.keys(drone.rcsThrustMask)) {
    drone.rcsThrustMask[rcsKey] = 0.85;
  }

  state.ships.push(drone);
  pushTacticalLog(
    state,
    'drone',
    `${carrier.name.toUpperCase()} DEPLOYED ${droneName.toUpperCase()} FROM BAY 0${idx + 1} (RADIATORS UNFOLDING)`
  );

  return { ship: drone, bayIdx: idx, dockHardpointId: dockHp.id };
}

/**
 * Main per-substep combat update:
 * - Updates weapon cooldowns & turret tracking directions
 * - Evaluates continuous-wave lasers (missile PD + diffraction-limited ship ablation + waste heat)
 * - Evaluates autonomous 6-barrel kinetic PDC bursts
 * - Resolves swept float64 segment-sphere hits for railgun slugs, PDC rounds, and torpedoes
 *
 * Returns a Map<shipId, laserWasteHeatWatts> consumed by `stepShipThermal`.
 */
export function stepCombat(state: SimulationState, dtSec: number): Map<string, number> {
  const laserHeatW = new Map<string, number>();
  state.activeBeams.length = 0;

  // 1. Update cooldowns & turret aim/firing per ship
  for (const ship of state.ships) {
    if (ship.destroyed) {
      ship.laserFireActive = false;
      continue;
    }
    const bp = getShipBlueprint(ship.blueprintId);
    let shipLaserWasteW = 0;

    for (const hp of bp.hardpoints) {
      const rt = ship.hardpoints[hp.id];
      if (!rt) continue;
      rt.cooldownSec = Math.max(0, rt.cooldownSec - dtSec);
      rt.firing = false;

      if (hp.kind !== 'laser_pd' && hp.kind !== 'pdc') continue;

      const mountWorld = hpPosWorld(ship, hp);
      const isLaser = hp.kind === 'laser_pd';
      const laserSpec = bp.weapons.laser;
      const pdcSpec = bp.weapons.pdc;
      const maxRange = isLaser ? (laserSpec?.maxRangeM ?? 10_000) : (pdcSpec?.pdRangeM ?? 2600);

      // Priority 1: Auto-PD intercepts nearest hostile incoming torpedo inside range & arc
      let bestTorp: ProjectileState | null = null;
      let bestTorpDist = maxRange;
      if (ship.autoPdEnabled) {
        for (const p of state.projectiles) {
          if (p.kind !== 'torpedo' || p.faction === ship.faction || p.hp <= 0) continue;
          const d = distanceVec3(mountWorld, p.position);
          if (d >= bestTorpDist) continue;
          const dir = normalizeVec3(subVec3(p.position, mountWorld));
          if (!isDirectionInHardpointArc(ship, hp, dir)) continue;
          bestTorp = p;
          bestTorpDist = d;
        }
      }

      if (bestTorp) {
        if (isLaser && laserSpec) {
          const dir = normalizeVec3(subVec3(bestTorp.position, mountWorld));
          rt.aimWorldDir = dir;
          const throttleScale = ship.thermalThrottled ? 0.35 : 1.0;
          const spotRadius =
            1.22 * (laserSpec.wavelengthM * Math.max(100, bestTorpDist)) / laserSpec.apertureDiameterM;
          const spotArea = Math.PI * spotRadius * spotRadius;
          const irradianceMWm2 = ((laserSpec.opticalPowerW * throttleScale) / 1e6) / Math.max(0.015, spotArea);
          const torpDamage = clamp(irradianceMWm2 * 1.1, 20, 120) * dtSec;
          bestTorp.hp -= torpDamage;
          rt.firing = true;
          shipLaserWasteW += (laserSpec.opticalPowerW * throttleScale) * (1 / laserSpec.efficiency - 1);

          state.activeBeams.push({
            ownerShipId: ship.id,
            hardpointId: hp.id,
            originWorld: mountWorld,
            hitWorld: { ...bestTorp.position },
            targetId: bestTorp.id,
            intensityNorm: clamp(throttleScale * 0.95, 0.25, 1),
            powerMW: (laserSpec.opticalPowerW * throttleScale) / 1e6,
          });

          if (bestTorp.hp <= 0) {
            state.impacts.push({
              id: state.nextEntitySeq++,
              position: { ...bestTorp.position },
              normal: scaleVec3(dir, -1),
              kind: 'intercept',
              radiusM: 16,
              ageSec: 0,
              durationSec: 0.65,
            });
            pushTacticalLog(state, 'weapon', `${ship.name.toUpperCase()} LASER PD INTERCEPTED TORPEDO`);
          }
          continue;
        } else if (!isLaser && pdcSpec) {
          const leadDir = computeLeadDirection(
            mountWorld,
            ship.velocity,
            bestTorp.position,
            bestTorp.velocity,
            pdcSpec.muzzleSpeedMps
          );
          rt.aimWorldDir = leadDir;
          if (rt.cooldownSec <= 0 && rt.ammo > 0) {
            firePdcRound(state, ship, mountWorld, leadDir, pdcSpec, bestTorp.id);
            rt.ammo -= 1;
            rt.cooldownSec = pdcSpec.fireIntervalSec;
            rt.firing = true;
          }
          continue;
        }
      }

      // Priority 2: Track locked target ship (and fire lasers if laserFireActive, or PDC if hostile & in close range)
      const lockedTarget = ship.targetShipId
        ? state.ships.find((s) => s.id === ship.targetShipId && !s.destroyed && s.id !== ship.id)
        : undefined;

      if (lockedTarget) {
        const toTarget = subVec3(lockedTarget.position, mountWorld);
        const dist = lengthVec3(toTarget);
        const dir = normalizeVec3(toTarget);
        if (isDirectionInHardpointArc(ship, hp, dir)) {
          rt.aimWorldDir = dir;

          if (isLaser && laserSpec && ship.laserFireActive && dist <= laserSpec.maxRangeM) {
            const throttleScale = ship.thermalThrottled ? 0.35 : 1.0;
            const targetBp = getShipBlueprint(lockedTarget.blueprintId);
            const hitSurface = addScaledVec3(
              lockedTarget.position,
              scaleVec3(dir, -1),
              targetBp.boundingRadiusM * 0.72
            );
            // Real diffraction-limited spot radius r = 1.22 * lambda * d / D
            const spotRadius =
              1.22 * (laserSpec.wavelengthM * Math.max(150, dist)) / laserSpec.apertureDiameterM;
            // Effective intensity falloff with range (strong up to ~12 km on 1.8m YAL-1 mirror)
            const refSpot = 0.008;
            const focusFactor = clamp((refSpot * refSpot) / Math.max(refSpot * refSpot, spotRadius * spotRadius), 0.12, 1.0);
            const opticalMW = (laserSpec.opticalPowerW * throttleScale) / 1e6;
            const deliveredMJ = opticalMW * focusFactor * 1.45 * dtSec;

            applyDamageToShip(state, lockedTarget, deliveredMJ, dir, hitSurface, 'laser_ablation');
            rt.firing = true;
            shipLaserWasteW += (laserSpec.opticalPowerW * throttleScale) * (1 / laserSpec.efficiency - 1);

            state.activeBeams.push({
              ownerShipId: ship.id,
              hardpointId: hp.id,
              originWorld: mountWorld,
              hitWorld: hitSurface,
              targetId: lockedTarget.id,
              intensityNorm: clamp(focusFactor * throttleScale, 0.22, 1.0),
              powerMW: opticalMW * focusFactor,
            });
          } else if (
            !isLaser &&
            pdcSpec &&
            ship.autoPdEnabled &&
            lockedTarget.faction !== ship.faction &&
            state.opforAiEnabled &&
            dist <= pdcSpec.pdRangeM
          ) {
            const leadDir = computeLeadDirection(
              mountWorld,
              ship.velocity,
              lockedTarget.position,
              lockedTarget.velocity,
              pdcSpec.muzzleSpeedMps
            );
            rt.aimWorldDir = leadDir;
            if (rt.cooldownSec <= 0 && rt.ammo > 0) {
              firePdcRound(state, ship, mountWorld, leadDir, pdcSpec, lockedTarget.id);
              rt.ammo -= 1;
              rt.cooldownSec = pdcSpec.fireIntervalSec;
              rt.firing = true;
            }
          }
        } else {
          rt.aimWorldDir = null;
        }
      } else {
        rt.aimWorldDir = null;
      }
    }

    if (shipLaserWasteW > 0) {
      laserHeatW.set(ship.id, shipLaserWasteW);
    }
  }

  // 2. Swept collision resolution & projectile lifetime pruning
  for (let i = state.projectiles.length - 1; i >= 0; i--) {
    const p = state.projectiles[i];
    if (p.ageSec >= p.maxLifeSec || p.hp <= 0) {
      state.projectiles.splice(i, 1);
      continue;
    }

    // Check PDC kinetic bursts against hostile torpedoes (18 m proximity flak intercept envelope)
    if (p.kind === 'pdc') {
      let intercepted = false;
      for (let j = state.projectiles.length - 1; j >= 0; j--) {
        if (i === j) continue;
        const other = state.projectiles[j];
        if (other.kind !== 'torpedo' || other.faction === p.faction || other.hp <= 0) continue;
        const { distSq, closest } = segmentPointDistanceSq(p.prevPosition, p.position, other.position);
        if (distSq <= 18 * 18) {
          other.hp -= p.damageMJ;
          intercepted = true;
          if (other.hp <= 0) {
            state.impacts.push({
              id: state.nextEntitySeq++,
              position: closest,
              normal: normalizeVec3(subVec3(p.prevPosition, p.position)),
              kind: 'intercept',
              radiusM: 18,
              ageSec: 0,
              durationSec: 0.7,
            });
            pushTacticalLog(state, 'weapon', `PDC BURST INTERCEPTED HOSTILE TORPEDO`);
          }
          break;
        }
      }
      if (intercepted) {
        state.projectiles.splice(i, 1);
        continue;
      }
    }

    // Check swept segment against all live ships (except owner during arming / own launch)
    let hitShip = false;
    for (const target of state.ships) {
      if (target.destroyed || target.id === p.ownerShipId) continue;
      if (p.kind === 'torpedo' && !p.armed && p.ageSec < 0.6) continue;
      const bp = getShipBlueprint(target.blueprintId);
      const hitRadius = bp.boundingRadiusM + (p.kind === 'torpedo' ? 10 : 3);
      const { distSq, closest } = segmentPointDistanceSq(p.prevPosition, p.position, target.position);
      if (distSq <= hitRadius * hitRadius) {
        const incomingDir = normalizeVec3(subVec3(p.velocity, target.velocity));
        const label = p.kind === 'railgun' ? 'RAILGUN' : p.kind === 'torpedo' ? 'TORPEDO' : 'PDC';
        applyDamageToShip(
          state,
          target,
          p.damageMJ,
          incomingDir,
          closest,
          p.kind === 'torpedo' ? 'torpedo' : 'kinetic',
          label
        );
        hitShip = true;
        break;
      }
    }

    if (hitShip) {
      state.projectiles.splice(i, 1);
    }
  }

  return laserHeatW;
}

function firePdcRound(
  state: SimulationState,
  ship: ShipState,
  mountWorld: Vec3,
  aimDir: Vec3,
  spec: NonNullable<ReturnType<typeof getShipBlueprint>['weapons']['pdc']>,
  targetId: string | null
): void {
  // Tiny realistic rotary-barrel angular dispersion (~3.5 mrad)
  const spread = 0.0035;
  const noisyDir = normalizeVec3({
    x: aimDir.x + (Math.random() - 0.5) * spread,
    y: aimDir.y + (Math.random() - 0.5) * spread,
    z: aimDir.z + (Math.random() - 0.5) * spread,
  });
  state.projectiles.push({
    id: `pdc-${state.nextEntitySeq++}`,
    kind: 'pdc',
    ownerShipId: ship.id,
    faction: ship.faction,
    targetShipId: targetId,
    position: addScaledVec3(mountWorld, noisyDir, 3.5),
    prevPosition: mountWorld,
    velocity: addScaledVec3(ship.velocity, noisyDir, spec.muzzleSpeedMps),
    acceleration: { x: 0, y: 0, z: 0 },
    ageSec: 0,
    maxLifeSec: 2.2,
    fuelDvRemainingMps: 0,
    thrustMps2: 0,
    armed: true,
    hp: 100,
    damageMJ: spec.damageMJ,
  });
}
