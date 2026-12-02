export type HardpointKind = 'engine_main' | 'rcs' | 'railgun' | 'pdc' | 'laser_pd' | 'vls' | 'dock';

export interface HardpointDef {
  id: string;
  kind: HardpointKind;
  /** Local position relative to ship Center of Mass [0, 0, 0] in meters (-Z forward, +Y dorsal, +X starboard). */
  position: readonly [number, number, number];
  /** Nominal local firing / exhaust axis unit vector. */
  direction: readonly [number, number, number];
  /** Optional traversal cone or gimbal limit in degrees. */
  arcDeg?: number;
  /** Optional local turret pitch bore axis ('-Z' default for radial turrets; '+Y' for axial nose director). */
  boreAxis?: '-Z' | '+Y';
  label?: string;
}

export interface ShipDimensionsM {
  width: number;
  height: number;
  length: number;
}

export interface PropulsionSpec {
  mainThrustN: number;
  ispSeconds: number;
  propellantCapacityKg: number;
}

export interface ThermalSpec {
  reactorPowerW: number;
  maxCoreTempK: number;
  radiatorAreaM2: number;
  /** Effective thermal mass (J/K) controlling heat-up and cooldown responsiveness. */
  thermalCapacityJK: number;
  /** Waste heat rejected into core at 100% main drive throttle (W). */
  driveWasteHeatW: number;
}

export interface RadiatorRigSpec {
  /** 'swing_y' = rigid hinge fold around local Y (Specter); 'retract_x' = accordion truss retract along local X. */
  mode: 'swing_y' | 'retract_x';
  /** Fold angle in degrees when stowed (for 'swing_y'). */
  stowedAngleDeg?: number;
  /** Minimum X scale when stowed (for 'retract_x'). */
  minScaleX?: number;
  /** Deployment transition rate (0..1 per second). */
  deploySpeedPerSec: number;
}

export interface DrivePlumeSpec {
  style: 'ntr_bell' | 'cluster_bell' | 'fusion_torch' | 'stealth_2d';
  coreColor: number;
  outerColor: number;
  lengthM: number;
  radiusM: number;
  /** Optional axial Z offset inside hp_engine_main (e.g., Helios open pinch starts inside the 4 coils). */
  startZOffsetM?: number;
}

export interface RailgunWeaponSpec {
  muzzleSpeedMps: number;
  slugMassKg: number;
  cooldownSec: number;
  wasteHeatJ: number;
  ammoPerMount: number;
  damageMJ: number;
}

export interface LaserWeaponSpec {
  opticalPowerW: number;
  apertureDiameterM: number;
  wavelengthM: number;
  efficiency: number;
  maxRangeM: number;
}

export interface PdcWeaponSpec {
  muzzleSpeedMps: number;
  fireIntervalSec: number;
  pdRangeM: number;
  ammoPerMount: number;
  damageMJ: number;
}

export interface TorpedoWeaponSpec {
  cellsPerBank: number;
  ejectSpeedMps: number;
  thrustMps2: number;
  deltaVMps: number;
  cooldownSec: number;
  damageMJ: number;
}

export interface WeaponLoadoutSpec {
  railgun?: RailgunWeaponSpec;
  laser?: LaserWeaponSpec;
  pdc?: PdcWeaponSpec;
  torpedo?: TorpedoWeaponSpec;
}

export interface ArmorProfileMm {
  nose: number;
  flank: number;
  aft: number;
}

export interface ShipBlueprint {
  id: string;
  name: string;
  hullClass: string;
  modelUrl: string;
  dimensionsM: ShipDimensionsM;
  /** Effective collision sphere radius in meters for swept ordnance & beam hit detection. */
  boundingRadiusM: number;
  /** Structural hull hitpoint pool (MJ equivalent after armor mitigation). */
  hullHpMJ: number;
  /** Nominal RCS attitude slew rate (rad/s). */
  turnRateRadPerSec: number;
  dryMassKg: number;
  propulsion: PropulsionSpec;
  thermal: ThermalSpec;
  radiatorRig: RadiatorRigSpec;
  drivePlume: DrivePlumeSpec;
  weapons: WeaponLoadoutSpec;
  armorMm: ArmorProfileMm;
  hardpoints: readonly HardpointDef[];
}

export const STANDARD_GRAVITY_MPS2 = 9.80665;
const BASE_URL = typeof import.meta.env !== 'undefined' ? import.meta.env.BASE_URL : './';

export const KESTREL_CORVETTE: ShipBlueprint = {
  id: 'kestrel_corvette',
  name: 'Kestrel-Class Corvette',
  hullClass: 'Corvette',
  modelUrl: `${BASE_URL}assets/ships/kestrel_corvette.glb`,
  dimensionsM: {
    width: 14,
    height: 12,
    length: 68,
  },
  boundingRadiusM: 22,
  hullHpMJ: 1400,
  turnRateRadPerSec: 0.42,
  dryMassKg: 1_200_000,
  propulsion: {
    propellantCapacityKg: 480_000,
    mainThrustN: 2_800_000,
    ispSeconds: 1200,
  },
  thermal: {
    reactorPowerW: 45_000_000,
    maxCoreTempK: 1350,
    radiatorAreaM2: 320,
    thermalCapacityJK: 1_100_000,
    driveWasteHeatW: 72_000_000,
  },
  radiatorRig: {
    mode: 'retract_x',
    minScaleX: 0.12,
    deploySpeedPerSec: 0.45,
  },
  drivePlume: {
    style: 'ntr_bell',
    coreColor: 0xe0f2fe,
    outerColor: 0x38bdf8,
    lengthM: 34,
    radiusM: 2.8,
  },
  weapons: {
    railgun: {
      muzzleSpeedMps: 8500,
      slugMassKg: 18,
      cooldownSec: 2.2,
      wasteHeatJ: 42_000_000,
      ammoPerMount: 40,
      damageMJ: 650,
    },
    pdc: {
      muzzleSpeedMps: 1800,
      fireIntervalSec: 0.11,
      pdRangeM: 2600,
      ammoPerMount: 1800,
      damageMJ: 18,
    },
    torpedo: {
      cellsPerBank: 8,
      ejectSpeedMps: 18,
      thrustMps2: 45,
      deltaVMps: 3600,
      cooldownSec: 1.5,
      damageMJ: 950,
    },
  },
  armorMm: {
    nose: 180,
    flank: 45,
    aft: 30,
  },
  hardpoints: [
    {
      id: 'hp_engine_main',
      kind: 'engine_main',
      position: [0, 0, 34],
      direction: [0, 0, 1],
      label: 'Main Drive Nozzle',
    },
    {
      id: 'hp_railgun_01',
      kind: 'railgun',
      position: [0, 0, -34],
      direction: [0, 0, -1],
      arcDeg: 4,
      label: 'Spinal Railgun',
    },
    {
      id: 'hp_pdc_01',
      kind: 'pdc',
      position: [0, 5.8, -11],
      direction: [0, 1, 0],
      arcDeg: 180,
      label: 'Dorsal PDC',
    },
    {
      id: 'hp_pdc_02',
      kind: 'pdc',
      position: [0, -5.8, -11],
      direction: [0, -1, 0],
      arcDeg: 180,
      label: 'Ventral PDC',
    },
    {
      id: 'hp_vls_01',
      kind: 'vls',
      position: [0, 4.8, 3],
      direction: [0, 1, 0],
      arcDeg: 360,
      label: 'Dorsal VLS Bay',
    },
    {
      id: 'hp_rcs_fwd_port_dorsal',
      kind: 'rcs',
      position: [-4.85, 3.85, -20.6],
      direction: [-0.7071, 0.7071, 0],
      label: 'Fwd Port-Dorsal RCS Quad',
    },
    {
      id: 'hp_rcs_fwd_stbd_dorsal',
      kind: 'rcs',
      position: [4.85, 3.85, -20.6],
      direction: [0.7071, 0.7071, 0],
      label: 'Fwd Stbd-Dorsal RCS Quad',
    },
    {
      id: 'hp_rcs_fwd_port_ventral',
      kind: 'rcs',
      position: [-4.85, -3.85, -20.6],
      direction: [-0.7071, -0.7071, 0],
      label: 'Fwd Port-Ventral RCS Quad',
    },
    {
      id: 'hp_rcs_fwd_stbd_ventral',
      kind: 'rcs',
      position: [4.85, -3.85, -20.6],
      direction: [0.7071, -0.7071, 0],
      label: 'Fwd Stbd-Ventral RCS Quad',
    },
    {
      id: 'hp_rcs_aft_port_dorsal',
      kind: 'rcs',
      position: [-3.95, 3.25, 25.4],
      direction: [-0.7071, 0.7071, 0],
      label: 'Aft Port-Dorsal RCS Quad',
    },
    {
      id: 'hp_rcs_aft_stbd_dorsal',
      kind: 'rcs',
      position: [3.95, 3.25, 25.4],
      direction: [0.7071, 0.7071, 0],
      label: 'Aft Stbd-Dorsal RCS Quad',
    },
    {
      id: 'hp_rcs_aft_port_ventral',
      kind: 'rcs',
      position: [-3.95, -3.25, 25.4],
      direction: [-0.7071, -0.7071, 0],
      label: 'Aft Port-Ventral RCS Quad',
    },
    {
      id: 'hp_rcs_aft_stbd_ventral',
      kind: 'rcs',
      position: [3.95, -3.25, 25.4],
      direction: [0.7071, -0.7071, 0],
      label: 'Aft Stbd-Ventral RCS Quad',
    },
  ],
};

export const VANGUARD_CRUISER: ShipBlueprint = {
  id: 'vanguard_cruiser',
  name: 'Vanguard-Class Cruiser',
  hullClass: 'Heavy Cruiser',
  modelUrl: `${BASE_URL}assets/ships/vanguard_cruiser.glb`,
  dimensionsM: {
    width: 22,
    height: 22,
    length: 128,
  },
  boundingRadiusM: 38,
  hullHpMJ: 3800,
  turnRateRadPerSec: 0.24,
  dryMassKg: 4_600_000,
  propulsion: {
    propellantCapacityKg: 6_400_000,
    mainThrustN: 16_000_000,
    ispSeconds: 1450,
  },
  thermal: {
    reactorPowerW: 320_000_000,
    maxCoreTempK: 1480,
    radiatorAreaM2: 3100,
    thermalCapacityJK: 9_200_000,
    driveWasteHeatW: 540_000_000,
  },
  radiatorRig: {
    mode: 'retract_x',
    minScaleX: 0.10,
    deploySpeedPerSec: 0.35,
  },
  drivePlume: {
    style: 'cluster_bell',
    coreColor: 0xf0f9ff,
    outerColor: 0x60a5fa,
    lengthM: 42,
    radiusM: 2.35,
  },
  weapons: {
    railgun: {
      muzzleSpeedMps: 7200,
      slugMassKg: 12,
      cooldownSec: 2.8,
      wasteHeatJ: 34_000_000,
      ammoPerMount: 32,
      damageMJ: 420,
    },
    laser: {
      opticalPowerW: 25_000_000,
      apertureDiameterM: 1.8,
      wavelengthM: 1.06e-6,
      efficiency: 0.26,
      maxRangeM: 18_000,
    },
    pdc: {
      muzzleSpeedMps: 1800,
      fireIntervalSec: 0.10,
      pdRangeM: 2800,
      ammoPerMount: 2400,
      damageMJ: 20,
    },
    torpedo: {
      cellsPerBank: 6,
      ejectSpeedMps: 20,
      thrustMps2: 42,
      deltaVMps: 3800,
      cooldownSec: 1.2,
      damageMJ: 980,
    },
  },
  armorMm: {
    nose: 220,
    flank: 35,
    aft: 90,
  },
  hardpoints: [
    {
      id: 'hp_engine_main',
      kind: 'engine_main',
      position: [0, 0, 59],
      direction: [0, 0, 1],
      label: 'Center Main Drive Nozzle',
    },
    {
      id: 'hp_engine_main_02',
      kind: 'engine_main',
      position: [-3.64, 3.64, 59],
      direction: [0, 0, 1],
      label: 'Port-Dorsal Drive Nozzle',
    },
    {
      id: 'hp_engine_main_03',
      kind: 'engine_main',
      position: [3.64, 3.64, 59],
      direction: [0, 0, 1],
      label: 'Stbd-Dorsal Drive Nozzle',
    },
    {
      id: 'hp_engine_main_04',
      kind: 'engine_main',
      position: [-3.64, -3.64, 59],
      direction: [0, 0, 1],
      label: 'Port-Ventral Drive Nozzle',
    },
    {
      id: 'hp_engine_main_05',
      kind: 'engine_main',
      position: [3.64, -3.64, 59],
      direction: [0, 0, 1],
      label: 'Stbd-Ventral Drive Nozzle',
    },
    {
      id: 'hp_laser_01',
      kind: 'laser_pd',
      position: [0, 11.35, 7],
      direction: [0, 1, 0],
      arcDeg: 180,
      label: 'Dorsal ABL Laser PD',
    },
    {
      id: 'hp_laser_02',
      kind: 'laser_pd',
      position: [0, -11.35, 7],
      direction: [0, -1, 0],
      arcDeg: 180,
      label: 'Ventral ABL Laser PD',
    },
    {
      id: 'hp_laser_03',
      kind: 'laser_pd',
      position: [11.35, 0, 7],
      direction: [1, 0, 0],
      arcDeg: 180,
      label: 'Starboard ABL Laser PD',
    },
    {
      id: 'hp_laser_04',
      kind: 'laser_pd',
      position: [-11.35, 0, 7],
      direction: [-1, 0, 0],
      arcDeg: 180,
      label: 'Port ABL Laser PD',
    },
    {
      id: 'hp_laser_05',
      kind: 'laser_pd',
      position: [0, 0, -65],
      direction: [0, 0, -1],
      arcDeg: 156,
      boreAxis: '+Y',
      label: 'Nose Axial ABL Laser Director',
    },
    {
      id: 'hp_railgun_01',
      kind: 'railgun',
      position: [6.65, 0, -56.4],
      direction: [0, 0, -1],
      arcDeg: 2,
      label: 'Starboard Bow Recessed Railgun',
    },
    {
      id: 'hp_railgun_02',
      kind: 'railgun',
      position: [-6.65, 0, -56.4],
      direction: [0, 0, -1],
      arcDeg: 2,
      label: 'Port Bow Recessed Railgun',
    },
    {
      id: 'hp_vls_01',
      kind: 'vls',
      position: [0, 8.85, -19.5],
      direction: [0, 1, 0],
      arcDeg: 360,
      label: 'Dorsal VLS Bank (Cells 01-08)',
    },
    {
      id: 'hp_vls_02',
      kind: 'vls',
      position: [0, -8.85, -19.5],
      direction: [0, -1, 0],
      arcDeg: 360,
      label: 'Ventral VLS Bank (Cells 09-16)',
    },
    {
      id: 'hp_vls_03',
      kind: 'vls',
      position: [8.85, 0, -19.5],
      direction: [1, 0, 0],
      arcDeg: 360,
      label: 'Starboard VLS Bank (Cells 17-24)',
    },
    {
      id: 'hp_vls_04',
      kind: 'vls',
      position: [-8.85, 0, -19.5],
      direction: [-1, 0, 0],
      arcDeg: 360,
      label: 'Port VLS Bank (Cells 25-32)',
    },
    {
      id: 'hp_vls_05',
      kind: 'vls',
      position: [0, 6.72, -51],
      direction: [0, 0.973, -0.231],
      arcDeg: 180,
      label: 'Dorsal Bow Recessed Torpedo Bay (4-Cell)',
    },
    {
      id: 'hp_vls_06',
      kind: 'vls',
      position: [0, -6.72, -51],
      direction: [0, -0.973, -0.231],
      arcDeg: 180,
      label: 'Ventral Bow Recessed Torpedo Bay (4-Cell)',
    },
    {
      id: 'hp_pdc_01',
      kind: 'pdc',
      position: [0, 8.75, -37],
      direction: [0, 1, 0],
      arcDeg: 180,
      label: 'Dorsal Citadel Kinetic PDC',
    },
    {
      id: 'hp_pdc_02',
      kind: 'pdc',
      position: [0, -8.75, -37],
      direction: [0, -1, 0],
      arcDeg: 180,
      label: 'Ventral Citadel Kinetic PDC',
    },
    {
      id: 'hp_rcs_fwd_port_dorsal',
      kind: 'rcs',
      position: [-5.84, 5.84, -49.2],
      direction: [-0.7071, 0.7071, 0],
      label: 'Bow Inline Port-Dorsal RCS',
    },
    {
      id: 'hp_rcs_fwd_stbd_dorsal',
      kind: 'rcs',
      position: [5.84, 5.84, -49.2],
      direction: [0.7071, 0.7071, 0],
      label: 'Bow Inline Stbd-Dorsal RCS',
    },
    {
      id: 'hp_rcs_fwd_port_ventral',
      kind: 'rcs',
      position: [-5.84, -5.84, -49.2],
      direction: [-0.7071, -0.7071, 0],
      label: 'Bow Inline Port-Ventral RCS',
    },
    {
      id: 'hp_rcs_fwd_stbd_ventral',
      kind: 'rcs',
      position: [5.84, -5.84, -49.2],
      direction: [0.7071, -0.7071, 0],
      label: 'Bow Inline Stbd-Ventral RCS',
    },
    {
      id: 'hp_rcs_aft_port_dorsal',
      kind: 'rcs',
      position: [-7.15, 7.15, 49.5],
      direction: [-0.7071, 0.7071, 0],
      label: 'Stern Inline Port-Dorsal RCS',
    },
    {
      id: 'hp_rcs_aft_stbd_dorsal',
      kind: 'rcs',
      position: [7.15, 7.15, 49.5],
      direction: [0.7071, 0.7071, 0],
      label: 'Stern Inline Stbd-Dorsal RCS',
    },
    {
      id: 'hp_rcs_aft_port_ventral',
      kind: 'rcs',
      position: [-7.15, -7.15, 49.5],
      direction: [-0.7071, -0.7071, 0],
      label: 'Stern Inline Port-Ventral RCS',
    },
    {
      id: 'hp_rcs_aft_stbd_ventral',
      kind: 'rcs',
      position: [7.15, -7.15, 49.5],
      direction: [0.7071, -0.7071, 0],
      label: 'Stern Inline Stbd-Ventral RCS',
    },
  ],
};

export const HELIOS_CARRIER: ShipBlueprint = {
  id: 'helios_carrier',
  name: 'Helios-Class Drone Carrier',
  hullClass: 'Interplanetary Drone Carrier',
  modelUrl: `${BASE_URL}assets/ships/helios_carrier.glb`,
  dimensionsM: {
    width: 97,
    height: 48,
    length: 220,
  },
  boundingRadiusM: 64,
  hullHpMJ: 7800,
  turnRateRadPerSec: 0.14,
  dryMassKg: 12_000_000,
  propulsion: {
    propellantCapacityKg: 10_500_000,
    mainThrustN: 48_000_000,
    ispSeconds: 4800,
  },
  thermal: {
    reactorPowerW: 1_200_000_000,
    maxCoreTempK: 1650,
    radiatorAreaM2: 4700,
    thermalCapacityJK: 16_500_000,
    driveWasteHeatW: 1_050_000_000,
  },
  radiatorRig: {
    mode: 'retract_x',
    minScaleX: 0.08,
    deploySpeedPerSec: 0.28,
  },
  drivePlume: {
    style: 'fusion_torch',
    coreColor: 0xf5f3ff,
    outerColor: 0x818cf8,
    lengthM: 105,
    radiusM: 8.6,
    startZOffsetM: -13.5,
  },
  weapons: {
    laser: {
      opticalPowerW: 9_000_000,
      apertureDiameterM: 0.92,
      wavelengthM: 1.06e-6,
      efficiency: 0.28,
      maxRangeM: 9500,
    },
    pdc: {
      muzzleSpeedMps: 1800,
      fireIntervalSec: 0.09,
      pdRangeM: 2800,
      ammoPerMount: 2400,
      damageMJ: 20,
    },
  },
  armorMm: {
    nose: 420,
    flank: 25,
    aft: 140,
  },
  hardpoints: [
    {
      id: 'hp_engine_main',
      kind: 'engine_main',
      position: [0, 0, 110],
      direction: [0, 0, 1],
      label: 'Open Magnetic Fusion Torch',
    },
    {
      id: 'hp_dock_01',
      kind: 'dock',
      position: [0, 10.6, -66],
      direction: [0, 1, 0],
      label: 'Fwd Dorsal Drone Docking Bay 01',
    },
    {
      id: 'hp_dock_02',
      kind: 'dock',
      position: [0, -10.6, -66],
      direction: [0, -1, 0],
      label: 'Fwd Ventral Drone Docking Bay 02',
    },
    {
      id: 'hp_dock_03',
      kind: 'dock',
      position: [10.6, 0, -66],
      direction: [1, 0, 0],
      label: 'Fwd Starboard Drone Docking Bay 03',
    },
    {
      id: 'hp_dock_04',
      kind: 'dock',
      position: [-10.6, 0, -66],
      direction: [-1, 0, 0],
      label: 'Fwd Port Drone Docking Bay 04',
    },
    {
      id: 'hp_dock_05',
      kind: 'dock',
      position: [-7.495, 7.495, -36],
      direction: [-0.7071, 0.7071, 0],
      label: 'Aft Port-Dorsal Drone Docking Bay 05',
    },
    {
      id: 'hp_dock_06',
      kind: 'dock',
      position: [7.495, 7.495, -36],
      direction: [0.7071, 0.7071, 0],
      label: 'Aft Stbd-Dorsal Drone Docking Bay 06',
    },
    {
      id: 'hp_dock_07',
      kind: 'dock',
      position: [-7.495, -7.495, -36],
      direction: [-0.7071, -0.7071, 0],
      label: 'Aft Port-Ventral Drone Docking Bay 07',
    },
    {
      id: 'hp_dock_08',
      kind: 'dock',
      position: [7.495, -7.495, -36],
      direction: [0.7071, -0.7071, 0],
      label: 'Aft Stbd-Ventral Drone Docking Bay 08',
    },
    {
      id: 'hp_pdc_01',
      kind: 'pdc',
      position: [0, 9.85, -7.5],
      direction: [0, 1, 0],
      arcDeg: 180,
      label: 'Citadel Dorsal Kinetic PDC',
    },
    {
      id: 'hp_pdc_02',
      kind: 'pdc',
      position: [0, -9.85, -7.5],
      direction: [0, -1, 0],
      arcDeg: 180,
      label: 'Citadel Ventral Kinetic PDC',
    },
    {
      id: 'hp_pdc_03',
      kind: 'pdc',
      position: [9.85, 0, 7.5],
      direction: [1, 0, 0],
      arcDeg: 180,
      label: 'Citadel Starboard Kinetic PDC',
    },
    {
      id: 'hp_pdc_04',
      kind: 'pdc',
      position: [-9.85, 0, 7.5],
      direction: [-1, 0, 0],
      arcDeg: 180,
      label: 'Citadel Port Kinetic PDC',
    },
    {
      id: 'hp_laser_01',
      kind: 'laser_pd',
      position: [0, 10, 7.5],
      direction: [0, 1, 0],
      arcDeg: 180,
      label: 'Citadel Dorsal Laser PD',
    },
    {
      id: 'hp_laser_02',
      kind: 'laser_pd',
      position: [0, -10, 7.5],
      direction: [0, -1, 0],
      arcDeg: 180,
      label: 'Citadel Ventral Laser PD',
    },
    {
      id: 'hp_rcs_fwd_port_dorsal',
      kind: 'rcs',
      position: [-17, 17, -82.5],
      direction: [-0.7071, 0.7071, 0],
      label: 'Shield Rim Port-Dorsal RCS',
    },
    {
      id: 'hp_rcs_fwd_stbd_dorsal',
      kind: 'rcs',
      position: [17, 17, -82.5],
      direction: [0.7071, 0.7071, 0],
      label: 'Shield Rim Stbd-Dorsal RCS',
    },
    {
      id: 'hp_rcs_fwd_port_ventral',
      kind: 'rcs',
      position: [-17, -17, -82.5],
      direction: [-0.7071, -0.7071, 0],
      label: 'Shield Rim Port-Ventral RCS',
    },
    {
      id: 'hp_rcs_fwd_stbd_ventral',
      kind: 'rcs',
      position: [17, -17, -82.5],
      direction: [0.7071, -0.7071, 0],
      label: 'Shield Rim Stbd-Ventral RCS',
    },
    {
      id: 'hp_rcs_aft_port_dorsal',
      kind: 'rcs',
      position: [-10.2, 10.2, 83.8],
      direction: [-0.7071, 0.7071, 0],
      label: 'Shadow Shield Port-Dorsal RCS',
    },
    {
      id: 'hp_rcs_aft_stbd_dorsal',
      kind: 'rcs',
      position: [10.2, 10.2, 83.8],
      direction: [0.7071, 0.7071, 0],
      label: 'Shadow Shield Stbd-Dorsal RCS',
    },
    {
      id: 'hp_rcs_aft_port_ventral',
      kind: 'rcs',
      position: [-10.2, -10.2, 83.8],
      direction: [-0.7071, -0.7071, 0],
      label: 'Shadow Shield Port-Ventral RCS',
    },
    {
      id: 'hp_rcs_aft_stbd_ventral',
      kind: 'rcs',
      position: [10.2, -10.2, 83.8],
      direction: [0.7071, -0.7071, 0],
      label: 'Shadow Shield Stbd-Ventral RCS',
    },
  ],
};

export const SPECTER_DRONE: ShipBlueprint = {
  id: 'specter_drone',
  name: 'Specter-Class Stealth Drone',
  hullClass: 'Stealth Torpedo Drone',
  modelUrl: `${BASE_URL}assets/ships/specter_drone.glb`,
  dimensionsM: {
    width: 20,
    height: 4,
    length: 24,
  },
  boundingRadiusM: 10.5,
  hullHpMJ: 420,
  turnRateRadPerSec: 0.78,
  dryMassKg: 140_000,
  propulsion: {
    propellantCapacityKg: 95_000,
    mainThrustN: 1_200_000,
    ispSeconds: 1150,
  },
  thermal: {
    reactorPowerW: 18_000_000,
    maxCoreTempK: 1280,
    radiatorAreaM2: 48,
    thermalCapacityJK: 165_000,
    driveWasteHeatW: 11_000_000,
  },
  radiatorRig: {
    mode: 'swing_y',
    stowedAngleDeg: 76,
    deploySpeedPerSec: 0.55,
  },
  drivePlume: {
    style: 'stealth_2d',
    coreColor: 0xfef3c7,
    outerColor: 0x38bdf8,
    lengthM: 14,
    radiusM: 1.5,
  },
  weapons: {
    torpedo: {
      cellsPerBank: 6,
      ejectSpeedMps: 16,
      thrustMps2: 48,
      deltaVMps: 4000,
      cooldownSec: 0.9,
      damageMJ: 1100,
    },
  },
  armorMm: {
    nose: 35,
    flank: 20,
    aft: 25,
  },
  hardpoints: [
    {
      id: 'hp_engine_main',
      kind: 'engine_main',
      position: [0, 0, 12],
      direction: [0, 0, 1],
      label: '2D Stealth Vectoring Nozzle',
    },
    {
      id: 'hp_vls_01',
      kind: 'vls',
      position: [0, -1.56, -0.6],
      direction: [0, -1, 0],
      arcDeg: 180,
      label: 'Ventral 6-Cell Heavy Torpedo Bay',
    },
    {
      id: 'hp_dock_01',
      kind: 'dock',
      position: [0, 1.85, -0.5],
      direction: [0, 1, 0],
      label: 'Dorsal Parasite Magnetic Docking Collar',
    },
    {
      id: 'hp_rcs_fwd_port',
      kind: 'rcs',
      position: [-3.85, -0.18, -5.8],
      direction: [-1, 0, 0],
      label: 'Fwd Port Chine RCS',
    },
    {
      id: 'hp_rcs_fwd_stbd',
      kind: 'rcs',
      position: [3.85, -0.18, -5.8],
      direction: [1, 0, 0],
      label: 'Fwd Stbd Chine RCS',
    },
    {
      id: 'hp_rcs_aft_port',
      kind: 'rcs',
      position: [-3.15, 0, 8.2],
      direction: [-1, 0, 0],
      label: 'Aft Port Chine RCS',
    },
    {
      id: 'hp_rcs_aft_stbd',
      kind: 'rcs',
      position: [3.15, 0, 8.2],
      direction: [1, 0, 0],
      label: 'Aft Stbd Chine RCS',
    },
  ],
};

export const SHIP_BLUEPRINTS: Readonly<Record<string, ShipBlueprint>> = {
  [KESTREL_CORVETTE.id]: KESTREL_CORVETTE,
  [VANGUARD_CRUISER.id]: VANGUARD_CRUISER,
  [HELIOS_CARRIER.id]: HELIOS_CARRIER,
  [SPECTER_DRONE.id]: SPECTER_DRONE,
};

export function getShipBlueprint(id: string): ShipBlueprint {
  const blueprint = SHIP_BLUEPRINTS[id];
  if (!blueprint) {
    throw new Error(`Unknown ship blueprint: ${id}`);
  }
  return blueprint;
}

/**
 * Tsiolkovsky rocket equation delta-v (m/s) for the current propellant mass.
 */
export function computeDeltaV(
  blueprint: ShipBlueprint,
  propellantMassKg: number = blueprint.propulsion.propellantCapacityKg
): number {
  const clampedProp = Math.max(0, propellantMassKg);
  const wetMass = blueprint.dryMassKg + clampedProp;
  if (wetMass <= blueprint.dryMassKg) return 0;
  return (
    blueprint.propulsion.ispSeconds *
    STANDARD_GRAVITY_MPS2 *
    Math.log(wetMass / blueprint.dryMassKg)
  );
}
