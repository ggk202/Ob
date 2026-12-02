import type { Quat, Vec3 } from './types.ts';

export function vec3(x = 0, y = 0, z = 0): Vec3 {
  return { x, y, z };
}

export function cloneVec3(v: Vec3): Vec3 {
  return { x: v.x, y: v.y, z: v.z };
}

export function addVec3(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

export function subVec3(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

export function scaleVec3(v: Vec3, s: number): Vec3 {
  return { x: v.x * s, y: v.y * s, z: v.z * s };
}

export function addScaledVec3(a: Vec3, b: Vec3, s: number): Vec3 {
  return { x: a.x + b.x * s, y: a.y + b.y * s, z: a.z + b.z * s };
}

export function dotVec3(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

export function crossVec3(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

export function lengthSqVec3(v: Vec3): number {
  return v.x * v.x + v.y * v.y + v.z * v.z;
}

export function lengthVec3(v: Vec3): number {
  return Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
}

export function distanceVec3(a: Vec3, b: Vec3): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

export function normalizeVec3(v: Vec3, fallback: Vec3 = { x: 0, y: 0, z: -1 }): Vec3 {
  const len = lengthVec3(v);
  if (len <= 1e-12) return cloneVec3(fallback);
  const inv = 1 / len;
  return { x: v.x * inv, y: v.y * inv, z: v.z * inv };
}

export function clamp(val: number, min: number, max: number): number {
  return val < min ? min : val > max ? max : val;
}

export function cloneQuat(q: Quat): Quat {
  return { x: q.x, y: q.y, z: q.z, w: q.w };
}

export function normalizeQuat(q: Quat): Quat {
  const len = Math.sqrt(q.x * q.x + q.y * q.y + q.z * q.z + q.w * q.w);
  if (len <= 1e-12) return { x: 0, y: 0, z: 0, w: 1 };
  const inv = 1 / len;
  return { x: q.x * inv, y: q.y * inv, z: q.z * inv, w: q.w * inv };
}

export function conjugateQuat(q: Quat): Quat {
  return { x: -q.x, y: -q.y, z: -q.z, w: q.w };
}

export function multiplyQuat(a: Quat, b: Quat): Quat {
  return {
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
  };
}

/**
 * Rotates a 3D vector by a unit quaternion: q * (0, v) * q^-1.
 */
export function quatRotateVec(q: Quat, v: Vec3): Vec3 {
  const tx = 2 * (q.y * v.z - q.z * v.y);
  const ty = 2 * (q.z * v.x - q.x * v.z);
  const tz = 2 * (q.x * v.y - q.y * v.x);
  return {
    x: v.x + q.w * tx + (q.y * tz - q.z * ty),
    y: v.y + q.w * ty + (q.z * tx - q.x * tz),
    z: v.z + q.w * tz + (q.x * ty - q.y * tx),
  };
}

/**
 * Transforms a world-space direction vector into a ship's local frame (inverse rotation).
 */
export function worldToLocalVec(q: Quat, worldVec: Vec3): Vec3 {
  return quatRotateVec(conjugateQuat(q), worldVec);
}

/**
 * Transforms a ship-local point to world space: shipPos + rotate(shipQuat, localPt).
 */
export function localPointToWorld(shipPos: Vec3, shipQuat: Quat, localPt: Vec3): Vec3 {
  return addVec3(shipPos, quatRotateVec(shipQuat, localPt));
}

export function quatFromAxisAngle(axis: Vec3, angleRad: number): Quat {
  const u = normalizeVec3(axis, { x: 0, y: 1, z: 0 });
  const half = 0.5 * angleRad;
  const s = Math.sin(half);
  return { x: u.x * s, y: u.y * s, z: u.z * s, w: Math.cos(half) };
}

/**
 * Shortest-arc unit quaternion rotating unit vector `from` onto unit vector `to`.
 */
export function quatFromUnitVectors(from: Vec3, to: Vec3): Quat {
  const a = normalizeVec3(from);
  const b = normalizeVec3(to);
  const d = clamp(dotVec3(a, b), -1, 1);
  if (d > 0.999999) {
    return { x: 0, y: 0, z: 0, w: 1 };
  }
  if (d < -0.999999) {
    // Pick an arbitrary orthogonal axis
    const ortho = Math.abs(a.x) < 0.9 ? crossVec3({ x: 1, y: 0, z: 0 }, a) : crossVec3({ x: 0, y: 1, z: 0 }, a);
    return quatFromAxisAngle(ortho, Math.PI);
  }
  const c = crossVec3(a, b);
  return normalizeQuat({ x: c.x, y: c.y, z: c.z, w: 1 + d });
}

/**
 * Integrates ship orientation forward by local-frame angular velocity omega (rad/s) over dt (sec).
 */
export function integrateQuatLocalOmega(q: Quat, localOmega: Vec3, dt: number): Quat {
  const speed = lengthVec3(localOmega);
  if (speed <= 1e-12 || dt <= 0) return cloneQuat(q);
  const dq = quatFromAxisAngle(scaleVec3(localOmega, 1 / speed), speed * dt);
  return normalizeQuat(multiplyQuat(q, dq));
}

export interface OrbitalRTNFrame {
  /** Along relative orbital velocity vector */
  prograde: Vec3;
  /** Out of orbital plane (r x v), positive orbital north */
  normal: Vec3;
  /** In orbital plane, orthogonal to prograde, pointing radially outward away from gravity body */
  radialOut: Vec3;
}

/**
 * Computes right-handed Prograde-Normal-Radial orbital frame around a reference gravity body.
 */
export function computeOrbitalRTNFrame(
  shipPos: Vec3,
  shipVel: Vec3,
  bodyPos: Vec3,
  bodyVel: Vec3
): OrbitalRTNFrame {
  const relPos = subVec3(shipPos, bodyPos);
  const relVel = subVec3(shipVel, bodyVel);
  const prograde = normalizeVec3(relVel, { x: 0, y: 0, z: -1 });
  const h = crossVec3(relPos, relVel);
  const normal = normalizeVec3(h, { x: 0, y: 1, z: 0 });
  // prograde x normal points radially outward in circular/elliptical orbits
  const radialOut = normalizeVec3(crossVec3(prograde, normal), { x: 1, y: 0, z: 0 });
  return { prograde, normal, radialOut };
}

/**
 * Minimum squared distance from point C to line segment A->B, returning closest point parameter t in [0, 1].
 */
export function segmentPointDistanceSq(
  a: Vec3,
  b: Vec3,
  c: Vec3
): { distSq: number; t: number; closest: Vec3 } {
  const ab = subVec3(b, a);
  const ac = subVec3(c, a);
  const abLenSq = lengthSqVec3(ab);
  let t = 0;
  if (abLenSq > 1e-12) {
    t = clamp(dotVec3(ac, ab) / abLenSq, 0, 1);
  }
  const closest = addScaledVec3(a, ab, t);
  const diff = subVec3(c, closest);
  return { distSq: lengthSqVec3(diff), t, closest };
}
