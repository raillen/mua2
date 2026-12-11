import struct
import tempfile
import unittest
from pathlib import Path

import numpy as np
from gust_effect_model import EffectModelError, export_g1em_to_glb, parse_g1em


def build_synthetic_g1em() -> bytes:
    # 1 modelo: POSITION (half4 @0) + TEXCOORD (half2 @8), stride 12,
    # 4 vértices, strip de índices [0,1,2,3]; 1 mesh; trailer de 20 B.
    semantics = struct.pack("<4h", 1, 0, 11, 0) + struct.pack("<4h", 1, 8, 10, 5)
    verts = np.array(
        [
            [0.0, 0.0, 0.0, 1.0, 0.0, 0.0],
            [1.0, 0.0, 0.0, 1.0, 1.0, 0.0],
            [0.0, 1.0, 0.0, 1.0, 0.0, 1.0],
            [1.0, 1.0, 0.0, 1.0, 1.0, 1.0],
        ],
        dtype="<e",
    ).tobytes()
    indices = struct.pack("<4H", 0, 1, 2, 3)
    header = b"ME1G" + b"1000" + struct.pack("<Ihh", 16, 1, 1)
    model = struct.pack("<I", 2) + semantics + struct.pack("<4I", 4, 12, 4, 1) + verts + indices
    mesh = struct.pack("<6I", 0, 4, 0, 4, 0, 4)
    trailer = b"\x00" * 20
    return header + model + mesh + trailer


class GustEffectModelTest(unittest.TestCase):
    def test_parse_synthetic(self) -> None:
        parsed = parse_g1em(build_synthetic_g1em())
        self.assertEqual(len(parsed.submodels), 1)
        self.assertEqual(len(parsed.meshes), 1)
        mesh = parsed.meshes[0]
        self.assertEqual((mesh.vertex_count, mesh.index_count), (4, 4))

    def test_export_glb_strip_to_list(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "effect.glb"
            stats = export_g1em_to_glb(build_synthetic_g1em(), out)
            self.assertEqual(stats["meshes"], 1)
            data = out.read_bytes()
        self.assertEqual(data[:4], b"glTF")
        json_length = struct.unpack_from("<I", data, 12)[0]
        import json

        document = json.loads(data[20 : 20 + json_length])
        primitive = document["meshes"][0]["primitives"][0]
        self.assertIn("POSITION", primitive["attributes"])
        self.assertIn("TEXCOORD_0", primitive["attributes"])
        index_accessor = document["accessors"][primitive["indices"]]
        self.assertEqual(index_accessor["count"], 6)

    def test_rejects_bad_magic(self) -> None:
        with self.assertRaises(EffectModelError):
            parse_g1em(b"XXXX" + b"\x00" * 32)


if __name__ == "__main__":
    unittest.main()
