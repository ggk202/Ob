import * as THREE from 'three';
import type { Vec3 } from '../sim/types.ts';

export interface EarthSystemOptions {
  radiusM: number;
  sunDir: THREE.Vector3;
  renderer: THREE.WebGLRenderer;
}

interface QualityPreset {
  terrainWidth: number;
  terrainHeight: number;
  normalWidth: number;
  normalHeight: number;
  cloudSteps: number;
  atmoSteps: number;
  sunSteps: number;
  surfaceSegW: number;
  surfaceSegH: number;
  cloudSegW: number;
  cloudSegH: number;
}

const GLSL_NOISE_LIB = /* glsl */ `
  const float EARTH_PI = 3.14159265359;
  const float EARTH_TAU = 6.28318530718;

  vec2 dirToEquirect(vec3 d) {
    float u = atan(d.z, d.x) / EARTH_TAU + 0.5;
    float v = asin(clamp(d.y, -1.0, 1.0)) / EARTH_PI + 0.5;
    return vec2(u, v);
  }

  vec3 equirectToDir(vec2 uv) {
    float lon = (uv.x - 0.5) * EARTH_TAU;
    float lat = (uv.y - 0.5) * EARTH_PI;
    float c = cos(lat);
    return vec3(c * cos(lon), sin(lat), c * sin(lon));
  }

  float hash31(vec3 p) {
    p = fract(p * vec3(443.8975, 397.2973, 491.1871));
    p += dot(p, p.yzx + 19.19);
    return fract((p.x + p.y) * p.z);
  }

  float vnoise3(vec3 x) {
    vec3 i = floor(x);
    vec3 f = fract(x);
    f = f * f * (3.0 - 2.0 * f);

    float n000 = hash31(i + vec3(0.0, 0.0, 0.0));
    float n100 = hash31(i + vec3(1.0, 0.0, 0.0));
    float n010 = hash31(i + vec3(0.0, 1.0, 0.0));
    float n110 = hash31(i + vec3(1.0, 1.0, 0.0));
    float n001 = hash31(i + vec3(0.0, 0.0, 1.0));
    float n101 = hash31(i + vec3(1.0, 0.0, 1.0));
    float n011 = hash31(i + vec3(0.0, 1.0, 1.0));
    float n111 = hash31(i + vec3(1.0, 1.0, 1.0));

    float nx00 = mix(n000, n100, f.x);
    float nx10 = mix(n010, n110, f.x);
    float nx01 = mix(n001, n101, f.x);
    float nx11 = mix(n011, n111, f.x);

    float nxy0 = mix(nx00, nx10, f.y);
    float nxy1 = mix(nx01, nx11, f.y);

    return mix(nxy0, nxy1, f.z);
  }

  float fbm3(vec3 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 3; i++) {
      v += a * vnoise3(p);
      p = p * 2.07 + vec3(13.7, -7.3, 19.1);
      a *= 0.5;
    }
    return v;
  }

  float fbm5(vec3 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 5; i++) {
      v += a * vnoise3(p);
      p = p * 2.04 + vec3(17.3, -11.9, 23.7);
      a *= 0.5;
    }
    return v;
  }

  float ridgedFbm4(vec3 p) {
    float v = 0.0;
    float a = 0.52;
    float weight = 1.0;
    for (int i = 0; i < 4; i++) {
      float n = 1.0 - abs(vnoise3(p) * 2.0 - 1.0);
      n = n * n * weight;
      weight = clamp(n * 1.8, 0.15, 1.0);
      v += n * a;
      p = p * 2.13 + vec3(-9.1, 14.3, -17.9);
      a *= 0.48;
    }
    return v;
  }

  vec3 rotateYVec(vec3 v, float angle) {
    float c = cos(angle);
    float s = sin(angle);
    return vec3(c * v.x + s * v.z, v.y, -s * v.x + c * v.z);
  }

  vec2 raySphereIntersect(vec3 ro, vec3 rd, float radius) {
    float b = dot(ro, rd);
    float c = dot(ro, ro) - radius * radius;
    float h = b * b - c;
    if (h < 0.0) return vec2(-1.0);
    float sq = sqrt(h);
    return vec2(-b - sq, -b + sq);
  }
`;

const BAKE_QUAD_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

/**
 * Pass 1 GPU bake: synthesizes seamless 3D-spherical planetary data:
 *   R = Elevation / bathymetry (sea level = 0.50, abyss = 0.05, alpine peaks = 0.96)
 *   G = Climate moisture / biome humidity (0 = hyper-arid desert, 1 = tropical rainforest)
 *   B = Night-side urban city-light density (coastlines, basins, hubs, arterial corridors)
 *   A = Macro weather cloud field (mid-latitude cyclonic swirls + ITCZ + clear subtropical belts)
 */
const BAKE_TERRAIN_FRAGMENT = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  ${GLSL_NOISE_LIB}

  // Rotates a point around a storm center on the sphere to create realistic cyclonic cloud bands
  vec3 applyCycloneSwirl(vec3 p, vec3 center, float radius, float strength) {
    float d = length(p - center);
    if (d > radius) return p;
    float falloff = smoothstep(radius, 0.0, d);
    float angle = strength * falloff * falloff;
    vec3 axis = normalize(center);
    vec3 rel = p - axis * dot(p, axis);
    vec3 perp = cross(axis, rel);
    return normalize(axis * dot(p, axis) + rel * cos(angle) + perp * sin(angle));
  }

  void main() {
    vec3 p = equirectToDir(vUv);
    float absLat = abs(p.y);

    // 1. CONTINENTAL PLATES + DOMAIN WARPING (~34% land, ~66% ocean)
    vec3 warp = vec3(
      fbm3(p * 1.9 + vec3(4.1, -2.3, 7.8)),
      fbm3(p * 1.9 + vec3(-6.4, 5.2, -3.1)),
      fbm3(p * 1.9 + vec3(2.9, 8.7, -5.5))
    ) - 0.5;
    vec3 pw = normalize(p + warp * 0.42);

    float macroCont = fbm5(pw * 1.65 + vec3(1.2, -0.7, 2.4));
    float detailCont = fbm5(pw * 4.4 + vec3(-3.8, 2.1, 1.5));
    float islands = fbm3(p * 11.5 + vec3(6.2, -4.4, 3.1));

    // Slightly suppress polar ocean so Antarctica-like southern cap + northern archipelago emerge naturally
    float southCap = smoothstep(0.84, 0.95, -p.y + (macroCont - 0.5) * 0.14);
    float baseField = macroCont * 0.72 + detailCont * 0.24 + islands * 0.04;
    baseField = mix(baseField, 0.72, southCap * 0.85);

    // Sea level sits cleanly at 0.50
    float landSigned = (baseField - 0.535) * 2.15;

    // 2. TECTONIC ALPINE MOUNTAIN CHAINS (concentrated along subduction ridges, not uniform static)
    float tectonicBelt = smoothstep(0.42, 0.72, fbm3(pw * 2.9 + vec3(-8.2, 3.4, 6.1)));
    float inlandMask = smoothstep(0.015, 0.12, landSigned);
    float ridges = ridgedFbm4(pw * 9.5 + warp * 1.4);
    float microRidges = ridgedFbm4(p * 26.0 + vec3(2.4, -5.1, 8.3));
    float mountains = (ridges * 0.76 + microRidges * 0.24) * tectonicBelt * inlandMask;

    // Ocean bathymetry: coastal shelves dropping smoothly to abyssal plains + mid-ocean ridges
    float oceanDepth = smoothstep(-0.48, 0.0, landSigned);
    float oceanRidge = ridgedFbm4(p * 5.2 + vec3(9.1, -3.2, -6.7)) * 0.08 * (1.0 - oceanDepth);
    float elevOcean = 0.08 + 0.42 * pow(oceanDepth, 0.58) + oceanRidge;

    float elevLand = 0.50 + clamp(landSigned * 0.28 + mountains * 0.44, 0.0, 0.48);
    float elev = landSigned > 0.0 ? elevLand : min(0.499, elevOcean);

    // 3. HADLEY-CELL CLIMATE & MOISTURE
    // Equatorial rain belt -> Subtropical desert belt (~20-34 deg) -> Temperate humid belt -> Polar dry
    float eqWet = exp(-pow(absLat / 0.24, 2.0));
    float subtropDry = exp(-pow((absLat - 0.43) / 0.17, 2.0));
    float tempWet = exp(-pow((absLat - 0.72) / 0.22, 2.0));
    float climateNoise = fbm5(p * 3.1 + vec3(-4.2, 6.8, -2.5));
    float coastalHumidity = exp(-max(0.0, elev - 0.50) * 14.0);
    float rainShadow = smoothstep(0.62, 0.85, elev) * 0.25;

    float moisture = 0.46
      + eqWet * 0.36
      - subtropDry * 0.44
      + tempWet * 0.22
      + (climateNoise - 0.5) * 0.44
      + coastalHumidity * 0.14
      - rainShadow;
    moisture = clamp(moisture, 0.0, 1.0);

    // 4. NIGHT-SIDE URBAN CITY LIGHTS (crisp coastal megacity hubs + scattered towns + delicate corridors)
    float isLand = smoothstep(0.501, 0.505, elev);
    float habitableElev = 1.0 - smoothstep(0.58, 0.69, elev);
    float habitableLat = 1.0 - smoothstep(0.74, 0.86, absLat);
    float habitableClimate = smoothstep(0.16, 0.42, moisture);
    float coastalPref = 0.28 + 1.05 * exp(-max(0.0, elev - 0.502) * 38.0);

    float regionalPop = smoothstep(0.32, 0.72, fbm3(p * 4.6 + vec3(11.3, -4.7, 2.9)));
    float metroCore = pow(smoothstep(0.62, 0.90, vnoise3(p * 24.0 + vec3(-7.1, 3.3, 12.4))), 2.6);
    float metroCluster = pow(smoothstep(0.56, 0.88, vnoise3(p * 52.0 + vec3(5.2, -9.8, 1.7))), 2.8);
    float smallTowns = pow(smoothstep(0.64, 0.92, vnoise3(p * 105.0 + vec3(-2.8, 6.1, -8.4))), 3.0);
    // Thin delicate arterial highway threads linking major urban hubs
    float roadRidge = 1.0 - abs(vnoise3(p * 34.0 + warp * 1.9) * 2.0 - 1.0);
    float corridors = pow(smoothstep(0.92, 0.995, roadRidge), 2.5) * regionalPop * 0.34;

    float city = (metroCore * 1.25 + metroCluster * 0.72 + smallTowns * 0.48 + corridors)
      * regionalPop * coastalPref * isLand * habitableElev * habitableLat * habitableClimate;
    city = clamp(city * 1.85, 0.0, 1.0);

    // 5. MACRO WEATHER CLOUD FIELD (cyclonic vortices + equatorial ITCZ + clear subtropical highs)
    vec3 pc = p;
    pc = applyCycloneSwirl(pc, normalize(vec3( 0.62,  0.56,  0.54)), 0.46,  4.8);
    pc = applyCycloneSwirl(pc, normalize(vec3(-0.71,  0.48,  0.51)), 0.42,  4.2);
    pc = applyCycloneSwirl(pc, normalize(vec3(-0.28, -0.64, -0.71)), 0.50, -5.0);
    pc = applyCycloneSwirl(pc, normalize(vec3( 0.55, -0.58, -0.60)), 0.44, -4.4);
    pc = applyCycloneSwirl(pc, normalize(vec3( 0.14,  0.67, -0.73)), 0.38,  3.8);
    pc = applyCycloneSwirl(pc, normalize(vec3(-0.84, -0.45,  0.30)), 0.40, -4.0);

    vec3 cWarp = vec3(
      fbm3(pc * 3.0 + vec3(1.7, -5.2, 3.4)),
      fbm3(pc * 3.0 + vec3(-4.1, 2.9, -6.3)),
      fbm3(pc * 3.0 + vec3(7.3, 1.1, -2.8))
    ) - 0.5;
    vec3 pcw = normalize(pc + cWarp * 0.30);

    float cBase = fbm5(pcw * vec3(3.0, 4.6, 3.0) + vec3(3.1, -1.8, 5.4));
    float cDetail = fbm5(pcw * 9.5 + vec3(-6.2, 4.7, -1.9));
    float cWisps = ridgedFbm4(pcw * 7.2 + vec3(2.2, 7.1, -4.6));

    float cloudRaw = cBase * 0.54 + cDetail * 0.32 + cWisps * 0.14;
    float stormBias = eqWet * 0.11 - subtropDry * 0.13 + tempWet * 0.09;
    float cloudMacro = smoothstep(0.45 - stormBias, 0.74 - stormBias * 0.4, cloudRaw);

    gl_FragColor = vec4(elev, moisture, city, cloudMacro);
  }
`;

/**
 * Pass 2 GPU bake: computes spherical tangent-space elevation gradients (normal bump),
 * alpine crevice AO, and crisp coastal shelf mask from earthTerrainRT.
 */
const BAKE_NORMAL_FRAGMENT = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  uniform sampler2D uTerrainMap;
  uniform vec2 uTexelSize;

  const float EARTH_PI = 3.14159265359;

  void main() {
    float lat = (vUv.y - 0.5) * EARTH_PI;
    float cosLat = max(cos(lat), 0.14);

    float du = uTexelSize.x;
    float dv = uTexelSize.y;

    float eC = texture2D(uTerrainMap, vUv).r;
    float eL = texture2D(uTerrainMap, vec2(fract(vUv.x - du), vUv.y)).r;
    float eR = texture2D(uTerrainMap, vec2(fract(vUv.x + du), vUv.y)).r;
    float eD = texture2D(uTerrainMap, vec2(vUv.x, clamp(vUv.y - dv, 0.001, 0.999))).r;
    float eU = texture2D(uTerrainMap, vec2(vUv.x, clamp(vUv.y + dv, 0.001, 0.999))).r;

    // Flatten gradients over ocean water so sea surfaces stay mirror-smooth for sun glint
    float landMask = smoothstep(0.498, 0.506, eC);
    float dLon = ((eR - eL) / cosLat) * 9.5 * landMask;
    float dLat = (eU - eD) * 9.5 * landMask;

    // Curvature-based alpine valley AO
    float laplacian = (eL + eR + eD + eU) * 0.25 - eC;
    float ao = clamp(1.0 - max(0.0, laplacian * 14.0) * landMask, 0.45, 1.0);

    // Coastal shallow-water shelf mask
    float shelf = smoothstep(0.36, 0.499, eC) * (1.0 - smoothstep(0.499, 0.505, eC));

    gl_FragColor = vec4(
      clamp(0.5 + dLon, 0.0, 1.0),
      clamp(0.5 + dLat, 0.0, 1.0),
      ao,
      shelf
    );
  }
`;

const EARTH_SURFACE_VERTEX = /* glsl */ `
  #include <common>
  #include <logdepthbuf_pars_vertex>

  uniform sampler2D uTerrainMap;
  uniform float uRadiusM;
  uniform float uDispScale;
  uniform vec3 uPlanetCenterNorm;
  uniform mat3 uPlanetRotMat;

  varying vec3 vLocalDir;
  varying vec3 vWorldNormal;
  varying vec3 vCamRelNorm;

  void main() {
    vec3 localDir = normalize(position);
    vLocalDir = localDir;

    // Subtle physically-proportioned vertex altitude lift for alpine ranges
    float elev = 0.5;
    if (uDispScale > 0.0) {
      float u = atan(localDir.z, localDir.x) / 6.28318530718 + 0.5;
      float v = asin(clamp(localDir.y, -1.0, 1.0)) / 3.14159265359 + 0.5;
      elev = texture2D(uTerrainMap, vec2(u, v)).r;
    }
    float landHeightNorm = max(0.0, elev - 0.50) * 0.0022 * uDispScale;
    vec3 displacedPos = position + localDir * (landHeightNorm * uRadiusM);

    vWorldNormal = normalize(uPlanetRotMat * localDir);
    vec3 posPlanetNorm = uPlanetRotMat * (localDir * (1.0 + landHeightNorm));
    vCamRelNorm = uPlanetCenterNorm + posPlanetNorm;

    gl_Position = projectionMatrix * modelViewMatrix * vec4(displacedPos, 1.0);
    #include <logdepthbuf_vertex>
  }
`;

const EARTH_SURFACE_FRAGMENT = /* glsl */ `
  precision highp float;
  #include <common>
  #include <logdepthbuf_pars_fragment>
  ${GLSL_NOISE_LIB}

  uniform sampler2D uTerrainMap;
  uniform sampler2D uNormalMap;
  uniform vec3 uSunDir;
  uniform vec3 uPlanetCenterNorm;
  uniform mat3 uPlanetRotMat;
  uniform mat3 uPlanetInvRotMat;
  uniform float uCloudDrift;

  varying vec3 vLocalDir;
  varying vec3 vWorldNormal;
  varying vec3 vCamRelNorm;

  // Lightweight physical Rayleigh+Mie view-ray transmittance so terrain blends into the limb haze
  vec3 computeSurfaceTransmittance(vec3 worldDir, vec3 viewDir) {
    float mu = max(dot(worldDir, -viewDir), 0.05);
    float airMass = 1.0 / (mu + 0.14 * pow(max(0.0, 1.0 - mu), 2.5));
    vec3 betaR = vec3(0.048, 0.114, 0.275);
    vec3 betaM = vec3(0.022);
    return exp(-(betaR + betaM) * airMass * 0.72);
  }

  // Solar transmittance at the surface point for warm golden-hour & crimson terminator lighting
  vec3 computeSunTransmittance(float NdotL) {
    float s = clamp(NdotL, -0.08, 1.0);
    float airMass = 1.0 / (max(s, 0.0) + 0.075);
    vec3 tau = vec3(0.045, 0.115, 0.275) * min(airMass, 16.0);
    return exp(-tau);
  }

  void main() {
    vec3 pLocal = normalize(vLocalDir);
    vec2 eqUv = dirToEquirect(pLocal);

    vec4 terrain = texture2D(uTerrainMap, eqUv);
    vec4 normData = texture2D(uNormalMap, eqUv);

    float elev = terrain.r;
    float moisture = terrain.g;
    float cityMacro = terrain.b;
    float ao = normData.b;
    float shelfMask = normData.a;

    // Seamless 3D spherical micro-detail so LEO close-ups stay sharp with zero pole pinching
    float micro1 = vnoise3(pLocal * 46.0 + vec3(3.1, -7.4, 5.2));
    float micro2 = vnoise3(pLocal * 118.0 + vec3(-8.3, 4.9, -2.7));
    float micro3 = vnoise3(pLocal * 270.0 + vec3(11.7, 2.3, -9.4));
    float microDetail = (micro1 * 0.52 + micro2 * 0.32 + micro3 * 0.16) - 0.5;

    float absLat = abs(pLocal.y);
    float elevMicro = elev + microDetail * 0.018 * smoothstep(0.495, 0.52, elev);
    float isLand = smoothstep(0.4985, 0.5035, elevMicro);

    // --- 1. MULTI-BIOME TERRAIN & BATHYMETRY ALBEDO ---
    // Ocean: deep sapphire abyssal plains -> rich marine blue -> turquoise coastal shelves
    float oceanGrad = clamp((elev - 0.08) / 0.42, 0.0, 1.0);
    vec3 deepOcean = vec3(0.010, 0.036, 0.095);
    vec3 midOcean  = vec3(0.016, 0.082, 0.195);
    vec3 shelfCyan = vec3(0.045, 0.245, 0.315);
    vec3 oceanCol = mix(deepOcean, midOcean, smoothstep(0.15, 0.85, oceanGrad));
    oceanCol = mix(oceanCol, shelfCyan, clamp(shelfMask * 0.88 + smoothstep(0.47, 0.50, elev) * 0.45, 0.0, 1.0));

    // Land biomes driven by elevation, latitude, and moisture
    float landAlt = clamp((elevMicro - 0.50) / 0.45, 0.0, 1.0);
    float moistMicro = clamp(moisture + microDetail * 0.16, 0.0, 1.0);

    vec3 desertHot  = vec3(0.56, 0.44, 0.29);
    vec3 desertRed  = vec3(0.46, 0.30, 0.19);
    vec3 steppeDry  = vec3(0.35, 0.34, 0.22);
    vec3 forestTemp = vec3(0.085, 0.19, 0.078);
    vec3 forestTrop = vec3(0.042, 0.145, 0.055);
    vec3 tundraCol  = vec3(0.24, 0.26, 0.22);
    vec3 rockHigh   = vec3(0.26, 0.24, 0.22);
    vec3 snowCol    = vec3(0.84, 0.88, 0.93);

    vec3 aridBiome = mix(desertHot, desertRed, smoothstep(0.35, 0.72, micro1));
    vec3 lushBiome = mix(forestTemp, forestTrop, smoothstep(0.55, 0.12, absLat));
    vec3 lowland = mix(aridBiome, steppeDry, smoothstep(0.16, 0.42, moistMicro));
    lowland = mix(lowland, lushBiome, smoothstep(0.38, 0.72, moistMicro));

    // Sub-arctic boreal / tundra transition
    float tundraMask = smoothstep(0.76, 0.89, absLat + microDetail * 0.10);
    lowland = mix(lowland, tundraCol, tundraMask * 0.78);

    // Rocky alpine slopes at high altitude
    float rockMask = smoothstep(0.28, 0.62, landAlt + microDetail * 0.08);
    vec3 landCol = mix(lowland, rockHigh, rockMask);

    // Snow-capped alpine peaks (strictly highest mountain crests) + genuine polar ice caps (> ~72 deg lat)
    float snowLine = mix(0.74, 0.34, smoothstep(0.45, 0.90, absLat));
    float alpineSnow = smoothstep(snowLine - 0.05, snowLine + 0.08, landAlt + microDetail * 0.05);
    float polarIce = smoothstep(0.915, 0.965, absLat + (elev - 0.5) * 0.14 + microDetail * 0.05);
    float snowMask = clamp(max(alpineSnow, polarIce), 0.0, 1.0);
    landCol = mix(landCol, snowCol, snowMask);

    // Subtle sandy beaches right on low dry coastlines
    float beachMask = (1.0 - smoothstep(0.0, 0.032, landAlt)) * (1.0 - snowMask) * smoothstep(0.75, 0.2, absLat);
    landCol = mix(landCol, vec3(0.54, 0.47, 0.34), beachMask * 0.42);

    // Apply micro surface variation & valley AO
    landCol *= (0.86 + 0.28 * micro1) * mix(1.0, ao, 0.75);

    // Polar sea-ice pack on high-latitude oceans
    float seaIce = smoothstep(0.935, 0.975, absLat + microDetail * 0.06);
    oceanCol = mix(oceanCol, vec3(0.78, 0.85, 0.91), seaIce);

    vec3 albedo = mix(oceanCol, landCol, isLand);

    // --- 2. SPHERICAL TANGENT-SPACE RELIEF NORMAL ---
    vec3 worldUp = vec3(0.0, 1.0, 0.0);
    vec3 localEast = normalize(cross(worldUp, pLocal) + vec3(0.0001, 0.0, 0.0001));
    vec3 localNorth = normalize(cross(pLocal, localEast));

    float gradLon = (normData.r - 0.5) * 2.0;
    float gradLat = (normData.g - 0.5) * 2.0;

    // True finite-difference 3D micro-bump gradient (matched to micro2 frequency & offset) + gentle ocean swell
    vec3 micro2Offset = vec3(-8.3, 4.9, -2.7);
    float epsMicro = 0.0012;
    float microSlopeE = (vnoise3((pLocal + localEast * epsMicro) * 118.0 + micro2Offset) - micro2)
      * 0.85 * isLand * (0.25 + landAlt * 1.05);
    float microSlopeN = (vnoise3((pLocal + localNorth * epsMicro) * 118.0 + micro2Offset) - micro2)
      * 0.85 * isLand * (0.25 + landAlt * 1.05);
    float seaWaveE = (micro3 - 0.5) * 0.04 * (1.0 - isLand);
    float seaWaveN = (micro2 - 0.5) * 0.04 * (1.0 - isLand);

    vec3 localPerturbed = normalize(
      pLocal
      - localEast * (gradLon * 0.58 + microSlopeE + seaWaveE)
      - localNorth * (gradLat * 0.58 + microSlopeN + seaWaveN)
    );
    vec3 N = normalize(uPlanetRotMat * localPerturbed);
    vec3 Ngeom = normalize(vWorldNormal);
    vec3 V = normalize(-vCamRelNorm);
    vec3 L = normalize(uSunDir);

    float NdotL = dot(N, L);
    float geomNdotL = dot(Ngeom, L);
    // Blend a touch of macro geometric illumination so steep shaded mountain slopes stay softly lit by sky bounce
    float litRelief = mix(max(NdotL, 0.0), max(geomNdotL, 0.0), 0.16);
    float dayTerm = litRelief * smoothstep(-0.08, 0.08, geomNdotL);

    // --- 3. ANALYTICAL CLOUD SHADOWS CAST ONTO SURFACE ---
    float cloudShadow = 0.0;
    if (geomNdotL > -0.02) {
      float tCloud = 0.0024 / max(geomNdotL, 0.14);
      vec3 shadowPosW = normalize(Ngeom + L * tCloud);
      vec3 shadowLocal = normalize(uPlanetInvRotMat * shadowPosW);
      float driftAngle = uCloudDrift * (1.0 + 0.30 * cos(shadowLocal.y * 4.5));
      vec3 shadowDrifted = rotateYVec(shadowLocal, -driftAngle);
      float cMacro = texture2D(uTerrainMap, dirToEquirect(shadowDrifted)).a;
      float cMicro = fbm3(shadowDrifted * 24.0 + vec3(1.4, -2.2, 3.8));
      cloudShadow = smoothstep(0.16, 0.68, cMacro * (0.65 + 0.68 * cMicro));
    }
    float shadowFactor = 1.0 - cloudShadow * 0.76;

    // --- 4. DIRECT SUNLIGHT + SILKY OCEAN SPECULAR SUN-GLINT ---
    vec3 sunCol = vec3(3.10, 2.98, 2.82) * computeSunTransmittance(geomNdotL);
    vec3 diffuse = albedo * sunCol * dayTerm * shadowFactor;

    // Silky realistic orbital ocean sun-glint (no hard white billiard dot)
    vec3 H = normalize(L + V);
    float NdotH = max(dot(N, H), 0.0);
    float waterMask = (1.0 - isLand) * (1.0 - seaIce);
    float specWide = pow(NdotH, 24.0) * 0.20;
    float specTight = pow(NdotH, 115.0) * 0.56;
    float fresnel = pow(1.0 - max(dot(Ngeom, V), 0.0), 4.0);
    vec3 oceanSpec = sunCol * (specWide + specTight) * (0.30 + 0.70 * fresnel) * waterMask * smoothstep(0.0, 0.15, geomNdotL) * shadowFactor;

    // Subtle blue Rayleigh sky ambient on sunlit hemisphere + faint terminator twilight bounce
    float twilight = smoothstep(-0.22, 0.25, geomNdotL);
    vec3 skyBounce = albedo * vec3(0.075, 0.14, 0.26) * twilight * (1.0 - cloudShadow * 0.35);

    // --- 5. NIGHT-SIDE CITY LIGHTS (crisp pinpoint urban constellations & golden metro cores) ---
    float nightMask = smoothstep(0.05, -0.15, geomNdotL);
    vec3 cityEmission = vec3(0.0);
    if (nightMask > 0.001 && cityMacro > 0.012) {
      float pCluster = pow(smoothstep(0.32, 0.88, vnoise3(pLocal * 165.0 + vec3(2.3, -4.1, 7.9))), 1.9);
      float pPinpoint = pow(smoothstep(0.46, 0.94, vnoise3(pLocal * 410.0 + vec3(-6.4, 8.2, -3.5))), 2.6);
      float urbanPoints = cityMacro * (0.18 + 1.35 * pCluster + 1.65 * pPinpoint);

      vec3 sodiumAmber = vec3(1.00, 0.54, 0.14);
      vec3 warmWhite   = vec3(1.00, 0.90, 0.66);
      vec3 cityTint = mix(sodiumAmber, warmWhite, smoothstep(0.35, 0.92, cityMacro * pCluster + pPinpoint * 0.4));

      float localCloud = texture2D(uTerrainMap, dirToEquirect(rotateYVec(pLocal, -uCloudDrift))).a;
      float cloudDim = 1.0 - localCloud * 0.55;
      cityEmission = cityTint * urbanPoints * nightMask * cloudDim * 2.05;
    }

    // --- 6. COMPOSE WITH AERIAL TRANSMITTANCE ---
    vec3 surfaceRadiance = diffuse + oceanSpec + skyBounce + cityEmission;
    vec3 viewTrans = computeSurfaceTransmittance(Ngeom, -V);
    vec3 finalCol = surfaceRadiance * viewTrans;

    gl_FragColor = vec4(finalCol, 1.0);
    #include <logdepthbuf_fragment>
  }
`;

function createCloudFragmentShader(cloudSteps: number): string {
  return /* glsl */ `
    precision highp float;
    #include <common>
    #include <logdepthbuf_pars_fragment>
    ${GLSL_NOISE_LIB}

    #define CLOUD_STEPS ${cloudSteps}

    uniform sampler2D uTerrainMap;
    uniform vec3 uSunDir;
    uniform vec3 uPlanetCenterNorm;
    uniform mat3 uPlanetInvRotMat;
    uniform float uCloudDrift;

    varying vec3 vCamRelNorm;

    const float R_CLOUD_MIN = 1.0014;
    const float R_CLOUD_MAX = 1.0036;

    // Henyey-Greenstein phase function for silver-lining forward scatter
    float hgPhase(float cosTheta, float g) {
      float g2 = g * g;
      float denom = 1.0 + g2 - 2.0 * g * cosTheta;
      return (1.0 - g2) / (4.0 * EARTH_PI * pow(max(denom, 0.001), 1.5));
    }

    float sampleCloudDensity(vec3 posW, out float macroOut, out float cityBelowOut) {
      float r = length(posW);
      float h = clamp((r - R_CLOUD_MIN) / (R_CLOUD_MAX - R_CLOUD_MIN), 0.0, 1.0);
      if (h <= 0.001 || h >= 0.999) {
        macroOut = 0.0;
        cityBelowOut = 0.0;
        return 0.0;
      }

      vec3 pLocal = normalize(uPlanetInvRotMat * posW);
      float driftAngle = uCloudDrift * (1.0 + 0.30 * cos(pLocal.y * 4.5));
      vec3 pDrifted = rotateYVec(pLocal, -driftAngle);

      vec4 tSample = texture2D(uTerrainMap, dirToEquirect(pDrifted));
      float macro = tSample.a;
      macroOut = macro;
      cityBelowOut = texture2D(uTerrainMap, dirToEquirect(pLocal)).b;

      if (macro < 0.06) return 0.0;

      // Vertical cumulus / anvil density envelope (flat base, billowing tops)
      float vertProfile = smoothstep(0.0, 0.18, h) * smoothstep(1.0, 0.32, h);

      // 3D billowing volumetric cumulus cells (3 octaves so LEO views show crisp cloud structure)
      vec3 q = pDrifted * 26.0 + vec3(0.0, h * 2.1, 0.0);
      float n1 = vnoise3(q);
      float n2 = vnoise3(q * 2.4 + vec3(7.1, -3.4, 5.9));
      float n3 = vnoise3(q * 5.6 + vec3(-4.8, 9.2, -6.1));
      float billow = n1 * 0.54 + n2 * 0.30 + n3 * 0.16;

      // Carve edges cleanly so clouds form crisp puffs & swirling bands rather than fog
      float density = smoothstep(0.28, 0.78, macro * (0.55 + 0.80 * billow)) * vertProfile;
      return density;
    }

    void main() {
      vec3 ro = -uPlanetCenterNorm;
      vec3 rd = normalize(vCamRelNorm);

      vec2 hitOuter = raySphereIntersect(ro, rd, R_CLOUD_MAX);
      if (hitOuter.y <= 0.0) discard;

      vec2 hitInner = raySphereIntersect(ro, rd, R_CLOUD_MIN);
      float tStart = max(0.0, hitOuter.x);
      float tEnd = (hitInner.x > 0.0) ? min(hitOuter.y, hitInner.x) : hitOuter.y;
      if (tEnd <= tStart) discard;

      // Clamp very long grazing chords slightly so step spacing stays crisp at the limb
      float pathLen = min(tEnd - tStart, 0.14);
      float ds = pathLen / float(CLOUD_STEPS);

      // Screen-space interleaved gradient jitter eliminates raymarch layer banding
      float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));

      vec3 L = normalize(uSunDir);
      float cosTheta = dot(rd, L);
      float phase = mix(0.45, hgPhase(cosTheta, 0.58) * 3.8, 0.45);

      vec3 accumLight = vec3(0.0);
      float transmittance = 1.0;

      // Extinction scaled to normalized shell thickness (0.0022 radii) for bright crisp cumulus cores
      float sigmaT = 1180.0;

      for (int i = 0; i < CLOUD_STEPS; i++) {
        float t = tStart + (float(i) + jitter) * ds;
        vec3 posW = ro + rd * t;

        float macroVal;
        float cityBelow;
        float dens = sampleCloudDensity(posW, macroVal, cityBelow);

        if (dens > 0.004) {
          vec3 upDir = normalize(posW);
          float NdotL = dot(upDir, L);
          float litMask = smoothstep(-0.14, 0.10, NdotL);

          // 2-tap directional self-shadowing toward Sun
          float shadowAcc = 0.0;
          if (litMask > 0.01) {
            float dm1, dc1, dm2, dc2;
            shadowAcc += sampleCloudDensity(posW + L * 0.00055, dm1, dc1) * 0.72;
            shadowAcc += sampleCloudDensity(posW + L * 0.00145, dm2, dc2) * 1.25;
          }
          float sunTrans = exp(-shadowAcc * 3.1);
          // Multi-scatter powder term keeps bright cumulus tops crisp while giving undersides depth
          float powder = 0.58 + 0.42 * (1.0 - exp(-dens * 3.5));

          // Rayleigh sunset/sunrise reddening along the terminator
          float sunAirMass = 1.0 / (max(NdotL, 0.0) + 0.055);
          vec3 sunsetCol = exp(-vec3(0.045, 0.135, 0.34) * min(sunAirMass, 16.0));

          // Height-based ambient sky light (bright ivory-white tops, cool blue-grey undersides)
          float hNorm = clamp((length(posW) - R_CLOUD_MIN) / (R_CLOUD_MAX - R_CLOUD_MIN), 0.0, 1.0);
          vec3 directLight = vec3(3.65, 3.58, 3.48) * sunsetCol * litMask * sunTrans * powder * phase;
          vec3 ambientLight = mix(vec3(0.08, 0.14, 0.25), vec3(0.32, 0.46, 0.70), hNorm) * smoothstep(-0.22, 0.25, NdotL);

          // Night-side warm urban underglow scattering upward into low clouds over cities
          float nightMask = smoothstep(0.04, -0.18, NdotL);
          vec3 cityGlow = vec3(1.0, 0.56, 0.18) * cityBelow * nightMask * (1.0 - hNorm * 0.65) * 0.62;

          vec3 scatterCol = directLight + ambientLight + cityGlow;

          // Subtle aerial view-ray attenuation
          float viewMu = max(dot(upDir, -rd), 0.06);
          float viewAir = 1.0 / (viewMu + 0.18);
          vec3 viewTint = exp(-vec3(0.025, 0.065, 0.15) * viewAir * 0.40);
          scatterCol *= viewTint;

          float stepTrans = exp(-dens * ds * sigmaT);
          accumLight += transmittance * (1.0 - stepTrans) * scatterCol;
          transmittance *= stepTrans;
          if (transmittance < 0.015) break;
        }
      }

      float alpha = 1.0 - transmittance;
      if (alpha < 0.004) discard;

      // Convert accumulated premultiplied radiance to straight alpha for NormalBlending
      gl_FragColor = vec4(accumLight / max(alpha, 0.001), clamp(alpha, 0.0, 0.98));
      #include <logdepthbuf_fragment>
    }
  `;
}

const SHELL_VERTEX_SHADER = /* glsl */ `
  #include <common>
  #include <logdepthbuf_pars_vertex>

  uniform float uRadiusM;
  uniform vec3 uPlanetCenterNorm;
  uniform mat3 uPlanetRotMat;

  varying vec3 vCamRelNorm;

  void main() {
    vec3 localPosNorm = position / uRadiusM;
    vec3 worldPosFromPlanetNorm = uPlanetRotMat * localPosNorm;
    vCamRelNorm = uPlanetCenterNorm + worldPosFromPlanetNorm;

    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    #include <logdepthbuf_vertex>
  }
`;

function createAtmosphereFragmentShader(atmoSteps: number, sunSteps: number): string {
  return /* glsl */ `
    precision highp float;
    #include <common>
    #include <logdepthbuf_pars_fragment>
    ${GLSL_NOISE_LIB}

    #define ATMO_STEPS ${atmoSteps}
    #define SUN_STEPS ${sunSteps}

    uniform vec3 uSunDir;
    uniform vec3 uPlanetCenterNorm;

    varying vec3 vCamRelNorm;

    const float R_PLANET = 1.0;
    const float R_ATMO   = 1.028;

    // Physically proportioned scale heights (in normalized Earth radii) tuned for vivid LEO + full-globe limb
    const float H_RAYLEIGH = 0.0031;
    const float H_MIE      = 0.00075;

    // Scattering coefficients (per normalized radius unit) derived from Earth's zenith optical depths
    const vec3 BETA_R = vec3(18.5, 44.5, 110.0);
    const vec3 BETA_M = vec3(32.0);
    const float MIE_G = 0.78;

    float rayleighPhase(float cosTheta) {
      return (3.0 / (16.0 * EARTH_PI)) * (1.0 + cosTheta * cosTheta);
    }

    float miePhase(float cosTheta, float g) {
      float g2 = g * g;
      float num = 3.0 * (1.0 - g2) * (1.0 + cosTheta * cosTheta);
      float denom = 8.0 * EARTH_PI * (2.0 + g2) * pow(max(1.0 + g2 - 2.0 * g * cosTheta, 0.001), 1.5);
      return num / denom;
    }

    vec2 computeSunOpticalDepth(vec3 samplePos, vec3 sunDir) {
      // Check Earth solid shadow occlusion
      vec2 hitP = raySphereIntersect(samplePos, sunDir, R_PLANET * 0.9992);
      if (hitP.x > 0.0) return vec2(1e6, 1e6);

      vec2 hitA = raySphereIntersect(samplePos, sunDir, R_ATMO);
      float len = max(hitA.y, 0.0);
      float ds = len / float(SUN_STEPS);
      float odR = 0.0;
      float odM = 0.0;

      for (int j = 0; j < SUN_STEPS; j++) {
        vec3 p = samplePos + sunDir * ((float(j) + 0.5) * ds);
        float h = max(0.0, length(p) - R_PLANET);
        odR += exp(-h / H_RAYLEIGH) * ds;
        odM += exp(-h / H_MIE) * ds;
      }
      return vec2(odR, odM);
    }

    void main() {
      vec3 ro = -uPlanetCenterNorm;
      vec3 rd = normalize(vCamRelNorm);

      vec2 hitAtmo = raySphereIntersect(ro, rd, R_ATMO);
      if (hitAtmo.y <= 0.0) discard;

      float tStart = max(0.0, hitAtmo.x);
      float tEnd = hitAtmo.y;

      vec2 hitPlanet = raySphereIntersect(ro, rd, R_PLANET);
      bool hitsSurface = hitPlanet.x > 0.0;
      if (hitsSurface) {
        tEnd = min(tEnd, hitPlanet.x);
      }
      if (tEnd <= tStart) discard;

      float ds = (tEnd - tStart) / float(ATMO_STEPS);
      vec3 L = normalize(uSunDir);
      float cosTheta = dot(rd, L);

      float phaseR = rayleighPhase(cosTheta);
      float phaseM = miePhase(cosTheta, MIE_G);

      vec3 sumR = vec3(0.0);
      vec3 sumM = vec3(0.0);
      float viewOdR = 0.0;
      float viewOdM = 0.0;

      for (int i = 0; i < ATMO_STEPS; i++) {
        float t = tStart + (float(i) + 0.5) * ds;
        vec3 p = ro + rd * t;
        float h = max(0.0, length(p) - R_PLANET);

        float densR = exp(-h / H_RAYLEIGH) * ds;
        float densM = exp(-h / H_MIE) * ds;
        viewOdR += densR;
        viewOdM += densM;

        vec2 sunOd = computeSunOpticalDepth(p, L);
        if (sunOd.x < 1e5) {
          vec3 tau = BETA_R * (viewOdR + sunOd.x) + BETA_M * 1.12 * (viewOdM + sunOd.y);
          vec3 atten = exp(-tau);
          sumR += densR * atten;
          sumM += densM * atten;
        }
      }

      // Soften nadir aerial haze slightly over the planet face so continents remain crisp while limb stays luminous
      float faceScale = hitsSurface ? 0.82 : 1.18;
      vec3 sunIntensity = vec3(22.0, 21.4, 20.6) * faceScale;
      vec3 radiance = sunIntensity * (sumR * BETA_R * phaseR + sumM * BETA_M * phaseM * 0.55);

      // Subtle deep-indigo nightglow airglow band on the dark limb
      if (!hitsSurface) {
        float minDist = length(ro + rd * clamp(-dot(ro, rd), tStart, tEnd));
        float limbH = clamp((minDist - R_PLANET) / (R_ATMO - R_PLANET), 0.0, 1.0);
        float nightAirglow = exp(-pow((limbH - 0.16) / 0.14, 2.0)) * 0.025;
        radiance += vec3(0.08, 0.22, 0.42) * nightAirglow;
      }

      gl_FragColor = vec4(radiance, 1.0);
      #include <logdepthbuf_fragment>
    }
  `;
}

function detectQualityPreset(): QualityPreset {
  const isTouchOrMobile =
    typeof navigator !== 'undefined' &&
    (/iPad|iPhone|iPod|Android|Mobile/i.test(navigator.userAgent) ||
      (navigator.maxTouchPoints > 1 && typeof window !== 'undefined' && window.innerWidth <= 1400));
  const lowCores =
    typeof navigator !== 'undefined' &&
    typeof navigator.hardwareConcurrency === 'number' &&
    navigator.hardwareConcurrency <= 4;

  if (isTouchOrMobile || lowCores) {
    return {
      terrainWidth: 2048,
      terrainHeight: 1024,
      normalWidth: 1024,
      normalHeight: 512,
      cloudSteps: 6,
      atmoSteps: 8,
      sunSteps: 4,
      surfaceSegW: 128,
      surfaceSegH: 84,
      cloudSegW: 96,
      cloudSegH: 64,
    };
  }

  return {
    terrainWidth: 4096,
    terrainHeight: 2048,
    normalWidth: 2048,
    normalHeight: 1024,
    cloudSteps: 10,
    atmoSteps: 12,
    sunSteps: 4,
    surfaceSegW: 192,
    surfaceSegH: 128,
    cloudSegW: 128,
    cloudSegH: 96,
  };
}

/**
 * Multi-layer physically shaded Earth renderer built for floating-origin logarithmic-depth spaceflight:
 *   1. GPU-synthesized seamless 3D spherical elevation/bathymetry/biomes/city-lights/clouds maps
 *   2. Displaced & normal-mapped multi-biome surface with ocean GGX glint, cloud shadows & night cities
 *   3. Raymarched volumetric cloud shell with Beer-Lambert self-shadowing, silver lining & urban underglow
 *   4. Physical Rayleigh + Mie atmospheric scattering shell with sunset terminator & aerial perspective
 */
export class EarthSystem {
  public readonly group: THREE.Group;

  private readonly radiusM: number;
  private readonly terrainRT: THREE.WebGLRenderTarget;
  private readonly normalRT: THREE.WebGLRenderTarget;

  private readonly surfaceGeo: THREE.SphereGeometry;
  private readonly surfaceMat: THREE.ShaderMaterial;
  private readonly cloudGeo: THREE.SphereGeometry;
  private readonly cloudMat: THREE.ShaderMaterial;
  private readonly atmoGeo: THREE.SphereGeometry;
  private readonly atmoMat: THREE.ShaderMaterial;

  private readonly planetCenterNorm = new THREE.Vector3();
  private readonly planetRotMat = new THREE.Matrix3();
  private readonly planetInvRotMat = new THREE.Matrix3();
  private readonly rotMat4 = new THREE.Matrix4();

  constructor(options: EarthSystemOptions) {
    this.radiusM = options.radiusM;
    this.group = new THREE.Group();

    const preset = detectQualityPreset();
    const { terrainRT, normalRT } = this.bakePlanetMaps(options.renderer, preset);
    this.terrainRT = terrainRT;
    this.normalRT = normalRT;

    const sunDir = options.sunDir.clone().normalize();
    const canVertexSample = options.renderer.capabilities.maxVertexTextures > 0;

    // 1. Earth Surface Sphere (opaque, writes logarithmic depth)
    this.surfaceGeo = new THREE.SphereGeometry(
      this.radiusM,
      preset.surfaceSegW,
      preset.surfaceSegH
    );
    this.surfaceMat = new THREE.ShaderMaterial({
      uniforms: {
        uTerrainMap: { value: this.terrainRT.texture },
        uNormalMap: { value: this.normalRT.texture },
        uSunDir: { value: sunDir.clone() },
        uRadiusM: { value: this.radiusM },
        uDispScale: { value: canVertexSample ? 1.0 : 0.0 },
        uPlanetCenterNorm: { value: this.planetCenterNorm },
        uPlanetRotMat: { value: this.planetRotMat },
        uPlanetInvRotMat: { value: this.planetInvRotMat },
        uCloudDrift: { value: 0 },
      },
      vertexShader: EARTH_SURFACE_VERTEX,
      fragmentShader: EARTH_SURFACE_FRAGMENT,
      side: THREE.FrontSide,
    });
    const surfaceMesh = new THREE.Mesh(this.surfaceGeo, this.surfaceMat);
    surfaceMesh.frustumCulled = false;
    this.group.add(surfaceMesh);

    // 2. Volumetric Cloud Deck Sphere (R = 1.0036 * R_earth, renders before atmosphere & ship plumes)
    this.cloudGeo = new THREE.SphereGeometry(
      this.radiusM * 1.0036,
      preset.cloudSegW,
      preset.cloudSegH
    );
    this.cloudMat = new THREE.ShaderMaterial({
      uniforms: {
        uTerrainMap: { value: this.terrainRT.texture },
        uSunDir: { value: sunDir.clone() },
        uRadiusM: { value: this.radiusM },
        uPlanetCenterNorm: { value: this.planetCenterNorm },
        uPlanetRotMat: { value: this.planetRotMat },
        uPlanetInvRotMat: { value: this.planetInvRotMat },
        uCloudDrift: { value: 0 },
      },
      vertexShader: SHELL_VERTEX_SHADER,
      fragmentShader: createCloudFragmentShader(preset.cloudSteps),
      transparent: true,
      depthTest: true,
      depthWrite: false,
      side: THREE.FrontSide,
    });
    const cloudMesh = new THREE.Mesh(this.cloudGeo, this.cloudMat);
    cloudMesh.renderOrder = -2;
    cloudMesh.frustumCulled = false;
    this.group.add(cloudMesh);

    // 3. Physical Rayleigh + Mie Atmosphere Scattering Shell (R = 1.028 * R_earth)
    this.atmoGeo = new THREE.SphereGeometry(this.radiusM * 1.028, 96, 64);
    this.atmoMat = new THREE.ShaderMaterial({
      uniforms: {
        uSunDir: { value: sunDir.clone() },
        uRadiusM: { value: this.radiusM },
        uPlanetCenterNorm: { value: this.planetCenterNorm },
        uPlanetRotMat: { value: this.planetRotMat },
      },
      vertexShader: SHELL_VERTEX_SHADER,
      fragmentShader: createAtmosphereFragmentShader(preset.atmoSteps, preset.sunSteps),
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthTest: true,
      depthWrite: false,
      side: THREE.FrontSide,
    });
    const atmoMesh = new THREE.Mesh(this.atmoGeo, this.atmoMat);
    atmoMesh.renderOrder = -1;
    atmoMesh.frustumCulled = false;
    this.group.add(atmoMesh);
  }

  private bakePlanetMaps(
    renderer: THREE.WebGLRenderer,
    preset: QualityPreset
  ): { terrainRT: THREE.WebGLRenderTarget; normalRT: THREE.WebGLRenderTarget } {
    const rtOpts: THREE.RenderTargetOptions = {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
      generateMipmaps: false,
      depthBuffer: false,
      stencilBuffer: false,
    };

    const terrainRT = new THREE.WebGLRenderTarget(preset.terrainWidth, preset.terrainHeight, rtOpts);
    terrainRT.texture.wrapS = THREE.RepeatWrapping;
    terrainRT.texture.wrapT = THREE.ClampToEdgeWrapping;
    terrainRT.texture.colorSpace = THREE.NoColorSpace;

    const normalRT = new THREE.WebGLRenderTarget(preset.normalWidth, preset.normalHeight, rtOpts);
    normalRT.texture.wrapS = THREE.RepeatWrapping;
    normalRT.texture.wrapT = THREE.ClampToEdgeWrapping;
    normalRT.texture.colorSpace = THREE.NoColorSpace;

    // Save renderer state so bake writes exact linear data with zero tone-mapping distortion
    const prevTarget = renderer.getRenderTarget();
    const prevToneMapping = renderer.toneMapping;
    const prevAutoClear = renderer.autoClear;

    renderer.toneMapping = THREE.NoToneMapping;
    renderer.autoClear = true;

    const orthoCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const quadGeo = new THREE.PlaneGeometry(2, 2);

    // Pass 1: Synthesize terrain elevation, moisture, city lights & macro clouds
    const pass1Scene = new THREE.Scene();
    const pass1Mat = new THREE.ShaderMaterial({
      vertexShader: BAKE_QUAD_VERTEX,
      fragmentShader: BAKE_TERRAIN_FRAGMENT,
      depthTest: false,
      depthWrite: false,
    });
    pass1Scene.add(new THREE.Mesh(quadGeo, pass1Mat));
    renderer.setRenderTarget(terrainRT);
    renderer.render(pass1Scene, orthoCam);

    // Pass 2: Synthesize spherical tangent-space relief gradients, AO & coastal shelf mask
    const pass2Scene = new THREE.Scene();
    const pass2Mat = new THREE.ShaderMaterial({
      uniforms: {
        uTerrainMap: { value: terrainRT.texture },
        uTexelSize: {
          value: new THREE.Vector2(1 / preset.terrainWidth, 1 / preset.terrainHeight),
        },
      },
      vertexShader: BAKE_QUAD_VERTEX,
      fragmentShader: BAKE_NORMAL_FRAGMENT,
      depthTest: false,
      depthWrite: false,
    });
    pass2Scene.add(new THREE.Mesh(quadGeo, pass2Mat));
    renderer.setRenderTarget(normalRT);
    renderer.render(pass2Scene, orthoCam);

    // Restore renderer state & dispose temporary bake geometry/materials
    renderer.setRenderTarget(prevTarget);
    renderer.toneMapping = prevToneMapping;
    renderer.autoClear = prevAutoClear;

    quadGeo.dispose();
    pass1Mat.dispose();
    pass2Mat.dispose();

    return { terrainRT, normalRT };
  }

  public update(
    planetWorldPos: Vec3,
    camWorldPos: Vec3,
    simTimeSec: number,
    sunDir: THREE.Vector3
  ): void {
    // Compute planet center relative to camera in Float64 before dividing by radiusM
    const dx = planetWorldPos.x - camWorldPos.x;
    const dy = planetWorldPos.y - camWorldPos.y;
    const dz = planetWorldPos.z - camWorldPos.z;

    this.group.position.set(dx, dy, dz);

    const invR = 1 / this.radiusM;
    this.planetCenterNorm.set(dx * invR, dy * invR, dz * invR);

    // Sidereal Earth rotation (~86,164 s) with initial prime longitude showcasing diverse continents + coastline at LEO spawn
    const rotY = 0.95 + simTimeSec * ((Math.PI * 2) / 86164);
    this.group.rotation.y = rotY;

    this.rotMat4.makeRotationY(rotY);
    this.planetRotMat.setFromMatrix4(this.rotMat4);
    this.rotMat4.makeRotationY(-rotY);
    this.planetInvRotMat.setFromMatrix4(this.rotMat4);

    // Differential atmospheric super-rotation / cloud wind drift
    const cloudDrift = simTimeSec * 0.000028;

    this.surfaceMat.uniforms.uSunDir.value.copy(sunDir);
    this.surfaceMat.uniforms.uCloudDrift.value = cloudDrift;

    this.cloudMat.uniforms.uSunDir.value.copy(sunDir);
    this.cloudMat.uniforms.uCloudDrift.value = cloudDrift;

    this.atmoMat.uniforms.uSunDir.value.copy(sunDir);

    // If camera ever dips inside the atmosphere shell, flip to BackSide so sky remains unbroken
    const camDistNorm = this.planetCenterNorm.length();
    const insideAtmo = camDistNorm < 1.030;
    this.atmoMat.side = insideAtmo ? THREE.BackSide : THREE.FrontSide;
    this.atmoMat.depthTest = !insideAtmo;
  }

  public dispose(): void {
    this.terrainRT.dispose();
    this.normalRT.dispose();
    this.surfaceGeo.dispose();
    this.surfaceMat.dispose();
    this.cloudGeo.dispose();
    this.cloudMat.dispose();
    this.atmoGeo.dispose();
    this.atmoMat.dispose();
  }
}
