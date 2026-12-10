#!/usr/bin/env python3
"""Testes sintéticos do exportador G1M -> GLB (sem ROM ou scripts externos)."""

from __future__ import annotations

import json
import struct
import subprocess
import tempfile
import unittest
import zlib
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import patch

import gust_model as gm
import numpy as np

VERSION = 0x30303434


def make_png() -> bytes:
    """Cria um PNG RGBA 1x1 vermelho sem depender de um codec externo."""

    def chunk(kind: bytes, payload: bytes) -> bytes:
        checksum = zlib.crc32(kind + payload) & 0xFFFFFFFF
        return (
            struct.pack(">I", len(payload))
            + kind
            + payload
            + struct.pack(">I", checksum)
        )

    header = struct.pack(">IIBBBBB", 1, 1, 8, 6, 0, 0, 0)
    pixels = b"\x00\xff\x00\x00\xff"
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", header)
        + chunk(b"IDAT", zlib.compress(pixels))
        + chunk(b"IEND", b"")
    )


PNG_1X1 = make_png()


def section(magic: int, count: int, payload: bytes) -> bytes:
    return struct.pack("<3I", magic, 12 + len(payload), count) + payload


def make_g1ms() -> bytes:
    joint_offset = 32  # offset do chunk: 12 + 16 de header + 2 IDs uint16
    joints = [
        struct.pack("<3fI8f", 1, 1, 1, 0xFFFFFFFF, 0, 0, 0, 1, 0, 0, 0, 1),
        struct.pack("<3fI8f", 1, 1, 1, 0, 0, 0, 0, 1, 1, 2, 3, 1),
    ]
    body = struct.pack("<2I4H", joint_offset, 0, 2, 2, 0, 0)
    body += struct.pack("<2H", 0, 1) + b"".join(joints)
    return struct.pack("<4s2I", b"SM1G", VERSION, 12 + len(body)) + body


def make_g1mg() -> bytes:
    material = struct.pack("<4I", 0, 1, 0, 0)
    material += struct.pack("<6H", 0, 0, 1, 0, 0, 0)
    materials = section(0x00010002, 1, material)

    stride = 52
    vertices = bytearray()
    for index in range(8):
        vertices += struct.pack(
            "<8f",
            float(index),
            float(index * 2),
            float(index * 3),
            0.0,
            0.0,
            1.0,
            float(index) / 8.0,
            1.0 - float(index) / 8.0,
        )
        vertices += struct.pack("<4B", 0, 3, 0, 0)
        vertices += struct.pack("<4f", 0.25, 0.75, 0.0, 0.0)
    vertex_buffers = section(
        0x00010004,
        1,
        struct.pack("<4I", 0, stride, 8, 0) + bytes(vertices),
    )

    attributes = [
        (0, 0, 0x02, 0),  # POSITION float32x3
        (12, 3, 0x02, 0),  # NORMAL float32x3
        (24, 5, 0x01, 0),  # TEXCOORD_0 float32x2
        (32, 2, 0x05, 0),  # JOINTS_0 uint8x4, passo 3
        (36, 1, 0x03, 0),  # WEIGHTS_0 float32x4
    ]
    attribute_payload = struct.pack("<I", 1) + struct.pack("<I", 0)
    attribute_payload += struct.pack("<I", len(attributes))
    for offset, semantic, data_type, layer in attributes:
        attribute_payload += struct.pack(
            "<2H4B", 0, offset, data_type, 0, semantic, layer
        )
    vertex_attributes = section(0x00010005, 1, attribute_payload)

    palette_payload = struct.pack("<I", 2)
    palette_payload += struct.pack("<3I", 0, 0, 0)
    palette_payload += struct.pack("<3I", 0, 0, 1)
    palettes = section(0x00010006, 1, palette_payload)

    # O submesh LOD0 usa offset 1/count 4: [2,3,4,5] (strip).
    # O submesh LOD1 usa offset 5/count 3: [0,1,2] (lista).
    indices = [999, 2, 3, 4, 5, 0, 1, 2]
    index_payload = struct.pack("<3I", len(indices), 16, 0)
    index_payload += struct.pack(f"<{len(indices)}H", *indices)
    index_buffers = section(0x00010007, 1, index_payload)

    submeshes = [
        (53, 0, 0, 0, 0, 0, 0, 0, 0, 4, 2, 4, 1, 4),
        (53, 0, 0, 0, 0, 0, 0, 0, 0, 3, 0, 3, 5, 3),
    ]
    submesh_payload = b"".join(struct.pack("<14I", *item) for item in submeshes)
    submesh_section = section(0x00010008, len(submeshes), submesh_payload)

    groups = bytearray()
    for lod, name, submesh_index in ((0, b"Base", 0), (1, b"Low", 1)):
        groups += struct.pack("<9I", lod, 0, 0, 1, 0, 0, 0, 0, 0)
        groups += struct.pack("<16s2H2I", name.ljust(16, b"\0"), 0, 0, 0, 1)
        groups += struct.pack("<I", submesh_index)
    mesh_groups = section(0x00010009, 2, bytes(groups))

    body = materials + vertex_buffers + vertex_attributes
    body += palettes + index_buffers + submesh_section + mesh_groups
    header = struct.pack(
        "<4s2I4sI6fI",
        b"GM1G",
        VERSION,
        48 + len(body),
        b"SWCH",
        0,
        -1.0,
        -1.0,
        -1.0,
        20.0,
        20.0,
        20.0,
        7,
    )
    return header + body


def make_g1m() -> bytes:
    chunks = make_g1ms() + make_g1mg()
    header = struct.pack("<4s2I3I", b"_M1G", VERSION, 24 + len(chunks), 24, 0, 2)
    return header + chunks


def read_glb(path: Path) -> tuple[dict[str, Any], bytes]:
    data = path.read_bytes()
    magic, version, length = struct.unpack_from("<4sII", data)
    if magic != b"glTF" or version != 2 or length != len(data):
        raise AssertionError("Cabeçalho GLB inválido")
    json_length, json_type = struct.unpack_from("<II", data, 12)
    json_start = 20
    json_end = json_start + json_length
    bin_length, bin_type = struct.unpack_from("<II", data, json_end)
    bin_start = json_end + 8
    if json_type != gm.JSON_CHUNK_TYPE or bin_type != gm.BIN_CHUNK_TYPE:
        raise AssertionError("Tipos de chunk GLB inválidos")
    if bin_start + bin_length != len(data):
        raise AssertionError("Tamanho do chunk BIN divergente")
    document = json.loads(data[json_start:json_end].decode("utf-8"))
    return document, data[bin_start : bin_start + bin_length]


def validate_glb_references(document: dict[str, Any], binary: bytes) -> None:
    """Verifica referências e limites internos sem depender de um validador externo."""
    binary_length = len(binary)
    for view in document.get("bufferViews", []):
        offset = int(view.get("byteOffset", 0))
        length = int(view["byteLength"])
        assert view["buffer"] == 0
        assert offset % 4 == 0
        assert offset + length <= binary_length
    component_sizes = {5121: 1, 5123: 2, 5125: 4, 5126: 4}
    component_counts = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}
    for accessor in document.get("accessors", []):
        view = document["bufferViews"][accessor["bufferView"]]
        size = component_sizes[accessor["componentType"]]
        components = component_counts[accessor["type"]]
        assert accessor["count"] > 0
        assert int(view["byteLength"]) >= accessor["count"] * size * components
    for mesh in document.get("meshes", []):
        for primitive in mesh["primitives"]:
            position = primitive["attributes"]["POSITION"]
            indices = primitive["indices"]
            position_count = document["accessors"][position]["count"]
            assert (
                int(accessor_values(document, binary, indices).max()) < position_count
            )
            if "material" in primitive:
                assert 0 <= primitive["material"] < len(document["materials"])
    for node in document.get("nodes", []):
        if "mesh" in node:
            assert 0 <= node["mesh"] < len(document["meshes"])
        if "skin" in node:
            assert 0 <= node["skin"] < len(document["skins"])
        for child in node.get("children", []):
            assert 0 <= child < len(document["nodes"])
    for skin in document.get("skins", []):
        assert (
            len(skin["joints"])
            == document["accessors"][skin["inverseBindMatrices"]]["count"]
        )
        assert all(0 <= joint < len(document["nodes"]) for joint in skin["joints"])
    for texture in document.get("textures", []):
        assert 0 <= texture["source"] < len(document["images"])
    for image in document.get("images", []):
        assert image["mimeType"] == "image/png"
        assert "uri" not in image


def accessor_values(
    document: dict[str, Any], binary: bytes, index: int
) -> np.ndarray[Any, Any]:
    accessor = document["accessors"][index]
    view = document["bufferViews"][accessor["bufferView"]]
    component_count = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}[
        accessor["type"]
    ]
    dtype = np.dtype(
        {5121: "u1", 5123: "u2", 5125: "u4", 5126: "f4"}[accessor["componentType"]]
    )
    offset = int(view.get("byteOffset", 0)) + int(accessor.get("byteOffset", 0))
    count = accessor["count"] * component_count
    values = np.frombuffer(binary, dtype=dtype, count=count, offset=offset)
    return values.reshape(accessor["count"], component_count)


class GlbPackingTests(unittest.TestCase):
    def test_pack_glb_aligns_json_and_binary_chunks(self) -> None:
        document: gm.JsonObject = {
            "asset": {"version": "2.0"},
            "buffers": [{"byteLength": 5}],
        }
        packed = gm.pack_glb(document, b"abcde")
        self.assertEqual(len(packed) % 4, 0)
        json_length, json_type = struct.unpack_from("<II", packed, 12)
        self.assertEqual(json_type, gm.JSON_CHUNK_TYPE)
        self.assertEqual(json_length % 4, 0)
        json_end = 20 + json_length
        raw_json = json.dumps(
            document, ensure_ascii=False, allow_nan=False, separators=(",", ":")
        ).encode("utf-8")
        self.assertTrue(
            all(value == 0x20 for value in packed[20 + len(raw_json) : json_end])
        )
        self.assertEqual(json.loads(packed[20:json_end]), document)
        bin_length, bin_type = struct.unpack_from("<II", packed, json_end)
        self.assertEqual(bin_type, gm.BIN_CHUNK_TYPE)
        self.assertEqual(packed[json_end + 8 :], b"abcde\0\0\0")
        self.assertEqual(bin_length, 8)

    def test_accessor_bounds_use_float32_values(self) -> None:
        values = np.array([[1.00000001, -2], [3, 4.5]], dtype=np.float32)
        self.assertEqual(
            gm.accessor_bounds(values),
            {"min": [1.0, -2.0], "max": [3.0, 4.5]},
        )
        with self.assertRaises(ValueError):
            gm.accessor_bounds(np.array([[np.nan]], dtype=np.float32))
        with self.assertRaises(ValueError):
            gm.accessor_bounds(np.empty((0, 3), dtype=np.float32))

    def test_binary_accessor_alignment_and_matrix_layout(self) -> None:
        binary = gm.GLBBinary()
        indices = binary.add_accessor(np.array([1, 2], dtype=np.uint16), 5123, "SCALAR")
        positions = binary.add_accessor(
            np.array([[1, 2, 3]], dtype=np.float32), 5126, "VEC3", with_bounds=True
        )
        self.assertNotEqual(indices, positions)
        self.assertTrue(
            all(cast(int, view["byteOffset"]) % 4 == 0 for view in binary.buffer_views)
        )
        self.assertEqual(binary.accessors[positions]["min"], [1.0, 2.0, 3.0])


class TopologyTests(unittest.TestCase):
    def test_strip_to_list_preserves_winding(self) -> None:
        self.assertEqual(
            gm.triangle_strip_to_list([0, 1, 2, 3, 4]),
            [0, 1, 2, 2, 1, 3, 2, 3, 4],
        )

    def test_strip_rejects_short_or_out_of_range_input(self) -> None:
        with self.assertRaises(ValueError):
            gm.triangle_strip_to_list([0, 1])
        with self.assertRaises(ValueError):
            gm.triangle_strip_to_list([0, 1, 4], vertex_count=4)


class TextureTests(unittest.TestCase):
    def test_pillow_converts_png_to_embedded_png(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "0000.png"
            path.write_bytes(PNG_1X1)
            self.assertEqual(gm._image_to_png(path), PNG_1X1)

    def test_dds_falls_back_to_magick_argument_list(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "0000.dds"
            path.write_bytes(b"not a real DDS")
            completed = subprocess.CompletedProcess([], 0, stdout=PNG_1X1, stderr=b"")
            calls: list[tuple[list[str], dict[str, Any]]] = []

            def fake_run(
                command: list[str], **kwargs: Any
            ) -> subprocess.CompletedProcess[bytes]:
                calls.append((command, kwargs))
                return completed

            with patch("gust_model.subprocess.run", side_effect=fake_run):
                self.assertEqual(gm._image_to_png(path), PNG_1X1)
            self.assertEqual(len(calls), 1)
            self.assertEqual(calls[0][0][0], "magick")
            self.assertNotIn("shell", calls[0][1])


class EndToEndSyntheticTests(unittest.TestCase):
    def test_exports_lod0_skeleton_skin_strip_and_texture(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "model.g1m"
            output = root / "model.glb"
            textures = root / "textures"
            textures.mkdir()
            (textures / "0000.png").write_bytes(PNG_1X1)
            source.write_bytes(make_g1m())

            stats = gm.export_g1m_to_glb(
                source, textures, output, {0: "root", 1: "child"}
            )
            document, binary = read_glb(output)
            validate_glb_references(document, binary)

            self.assertEqual(stats["meshes"], 1)  # LOD1 não é exportado
            self.assertEqual(stats["triangles"], 2)
            self.assertEqual(stats["vertices"], 4)
            self.assertEqual(stats["joints"], 2)
            self.assertEqual(stats["skins"], 1)
            self.assertEqual(stats["images"], 1)
            self.assertEqual(document["scene"], 0)
            self.assertEqual(document["scenes"][0]["nodes"], [0])

            root_node = document["nodes"][0]
            self.assertEqual(root_node["name"], gm.ROOT_NAME)
            # Raiz identidade: a conversão G1MS->G1MG já está assada nos ossos.
            self.assertNotIn("rotation", root_node)
            self.assertNotIn("translation", root_node)
            self.assertEqual(document["nodes"][1]["name"], "root")
            # O esqueleto só desce até o menor Y da malha (vértices y=0.04..0.10).
            # Sem rotação: o G1MS já está em Y-up.
            np.testing.assert_allclose(
                document["nodes"][1]["rotation"], [0.0, 0.0, 0.0, 1.0], atol=1e-6
            )
            self.assertAlmostEqual(document["nodes"][1]["translation"][1], 0.04, places=5)
            self.assertEqual(document["nodes"][2]["name"], "child")
            np.testing.assert_allclose(
                document["nodes"][2]["translation"], [0.01, 0.02, 0.03], atol=1e-6
            )

            primitive = document["meshes"][0]["primitives"][0]
            self.assertEqual(primitive["mode"], 4)
            self.assertEqual(
                accessor_values(document, binary, primitive["indices"])
                .ravel()
                .tolist(),
                [0, 1, 2, 2, 1, 3],
            )
            position_index = primitive["attributes"]["POSITION"]
            positions = accessor_values(document, binary, position_index)
            self.assertEqual(positions.shape, (4, 3))
            np.testing.assert_allclose(positions[0], [0.02, 0.04, 0.06], atol=1e-7)
            position_accessor = document["accessors"][position_index]
            np.testing.assert_allclose(position_accessor["min"], [0.02, 0.04, 0.06], atol=1e-7)
            np.testing.assert_allclose(position_accessor["max"], [0.05, 0.1, 0.15], atol=1e-7)
            self.assertIn("JOINTS_0", primitive["attributes"])
            self.assertIn("WEIGHTS_0", primitive["attributes"])

            skin = document["skins"][0]
            self.assertEqual(skin["joints"], [1, 2])
            matrices = accessor_values(document, binary, skin["inverseBindMatrices"])
            self.assertEqual(matrices.shape, (2, 16))
            conversion = gm._root_matrix(0.04)
            identity = np.eye(4, dtype=np.float32)
            child_bind = identity.copy()
            child_bind[:3, 3] = [0.01, 0.02, 0.03]
            np.testing.assert_allclose(
                matrices[0].reshape(4, 4).T @ conversion @ identity,
                identity,
                atol=1e-6,
            )
            np.testing.assert_allclose(
                matrices[1].reshape(4, 4).T @ conversion @ child_bind,
                identity,
                atol=1e-6,
            )

            self.assertEqual(document["materials"][0]["name"], "Material_0_0")
            pbr = document["materials"][0]["pbrMetallicRoughness"]
            self.assertEqual(pbr["baseColorTexture"]["texCoord"], 0)
            self.assertEqual(document["images"][0]["mimeType"], "image/png")
            self.assertNotIn("uri", document["images"][0])
            self.assertEqual(document["buffers"][0]["byteLength"], len(binary))

    def test_exports_split_skeleton_and_geometry(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            skeleton = make_g1ms()
            geometry = make_g1mg()
            skeleton_source = root / "skeleton.g1m"
            geometry_source = root / "geometry.g1m"
            skeleton_source.write_bytes(
                struct.pack("<4s5I", b"_M1G", VERSION, 24 + len(skeleton), 24, 0, 1)
                + skeleton
            )
            geometry_source.write_bytes(
                struct.pack("<4s5I", b"_M1G", VERSION, 24 + len(geometry), 24, 0, 1)
                + geometry
            )

            stats = gm.export_g1m_bundle_to_glb(
                skeleton_source,
                [geometry_source],
                None,
                root / "bundle.glb",
                {0: "root", 1: "child"},
            )
            document, binary = read_glb(root / "bundle.glb")
            validate_glb_references(document, binary)
            self.assertEqual(stats["geometry_chunks"], 1)
            self.assertEqual(stats["joints"], 2)
            self.assertEqual(stats["skins"], 1)
            self.assertEqual(document["nodes"][1]["name"], "root")
            self.assertEqual(document["nodes"][2]["name"], "child")
            self.assertEqual(document["skins"][0]["joints"], [1, 2])

    def test_missing_texture_does_not_emit_null_texture_info(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "model.g1m"
            source.write_bytes(make_g1m())
            textures = root / "empty"
            textures.mkdir()
            stats = gm.export_g1m_to_glb(source, textures, root / "out.glb")
            document, binary = read_glb(root / "out.glb")
            validate_glb_references(document, binary)
            self.assertEqual(stats["images"], 0)
            self.assertNotIn(
                "baseColorTexture", document["materials"][0]["pbrMetallicRoughness"]
            )
            self.assertTrue(
                any("não encontrada" in warning for warning in stats["warnings"])
            )

    def test_input_failures_are_explicit(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            with self.assertRaises(FileNotFoundError):
                gm.export_g1m_to_glb(root / "missing.g1m", None, root / "out.glb")
            bad = root / "bad.g1m"
            bad.write_bytes(b"not a g1m")
            with self.assertRaises(gm.G1MFormatError):
                gm.export_g1m_to_glb(bad, None, root / "out.glb")
            truncated = root / "truncated.g1m"
            truncated.write_bytes(make_g1m()[:40])
            with self.assertRaises(gm.G1MFormatError):
                gm.export_g1m_to_glb(truncated, None, root / "out.glb")

    def test_bone_json_shapes_and_default_names(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            direct = root / "direct.json"
            direct.write_text(json.dumps({"0": "root", "1": "child"}), encoding="utf-8")
            self.assertEqual(gm.load_bone_names_json(direct), {0: "root", 1: "child"})
            nested = root / "nested.json"
            nested.write_text(json.dumps({"bones": {"0x0": "root"}}), encoding="utf-8")
            self.assertEqual(gm.load_bone_names_json(nested), {0: "root"})
            source = root / "model.g1m"
            source.write_bytes(make_g1m())
            gm.export_g1m_to_glb(source, None, root / "out.glb")
            document, _ = read_glb(root / "out.glb")
            self.assertEqual(document["nodes"][1]["name"], "bone_0")
            self.assertEqual(document["nodes"][2]["name"], "bone_1")

    def test_texture_roles_follow_g1mm_types(self) -> None:
        """Type 2 é máscara especular/metal; só o type 19 vira emissivo.

        Regressão do traje rosa: a máscara azul (R=especular, B=metal) era
        exportada como ``emissiveTexture`` com fator 1 e o bloom tingia o
        personagem inteiro.
        """
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            textures = root / "textures"
            textures.mkdir()
            for index in range(6):
                (textures / f"{index:04d}.png").write_bytes(PNG_1X1)
            references = [
                SimpleNamespace(
                    index=index,
                    layer=0,
                    textureType=texture_type,
                    subtype=0,
                    tileModeX=4,
                    tileModeY=4,
                )
                for index, texture_type in enumerate([1, 2, 3, 5, 19, 61])
            ]
            material = SimpleNamespace(
                IDStart=0,
                idxType=1,
                primType=1,
                g1mgTextures=references,
            )
            geometry = SimpleNamespace(materials=[material])
            context = gm.ExportContext(warnings=[], _seen_warnings=set())

            materials, _, _, _ = gm._build_materials(
                [geometry], textures, gm.GLBBinary(), context
            )
            exported = materials[0]
            pbr = cast("dict[str, Any]", exported["pbrMetallicRoughness"])

            self.assertIn("baseColorTexture", pbr)
            self.assertIn("normalTexture", exported)
            self.assertIn("occlusionTexture", exported)
            self.assertIn("emissiveTexture", exported)
            self.assertEqual(exported["emissiveFactor"], [1.0, 1.0, 1.0])
            self.assertEqual(pbr["metallicFactor"], 0.0)
            self.assertNotEqual(pbr["roughnessFactor"], 1.0)

            extras = cast("dict[str, Any]", exported["extras"])
            gust = cast("dict[str, Any]", extras["gustMaterial"])
            entries = cast("list[dict[str, Any]]", gust["textures"])
            roles = {
                int(item["textureType"]): item["unmappedRole"] for item in entries
            }
            self.assertEqual(roles[2], "specular_metal_mask")
            self.assertEqual(roles[61], "alpha_mask")
            self.assertIsNone(roles[1])


if __name__ == "__main__":
    unittest.main()
