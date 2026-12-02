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

export interface ShipState {
  id: string;
  name: string;
  blueprintId: string;
  position: Vec3;
  velocity: Vec3;
  acceleration: Vec3;
  orientation: Quat;
  dryMassKg: number;
  propellantMassKg: number;
  coreTempK: number;
  radiatorDeployed: number;
}

export interface TrajectorySample {
  timeSec: number;
  /** Position in the chosen reference body frame (meters, float64). */
  relativePosition: Vec3;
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
  simTimeSec: number;
  paused: boolean;
  timeWarp: number;
  bodies: GravityBody[];
  ships: ShipState[];
  activeShipId: string;
  referenceBodyId: string;
}

export const PHYSICAL_CONSTANTS = {
  G: 6.6743e-11,
  STANDARD_GRAVITY: 9.80665,
  EARTH_MU: 3.986004418e14,
  EARTH_MASS_KG: 5.97219e24,
  EARTH_RADIUS_M: 6_371_000,
  MOON_MU: 4.9048695e12,
  MOON_MASS_KG: 7.342e22,
  MOON_RADIUS_M: 1_737_400,
  EARTH_MOON_DISTANCE_M: 384_400_000,
} as const;
