# Orbital Duel — `.glb` Ship & Hardpoint Specification

All external warship 3D models live under:

```text
public/assets/ships/<ship_id>.glb
```

For example: `public/assets/ships/kestrel_corvette.glb`.

When a `.glb` asset is not yet present on disk, `src/render/shipLoader.ts` automatically falls back to a procedural placeholder mesh generated from the ship's `ShipBlueprint` using the exact same node naming conventions.

---

## 1. Units, Scale & Coordinate Frame

* **Scale:** `1.0 glTF unit = 1.0 meter` (`40 m – 120 m` warships).
* **Origin:** `[0, 0, 0]` MUST coincide with the ship's dry/nominal **Center of Mass (CoM)**.
* **Axes (glTF / Three.js right-handed Y-up):**
  * **Forward (Nose / Whipple Shield):** `-Z`
  * **Aft (Main Drive Exhaust):** `+Z`
  * **Dorsal:** `+Y`
  * **Ventral:** `-Y`
  * **Starboard:** `+X`
  * **Port:** `-X`
* All object transforms must be applied (`Scale = [1, 1, 1]`) before export unless intentionally animated or pivoted.

---

## 2. Required & Supported Node Names

`shipLoader.ts` traverses the glTF scene graph and indexes nodes by exact name or prefix.

### Structural & Subsystem Meshes

| Node Name / Pattern | Role | Notes |
| --- | --- | --- |
| `hull_main` | Primary truss / fuselage mesh | Main dark structural spine and armored hull sections |
| `armor_nose` | Forward Whipple shield / prow armor | Positioned at `-Z` bow; receives directional frontal impact protection |
| `tank_<id>` | Propellant tank meshes | e.g. `tank_port`, `tank_stbd`, `tank_dorsal`; metallic MLI foil finish |
| `reactor_core` | Reactor housing mesh | Central/aft power plant module |
| `radiator_<id>` | Radiator panel mesh | e.g. `radiator_port`, `radiator_stbd`; material `emissive` driven by temperature |
| `radiator_<id>_pivot` | Optional deployment hinge parent | Rotates around local axis to deploy/retract `radiator_<id>` |

### Hardpoint Empties & Turret Sub-Nodes

Empty `Object3D` nodes (or transform empties in Blender) define exact attachment origins and firing/exhaust directions:

| Node Name / Pattern | Role | Local Orientation Convention |
| --- | --- | --- |
| `hp_engine_main` | Main drive nozzle exit | Local `+Z` points along exhaust plume direction |
| `hp_rcs_<id>` | RCS thruster nozzle | Local `+Z` points along exhaust plume direction |
| `hp_railgun_<id>` | Spinal or turret railgun mount | Local `-Z` points down the bore (firing direction) |
| `hp_pdc_<id>` | Point-defense turret base | Optional children `<id>_yaw` and `<id>_pitch` for 2-axis tracking; barrel `-Z` |
| `hp_vls_<id>` | Missile / torpedo launch cell | Local `+Y` / `-Z` cell exit orientation matching blueprint |

---

## 3. Art Direction & Technical Budget

* **Aesthetic:** Pure near-future hard sci-fi space warship. **No** atmospheric wings, control surfaces, or glass cockpit canopies. Exposed trusses, Whipple armor plates, cylindrical propellant tanks, radiator wings, and compact sensor arrays.
* **Materials (glTF PBR Metallic-Roughness):**
  * **Hull (`hull_main`, `armor_nose`):** Matte dark titanium / ceramic composite (`baseColor` `#2a3038`–`#3d4550`, high roughness `0.65–0.85`, moderate metallic `0.3–0.6`).
  * **Propellant Tanks (`tank_*`):** Gold or silver Kapton/Mylar MLI foil (`metallic` `0.85–0.95`, `roughness` `0.25–0.40`).
  * **Radiators (`radiator_*`):** Dark carbon-carbon thermal composite (`#16191e`, `roughness` `0.75`), using a dedicated material instance so runtime thermal shaders can modulate `emissive` color without affecting hull panels.
* **Triangle Budget:** `10,000 – 40,000` triangles per warship.
* **Textures:** Embedded inside `.glb`, power-of-two dimensions (`1024×1024` or `2048×2048`), BC/PNG/WebP compressed cleanly.

---

## 4. Reference Blueprint: `kestrel_corvette`

* **Dimensions:** `14 m (W) × 12 m (H) × 68 m (L)`
* **Dry Mass:** `1,200,000 kg` | **Propellant:** `480,000 kg`
* **Hardpoints:** `hp_engine_main`, `hp_railgun_01`, `hp_pdc_01`, `hp_pdc_02`, `hp_vls_01`
