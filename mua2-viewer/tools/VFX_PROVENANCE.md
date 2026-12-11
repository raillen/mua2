# Alchemy Engine IGZ v6 VFX Binary Layout & Decompilation Provenance

## 1. Executive Summary & Binary Target

- **Target Binary**: *Marvel: Ultimate Alliance 2* (PC / x64, 2016 re-release), `_work/extracted/Alliance.exe`
- **Engine**: Alchemy Engine (Vicarious Visions / n-Space), File Container Version 6 (`IGZ\x01`)
- **Asset Scope**: 5,333 effect files located in `_work/igz_effects/**/*.igz`
- **Catalog Output**: `mua2-viewer/assets/vfx/effects.json.gz` (~2.7 MB comprimido; o viewer descomprime no cliente)
- **Catalog Format**: `mua2_vfx_catalog_v1`
- **Scan Statistics**:
  - Total scanned: 5,333
  - Full decoded: 5,235
  - Partial (isolated primitives or empty effect templates): 98
  - Metadata-only: 0
  - Errors: 0
  - Textures exported (collision-free 16-hex hash): 1.229
- **Combat recovery overlay**: 90 efeitos vazios/ausentes recriados em Three.js, sem substituir nenhum efeito decodificado autêntico.

---

## 2. IGZ v6 Container Structure

Alchemy IGZ v6 files package engine metadata, compiled classes, object instances, and runtime fixup relocations into aligned chunks.

### 2.1 File Header

```
Offset  Type     Field
0x00    uint32   Magic (0x49475A01 -> "IGZ\x01")
0x04    uint32   Version (6)
0x08    uint32   Platform (2 = x64 LE)
0x0C    uint32   Pad / Flags
```

### 2.2 Chunk Descriptor Table

Immediately follows the file header at `0x10`. Table consists of 16-byte records terminated by a record with `offset == 0`:

```
Offset  Type     Field
0x00    uint32   Offset in file (bytes)
0x04    uint32   Size of chunk (bytes)
0x08    uint32   Alignment (e.g. 16 or 4096)
0x0C    uint32   Identifier / Flags
```

- **Chunk 0**: Metadata and fixup dictionary section.
- **Chunk 1+**: Object instance data buffers and binary resource payloads.

### 2.3 Section 0 (Fixup Header & Tagged Blocks)

Section 0 begins at `chunks[0].offset`. The inner header is 28 bytes (`0x1C`):

```
Offset  Type     Field
0x00    uint32   Inner Magic (0x49475A01)
0x04    uint32   Unknown 1
0x08    uint32   Unknown 2
0x0C    uint32   Unknown 3
0x10    uint32   Number of Tagged Blocks
0x14    uint32   Reserved
0x18    uint32   Reserved
```

Each tagged block consists of a 24-byte (`0x18`) header followed by block data:

```
Offset  Type     Field
0x00    uint32   Tag ID
0x04    uint32   Param 1
0x08    uint32   Param 2
0x0C    uint32   Item Count
0x10    uint32   Total Size (bytes, including header)
0x14    uint32   Header Size (24 bytes)
```

#### Known Tag Identifiers

| Tag ID | Name | Description |
|---|---|---|
| 0 | `TMET` | Type metadata names (ASCII strings identifying Alchemy classes) |
| 1 | `TSTR` | String pool (null-terminated ASCII texture paths, node names, shader IDs) |
| 2 | `EXNM` | Export names |
| 4 | `RSTT` | String reference fixups (locations in objects pointing into `TSTR`) |
| 5 | `RVTB` | Object definition fixups (vtable/type index pointers defining object instances) |
| 6 | `ROFS` | Object reference fixups (pointers connecting one object to another) |
| 7 | `REXT` | External reference fixups |
| 8 | `ROOT` | Root object offsets |
| 9 | `ONAM` | Object names |
| 11 | `EXID` | Export IDs |
| 12 | `RHND` | Resource handle fixups |
| 13 | `MTSZ` | Type metadata sizes (allocation byte size for each type in `TMET`) |
| 14 | `NSPC` | Namespace table |
| 16 | `RPID` | Resource pool IDs |

### 2.1 String Pool (`TSTR`) Encoding & Parsing Rules

The string pool block (`tag == 1`) contains `count` null-terminated ASCII strings stored sequentially:
- **Null-Byte Handling**: An empty string is encoded as a single `0x00` byte. It is not padded or aligned to 2-byte or 4-byte boundaries.
- **Parser Invariant**: Parsers must strictly increment by `np + 1` (advancing past the terminating null byte). Skipping subsequent null bytes (e.g. attempting to skip presumed word padding) drops valid empty strings from the table, shifting table indices for all subsequent strings.
- **Binary Impact**: Skipping padding nulls corrupts string tables in 2,068 files and shifts string values in 4,257 files across the 5,333 MUA2 `.igz` effect files, causing lookup-table (`LUT`) texture paths or texture filenames to be misread as shader names or audio banks.

---

## 3. Relocation & Fixup Decoding

Fixup offsets in `RVTB`, `ROFS`, and `RSTT` are stored as compressed variable-length delta-nibble streams.

### 3.1 Delta-Nibble Stream Unpacking

Each byte contains two 4-bit nibbles (processed low nibble first, then high nibble):
- Bits 0-2 (mask `0x07`): Value payload (3 bits per nibble, accumulated with `shift += 3`).
- Bit 3 (mask `0x08`): Continuation flag (`1` = more nibbles follow; `0` = end of integer).

When continuation bit is `0`:
$$\text{offset}_{i} = \text{offset}_{i-1} + (\text{decoded\_val} + 1) \times 4$$

### 3.2 Global Offset Resolution

Encoded 32-bit offsets reference specific chunk buffers:
- If $\text{enc} \le \text{0x07FFFFFF}$: Offset is relative to Chunk 1 ($\text{global} = \text{chunks}[1].\text{offset} + \text{enc}$).
- If $\text{enc} > \text{0x07FFFFFF}$: Higher bits select target chunk index:
  $$\text{chunk\_idx} = (\text{enc} \gg 27) + 1$$
  $$\text{global} = \text{chunks}[\text{chunk\_idx}].\text{offset} + (\text{enc} \ \& \ \text{0x07FFFFFF})$$

---

## 4. CFxTemplate & CFxPrimitiveTemplate Binary Layout

### 4.1 CFxTemplate Layout

`CFxTemplate` acts as the root container for an effect emitter hierarchy.

| Offset (hex) | Offset (dec) | Type | Field Name | Description |
|---|---|---|---|---|
| `+0x00` | 0 | `uint32` | `typeIndex` | Index into `TMET` pointing to "CFxTemplate" |
| `+0x10` | 16 | `uint32` | `fileNameIdx` | String fixup (`RSTT`) to template name in `TSTR` (optional) |
| `+0x18` | 24 | `uint32` | `firstPrimitive` | Reference fixup (`ROFS`) to first `CFxPrimitiveTemplate` |
| `+0x20` | 32 | `float` | `loopTime` | Total emitter cycle duration in seconds |
| `+0x24` | 36 | `float` | `randLoopTime` | Variance added to cycle loop time |
| `+0x28` | 40 | `int32` | `persistLoop` | Boolean flag (`0` = single shot, `1` = continuous loop) |
| `+0x2C` | 44 | `int32` | `poolID` | Allocation pool identifier |

### 4.2 CFxPrimitiveTemplate Layout

`CFxPrimitiveTemplate` defines individual emitters, particles, ribbons, flashes, models, or lighting components. Total instance size is 1,312 bytes.

#### Quadratic Curve Parameter Blocks (`CRangedQuadraticMetaField`)

Particle temporal evolution is modeled by `CRangedQuadraticMetaField` structures in Alchemy Engine (located in `Alliance.exe` `.rdata` type descriptors). Each `CRangedQuadraticMetaField` occupies exactly 32 bytes (8 contiguous single-precision 32-bit floats):

| Index | Field Name | Description |
|---|---|---|
| `[0]` | `a` | Quadratic acceleration coefficient ($a \cdot t^2$) |
| `[1]` | `b` | Linear velocity coefficient ($b \cdot t$) |
| `[2]` | `c` | Constant baseline offset ($c$) |
| `[3]` | `min` | Minimum clamp boundary |
| `[4]` | `max` | Maximum clamp boundary |
| `[5]` | `varA` | Quadratic variance deviation coefficient |
| `[6]` | `varB` | Linear variance deviation coefficient |
| `[7]` | `varC` | Constant variance deviation offset |

The deterministic curve trajectory at normalized particle progress $t = \frac{\text{localTime}}{\text{life}} \in [0, 1]$ evaluates as:
$$y(t) = \text{clamp}\big((a \cdot t + b) \cdot t + c, \ \text{min}, \ \text{max}\big)$$

When non-zero variance coefficients (`varA`, `varB`, `varC`) are present, each spawned particle perturbs the base polynomial by a uniform random factor $u \in [0, 1]$ (`(a + u * varA) * t^2 + ...`).

`CFxPrimitiveTemplate` contains 14 consecutive `CRangedQuadraticMetaField` instances (`+16..+463`):

| Offset (dec) | Size (bytes) | Field Name | Target Property |
|---|---|---|---|
| +16 (`0x10`) | 32 | `_rqSize` | Particle diameter / primary scale or cylinder start radius |
| +48 (`0x30`) | 32 | `_rqAlpha` | Opacity / alpha curve over lifespan |
| +80 (`0x50`) | 32 | `_rqLength` | Spark / elongation curve over lifespan |
| +112 (`0x70`) | 32 | `_rqOffset` | Position offset curve |
| +144 (`0x90`) | 32 | `_rqRotation` | Sprite / arc rotation angle curve (radians) |
| +176 (`0xB0`) | 32 | `_rqRotationRadius` | Orbital rotation radius curve |
| +208 (`0xD0`) | 32 | `_rqChaos` | Chaos / turbulence / lightning jitter curve |
| +240 (`0xF0`) | 32 | `_rqAttenuation` | Point light attenuation curve |
| +272 (`0x110`) | 32 | `_rqStartArc` | Cylinder arc start angle (radians) |
| +304 (`0x130`) | 32 | `_rqEndArc` | Cylinder arc end angle (radians) |
| +336 (`0x150`) | 32 | `_rqSize2` | Secondary scale / cylinder end radius / oriented sprite width |
| +368 (`0x170`) | 32 | `_rqUVScroll` | UV texture scroll offset curve |
| +400 (`0x190`) | 32 | `_rqUVScale` | UV texture tiling / repeat scale curve |
| +432 (`0x1B0`) | 32 | `_lightIntensity` | Point light intensity curve |

#### Runtime unit normalization (`vfx.js`)

`_rqSize` and `_rqLength` are authored in the rig's local units; the decoded
GLBs bake the unit conversion into a scaled root node (measured examples:
`spiderman` 0.02830, `spiderman_alt` 0.02829, `juggernaut_alt_2` 0.02107,
`a_bomb_anti_1` 0.01875, `hulk` 0.01950). The runtime samples the world scale
of the first `SkinnedMesh` (falling back to a `Bone`) and multiplies every
curve by it, so a `_rqSize` of 40 renders as 40 × 0.0283 ≈ 1.13 m on
Spider-Man. `WORLD_UNIT_METERS = 0.0254` is used only when there is no
measurable rig (scenery effects, no model loaded), and
`DEFAULT_PRIMITIVE_SIZE_IN = 12` remains the last-resort size for primitives
whose `_rqSize` and `_radius` are both zero (2.8% of the catalog, mostly
`CAMERA_SHAKE` and 280 cylinders). `_radius` is authored in metres, so it is
converted back to local units before the rig scale is applied.

Effects whose template `loopTime` is shorter than the primitive `_life` (the
common trail case: `loopTime` 0.3 s, `_life` 1 s) keep the trail ribbon across
loop cycles. Wiping the point history on every wrap would leave the strip at
one or two samples and make it invisible; `VfxPrimitiveRunner.resetCycle()`
therefore preserves the trail history while resetting every other primitive.

The template `loopTime` is the emitter cycle, not the effect duration: 4,219 of
5,235 effects (80.6%) contain at least one primitive whose `_delay + _life`
exceeds it. `VfxRuntime.playDuration` is therefore `max(loopTime,
max(delay + life))` and every timeline boundary (sync wrap, free-run wrap,
one-shot finish, play restart, loop restart) uses it, so a rigid body spawned
1.008 s into a 1 s ram attack is no longer truncated before it appears.

`FXPRIM_TYPE_MODEL` / `HAVOKMODEL` are the exception to the unit rule: their
`_rqSize` is a dimensionless multiplier of the exported GLB's native size
(1,747 of 2,380 primitives author exactly `1.0`), so the runtime applies the
raw curve value instead of multiplying it by the rig scale. Applying the rig
scale there would shrink a full character or prop to roughly 1/50 of its size.

#### Ranged Vector Parameter Block (`CRangedVectorMetaField`, Offset +464 to +751)

Each `CRangedVectorMetaField` occupies 24 bytes (6 contiguous 32-bit floats: `[baseX, baseY, baseZ, varX, varY, varZ]`):

| Offset (dec) | Size (bytes) | Field Name | Description |
|---|---|---|---|
| +464 | 24 | `_rvOrigin` | Primary emission origin offset `(x, y, z) + variance` (Alchemy Z-up inches) |
| +488 | 24 | `_rvVelocity` | Primary velocity vector |
| +512 | 24 | `_rvAcceleration` | Primary acceleration vector |
| +536 | 24 | `_rvRotationAxis` | Sprite/mesh rotation axis |
| +560 | 24 | `_rvOrientAxis` | Oriented sprite normal axis |
| +584 | 24 | `_rvOrigin2` | Secondary endpoint (`LINE`/`LIGHTNING`/`CYLINDER`/`BEZIER`) |
| +608 | 24 | `_rvVelocity2` | Secondary endpoint velocity |
| +632 | 24 | `_rvAcceleration2` | Secondary endpoint acceleration |
| +656 | 24 | `_rvTransformRotation` | Emitter transform Euler rotation |
| +680 | 24 | `_rvStartVec` | Start tangent vector (`BEZIER`/`LIGHTNING`) |
| +704 | 24 | `_rvEndVec` | End tangent vector (`BEZIER`/`LIGHTNING`) |
| +728 | 24 | `_havokAngularVelocity` | Havok angular velocity vector + variance |

#### Ranged Float Parameter Block (`CRangedFloatMetaField`, Offset +752 to +871)

Each `CRangedFloatMetaField` occupies 8 bytes (`<2f`: `[base, variance]`):

| Offset (dec) | Type | Field Name | Description |
|---|---|---|---|
| +752 | `CRangedFloat` | `_delay` / `_delayVar` | Delay before first particle emission (seconds) |
| +760 | `CRangedFloat` | `_count` / `_countVar` | Number of particles / spawns per cycle |
| +768 | `CRangedFloat` | `_life` / `_lifeVar` | Primitive / emitter lifespan duration (seconds) |
| +776 | `CRangedFloat` | `_drag` / `_dragVar` | Primary linear drag coefficient |
| +784 | `CRangedFloat` | `_gravity` / `_gravityVar` | Primary gravity acceleration coefficient |
| +792 | `CRangedFloat` | `_radius` / `_radiusVar` | Primary radius dimension |
| +800 | `CRangedFloat` | `_radius2` / `_radius2Var` | Secondary radius / outer extent |
| +808 | `CRangedFloat` | `_height` / `_heightVar` | Cylinder / ribbon emitter height |
| +816 | `CRangedFloat` | `_drag2` / `_drag2Var` | Secondary endpoint drag coefficient |
| +824 | `CRangedFloat` | `_gravity2` / `_gravity2Var` | Secondary endpoint gravity coefficient |
| +832 | `CRangedFloat` | `_particleTravelTime` (+Var) | Individual particle lifetime inside clouds |
| +840 | `CRangedFloat` | `_particleSpawnTime` (+Var) | Continuous spawn duration for particle clouds |
| +848 | `CRangedFloat[3]` | `_scrollVelocity[0..2]` (+Var) | UV texture scroll U/V/W velocities (`+848`, `+856`, `+864`) |

#### Flags, Colors, Shader Slots, Render Bools & Flipbook (Offset +872 to +1311)

| Offset (dec) | Type | Field Name | Description |
|---|---|---|---|
| +872 | `ROFS` | `parentRender` | Reference to `CFxParentRender` object |
| +880 | `float` | `_flareCollisionOffset` | Flare depth offset |
| +884 / +896 | `int32` | `_playfield` / `_geometryLocation` | Emitter space / geometry anchor enum |
| +900..+911 | `3f` | `_edgeGlow` | Edge glow intensity, min, max (`[1.0, 0.25, 0.75]` default) |
| +920 | `int32` | `_primitiveType` | Enum value (`0..26`) matching `PRIM_TYPES` |
| +928 | `ROFS` | `nextPrimitive` | Linked-list pointer to next `CFxPrimitiveTemplate` |
| +936..+947 | `uint32[3]` | `_flags`, `_flags2`, `_spawnFlags` | Primitive bitmasks (bits `24..31` of `_flags` = inverted `mFxLevel` mask) |
| +952 / +960 | `RSTT` | `_deathFx` / `_intervalFx` | Child effect paths spawned on death or timer interval |
| +968 | `float` | `_interval` | Spawn interval for `_intervalFx` |
| +972 / +976 | `uint32` | `_costumeOverride` / `_platformOverride` | Costume/platform override masks |
| +980 | `float` | `_viewOffset` | Camera view-plane bias |
| +984..+1007 | `uint32[6]` | `_colorStart1/Mid1/End1`, `Start2/Mid2/End2` | Dual ARGB color gradients |
| +1008 | `int32` | `_blendMode` | Blend mode (`0`=Alpha, `1`=Add, `2`=Multiply, `3`=AddAlpha, `4..5`=Distort) |
| +1012 | `float` | `_particleLifeScale` | Particle lifetime scale factor |
| +1016..+1027 | `f, f, i` | `_shakeSpeed`, `_shakeScale`, `_shakeType` | Camera shake parameters |
| +1032 / +1040 | `RSTT` / `ROFS` | `_animationDatabase` / `animationData` | Reference to `CFxMeshPrimitiveAnimationDataList` |
| +1048 / +1052 | `f, i` | `_timeToAct` / `_phantomCollisionType` | Collision/timing trigger fields |
| +1064 | `RSTT` | `_shaderName` | Material shader identifier (`'ScreenDistortion'`, `'*UberShader'`, etc.) |
| +1072..+1119 | `RSTT[6]` | `_shaderTexture0.._shaderTexture5` | Shader material texture slots (diffuse/normal/spec for `*UberShader`, distortion masks otherwise) |
| +1120 / +1128 | `ROFS` | `rigidBodyInfo` / `havokForceInfo` | Pointers to `CHavokRigidBodyInfo` / `CHavokForceInfo` |
| +1136..+1167 | `RSTT, 2f, i, 2f, I` | `_postProcess*`, `fadeIn/OutRate`, `shaderFlags` | Post-process LUT, fade timings, shader bitflags |
| +1168 / +1176 | `RSTT` / `uint64` | `_modelOrTextureName` / `_entityDef` | Primary particle texture (`.tga`/`.dds`) or model (`.igb`/`.igz`); audio bank starts at `+1184` when `_primitiveType == 21` |
| +1224..+1251 | `2f, -, i, 3f` | `decalTraceOffsets`, `lightStyle` | Ground decal trace bounds and light flicker parameters |
| +1252 | `uint16` | `_numSegments` | Subdivision count (cloud particle budget / cylinder / lightning segments) |
| +1254..+1273 | `uint8[20]` | Render booleans | `animatedFrameEnable`, `show`, `actOnCollision`, `removeOnCollision`, `actOnTime`, `havokForceDebug`, `depthTest`, `shadowCaster`, `softParticle`, `forceBloom`, `completeBoltage`, `inheritAnimation`, `inheritModel`, `blendUsingDepth`, `removeHavokModelOnDeath`, `soundShouldFade`, `flareCollidesWithParent`, `useSize2`, `overrideOrientation`, `edgeGlowState` |
| +1276..+1307 | `2I, 4f, 2I` | `animatedFrame` | Flipbook sprite sheet cell `width`/`height` (`px`), `startFrame(+Var)`, `speed(+Var)`, `playMode`, `playDirection` |

##### Visual vs. Audio Multiplexing (`+1168..+1215`)

All texture paths resolved from `+1072..+1112` and `+1168` are strictly filtered for `.tga` and `.dds` extensions (`.igb`/`.igz` on `+1168` populates `modelRef`). For `*UberShader` primitives, `_shaderTexture0..5` populate `shaderTextures` (plus `+1168` if non-default); otherwise `+1072..+1112` populate `maskTextures` cleanly isolated from `shaderTextures`. When `_primitiveType == 21` (`FXPRIM_TYPE_SOUND`), `+1184` (`_audioBankName`), `+1192` (`_soundName1`), and `+1200`/`+1208` (`soundVariants`) encode FMOD audio metadata instead of textures.

##### Secondary IGZ Classes

- `CFxParentRender`: SH probes (`+16`, `27f`), `alphaType` (`+124`), `shIntensity`/`sceneKey`/`bloomCutoff` (`+128..+139`), boolean flags (`+140..+145`).
- `CFxMeshPrimitiveAnimationDataList` -> `CFxMeshPrimitiveAnimationData`: clip `name` (`+16`), timings (`+24..+47`), loop/sync/blend booleans (`+48..+53`), `blendMode`/`blendTime` (`+56..+63`).
- `CHavokRigidBodyInfo`: `shape` (`+16`), AABB bounds (`+48..+71`), `mass`/`restitution`/`maxLinearVelocity`/`linearDamping` (`+72..+87`), `phantomCollision` (`+88`).
- `CHavokForceInfo`: `direction`/`forceType` (`+16`), `magnitude`/`collisionFlags` (`+24..+31`), force `params[7]` (`+40..+67`), `persistenceTime`/`maxObjects`/`variation` (`+72..+83`).

#### Primitive Type Enumeration

```c
enum EFxPrimitiveType {
    FXPRIM_TYPE_NONE = 0,
    FXPRIM_TYPE_EMPTY = 1,
    FXPRIM_TYPE_PARTICLE_CLOUD = 2,
    FXPRIM_TYPE_SPRITE = 3,
    FXPRIM_TYPE_FLARE = 4,
    FXPRIM_TYPE_WEATHERFX = 5,
    FXPRIM_TYPE_ORIENTED_SPRITE = 6,
    FXPRIM_TYPE_SPARK = 7,
    FXPRIM_TYPE_LINE = 8,
    FXPRIM_TYPE_LIGHTNING = 9,
    FXPRIM_TYPE_CYLINDER = 10,
    FXPRIM_TYPE_MODEL = 11,
    FXPRIM_TYPE_HAVOKMODEL = 12,
    FXPRIM_TYPE_HAVOKFORCE = 13,
    FXPRIM_TYPE_ENTITY = 14,
    FXPRIM_TYPE_LIGHT = 15,
    FXPRIM_TYPE_SCREENFLASH = 16,
    FXPRIM_TYPE_CAMERA_SHAKE = 17,
    FXPRIM_TYPE_TRAIL = 18,
    FXPRIM_TYPE_BEZIER = 19,
    FXPRIM_TYPE_TEXT = 20,
    FXPRIM_TYPE_SOUND = 21,
    FXPRIM_TYPE_HAVOK_SPRITE = 22,
    FXPRIM_TYPE_HDR = 23,
    FXPRIM_TYPE_SCREEN_SPRITE = 24,
    FXPRIM_TYPE_PARENT_RENDER = 25,
    FXPRIM_TYPE_POST_PROCESS = 26
};
```

---

## 5. Vectorized Texture Decompression Pipeline

Textures in `_work/texture_index.json` are packaged inside multi-asset packfiles. Three compressed formats are supported:

### 5.1 DXT1 (BC1)

- **Block Size**: 8 bytes per 4x4 pixel block.
- **Color Format**: Two RGB565 endpoints $c_0, c_1$ plus 32 bits of 2-bit interpolation indices.
- **Color Formula**:
  - If $c_0 > c_1$: 4 opaque colors:
    $$c_2 = \frac{2c_0 + c_1}{3}, \quad c_3 = \frac{c_0 + 2c_1}{3}$$
  - If $c_0 \le c_1$: 3 opaque colors plus transparent black ($c_3 = 0$).

### 5.2 DXT5 (BC3)

- **Block Size**: 16 bytes per 4x4 pixel block.
- **Alpha Block**: 8 bytes (two 8-bit endpoints $a_0, a_1$ plus 48 bits of 3-bit indices).
  - If $a_0 > a_1$: 6 interpolated values ($a_2 \dots a_7$).
  - If $a_0 \le a_1$: 4 interpolated values, $a_6 = 0, a_7 = 255$.
- **Color Block**: 8 bytes identical to DXT1.

### 5.3 ATI2 (BC5)

- **Block Size**: 16 bytes per 4x4 pixel block.
- **Channels**: Two independent 8-byte BC4 blocks representing Tangent-Space Normal map Red ($X$) and Green ($Y$).
- **Blue Reconstruction**: Blue ($Z$) is normalized to 255 in thumbnails.

### 5.4 Collision-Free Hash Addressing

To eliminate basename collisions (multiple textures named `default.tga` or `fxt_flame01_d.tga` with different contents across character and level archives), textures are exported keyed by their 16-hex handle hash:

```
assets/vfx/textures/<16-hex-key>.png
```

Thumbnails are resized to a maximum bounding box of $256 \times 256$ pixels using high-quality Lanczos resampling.

---

## 6. Character & Model Mapping Architecture

Character directories under `_work/igz_effects/char/<name>/` map to exact 3D model entries in `mua2-viewer/assets/models/models.json`.

### Alias Normalization Table

| Directory Name | Canonical Character | Associated Model IDs |
|---|---|---|
| `bphero` / `blackpantherhero` | `blackpanther` | `['blackpanther', 'blackpanther_pro_1', 'blackpanther_alt_1']` |
| `cablehero` | `cable` | `['cable', 'cable_alt', 'cable_anti_1']` |
| `fury` / `nickfuryhero` | `nickfury` | `['nickfury', 'nickfury_nanite_anti_1', 'nickfury_anti_1']` |
| `herc` | `hercules` | `['hercules']` |
| `spidwm` | `spiderwoman` | `['spiderwoman_pro_1', 'spiderwoman_pro_2']` |
| `thing` | `thething` | `['thething', 'thething_alt']` |
| `vanbardos` | `luciavonbardas` | `['luciavonbardas_pro_1', 'luciavonbardas_cyborg_pro_1']` |
| `warbird` | `msmarvel` | `['msmarvel', 'msmarvel_alt']` |
| `lukecageminiboss` | `lukecage` | `['lukecage', 'lukecage_alt', 'lukecage_2']` |

---

## 7. Runtime Corrections & Authored Recreations

The 2026-11-27 attack/skill sweep confirmed that all 5.333 source files are cataloged, but found runtime and asset gaps. The following corrections are now covered by regression tests:

- Timeline duration uses resolved instance end times, including `countVar`, particle spawn/travel variance and `particleLifeScale`.
- Authored zero counts, zero life and short loops are preserved.
- Death/interval child IDs normalize case and path; children hide recursively and death children inherit the emitter endpoint.
- `timeToAct`, decoded model animation clips, model rotation axes and world-space collision planes are consumed.
- Paused authentic animations freeze the VFX; non-finite deltas are ignored; camera shake is restored before early returns.
- Full texture paths win over basename collisions.
- Sound variants, sound lifetime/fade and procedural audio fallback are supported.
- `SCREEN_SPRITE` uses screen space; HDR/post-process primitives use an explicit screen-flash approximation.
- Native recreations are opt-in fallbacks only. Decoded effects are never silently replaced.

### Asset recovery

- VFX model export now scans `_work/igz/effects` and `_work/igz_actors/effects`.
- Existing `assets/scenery` and `assets/props` GLBs are reused before duplicate export.
- Model resolution increased from 202 to 998 of 1.184 unique references.
- The remaining 186 references use semantic procedural meshes when no authentic GLB exists.
- 149 primitive texture references remain unresolved; 63 have semantic procedural textures and the rest use the existing glow/thumbnail fallback.
- 193 unique bank/sound pairs remain unresolved and use procedural Web Audio fallback.
- 186 model references remain unresolved (mostly `.igb` chunk/effect models such as `models/chunks/*`). Verified 2026-12: their stems are absent from the extracted `_work/igz`, `_work/igz_actors`, `_work/igz_materials` and `_work/maps` trees (only 5 hits), so recovery requires extracting the `maps.bin` chunk tables — a separate pipeline, not a scan fix. 140 of them have procedural fallback meshes; the rest use the semantic proxy already documented above.
- 149 texture references remain unresolved. Verified 2026-12: only 1 of the 86 without procedural fallback has an exact basename hit in `_work/texture_index.json`; the rest are absent from the extracted material/texture trees under their effect paths, so recovery needs the same unextracted container subtrees as the `.igb` models above.
- 193 bank/sound pairs remain unresolved but every bank exists in `sound_map.json`: the effect names are FMOD *event* names (e.g. `Fusion_ChargeProjectile_RockBlast_2d`), while the decoded banks hold physical sample names (`fus_chargeprojectile_rockexplosion_2d_1`). The event→sample layer lives in the FMOD event data inside the sound `.pak` files, which is not decoded; all 193 pairs have the procedural Web Audio fallback.
- Two literal action-name aliases were repaired: `dardevil` → `daredevil`, and `spidwm/grabsmash_victim` → `spidwm/spidwm_grabsmash_victim`.

### Recreation overlay

`assets/vfx/recreated.json` contains 90 authored Three.js definitions for empty or missing combat effects. It covers all 24 effect names still referenced by authentic actions but absent from the extracted catalog, plus empty attack/skill templates.

The overlay is loaded separately and marked `recreated: true` in the UI. The merge refuses to replace any authentic effect whose status is `decoded`.

## 8. Verification & Conformance

- All 5,333 original MUA2 effects are cataloged in `effects.json.gz`.
- All 5.333 original MUA2 effects remain cataloged in `effects.json.gz`.
- Authentic decoding invents no parameters; unknown primitive types are flagged as `unknown_primitive_type_<id>`.
- Authored recreations live only in `recreated.json` and are explicitly marked.
- `test_vfx_regression.py` validates fixup decoding, primitive decompilation, texture decompressors, catalog schema, mapped assets and thumbnail integrity.
- `test_vfx_runtime_regression.mjs` validates timeline, child effects, fallbacks, recreations and runtime safety.
- `test_vfx_interpreter.mjs` executes 9 attack simulations and all 5.235 authentic decoded effects.
- `test_vfx_native.mjs` validates the opt-in native fallback presets.
- `vfx_audit.py` reports source coverage, unresolved assets and recreation safety.

```bash
python3 mua2-viewer/tools/test_vfx_regression.py
python3 mua2-viewer/tools/vfx_audit.py
node mua2-viewer/tools/test_vfx_runtime_regression.mjs
node mua2-viewer/tools/test_vfx_interpreter.mjs
node mua2-viewer/tools/test_vfx_native.mjs
```
