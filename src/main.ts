import * as THREE from 'three';
import './style.css';
import { computeDeltaV, getShipBlueprint, SPECTER_DRONE } from './data/shipSchema.ts';
import { CombatVfxManager } from './render/combatVfx.ts';
import {
  relativeOffsetToCameraSpace,
  SeamlessOrbitCamera,
  toCameraRelative,
} from './render/floatingOrigin.ts';
import { ShipPropulsionVfx } from './render/propulsionVfx.ts';
import {
  cloneLoadedShipModel,
  type LoadedShipModel,
  loadShipModel,
} from './render/shipLoader.ts';
import { updateShipRigVisuals } from './render/shipRigController.ts';
import { stepTacticalAi } from './sim/ai.ts';
import {
  deployDockedDrone,
  fireRailgunSalvo,
  fireTorpedoSalvo,
  stepCombat,
} from './sim/combat.ts';
import {
  abortManeuverExecution,
  computeOrbitalElements,
  createInitialSimulationState,
  predictManeuverTrajectory,
  predictTrajectory,
  pushTacticalLog,
  solveInterceptBurn,
  startManeuverExecution,
  stepSimulation,
} from './sim/nbody.ts';
import {
  type AttitudeMode,
  type GravityBody,
  type ManeuverPrediction,
  PHYSICAL_CONSTANTS,
  type ScenarioId,
  type ShipState,
  type SimulationState,
  type TrajectorySample,
  type Vec3,
} from './sim/types.ts';
import { type ManeuverDraft, TacticalHud } from './ui/tacticalHud.ts';

const FIXED_STEP_REAL_SEC = 1 / 60;
const ORBIT_SEGMENTS = 240;
const MOON_RING_SEGMENTS = 180;
const TIME_WARP_LEVELS = [1, 10, 50, 250, 1000, 5000] as const;

const SPECTER_DOCK_FOLD_RAD = THREE.MathUtils.degToRad(76);
const SPECTER_DOCK_OFFSET_Y = 1.85;
const SPECTER_DOCK_OFFSET_Z = 0.5;

function createStarfield(): THREE.Points {
  const starCount = 2400;
  const positions = new Float32Array(starCount * 3);
  const colors = new Float32Array(starCount * 3);

  let seed = 133742;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  const radius = 8.0e9;
  for (let i = 0; i < starCount; i++) {
    const u = rand() * 2 - 1;
    const theta = rand() * Math.PI * 2;
    const sqrtOneMinusU2 = Math.sqrt(Math.max(0, 1 - u * u));

    const idx = i * 3;
    positions[idx] = radius * sqrtOneMinusU2 * Math.cos(theta);
    positions[idx + 1] = radius * u;
    positions[idx + 2] = radius * sqrtOneMinusU2 * Math.sin(theta);

    const tint = rand();
    const brightness = 0.45 + rand() * 0.55;
    if (tint < 0.2) {
      colors[idx] = 0.78 * brightness;
      colors[idx + 1] = 0.88 * brightness;
      colors[idx + 2] = 1.0 * brightness;
    } else if (tint > 0.85) {
      colors[idx] = 1.0 * brightness;
      colors[idx + 1] = 0.86 * brightness;
      colors[idx + 2] = 0.72 * brightness;
    } else {
      colors[idx] = brightness;
      colors[idx + 1] = brightness;
      colors[idx + 2] = brightness;
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  const material = new THREE.PointsMaterial({
    size: 1.5,
    sizeAttenuation: false,
    vertexColors: true,
    transparent: true,
    opacity: 0.85,
    depthWrite: false,
  });

  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  return points;
}

function createEarthTexture(): THREE.CanvasTexture {
  const width = 1024;
  const height = 512;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  const grad = ctx.createLinearGradient(0, 0, 0, height);
  grad.addColorStop(0, '#cbd5e1');
  grad.addColorStop(0.08, '#10294a');
  grad.addColorStop(0.5, '#0b2242');
  grad.addColorStop(0.92, '#10294a');
  grad.addColorStop(1, '#cbd5e1');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  let seed = 90210;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  ctx.fillStyle = 'rgba(34, 62, 54, 0.85)';
  for (let i = 0; i < 65; i++) {
    const cx = rand() * width;
    const cy = 65 + rand() * (height - 130);
    const rx = 20 + rand() * 85;
    const ry = 12 + rand() * 44;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, rand() * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.fillStyle = 'rgba(226, 232, 240, 0.12)';
  for (let i = 0; i < 90; i++) {
    const cx = rand() * width;
    const cy = rand() * height;
    const rx = 35 + rand() * 140;
    const ry = 4 + rand() * 14;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, (rand() - 0.5) * 0.25, 0, Math.PI * 2);
    ctx.fill();
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  return texture;
}

function createMoonTexture(): THREE.CanvasTexture {
  const width = 512;
  const height = 256;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#737a84';
  ctx.fillRect(0, 0, width, height);

  let seed = 424242;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  ctx.fillStyle = 'rgba(64, 69, 77, 0.55)';
  for (let i = 0; i < 28; i++) {
    const cx = rand() * width;
    const cy = 24 + rand() * (height - 48);
    const rx = 18 + rand() * 55;
    const ry = 14 + rand() * 38;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, rand() * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }

  for (let i = 0; i < 220; i++) {
    const cx = rand() * width;
    const cy = rand() * height;
    const r = 1.5 + rand() * 9;
    ctx.fillStyle = 'rgba(42, 46, 54, 0.45)';
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = 'rgba(195, 202, 212, 0.28)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  return texture;
}

function createEarthMesh(radiusM: number): THREE.Group {
  const group = new THREE.Group();
  const geo = new THREE.SphereGeometry(radiusM, 96, 64);
  const mat = new THREE.MeshStandardMaterial({
    map: createEarthTexture(),
    roughness: 0.78,
    metalness: 0.08,
  });
  group.add(new THREE.Mesh(geo, mat));

  const atmoGeo = new THREE.SphereGeometry(radiusM * 1.016, 64, 48);
  const atmoMat = new THREE.ShaderMaterial({
    uniforms: {
      uGlowColor: { value: new THREE.Color(0x38bdf8) },
    },
    vertexShader: `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      varying vec3 vNormalWorld;
      varying vec3 vViewDir;
      void main() {
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vNormalWorld = normalize(normalMatrix * normal);
        vViewDir = normalize(-mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
        #include <logdepthbuf_vertex>
      }
    `,
    fragmentShader: `
      #include <logdepthbuf_pars_fragment>
      uniform vec3 uGlowColor;
      varying vec3 vNormalWorld;
      varying vec3 vViewDir;
      void main() {
        float rim = 1.0 - max(dot(vNormalWorld, vViewDir), 0.0);
        float intensity = pow(rim, 3.2) * 0.65;
        gl_FragColor = vec4(uGlowColor, intensity);
        #include <logdepthbuf_fragment>
      }
    `,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.FrontSide,
  });
  group.add(new THREE.Mesh(atmoGeo, atmoMat));
  return group;
}

function createMoonMesh(radiusM: number): THREE.Mesh {
  const geo = new THREE.SphereGeometry(radiusM, 64, 48);
  const mat = new THREE.MeshStandardMaterial({
    map: createMoonTexture(),
    roughness: 0.92,
    metalness: 0.02,
  });
  return new THREE.Mesh(geo, mat);
}

function createOrbitLine(
  segmentCount: number,
  startColor: THREE.Color,
  endColor: THREE.Color,
  opacity = 0.85
): THREE.Line {
  const vertexCount = segmentCount + 1;
  const positions = new Float32Array(vertexCount * 3);
  const colors = new Float32Array(vertexCount * 3);

  for (let i = 0; i < vertexCount; i++) {
    const t = i / segmentCount;
    const c = startColor.clone().lerp(endColor, t);
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  const material = new THREE.LineBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity,
    depthWrite: false,
  });

  const line = new THREE.Line(geometry, material);
  line.frustumCulled = false;
  return line;
}

function formatDistance(meters: number): string {
  const abs = Math.abs(meters);
  if (abs < 1_000) return `${meters.toFixed(0)} m`;
  if (abs < 1_000_000) return `${(meters / 1_000).toFixed(1)} km`;
  return `${(meters / 1_000_000).toFixed(2)} Mm`;
}

function formatMissionTime(totalSec: number): string {
  const s = Math.floor(totalSec);
  const days = Math.floor(s / 86400);
  const hours = Math.floor((s % 86400) / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `T+ ${pad(days)}d ${pad(hours)}:${pad(mins)}:${pad(secs)}`;
}

function createOrbitalEnvironment(
  renderer: THREE.WebGLRenderer,
  sunDir: THREE.Vector3
): THREE.Texture {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();

  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(0x04070e);

  const envDomeGeo = new THREE.SphereGeometry(20, 32, 16);
  const envDomeMat = new THREE.ShaderMaterial({
    uniforms: {
      uSunDir: { value: sunDir.clone().normalize() },
      uEarthDir: { value: new THREE.Vector3(-0.82, -0.45, -0.35).normalize() },
    },
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uSunDir;
      uniform vec3 uEarthDir;
      varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        vec3 col = vec3(0.025, 0.036, 0.058);
        float earthDot = clamp(dot(d, uEarthDir) * 0.65 + 0.35, 0.0, 1.0);
        col += vec3(0.14, 0.30, 0.62) * pow(earthDot, 2.2) * 0.85;
        float rimDot = clamp(dot(d, normalize(vec3(0.2, 0.85, -0.5))), 0.0, 1.0);
        col += vec3(0.22, 0.28, 0.38) * pow(rimDot, 3.0) * 0.45;
        float sunDot = max(dot(d, uSunDir), 0.0);
        col += vec3(1.0, 0.96, 0.88) * (pow(sunDot, 160.0) * 14.0 + pow(sunDot, 18.0) * 0.9);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
    side: THREE.BackSide,
    depthWrite: false,
  });
  envScene.add(new THREE.Mesh(envDomeGeo, envDomeMat));

  const envRT = pmrem.fromScene(envScene, 0.02);
  envDomeGeo.dispose();
  envDomeMat.dispose();
  pmrem.dispose();
  return envRT.texture;
}

interface ShipVisualEntry {
  state: ShipState;
  blueprint: ReturnType<typeof getShipBlueprint>;
  group: THREE.Group;
  loaded: LoadedShipModel | null;
  propulsionVfx: ShipPropulsionVfx | null;
  dockedClones: THREE.Object3D[];
  markerEl: HTMLElement;
  markerDistEl: HTMLElement;
}

function getCameraDefaultsForBlueprint(blueprintId: string): {
  targetDist: number;
  shadowHalfExtent: number;
  sunOffset: number;
  markerFadeStart: number;
} {
  if (blueprintId === 'helios_carrier') {
    return { targetDist: 360, shadowHalfExtent: 155, sunOffset: 280, markerFadeStart: 950 };
  }
  if (blueprintId === 'vanguard_cruiser') {
    return { targetDist: 240, shadowHalfExtent: 96, sunOffset: 160, markerFadeStart: 650 };
  }
  if (blueprintId === 'specter_drone') {
    return { targetDist: 44, shadowHalfExtent: 24, sunOffset: 80, markerFadeStart: 220 };
  }
  return { targetDist: 115, shadowHalfExtent: 46, sunOffset: 120, markerFadeStart: 450 };
}

async function bootstrap(): Promise<void> {
  const canvas = document.getElementById('viewport') as HTMLCanvasElement;

  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    logarithmicDepthBuffer: true,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x030508);

  const orbitCam = new SeamlessOrbitCamera(
    canvas,
    window.innerWidth / window.innerHeight,
    {
      minDistanceM: 12,
      maxDistanceM: 950_000_000,
      initialDistanceM: 115,
      initialYawRad: 0.72,
      initialPitchRad: 0.28,
    }
  );

  // Lighting: directional sunlight + procedural orbital IBL + subtle earthshine fill
  const sunDir = new THREE.Vector3(1.0, 0.24, 0.48).normalize();
  scene.environment = createOrbitalEnvironment(renderer, sunDir);

  const sunLight = new THREE.DirectionalLight(0xfff6ea, 3.3);
  sunLight.position.copy(sunDir).multiplyScalar(120);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(2048, 2048);
  sunLight.shadow.camera.near = 20;
  sunLight.shadow.camera.far = 260;
  sunLight.shadow.camera.left = -46;
  sunLight.shadow.camera.right = 46;
  sunLight.shadow.camera.top = 46;
  sunLight.shadow.camera.bottom = -46;
  sunLight.shadow.bias = -0.0004;
  sunLight.shadow.normalBias = 0.04;
  scene.add(sunLight);
  scene.add(sunLight.target);

  scene.add(new THREE.HemisphereLight(0x4b7bec, 0x0b101a, 0.28));
  scene.add(createStarfield());

  // Simulation state (defaults to 'formation' per user choice, OpFor AI passive until toggled)
  let simState: SimulationState = createInitialSimulationState('formation');
  const getEarthBody = (): GravityBody => simState.bodies.find((b) => b.id === 'earth')!;
  const getMoonBody = (): GravityBody => simState.bodies.find((b) => b.id === 'moon')!;

  // Planetary meshes
  const earthGroup = createEarthMesh(PHYSICAL_CONSTANTS.EARTH_RADIUS_M);
  const moonMesh = createMoonMesh(PHYSICAL_CONSTANTS.MOON_RADIUS_M);
  scene.add(earthGroup);
  scene.add(moonMesh);

  // Orbit trajectory lines (current cyan + post-burn amber + Moon ring)
  const shipOrbitLine = createOrbitLine(
    ORBIT_SEGMENTS,
    new THREE.Color(0x38bdf8),
    new THREE.Color(0x0c4a6e),
    0.85
  );
  scene.add(shipOrbitLine);

  const maneuverOrbitLine = createOrbitLine(
    ORBIT_SEGMENTS,
    new THREE.Color(0xfbbf24),
    new THREE.Color(0xb45309),
    0.92
  );
  maneuverOrbitLine.visible = false;
  scene.add(maneuverOrbitLine);

  const moonOrbitRing = createOrbitLine(
    MOON_RING_SEGMENTS,
    new THREE.Color(0x475569),
    new THREE.Color(0x475569),
    0.75
  );
  scene.add(moonOrbitRing);

  const moonRingOffsets: Vec3[] = [];
  for (let i = 0; i <= MOON_RING_SEGMENTS; i++) {
    const angle = (i / MOON_RING_SEGMENTS) * Math.PI * 2;
    moonRingOffsets.push({
      x: Math.cos(angle) * PHYSICAL_CONSTANTS.EARTH_MOON_DISTANCE_M,
      y: 0,
      z: Math.sin(angle) * PHYSICAL_CONSTANTS.EARTH_MOON_DISTANCE_M,
    });
  }

  // Combat VFX layer (CW laser beams, railgun/PDC tracers, torpedoes, plasma bursts)
  const combatVfx = new CombatVfxManager();
  scene.add(combatVfx.root);

  // Template cache for GLB assets so scenario switches & live Specter launches clone instantaneously
  const maxAniso = renderer.capabilities.getMaxAnisotropy();
  const templateCache = new Map<string, Promise<LoadedShipModel>>();
  const resolvedTemplates = new Map<string, LoadedShipModel>();

  function getOrLoadTemplate(blueprintId: string): Promise<LoadedShipModel> {
    let p = templateCache.get(blueprintId);
    if (!p) {
      const bp = getShipBlueprint(blueprintId);
      p = loadShipModel(bp, maxAniso).then((loaded) => {
        resolvedTemplates.set(blueprintId, loaded);
        return loaded;
      });
      templateCache.set(blueprintId, p);
    }
    return p;
  }

  // DOM references
  const dynamicMarkersLayer = document.getElementById('dynamic-markers-layer')!;
  const dynamicFocusButtons = document.getElementById('dynamic-focus-buttons')!;
  const shipNameEl = document.getElementById('telem-ship-name')!;
  const shipClassEl = document.getElementById('telem-ship-class')!;
  const modelBadgeEl = document.getElementById('telem-model-badge')!;
  const hardpointsEl = document.getElementById('telem-hardpoints')!;
  const pauseButton = document.getElementById('btn-pause') as HTMLButtonElement;
  const pauseLabel = document.getElementById('pause-label')!;
  const simClockEl = document.getElementById('sim-clock')!;
  const warpButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-warp]'));

  const telemPropEl = document.getElementById('telem-propellant')!;
  const telemDeltaVEl = document.getElementById('telem-deltav')!;
  const telemMassEl = document.getElementById('telem-mass')!;
  const telemCamDistEl = document.getElementById('telem-cam-dist')!;
  const telemRefBodyEl = document.getElementById('telem-ref-body')!;
  const telemAltEl = document.getElementById('telem-alt')!;
  const telemVelEl = document.getElementById('telem-vel')!;
  const telemApoEl = document.getElementById('telem-apo')!;
  const telemPeriEl = document.getElementById('telem-peri')!;
  const telemEccEl = document.getElementById('telem-ecc')!;
  const telemPeriodEl = document.getElementById('telem-period')!;

  const markerEarthEl = document.getElementById('marker-earth')!;
  const markerMoonEl = document.getElementById('marker-moon')!;
  const markerCaEl = document.getElementById('marker-ca')!;
  const markerCaDistEl = document.getElementById('marker-ca-dist')!;

  // Multi-vessel visual entries (keyed by ShipState.id)
  const shipEntries = new Map<string, ShipVisualEntry>();
  let focusTarget: string = simState.activeShipId; // ShipState.id | 'earth' | 'moon'
  let sceneEpoch = 0;

  // Trajectory & Maneuver prediction caches
  let cachedTrajectory: TrajectorySample[] = [];
  let cachedManeuverPred: ManeuverPrediction | null = null;
  let lastPredictedSimTime = -Infinity;

  function updateShadowExtent(halfExtent: number): void {
    if (Math.abs(sunLight.shadow.camera.right - halfExtent) < 0.5) return;
    sunLight.shadow.camera.left = -halfExtent;
    sunLight.shadow.camera.right = halfExtent;
    sunLight.shadow.camera.top = halfExtent;
    sunLight.shadow.camera.bottom = -halfExtent;
    sunLight.shadow.camera.far = Math.max(260, halfExtent * 4.5);
    sunLight.shadow.camera.updateProjectionMatrix();
  }

  function getActiveEntry(): ShipVisualEntry {
    return (
      shipEntries.get(simState.activeShipId) ??
      shipEntries.values().next().value!
    );
  }

  function syncActiveShipHeader(): void {
    const entry = getActiveEntry();
    if (!entry) return;
    shipNameEl.textContent = entry.state.name.toUpperCase();
    shipClassEl.textContent = entry.blueprint.hullClass;
    if (entry.loaded) {
      modelBadgeEl.textContent = entry.loaded.isPlaceholder ? 'PROCEDURAL FALLBACK' : 'GLB LOADED';
      hardpointsEl.textContent = `${entry.loaded.nodes.hardpoints.size} INDEXED`;
    } else {
      modelBadgeEl.textContent = 'LOADING';
      hardpointsEl.textContent = `${entry.blueprint.hardpoints.length} SPEC`;
    }
  }

  function syncFocusButtonHighlight(): void {
    const allFocusBtns = document.querySelectorAll<HTMLButtonElement>('[data-focus]');
    for (const btn of allFocusBtns) {
      btn.classList.toggle('is-active', btn.dataset.focus === focusTarget);
    }
  }

  function tryMountDockedSpectersOnCarrier(entry: ShipVisualEntry): void {
    if (!entry.loaded || entry.loaded.isPlaceholder || entry.state.dockedBays.length === 0) return;
    if (entry.dockedClones.length > 0) return;
    const specterTpl = resolvedTemplates.get(SPECTER_DRONE.id);
    if (!specterTpl || specterTpl.isPlaceholder) return;

    for (let i = 0; i < entry.state.dockedBays.length; i++) {
      const dockId = `hp_dock_0${i + 1}`;
      const dockNode = entry.loaded.nodes.hardpoints.get(dockId);
      if (!dockNode) continue;

      const cloned = cloneLoadedShipModel(specterTpl, SPECTER_DRONE);
      const droneRoot = cloned.root;
      droneRoot.name = `docked_specter_0${i + 1}`;
      droneRoot.rotation.set(0, 0, Math.PI);
      droneRoot.position.set(0, SPECTER_DOCK_OFFSET_Y, SPECTER_DOCK_OFFSET_Z);

      const portPivot = cloned.nodes.radiators.get('radiator_port')?.pivot;
      if (portPivot) portPivot.rotation.y = SPECTER_DOCK_FOLD_RAD;
      const stbdPivot = cloned.nodes.radiators.get('radiator_stbd')?.pivot;
      if (stbdPivot) stbdPivot.rotation.y = -SPECTER_DOCK_FOLD_RAD;

      droneRoot.visible = entry.state.dockedBays[i];
      dockNode.add(droneRoot);
      entry.dockedClones[i] = droneRoot;
    }
  }

  function createShipMarkerEl(shipState: ShipState): { markerEl: HTMLElement; markerDistEl: HTMLElement } {
    const markerEl = document.createElement('div');
    markerEl.className = `orbital-marker orbital-marker--ship${shipState.faction === 'red' ? ' orbital-marker--hostile' : ''}`;
    markerEl.dataset.shipId = shipState.id;

    const reticle = document.createElement('span');
    reticle.className = 'marker-reticle';
    const label = document.createElement('span');
    label.className = 'marker-label';
    const nameSpan = document.createElement('span');
    nameSpan.className = 'marker-name';
    nameSpan.textContent = shipState.name.toUpperCase();
    const distSpan = document.createElement('span');
    distSpan.className = 'marker-dist';

    label.append(nameSpan, distSpan);
    markerEl.append(reticle, label);
    dynamicMarkersLayer.appendChild(markerEl);
    return { markerEl, markerDistEl: distSpan };
  }

  function registerShipVisual(shipState: ShipState, addDynamicFocusBtn = false): ShipVisualEntry {
    const blueprint = getShipBlueprint(shipState.blueprintId);
    const group = new THREE.Group();
    scene.add(group);
    const { markerEl, markerDistEl } = createShipMarkerEl(shipState);
    const entry: ShipVisualEntry = {
      state: shipState,
      blueprint,
      group,
      loaded: null,
      propulsionVfx: null,
      dockedClones: [],
      markerEl,
      markerDistEl,
    };
    shipEntries.set(shipState.id, entry);

    if (addDynamicFocusBtn) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'hud-btn hud-btn--xs';
      btn.dataset.focus = shipState.id;
      btn.textContent = shipState.name.toUpperCase();
      btn.addEventListener('click', () => setFocusTarget(shipState.id));
      dynamicFocusButtons.appendChild(btn);
    }

    const myEpoch = sceneEpoch;
    getOrLoadTemplate(blueprint.id).then((template) => {
      if (myEpoch !== sceneEpoch || !shipEntries.has(shipState.id)) return;
      const cloned = cloneLoadedShipModel(template, blueprint);
      entry.loaded = cloned;
      entry.propulsionVfx = new ShipPropulsionVfx(cloned, blueprint);
      group.add(cloned.root);
      updateShipRigVisuals(cloned, entry.state, blueprint, 0.016);

      if (simState.activeShipId === shipState.id) {
        syncActiveShipHeader();
      }

      // Mount docked Specters on any carrier once both Helios & Specter templates exist
      for (const e of shipEntries.values()) {
        tryMountDockedSpectersOnCarrier(e);
      }
    });

    return entry;
  }

  function clearAllShipVisuals(): void {
    sceneEpoch++;
    for (const entry of shipEntries.values()) {
      entry.propulsionVfx?.dispose();
      entry.group.removeFromParent();
      entry.markerEl.remove();
    }
    shipEntries.clear();
    dynamicFocusButtons.innerHTML = '';
  }

  function refreshTrajectory(): void {
    const refBody = simState.bodies.find((b) => b.id === simState.referenceBodyId) ?? getEarthBody();
    const active = getActiveEntry()?.state;
    if (!active) return;

    const elements = computeOrbitalElements(active, refBody);
    const durationSec = elements.periodSec ? elements.periodSec * 1.05 : 7200;

    cachedTrajectory = predictTrajectory(simState, active.id, {
      durationSec,
      steps: ORBIT_SEGMENTS,
      referenceBodyId: refBody.id,
    });
    lastPredictedSimTime = simState.simTimeSec;

    refreshManeuverPrediction(durationSec, refBody.id);
  }

  function refreshManeuverPrediction(durationOverrideSec?: number, refBodyId?: string): void {
    const active = getActiveEntry()?.state;
    if (!active) {
      cachedManeuverPred = null;
      return;
    }

    const d = tacticalHud.draft;
    const totalDv = Math.hypot(d.progradeMps, d.normalMps, d.radialMps);
    if (totalDv < 0.25) {
      cachedManeuverPred = null;
      maneuverOrbitLine.visible = false;
      return;
    }

    const refBody =
      simState.bodies.find((b) => b.id === (refBodyId ?? simState.referenceBodyId)) ?? getEarthBody();
    const durationSec =
      durationOverrideSec ??
      (computeOrbitalElements(active, refBody).periodSec ?? 5800) * 0.6;

    cachedManeuverPred = predictManeuverTrajectory(simState, active.id, d, {
      durationSec: Math.min(durationSec, 3600),
      steps: ORBIT_SEGMENTS,
      referenceBodyId: refBody.id,
      targetShipId: active.targetShipId,
    });
    maneuverOrbitLine.visible = Boolean(cachedManeuverPred && cachedManeuverPred.samples.length > 1);
  }

  function setFocusTarget(target: string): void {
    focusTarget = target;
    syncFocusButtonHighlight();

    if (target === 'earth') {
      orbitCam.setTargetDistance(getEarthBody().radiusM * 3.2);
      return;
    }
    if (target === 'moon') {
      orbitCam.setTargetDistance(getMoonBody().radiusM * 4.5);
      return;
    }

    const entry = shipEntries.get(target);
    if (!entry) return;
    simState.activeShipId = entry.state.id;
    syncActiveShipHeader();
    refreshTrajectory();
    const camDef = getCameraDefaultsForBlueprint(entry.blueprint.id);
    updateShadowExtent(camDef.shadowHalfExtent);
    orbitCam.setTargetDistance(camDef.targetDist);
  }

  function setTimeWarp(warp: number): void {
    simState.timeWarp = warp;
    for (const btn of warpButtons) {
      btn.classList.toggle('is-active', Number(btn.dataset.warp) === warp);
    }
  }

  function togglePause(): void {
    simState.paused = !simState.paused;
    pauseButton.classList.toggle('is-paused', simState.paused);
    pauseButton.setAttribute('aria-pressed', String(simState.paused));
    pauseLabel.textContent = simState.paused ? 'PAUSED' : 'RUNNING';
  }

  function loadScenario(scenario: ScenarioId): void {
    clearAllShipVisuals();
    simState = createInitialSimulationState(scenario);
    tacticalHud.setScenarioActive(scenario);
    tacticalHud.clearManeuverDraft();
    setTimeWarp(1);

    if (simState.paused) togglePause();

    for (const shipState of simState.ships) {
      registerShipVisual(shipState, false);
    }
    // Pre-fetch Specter template immediately so Helios's 8 docked drones mount right away
    getOrLoadTemplate(SPECTER_DRONE.id);

    setFocusTarget(scenario === 'duel' ? 'helios-01' : 'kestrel-01');
  }

  function handleDeployDrone(deployAll: boolean): void {
    const active = getActiveEntry().state;
    if (active.dockedBays.length === 0) return;

    const count = deployAll ? active.dockedBays.filter(Boolean).length : 1;
    let lastSpawned: ShipState | null = null;
    for (let i = 0; i < count; i++) {
      const res = deployDockedDrone(simState, active.id);
      if (!res) break;
      registerShipVisual(res.ship, true);
      lastSpawned = res.ship;
    }
    if (lastSpawned && !deployAll) {
      syncFocusButtonHighlight();
    }
  }

  function handleCycleTarget(): void {
    const active = getActiveEntry().state;
    const candidates = simState.ships.filter((s) => s.id !== active.id && !s.destroyed);
    if (candidates.length === 0) {
      active.targetShipId = null;
      return;
    }
    const idx = candidates.findIndex((s) => s.id === active.targetShipId);
    const next = candidates[(idx + 1) % candidates.length];
    active.targetShipId = next.id;
    pushTacticalLog(simState, 'system', `${active.name.toUpperCase()} TARGET LOCK -> ${next.name.toUpperCase()}`);
    refreshManeuverPrediction();
  }

  const tacticalHud: TacticalHud = new TacticalHud({
    onSwitchScenario: (scenario) => loadScenario(scenario),
    onToggleRadiators: () => {
      const active = getActiveEntry().state;
      active.radiatorTarget = active.radiatorTarget > 0.5 ? 0 : 1;
      pushTacticalLog(
        simState,
        'system',
        `${active.name.toUpperCase()} RADIATORS -> ${active.radiatorTarget > 0.5 ? 'DEPLOYING' : 'RETRACTING'}`
      );
    },
    onSetManualThrottle: (val) => {
      const active = getActiveEntry().state;
      if (active.maneuver?.executing) {
        abortManeuverExecution(simState, active.id);
      }
      active.manualThrottle = THREE.MathUtils.clamp(val, 0, 1);
    },
    onDeployDrone: (all) => handleDeployDrone(all),
    onSetAttitude: (mode: AttitudeMode) => {
      const active = getActiveEntry().state;
      active.attitudeMode = mode;
    },
    onManeuverDraftChange: (_draft: ManeuverDraft) => {
      refreshManeuverPrediction();
      tacticalHud.update(simState, getActiveEntry().state, cachedManeuverPred);
    },
    onPlotIntercept: (): ManeuverDraft | null => {
      const active = getActiveEntry().state;
      const targetId =
        active.targetShipId ??
        simState.ships.find((s) => s.id !== active.id && s.faction !== active.faction && !s.destroyed)?.id ??
        simState.ships.find((s) => s.id !== active.id && !s.destroyed)?.id;
      if (!targetId) return null;
      active.targetShipId = targetId;
      const solved = solveInterceptBurn(simState, active.id, targetId, tacticalHud.draft.leadTimeSec, 180);
      if (!solved) return null;
      pushTacticalLog(
        simState,
        'maneuver',
        `INTERCEPT SOLUTION COMPUTED FOR ${targetId.toUpperCase()}`
      );
      return {
        progradeMps: solved.progradeMps,
        normalMps: solved.normalMps,
        radialMps: solved.radialMps,
        leadTimeSec: tacticalHud.draft.leadTimeSec,
      };
    },
    onExecuteOrAbortBurn: (draft) => {
      const active = getActiveEntry().state;
      if (active.maneuver?.executing) {
        abortManeuverExecution(simState, active.id);
        return;
      }
      if (simState.timeWarp > 10) setTimeWarp(10);
      startManeuverExecution(
        simState,
        active.id,
        draft.progradeMps,
        draft.normalMps,
        draft.radialMps,
        draft.leadTimeSec
      );
      refreshManeuverPrediction();
    },
    onSelectTarget: (targetId) => {
      const active = getActiveEntry().state;
      active.targetShipId = targetId;
      refreshManeuverPrediction();
    },
    onCycleTarget: () => handleCycleTarget(),
    onFireRailgun: () => {
      fireRailgunSalvo(simState, getActiveEntry().state.id);
    },
    onToggleLasers: () => {
      const active = getActiveEntry().state;
      active.laserFireActive = !active.laserFireActive;
      pushTacticalLog(
        simState,
        'weapon',
        `${active.name.toUpperCase()} COMBAT LASERS ${active.laserFireActive ? 'ENGAGED' : 'STANDBY'}`
      );
    },
    onFireTorpedo: () => {
      fireTorpedoSalvo(simState, getActiveEntry().state.id, 1);
    },
    onSetAutoPd: (enabled) => {
      getActiveEntry().state.autoPdEnabled = enabled;
    },
    onSetOpforAi: (enabled) => {
      simState.opforAiEnabled = enabled;
      pushTacticalLog(
        simState,
        'system',
        `OPFOR TACTICAL AI -> ${enabled ? 'ENGAGED (HOSTILE)' : 'PASSIVE'}`
      );
    },
  });

  // Static focus & time controls wiring
  for (const btn of document.querySelectorAll<HTMLButtonElement>('#focus-buttons-group > [data-focus]')) {
    btn.addEventListener('click', () => {
      const target = btn.dataset.focus;
      if (target) setFocusTarget(target);
    });
  }
  for (const btn of warpButtons) {
    btn.addEventListener('click', () => {
      const warp = Number(btn.dataset.warp);
      if (Number.isFinite(warp)) setTimeWarp(warp);
    });
  }
  pauseButton.addEventListener('click', togglePause);

  window.addEventListener('keydown', (e) => {
    if (
      e.target instanceof HTMLInputElement ||
      e.target instanceof HTMLTextAreaElement ||
      e.target instanceof HTMLSelectElement
    ) {
      return;
    }
    const key = e.key.toLowerCase();
    if (e.code === 'Space') {
      e.preventDefault();
      togglePause();
    } else if (e.key === '1') {
      setFocusTarget('kestrel-01');
    } else if (e.key === '2') {
      setFocusTarget('earth');
    } else if (e.key === '3') {
      setFocusTarget('moon');
    } else if (e.key === '4') {
      setFocusTarget('vanguard-01');
    } else if (e.key === '5') {
      setFocusTarget('helios-01');
    } else if (e.key === '6') {
      setFocusTarget('specter-01');
    } else if (key === 'r') {
      const active = getActiveEntry().state;
      active.radiatorTarget = active.radiatorTarget > 0.5 ? 0 : 1;
    } else if (key === 'l') {
      handleDeployDrone(false);
    } else if (key === 'f') {
      fireRailgunSalvo(simState, getActiveEntry().state.id);
    } else if (key === 'g') {
      const active = getActiveEntry().state;
      active.laserFireActive = !active.laserFireActive;
    } else if (key === 't') {
      fireTorpedoSalvo(simState, getActiveEntry().state.id, 1);
    } else if (key === 'b') {
      const active = getActiveEntry().state;
      if (active.maneuver?.executing) {
        abortManeuverExecution(simState, active.id);
      } else {
        if (simState.timeWarp > 10) setTimeWarp(10);
        const d = tacticalHud.draft;
        startManeuverExecution(simState, active.id, d.progradeMps, d.normalMps, d.radialMps, d.leadTimeSec);
      }
    } else if (key === 'x') {
      const active = getActiveEntry().state;
      if (active.maneuver?.executing) abortManeuverExecution(simState, active.id);
      active.manualThrottle = 0;
    } else if (e.key === 'Tab') {
      e.preventDefault();
      handleCycleTarget();
    } else if (e.key === '[' || e.key === '-') {
      const idx = TIME_WARP_LEVELS.indexOf(simState.timeWarp as (typeof TIME_WARP_LEVELS)[number]);
      if (idx > 0) setTimeWarp(TIME_WARP_LEVELS[idx - 1]);
    } else if (e.key === ']' || e.key === '=' || e.key === '+') {
      const idx = TIME_WARP_LEVELS.indexOf(simState.timeWarp as (typeof TIME_WARP_LEVELS)[number]);
      if (idx !== -1 && idx < TIME_WARP_LEVELS.length - 1) {
        setTimeWarp(TIME_WARP_LEVELS[idx + 1]);
      }
    }
  });

  window.addEventListener('resize', () => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    renderer.setSize(w, h);
    orbitCam.setAspect(w / h);
  });

  // Boot initial scenario ('formation')
  for (const shipState of simState.ships) {
    registerShipVisual(shipState, false);
  }
  getOrLoadTemplate(SPECTER_DRONE.id);
  refreshTrajectory();

  const tmpVec = new THREE.Vector3();
  const camForward = new THREE.Vector3();
  const projVec = new THREE.Vector3();

  function updateMarkerElement(
    el: HTMLElement,
    worldPos: Vec3,
    cameraWorldPos: Vec3,
    viewportW: number,
    viewportH: number,
    opacity = 1
  ): number {
    const dx = worldPos.x - cameraWorldPos.x;
    const dy = worldPos.y - cameraWorldPos.y;
    const dz = worldPos.z - cameraWorldPos.z;
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);

    if (dist < 1 || opacity <= 0.02) {
      el.style.opacity = '0';
      return dist;
    }

    orbitCam.camera.getWorldDirection(camForward);
    const invDist = 1 / dist;
    const nx = dx * invDist;
    const ny = dy * invDist;
    const nz = dz * invDist;
    const forwardDot = nx * camForward.x + ny * camForward.y + nz * camForward.z;

    if (forwardDot <= 0.05) {
      el.style.opacity = '0';
      return dist;
    }

    const safeRange = Math.max(orbitCam.camera.near * 10, 100);
    projVec.set(nx * safeRange, ny * safeRange, nz * safeRange).project(orbitCam.camera);

    const screenX = (projVec.x * 0.5 + 0.5) * viewportW;
    const screenY = (-projVec.y * 0.5 + 0.5) * viewportH;

    if (screenX < -40 || screenX > viewportW + 40 || screenY < -40 || screenY > viewportH + 40) {
      el.style.opacity = '0';
      return dist;
    }

    el.style.opacity = opacity.toFixed(2);
    el.style.transform = `translate3d(${screenX.toFixed(1)}px, ${screenY.toFixed(1)}px, 0)`;
    return dist;
  }

  function updateShipHud(entry: ShipVisualEntry, refBody: GravityBody): void {
    const { state: ship, blueprint } = entry;
    const elements = computeOrbitalElements(ship, refBody);
    const propRatio =
      blueprint.propulsion.propellantCapacityKg > 0
        ? (ship.propellantMassKg / blueprint.propulsion.propellantCapacityKg) * 100
        : 0;
    const wetMassT = (ship.dryMassKg + ship.propellantMassKg) / 1000;
    const dryMassT = ship.dryMassKg / 1000;
    const deltaV = computeDeltaV(blueprint, ship.propellantMassKg);

    simClockEl.textContent = formatMissionTime(simState.simTimeSec);
    telemPropEl.textContent = `${(ship.propellantMassKg / 1000).toFixed(1)} t (${propRatio.toFixed(0)}%)`;
    telemDeltaVEl.textContent = `${Math.round(deltaV).toLocaleString('en-US')} m/s`;
    telemMassEl.textContent = `${Math.round(wetMassT).toLocaleString('en-US')} / ${Math.round(dryMassT).toLocaleString('en-US')} t`;
    telemCamDistEl.textContent = formatDistance(orbitCam.distanceM);

    telemRefBodyEl.textContent = `REF: ${refBody.name.toUpperCase()}`;
    telemAltEl.textContent = `${(elements.altitudeM / 1000).toFixed(1)} km`;
    telemVelEl.textContent = `${Math.round(elements.speedMps).toLocaleString('en-US')} m/s`;
    telemApoEl.textContent =
      elements.apoapsisAltM !== null ? `${(elements.apoapsisAltM / 1000).toFixed(1)} km` : 'ESCAPE';
    telemPeriEl.textContent = `${(elements.periapsisAltM / 1000).toFixed(1)} km`;
    telemEccEl.textContent = elements.eccentricity.toFixed(4);
    telemPeriodEl.textContent =
      elements.periodSec !== null ? `${(elements.periodSec / 60).toFixed(1)} min` : 'HYPERBOLIC';
  }

  let accumulator = 0;
  let lastFrameMs = performance.now();
  let lastHudUpdateMs = 0;
  let lastPredictRealMs = 0;
  let realElapsedSec = 0;

  function animate(nowMs: number): void {
    requestAnimationFrame(animate);

    const realDt = Math.min((nowMs - lastFrameMs) / 1000, 0.1);
    lastFrameMs = nowMs;
    realElapsedSec += realDt;

    if (!simState.paused) {
      accumulator += realDt;
      while (accumulator >= FIXED_STEP_REAL_SEC) {
        const simDt = FIXED_STEP_REAL_SEC * simState.timeWarp;
        stepTacticalAi(simState, simDt);
        stepSimulation(simState, simDt, {
          onSubstep: (s, dt) => stepCombat(s, dt),
        });
        accumulator -= FIXED_STEP_REAL_SEC;
      }
    }

    const activeEntry = getActiveEntry();
    const earthBody = getEarthBody();
    const moonBody = getMoonBody();

    // Refresh N-body trajectory prediction periodically (rate-limited in real wall-clock ms for 60 FPS at high warp)
    const predictInterval = activeEntry.state.throttle > 0.01 ? 1.5 : 15;
    if (
      Math.abs(simState.simTimeSec - lastPredictedSimTime) > predictInterval &&
      nowMs - lastPredictRealMs >= 550
    ) {
      refreshTrajectory();
      lastPredictRealMs = nowMs;
    }

    // Update focus target in float64 world space
    if (focusTarget === 'earth') {
      orbitCam.setTargetPosition(earthBody.position);
    } else if (focusTarget === 'moon') {
      orbitCam.setTargetPosition(moonBody.position);
    } else {
      const focusedEntry = shipEntries.get(focusTarget) ?? activeEntry;
      orbitCam.setTargetPosition(focusedEntry.state.position);
    }
    orbitCam.update(realDt);

    const camWorld = orbitCam.cameraWorldPos;

    // Position planetary spheres relative to floating origin
    toCameraRelative(earthBody.position, camWorld, earthGroup.position);
    earthGroup.rotation.y = simState.simTimeSec * ((Math.PI * 2) / 86164);

    toCameraRelative(moonBody.position, camWorld, moonMesh.position);
    moonMesh.rotation.y = simState.simTimeSec * ((Math.PI * 2) / 2_360_591);

    // Update all ships: floating-origin pose, 3D rigs (radiators, blackbody glow, turrets), plumes & docked bays
    for (const entry of shipEntries.values()) {
      entry.group.visible = !entry.state.destroyed;
      toCameraRelative(entry.state.position, camWorld, entry.group.position);
      entry.group.quaternion.set(
        entry.state.orientation.x,
        entry.state.orientation.y,
        entry.state.orientation.z,
        entry.state.orientation.w
      );

      if (entry.loaded) {
        updateShipRigVisuals(entry.loaded, entry.state, entry.blueprint, realDt);
        entry.propulsionVfx?.update(entry.state, realElapsedSec);

        // Keep carrier docked-Specter visual clones synced 1:1 with `dockedBays`
        if (entry.dockedClones.length > 0) {
          for (let bi = 0; bi < entry.dockedClones.length; bi++) {
            const cloneObj = entry.dockedClones[bi];
            if (cloneObj) cloneObj.visible = Boolean(entry.state.dockedBays[bi]);
          }
        }
      }
    }

    // Update combat VFX (CW laser beams, railgun/PDC streaks, torpedoes, plasma bursts)
    combatVfx.update(simState, camWorld, realElapsedSec);

    // Tight high-resolution self-shadow frustum locked on the focused warship at close range
    const shipCamRange = activeEntry.group.position.length();
    const shadowsNearShip = shipCamRange < 3500;
    sunLight.castShadow = shadowsNearShip;
    if (shadowsNearShip) {
      const sunOffset = getCameraDefaultsForBlueprint(activeEntry.blueprint.id).sunOffset;
      sunLight.target.position.copy(activeEntry.group.position);
      sunLight.position.copy(activeEntry.group.position).addScaledVector(sunDir, sunOffset);
      sunLight.target.updateMatrixWorld();
    } else {
      sunLight.target.position.set(0, 0, 0);
      sunLight.position.copy(sunDir).multiplyScalar(120);
      sunLight.target.updateMatrixWorld();
    }

    // Fade out orbit trajectory lines at close zoom where coarse orbital chords diverge from ship hulls
    const orbitLineFade = THREE.MathUtils.smoothstep(orbitCam.distanceM, 1_500, 4_500);
    const showOrbitLines = orbitLineFade > 0.005;

    // Update current cyan ship orbit trajectory line
    const refBody = simState.bodies.find((b) => b.id === simState.referenceBodyId) ?? earthBody;
    shipOrbitLine.visible = showOrbitLines;
    if (showOrbitLines) {
      (shipOrbitLine.material as THREE.LineBasicMaterial).opacity = 0.85 * orbitLineFade;
      const shipOrbitAttr = shipOrbitLine.geometry.getAttribute('position') as THREE.BufferAttribute;
      const shipPosArr = shipOrbitAttr.array as Float32Array;
      const sampleCount = Math.min(cachedTrajectory.length, ORBIT_SEGMENTS + 1);
      for (let i = 0; i < sampleCount; i++) {
        relativeOffsetToCameraSpace(
          refBody.position,
          cachedTrajectory[i].relativePosition,
          camWorld,
          tmpVec
        );
        shipPosArr[i * 3] = tmpVec.x;
        shipPosArr[i * 3 + 1] = tmpVec.y;
        shipPosArr[i * 3 + 2] = tmpVec.z;
      }
      shipOrbitAttr.needsUpdate = true;
    }

    // Update amber post-burn predicted trajectory line
    if (showOrbitLines && cachedManeuverPred && cachedManeuverPred.samples.length > 1) {
      maneuverOrbitLine.visible = true;
      (maneuverOrbitLine.material as THREE.LineBasicMaterial).opacity = 0.92 * orbitLineFade;
      const manAttr = maneuverOrbitLine.geometry.getAttribute('position') as THREE.BufferAttribute;
      const manArr = manAttr.array as Float32Array;
      const manCount = Math.min(cachedManeuverPred.samples.length, ORBIT_SEGMENTS + 1);
      for (let i = 0; i < manCount; i++) {
        relativeOffsetToCameraSpace(
          refBody.position,
          cachedManeuverPred.samples[i].relativePosition,
          camWorld,
          tmpVec
        );
        manArr[i * 3] = tmpVec.x;
        manArr[i * 3 + 1] = tmpVec.y;
        manArr[i * 3 + 2] = tmpVec.z;
      }
      manAttr.needsUpdate = true;
    } else {
      maneuverOrbitLine.visible = false;
    }

    // Update Moon orbital reference ring centered on Earth
    const moonRingAttr = moonOrbitRing.geometry.getAttribute('position') as THREE.BufferAttribute;
    const moonRingArr = moonRingAttr.array as Float32Array;
    for (let i = 0; i <= MOON_RING_SEGMENTS; i++) {
      relativeOffsetToCameraSpace(earthBody.position, moonRingOffsets[i], camWorld, tmpVec);
      moonRingArr[i * 3] = tmpVec.x;
      moonRingArr[i * 3 + 1] = tmpVec.y;
      moonRingArr[i * 3 + 2] = tmpVec.z;
    }
    moonOrbitRing.visible = orbitCam.distanceM > 15_000_000;
    moonRingAttr.needsUpdate = true;

    renderer.render(scene, orbitCam.camera);

    // Update screen-space markers for all vessels + Closest Approach + Earth/Moon
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const lockedTargetId = activeEntry.state.targetShipId;

    for (const entry of shipEntries.values()) {
      if (entry.state.destroyed) {
        entry.markerEl.style.opacity = '0';
        continue;
      }
      const isFocused = focusTarget === entry.state.id;
      const isTarget = entry.state.id === lockedTargetId;
      entry.markerEl.classList.toggle('orbital-marker--target', isTarget);
      const fadeStart = getCameraDefaultsForBlueprint(entry.blueprint.id).markerFadeStart;
      const opacity = isFocused
        ? THREE.MathUtils.clamp((orbitCam.distanceM - fadeStart) / 800, 0, 1)
        : isTarget
          ? 0.98
          : 0.85;
      const dist = updateMarkerElement(
        entry.markerEl,
        entry.state.position,
        camWorld,
        vw,
        vh,
        opacity
      );
      entry.markerDistEl.textContent = formatDistance(dist);
    }

    if (cachedManeuverPred?.closestApproach) {
      const ca = cachedManeuverPred.closestApproach;
      const caWorld: Vec3 = {
        x: refBody.position.x + ca.shipRelativePos.x,
        y: refBody.position.y + ca.shipRelativePos.y,
        z: refBody.position.z + ca.shipRelativePos.z,
      };
      updateMarkerElement(markerCaEl, caWorld, camWorld, vw, vh, 0.92);
      markerCaDistEl.textContent = `${formatDistance(ca.distanceM)} (T+${Math.round(ca.timeSec)}s)`;
    } else {
      markerCaEl.style.opacity = '0';
    }

    const earthFade =
      focusTarget === 'earth' && orbitCam.distanceM < earthBody.radiusM * 8
        ? 0
        : THREE.MathUtils.clamp((orbitCam.distanceM - 25_000_000) / 30_000_000, 0, 0.85);
    updateMarkerElement(markerEarthEl, earthBody.position, camWorld, vw, vh, earthFade);

    const moonFade =
      focusTarget === 'moon' && orbitCam.distanceM < moonBody.radiusM * 8
        ? 0
        : THREE.MathUtils.clamp((orbitCam.distanceM - 10_000_000) / 20_000_000, 0, 0.85);
    updateMarkerElement(markerMoonEl, moonBody.position, camWorld, vw, vh, moonFade);

    // Update HUD telemetry & Tactical Command Drawer at ~15 Hz
    if (nowMs - lastHudUpdateMs >= 66) {
      updateShipHud(activeEntry, refBody);
      tacticalHud.update(simState, activeEntry.state, cachedManeuverPred);
      lastHudUpdateMs = nowMs;
    }
  }

  syncActiveShipHeader();
  updateShipHud(getActiveEntry(), getEarthBody());
  tacticalHud.update(simState, getActiveEntry().state, cachedManeuverPred);
  requestAnimationFrame(animate);
}

bootstrap();
