import { getShipBlueprint, type ShipBlueprint } from '../data/shipSchema.ts';
import { PHYSICAL_CONSTANTS, type ShipState } from './types.ts';
import { clamp } from './vec3.ts';

const EMISSIVITY = 0.88;
const EQUILIBRIUM_TEMP_K = 265;
const MIN_HULL_RADIATION_FRACTION = 0.04;

export interface BlackbodyEmission {
  r: number;
  g: number;
  b: number;
  intensity: number;
}

/**
 * Computes two-sided Stefan-Boltzmann radiative power dissipated to deep space (Watts).
 */
export function computeRadiativePowerW(
  blueprint: ShipBlueprint,
  coreTempK: number,
  radiatorDeployed: number
): number {
  const effectiveAreaM2 =
    blueprint.thermal.radiatorAreaM2 *
    (MIN_HULL_RADIATION_FRACTION + clamp(radiatorDeployed, 0, 1));
  const t4 = Math.pow(Math.max(coreTempK, EQUILIBRIUM_TEMP_K), 4);
  const tEq4 = Math.pow(EQUILIBRIUM_TEMP_K, 4);
  // Factor of 2 accounts for both sides of thin planar space radiator panels radiating to vacuum
  return 2 * EMISSIVITY * PHYSICAL_CONSTANTS.STEFAN_BOLTZMANN * effectiveAreaM2 * Math.max(0, t4 - tEq4);
}

/**
 * Adds an instantaneous heat pulse (Joules) directly into a ship's thermal loop (e.g., railgun capacitor dump).
 */
export function injectHeatPulseJ(ship: ShipState, energyJ: number): void {
  if (ship.destroyed || energyJ <= 0) return;
  const bp = getShipBlueprint(ship.blueprintId);
  ship.coreTempK = clamp(
    ship.coreTempK + energyJ / bp.thermal.thermalCapacityJK,
    EQUILIBRIUM_TEMP_K,
    bp.thermal.maxCoreTempK * 1.12
  );
}

/**
 * Advances radiator deployment kinematics and core thermal balance for a single ship over `dtSec`.
 * `extraHeatPowerW` captures active combat laser waste heat during this tick.
 */
export function stepShipThermal(ship: ShipState, dtSec: number, extraHeatPowerW = 0): void {
  if (ship.destroyed || dtSec <= 0) return;
  const bp = getShipBlueprint(ship.blueprintId);

  // Smoothly animate radiator deployment/retraction toward commanded target
  const maxDelta = bp.radiatorRig.deploySpeedPerSec * dtSec;
  const diff = clamp(ship.radiatorTarget, 0, 1) - ship.radiatorDeployed;
  if (Math.abs(diff) <= maxDelta) {
    ship.radiatorDeployed = clamp(ship.radiatorTarget, 0, 1);
  } else {
    ship.radiatorDeployed = clamp(ship.radiatorDeployed + Math.sign(diff) * maxDelta, 0, 1);
  }

  // Idle reactor baseline (~1.2% of max radiator rejection keeps rest temp around ~330-370 K)
  const idleHeatW = bp.thermal.reactorPowerW * 0.015;
  const driveHeatW = bp.thermal.driveWasteHeatW * clamp(ship.throttle, 0, 1);
  const powerInW = idleHeatW + driveHeatW + Math.max(0, extraHeatPowerW);

  // Sub-step integration keeps T^4 radiative cooling unconditionally stable even at high time warp
  const maxStep = 0.5;
  const steps = Math.max(1, Math.min(40, Math.ceil(dtSec / maxStep)));
  const subDt = dtSec / steps;
  for (let i = 0; i < steps; i++) {
    const powerOutW = computeRadiativePowerW(bp, ship.coreTempK, ship.radiatorDeployed);
    const dT = ((powerInW - powerOutW) / bp.thermal.thermalCapacityJK) * subDt;
    ship.coreTempK = clamp(
      ship.coreTempK + dT,
      EQUILIBRIUM_TEMP_K,
      bp.thermal.maxCoreTempK * 1.08
    );
  }

  // Hysteresis thermal protection threshold prevents rapid flicker at limit
  const highThresh = bp.thermal.maxCoreTempK * 0.93;
  const clearThresh = bp.thermal.maxCoreTempK * 0.84;
  if (ship.coreTempK >= highThresh) {
    ship.thermalThrottled = true;
  } else if (ship.coreTempK <= clearThresh) {
    ship.thermalThrottled = false;
  }
}

/**
 * Physically inspired Planckian blackbody emission ramp for carbon-carbon & graphene radiators.
 * Returns zero emission below 520 K so idle vessels stay completely dark at rest per GLB_SHIP_SPEC.md.
 */
export function temperatureToBlackbodyRGB(tempK: number): BlackbodyEmission {
  if (tempK <= 520) {
    return { r: 0, g: 0, b: 0, intensity: 0 };
  }

  // Normalized thermal progression: 520 K (barely visible ember) -> 1650 K (bright yellow-white)
  const t = clamp((tempK - 520) / (1650 - 520), 0, 1);

  let r: number;
  let g: number;
  let b: number;

  if (t < 0.35) {
    // 520 K -> 915 K: deep dull crimson -> cherry red
    const u = t / 0.35;
    r = 0.25 + 0.75 * u;
    g = 0.02 + 0.10 * u * u;
    b = 0.0;
  } else if (t < 0.72) {
    // 915 K -> 1335 K: cherry red -> molten glowing orange
    const u = (t - 0.35) / 0.37;
    r = 1.0;
    g = 0.12 + 0.48 * u;
    b = 0.02 * u;
  } else {
    // 1335 K -> 1650 K: molten orange -> incandescent amber-white
    const u = (t - 0.72) / 0.28;
    r = 1.0;
    g = 0.60 + 0.34 * u;
    b = 0.02 + 0.56 * u * u;
  }

  // Non-linear luminous perception curve (T^3.2-like visual ramp)
  const intensity = Math.pow(t, 1.55) * 4.2;
  return { r, g, b, intensity };
}
