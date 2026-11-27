"""Regression tests for MUA2 map and world-scenery GLB export."""
from __future__ import annotations

import hashlib
import json
import struct
import sys
import tempfile
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import export_scenery as scenery

WORK = ROOT / '_work'
MAP_SAMPLE = WORK / 'maps/washingtondc/wdb_map3/wdb_map3.igz'
CHUNK_SAMPLE = WORK / 'igz/chunks/20ftwallbroken01_brickdirtyred.igz'
MULTI_CHUNK_SAMPLE = WORK / 'maps/chemicalplant/cpa_map1/cpa_map1.igz'


def read_glb(path: Path) -> dict[str, Any]:
    raw = path.read_bytes()
    magic, version, total = struct.unpack_from('<III', raw)
    assert magic == 0x46546C67, f'Invalid GLB magic in {path}'
    assert version == 2, f'Invalid GLB version in {path}'
    assert total == len(raw), f'GLB length mismatch in {path}'
    json_length, json_type = struct.unpack_from('<II', raw, 12)
    assert json_type == 0x4E4F534A, f'Missing GLB JSON chunk in {path}'
    document = json.loads(raw[20:20 + json_length])
    assert document['asset']['version'] == '2.0'
    assert document['buffers'][0]['byteLength'] > 0
    return document


def test_align_up() -> None:
    assert scenery._align_up(0, 16) == 0
    assert scenery._align_up(1, 16) == 16
    assert scenery._align_up(16, 16) == 16
    assert scenery._align_up(17, 4) == 20


def test_exact_allocator_handles_single_and_multi_chunk_maps() -> None:
    original = scenery.IGZReader._resolve_names
    scenery.IGZReader._resolve_names = scenery._fast_resolve_names
    try:
        for source in (MAP_SAMPLE, MULTI_CHUNK_SAMPLE):
            assert source.is_file(), f'Missing ground-truth sample: {source}'
            reader = scenery.IGZReader(str(source))
            reader.read()
            allocator = scenery.ExactIGZDataAllocator(reader)
            buffers = [
                obj for obj in reader.objects.values()
                if obj.type_name in ('igVertexBuffer', 'igIndexBuffer')
                and obj.read_u32(0x10) > 0
            ]
            assert allocator.delta in (0, 2), f'Unexpected allocator delta for {source}: {allocator.delta}'
            assert len(allocator._data_offsets) == len(buffers)
            assert all(allocator.get_data_offset(obj) is not None for obj in buffers)
    finally:
        scenery.IGZReader._resolve_names = original


def test_real_map_and_chunk_export_to_valid_glb() -> None:
    cache = scenery.TextureEncoderCache(scenery.load_texture_index(), max_texture=256)
    with tempfile.TemporaryDirectory() as temporary:
        output = Path(temporary)
        for source, min_parts in ((MAP_SAMPLE, 100), (CHUNK_SAMPLE, 1)):
            target = output / f'{source.stem}.glb'
            info = scenery.export_scenery_glb(source, target, source.stem, cache)
            document = read_glb(target)
            assert info['parts'] >= min_parts
            assert info['verts'] > 0 and info['tris'] > 0
            assert info['data_delta'] in (0, 2)
            assert info['sha256'] == hashlib.sha256(target.read_bytes()).hexdigest()
            assert len(document['meshes']) == info['parts']
            assert len(document['images']) == info['textures']
            assert len(document['scenes'][0]['nodes']) == info['parts']


def test_catalog_reuses_reader_and_records_provenance() -> None:
    real_reader = scenery.IGZReader

    class CountingReader(real_reader):
        instances = 0

        def __init__(self, filepath: str) -> None:
            type(self).instances += 1
            super().__init__(filepath)

    with tempfile.TemporaryDirectory() as temporary:
        root = Path(temporary)
        work = root / 'work'
        chunk_dir = work / 'igz/chunks'
        map_dir = work / 'maps/washingtondc/wdb_map3'
        chunk_dir.mkdir(parents=True)
        map_dir.mkdir(parents=True)
        (chunk_dir / CHUNK_SAMPLE.name).symlink_to(CHUNK_SAMPLE)
        (map_dir / MAP_SAMPLE.name).symlink_to(MAP_SAMPLE)
        (work / 'texture_index.json').symlink_to(WORK / 'texture_index.json')

        original_reader = scenery.IGZReader
        original_resolve = real_reader._resolve_names
        scenery.IGZReader = CountingReader
        try:
            catalog = scenery.export_scenery(work, root / 'out', max_texture=128)
        finally:
            scenery.IGZReader = original_reader
        assert real_reader._resolve_names is original_resolve
        assert CountingReader.instances == 2, 'Each source must be parsed once, not twice'
        assert catalog['format'] == 'mua2-scenery-v1'
        assert catalog['scope']['sourceCount'] == 2
        assert catalog['scope']['mapsCount'] == 1
        assert catalog['scope']['worldPropsCount'] == 1
        assert len(catalog['models']) == 2
        assert catalog['skipped'] == []
        assert catalog['texture_index_sha256'] == hashlib.sha256((WORK / 'texture_index.json').read_bytes()).hexdigest()
        assert catalog['exporter_sha256'] == hashlib.sha256(Path(scenery.__file__).read_bytes()).hexdigest()
        for row in catalog['models']:
            target = root / 'out' / Path(row['file']).relative_to('assets/scenery')
            assert target.is_file()
            read_glb(target)


def run_all_tests() -> None:
    print('Running MUA2 scenery regression test suite...', file=sys.stderr)
    tests = [
        test_align_up,
        test_exact_allocator_handles_single_and_multi_chunk_maps,
        test_real_map_and_chunk_export_to_valid_glb,
        test_catalog_reuses_reader_and_records_provenance,
    ]
    for test in tests:
        test()
        print(f'  PASS: {test.__name__}', file=sys.stderr)
    print(f'\nAll {len(tests)} MUA2 scenery regression tests passed successfully!', file=sys.stderr)


if __name__ == '__main__':
    run_all_tests()
