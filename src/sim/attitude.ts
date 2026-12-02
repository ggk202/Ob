import { getShipBlueprint } from '../data/shipSchema.ts';
import type { GravityBody, ShipState, Vec3 } from './types.ts';
import {
  clamp,
  crossVec3,
  dotVec3,
  integrateQuatLocalOmega,
  lengthVec3,
  normalizeVec3,
  quatRotateVec,
  scaleVec3,
  subVec3,
  worldToLocalVec,
} from './vec3.ts';

const LOCAL_FORWARD: Vec3 = { x: 0, y: 0, z: -1 };

/**
 * Returns the ship's current forward (-Z) unit vector in float64 world space.
 */
export function getShipForwardWorld(ship: ShipState): Vec3 {
  return normalizeVec3(quatRotateVec(ship.orientation, LOCAL_FORWARD), LOCAL_FORWARD);
}

/**
 * Computes desired world-space forward (-Z) direction for the ship's current AttitudeMode.
 */
export function getDesiredForwardWorld(
  ship: ShipState,
  refBody: GravityBody,
  ships: readonly ShipState[]
): Vec3 | null {
  if (ship.attitudeMode === 'manual') return null;

  if (ship.attitudeMode === 'prograde' || ship.attitudeMode === 'retrograde') {
    const relVel = subVec3(ship.velocity, refBody.velocity);
    if (lengthVec3(relVel) < 1e-3) return null;
    const pro = normalizeVec3(relVel);
    return ship.attitudeMode === 'prograde' ? pro : scaleVec3(pro, -1);
  }

  if (ship.attitudeMode === 'burn' && ship.maneuver) {
    const dv = ship.maneuver.remainingDvWorld;
    if (lengthVec3(dv) > 1e-3) {
      return normalizeVec3(dv);
    }
    return null;
  }

  if (ship.attitudeMode === 'target' && ship.targetShipId) {
    const target = ships.find((s) => s.id === ship.targetShipId && !s.destroyed);
    if (!target) return null;
    const toTarget = subVec3(target.position, ship.position);
    const dist = lengthVec3(toTarget);
    if (dist < 1) return null;

    // Include first-order railgun lead bias if ship carries spinal/bow railguns
    const bp = getShipBlueprint(ship.blueprintId);
    if (bp.weapons.railgun) {
      const tof = dist / bp.weapons.railgun.muzzleSpeedMps;
      const relVel = subVec3(target.velocity, ship.velocity);
      const leadPos = {
        x: toTarget.x + relVel.x * tof,
        y: toTarget.y + relVel.y * tof,
        z: toTarget.z + relVel.z * tof,
      };
      return normalizeVec3(leadPos);
    }
    return normalizeVec3(toTarget);
  }

  return null;
}

/**
 * Computes angular error (radians) between the ship's current -Z nose and a desired world unit vector.
 */
export function getForwardAlignmentErrorRad(ship: ShipState, desiredForwardWorld: Vec3): number {
  const currentFwd = getShipForwardWorld(ship);
  const d = clamp(dotVec3(currentFwd, normalizeVec3(desiredForwardWorld)), -1, 1);
  return Math.acos(d);
}

/**
 * Critically damped PD attitude controller with physically projected RCS thruster puff masks.
 * Projects commanded local torque onto every `hp_rcs_*` thruster's moment arm (r x (-exhaustDir))
 * so the exact physically correct RCS nozzles fire during pitch, yaw, roll, and rotational braking.
 */
export function stepShipAttitude(
  ship: ShipState,
  refBody: GravityBody,
  ships: readonly ShipState[],
  dtSec: number
): void {
  if (ship.destroyed || dtSec <= 0) {
    for (const k of Object.keys(ship.rcsThrustMask)) {
      ship.rcsThrustMask[k] = 0;
    }
    return;
  }

  const bp = getShipBlueprint(ship.blueprintId);
  const maxRate = bp.turnRateRadPerSec;
  const maxAccel = maxRate * 2.2;

  const desiredWorld = getDesiredForwardWorld(ship, refBody, ships);

  let cmdTorqueLocal: Vec3 = { x: 0, y: 0, z: 0 };

  if (desiredWorld) {
    const desiredLocal = normalizeVec3(worldToLocalVec(ship.orientation, desiredWorld));
    // Rotation axis in local frame from LOCAL_FORWARD (0, 0, -1) to desiredLocal:
    // cross((0,0,-1), (dx,dy,dz)) = (dy, -dx, 0)
    const axisErr = crossVec3(LOCAL_FORWARD, desiredLocal);
    const sinAngle = lengthVec3(axisErr);
    const cosAngle = clamp(dotVec3(LOCAL_FORWARD, desiredLocal), -1, 1);
    const angle = Math.atan2(sinAngle, cosAngle);

    let rotErr: Vec3;
    if (sinAngle > 1e-6) {
      rotErr = scaleVec3(axisErr, angle / sinAngle);
    } else if (cosAngle < 0) {
      // Exact 180-deg flip: break symmetry cleanly via local +Y yaw
      rotErr = { x: 0, y: Math.PI, z: 0 };
    } else {
      rotErr = { x: 0, y: 0, z: 0 };
    }

    // Desired local angular velocity proportional to attitude error, clamped to ship turn rate
    const kp = 1.9;
    let desiredOmega: Vec3 = {
      x: rotErr.x * kp,
      y: rotErr.y * kp,
      z: 0, // Zero roll rate
    };
    const wMag = lengthVec3(desiredOmega);
    if (wMag > maxRate) {
      desiredOmega = scaleVec3(desiredOmega, maxRate / wMag);
    }

    // PD angular acceleration command to drive angularVelocity -> desiredOmega
    const kd = 4.2;
    cmdTorqueLocal = {
      x: clamp((desiredOmega.x - ship.angularVelocity.x) * kd, -maxAccel, maxAccel),
      y: clamp((desiredOmega.y - ship.angularVelocity.y) * kd, -maxAccel, maxAccel),
      z: clamp(-ship.angularVelocity.z * kd, -maxAccel, maxAccel),
    };
  } else {
    // Manual mode: smoothly damp residual angular spin via RCS
    const kd = 3.5;
    cmdTorqueLocal = {
      x: clamp(-ship.angularVelocity.x * kd, -maxAccel, maxAccel),
      y: clamp(-ship.angularVelocity.y * kd, -maxAccel, maxAccel),
      z: clamp(-ship.angularVelocity.z * kd, -maxAccel, maxAccel),
    };
  }

  // Integrate local angular velocity & quaternion orientation
  const subDt = Math.min(dtSec, 0.25);
  ship.angularVelocity = {
    x: clamp(ship.angularVelocity.x + cmdTorqueLocal.x * subDt, -maxRate * 1.4, maxRate * 1.4),
    y: clamp(ship.angularVelocity.y + cmdTorqueLocal.y * subDt, -maxRate * 1.4, maxRate * 1.4),
    z: clamp(ship.angularVelocity.z + cmdTorqueLocal.z * subDt, -maxRate * 1.4, maxRate * 1.4),
  };

  if (lengthVec3(ship.angularVelocity) < 1e-4 && lengthVec3(cmdTorqueLocal) < 1e-4) {
    ship.angularVelocity.x = 0;
    ship.angularVelocity.y = 0;
    ship.angularVelocity.z = 0;
  } else {
    ship.orientation = integrateQuatLocalOmega(ship.orientation, ship.angularVelocity, dtSec);
  }

  // Project commanded torque onto each `hp_rcs_*` thruster's physical torque axis: tau_i = r_i x (-d_exhaust_i)
  const torqueMag = lengthVec3(cmdTorqueLocal);
  const normThreshold = maxAccel * 0.04;
  for (const hp of bp.hardpoints) {
    if (hp.kind !== 'rcs') continue;
    if (torqueMag <= normThreshold) {
      ship.rcsThrustMask[hp.id] = 0;
      continue;
    }
    const rVec: Vec3 = { x: hp.position[0], y: hp.position[1], z: hp.position[2] };
    // Thrust force is opposite the exhaust direction
    const fVec: Vec3 = { x: -hp.direction[0], y: -hp.direction[1], z: -hp.direction[2] };
    const rcsTorque = crossVec3(rVec, fVec);
    const rcsLen = lengthVec3(rcsTorque);
    if (rcsLen <= 1e-5) {
      ship.rcsThrustMask[hp.id] = 0;
      continue;
    }
    const alignment = dotVec3(rcsTorque, cmdTorqueLocal) / (rcsLen * torqueMag);
    if (alignment > 0.15) {
      const intensity = clamp(alignment * (torqueMag / (maxAccel * 0.45)), 0, 1);
      ship.rcsThrustMask[hp.id] = intensity;
    } else {
      ship.rcsThrustMask[hp.id] = 0;
    }
  }
}
