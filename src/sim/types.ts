/**
 * IEEE 754 float64 3D vector in meters / m/s / m/s^2.
 * Coordinate convention (Three.js / glTF Y-up right-handed):
 * - X-Z: Primary Earth-Moon orbital plane
 * - +Y: Ecliptic / orbital north
 */
export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface Quat {
  x: number;
  y: number;
  z: number;
  w: number;
}

export type Faction = 'blue' | 'red';
export type AttitudeMode = 'manual' | 'prograde' | 'retrograde' | 'target' | 'burn';
export type ScenarioId = 'formation' | 'duel';

export interface GravityBody {
  id: string;
  name: string;
  /** Standard gravitational parameter G * M (m^3 / s^2). */
  mu: number;
  massKg: number;
  radiusM: number;
  color: number;
  position: Vec3;
  velocity: Vec3;
  acceleration: Vec3;
}

export interface ManeuverPlan {
  /** Planned burn delta-v components in the ship's orbital RTN frame at burn start (m/s). */
  progradeMps: number;
  normalMps: number;
  radialMps: number;
  /** Lead time from plan creation (seconds). */
  leadTimeSec: number;
  /** Absolute simulation time (sec) at which burn should ignite. */
  burnStartSimSec: number;
  /** Whether the ship is currently slewing / burning this plan. */
  executing: boolean;
  /** Remaining world-frame delta-v vector during execution (m/s). */
  remainingDvWorld: Vec3;
  /** Initial total delta-v magnitude (m/s) for progress display. */
  initialDvMps: number;
}

export interface HardpointRuntimeState {
  id: string;
  cooldownSec: number;
  ammo: number;
  maxAmmo: number;
  /** Desired world-space unit aim direction (for articulated turrets). */
  aimWorldDir: Vec3 | null;
  firing: boolean;
}

export interface ArmorIntegrity {
  nose: number;
  flank: number;
  aft: number;
}

export interface ShipState {
  id: string;
  name: string;
  blueprintId: string;
  faction: Faction;
  destroyed: boolean;
  position: Vec3;
  velocity: Vec3;
  acceleration: Vec3;
  orientation: Quat;
  /** Angular velocity in ship-local frame (rad/s). */
  angularVelocity: Vec3;
  attitudeMode: AttitudeMode;
  targetShipId: string | null;
  dryMassKg: number;
  propellantMassKg: number;
  /** Current main engine throttle (0..1). */
  throttle: number;
  /** Manual throttle override from HUD slider (0..1) when not executing a maneuver burn. */
  manualThrottle: number;
  /** Per-RCS hardpoint firing intensity (0..1) computed from rotational torque commands. */
  rcsThrustMask: Record<string, number>;
  coreTempK: number;
  /** Current physical radiator deployment ratio (0 = stowed/folded, 1 = fully deployed). */
  radiatorDeployed: number;
  /** Commanded radiator deployment target (0 or 1). */
  radiatorTarget: number;
  thermalThrottled: boolean;
  /** Normalized remaining armor integrity (0..1) per directional facing. */
  armorIntegrity: ArmorIntegrity;
  /** Normalized remaining internal hull integrity (0..1). */
  hullIntegrity: number;
  maneuver: ManeuverPlan | null;
  autoPdEnabled: boolean;
  laserFireActive: boolean;
  hardpoints: Record<string, HardpointRuntimeState>;
  /** For carriers with hp_dock_* bays: true while folded parasite drone remains docked. */
  dockedBays: boolean[];
  /** Optional carrier ID if this vessel was deployed from a carrier bay. */
  parentCarrierId?: string;
}

export interface ProjectileState {
  id: string;
  kind: 'railgun' | 'pdc' | 'torpedo';
  ownerShipId: string;
  faction: Faction;
  targetShipId: string | null;
  position: Vec3;
  prevPosition: Vec3;
  velocity: Vec3;
  acceleration: Vec3;
  ageSec: number;
  maxLifeSec: number;
  /** Torpedo remaining propellant delta-v (m/s). */
  fuelDvRemainingMps: number;
  /** Torpedo constant boost acceleration (m/s^2). */
  thrustMps2: number;
  armed: boolean;
  /** Hitpoints allowing PDC/laser point defense to intercept torpedoes mid-flight. */
  hp: number;
  /** Kinetic or warhead impact energy rating (MJ equivalent). */
  damageMJ: number;
}

export interface ActiveBeamState {
  ownerShipId: string;
  hardpointId: string;
  originWorld: Vec3;
  hitWorld: Vec3;
  targetId: string | null;
  /** Normalized beam visual intensity (0..1). */
  intensityNorm: number;
  /** Delivered irradiance intensity (MW/m^2 equivalent). */
  powerMW: number;
}

export interface ImpactEvent {
  id: number;
  position: Vec3;
  normal: Vec3;
  kind: 'kinetic' | 'torpedo' | 'laser_ablation' | 'intercept' | 'ship_kill';
  radiusM: number;
  ageSec: number;
  durationSec: number;
}

export interface TacticalLogEntry {
  id: number;
  simTimeSec: number;
  category: 'system' | 'maneuver' | 'weapon' | 'damage' | 'drone';
  text: string;
}

export interface TrajectorySample {
  timeSec: number;
  /** Position in the chosen reference body frame (meters, float64). */
  relativePosition: Vec3;
}

export interface ClosestApproachInfo {
  distanceM: number;
  timeSec: number;
  shipRelativePos: Vec3;
  targetRelativePos: Vec3;
}

export interface ManeuverPrediction {
  samples: TrajectorySample[];
  burnPointRelative: Vec3;
  totalDvMps: number;
  closestApproach: ClosestApproachInfo | null;
}

export interface OrbitalElements {
  altitudeM: number;
  speedMps: number;
  semiMajorAxisM: number;
  eccentricity: number;
  periapsisAltM: number;
  apoapsisAltM: number | null;
  periodSec: number | null;
}

export interface SimulationState {
  scenario: ScenarioId;
  simTimeSec: number;
  paused: boolean;
  timeWarp: number;
  opforAiEnabled: boolean;
  bodies: GravityBody[];
  ships: ShipState[];
  projectiles: ProjectileState[];
  activeBeams: ActiveBeamState[];
  impacts: ImpactEvent[];
  tacticalLog: TacticalLogEntry[];
  activeShipId: string;
  referenceBodyId: string;
  nextEntitySeq: number;
}

export const PHYSICAL_CONSTANTS = {
  G: 6.6743e-11,
  STANDARD_GRAVITY: 9.80665,
  STEFAN_BOLTZMANN: 5.670374419e-8,
  EARTH_MU: 3.986004418e14,
  EARTH_MASS_KG: 5.97219e24,
  EARTH_RADIUS_M: 6_371_000,
  MOON_MU: 4.9048695e12,
  MOON_MASS_KG: 7.342e22,
  MOON_RADIUS_M: 1_737_400,
  EARTH_MOON_DISTANCE_M: 384_400_000,
} as const;
