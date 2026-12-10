#!/usr/bin/env python3
"""Synthetic end-to-end test for the Spider-Man catalog builder."""

from __future__ import annotations

import hashlib
import json
import struct
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import build_spiderman
from test_gust_animation import constant_curve, make_g1a
from test_gust_model import PNG_1X1, make_g1m


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


class BuildSpiderManTests(unittest.TestCase):
    def test_builds_model_animations_textures_and_vfx_catalog(self) -> None:
        with tempfile.TemporaryDirectory(prefix="mua3-build-") as directory:
            root = Path(directory)
            unpacked = root / "decompiled/spiderman/unpacked"
            textures = unpacked / "textures"
            textures.mkdir(parents=True)
            model = unpacked / "spiderman.g1m"
            animation = unpacked / "walk.g1a"
            effect = unpacked / "web_shot.g1fx"
            model.write_bytes(make_g1m())
            animation.write_bytes(make_g1a(3, [constant_curve(1.0), constant_curve(2.0), constant_curve(3.0)], bone_id=1))
            effect.write_bytes(b"XF1G synthetic effect")
            (textures / "0000.png").write_bytes(PNG_1X1)
            (textures / "g1t.json").write_text(json.dumps({"textures": [{"name": "0000.png"}]}), encoding="utf-8")

            assets = [
                {"source": "CHARACTER/SPIDERMAN/model.bin", "output": model.relative_to(root).as_posix(), "kind": "g1m", "size": model.stat().st_size, "sha256": digest(model)},
                {"source": "CHARACTER/SPIDERMAN/texture.bin", "output": (textures / "0000.png").relative_to(root).as_posix(), "kind": "texture", "size": len(PNG_1X1), "sha256": digest(textures / "0000.png")},
                {"source": "CHARACTER/SPIDERMAN/texture.bin", "output": (textures / "g1t.json").relative_to(root).as_posix(), "kind": "texture-metadata", "size": (textures / "g1t.json").stat().st_size, "sha256": digest(textures / "g1t.json")},
                {"source": "ACTION/SPIDERMAN/motion.bin", "output": animation.relative_to(root).as_posix(), "kind": "g1a", "size": animation.stat().st_size, "sha256": digest(animation)},
                {"source": "EFFECT/SPIDERMAN/effect.bin", "output": effect.relative_to(root).as_posix(), "kind": "g1fx", "size": effect.stat().st_size, "sha256": digest(effect)},
            ]
            inventory = root / "decompiled/spiderman/inventory.json"
            inventory.write_text(json.dumps({"assets": assets}), encoding="utf-8")

            with patch.object(build_spiderman, "ROOT", root), patch.object(sys, "argv", ["build_spiderman.py", str(inventory), "--no-thumbnail"]):
                build_spiderman.main()

            glb = root / "assets/models/spiderman.glb"
            self.assertEqual(struct.unpack_from("<4s", glb.read_bytes())[0], b"glTF")
            models = json.loads((root / "assets/models/models.json").read_text(encoding="utf-8"))
            self.assertEqual(models["models"][0]["id"], "spiderman")
            self.assertEqual(models["models"][0]["textures"], 1)
            animations = json.loads((root / "assets/animations/spiderman.json").read_text(encoding="utf-8"))
            self.assertEqual(animations["clip_count"], 1)
            self.assertEqual(animations["clips"][0]["name"], "walk")
            self.assertEqual(animations["clips"][0]["tracks"][0]["bone"], "bone_1")
            self.assertTrue((root / "assets/animations/spiderman.json.gz").is_file())
            index = json.loads((root / "assets/animations/index.json").read_text(encoding="utf-8"))
            # Nome puro (clientes antigos) + versão à parte (cache-busting novo).
            self.assertEqual(index["spiderman"], "spiderman.json.gz")
            self.assertRegex(index["spiderman_version"], r"^[0-9a-f]{8}$")
            categories = json.loads((root / "assets/animations/categories.json").read_text(encoding="utf-8"))
            self.assertIn("walk", categories)
            self.assertIsNone(categories["walk"]["category"])
            effects = json.loads((root / "assets/vfx/effects_curated.json").read_text(encoding="utf-8"))
            self.assertEqual(len(effects["effects"]), 1)
            self.assertEqual(effects["effects"][0]["status"], "metadata-only")
            self.assertTrue((root / "assets/models/spiderman/textures/0000.png").is_file())
            report = json.loads((root / "decompiled/spiderman/build_report.json").read_text(encoding="utf-8"))
            self.assertEqual(report["animation_count"], 1)
            self.assertEqual(report["vfx_count"], 1)


if __name__ == "__main__":
    unittest.main()
