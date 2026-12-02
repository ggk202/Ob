export type HardpointKind = 'engine_main' | 'rcs' | 'railgun' | 'pdc' | 'laser_pd' | 'vls';

export interface HardpointDef {
  id: string;
  kind: HardpointKind;
  /** Local position relative to ship Center of Mass [0, 0, 0] in meters (-Z forward, +Y dorsal, +X starboard). */
  position: readonly [number, number, number];
  /** Nominal local firing / exhaust axis unit vector. */
  direction: readonly [number, number, number];
  /** Optional traversal cone or gimbal limit in degrees. */
  arcDeg?: number;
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
  dryMassKg: number;
  propulsion: PropulsionSpec;
  thermal: ThermalSpec;
  armorMm: ArmorProfileMm;
  hardpoints: readonly HardpointDef[];
}

export const STANDARD_GRAVITY_MPS2 = 9.80665;

export const KESTREL_CORVETTE: ShipBlueprint = {
  id: 'kestrel_corvette',
  name: 'Kestrel-Class Corvette',
  hullClass: 'Corvette',
  modelUrl: '/assets/ships/kestrel_corvette.glb',
  dimensionsM: {
    width: 14,
    height: 12,
    length: 68,
  },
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
  modelUrl: '/assets/ships/vanguard_cruiser.glb',
  dimensionsM: {
    width: 22,
    height: 22,
    length: 128,
  },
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
      arcDeg: 180,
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

export const SHIP_BLUEPRINTS: Readonly<Record<string, ShipBlueprint>> = {
  [KESTREL_CORVETTE.id]: KESTREL_CORVETTE,
  [VANGUARD_CRUISER.id]: VANGUARD_CRUISER,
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
