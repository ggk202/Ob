import * as THREE from 'three';
import type { Vec3 } from '../sim/types.ts';

/**
 * Converts a float64 world position (meters) to a camera-relative float32 THREE.Vector3.
 * Subtraction occurs in float64 before narrowing to float32 so nearby meshes keep sub-millimeter precision.
 */
export function toCameraRelative(
  worldPos: Vec3,
  cameraWorldPos: Vec3,
  out: THREE.Vector3 = new THREE.Vector3()
): THREE.Vector3 {
  return out.set(
    worldPos.x - cameraWorldPos.x,
    worldPos.y - cameraWorldPos.y,
    worldPos.z - cameraWorldPos.z
  );
}

/**
 * Adds a reference body world position and body-relative offset in float64,
 * then subtracts the camera world position before returning a float32 Vector3.
 */
export function relativeOffsetToCameraSpace(
  originWorldPos: Vec3,
  localOffset: Vec3,
  cameraWorldPos: Vec3,
  out: THREE.Vector3 = new THREE.Vector3()
): THREE.Vector3 {
  return out.set(
    originWorldPos.x + localOffset.x - cameraWorldPos.x,
    originWorldPos.y + localOffset.y - cameraWorldPos.y,
    originWorldPos.z + localOffset.z - cameraWorldPos.z
  );
}

export interface SeamlessOrbitCameraOptions {
  minDistanceM?: number;
  maxDistanceM?: number;
  initialDistanceM?: number;
  initialYawRad?: number;
  initialPitchRad?: number;
  zoomSpeed?: number;
  rotateSpeed?: number;
  damping?: number;
}

const MAX_PITCH_RAD = (89 * Math.PI) / 180;

/**
 * Floating-origin orbital camera operating entirely in float64 world meters.
 * Keeps the Three.js PerspectiveCamera fixed at [0, 0, 0] in WebGL space and scales
 * zoom logarithmically across 8+ orders of magnitude (20 m warship -> 900 Mm cislunar view).
 */
export class SeamlessOrbitCamera {
  public readonly camera: THREE.PerspectiveCamera;
  public readonly minDistanceM: number;
  public readonly maxDistanceM: number;

  public targetWorldPos: Vec3 = { x: 0, y: 0, z: 0 };
  public cameraWorldPos: Vec3 = { x: 0, y: 0, z: 0 };

  public yawRad: number;
  public pitchRad: number;
  public distanceM: number;

  private targetYawRad: number;
  private targetPitchRad: number;
  private targetLogDistance: number;
  private currentLogDistance: number;

  private readonly zoomSpeed: number;
  private readonly rotateSpeed: number;
  private readonly damping: number;

  private isDragging = false;
  private activePointerId: number | null = null;
  private lastPointerX = 0;
  private lastPointerY = 0;

  private readonly domElement: HTMLElement;
  private readonly lookDir = new THREE.Vector3();

  constructor(
    domElement: HTMLElement,
    aspect: number,
    options: SeamlessOrbitCameraOptions = {}
  ) {
    this.domElement = domElement;
    this.minDistanceM = options.minDistanceM ?? 12;
    this.maxDistanceM = options.maxDistanceM ?? 950_000_000;
    this.zoomSpeed = options.zoomSpeed ?? 0.0014;
    this.rotateSpeed = options.rotateSpeed ?? 0.0055;
    this.damping = options.damping ?? 12;

    this.yawRad = options.initialYawRad ?? 0.65;
    this.pitchRad = options.initialPitchRad ?? 0.32;
    this.targetYawRad = this.yawRad;
    this.targetPitchRad = this.pitchRad;

    const initDist = THREE.MathUtils.clamp(
      options.initialDistanceM ?? 110,
      this.minDistanceM,
      this.maxDistanceM
    );
    this.distanceM = initDist;
    this.currentLogDistance = Math.log(initDist);
    this.targetLogDistance = this.currentLogDistance;

    // With WebGL logarithmicDepthBuffer: true, near=0.5m and far=2e10m cover 20m to 900Mm cleanly.
    this.camera = new THREE.PerspectiveCamera(50, aspect, 0.5, 2.0e10);
    this.camera.position.set(0, 0, 0);

    this.bindEvents();
    this.syncWorldTransform();
  }

  public setTargetPosition(pos: Vec3): void {
    this.targetWorldPos.x = pos.x;
    this.targetWorldPos.y = pos.y;
    this.targetWorldPos.z = pos.z;
  }

  public setDistanceImmediate(distanceM: number): void {
    const clamped = THREE.MathUtils.clamp(distanceM, this.minDistanceM, this.maxDistanceM);
    this.distanceM = clamped;
    this.currentLogDistance = Math.log(clamped);
    this.targetLogDistance = this.currentLogDistance;
  }

  public setTargetDistance(distanceM: number): void {
    const clamped = THREE.MathUtils.clamp(distanceM, this.minDistanceM, this.maxDistanceM);
    this.targetLogDistance = Math.log(clamped);
  }

  public setAspect(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  public update(realDtSec: number): void {
    const alpha = 1 - Math.exp(-this.damping * Math.min(realDtSec, 0.1));

    this.yawRad += (this.targetYawRad - this.yawRad) * alpha;
    this.pitchRad += (this.targetPitchRad - this.pitchRad) * alpha;
    this.currentLogDistance += (this.targetLogDistance - this.currentLogDistance) * alpha;
    this.distanceM = Math.exp(this.currentLogDistance);

    // Dynamically tighten near plane when close to a warship and widen when at planetary distances
    const desiredNear = THREE.MathUtils.clamp(this.distanceM * 0.002, 0.25, 1000);
    if (Math.abs(this.camera.near - desiredNear) / this.camera.near > 0.1) {
      this.camera.near = desiredNear;
      this.camera.updateProjectionMatrix();
    }

    this.syncWorldTransform();
  }

  public syncWorldTransform(): void {
    const cosPitch = Math.cos(this.pitchRad);
    const dirX = cosPitch * Math.sin(this.yawRad);
    const dirY = Math.sin(this.pitchRad);
    const dirZ = cosPitch * Math.cos(this.yawRad);

    this.cameraWorldPos.x = this.targetWorldPos.x + dirX * this.distanceM;
    this.cameraWorldPos.y = this.targetWorldPos.y + dirY * this.distanceM;
    this.cameraWorldPos.z = this.targetWorldPos.z + dirZ * this.distanceM;

    // Camera stays at floating origin [0, 0, 0] in WebGL space and looks back along -dir
    this.camera.position.set(0, 0, 0);
    this.lookDir.set(-dirX, -dirY, -dirZ);
    this.camera.lookAt(this.lookDir);
  }

  public dispose(): void {
    this.domElement.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    window.removeEventListener('pointercancel', this.onPointerUp);
    this.domElement.removeEventListener('wheel', this.onWheel);
    this.domElement.removeEventListener('contextmenu', this.onContextMenu);
  }

  private bindEvents(): void {
    this.domElement.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    window.addEventListener('pointercancel', this.onPointerUp);
    this.domElement.addEventListener('wheel', this.onWheel, { passive: false });
    this.domElement.addEventListener('contextmenu', this.onContextMenu);
  }

  private readonly onContextMenu = (e: MouseEvent): void => {
    e.preventDefault();
  };

  private readonly onPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0 && e.button !== 2) return;
    this.isDragging = true;
    this.activePointerId = e.pointerId;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
  };

  private readonly onPointerMove = (e: PointerEvent): void => {
    if (!this.isDragging || e.pointerId !== this.activePointerId) return;
    const dx = e.clientX - this.lastPointerX;
    const dy = e.clientY - this.lastPointerY;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;

    this.targetYawRad -= dx * this.rotateSpeed;
    this.targetPitchRad = THREE.MathUtils.clamp(
      this.targetPitchRad + dy * this.rotateSpeed,
      -MAX_PITCH_RAD,
      MAX_PITCH_RAD
    );
  };

  private readonly onPointerUp = (e: PointerEvent): void => {
    if (e.pointerId !== this.activePointerId) return;
    this.isDragging = false;
    this.activePointerId = null;
  };

  private readonly onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    let delta = e.deltaY;
    if (e.deltaMode === WheelEvent.DOM_DELTA_LINE) {
      delta *= 32;
    } else if (e.deltaMode === WheelEvent.DOM_DELTA_PAGE) {
      delta *= 240;
    }

    const minLog = Math.log(this.minDistanceM);
    const maxLog = Math.log(this.maxDistanceM);
    this.targetLogDistance = THREE.MathUtils.clamp(
      this.targetLogDistance + delta * this.zoomSpeed,
      minLog,
      maxLog
    );
  };
}
