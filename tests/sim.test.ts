import assert from 'node:assert/strict';
import test from 'node:test';
import { getShipBlueprint, STANDARD_GRAVITY_MPS2 } from '../src/data/shipSchema.ts';
import { getForwardAlignmentErrorRad, stepShipAttitude } from '../src/sim/attitude.ts';
import {
  applyDamageToShip,
  deployDockedDrone,
  fireRailgunSalvo,
  fireTorpedoSalvo,
  stepCombat,
} from '../src/sim/combat.ts';
import {
  createInitialSimulationState,
  predictManeuverTrajectory,
  solveInterceptBurn,
  startManeuverExecution,
  stepSimulation,
} from '../src/sim/nbody.ts';
import { stepShipThermal, temperatureToBlackbodyRGB } from '../src/sim/thermal.ts';
import {
  computeOrbitalRTNFrame,
  distanceVec3,
  dotVec3,
  lengthVec3,
  normalizeVec3,
  subVec3,
} from '../src/sim/vec3.ts';

test('Orbital RTN frame is orthonormal and right-handed', () => {
  const state = createInitialSimulationState('formation');
  const earth = state.bodies.find((b) => b.id === 'earth')!;
  const kestrel = state.ships.find((s) => s.id === 'kestrel-01')!;

  const rtn = computeOrbitalRTNFrame(
    kestrel.position,
    kestrel.velocity,
    earth.position,
    earth.velocity
  );

  assert.ok(Math.abs(lengthVec3(rtn.prograde) - 1) < 1e-9);
  assert.ok(Math.abs(lengthVec3(rtn.normal) - 1) < 1e-9);
  assert.ok(Math.abs(lengthVec3(rtn.radialOut) - 1) < 1e-9);
  assert.ok(Math.abs(dotVec3(rtn.prograde, rtn.normal)) < 1e-9);
  assert.ok(Math.abs(dotVec3(rtn.prograde, rtn.radialOut)) < 1e-9);
  assert.ok(Math.abs(dotVec3(rtn.normal, rtn.radialOut)) < 1e-9);
});

test('Thermal balance: zero emission at rest, glowing orange under burn, overheat throttle when retracted', () => {
  const state = createInitialSimulationState('formation');
  const helios = state.ships.find((s) => s.id === 'helios-01')!;

  // Rest temperature produces zero blackbody emission per GLB_SHIP_SPEC
  const restGlow = temperatureToBlackbodyRGB(helios.coreTempK);
  assert.equal(restGlow.intensity, 0);

  // Full fusion torch burn with deployed radiators equilibrates glowing warm orange without exceeding max limit
  helios.throttle = 1.0;
  helios.radiatorDeployed = 1.0;
  helios.radiatorTarget = 1.0;
  for (let i = 0; i < 60; i++) {
    stepShipThermal(helios, 1.0, 0);
  }
  assert.ok(helios.coreTempK > 1050 && helios.coreTempK < 1500, `Unexpected deployed temp: ${helios.coreTempK}`);
  const hotGlow = temperatureToBlackbodyRGB(helios.coreTempK);
  assert.ok(hotGlow.intensity > 1.0 && hotGlow.r > 0.9 && hotGlow.g > 0.2);

  // Retracting radiators under full fusion torch triggers thermalThrottled protection
  helios.radiatorTarget = 0.0;
  for (let i = 0; i < 20; i++) {
    stepShipThermal(helios, 1.0, 0);
  }
  assert.equal(helios.thermalThrottled, true);
});

test('Attitude controller slews ship onto target vector and activates physical RCS thruster masks', () => {
  const state = createInitialSimulationState('formation');
  const earth = state.bodies.find((b) => b.id === 'earth')!;
  const kestrel = state.ships.find((s) => s.id === 'kestrel-01')!;

  // Command retrograde flip (~180 deg from initial prograde orientation)
  kestrel.attitudeMode = 'retrograde';
  let sawRcsActive = false;
  for (let i = 0; i < 240; i++) {
    stepShipAttitude(kestrel, earth, state.ships, 0.1);
    if (Object.values(kestrel.rcsThrustMask).some((v) => v > 0.2)) {
      sawRcsActive = true;
    }
  }
  assert.equal(sawRcsActive, true, 'Expected physical RCS thrusters to fire during slew');

  const retroDir = normalizeVec3(subVec3(earth.velocity, kestrel.velocity));
  const errRad = getForwardAlignmentErrorRad(kestrel, retroDir);
  assert.ok(errRad < 0.03, `Expected alignment within ~1.7 deg, got ${(errRad * 180) / Math.PI} deg`);
});

test('Maneuver execution consumes Tsiolkovsky propellant and intercept solver closes 10.4 km Duel gap', () => {
  const duel = createInitialSimulationState('duel');
  assert.equal(duel.opforAiEnabled, false, 'OpFor AI must start passive by default');

  const helios = duel.ships.find((s) => s.id === 'helios-01')!;
  const vanguard = duel.ships.find((s) => s.id === 'vanguard-01')!;
  const initialDist = distanceVec3(helios.position, vanguard.position);
  assert.ok(initialDist > 9_500 && initialDist < 12_000);

  // Plot one-click intercept burn and check predicted closest approach drops sharply
  const solved = solveInterceptBurn(duel, helios.id, vanguard.id, 10, 180);
  assert.ok(solved !== null);
  const pred = predictManeuverTrajectory(
    duel,
    helios.id,
    { ...solved, leadTimeSec: 10 },
    { durationSec: 600, steps: 120, targetShipId: vanguard.id }
  );
  assert.ok(pred?.closestApproach);
  assert.ok(
    pred.closestApproach.distanceM < 2500,
    `Expected closest approach < 2.5 km, got ${pred.closestApproach.distanceM} m`
  );

  // Execute a clean 40 m/s prograde burn on Kestrel and verify Tsiolkovsky propellant consumption
  const form = createInitialSimulationState('formation');
  const kestrel = form.ships.find((s) => s.id === 'kestrel-01')!;
  const bp = getShipBlueprint(kestrel.blueprintId);
  const initialProp = kestrel.propellantMassKg;
  const wetMass = kestrel.dryMassKg + initialProp;
  const targetDv = 40;
  const expectedDm =
    wetMass * (1 - Math.exp(-targetDv / (bp.propulsion.ispSeconds * STANDARD_GRAVITY_MPS2)));

  startManeuverExecution(form, kestrel.id, targetDv, 0, 0, 0);
  for (let i = 0; i < 60; i++) {
    stepSimulation(form, 1.0);
  }
  assert.equal(kestrel.maneuver, null, 'Expected burn to complete cleanly');
  const actualDm = initialProp - kestrel.propellantMassKg;
  assert.ok(
    Math.abs(actualDm - expectedDm) / expectedDm < 0.05,
    `Propellant delta mismatch: actual=${actualDm.toFixed(1)} kg vs expected=${expectedDm.toFixed(1)} kg`
  );
});

test('Helios parasite drone deployment spawns controllable Specter with unfolding side radiators', () => {
  const state = createInitialSimulationState('formation');
  const helios = state.ships.find((s) => s.id === 'helios-01')!;
  assert.equal(helios.dockedBays.length, 8);
  assert.equal(helios.dockedBays.filter(Boolean).length, 8);

  const deployed = deployDockedDrone(state, helios.id);
  assert.ok(deployed !== null);
  assert.equal(helios.dockedBays.filter(Boolean).length, 7);
  assert.equal(deployed.ship.radiatorDeployed, 0.0);
  assert.equal(deployed.ship.radiatorTarget, 1.0);

  const initRel = subVec3(deployed.ship.position, helios.position);
  const initSep = lengthVec3(initRel);
  for (let i = 0; i < 25; i++) {
    stepSimulation(state, 0.2);
  }
  const afterRel = subVec3(deployed.ship.position, helios.position);
  const afterSep = lengthVec3(afterRel);
  const radialShift = distanceVec3(afterRel, initRel);
  assert.ok(radialShift > 28, `Expected >28 m radial separation drift in 5 s, got ${radialShift.toFixed(2)} m`);
  assert.ok(afterSep > initSep + 10, `Expected center-to-center separation to increase by >10 m, got ${(afterSep - initSep).toFixed(2)} m`);
  assert.ok(deployed.ship.radiatorDeployed > 0.99, 'Deployed Specter side radiators must unfold to 100%');
});

test('Directional armor, swept railgun hits, CW laser heating, and PDC/laser torpedo interception', () => {
  const state = createInitialSimulationState('formation');
  const kestrel = state.ships.find((s) => s.id === 'kestrel-01')!;
  const vanguard = state.ships.find((s) => s.id === 'vanguard-01')!;
  const helios = state.ships.find((s) => s.id === 'helios-01')!;

  // 1. Directional armor check: Helios 420 mm nose shield mitigates far more damage than 25 mm flank
  const hullBeforeNose = helios.hullIntegrity;
  const fwd = normalizeVec3(subVec3(kestrel.velocity, state.bodies[0].velocity));
  // Incoming ray opposite nose -> nose hit
  applyDamageToShip(state, helios, 500, { x: -fwd.x, y: -fwd.y, z: -fwd.z }, helios.position, 'kinetic');
  const noseHullLoss = hullBeforeNose - helios.hullIntegrity;

  const hullBeforeFlank = helios.hullIntegrity;
  applyDamageToShip(state, helios, 500, { x: 1, y: 0, z: 0 }, helios.position, 'kinetic');
  const flankHullLoss = hullBeforeFlank - helios.hullIntegrity;
  assert.ok(flankHullLoss > noseHullLoss * 1.8, 'Nose aerobrake shield must mitigate far more damage than thin flank');

  // 2. Railgun recoil + swept hit test (point Kestrel directly at Vanguard 1.2 km ahead)
  vanguard.position = {
    x: kestrel.position.x,
    y: kestrel.position.y + 1200 * Math.sin((12 * Math.PI) / 180),
    z: kestrel.position.z - 1200 * Math.cos((12 * Math.PI) / 180),
  };
  kestrel.targetShipId = vanguard.id;
  const vanguardHullStart = vanguard.hullIntegrity;
  const fired = fireRailgunSalvo(state, kestrel.id);
  assert.equal(fired, 1);

  for (let i = 0; i < 20; i++) {
    stepSimulation(state, 0.05, { onSubstep: (s, dt) => stepCombat(s, dt) });
  }
  assert.ok(vanguard.hullIntegrity < vanguardHullStart, '8.5 km/s railgun slug must register swept hit without tunneling');

  // 3. CW laser engagement heats Vanguard core and damages Kestrel
  vanguard.targetShipId = kestrel.id;
  vanguard.laserFireActive = true;
  const vTempStart = vanguard.coreTempK;
  const kHullStart = kestrel.hullIntegrity;
  for (let i = 0; i < 30; i++) {
    stepSimulation(state, 0.1, { onSubstep: (s, dt) => stepCombat(s, dt) });
  }
  assert.ok(vanguard.coreTempK > vTempStart + 15, 'Firing YAL-1 combat lasers must heat Vanguard core');
  assert.ok(kestrel.hullIntegrity < kHullStart, 'YAL-1 combat lasers must ablate target hull');
  vanguard.laserFireActive = false;

  // 4. Torpedo launch & autonomous PD intercept by Vanguard
  const specter = state.ships.find((s) => s.id === 'specter-01')!;
  specter.targetShipId = vanguard.id;
  vanguard.autoPdEnabled = true;
  const launched = fireTorpedoSalvo(state, specter.id, 1);
  assert.equal(launched, 1);

  let intercepted = false;
  for (let i = 0; i < 80; i++) {
    stepSimulation(state, 0.1, { onSubstep: (s, dt) => stepCombat(s, dt) });
    if (state.impacts.some((im) => im.kind === 'intercept')) {
      intercepted = true;
      break;
    }
  }
  assert.equal(intercepted, true, 'Expected Vanguard Auto-PD (Laser/PDC) to intercept hostile Specter torpedo');
});
