# MUA2 Scenery Export Provenance

## Scope

`tools/export_scenery.py` exports static world geometry from the extracted MUA2 PC files.

| Source | Included | Excluded |
|---|---:|---|
| `_work/maps/**/*.igz` | 89 maps | None |
| `_work/igz/**/*.igz` | 2.769 world props | `weapons`, `common`, `pickups`, `bolton` |
| **Total** | **2.858 files** | 76 files already covered by `export_props.py` |

The exporter refuses any source that contains a skeleton. This prevents silent loss of animated or skinned assets.

## Binary handling

- Reads Alchemy Engine IGZ v6 containers through the vendored `igb-blender` parser.
- Walks the `igSceneInfo` scene graph and preserves nested `igTransform` matrices.
- Reconstructs vertex and index buffer offsets with `ExactIGZDataAllocator`.
- Uses 16-byte vertex-buffer alignment and 4-byte index-buffer alignment.
- Spills buffers into later data chunks when a map exceeds one chunk.
- Converts triangle strips to triangle lists and removes degenerate strip triangles.
- Converts source coordinates to three.js Y-up: `(x, y, z) -> (x, z, -y)`.
- Normalizes each exported asset to a maximum extent of 2 units.

The allocator was checked across all 89 extracted maps: 74 ended with delta `0`, 15 with delta `2`, and none failed.

## Texture handling

- Resolves texture handles through `_work/texture_index.json`.
- Decodes DXT1, DXT5, BGRA8 and ATI2 sources.
- Uses JPEG for opaque diffuse textures and PNG for alpha or normal maps.
- Limits the longest texture edge to 256 pixels by default.
- Converts DirectX normal maps from Y- to OpenGL Y+.
- Uses an exact `(source_file, data_offset, kind)` cache key.

## Catalog

Output: `mua2-viewer/assets/scenery/scenery.json`

Format: `mua2-scenery-v1`

Each model row records:

- source path, source SHA-256 and source byte size;
- exported GLB path, GLB SHA-256 and byte size;
- category, zone, display name and accent;
- part, vertex, triangle and texture counts;
- allocator delta;
- map entity summary when `_entities.mua` exists.

The catalog also records the exporter SHA-256 and texture-index SHA-256.

## Verification

```bash
python3 mua2-viewer/tools/test_scenery_regression.py
```

The suite covers:

- alignment arithmetic;
- single- and multi-chunk allocator offsets;
- real map and chunk GLB export;
- GLB header and JSON-chunk integrity;
- catalog provenance;
- one IGZ parse per source.

Full export results:

- 2.857 GLBs exported from 2.858 sources in 658.7 seconds;
- 1 skipped file: `aitest/blank_transform.igz`, which has no geometry;
- 1,322.96 MB of GLB output;
- 58.769 parts, 17.255.030 vertices and 13.152.497 triangles;
- 16.071 embedded textures;
- all 2.857 GLB headers and SHA-256 hashes validated;
- allocator deltas were only `0` or `2`.

## Known limitations

- Game multi-pass shaders are approximated as diffuse/normal PBR materials.
- Lightmaps, reflection cubemaps and world splat masks are not reproduced.
- Destructible physics, joint splines and runtime entity spawning are metadata-only.
- Additional texture units beyond diffuse and normal are not exported.
- Exports are static and contain no skeleton or animation.
