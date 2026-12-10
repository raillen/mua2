#!/usr/bin/env python3
"""Marca clips de referência (bind pose) em assets/animations/*.json.gz.

Um clip é de referência quando, já no primeiro frame, toda track de
rotação vinculada reproduz exatamente a rotação de descanso do osso no
GLB do personagem (dot > 0.999). É o caso dos clips `__09xx` de ossos de
teia/auxiliares. Os rótulos existentes são preservados; o script só
adiciona `category`/`label` onde ainda não há categoria.
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import struct
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
DOT_THRESHOLD = 0.999
MIN_CHECKED_TRACKS = 10


def load_rest_rotations(glb_path: Path) -> dict[str, list[float]]:
    data = glb_path.read_bytes()
    if len(data) < 20 or data[:4] != b"glTF":
        return {}
    json_length = struct.unpack_from("<I", data, 12)[0]
    document = json.loads(data[20 : 20 + json_length])
    rotations: dict[str, list[float]] = {}
    for node in document.get("nodes", []):
        name = node.get("name")
        if name and "rotation" in node:
            rotations[str(name)] = [float(v) for v in node["rotation"]]
    return rotations


def is_bind_clip(clip: dict[str, Any], rest: dict[str, list[float]]) -> bool:
    checked = 0
    for track in clip.get("tracks", []):
        quaternions = track.get("quaternions") or []
        target = rest.get(str(track.get("bone", "")))
        if target is None or len(quaternions) < 4:
            continue
        checked += 1
        dot = abs(sum(a * b for a, b in zip(quaternions[:4], target, strict=True)))
        if dot < DOT_THRESHOLD:
            return False
    return checked > MIN_CHECKED_TRACKS


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--animations-dir", type=Path, default=ROOT / "assets/animations")
    parser.add_argument("--models-dir", type=Path, default=ROOT / "assets/models")
    args = parser.parse_args()

    categories_path = args.animations_dir / "categories.json"
    try:
        categories: dict[str, Any] = json.loads(categories_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        categories = {}
    if not isinstance(categories, dict):
        categories = {}

    tagged = 0
    for gz_path in sorted(args.animations_dir.glob("*.json.gz")):
        character_id = gz_path.name[: -len(".json.gz")]
        glb_path = args.models_dir / f"{character_id}.glb"
        if not glb_path.is_file():
            continue
        rest = load_rest_rotations(glb_path)
        with gzip.open(gz_path, "rt", encoding="utf-8") as stream:
            data = json.load(stream)
        changed = False
        for clip in data.get("clips", []):
            if clip.get("category"):
                continue
            if is_bind_clip(clip, rest):
                clip["category"] = "referencia"
                clip["label"] = "Pose de referência (bind)"
                categories[str(clip["name"])] = {
                    "category": "referencia",
                    "label": "Pose de referência (bind)",
                }
                changed = True
                tagged += 1
        if changed:
            with gzip.open(gz_path, "wt", encoding="utf-8", compresslevel=6) as stream:
                json.dump(data, stream, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
            digest = hashlib.sha256(gz_path.read_bytes()).hexdigest()[:8]
            index_path = args.animations_dir / "index.json"
            try:
                index = json.loads(index_path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                index = {}
            if isinstance(index, dict):
                index[f"{character_id}_version"] = digest
                index_path.write_text(
                    json.dumps(index, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
                )
            print(f"{character_id}: clips de referência marcados", flush=True)
    categories_path.write_text(
        json.dumps(categories, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    print(f"Total de clips de referência: {tagged}", flush=True)


if __name__ == "__main__":
    main()
