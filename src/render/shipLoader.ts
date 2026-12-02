import * as THREE from 'three';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { HardpointDef, ShipBlueprint } from '../data/shipSchema.ts';

export interface RadiatorNodes {
  panel: THREE.Object3D;
  pivot: THREE.Object3D | null;
  /** Initial local quaternion of pivot preserved so hinge swings stay relative to rest pose. */
  restQuat: THREE.Quaternion;
}

export interface TurretRig {
  hardpointId: string;
  baseNode: THREE.Object3D;
  yawNode: THREE.Object3D;
  pitchNode: THREE.Object3D;
  boreAxis: '-Z' | '+Y';
  currentYaw: number;
  currentPitch: number;
}

export interface IndexedShipNodes {
  hullMain: THREE.Object3D | null;
  armorNose: THREE.Object3D | null;
  reactorCore: THREE.Object3D | null;
  tanks: Map<string, THREE.Object3D>;
  radiators: Map<string, RadiatorNodes>;
  radiatorMaterials: THREE.MeshStandardMaterial[];
  turrets: Map<string, TurretRig>;
  hardpoints: Map<string, THREE.Object3D>;
}

export interface LoadedShipModel {
  root: THREE.Group;
  isPlaceholder: boolean;
  nodes: IndexedShipNodes;
}

const BASE_URL = typeof import.meta.env !== 'undefined' ? import.meta.env.BASE_URL : './';

const dracoLoader = new DRACOLoader();
dracoLoader.setDecoderPath(`${BASE_URL}libs/draco/`);

const gltfLoader = new GLTFLoader();
gltfLoader.setDRACOLoader(dracoLoader);
const GLTF_BINARY_MAGIC = 0x46546c67; // 'glTF' little-endian

/**
 * Clones MeshStandardMaterials on all radiator_* meshes so each ship/drone instance has an
 * independent emissive blackbody shader state without mutating shared template materials.
 */
function isolateRadiatorMaterials(radiatorPanels: Map<string, THREE.Object3D>): THREE.MeshStandardMaterial[] {
  const matCache = new Map<THREE.Material, THREE.MeshStandardMaterial>();
  const uniqueClones: THREE.MeshStandardMaterial[] = [];

  for (const panel of radiatorPanels.values()) {
    panel.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) return;
      const cloneOne = (m: THREE.Material): THREE.Material => {
        if (!(m instanceof THREE.MeshStandardMaterial)) return m;
        let cloned = matCache.get(m);
        if (!cloned) {
          cloned = m.clone();
          cloned.emissive = new THREE.Color(0x000000);
          cloned.emissiveIntensity = 0;
          matCache.set(m, cloned);
          uniqueClones.push(cloned);
        }
        return cloned;
      };
      if (Array.isArray(child.material)) {
        child.material = child.material.map(cloneOne);
      } else if (child.material) {
        child.material = cloneOne(child.material);
      }
    });
  }

  return uniqueClones;
}

/**
 * Traverses a ship scene graph and indexes required/optional nodes matching docs/GLB_SHIP_SPEC.md,
 * including 2-axis turret (`*_yaw` / `*_pitch`) hierarchies and isolated radiator materials.
 */
export function indexShipNodes(root: THREE.Object3D, blueprint?: ShipBlueprint): IndexedShipNodes {
  const tanks = new Map<string, THREE.Object3D>();
  const radiatorPanels = new Map<string, THREE.Object3D>();
  const radiatorPivots = new Map<string, THREE.Object3D>();
  const hardpoints = new Map<string, THREE.Object3D>();

  let hullMain: THREE.Object3D | null = null;
  let armorNose: THREE.Object3D | null = null;
  let reactorCore: THREE.Object3D | null = null;

  root.traverse((obj) => {
    const name = obj.name;
    if (!name) return;

    if (name === 'hull_main') {
      hullMain = obj;
    } else if (name === 'armor_nose') {
      armorNose = obj;
    } else if (name === 'reactor_core') {
      reactorCore = obj;
    } else if (name.startsWith('tank_')) {
      tanks.set(name, obj);
    } else if (name.startsWith('radiator_')) {
      if (name.endsWith('_pivot')) {
        const baseName = name.slice(0, -'_pivot'.length);
        radiatorPivots.set(baseName, obj);
      } else {
        radiatorPanels.set(name, obj);
      }
    } else if (name.startsWith('hp_')) {
      hardpoints.set(name, obj);
    }
  });

  const radiators = new Map<string, RadiatorNodes>();
  for (const [name, panel] of radiatorPanels.entries()) {
    const pivot = radiatorPivots.get(name) ?? null;
    radiators.set(name, {
      panel,
      pivot,
      restQuat: pivot ? pivot.quaternion.clone() : new THREE.Quaternion(),
    });
  }

  const radiatorMaterials = isolateRadiatorMaterials(radiatorPanels);

  // Discover articulated 2-axis turret joints (`*_yaw` -> `*_pitch`) under every weapon hardpoint
  const turrets = new Map<string, TurretRig>();
  const hpDefById = new Map<string, HardpointDef>();
  if (blueprint) {
    for (const def of blueprint.hardpoints) {
      hpDefById.set(def.id, def);
    }
  }

  for (const [hpId, baseNode] of hardpoints.entries()) {
    let yawNode: THREE.Object3D | null = null;
    let pitchNode: THREE.Object3D | null = null;
    baseNode.traverse((child) => {
      if (child === baseNode || !child.name) return;
      if (!yawNode && child.name.endsWith('_yaw')) {
        yawNode = child;
      } else if (!pitchNode && child.name.endsWith('_pitch')) {
        pitchNode = child;
      }
    });
    if (yawNode && pitchNode) {
      const def = hpDefById.get(hpId);
      turrets.set(hpId, {
        hardpointId: hpId,
        baseNode,
        yawNode,
        pitchNode,
        boreAxis: def?.boreAxis ?? '-Z',
        currentYaw: 0,
        currentPitch: 0,
      });
    }
  }

  return {
    hullMain,
    armorNose,
    reactorCore,
    tanks,
    radiators,
    radiatorMaterials,
    turrets,
    hardpoints,
  };
}

function orientEmptyAlongDirection(node: THREE.Object3D, hp: HardpointDef): void {
  const dir = new THREE.Vector3(hp.direction[0], hp.direction[1], hp.direction[2]).normalize();
  // Spec: engine/RCS local +Z = exhaust; weapon local -Z = bore
  const localAxis =
    hp.kind === 'engine_main' || hp.kind === 'rcs'
      ? new THREE.Vector3(0, 0, 1)
      : new THREE.Vector3(0, 0, -1);

  const q = new THREE.Quaternion().setFromUnitVectors(localAxis, dir);
  node.quaternion.copy(q);
}

/**
 * Generates a pure space-warship procedural fallback matching GLB_SHIP_SPEC.md
 * (1 unit = 1 m, CoM at [0,0,0], -Z forward Whipple shield, +Z main drive).
 */
export function createProceduralPlaceholder(blueprint: ShipBlueprint): LoadedShipModel {
  const root = new THREE.Group();
  root.name = `${blueprint.id}_placeholder`;

  const { width, height, length } = blueprint.dimensionsM;
  const halfLen = length * 0.5;

  // PBR hard-sci-fi materials matching GLB_SHIP_SPEC.md
  const hullMat = new THREE.MeshStandardMaterial({
    color: 0x363e49,
    roughness: 0.72,
    metalness: 0.48,
  });

  const armorMat = new THREE.MeshStandardMaterial({
    color: 0x4b5563,
    roughness: 0.58,
    metalness: 0.65,
  });

  const mliGoldMat = new THREE.MeshStandardMaterial({
    color: 0xc29234,
    roughness: 0.32,
    metalness: 0.88,
  });

  const reactorMat = new THREE.MeshStandardMaterial({
    color: 0x242a33,
    roughness: 0.62,
    metalness: 0.72,
  });

  const radiatorMat = new THREE.MeshStandardMaterial({
    color: 0x161a20,
    roughness: 0.82,
    metalness: 0.25,
    emissive: new THREE.Color(0x000000),
    emissiveIntensity: 0,
  });

  const nozzleMat = new THREE.MeshStandardMaterial({
    color: 0x1e232b,
    roughness: 0.42,
    metalness: 0.85,
    side: THREE.DoubleSide,
  });

  // 1. Primary structural fuselage & dorsal/ventral spinal truss (`hull_main`)
  const hullGroup = new THREE.Group();
  hullGroup.name = 'hull_main';

  const coreLength = length * 0.66;
  const coreGeo = new THREE.BoxGeometry(width * 0.42, height * 0.48, coreLength);
  const coreMesh = new THREE.Mesh(coreGeo, hullMat);
  coreMesh.position.set(0, 0, -length * 0.04);
  hullGroup.add(coreMesh);

  // Dorsal & ventral structural ribs
  const spineGeo = new THREE.BoxGeometry(width * 0.22, height * 0.72, length * 0.52);
  const spineMesh = new THREE.Mesh(spineGeo, hullMat);
  spineMesh.position.set(0, 0, -length * 0.08);
  hullGroup.add(spineMesh);

  // Aft thrust ring connecting reactor to drive
  const aftRingGeo = new THREE.CylinderGeometry(width * 0.26, width * 0.22, length * 0.08, 12);
  aftRingGeo.rotateX(Math.PI * 0.5);
  const aftRing = new THREE.Mesh(aftRingGeo, armorMat);
  aftRing.position.set(0, 0, halfLen * 0.76);
  hullGroup.add(aftRing);
  root.add(hullGroup);

  // 2. Forward Whipple Shield / Prow Armor (`armor_nose`, facing -Z)
  const noseGroup = new THREE.Group();
  noseGroup.name = 'armor_nose';

  const outerShieldGeo = new THREE.CylinderGeometry(width * 0.14, width * 0.36, length * 0.16, 8);
  outerShieldGeo.rotateX(-Math.PI * 0.5); // Tip points toward -Z
  const outerShield = new THREE.Mesh(outerShieldGeo, armorMat);
  outerShield.position.set(0, 0, -halfLen * 0.82);
  noseGroup.add(outerShield);

  // Standoff Whipple bumper plate
  const bumperGeo = new THREE.CylinderGeometry(width * 0.06, width * 0.26, length * 0.03, 8);
  bumperGeo.rotateX(-Math.PI * 0.5);
  const bumper = new THREE.Mesh(bumperGeo, armorMat);
  bumper.position.set(0, 0, -halfLen * 0.94);
  noseGroup.add(bumper);
  root.add(noseGroup);

  // 3. Port & Starboard Propellant Tanks (`tank_port`, `tank_stbd`)
  const tankRadius = width * 0.15;
  const tankLength = length * 0.32;
  const tankGeo = new THREE.CylinderGeometry(tankRadius, tankRadius, tankLength, 16);
  tankGeo.rotateX(Math.PI * 0.5);

  const tankPort = new THREE.Mesh(tankGeo, mliGoldMat);
  tankPort.name = 'tank_port';
  tankPort.position.set(-width * 0.34, 0, length * 0.08);
  root.add(tankPort);

  const tankStbd = new THREE.Mesh(tankGeo, mliGoldMat);
  tankStbd.name = 'tank_stbd';
  tankStbd.position.set(width * 0.34, 0, length * 0.08);
  root.add(tankStbd);

  // 4. Reactor Core (`reactor_core`)
  const reactorGeo = new THREE.CylinderGeometry(width * 0.24, width * 0.24, length * 0.14, 12);
  reactorGeo.rotateX(Math.PI * 0.5);
  const reactorCore = new THREE.Mesh(reactorGeo, reactorMat);
  reactorCore.name = 'reactor_core';
  reactorCore.position.set(0, 0, halfLen * 0.54);
  root.add(reactorCore);

  // 5. Port & Starboard Carbon-Carbon Radiators (`radiator_*` + `radiator_*_pivot`)
  const radSpan = width * 0.62;
  const radChord = length * 0.22;
  const radGeo = new THREE.BoxGeometry(radSpan, 0.14, radChord);

  const radPortPivot = new THREE.Group();
  radPortPivot.name = 'radiator_port_pivot';
  radPortPivot.position.set(-width * 0.26, 0, halfLen * 0.54);
  const radPortPanel = new THREE.Mesh(radGeo, radiatorMat);
  radPortPanel.name = 'radiator_port';
  radPortPanel.position.set(-radSpan * 0.5 - 0.5, 0, 0);
  radPortPivot.add(radPortPanel);
  root.add(radPortPivot);

  const radStbdPivot = new THREE.Group();
  radStbdPivot.name = 'radiator_stbd_pivot';
  radStbdPivot.position.set(width * 0.26, 0, halfLen * 0.54);
  const radStbdPanel = new THREE.Mesh(radGeo, radiatorMat);
  radStbdPanel.name = 'radiator_stbd';
  radStbdPanel.position.set(radSpan * 0.5 + 0.5, 0, 0);
  radStbdPivot.add(radStbdPanel);
  root.add(radStbdPivot);

  // 6. Hardpoint empties + minimal tactical mounts
  for (const hp of blueprint.hardpoints) {
    const hpNode = new THREE.Group();
    hpNode.name = hp.id;
    hpNode.position.set(hp.position[0], hp.position[1], hp.position[2]);
    orientEmptyAlongDirection(hpNode, hp);

    if (hp.kind === 'engine_main') {
      const bellGeo = new THREE.CylinderGeometry(width * 0.14, width * 0.24, length * 0.12, 16, 1, true);
      bellGeo.rotateX(Math.PI * 0.5);
      const bell = new THREE.Mesh(bellGeo, nozzleMat);
      // Nozzle opens toward local +Z
      bell.position.set(0, 0, -length * 0.05);
      hpNode.add(bell);
    } else if (hp.kind === 'railgun') {
      const barrelGeo = new THREE.BoxGeometry(0.65, 0.65, 6.5);
      const barrel = new THREE.Mesh(barrelGeo, armorMat);
      barrel.position.set(0, 0, 1.5);
      hpNode.add(barrel);
    } else if (hp.kind === 'pdc') {
      const turretGeo = new THREE.CylinderGeometry(0.65, 0.85, 0.9, 10);
      turretGeo.rotateX(Math.PI * 0.5);
      const turret = new THREE.Mesh(turretGeo, armorMat);
      turret.position.set(0, 0, -0.3);
      hpNode.add(turret);
    } else if (hp.kind === 'vls') {
      const bayGeo = new THREE.BoxGeometry(2.6, 5.2, 0.45);
      const bay = new THREE.Mesh(bayGeo, reactorMat);
      bay.position.set(0, 0, -0.2);
      hpNode.add(bay);
    }

    root.add(hpNode);
  }

  return {
    root,
    isPlaceholder: true,
    nodes: indexShipNodes(root, blueprint),
  };
}

function configureShipRenderState(root: THREE.Object3D, maxAnisotropy: number): void {
  const aniso = Math.max(1, Math.min(8, maxAnisotropy));
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    obj.castShadow = true;
    obj.receiveShadow = true;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const mat of mats) {
      if (mat instanceof THREE.MeshStandardMaterial) {
        if (mat.map) mat.map.anisotropy = aniso;
        if (mat.normalMap) mat.normalMap.anisotropy = aniso;
        if (mat.roughnessMap) mat.roughnessMap.anisotropy = aniso;
        if (mat.metalnessMap) mat.metalnessMap.anisotropy = aniso;
        if (mat.aoMap) mat.aoMap.anisotropy = aniso;
      }
    }
  });
}

/**
 * Clones a loaded ship model so dynamically deployed drones (e.g., Specters launched from Helios)
 * get independent node transforms, radiator pivots, and cloned RadiatorCarbon_Mat materials
 * while sharing GPU geometries and textures.
 */
export function cloneLoadedShipModel(
  source: LoadedShipModel,
  blueprint: ShipBlueprint
): LoadedShipModel {
  const clonedRoot = source.root.clone(true);
  // Reset any radiator pivot transforms on the clone cleanly before indexing
  return {
    root: clonedRoot,
    isPlaceholder: source.isPlaceholder,
    nodes: indexShipNodes(clonedRoot, blueprint),
  };
}

/**
 * Loads the ship's external .glb model from `blueprint.modelUrl`, falling back cleanly
 * to a blueprint-accurate procedural placeholder when the .glb file is not yet present.
 */
export async function loadShipModel(
  blueprint: ShipBlueprint,
  maxAnisotropy = 8
): Promise<LoadedShipModel> {
  try {
    const response = await fetch(blueprint.modelUrl);
    const contentType = response.headers.get('content-type') ?? '';
    if (!response.ok || contentType.includes('text/html')) {
      const fallback = createProceduralPlaceholder(blueprint);
      configureShipRenderState(fallback.root, maxAnisotropy);
      return fallback;
    }

    const buffer = await response.arrayBuffer();
    if (buffer.byteLength < 12) {
      const fallback = createProceduralPlaceholder(blueprint);
      configureShipRenderState(fallback.root, maxAnisotropy);
      return fallback;
    }

    const headerView = new DataView(buffer);
    const magic = headerView.getUint32(0, true);
    if (magic !== GLTF_BINARY_MAGIC) {
      const fallback = createProceduralPlaceholder(blueprint);
      configureShipRenderState(fallback.root, maxAnisotropy);
      return fallback;
    }

    const gltf = await gltfLoader.parseAsync(buffer, '');
    const root = new THREE.Group();
    root.name = blueprint.id;
    root.add(gltf.scene);
    configureShipRenderState(root, maxAnisotropy);

    return {
      root,
      isPlaceholder: false,
      nodes: indexShipNodes(root, blueprint),
    };
  } catch {
    const fallback = createProceduralPlaceholder(blueprint);
    configureShipRenderState(fallback.root, maxAnisotropy);
    return fallback;
  }
}
