import * as THREE from 'three';
import type { DrivePlumeSpec, ShipBlueprint } from '../data/shipSchema.ts';
import type { ShipState } from '../sim/types.ts';
import type { LoadedShipModel } from './shipLoader.ts';

const PLUME_VERTEX_SHADER = /* glsl */ `
  #include <common>
  #include <logdepthbuf_pars_vertex>

  varying vec2 vUv;
  varying vec3 vNormalView;
  varying vec3 vViewDir;

  void main() {
    vUv = uv;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vNormalView = normalize(normalMatrix * normal);
    vViewDir = normalize(-mvPos.xyz);
    gl_Position = projectionMatrix * mvPos;
    #include <logdepthbuf_vertex>
  }
`;

const PLUME_FRAGMENT_SHADER = /* glsl */ `
  #include <logdepthbuf_pars_fragment>

  uniform float uTime;
  uniform float uThrottle;
  uniform float uStyle;
  uniform vec3 uCoreColor;
  uniform vec3 uOuterColor;

  varying vec2 vUv;
  varying vec3 vNormalView;
  varying vec3 vViewDir;

  void main() {
    if (uThrottle <= 0.005) discard;

    // vUv.y = 0.0 at nozzle exit -> 1.0 at far exhaust tip
    float axial = clamp(vUv.y, 0.0, 1.0);
    float fresnel = abs(dot(normalize(vNormalView), normalize(vViewDir)));
    // Soft volumetric cylindrical falloff so plume never looks like a hard polygon cone
    float edgeSoft = pow(fresnel, 1.35);

    // Axial fade-in right at nozzle lip and smooth vacuum expansion fade-out
    float throatRamp = smoothstep(0.0, 0.07, axial);
    float tailFade = pow(1.0 - axial, 1.65);

    // High-speed supersonic Mach diamonds & plasma flicker
    float waveSpeed = (uStyle > 1.5 && uStyle < 2.5) ? 26.0 : 18.0;
    float mach = 0.78 + 0.22 * sin(axial * 28.0 - uTime * waveSpeed);
    float ripple = 0.88 + 0.12 * sin(vUv.x * 18.8495 + uTime * 11.0 - axial * 12.0);

    // Helios open magnetic-confinement fusion torch (uStyle == 2.0): intense helical plasma pinch striations
    float helical = 1.0;
    if (uStyle > 1.5 && uStyle < 2.5) {
      float helix = 0.5 + 0.5 * sin(vUv.x * 25.1327 - axial * 22.0 + uTime * 19.0);
      helical = 0.72 + 0.45 * pow(helix, 2.0) * (1.0 - axial * 0.65);
      // Extra pinch brightening through the 4 superconducting magnetic coils (axial < 0.28)
      helical += 0.55 * exp(-axial * 6.5);
    }

    float coreMask = pow(fresnel, 2.4) * pow(1.0 - axial, 1.15);
    vec3 col = mix(uOuterColor, uCoreColor, clamp(coreMask * 1.4, 0.0, 1.0));
    float alpha = throatRamp * tailFade * edgeSoft * mach * ripple * helical * uThrottle;

    // Stealth 2D nozzle (uStyle == 3.0) has a cooler, slightly tighter baffled IR signature
    float gain = (uStyle > 2.5) ? 1.15 : (uStyle > 1.5 ? 1.85 : 1.45);
    gl_FragColor = vec4(col * gain, clamp(alpha * 0.92, 0.0, 1.0));
    #include <logdepthbuf_fragment>
  }
`;

const RCS_FRAGMENT_SHADER = /* glsl */ `
  #include <logdepthbuf_pars_fragment>

  uniform float uIntensity;
  uniform float uTime;

  varying vec2 vUv;
  varying vec3 vNormalView;
  varying vec3 vViewDir;

  void main() {
    if (uIntensity <= 0.01) discard;
    float axial = clamp(vUv.y, 0.0, 1.0);
    float edge = pow(abs(dot(normalize(vNormalView), normalize(vViewDir))), 1.1);
    float fade = smoothstep(0.0, 0.08, axial) * pow(1.0 - axial, 1.85);
    float shimmer = 0.88 + 0.12 * sin(axial * 20.0 - uTime * 30.0);
    vec3 coldGas = vec3(0.78, 0.92, 1.0);
    gl_FragColor = vec4(coldGas * 1.15, clamp(fade * edge * shimmer * uIntensity * 0.72, 0.0, 0.85));
    #include <logdepthbuf_fragment>
  }
`;

function styleToFloat(style: DrivePlumeSpec['style']): number {
  switch (style) {
    case 'ntr_bell':
      return 0;
    case 'cluster_bell':
      return 1;
    case 'fusion_torch':
      return 2;
    case 'stealth_2d':
      return 3;
  }
}

/**
 * Builds an open-ended tapered vacuum plume geometry aligned along local +Z (vUv.y = 0 at z=0, 1 at z=1).
 */
function createPlumeGeometry(
  rStart: number,
  rEnd: number,
  length: number,
  flattenY = 1.0
): THREE.BufferGeometry {
  // CylinderGeometry spans y in [-0.5, +0.5] with uv.y = 0 at -0.5 (rStart, nozzle) and 1 at +0.5 (rEnd, far tip).
  // Rotate +90 deg around X -> -Y maps to -Z and +Y maps to +Z, then shift +0.5*length along +Z.
  const geo = new THREE.CylinderGeometry(rEnd, rStart, length, 20, 12, true);
  geo.rotateX(Math.PI * 0.5);
  geo.translate(0, 0, length * 0.5);
  if (flattenY !== 1.0) {
    geo.scale(1.0, flattenY, 1.0);
  }
  return geo;
}

interface MainPlumeUnit {
  outerMesh: THREE.Mesh;
  innerMesh: THREE.Mesh;
  outerMat: THREE.ShaderMaterial;
  innerMat: THREE.ShaderMaterial;
}

interface RcsPuffUnit {
  hardpointId: string;
  mesh: THREE.Mesh;
  material: THREE.ShaderMaterial;
}

/**
 * Manages volumetric GLSL main engine exhaust plumes and cold-gas RCS vernier puffs
 * attached directly to a vessel's `hp_engine_main*` and `hp_rcs_*` glTF hardpoint nodes.
 */
export class ShipPropulsionVfx {
  private readonly mainUnits: MainPlumeUnit[] = [];
  private readonly rcsUnits: RcsPuffUnit[] = [];
  private readonly plumeLight: THREE.PointLight | null = null;
  private readonly spec: DrivePlumeSpec;

  constructor(loaded: LoadedShipModel, blueprint: ShipBlueprint) {
    this.spec = blueprint.drivePlume;
    const styleVal = styleToFloat(this.spec.style);
    const flattenY = this.spec.style === 'stealth_2d' ? 0.36 : 1.0;
    const startZ = this.spec.startZOffsetM ?? 0;

    // 1. Attach volumetric plumes to all `hp_engine_main*` hardpoints
    const outerGeo = createPlumeGeometry(
      this.spec.radiusM * 0.42,
      this.spec.radiusM * 1.48,
      this.spec.lengthM,
      flattenY
    );
    const innerGeo = createPlumeGeometry(
      this.spec.radiusM * 0.24,
      this.spec.radiusM * 0.58,
      this.spec.lengthM * 0.68,
      flattenY
    );

    let firstMainNode: THREE.Object3D | null = null;
    for (const hp of blueprint.hardpoints) {
      if (hp.kind !== 'engine_main') continue;
      const node = loaded.nodes.hardpoints.get(hp.id);
      if (!node) continue;
      if (!firstMainNode) firstMainNode = node;

      const outerMat = new THREE.ShaderMaterial({
        uniforms: {
          uTime: { value: 0 },
          uThrottle: { value: 0 },
          uStyle: { value: styleVal },
          uCoreColor: { value: new THREE.Color(this.spec.coreColor) },
          uOuterColor: { value: new THREE.Color(this.spec.outerColor) },
        },
        vertexShader: PLUME_VERTEX_SHADER,
        fragmentShader: PLUME_FRAGMENT_SHADER,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });

      const innerMat = new THREE.ShaderMaterial({
        uniforms: {
          uTime: { value: 0 },
          uThrottle: { value: 0 },
          uStyle: { value: styleVal },
          uCoreColor: { value: new THREE.Color(0xffffff) },
          uOuterColor: { value: new THREE.Color(this.spec.coreColor) },
        },
        vertexShader: PLUME_VERTEX_SHADER,
        fragmentShader: PLUME_FRAGMENT_SHADER,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });

      const outerMesh = new THREE.Mesh(outerGeo, outerMat);
      outerMesh.position.z = startZ;
      outerMesh.visible = false;
      outerMesh.frustumCulled = false;
      node.add(outerMesh);

      const innerMesh = new THREE.Mesh(innerGeo, innerMat);
      innerMesh.position.z = startZ;
      innerMesh.visible = false;
      innerMesh.frustumCulled = false;
      node.add(innerMesh);

      this.mainUnits.push({ outerMesh, innerMesh, outerMat, innerMat });
    }

    if (firstMainNode) {
      const light = new THREE.PointLight(this.spec.outerColor, 0, this.spec.lengthM * 1.4, 1.6);
      light.position.set(0, 0, startZ + this.spec.lengthM * 0.15);
      firstMainNode.add(light);
      this.plumeLight = light;
    }

    // 2. Attach cold-gas RCS vernier mist cones to all `hp_rcs_*` hardpoints
    const rcsScale = Math.max(0.45, Math.min(1.6, blueprint.dimensionsM.length / 72));
    const rcsGeo = createPlumeGeometry(0.14 * rcsScale, 0.72 * rcsScale, 4.4 * rcsScale, 1.0);

    for (const hp of blueprint.hardpoints) {
      if (hp.kind !== 'rcs') continue;
      const node = loaded.nodes.hardpoints.get(hp.id);
      if (!node) continue;

      const mat = new THREE.ShaderMaterial({
        uniforms: {
          uTime: { value: 0 },
          uIntensity: { value: 0 },
        },
        vertexShader: PLUME_VERTEX_SHADER,
        fragmentShader: RCS_FRAGMENT_SHADER,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(rcsGeo, mat);
      mesh.visible = false;
      mesh.frustumCulled = false;
      node.add(mesh);

      this.rcsUnits.push({ hardpointId: hp.id, mesh, material: mat });
    }
  }

  public update(state: ShipState, elapsedSec: number): void {
    const throttle = state.destroyed ? 0 : THREE.MathUtils.clamp(state.throttle, 0, 1);
    const activeMain = throttle > 0.01;

    for (const unit of this.mainUnits) {
      unit.outerMesh.visible = activeMain;
      unit.innerMesh.visible = activeMain;
      if (!activeMain) continue;

      unit.outerMat.uniforms.uTime.value = elapsedSec;
      unit.outerMat.uniforms.uThrottle.value = throttle;
      unit.innerMat.uniforms.uTime.value = elapsedSec;
      unit.innerMat.uniforms.uThrottle.value = throttle;

      const lenScale = 0.45 + 0.65 * throttle + 0.035 * Math.sin(elapsedSec * 37.0);
      const radScale = 0.72 + 0.32 * throttle;
      unit.outerMesh.scale.set(radScale, radScale, lenScale);
      unit.innerMesh.scale.set(radScale * 0.95, radScale * 0.95, lenScale * 1.05);
    }

    if (this.plumeLight) {
      this.plumeLight.intensity = activeMain
        ? throttle * (this.spec.style === 'fusion_torch' ? 28 : 12)
        : 0;
    }

    for (const rcs of this.rcsUnits) {
      const intensity = state.destroyed ? 0 : (state.rcsThrustMask[rcs.hardpointId] ?? 0);
      const visible = intensity > 0.04;
      rcs.mesh.visible = visible;
      if (!visible) continue;
      rcs.material.uniforms.uTime.value = elapsedSec;
      rcs.material.uniforms.uIntensity.value = intensity;
      const s = 0.45 + 0.65 * intensity;
      rcs.mesh.scale.set(0.8 + 0.3 * intensity, 0.8 + 0.3 * intensity, s);
    }
  }

  public dispose(): void {
    for (const unit of this.mainUnits) {
      unit.outerMesh.removeFromParent();
      unit.innerMesh.removeFromParent();
      unit.outerMat.dispose();
      unit.innerMat.dispose();
    }
    for (const rcs of this.rcsUnits) {
      rcs.mesh.removeFromParent();
      rcs.material.dispose();
    }
    this.plumeLight?.removeFromParent();
  }
}
