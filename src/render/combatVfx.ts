import * as THREE from 'three';
import type { SimulationState, Vec3 } from '../sim/types.ts';
import { toCameraRelative } from './floatingOrigin.ts';

const MAX_BEAMS = 24;
const MAX_TORPEDOES = 48;
const MAX_TRACER_SEGMENTS = 180;
const MAX_IMPACTS = 32;

const UP_AXIS = new THREE.Vector3(0, 1, 0);

interface BeamVisual {
  core: THREE.Mesh;
  halo: THREE.Mesh;
  flare: THREE.Mesh;
  coreMat: THREE.MeshBasicMaterial;
  haloMat: THREE.MeshBasicMaterial;
  flareMat: THREE.MeshBasicMaterial;
}

interface TorpedoVisual {
  group: THREE.Group;
  plume: THREE.Mesh;
}

interface ImpactVisual {
  core: THREE.Mesh;
  ring: THREE.Mesh;
  coreMat: THREE.MeshBasicMaterial;
  ringMat: THREE.MeshBasicMaterial;
}

/**
 * Floating-origin combat VFX manager rendering continuous-wave laser beams, hypervelocity
 * railgun streaks, 6-barrel kinetic PDC tracer streams, homing anti-ship torpedoes with
 * solid-motor plumes, and kinetic/warhead/intercept plasma bursts.
 */
export class CombatVfxManager {
  public readonly root = new THREE.Group();

  private readonly beams: BeamVisual[] = [];
  private readonly torpedoes: TorpedoVisual[] = [];
  private readonly impacts: ImpactVisual[] = [];

  private readonly railgunLineGeo: THREE.BufferGeometry;
  private readonly railgunPositions: Float32Array;
  private readonly pdcLineGeo: THREE.BufferGeometry;
  private readonly pdcPositions: Float32Array;

  private readonly tmpA = new THREE.Vector3();
  private readonly tmpB = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpMid = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();

  constructor() {
    this.root.name = 'combat_vfx_root';

    // 1. Pooled CW Combat Laser Beams (hot white core + diffracted cyan-blue outer beam + impact flare)
    const unitCylGeo = new THREE.CylinderGeometry(1, 1, 1, 10, 1, true);
    const flareGeo = new THREE.SphereGeometry(1, 12, 10);

    for (let i = 0; i < MAX_BEAMS; i++) {
      const coreMat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.95,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const haloMat = new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.42,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const flareMat = new THREE.MeshBasicMaterial({
        color: 0x7dd3fc,
        transparent: true,
        opacity: 0.85,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });

      const core = new THREE.Mesh(unitCylGeo, coreMat);
      const halo = new THREE.Mesh(unitCylGeo, haloMat);
      const flare = new THREE.Mesh(flareGeo, flareMat);
      core.visible = false;
      halo.visible = false;
      flare.visible = false;
      core.frustumCulled = false;
      halo.frustumCulled = false;
      flare.frustumCulled = false;

      this.root.add(core, halo, flare);
      this.beams.push({ core, halo, flare, coreMat, haloMat, flareMat });
    }

    // 2. Pooled Anti-Ship Torpedo 3D bodies + solid rocket plumes
    const bodyGeo = new THREE.CylinderGeometry(0.28, 0.34, 4.6, 8);
    bodyGeo.rotateX(Math.PI * 0.5);
    const bodyMat = new THREE.MeshStandardMaterial({
      color: 0x2a323d,
      roughness: 0.45,
      metalness: 0.72,
      emissive: new THREE.Color(0x9a3412),
      emissiveIntensity: 0.35,
    });
    const plumeGeo = new THREE.ConeGeometry(0.75, 11.5, 10, 1, true);
    plumeGeo.rotateX(-Math.PI * 0.5); // Tip points toward -Z? Wait: Cone apex is +Y -> rotateX(-pi/2) puts apex at -Z, base at +Z -> flip so base is at nozzle (+Z) and tail extends aft (+Z)!
    const torpPlumeGeo = new THREE.ConeGeometry(0.95, 14.0, 10, 1, true);
    torpPlumeGeo.rotateX(Math.PI * 0.5); // Apex at +Z tail, wide flame near nozzle
    torpPlumeGeo.translate(0, 0, 9.2);
    plumeGeo.dispose();

    const torpPlumeMat = new THREE.MeshBasicMaterial({
      color: 0xff922b,
      transparent: true,
      opacity: 0.82,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    for (let i = 0; i < MAX_TORPEDOES; i++) {
      const group = new THREE.Group();
      const body = new THREE.Mesh(bodyGeo, bodyMat);
      const plume = new THREE.Mesh(torpPlumeGeo, torpPlumeMat);
      group.add(body, plume);
      group.visible = false;
      group.frustumCulled = false;
      this.root.add(group);
      this.torpedoes.push({ group, plume });
    }

    // 3. Dynamic Railgun & PDC Kinetic Tracer LineSegments
    this.railgunPositions = new Float32Array(MAX_TRACER_SEGMENTS * 2 * 3);
    this.railgunLineGeo = new THREE.BufferGeometry();
    this.railgunLineGeo.setAttribute('position', new THREE.BufferAttribute(this.railgunPositions, 3));
    this.railgunLineGeo.setDrawRange(0, 0);
    const railgunLines = new THREE.LineSegments(
      this.railgunLineGeo,
      new THREE.LineBasicMaterial({
        color: 0x7dd3fc,
        transparent: true,
        opacity: 0.95,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    railgunLines.frustumCulled = false;
    this.root.add(railgunLines);

    this.pdcPositions = new Float32Array(MAX_TRACER_SEGMENTS * 2 * 3);
    this.pdcLineGeo = new THREE.BufferGeometry();
    this.pdcLineGeo.setAttribute('position', new THREE.BufferAttribute(this.pdcPositions, 3));
    this.pdcLineGeo.setDrawRange(0, 0);
    const pdcLines = new THREE.LineSegments(
      this.pdcLineGeo,
      new THREE.LineBasicMaterial({
        color: 0xfbbf24,
        transparent: true,
        opacity: 0.9,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    pdcLines.frustumCulled = false;
    this.root.add(pdcLines);

    // 4. Pooled Expanding Plasma Impact & Intercept Bursts
    const burstGeo = new THREE.SphereGeometry(1, 14, 10);
    const ringGeo = new THREE.RingGeometry(0.72, 1.0, 24);
    for (let i = 0; i < MAX_IMPACTS; i++) {
      const coreMat = new THREE.MeshBasicMaterial({
        color: 0xffedd5,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const ringMat = new THREE.MeshBasicMaterial({
        color: 0xf97316,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const core = new THREE.Mesh(burstGeo, coreMat);
      const ring = new THREE.Mesh(ringGeo, ringMat);
      core.visible = false;
      ring.visible = false;
      core.frustumCulled = false;
      ring.frustumCulled = false;
      this.root.add(core, ring);
      this.impacts.push({ core, ring, coreMat, ringMat });
    }
  }

  public update(state: SimulationState, camWorldPos: Vec3, elapsedSec: number): void {
    // 1. Update Continuous-Wave Laser Beams
    const beamCount = Math.min(state.activeBeams.length, MAX_BEAMS);
    for (let i = 0; i < MAX_BEAMS; i++) {
      const vis = this.beams[i];
      if (i >= beamCount) {
        vis.core.visible = false;
        vis.halo.visible = false;
        vis.flare.visible = false;
        continue;
      }

      const b = state.activeBeams[i];
      toCameraRelative(b.originWorld, camWorldPos, this.tmpA);
      toCameraRelative(b.hitWorld, camWorldPos, this.tmpB);
      this.tmpDir.subVectors(this.tmpB, this.tmpA);
      const len = this.tmpDir.length();
      if (len < 0.5) {
        vis.core.visible = false;
        vis.halo.visible = false;
        vis.flare.visible = false;
        continue;
      }

      this.tmpMid.addVectors(this.tmpA, this.tmpB).multiplyScalar(0.5);
      this.tmpDir.divideScalar(len);
      this.tmpQuat.setFromUnitVectors(UP_AXIS, this.tmpDir);

      // Scale beam diameter gently with camera distance so thin megawatt lasers stay crisp at 10 km!
      const camDist = this.tmpMid.length();
      const baseRadius = Math.max(0.28, Math.min(4.2, camDist * 0.0011));
      const flicker = 0.88 + 0.12 * Math.sin(elapsedSec * 52.0 + i * 2.1);
      const isHeavyYal = b.powerMW >= 12;

      vis.core.visible = true;
      vis.core.position.copy(this.tmpMid);
      vis.core.quaternion.copy(this.tmpQuat);
      vis.core.scale.set(baseRadius * (isHeavyYal ? 0.55 : 0.36), len, baseRadius * (isHeavyYal ? 0.55 : 0.36));
      vis.coreMat.opacity = 0.92 * b.intensityNorm * flicker;

      vis.halo.visible = true;
      vis.halo.position.copy(this.tmpMid);
      vis.halo.quaternion.copy(this.tmpQuat);
      vis.halo.scale.set(baseRadius * (isHeavyYal ? 1.85 : 1.25), len, baseRadius * (isHeavyYal ? 1.85 : 1.25));
      vis.haloMat.color.setHex(isHeavyYal ? 0x38bdf8 : 0x34d399);
      vis.haloMat.opacity = 0.42 * b.intensityNorm * flicker;

      vis.flare.visible = true;
      vis.flare.position.copy(this.tmpB);
      const flareScale = baseRadius * (isHeavyYal ? 3.8 : 2.6) * flicker;
      vis.flare.scale.setScalar(flareScale);
      vis.flareMat.color.setHex(isHeavyYal ? 0xbae6fd : 0xa7f3d0);
      vis.flareMat.opacity = 0.85 * b.intensityNorm;
    }

    // 2. Update Projectiles (Torpedoes + Railgun / PDC Tracer Streaks)
    let torpIdx = 0;
    let railIdx = 0;
    let pdcIdx = 0;

    for (const p of state.projectiles) {
      toCameraRelative(p.position, camWorldPos, this.tmpB);

      if (p.kind === 'torpedo') {
        if (torpIdx < MAX_TORPEDOES) {
          const tv = this.torpedoes[torpIdx++];
          tv.group.visible = true;
          tv.group.position.copy(this.tmpB);
          // Orient torpedo nose (-Z) along its current velocity vector relative to Earth
          const vMag = Math.hypot(p.velocity.x, p.velocity.y, p.velocity.z);
          if (vMag > 1) {
            this.tmpDir.set(p.velocity.x / vMag, p.velocity.y / vMag, p.velocity.z / vMag);
            tv.group.lookAt(
              this.tmpB.x - this.tmpDir.x * 10,
              this.tmpB.y - this.tmpDir.y * 10,
              this.tmpB.z - this.tmpDir.z * 10
            );
          }
          // Subtle size boost at multi-km range so missiles remain tactically legible
          const camRange = this.tmpB.length();
          const visScale = Math.max(1.0, Math.min(3.5, camRange / 900));
          tv.group.scale.setScalar(visScale);
          tv.plume.visible = p.armed && p.fuelDvRemainingMps > 0.5;
          if (tv.plume.visible) {
            const flick = 0.85 + 0.25 * Math.sin(elapsedSec * 45 + torpIdx * 1.7);
            tv.plume.scale.set(1, 1, flick);
          }
        }
      } else if (p.kind === 'railgun' && railIdx < MAX_TRACER_SEGMENTS) {
        toCameraRelative(p.prevPosition, camWorldPos, this.tmpA);
        // Ensure a visible hypervelocity streak length (~140 m) behind slug tip
        this.tmpDir.subVectors(this.tmpB, this.tmpA);
        const segLen = this.tmpDir.length();
        if (segLen < 120 && segLen > 1e-4) {
          this.tmpDir.multiplyScalar(140 / segLen);
          this.tmpA.subVectors(this.tmpB, this.tmpDir);
        }
        const off = railIdx * 6;
        this.railgunPositions[off] = this.tmpA.x;
        this.railgunPositions[off + 1] = this.tmpA.y;
        this.railgunPositions[off + 2] = this.tmpA.z;
        this.railgunPositions[off + 3] = this.tmpB.x;
        this.railgunPositions[off + 4] = this.tmpB.y;
        this.railgunPositions[off + 5] = this.tmpB.z;
        railIdx++;
      } else if (p.kind === 'pdc' && pdcIdx < MAX_TRACER_SEGMENTS) {
        toCameraRelative(p.prevPosition, camWorldPos, this.tmpA);
        this.tmpDir.subVectors(this.tmpB, this.tmpA);
        const segLen = this.tmpDir.length();
        if (segLen < 35 && segLen > 1e-4) {
          this.tmpDir.multiplyScalar(42 / segLen);
          this.tmpA.subVectors(this.tmpB, this.tmpDir);
        }
        const off = pdcIdx * 6;
        this.pdcPositions[off] = this.tmpA.x;
        this.pdcPositions[off + 1] = this.tmpA.y;
        this.pdcPositions[off + 2] = this.tmpA.z;
        this.pdcPositions[off + 3] = this.tmpB.x;
        this.pdcPositions[off + 4] = this.tmpB.y;
        this.pdcPositions[off + 5] = this.tmpB.z;
        pdcIdx++;
      }
    }

    for (let i = torpIdx; i < MAX_TORPEDOES; i++) {
      this.torpedoes[i].group.visible = false;
    }

    this.railgunLineGeo.setDrawRange(0, railIdx * 2);
    (this.railgunLineGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;

    this.pdcLineGeo.setDrawRange(0, pdcIdx * 2);
    (this.pdcLineGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;

    // 3. Update Impact / Intercept / Ship-Kill Bursts
    const impCount = Math.min(state.impacts.length, MAX_IMPACTS);
    for (let i = 0; i < MAX_IMPACTS; i++) {
      const iv = this.impacts[i];
      if (i >= impCount) {
        iv.core.visible = false;
        iv.ring.visible = false;
        continue;
      }
      const ev = state.impacts[i];
      const u = THREE.MathUtils.clamp(ev.ageSec / Math.max(0.05, ev.durationSec), 0, 1);
      const fade = Math.pow(1 - u, 1.5);
      toCameraRelative(ev.position, camWorldPos, this.tmpA);

      iv.core.visible = true;
      iv.core.position.copy(this.tmpA);
      const coreRadius = ev.radiusM * (0.28 + 0.85 * Math.sqrt(u));
      iv.core.scale.setScalar(coreRadius);
      iv.coreMat.opacity = fade * 0.92;

      const isCyan = ev.kind === 'kinetic' || ev.kind === 'laser_ablation';
      iv.coreMat.color.setHex(isCyan ? 0xbae6fd : ev.kind === 'intercept' ? 0xfde68a : 0xffedd5);

      iv.ring.visible = ev.kind !== 'laser_ablation';
      if (iv.ring.visible) {
        iv.ring.position.copy(this.tmpA);
        iv.ring.lookAt(0, 0, 0); // Billboard toward floating-origin camera at [0,0,0]
        iv.ring.scale.setScalar(ev.radiusM * (0.4 + 1.9 * u));
        iv.ringMat.color.setHex(isCyan ? 0x38bdf8 : ev.kind === 'ship_kill' ? 0xef4444 : 0xf97316);
        iv.ringMat.opacity = fade * 0.72;
      }
    }
  }
}
