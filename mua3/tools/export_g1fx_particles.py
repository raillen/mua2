#!/usr/bin/env python3
"""Anexa especificações de partículas G1FX ao catálogo de efeitos do viewer.

Para cada PEFC descompactado (decompiled/*/unpacked/Effect/unpacked),
divide o pacote, analisa os membros G1FX com `gust_particles` e anexa a
primeira especificação válida a cada entrada do catálogo cujo `path` é
esse PEFC, marcando o status como ``partial`` (recriação aproximada a
partir das curvas extraídas — ver `gust_particles.py`). Entradas sem
curvas extraíveis permanecem ``metadata-only``.
"""

from __future__ import annotations

import argparse
import glob
import gzip
import json
from pathlib import Path
from typing import Any

from gust_particles import parse_g1fx_particles
from unpack_spiderman import split_pefc

ROOT = Path(__file__).resolve().parents[1]


def load_json(path: Path, default: Any) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


def specs_by_pefc(pattern: str) -> dict[str, dict[str, Any]]:
    specs: dict[str, dict[str, Any]] = {}
    for pefc_file in sorted(glob.glob(pattern)):
        stem = Path(pefc_file).stem
        if stem in specs:
            continue
        try:
            members = split_pefc(Path(pefc_file).read_bytes())
        except ValueError:
            continue
        for member_name, blob, kind in members:
            if kind != "g1fx":
                continue
            spec = parse_g1fx_particles(blob)
            if spec is not None:
                spec["member"] = member_name
                specs[stem] = spec
                break
    return specs


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--pefc-glob",
        default="mua3/decompiled/*/unpacked/Effect/unpacked/*.pefc",
    )
    args = parser.parse_args()

    specs = specs_by_pefc(args.pefc_glob)
    # Geometry links come from the exported G1EM index (91 PEFCs); attach
    # to every catalog entry of the PEFC (member entries included).
    geometry_index = load_json(
        ROOT / "assets/vfx/geometry/index.json", {"geometry": []}
    )
    geometry_by_stem = {
        Path(str(item.get("pefc", ""))).stem: str(item.get("file", ""))
        for item in geometry_index.get("geometry", [])
        if isinstance(item, dict) and item.get("file")
    }
    curated_path = ROOT / "assets/vfx/effects_curated.json"
    curated = load_json(curated_path, {"effects": []})
    effects: list[dict[str, Any]] = curated.get("effects", [])
    attached = 0
    linked_geometry = 0
    for entry in effects:
        path = entry.get("path")
        if not isinstance(path, str) or not path.endswith(".pefc"):
            continue
        stem = Path(path).stem
        if stem in geometry_by_stem:
            entry["geometry"] = geometry_by_stem[stem]
            linked_geometry += 1
        spec = specs.get(stem)
        if spec is None:
            continue
        entry["particles"] = spec
        if entry.get("status") == "metadata-only":
            entry["status"] = "partial"
        attached += 1
    curated_path.write_text(
        json.dumps(curated, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    with gzip.open(
        ROOT / "assets/vfx/effects.json.gz", "wt", encoding="utf-8", compresslevel=6
    ) as stream:
        json.dump(
            {"format": "mua3-vfx-catalog-v1", "effects": effects},
            stream,
            ensure_ascii=False,
        )
    print(
        f"PEFCs com partículas: {len(specs)} | entradas atualizadas: {attached}"
        f" | geometria ligada: {linked_geometry}",
        flush=True,
    )


if __name__ == "__main__":
    main()
