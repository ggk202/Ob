import * as THREE from 'three';
import './style.css';
import { computeDeltaV, getShipBlueprint } from './data/shipSchema.ts';
import {
  relativeOffsetToCameraSpace,
  SeamlessOrbitCamera,
  toCameraRelative,
} from './render/floatingOrigin.ts';
import { type LoadedShipModel, loadShipModel } from './render/shipLoader.ts';
import {
  computeOrbitalElements,
  createInitialSimulationState,
  predictTrajectory,
  stepSimulation,
} from './sim/nbody.ts';
import {
  type GravityBody,
  PHYSICAL_CONSTANTS,
  type ShipState,
  type TrajectorySample,
  type Vec3,
} from './sim/types.ts';

type FocusMode = 'ship' | 'vanguard' | 'helios' | 'specter' | 'earth' | 'moon';

const FIXED_STEP_REAL_SEC = 1 / 60;
const ORBIT_SEGMENTS = 240;
const MOON_RING_SEGMENTS = 180;
const TIME_WARP_LEVELS = [1, 10, 50, 250, 1000, 5000] as const;

function createStarfield(): THREE.Points {
  const starCount = 2400;
  const positions = new Float32Array(starCount * 3);
  const colors = new Float32Array(starCount * 3);

  // Deterministic PRNG for consistent star backdrop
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
      // Blue-white O/B star
      colors[idx] = 0.78 * brightness;
      colors[idx + 1] = 0.88 * brightness;
      colors[idx + 2] = 1.0 * brightness;
    } else if (tint > 0.85) {
      // Warm K/G star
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

  // Deep ocean base gradient
  const grad = ctx.createLinearGradient(0, 0, 0, height);
  grad.addColorStop(0, '#cbd5e1');
  grad.addColorStop(0.08, '#10294a');
  grad.addColorStop(0.5, '#0b2242');
  grad.addColorStop(0.92, '#10294a');
  grad.addColorStop(1, '#cbd5e1');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  // Stylized procedural continental masses + atmospheric wisps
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

  // Subtle cloud bands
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

  // Maria patches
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

  // Craters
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
  const sphere = new THREE.Mesh(geo, mat);
  group.add(sphere);

  // Subtle Fresnel atmospheric rim shader
  const atmoGeo = new THREE.SphereGeometry(radiusM * 1.016, 64, 48);
  const atmoMat = new THREE.ShaderMaterial({
    uniforms: {
      uGlowColor: { value: new THREE.Color(0x38bdf8) },
    },
    vertexShader: `
      varying vec3 vNormalWorld;
      varying vec3 vViewDir;
      void main() {
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vNormalWorld = normalize(normalMatrix * normal);
        vViewDir = normalize(-mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: `
      uniform vec3 uGlowColor;
      varying vec3 vNormalWorld;
      varying vec3 vViewDir;
      void main() {
        float rim = 1.0 - max(dot(vNormalWorld, vViewDir), 0.0);
        float intensity = pow(rim, 3.2) * 0.65;
        gl_FragColor = vec4(uGlowColor, intensity);
      }
    `,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.FrontSide,
  });
  const atmosphere = new THREE.Mesh(atmoGeo, atmoMat);
  group.add(atmosphere);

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

function createOrbitLine(segmentCount: number, startColor: THREE.Color, endColor: THREE.Color): THREE.Line {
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
    opacity: 0.85,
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

/**
 * Generates a lightweight procedural orbital IBL environment map via PMREMGenerator
 * (crisp solar specular highlight + cool blue Earthshine albedo bounce + deep space void)
 * so metallic Kapton MLI foil and dark titanium armor plates render with realistic reflections.
 */
function createOrbitalEnvironment(
  renderer: THREE.WebGLRenderer,
  sunDir: THREE.Vector3
): THREE.Texture {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();

  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(0x04070e);

  // Subtle deep-space + cool blue Earthshine ambient sphere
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
        // Deep orbital void baseline
        vec3 col = vec3(0.025, 0.036, 0.058);

        // Cool blue Earthshine hemisphere reflection
        float earthDot = clamp(dot(d, uEarthDir) * 0.65 + 0.35, 0.0, 1.0);
        col += vec3(0.14, 0.30, 0.62) * pow(earthDot, 2.2) * 0.85;

        // Subtle cool-white sunlit rim bounce
        float rimDot = clamp(dot(d, normalize(vec3(0.2, 0.85, -0.5))), 0.0, 1.0);
        col += vec3(0.22, 0.28, 0.38) * pow(rimDot, 3.0) * 0.45;

        // Crisp high-dynamic-range solar disc & corona for sharp metallic glints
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
  const shadowHalfExtent = 46;
  sunLight.shadow.camera.left = -shadowHalfExtent;
  sunLight.shadow.camera.right = shadowHalfExtent;
  sunLight.shadow.camera.top = shadowHalfExtent;
  sunLight.shadow.camera.bottom = -shadowHalfExtent;
  sunLight.shadow.bias = -0.0004;
  sunLight.shadow.normalBias = 0.04;
  scene.add(sunLight);
  scene.add(sunLight.target);

  const hemiLight = new THREE.HemisphereLight(0x4b7bec, 0x0b101a, 0.28);
  scene.add(hemiLight);

  // Starfield centered around floating origin [0, 0, 0]
  scene.add(createStarfield());

  // Simulation state (Earth + Moon + Kestrel-01, Vanguard-01, Helios-01 & Specter-01 in LEO formation)
  const simState = createInitialSimulationState();
  const earthBody = simState.bodies.find((b) => b.id === 'earth')!;
  const moonBody = simState.bodies.find((b) => b.id === 'moon')!;
  const kestrelShip = simState.ships.find((s) => s.id === 'kestrel-01')!;
  const vanguardShip = simState.ships.find((s) => s.id === 'vanguard-01') ?? kestrelShip;
  const heliosShip = simState.ships.find((s) => s.id === 'helios-01') ?? kestrelShip;
  const specterShip = simState.ships.find((s) => s.id === 'specter-01') ?? kestrelShip;

  // Planetary meshes
  const earthGroup = createEarthMesh(earthBody.radiusM);
  const moonMesh = createMoonMesh(moonBody.radiusM);
  scene.add(earthGroup);
  scene.add(moonMesh);

  // Orbit trajectory lines
  const shipOrbitLine = createOrbitLine(
    ORBIT_SEGMENTS,
    new THREE.Color(0x38bdf8),
    new THREE.Color(0x0c4a6e)
  );
  scene.add(shipOrbitLine);

  const moonOrbitRing = createOrbitLine(
    MOON_RING_SEGMENTS,
    new THREE.Color(0x475569),
    new THREE.Color(0x475569)
  );
  scene.add(moonOrbitRing);

  // Precompute Moon circular reference offsets around Earth
  const moonRingOffsets: Vec3[] = [];
  for (let i = 0; i <= MOON_RING_SEGMENTS; i++) {
    const angle = (i / MOON_RING_SEGMENTS) * Math.PI * 2;
    moonRingOffsets.push({
      x: Math.cos(angle) * PHYSICAL_CONSTANTS.EARTH_MOON_DISTANCE_M,
      y: 0,
      z: Math.sin(angle) * PHYSICAL_CONSTANTS.EARTH_MOON_DISTANCE_M,
    });
  }

  // Multi-vessel visual roots & async .glb loaders (with procedural placeholder fallback)
  interface ShipVisualEntry {
    state: ShipState;
    blueprint: ReturnType<typeof getShipBlueprint>;
    group: THREE.Group;
    loaded: LoadedShipModel | null;
  }

  const shipNameEl = document.getElementById('telem-ship-name')!;
  const shipClassEl = document.getElementById('telem-ship-class')!;
  const modelBadgeEl = document.getElementById('telem-model-badge')!;
  const hardpointsEl = document.getElementById('telem-hardpoints')!;

  const shipEntries = new Map<string, ShipVisualEntry>();
  const maxAniso = renderer.capabilities.getMaxAnisotropy();
  let dockedSpectersMounted = false;

  const SPECTER_DOCK_FOLD_RAD = THREE.MathUtils.degToRad(76);
  const SPECTER_DOCK_OFFSET_Y = 1.85;
  const SPECTER_DOCK_OFFSET_Z = 0.5;

  function tryMountDockedSpecters(): void {
    if (dockedSpectersMounted) return;
    const heliosEntry = shipEntries.get(heliosShip.id);
    const specterEntry = shipEntries.get(specterShip.id);
    if (!heliosEntry?.loaded || !specterEntry?.loaded) return;
    if (heliosEntry.loaded.isPlaceholder || specterEntry.loaded.isPlaceholder) return;

    dockedSpectersMounted = true;
    for (let i = 1; i <= 8; i++) {
      const dockId = `hp_dock_0${i}`;
      const dockNode = heliosEntry.loaded.nodes.hardpoints.get(dockId);
      if (!dockNode) continue;

      const droneClone = specterEntry.loaded.root.clone(true);
      droneClone.name = `docked_specter_0${i}`;
      // Flip Specter dorsal docking collar (+Y) onto Helios radial gantry (+Y) while keeping -Z forward
      droneClone.rotation.set(0, 0, Math.PI);
      droneClone.position.set(0, SPECTER_DOCK_OFFSET_Y, SPECTER_DOCK_OFFSET_Z);

      const portPivot = droneClone.getObjectByName('radiator_port_pivot');
      if (portPivot) portPivot.rotation.y = SPECTER_DOCK_FOLD_RAD;
      const stbdPivot = droneClone.getObjectByName('radiator_stbd_pivot');
      if (stbdPivot) stbdPivot.rotation.y = -SPECTER_DOCK_FOLD_RAD;

      dockNode.add(droneClone);
    }
  }

  function getActiveEntry(): ShipVisualEntry {
    return shipEntries.get(simState.activeShipId) ?? shipEntries.get(kestrelShip.id)!;
  }

  function syncActiveShipHeader(): void {
    const entry = getActiveEntry();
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

  for (const shipState of simState.ships) {
    const blueprint = getShipBlueprint(shipState.blueprintId);
    const group = new THREE.Group();
    scene.add(group);
    const entry: ShipVisualEntry = { state: shipState, blueprint, group, loaded: null };
    shipEntries.set(shipState.id, entry);

    loadShipModel(blueprint, maxAniso).then((loaded) => {
      entry.loaded = loaded;
      group.add(loaded.root);
      if (simState.activeShipId === shipState.id) {
        syncActiveShipHeader();
      }
      tryMountDockedSpecters();
    });
  }

  // Focus & UI wiring
  let focusMode: FocusMode = 'ship';
  const focusButtons = Array.from(
    document.querySelectorAll<HTMLButtonElement>('[data-focus]')
  );
  const warpButtons = Array.from(
    document.querySelectorAll<HTMLButtonElement>('[data-warp]')
  );
  const pauseButton = document.getElementById('btn-pause') as HTMLButtonElement;
  const pauseLabel = document.getElementById('pause-label')!;
  const simClockEl = document.getElementById('sim-clock')!;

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
  const markerShipEl = document.getElementById('marker-ship')!;
  const markerShipDistEl = document.getElementById('marker-ship-dist')!;
  const markerVanguardEl = document.getElementById('marker-vanguard')!;
  const markerVanguardDistEl = document.getElementById('marker-vanguard-dist')!;
  const markerHeliosEl = document.getElementById('marker-helios')!;
  const markerHeliosDistEl = document.getElementById('marker-helios-dist')!;
  const markerSpecterEl = document.getElementById('marker-specter')!;
  const markerSpecterDistEl = document.getElementById('marker-specter-dist')!;

  function updateShadowExtent(halfExtent: number): void {
    if (Math.abs(sunLight.shadow.camera.right - halfExtent) < 0.5) return;
    sunLight.shadow.camera.left = -halfExtent;
    sunLight.shadow.camera.right = halfExtent;
    sunLight.shadow.camera.top = halfExtent;
    sunLight.shadow.camera.bottom = -halfExtent;
    sunLight.shadow.camera.far = Math.max(260, halfExtent * 4.5);
    sunLight.shadow.camera.updateProjectionMatrix();
  }

  function setFocusMode(mode: FocusMode): void {
    focusMode = mode;
    for (const btn of focusButtons) {
      btn.classList.toggle('is-active', btn.dataset.focus === mode);
    }

    if (mode === 'ship') {
      simState.activeShipId = kestrelShip.id;
      syncActiveShipHeader();
      refreshTrajectory();
      updateShadowExtent(46);
      orbitCam.setTargetDistance(115);
    } else if (mode === 'vanguard') {
      simState.activeShipId = vanguardShip.id;
      syncActiveShipHeader();
      refreshTrajectory();
      updateShadowExtent(96);
      orbitCam.setTargetDistance(240);
    } else if (mode === 'helios') {
      simState.activeShipId = heliosShip.id;
      syncActiveShipHeader();
      refreshTrajectory();
      updateShadowExtent(155);
      orbitCam.setTargetDistance(360);
    } else if (mode === 'specter') {
      simState.activeShipId = specterShip.id;
      syncActiveShipHeader();
      refreshTrajectory();
      updateShadowExtent(24);
      orbitCam.setTargetDistance(42);
    } else if (mode === 'earth') {
      orbitCam.setTargetDistance(earthBody.radiusM * 3.2);
    } else {
      orbitCam.setTargetDistance(moonBody.radiusM * 4.5);
    }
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

  for (const btn of focusButtons) {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.focus as FocusMode;
      if (mode) setFocusMode(mode);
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
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
      return;
    }
    if (e.code === 'Space') {
      e.preventDefault();
      togglePause();
    } else if (e.key === '1') {
      setFocusMode('ship');
    } else if (e.key === '2') {
      setFocusMode('earth');
    } else if (e.key === '3') {
      setFocusMode('moon');
    } else if (e.key === '4') {
      setFocusMode('vanguard');
    } else if (e.key === '5') {
      setFocusMode('helios');
    } else if (e.key === '6') {
      setFocusMode('specter');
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

  // Trajectory prediction cache
  let cachedTrajectory: TrajectorySample[] = [];
  let lastPredictedSimTime = -Infinity;

  function refreshTrajectory(): void {
    const refBody = simState.bodies.find((b) => b.id === simState.referenceBodyId) ?? earthBody;
    const active = getActiveEntry().state;
    const elements = computeOrbitalElements(active, refBody);
    const durationSec = elements.periodSec ? elements.periodSec * 1.05 : 7200;

    cachedTrajectory = predictTrajectory(simState, active.id, {
      durationSec,
      steps: ORBIT_SEGMENTS,
      referenceBodyId: refBody.id,
    });
    lastPredictedSimTime = simState.simTimeSec;
  }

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

    // Project at a safe intermediate distance strictly inside [camera.near, camera.far]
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

  function animate(nowMs: number): void {
    requestAnimationFrame(animate);

    const realDt = Math.min((nowMs - lastFrameMs) / 1000, 0.1);
    lastFrameMs = nowMs;

    if (!simState.paused) {
      accumulator += realDt;
      while (accumulator >= FIXED_STEP_REAL_SEC) {
        stepSimulation(simState, FIXED_STEP_REAL_SEC * simState.timeWarp);
        accumulator -= FIXED_STEP_REAL_SEC;
      }
    }

    // Recompute N-body predicted trajectory periodically as simulation progresses
    if (Math.abs(simState.simTimeSec - lastPredictedSimTime) > 15) {
      refreshTrajectory();
    }

    const activeEntry = getActiveEntry();

    // Update focus target in float64 world space
    if (focusMode === 'ship') {
      orbitCam.setTargetPosition(kestrelShip.position);
    } else if (focusMode === 'vanguard') {
      orbitCam.setTargetPosition(vanguardShip.position);
    } else if (focusMode === 'helios') {
      orbitCam.setTargetPosition(heliosShip.position);
    } else if (focusMode === 'specter') {
      orbitCam.setTargetPosition(specterShip.position);
    } else if (focusMode === 'earth') {
      orbitCam.setTargetPosition(earthBody.position);
    } else {
      orbitCam.setTargetPosition(moonBody.position);
    }
    orbitCam.update(realDt);

    const camWorld = orbitCam.cameraWorldPos;

    // Position planetary spheres relative to floating origin
    toCameraRelative(earthBody.position, camWorld, earthGroup.position);
    earthGroup.rotation.y = simState.simTimeSec * ((Math.PI * 2) / 86164);

    toCameraRelative(moonBody.position, camWorld, moonMesh.position);
    moonMesh.rotation.y = simState.simTimeSec * ((Math.PI * 2) / 2_360_591);

    // Position all vessels relative to floating origin
    for (const entry of shipEntries.values()) {
      toCameraRelative(entry.state.position, camWorld, entry.group.position);
      entry.group.quaternion.set(
        entry.state.orientation.x,
        entry.state.orientation.y,
        entry.state.orientation.z,
        entry.state.orientation.w
      );
    }

    // Keep tight high-resolution self-shadow frustum locked on the focused warship at close range
    const shipCamRange = activeEntry.group.position.length();
    const shadowsNearShip = shipCamRange < 3500;
    sunLight.castShadow = shadowsNearShip;
    if (shadowsNearShip) {
      let sunOffset = 120;
      if (activeEntry.state.id === heliosShip.id) sunOffset = 280;
      else if (activeEntry.state.id === vanguardShip.id) sunOffset = 160;
      else if (activeEntry.state.id === specterShip.id) sunOffset = 80;
      sunLight.target.position.copy(activeEntry.group.position);
      sunLight.position.copy(activeEntry.group.position).addScaledVector(sunDir, sunOffset);
      sunLight.target.updateMatrixWorld();
    } else {
      sunLight.target.position.set(0, 0, 0);
      sunLight.position.copy(sunDir).multiplyScalar(120);
      sunLight.target.updateMatrixWorld();
    }

    // Update ship orbit trajectory line vertices in float64 -> camera-relative float32
    const refBody = simState.bodies.find((b) => b.id === simState.referenceBodyId) ?? earthBody;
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

    // Update screen-space markers
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const kestrelDist = updateMarkerElement(
      markerShipEl,
      kestrelShip.position,
      camWorld,
      vw,
      vh,
      focusMode === 'ship' ? THREE.MathUtils.clamp((orbitCam.distanceM - 450) / 800, 0, 1) : 0.85
    );
    markerShipDistEl.textContent = formatDistance(kestrelDist);

    const vanguardDist = updateMarkerElement(
      markerVanguardEl,
      vanguardShip.position,
      camWorld,
      vw,
      vh,
      focusMode === 'vanguard' ? THREE.MathUtils.clamp((orbitCam.distanceM - 650) / 900, 0, 1) : 0.85
    );
    markerVanguardDistEl.textContent = formatDistance(vanguardDist);

    const heliosDist = updateMarkerElement(
      markerHeliosEl,
      heliosShip.position,
      camWorld,
      vw,
      vh,
      focusMode === 'helios' ? THREE.MathUtils.clamp((orbitCam.distanceM - 950) / 1200, 0, 1) : 0.85
    );
    markerHeliosDistEl.textContent = formatDistance(heliosDist);

    const specterDist = updateMarkerElement(
      markerSpecterEl,
      specterShip.position,
      camWorld,
      vw,
      vh,
      focusMode === 'specter' ? THREE.MathUtils.clamp((orbitCam.distanceM - 220) / 500, 0, 1) : 0.85
    );
    markerSpecterDistEl.textContent = formatDistance(specterDist);

    const earthFade =
      focusMode === 'earth' && orbitCam.distanceM < earthBody.radiusM * 8
        ? 0
        : THREE.MathUtils.clamp((orbitCam.distanceM - 25_000_000) / 30_000_000, 0, 0.85);
    updateMarkerElement(markerEarthEl, earthBody.position, camWorld, vw, vh, earthFade);

    const moonFade =
      focusMode === 'moon' && orbitCam.distanceM < moonBody.radiusM * 8
        ? 0
        : THREE.MathUtils.clamp((orbitCam.distanceM - 10_000_000) / 20_000_000, 0, 0.85);
    updateMarkerElement(markerMoonEl, moonBody.position, camWorld, vw, vh, moonFade);

    // Update HUD telemetry at ~15 Hz
    if (nowMs - lastHudUpdateMs >= 66) {
      updateShipHud(activeEntry, refBody);
      lastHudUpdateMs = nowMs;
    }
  }

  syncActiveShipHeader();
  updateShipHud(getActiveEntry(), earthBody);
  requestAnimationFrame(animate);
}

bootstrap();
