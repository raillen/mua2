import struct
import unittest

from gust_particles import extract_curves, parse_g1fx_particles


def build_synthetic_g1fx_with_curve() -> bytes:
    # Header 24 B + prelude até 192 + seção de topo tipo 0 + prelude de
    # parâmetros (224..1408) + seção aninhada tipo 3 com uma curva (t,v).
    nested_offset = 1408
    curve_values = [0.0, 0.2, 0.25, 0.8, 0.5, 1.0, 0.75, 0.4, 1.0, 0.0]
    payload_size = 32 + len(curve_values) * 4
    total = nested_offset + payload_size
    data = bytearray(total)
    data[0:4] = b"XF1G"
    data[4:8] = b"5200"
    struct.pack_into("<I", data, 8, total)
    struct.pack_into("<I", data, 16, 1)
    struct.pack_into("<I", data, 20, 24)
    struct.pack_into("<8I", data, 192, total - 192, 0, 1, 1, 1, 0, 56, 56)
    struct.pack_into("<f", data, 224 + 12, 0.15)
    struct.pack_into("<8I", data, nested_offset, payload_size, 3, 0x162, 1, 1, 0, 0, 0)
    struct.pack_into(f"<{len(curve_values)}f", data, nested_offset + 32, *curve_values)
    return bytes(data)


class ExtractCurvesTest(unittest.TestCase):
    def test_extracts_monotonic_pairs(self) -> None:
        payload = struct.pack("<10f", 0.0, 0.2, 0.25, 0.8, 0.5, 1.0, 0.75, 0.4, 1.0, 0.0)
        curves = extract_curves(payload)
        self.assertEqual(len(curves), 1)
        self.assertEqual(curves[0][0], [0.0, 0.2])
        self.assertEqual(curves[0][-1], [1.0, 0.0])
        self.assertEqual(len(curves[0]), 5)

    def test_rejects_short_runs(self) -> None:
        payload = struct.pack("<4f", 0.0, 1.0, 0.5, 1.0)
        self.assertEqual(extract_curves(payload), [])


class ParseG1fxParticlesTest(unittest.TestCase):
    def test_parses_spec_with_curve_and_prelude(self) -> None:
        spec = parse_g1fx_particles(build_synthetic_g1fx_with_curve())
        self.assertIsNotNone(spec)
        assert spec is not None
        self.assertEqual(spec["prelude"]["size"], 1408 - 224)
        self.assertEqual(spec["prelude"]["f32_12"], 0.15)
        self.assertEqual(spec["life"], 1.0)
        self.assertEqual(spec["nested"][0]["type"], 3)
        self.assertEqual(len(spec["curves"]), 1)

    def test_returns_none_without_nested_section(self) -> None:
        # Só a seção de topo em 192, payload zerado: nenhuma aninhada.
        total = 1408
        data = bytearray(total)
        data[0:4] = b"XF1G"
        data[4:8] = b"5200"
        struct.pack_into("<I", data, 8, total)
        struct.pack_into("<I", data, 16, 1)
        struct.pack_into("<8I", data, 192, total - 192, 0, 1, 1, 1, 0, 56, 56)
        self.assertIsNone(parse_g1fx_particles(bytes(data)))


if __name__ == "__main__":
    unittest.main()
