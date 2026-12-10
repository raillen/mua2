#!/usr/bin/env python3
"""Synthetic, dependency-free tests for the Gust animation decoder."""

from __future__ import annotations

import contextlib
import io
import json
import math
import struct
import tempfile
import unittest
from pathlib import Path
from typing import cast

import gust_animation as ga
from gust_animation import (
    GustAnimationError,
    decode_animation,
    decode_animation_file,
    main,
)

Float4 = tuple[float, float, float, float]
Matrix = tuple[int, int, int, int]
Curve = list[tuple[Float4, float]]


def align_up(value: int, alignment: int) -> int:
    return (value + alignment - 1) & ~(alignment - 1)


def constant_curve(value: float) -> Curve:
    coefficients: Float4 = (0.0, 0.0, 0.0, value)
    return [(coefficients, 0.0)]


def make_g1a(opcode: int, curves: list[Curve], bone_id: int = 7, duration: float = 1.0) -> bytes:
    component_counts = {1: 3, 2: 4, 3: 3, 4: 7, 6: 10, 8: 7}
    if len(curves) != component_counts[opcode]:
        raise ValueError("quantidade de componentes incompatível com o opcode")

    spline_offset = align_up(52 + 8, 16)
    output = bytearray(spline_offset)
    output.extend(struct.pack("<I", opcode))
    descriptors = bytearray(8 * len(curves))
    output.extend(descriptors)
    for index, curve in enumerate(curves):
        data_offset = align_up(len(output), 16)
        output.extend(b"\0" * (data_offset - len(output)))
        pointer = (data_offset - spline_offset) // 16
        struct.pack_into("<2I", descriptors, index * 8, len(curve), pointer)
        for coefficients, _ in curve:
            output.extend(struct.pack("<4f", *coefficients))
        for _, time in curve:
            output.extend(struct.pack("<f", time))
    output[spline_offset + 4 : spline_offset + 4 + len(descriptors)] = descriptors

    header = struct.pack(
        "<4s4sIHHfI6I",
        b"_A1G",
        b"2013",
        len(output),
        0,
        0,
        duration,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
    )
    # The spline began at offset 64; header + bone table occupies 60 bytes.
    assert spline_offset == 64
    prefix = header + struct.pack("<HH2I", 1, bone_id, bone_id, (spline_offset - 48) // 16)
    return prefix + b"\0" * (spline_offset - len(prefix)) + bytes(output[spline_offset:])


def make_g2a(
    bones: list[tuple[int, list[tuple[int, list[int], list[Matrix]]]]],
    version: int = 40,
    frame_count: int = 3,
    fps: float = 30.0,
) -> bytes:
    version_bytes = {30: b"0300", 40: b"0400", 50: b"0500"}[version]
    bone_info_size = len(bones) * 4
    timing = bytearray()
    quantized: list[Matrix] = []
    packed_bones: list[int] = []

    for raw_bone_id, splines in bones:
        timing_offset = len(timing)
        for opcode, key_times, matrices in splines:
            if len(key_times) != len(matrices):
                raise ValueError("keys e matrizes devem ter o mesmo tamanho")
            first_matrix = len(quantized)
            quantized.extend(matrices)
            timing.extend(struct.pack("<HHI", opcode, len(key_times), first_matrix))
            for time in key_times:
                timing.extend(struct.pack("<H", time))
            timing.extend(b"\0" * (align_up(len(timing), 4) - len(timing)))
        spline_count = len(splines)
        shift = 12 if version == 50 else 14
        packed_bones.append(spline_count | (raw_bone_id << 4) | (timing_offset << shift))

    packed_info = frame_count | (bone_info_size << 18)
    header_size = 28 if version == 30 else 32
    total_size = header_size + bone_info_size + len(timing) + len(quantized) * 32
    if version == 30:
        header = struct.pack(
            "<4s4sIfIII",
            b"_A2G",
            version_bytes,
            total_size,
            fps,
            packed_info,
            len(timing),
            len(quantized),
        )
    else:
        header = struct.pack(
            "<4s4sIfIIII",
            b"_A2G",
            version_bytes,
            total_size,
            fps,
            packed_info,
            len(timing),
            len(quantized),
            0,
        )
    bone_data = b"".join(struct.pack("<I", packed) for packed in packed_bones)
    matrix_data = b"".join(struct.pack("<4Q", *matrix) for matrix in quantized)
    return header + bone_data + bytes(timing) + matrix_data


def nonzero_constant_matrix() -> Matrix:
    # At t=0 row0 supplies all three constant fields: x in bits 40..59,
    # y in bits 20..39, and z in bits 0..19.
    return ((1 << 40) | (2 << 20) | 3, 0, 0, 0)


def packed_factor(row: int) -> float:
    bits = ((row >> 0x25) & 0x7800000) + 0x32000000
    return cast(float, struct.unpack("<f", struct.pack("<I", bits))[0])


class G1ATests(unittest.TestCase):
    def test_rotation_and_position(self) -> None:
        curves = [
            constant_curve(0.0),
            constant_curve(0.0),
            constant_curve(math.sqrt(0.5)),
            constant_curve(math.sqrt(0.5)),
            constant_curve(1.0),
            constant_curve(2.0),
            constant_curve(3.0),
        ]
        document = decode_animation(make_g1a(4, curves), "walk", {7: "root"})
        self.assertEqual(document["format"], "mua3-authentic-gust-v1")
        self.assertEqual(document["clip_count"], 1)
        clip = document["clips"][0]
        self.assertEqual(clip["name"], "walk")
        self.assertEqual(clip["duration"], 1.0)
        track = clip["tracks"][0]
        self.assertEqual(track["bone"], "root")
        self.assertEqual(track["rotTimes"], [0.0])
        self.assertEqual(track["posTimes"], [0.0])
        self.assertEqual(track["sclTimes"], [])
        self.assertEqual(track["scales"], [])
        self.assertEqual(track["positions"], [1.0, 2.0, 3.0])
        expected = [0.0, 0.0, -math.sqrt(0.5), math.sqrt(0.5)]
        for actual, wanted in zip(track["quaternions"], expected, strict=True):
            self.assertAlmostEqual(actual, wanted)

    def test_all_supported_opcodes_select_channels(self) -> None:
        rotation = [0.0, 0.0, 0.0, 1.0]
        position = [1.0, 2.0, 3.0]
        scale = [4.0, 5.0, 6.0]
        cases = {
            1: ((scale,), {"scale"}),
            2: ((rotation,), {"rotation"}),
            3: ((position,), {"position"}),
            4: ((rotation, position), {"rotation", "position"}),
            6: ((scale, rotation, position), {"scale", "rotation", "position"}),
            8: ((scale, rotation), {"scale", "rotation"}),
        }
        for opcode, (groups, expected_channels) in cases.items():
            with self.subTest(opcode=opcode):
                curves = [constant_curve(value) for group in groups for value in group]
                track = decode_animation(make_g1a(opcode, curves), "pose", {})["clips"][0]["tracks"][0]
                self.assertEqual(track["bone"], "7")
                self.assertEqual(bool(track["quaternions"]), "rotation" in expected_channels)
                self.assertEqual(bool(track["positions"]), "position" in expected_channels)
                self.assertEqual(bool(track["scales"]), "scale" in expected_channels)
                if "rotation" in expected_channels:
                    self.assertEqual(track["quaternions"], [0.0, 0.0, 0.0, 1.0])
                if "position" in expected_channels:
                    self.assertEqual(track["positions"], position)
                if "scale" in expected_channels:
                    self.assertEqual(track["scales"], scale)

    def test_cubic_endpoint_sampling(self) -> None:
        x_curve: Curve = [
            ((0.0, 0.0, 0.0, 1.0), 0.0),
            ((1.0, 0.0, 0.0, 3.0), 1.0),
        ]
        curves = [x_curve, constant_curve(0.0), constant_curve(0.0)]
        track = decode_animation(make_g1a(3, curves), "slide", {7: "root"})["clips"][0]["tracks"][0]
        self.assertEqual(track["posTimes"], [0.0, 1.0])
        self.assertEqual(track["positions"], [1.0, 0.0, 0.0, 4.0, 0.0, 0.0])

    def test_truncated_file(self) -> None:
        data = make_g1a(2, [constant_curve(0.0) for _ in range(4)])
        for cut in (0, 4, 8, 11, 12, 47, 51, len(data) - 1):
            with self.subTest(cut=cut), self.assertRaises(GustAnimationError):
                decode_animation(data[:cut], "broken", {})

    def test_out_of_range_spline_pointer(self) -> None:
        data = bytearray(make_g1a(2, [constant_curve(0.0) for _ in range(4)]))
        struct.pack_into("<I", data, 56, 0xFFFFFFF0)
        with self.assertRaises(GustAnimationError):
            decode_animation(bytes(data), "broken", {})

    def test_decode_file_uses_stem(self) -> None:
        data = make_g1a(3, [constant_curve(1.0), constant_curve(2.0), constant_curve(3.0)])
        with tempfile.TemporaryDirectory(prefix="gust-test-") as directory:
            path = Path(directory) / "move.g1a"
            path.write_bytes(data)
            document = decode_animation_file(path, {7: "root"})
        self.assertEqual(document["clips"][0]["name"], "move")
        self.assertEqual(document["clips"][0]["tracks"][0]["bone"], "root")


class G2ATests(unittest.TestCase):
    def test_quantized_components_use_legacy_bit_fields(self) -> None:
        matrix: Matrix = (0xA000A000, 0x30003000, 0x10001000, 0x90009000)
        powers = (1.0, 0.5, 0.25, 0.125)
        expected = tuple(
            sum(
                ga._quantized_component(matrix[row], shift)
                * ga._packed_float(matrix[row])
                * powers[row]
                for row in range(4)
            )
            for shift in (28, 8, 12)
        )
        self.assertEqual(ga._decode_quantized_matrix(matrix, 1, 2), expected)

    def test_quantized_position_track_versions_40_and_50(self) -> None:
        matrix = nonzero_constant_matrix()
        # The extracted signed coefficients are left-shifted by 12 bits.
        expected_value = [
            4096.0 * packed_factor(matrix[0]),
            8192.0 * packed_factor(matrix[0]),
            12288.0 * packed_factor(matrix[0]),
        ]
        for version in (40, 50):
            with self.subTest(version=version):
                data = make_g2a([(9, [(1, [0, 2], [matrix, matrix])])], version=version)
                clip = decode_animation(data, "quantized", {9: "hand"})["clips"][0]
                self.assertAlmostEqual(clip["duration"], 0.1)
                track = clip["tracks"][0]
                self.assertEqual(track["bone"], "hand")
                self.assertEqual(track["posTimes"], [0.0, 1.0 / 30.0])
                self.assertEqual(track["rotTimes"], [])
                self.assertEqual(track["sclTimes"], [])
                for actual, wanted in zip(
                    track["positions"],
                    expected_value * 2,
                    strict=True,
                ):
                    self.assertAlmostEqual(actual, wanted)

    def test_single_key_rotation_is_identity_at_time_zero(self) -> None:
        zero_matrix: Matrix = (0, 0, 0, 0)
        data = make_g2a([(3, [(0, [0], [zero_matrix])])], frame_count=2)
        track = decode_animation(data, "rest", {3: "root"})["clips"][0]["tracks"][0]
        self.assertEqual(track["rotTimes"], [0.0])
        self.assertEqual(track["quaternions"], [0.0, 0.0, 0.0, 1.0])

    def test_rotation_quaternion_is_not_conjugated(self) -> None:
        # O vetor axis-angle positivo deve gerar xyz positivo: conjugar
        # (transpose legado) emaranha os membros nos clips reais.
        data = make_g2a([(3, [(0, [0], [nonzero_constant_matrix()])])], frame_count=2)
        track = decode_animation(data, "spin", {3: "root"})["clips"][0]["tracks"][0]
        self.assertGreater(track["quaternions"][0], 0.0)
        self.assertGreater(track["quaternions"][1], 0.0)
        self.assertGreater(track["quaternions"][2], 0.0)
        self.assertGreater(track["quaternions"][3], 0.0)

    def test_initial_offset_when_ids_start_above_wrap(self) -> None:
        # IDs reais 300+ gravados módulo 256 como 44+: o offset inicial
        # vem do esqueleto (mapa), não só da queda entre IDs vizinhos.
        zero_matrix: Matrix = (0, 0, 0, 0)
        data = make_g2a(
            [(44, [(2, [0], [zero_matrix])]), (45, [(2, [0], [zero_matrix])])],
            version=50,
        )
        tracks = decode_animation(data, "web", {300: "web_a", 301: "web_b"})["clips"][0]["tracks"]
        self.assertEqual([track["bone"] for track in tracks], ["web_a", "web_b"])

    def test_version30_header_without_reserved(self) -> None:
        matrix = nonzero_constant_matrix()
        data = make_g2a([(9, [(1, [0, 2], [matrix, matrix])])], version=30)
        track = decode_animation(data, "v30", {9: "hand"})["clips"][0]["tracks"][0]
        self.assertEqual(track["bone"], "hand")
        self.assertEqual(track["posTimes"], [0.0, 1.0 / 30.0])

    def test_global_offset_on_bone_id_wrap(self) -> None:
        zero_matrix: Matrix = (0, 0, 0, 0)
        cases = ((40, 300, 10, 1034), (50, 255, 1, 257))
        for version, first_id, second_id, resolved_id in cases:
            with self.subTest(version=version):
                data = make_g2a(
                    [
                        (first_id, []),
                        (second_id, [(2, [0], [zero_matrix])]),
                    ],
                    version=version,
                )
                tracks = decode_animation(data, "wrap", {resolved_id: "wrapped"})["clips"][0]["tracks"]
                self.assertEqual(len(tracks), 1)
                self.assertEqual(tracks[0]["bone"], "wrapped")
                self.assertEqual(tracks[0]["sclTimes"], [0.0])
                self.assertEqual(tracks[0]["scales"], [0.0, 0.0, 0.0])

    def test_truncated_file(self) -> None:
        zero_matrix: Matrix = (0, 0, 0, 0)
        data = make_g2a([(3, [(1, [0], [zero_matrix])])])
        for cut in (0, 4, 8, 11, 12, 27, 31, 35, len(data) - 1):
            with self.subTest(cut=cut), self.assertRaises(GustAnimationError):
                decode_animation(data[:cut], "broken", {})

    def test_out_of_range_matrix_index(self) -> None:
        zero_matrix: Matrix = (0, 0, 0, 0)
        data = bytearray(make_g2a([(3, [(1, [0], [zero_matrix])])]))
        struct.pack_into("<I", data, 36 + 4, 0xFFFFFFFF)
        with self.assertRaises(GustAnimationError):
            decode_animation(bytes(data), "broken", {})

    def test_unsupported_version(self) -> None:
        zero_matrix: Matrix = (0, 0, 0, 0)
        data = bytearray(make_g2a([(3, [(1, [0], [zero_matrix])])]))
        data[4:8] = b"0600"
        with self.assertRaises(GustAnimationError):
            decode_animation(bytes(data), "old", {})


class CLITests(unittest.TestCase):
    def test_multiple_files_bones_json_and_output_directory(self) -> None:
        g1a = make_g1a(3, [constant_curve(1.0), constant_curve(2.0), constant_curve(3.0)])
        zero_matrix: Matrix = (0, 0, 0, 0)
        g2a = make_g2a([(9, [(1, [0], [zero_matrix])])])
        with tempfile.TemporaryDirectory(prefix="gust-test-") as directory:
            root = Path(directory)
            first = root / "move.g1a"
            second = root / "rest.g2a"
            bones = root / "bones.json"
            output = root / "decoded"
            first.write_bytes(g1a)
            second.write_bytes(g2a)
            bones.write_text(json.dumps({"7": "root", "9": "hand"}), encoding="utf-8")
            stdout = io.StringIO()
            with contextlib.redirect_stdout(stdout):
                status = main([str(first), str(second), "--bones", str(bones), "--out", str(output)])
            self.assertEqual(status, 0)
            self.assertEqual(len(list(output.glob("*.json"))), 2)
            decoded = json.loads((output / "move.json").read_text(encoding="utf-8"))
            self.assertEqual(decoded["clips"][0]["tracks"][0]["bone"], "root")
            self.assertIn(str(output / "rest.json"), stdout.getvalue())


if __name__ == "__main__":
    unittest.main()
