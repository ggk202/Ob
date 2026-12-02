import { getShipBlueprint } from '../data/shipSchema.ts';
import { fireRailgunSalvo, fireTorpedoSalvo } from './combat.ts';
import type { SimulationState } from './types.ts';
import { distanceVec3 } from './vec3.ts';

/**
 * Lightweight tactical AI controller for OpFor ('red') vessels when `state.opforAiEnabled` is toggled ON.
 * Remains strictly passive until enabled by the player.
 */
export function stepTacticalAi(state: SimulationState, _dtSec: number): void {
  for (const ship of state.ships) {
    if (ship.destroyed) continue;
    // Never hijack player's currently controlled vessel or Blue ships
    if (ship.faction !== 'red' || ship.id === state.activeShipId) continue;

    if (!state.opforAiEnabled) {
      ship.laserFireActive = false;
      continue;
    }

    const bp = getShipBlueprint(ship.blueprintId);

    // Pick nearest live hostile Blue vessel
    let nearestTarget = state.ships.find(
      (s) => s.id === ship.targetShipId && s.faction !== ship.faction && !s.destroyed
    );
    if (!nearestTarget) {
      let bestDist = Infinity;
      for (const candidate of state.ships) {
        if (candidate.destroyed || candidate.faction === ship.faction) continue;
        const d = distanceVec3(ship.position, candidate.position);
        if (d < bestDist) {
          bestDist = d;
          nearestTarget = candidate;
        }
      }
      ship.targetShipId = nearestTarget?.id ?? null;
    }

    if (!nearestTarget) {
      ship.laserFireActive = false;
      ship.attitudeMode = 'prograde';
      continue;
    }

    // Manage thermal budget automatically
    ship.radiatorTarget = ship.coreTempK > 460 ? 1.0 : 0.65;
    ship.autoPdEnabled = true;

    const rangeM = distanceVec3(ship.position, nearestTarget.position);

    // Point nose armor + bow railguns + axial nose laser at target
    if (!ship.maneuver?.executing) {
      ship.attitudeMode = 'target';
    }

    // Engage YAL-1 combat lasers within effective range if not thermally throttled
    const laserRange = bp.weapons.laser?.maxRangeM ?? 0;
    ship.laserFireActive = laserRange > 0 && rangeM <= laserRange * 0.92 && !ship.thermalThrottled;

    // Periodic railgun & torpedo salvoes
    if (bp.weapons.railgun && rangeM <= 14_000 && !ship.thermalThrottled) {
      fireRailgunSalvo(state, ship.id);
    }

    if (bp.weapons.torpedo && rangeM <= 16_000 && rangeM >= 1_200) {
      const ownTorpsInFlight = state.projectiles.filter(
        (p) => p.kind === 'torpedo' && p.ownerShipId === ship.id
      ).length;
      if (ownTorpsInFlight < 2) {
        fireTorpedoSalvo(state, ship.id, 1);
      }
    }
  }
}
