#!/usr/bin/env python3
"""Decompile and export all remaining MUA2 scenario maps (maps.bin) and world props/chunks (_work/igz) to GLB."""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import re
import struct
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image
from scipy.ndimage import distance_transform_edt

sys.path.insert(0, str(Path(__file__).resolve().parent))
import igb_import  # noqa: F401 - registers tools-vendor/igb-blender on sys.path
from igb_blender.igz_format.igz_geometry import (
    IGZ_PRIM_TRIANGLE_STRIP,
    USAGE_NORMAL,
    USAGE_POSITION,
    USAGE_TEXCOORD,
    _get_attr_list,
    _get_child_list,
    parse_vertex_elements,
)
from igb_blender.igz_format.igz_reader import IGZReader
from mua2_skeleton import parse_skeleton
from vfx_scan import decode_ati2 as _vec_ati2
from vfx_scan import decode_dxt5 as _vec_dxt5

ROOT = Path(__file__).resolve().parents[2]
EXCLUDED_PROPS_SCOPE = {'weapons', 'common', 'pickups', 'bolton'}
TEX_INDEX_PATH = Path(os.environ.get('MUA2_TEX_INDEX', ROOT / '_work/texture_index.json'))

CATEGORY_META: dict[str, tuple[str, str]] = {
    'maps': ('Mapas & Arenas', '#e62429'),
    'chunks': ('Destrutíveis & Chunks', '#d97b43'),
    'rebelhideout': ('Base Rebelde', '#5b9bd5'),
    'secretwar': ('Guerra Secreta', '#8b7cc8'),
    'prisontransport': ('Transporte Prisional', '#6ab08c'),
    'prisonbreakin': ('Fuga da Prisão', '#61a5b8'),
    'finalshowdown': ('Confronto Final', '#cf6060'),
    'freewakanda': ('Wakanda Livre', '#d4a84f'),
    'washingtondc': ('Washington D.C.', '#6d8cc9'),
    'protectny': ('Proteger Nova York', '#5aa4c8'),
    'chemicalplant': ('Usina Química', '#7fb85c'),
    'tinkererbot': ('Tinkerer Bot (Chefe)', '#c97e56'),
    'stark': ('Torre Stark', '#d8a24a'),
    'dc': ('D.C. / Exterior', '#7c93b8'),
    'fury': ('Base / S.H.I.E.L.D.', '#6a8ea8'),
    'negzoneprison': ('Zona Negativa (Prisão)', '#9b6cc2'),
    'fusion': ('Fusões', '#d669a3'),
    'golden': ('Ativos Dourados', '#d9b848'),
    'michael_whiteroom': ('Sala Branca (Teste)', '#9aa5b1'),
    'effects': ('Malhas de Efeitos (3D)', '#b67fd6'),
    'aitest': ('Testes de IA', '#8894a0'),
}

UNSUPPORTED = [
    'Game multi-pass material shaders (lightmaps, reflection cubemaps, world splat masks) are baked as diffuse/normal PBR.',
    'Dynamic destructible physics/joint splines and runtime entity spawning are summarized in metadata only.',
]


def _align_up(x: int, align: int) -> int:
    return ((x + align - 1) // align) * align


def _fast_resolve_names(reader: IGZReader) -> None:
    """Skip quadratic RSTT object string scan cleanly when only geometry/textures are exported."""
    reader._string_refs_by_obj = {}


def load_texture_index(path: Path = TEX_INDEX_PATH) -> dict[str, Any]:
    if not path.is_file():
        return {}
    return json.loads(path.read_text(encoding='utf-8'))


def _vec_dxt1_four_color(data: bytes, w: int, h: int) -> np.ndarray:
    """Vectorized 4-color DXT1 decoder preserving MUA2 opaque diffuse interpolation."""
    bw = (w + 3) // 4
    bh = (h + 3) // 4
    needed = bw * bh * 8
    if len(data) < needed:
        data = data + bytes(needed - len(data))
    blocks = np.frombuffer(data, dtype=np.uint8, count=needed).reshape(bh, bw, 8)
    c0 = blocks[:, :, 0].astype(np.uint16) | (blocks[:, :, 1].astype(np.uint16) << 8)
    c1 = blocks[:, :, 2].astype(np.uint16) | (blocks[:, :, 3].astype(np.uint16) << 8)
    bits = (
        blocks[:, :, 4].astype(np.uint32)
        | (blocks[:, :, 5].astype(np.uint32) << 8)
        | (blocks[:, :, 6].astype(np.uint32) << 16)
        | (blocks[:, :, 7].astype(np.uint32) << 24)
    )

    r0 = (((c0 >> 11) & 31) * 255 // 31).astype(np.int32)
    g0 = (((c0 >> 5) & 63) * 255 // 63).astype(np.int32)
    b0 = ((c0 & 31) * 255 // 31).astype(np.int32)
    r1 = (((c1 >> 11) & 31) * 255 // 31).astype(np.int32)
    g1 = (((c1 >> 5) & 63) * 255 // 63).astype(np.int32)
    b1 = ((c1 & 31) * 255 // 31).astype(np.int32)

    pal_r = np.stack([r0, r1, (2 * r0 + r1) // 3, (r0 + 2 * r1) // 3], axis=-1)
    pal_g = np.stack([g0, g1, (2 * g0 + g1) // 3, (g0 + 2 * g1) // 3], axis=-1)
    pal_b = np.stack([b0, b1, (2 * b0 + b1) // 3, (b0 + 2 * b1) // 3], axis=-1)

    shifts = (np.arange(16, dtype=np.uint32) * 2).reshape(1, 1, 16)
    idx = ((bits[:, :, None] >> shifts) & 3).reshape(bh, bw, 4, 4)

    out_r = np.take_along_axis(pal_r[:, :, None, :], idx.reshape(bh, bw, 1, 16), axis=-1).reshape(bh, bw, 4, 4)
    out_g = np.take_along_axis(pal_g[:, :, None, :], idx.reshape(bh, bw, 1, 16), axis=-1).reshape(bh, bw, 4, 4)
    out_b = np.take_along_axis(pal_b[:, :, None, :], idx.reshape(bh, bw, 1, 16), axis=-1).reshape(bh, bw, 4, 4)
    rgb = np.stack([out_r, out_g, out_b], axis=-1).astype(np.uint8)
    rgb = rgb.transpose(0, 2, 1, 3, 4).reshape(bh * 4, bw * 4, 3)
    return rgb[:h, :w]


def _inpaint_black_bleed(img: Image.Image) -> Image.Image:
    arr = np.array(img)
    bg = (arr[..., 0] < 4) & (arr[..., 1] < 4) & (arr[..., 2] < 4)
    if bg.mean() < 0.02 or bg.all():
        return img
    _, nearest = distance_transform_edt(bg, return_indices=True)
    filled = arr[nearest[0], nearest[1]]
    out = arr.copy()
    out[bg] = filled[bg]
    return Image.fromarray(out)


class TextureEncoderCache:
    """In-memory decoded/encoded texture byte cache keyed by source file, offset and kind."""

    def __init__(self, tex_index: dict[str, Any], max_texture: int = 256, jpeg_quality: int = 86) -> None:
        self.tex_index = tex_index
        self.max_texture = max_texture
        self.jpeg_quality = jpeg_quality
        self._cache: dict[tuple[str, int, str], tuple[bytes, str, bool]] = {}

    def find(self, handle: int) -> dict[str, Any] | None:
        return self.tex_index.get(f'{handle:016x}')

    def encode(self, info: dict[str, Any], kind: str) -> tuple[bytes, str, bool] | None:
        """Return (image_bytes, mime_type, has_alpha_cutout) or None."""
        key = (info['file'], info['data_off'], kind)
        if key in self._cache:
            return self._cache[key]

        raw = Path(info['file']).read_bytes()[info['data_off']:]
        w, h, fmt = info['width'], info['height'], info['format']
        img: Image.Image | None = None
        has_alpha = False

        if kind == 'd':
            if fmt == 'DXT1':
                img = _inpaint_black_bleed(Image.fromarray(_vec_dxt1_four_color(raw, w, h)))
            elif fmt == 'DXT5':
                rgba = Image.fromarray(_vec_dxt5(raw, w, h))
                a = np.asarray(rgba.getchannel('A'))
                if (a < 128).mean() < 0.01:
                    img = _inpaint_black_bleed(rgba.convert('RGB'))
                else:
                    img = rgba
                    has_alpha = True
            elif fmt == 'BGRA8':
                needed = w * h * 4
                if len(raw) >= needed:
                    arr = np.frombuffer(raw, np.uint8, count=needed).reshape(h, w, 4)[:, :, [2, 1, 0, 3]]
                    rgba = Image.fromarray(arr)
                    if (arr[:, :, 3] < 128).mean() >= 0.01:
                        img = rgba
                        has_alpha = True
                    else:
                        img = rgba.convert('RGB')
        elif kind == 'n':
            if fmt == 'ATI2':
                arr = _vec_ati2(raw, w, h)
                # DirectX Y- -> OpenGL Y+ normal map conversion matching mua2_glb.py
                arr_g = arr.copy()
                arr_g[..., 1] = 255 - arr_g[..., 1]
                img = Image.fromarray(arr_g)
            elif fmt == 'DXT5':
                arr = _vec_dxt5(raw, w, h).copy()
                arr[..., 1] = 255 - arr[..., 1]
                img = Image.fromarray(arr[..., :3])

        if img is None:
            return None

        if self.max_texture and max(img.size) > self.max_texture:
            img = img.copy()
            img.thumbnail((self.max_texture, self.max_texture), Image.LANCZOS)

        bio = io.BytesIO()
        if kind == 'd' and not has_alpha and img.mode == 'RGB':
            img.save(bio, format='JPEG', quality=self.jpeg_quality, optimize=True)
            mime = 'image/jpeg'
        else:
            img.save(bio, format='PNG', optimize=True)
            mime = 'image/png'

        result = (bio.getvalue(), mime, has_alpha)
        self._cache[key] = result
        return result


class ExactIGZDataAllocator:
    """Exact multi-chunk IGZ v6 VB (align 16) / IB (align 4) data allocator."""

    def __init__(self, reader: IGZReader) -> None:
        self.reader = reader
        self._data_offsets: dict[int, int] = {}
        self.delta: int | None = None
        self._compute_data_offsets()

    def _compute_data_offsets(self) -> None:
        chunks = self.reader.chunks
        if len(chunks) < 3:
            return
        objs_sec = {0}
        for enc in self.reader.fixups.rvtb:
            go = self.reader._get_global_offset(enc)
            for i, c in enumerate(chunks):
                if c.offset <= go < c.offset + c.size:
                    objs_sec.add(i)
                    break

        data_secs = [c for i, c in enumerate(chunks) if i not in objs_sec and c.size > 16 and c.alignment > 0]
        if not data_secs:
            return

        vbs = sorted(
            (o for o in self.reader.objects.values() if o.type_name in ('igVertexBuffer', 'igIndexBuffer')),
            key=lambda o: o.read_u32(0x28),
        )
        if not vbs:
            return

        sec_idx = 0
        ds = data_secs[0]
        base = ds.offset + ds.alignment
        rel = 0

        for obj in vbs:
            if obj.type_name == 'igVertexBuffer':
                vf = obj.get_ref(0x30)
                stride = vf.read_u32(0x10) if vf else 0
                count = obj.read_u32(0x10)
                sz = count * stride
                align = 16
            else:
                sz = obj.read_u32(0x10) * 2
                align = 4

            if sz == 0:
                continue

            next_rel = _align_up(rel, align)
            if base + next_rel + sz > ds.offset + ds.size and sec_idx + 1 < len(data_secs):
                sec_idx += 1
                ds = data_secs[sec_idx]
                base = ds.offset + ds.alignment
                rel = 0
                next_rel = 0

            self._data_offsets[obj.global_offset] = base + next_rel
            rel = next_rel + sz

        self.delta = (ds.offset + ds.size) - (base + rel)

    def get_data_offset(self, obj: Any) -> int | None:
        return self._data_offsets.get(obj.global_offset)


class SceneryMesh:
    """Compact NumPy-backed mesh primitive."""

    __slots__ = ('indices', 'normals', 'positions', 'uvs')

    def __init__(self, positions: np.ndarray, normals: np.ndarray, uvs: np.ndarray, indices: np.ndarray) -> None:
        self.positions = positions
        self.normals = normals
        self.uvs = uvs
        self.indices = indices


def extract_geometry_fast(reader: IGZReader, ga: Any, alloc: ExactIGZDataAllocator) -> SceneryMesh | None:
    vb = ga.get_ref(0x18)
    ib = ga.get_ref(0x20)
    if vb is None or ib is None:
        return None
    vf = vb.get_ref(0x30)
    if vf is None:
        return None

    vert_count = vb.read_u32(0x10)
    idx_count = ib.read_u32(0x10)
    stride = vf.read_u32(0x10)
    if vert_count == 0 or idx_count == 0 or stride == 0:
        return None

    vb_off = alloc.get_data_offset(vb)
    ib_off = alloc.get_data_offset(ib)
    if vb_off is None or ib_off is None:
        return None

    data = reader.data
    if vb_off + vert_count * stride > len(data) or ib_off + idx_count * 2 > len(data):
        return None

    elems = parse_vertex_elements(reader, vf)
    if not elems:
        return None

    pos_elem = next((e for e in elems if e.usage == USAGE_POSITION), None)
    if pos_elem is None or pos_elem.byte_offset + 12 > stride:
        return None

    nrm_elem = next((e for e in elems if e.usage == USAGE_NORMAL and e.byte_offset + 12 <= stride), None)
    uv_elem = next(
        (e for e in elems if e.usage == USAGE_TEXCOORD and e.usage_index == 0 and e.byte_offset + 8 <= stride),
        next((e for e in elems if e.usage == USAGE_TEXCOORD and e.byte_offset + 8 <= stride), None),
    )

    vb_bytes = np.frombuffer(data, dtype=np.uint8, count=vert_count * stride, offset=vb_off).reshape(vert_count, stride)
    pos = np.ascontiguousarray(vb_bytes[:, pos_elem.byte_offset:pos_elem.byte_offset + 12]).view('<f4').reshape(vert_count, 3)
    if not np.isfinite(pos).all():
        pos = np.nan_to_num(pos, nan=0.0, posinf=0.0, neginf=0.0)

    if nrm_elem is not None:
        nrm = np.ascontiguousarray(vb_bytes[:, nrm_elem.byte_offset:nrm_elem.byte_offset + 12]).view('<f4').reshape(vert_count, 3)
        if not np.isfinite(nrm).all():
            nrm = np.nan_to_num(nrm, nan=0.0, posinf=0.0, neginf=0.0)
    else:
        nrm = np.zeros((vert_count, 3), dtype=np.float32)

    if uv_elem is not None:
        uv = np.ascontiguousarray(vb_bytes[:, uv_elem.byte_offset:uv_elem.byte_offset + 8]).view('<f4').reshape(vert_count, 2)
        if not np.isfinite(uv).all():
            uv = np.nan_to_num(uv, nan=0.0, posinf=0.0, neginf=0.0)
    else:
        uv = np.zeros((vert_count, 2), dtype=np.float32)

    raw_idx = np.frombuffer(data, dtype='<u2', count=idx_count, offset=ib_off)
    if raw_idx.max() >= vert_count:
        raw_idx = np.minimum(raw_idx, vert_count - 1)

    prim_type = ib.read_u32(0x30)
    if prim_type == IGZ_PRIM_TRIANGLE_STRIP and len(raw_idx) >= 3:
        tris = []
        for k in range(len(raw_idx) - 2):
            a, b, c = int(raw_idx[k]), int(raw_idx[k + 1]), int(raw_idx[k + 2])
            if a == b or b == c or a == c:
                continue
            if k & 1:
                tris.extend((a, c, b))
            else:
                tris.extend((a, b, c))
        idx = np.array(tris, dtype=np.uint32)
    else:
        usable = (len(raw_idx) // 3) * 3
        idx = raw_idx[:usable].astype(np.uint32)

    if len(idx) == 0:
        return None
    return SceneryMesh(pos, nrm, uv, idx)


def walk_scenery(reader: IGZReader, alloc: ExactIGZDataAllocator, tex_cache: TextureEncoderCache) -> list[tuple[SceneryMesh, dict[int, dict[str, Any]]]]:
    """Walk root-to-leaf IGZ scene graph preserving transforms and instanced geometry."""
    results: list[tuple[SceneryMesh, dict[int, dict[str, Any]]]] = []
    seen: set[tuple[int, tuple[float, ...]]] = set()

    def get_textures(attrset: Any) -> dict[int, dict[str, Any]]:
        out: dict[int, dict[str, Any]] = {}
        for a in _get_attr_list(reader, attrset):
            if a.type_name != 'igTextureBindAttr2':
                continue
            unit = struct.unpack_from('<Q', a.raw_data, 0x10)[0] & 0xffff
            ta = a.get_ref(0x18)
            if ta is None or len(ta.raw_data) < 0x50:
                continue
            h = struct.unpack_from('<Q', ta.raw_data, 0x48)[0]
            info = tex_cache.find(h)
            if info:
                out[unit] = info
        return out

    def add_geom(geom_node: Any, tex: dict[int, dict[str, Any]], mat: np.ndarray) -> None:
        mat_key = tuple(float(v) for v in np.round(mat.ravel(), 4))
        sig = (geom_node.global_offset, mat_key)
        if sig in seen:
            return
        ga = next((a for a in _get_attr_list(reader, geom_node) if a.type_name == 'igGeometryAttr'), None)
        if ga is None:
            return
        mesh = extract_geometry_fast(reader, ga, alloc)
        if mesh is None:
            return
        seen.add(sig)
        if not np.allclose(mat, np.eye(4, dtype=np.float32), atol=1e-6):
            pos = mesh.positions @ mat[:3, :3] + mat[3, :3]
            nrm = mesh.normals @ mat[:3, :3]
            mesh = SceneryMesh(pos.astype(np.float32), nrm.astype(np.float32), mesh.uvs, mesh.indices)
        results.append((mesh, tex))

    def visit(node: Any, current_tex: dict[int, dict[str, Any]], current_mat: np.ndarray, path: set[int]) -> None:
        if node.global_offset in path:
            return
        path.add(node.global_offset)
        tex = current_tex
        mat = current_mat

        if node.type_name == 'igAttrSet':
            tb = get_textures(node)
            if tb:
                tex = {**tex, **tb}
        elif node.type_name == 'igTransform' and len(node.raw_data) >= 0x80:
            m = np.array(struct.unpack_from('<16f', node.raw_data, 0x40), dtype=np.float32).reshape(4, 4)
            if np.isfinite(m).all():
                mat = m @ mat
        elif node.type_name == 'igGeometry':
            add_geom(node, tex, mat)
            path.remove(node.global_offset)
            return

        for child in _get_child_list(reader, node):
            visit(child, tex, mat, path)
        path.remove(node.global_offset)

    si = reader.get_objects_by_type('igSceneInfo')
    sg_root = si[0].get_ref(0x28) if si else None
    if sg_root is not None:
        visit(sg_root, {}, np.eye(4, dtype=np.float32), set())

    if not results:
        all_children = {c.global_offset for o in reader.objects.values() for c in _get_child_list(reader, o)}
        roots = [o for o in reader.get_objects_by_type('igGroup') if o.global_offset not in all_children]
        if not roots:
            roots = [o for o in reader.get_objects_by_type('igAttrSet') if o.global_offset not in all_children]
        for r in roots:
            visit(r, {}, np.eye(4, dtype=np.float32), set())

    if not results:
        for g in reader.get_objects_by_type('igGeometry'):
            add_geom(g, {}, np.eye(4, dtype=np.float32))

    return results


class _Buf:
    def __init__(self) -> None:
        self.data = bytearray()
        self.views: list[dict[str, int]] = []

    def add(self, blob: bytes, target: int | None = None) -> int:
        while len(self.data) % 4:
            self.data.append(0)
        off = len(self.data)
        self.data.extend(blob)
        view: dict[str, int] = {'buffer': 0, 'byteOffset': off, 'byteLength': len(blob)}
        if target is not None:
            view['target'] = target
        self.views.append(view)
        return len(self.views) - 1


def export_scenery_glb(
    source_path: Path,
    out_path: Path,
    name: str,
    tex_cache: TextureEncoderCache,
    normalize: bool = True,
    reader: IGZReader | None = None,
) -> dict[str, Any]:
    if reader is None:
        reader = IGZReader(str(source_path))
        reader.read()
    alloc = ExactIGZDataAllocator(reader)
    parts = walk_scenery(reader, alloc, tex_cache)
    if not parts:
        raise ValueError('no geometry found')

    # Merge bounding box in Three.js Y-up space: (x, y, z) -> (x, z, -y)
    mins = []
    maxs = []
    for m, _ in parts:
        yup = np.stack([m.positions[:, 0], m.positions[:, 2], -m.positions[:, 1]], axis=1)
        mins.append(yup.min(axis=0))
        maxs.append(yup.max(axis=0))
    lo = np.min(np.stack(mins, axis=0), axis=0)
    hi = np.max(np.stack(maxs, axis=0), axis=0)
    extent = float(np.max(hi - lo))
    scale = (2.0 / extent) if (normalize and extent > 1e-8) else 1.0
    center = np.array([(lo[0] + hi[0]) * 0.5, lo[1], (lo[2] + hi[2]) * 0.5], dtype=np.float32)

    buf = _Buf()
    accessors: list[dict[str, Any]] = []
    meshes: list[dict[str, Any]] = []
    materials: list[dict[str, Any]] = []
    textures: list[dict[str, Any]] = []
    images: list[dict[str, Any]] = []
    samplers = [{'magFilter': 9729, 'minFilter': 9987, 'wrapS': 10497, 'wrapT': 10497}]
    tex_gl_cache: dict[tuple[str, int, str], tuple[int, bool]] = {}

    def add_accessor(arr: np.ndarray, comp_type: int, type_str: str, target: int, minmax: bool = False) -> int:
        bv = buf.add(arr.tobytes(), target)
        acc: dict[str, Any] = {'bufferView': bv, 'componentType': comp_type, 'count': len(arr), 'type': type_str}
        if minmax:
            acc['min'] = [float(x) for x in arr.min(axis=0)]
            acc['max'] = [float(x) for x in arr.max(axis=0)]
        accessors.append(acc)
        return len(accessors) - 1

    def get_gl_texture(info: dict[str, Any], kind: str) -> tuple[int, bool] | None:
        ckey = (info['file'], info['data_off'], kind)
        if ckey in tex_gl_cache:
            return tex_gl_cache[ckey]
        encoded = tex_cache.encode(info, kind)
        if encoded is None:
            return None
        blob, mime, has_alpha = encoded
        bv = buf.add(blob)
        images.append({'bufferView': bv, 'mimeType': mime})
        textures.append({'source': len(images) - 1, 'sampler': 0})
        res = (len(textures) - 1, has_alpha)
        tex_gl_cache[ckey] = res
        return res

    total_verts = 0
    total_tris = 0

    for pi, (m, tex) in enumerate(parts):
        yup_pos = np.stack([m.positions[:, 0], m.positions[:, 2], -m.positions[:, 1]], axis=1).astype(np.float32)
        if normalize:
            yup_pos = ((yup_pos - center) * scale).astype(np.float32)

        yup_nrm = np.stack([m.normals[:, 0], m.normals[:, 2], -m.normals[:, 1]], axis=1).astype(np.float32)
        norms = np.linalg.norm(yup_nrm, axis=1, keepdims=True)
        nonzero = (norms > 1e-8).squeeze(-1)
        yup_nrm = np.where(nonzero[:, None], yup_nrm / np.maximum(norms, 1e-8), np.array([0.0, 1.0, 0.0], dtype=np.float32))

        uv = m.uvs.astype(np.float32)
        idx = m.indices.astype(np.uint32)

        a_pos = add_accessor(yup_pos, 5126, 'VEC3', 34962, minmax=True)
        a_nrm = add_accessor(yup_nrm, 5126, 'VEC3', 34962)
        a_uv = add_accessor(uv, 5126, 'VEC2', 34962)
        a_idx = add_accessor(idx, 5125, 'SCALAR', 34963)

        mat_def: dict[str, Any] = {
            'pbrMetallicRoughness': {'metallicFactor': 0.0, 'roughnessFactor': 0.85},
            'doubleSided': True,
        }
        td = get_gl_texture(tex[0], 'd') if 0 in tex else None
        if td is not None:
            tex_idx, has_alpha = td
            mat_def['pbrMetallicRoughness']['baseColorTexture'] = {'index': tex_idx}
            if has_alpha:
                mat_def['alphaMode'] = 'MASK'
                mat_def['alphaCutoff'] = 0.5
        tn = get_gl_texture(tex[1], 'n') if 1 in tex else None
        if tn is not None:
            mat_def['normalTexture'] = {'index': tn[0]}
        materials.append(mat_def)
        meshes.append({
            'name': f'{name}_{pi}',
            'primitives': [{
                'attributes': {'POSITION': a_pos, 'NORMAL': a_nrm, 'TEXCOORD_0': a_uv},
                'indices': a_idx,
                'material': len(materials) - 1,
            }],
        })
        total_verts += len(yup_pos)
        total_tris += len(idx) // 3

    nodes = [{'name': m['name'], 'mesh': i} for i, m in enumerate(meshes)]
    gltf: dict[str, Any] = {
        'asset': {'version': '2.0', 'generator': 'MUA2 Alchemy IGZ Scenery Extractor'},
        'scene': 0,
        'scenes': [{'nodes': list(range(len(meshes)))}],
        'nodes': nodes,
        'meshes': meshes,
        'materials': materials,
        'textures': textures,
        'images': images,
        'samplers': samplers,
        'accessors': accessors,
        'bufferViews': buf.views,
        'buffers': [{'byteLength': len(buf.data)}],
    }

    json_bytes = json.dumps(gltf, separators=(',', ':'), allow_nan=False).encode('utf-8')
    while len(json_bytes) % 4:
        json_bytes += b' '
    bin_bytes = bytes(buf.data)
    while len(bin_bytes) % 4:
        bin_bytes += b'\0'
    total = 12 + 8 + len(json_bytes) + 8 + len(bin_bytes)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f'.{out_path.stem}.', suffix='.glb', dir=out_path.parent)
    try:
        with os.fdopen(fd, 'wb') as out_f:
            out_f.write(struct.pack('<III', 0x46546C67, 2, total))
            out_f.write(struct.pack('<II', len(json_bytes), 0x4E4F534A))
            out_f.write(json_bytes)
            out_f.write(struct.pack('<II', len(bin_bytes), 0x004E4942))
            out_f.write(bin_bytes)
        digest = hashlib.sha256(Path(tmp_name).read_bytes()).hexdigest()
        os.replace(tmp_name, out_path)
    finally:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)

    return {
        'parts': len(meshes),
        'verts': total_verts,
        'tris': total_tris,
        'textures': len(images),
        'size': total,
        'sha256': digest,
        'data_delta': alloc.delta,
    }


ENTITY_RE = re.compile(r'<object\b[^>]*\btype="CEntityInstance"[^>]*>', re.IGNORECASE)
DEF_RE = re.compile(r'<var\b[^>]*\bname="_entityDef"[^>]*\bref="([^"]+)"', re.IGNORECASE)


def parse_map_entities(entities_path: Path) -> dict[str, Any] | None:
    if not entities_path.is_file():
        return None
    text = entities_path.read_text(encoding='latin1', errors='replace')
    defs = sorted(set(DEF_RE.findall(text)))
    return {
        'instances': len(ENTITY_RE.findall(text)),
        'uniqueDefs': len(defs),
        'sampleDefs': defs[:12],
    }


def sha256_file(path: Path) -> str:
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def atomic_json(path: Path, value: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix=f'.{path.name}.', dir=path.parent)
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as stream:
            json.dump(value, stream, ensure_ascii=False, indent=2, allow_nan=False)
            stream.write('\n')
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def format_display_name(stem: str, prefix: str | None = None) -> str:
    clean = re.sub(r'[_-]+', ' ', stem).strip().title()
    return f'{prefix}: {clean}' if prefix else clean


def export_scenery(
    work: Path,
    output: Path,
    max_texture: int = 256,
    limit: int = 0,
    only_kind: str | None = None,
) -> dict[str, Any]:
    original_resolve_names = IGZReader._resolve_names
    IGZReader._resolve_names = _fast_resolve_names
    try:
        return _export_scenery(work, output, max_texture=max_texture, limit=limit, only_kind=only_kind)
    finally:
        IGZReader._resolve_names = original_resolve_names


def _export_scenery(
    work: Path,
    output: Path,
    max_texture: int = 256,
    limit: int = 0,
    only_kind: str | None = None,
) -> dict[str, Any]:
    tex_index = load_texture_index(work / 'texture_index.json')
    tex_cache = TextureEncoderCache(tex_index, max_texture=max_texture)

    sources: list[tuple[str, Path, str, str]] = []  # (kind, src_path, rel_posix, category)
    if only_kind in (None, 'prop'):
        igz_root = work / 'igz'
        if igz_root.is_dir():
            for p in sorted(igz_root.rglob('*.igz')):
                rel = p.relative_to(igz_root).as_posix()
                cat = rel.split('/')[0]
                if cat in EXCLUDED_PROPS_SCOPE:
                    continue
                sources.append(('prop', p, rel, cat))

    if only_kind in (None, 'map'):
        maps_root = work / 'maps'
        if maps_root.is_dir():
            for p in sorted(maps_root.rglob('*.igz')):
                rel = p.relative_to(maps_root).as_posix()
                sources.append(('map', p, f'maps/{rel}', 'maps'))

    if limit > 0:
        sources = sources[:limit]

    catalog: dict[str, Any] = {
        'format': 'mua2-scenery-v1',
        'scope': {
            'excludedPropsCategories': sorted(EXCLUDED_PROPS_SCOPE),
            'sourceCount': len(sources),
            'mapsCount': sum(1 for k, *_ in sources if k == 'map'),
            'worldPropsCount': sum(1 for k, *_ in sources if k == 'prop'),
        },
        'export': {
            'skeleton': False,
            'normalize': True,
            'max_texture': max_texture,
            'allocator': 'ExactIGZDataAllocator(VB=16,IB=4,spill=True)',
            'unsupported': UNSUPPORTED,
        },
        'texture_index_sha256': sha256_file(work / 'texture_index.json') if (work / 'texture_index.json').is_file() else None,
        'exporter_sha256': sha256_file(Path(__file__)),
        'models': [],
        'skipped': [],
    }

    t0 = time.time()
    for idx, (kind, src_path, rel_posix, cat) in enumerate(sources):
        identifier = Path(rel_posix).with_suffix('').as_posix()
        target = output / Path(rel_posix).with_suffix('.glb')
        base = {
            'id': identifier,
            'kind': kind,
            'category': cat,
            'source': f'maps/{src_path.relative_to(work / "maps").as_posix()}' if kind == 'map' else f'models/{rel_posix}',
            'source_sha256': sha256_file(src_path),
            'source_bytes': src_path.stat().st_size,
        }
        try:
            # Guard: do not lose skeletons if any non-prop file unexpectedly carries one
            rd_check = IGZReader(str(src_path))
            rd_check.read()
            bones, _, _ = parse_skeleton(rd_check)
            if bones:
                raise ValueError(f'skeleton present ({len(bones)} bones)')

            info = export_scenery_glb(src_path, target, identifier, tex_cache, normalize=True, reader=rd_check)
            zone = src_path.relative_to(work / 'maps').parts[0] if kind == 'map' else cat
            costume_label, accent = CATEGORY_META.get(cat, (cat.replace('_', ' ').title(), '#7ca6ba'))
            if kind == 'map':
                disp = format_display_name(src_path.stem, ZONE_DISPLAY(zone))
            else:
                disp = format_display_name(src_path.stem)

            row: dict[str, Any] = {
                **base,
                'name': disp,
                'zone': zone,
                'costume': costume_label,
                'accent': accent,
                'file': f'assets/scenery/{Path(rel_posix).with_suffix(".glb").as_posix()}',
                'parts': info['parts'],
                'verts': info['verts'],
                'tris': info['tris'],
                'textures': info['textures'],
                'size': info['size'],
                'sha256': info['sha256'],
                'dataDelta': info['data_delta'],
            }
            if kind == 'map':
                ent = parse_map_entities(src_path.with_name(f'{src_path.stem}_entities.mua'))
                if ent:
                    row['entities'] = ent
            catalog['models'].append(row)
        except (OSError, ValueError, KeyError, RuntimeError, struct.error, IndexError, TypeError) as exc:
            catalog['skipped'].append({**base, 'reason': str(exc), 'error_type': type(exc).__name__})

        if (idx + 1) % 250 == 0 or (idx + 1) == len(sources):
            print(
                f'Progress: {idx + 1}/{len(sources)} '
                f'({len(catalog["models"])} exported, {len(catalog["skipped"])} skipped, {time.time() - t0:.1f}s)',
                file=sys.stderr,
                flush=True,
            )

    atomic_json(output / 'scenery.json', catalog)
    return catalog


def ZONE_DISPLAY(zone: str) -> str:
    return {
        'art': 'Arte/Teste',
        'chemicalplant': 'Usina Química',
        'designer': 'Designer',
        'engineering': 'Engenharia',
        'finalshowdown': 'Confronto Final',
        'freewakanda': 'Wakanda',
        'hubs': 'QGs (Hubs)',
        'prisonbreakin': 'Fuga da Prisão',
        'prisontransport': 'Transporte',
        'protectnyc': 'Nova York',
        'rebelhideout': 'Base Rebelde',
        'secretwar': 'Guerra Secreta',
        'sim': 'Simulador',
        'washingtondc': 'Washington D.C.',
    }.get(zone, zone.replace('_', ' ').title())


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--work', type=Path, default=Path(os.environ.get('MUA2_WORK', ROOT / '_work')))
    parser.add_argument('--output', type=Path, default=ROOT / 'mua2-viewer/assets/scenery')
    parser.add_argument('--max-texture', type=int, default=256)
    parser.add_argument('--limit', type=int, default=0)
    parser.add_argument('--kind', choices=('map', 'prop'), default=None)
    args = parser.parse_args()
    result = export_scenery(args.work, args.output, max_texture=args.max_texture, limit=args.limit, only_kind=args.kind)
    print(f'{len(result["models"])} exported; {len(result["skipped"])} skipped; {args.output / "scenery.json"}')


if __name__ == '__main__':
    main()
