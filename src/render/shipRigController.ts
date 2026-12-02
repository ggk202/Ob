import * as THREE from 'three';
import type { ShipBlueprint } from '../data/shipSchema.ts';
import { temperatureToBlackbodyRGB } from '../sim/thermal.ts';
import type { ShipState } from '../sim/types.ts';
import type { LoadedShipModel, TurretRig } from './shipLoader.ts';

const tmpShipQuat = new THREE.Quaternion();
const tmpBaseQuat = new THREE.Quaternion();
const tmpInvTotalQuat = new THREE.Quaternion();
const tmpDir = new THREE.Vector3();
const tmpAxisY = new THREE.Vector3(0, 1, 0);
const tmpSwingQuat = new THREE.Quaternion();

function shortestAngleDiff(fromRad: number, toRad: number): number {
  let d = (toRad - fromRad) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

function stepAngleToward(current: number, target: number, maxStep: number): number {
  const diff = shortestAngleDiff(current, target);
  if (Math.abs(diff) <= maxStep) return current + diff;
  return current + Math.sign(diff) * maxStep;
}

/**
 * Updates a single 2-axis articulated turret (`*_yaw` -> `*_pitch`) toward a world-space aim direction.
 * Handles both standard radial mounts (bore along local `-Z`) and Vanguard's axial nose laser (`+Y`).
 */
function updateTurretRig(
  rig: TurretRig,
  shipQuat: THREE.Quaternion,
  aimWorldDir: { x: number; y: number; z: number } | null,
  slewRateRadPerSec: number,
  dtSec: number
): void {
  let targetYaw = 0;
  let targetPitch = 0;

  if (aimWorldDir) {
    // Transform world aim direction into `baseNode`'s local coordinate frame
    tmpBaseQuat.copy(rig.baseNode.quaternion);
    tmpInvTotalQuat.copy(shipQuat).multiply(tmpBaseQuat).invert();
    tmpDir.set(aimWorldDir.x, aimWorldDir.y, aimWorldDir.z).applyQuaternion(tmpInvTotalQuat).normalize();

    if (rig.boreAxis === '+Y') {
      // Axial nose laser director (`hp_laser_05`): yaw rolls around +Y, pitch tilts off +Y toward +Z/-Z
      const horiz = Math.hypot(tmpDir.x, tmpDir.z);
      if (horiz > 1e-4) {
        targetYaw = Math.atan2(tmpDir.x, tmpDir.z);
      }
      const coneAngle = Math.acos(THREE.MathUtils.clamp(tmpDir.y, -1, 1));
      targetPitch = THREE.MathUtils.clamp(coneAngle, 0, THREE.MathUtils.degToRad(78));
    } else {
      // Standard radial turret (PDCs + flank YAL-1 / compact lasers):
      // yaw around local +Y (0 = forward -Z), pitch around local +X (+pitch lifts barrel toward +Y)
      targetYaw = Math.atan2(-tmpDir.x, -tmpDir.z);
      const horiz = Math.hypot(tmpDir.x, tmpDir.z);
      targetPitch = THREE.MathUtils.clamp(
        Math.atan2(tmpDir.y, horiz),
        THREE.MathUtils.degToRad(-5),
        THREE.MathUtils.degToRad(84)
      );
    }
  }

  const maxStep = slewRateRadPerSec * Math.max(0.001, dtSec);
  rig.currentYaw = stepAngleToward(rig.currentYaw, targetYaw, maxStep);
  rig.currentPitch = stepAngleToward(rig.currentPitch, targetPitch, maxStep);

  rig.yawNode.rotation.set(0, rig.currentYaw, 0);
  rig.pitchNode.rotation.set(rig.currentPitch, 0, 0);
}

/**
 * Synchronizes all mechanical rigs and PBR thermal materials on a LoadedShipModel from ShipState:
 * 1. Radiator deployment kinematics (`swing_y` flush folding on Specter, `retract_x` accordion retraction on capital ships)
 * 2. Blackbody thermal incandescence on per-instance cloned `RadiatorCarbon_Mat`
 * 3. Smooth 2-axis `*_yaw` / `*_pitch` turret tracking on all PDCs and combat lasers
 */
export function updateShipRigVisuals(
  loaded: LoadedShipModel,
  state: ShipState,
  blueprint: ShipBlueprint,
  realDtSec: number
): void {
  const deployed = THREE.MathUtils.clamp(state.radiatorDeployed, 0, 1);

  // 1. Radiator hinge folding / accordion retraction
  const rigSpec = blueprint.radiatorRig;
  for (const [radName, radNodes] of loaded.nodes.radiators.entries()) {
    const pivot = radNodes.pivot;
    if (!pivot) continue;

    if (rigSpec.mode === 'swing_y') {
      const stowedRad = THREE.MathUtils.degToRad(rigSpec.stowedAngleDeg ?? 76);
      const isPort = radName.includes('port');
      const foldAngle = (1 - deployed) * stowedRad * (isPort ? 1 : -1);
      tmpSwingQuat.setFromAxisAngle(tmpAxisY, foldAngle);
      pivot.quaternion.copy(radNodes.restQuat).multiply(tmpSwingQuat);
    } else {
      const minScaleX = rigSpec.minScaleX ?? 0.1;
      const sx = minScaleX + deployed * (1 - minScaleX);
      pivot.scale.set(sx, 1, 1);
    }
  }

  // 2. Per-vessel blackbody thermal glow on RadiatorCarbon_Mat
  const emission = temperatureToBlackbodyRGB(state.coreTempK);
  for (const mat of loaded.nodes.radiatorMaterials) {
    mat.emissive.setRGB(emission.r, emission.g, emission.b);
    mat.emissiveIntensity = emission.intensity;
  }

  // 3. Articulated 2-axis weapon turrets
  tmpShipQuat.set(
    state.orientation.x,
    state.orientation.y,
    state.orientation.z,
    state.orientation.w
  );

  for (const [hpId, turret] of loaded.nodes.turrets.entries()) {
    const rt = state.hardpoints[hpId];
    const isPdc = hpId.startsWith('hp_pdc');
    const slewRate = isPdc ? THREE.MathUtils.degToRad(160) : THREE.MathUtils.degToRad(90);
    updateTurretRig(turret, tmpShipQuat, rt?.aimWorldDir ?? null, slewRate, realDtSec);
  }
}
