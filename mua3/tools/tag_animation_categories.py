#!/usr/bin/env python3
"""Aplica categorias semânticas por sufixo em assets/animations/*.json.gz.

Os sufixos numéricos dos clips têm significado universal no motor
(validado visualmente em Spider-Man, Wolverine e Cyclops: __0003 =
corrida, __0020 = salto, __0412 = idle, __0415 = pose). Para o Spider-Man
valem os rótulos específicos de `animation_categories.py`; para os demais
personagens usam-se rótulos genéricos por categoria. Clips que já têm
`category` (incl. os de referência marcados por `tag_reference_clips.py`)
são preservados.
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import json
from pathlib import Path
from typing import Any

from animation_categories import category_for_clip, category_for_suffix

ROOT = Path(__file__).resolve().parents[1]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--animations-dir", type=Path, default=ROOT / "assets/animations")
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
        with gzip.open(gz_path, "rt", encoding="utf-8") as stream:
            data = json.load(stream)
        changed = False
        for clip in data.get("clips", []):
            if clip.get("category"):
                continue
            name = str(clip.get("name", ""))
            if character_id == "spiderman":
                found = category_for_clip(name)
            else:
                found = category_for_suffix(name[-4:])
            if found is None:
                continue
            clip["category"] = found[0]
            clip["label"] = found[1]
            categories[name] = {"category": found[0], "label": found[1]}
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
            print(f"{character_id}: categorias aplicadas", flush=True)
    categories_path.write_text(
        json.dumps(categories, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    print(f"Total de clips categorizados: {tagged}", flush=True)


if __name__ == "__main__":
    main()
