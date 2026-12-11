#!/usr/bin/env python3
"""Exporta a geometria G1EM de todos os PEFC do RomFS para GLB.

Para cada `Effect/<prefixo>.pefc` do RomFS: divide o pacote (split_pefc),
exporta o membro G1EM para `assets/vfx/geometry/<prefixo>.glb`, grava um
índice em `assets/vfx/geometry/index.json` e liga o campo `geometry` nas
entradas correspondentes de `assets/vfx/effects_curated.json` (e no espelho
`effects.json.gz`). As partículas G1FX continuam não reproduzidas — isto é
apenas a geometria de efeito, exportada sem textura (o trailer G1EM não
resolve de forma conhecida para o G1T irmão).
"""

from __future__ import annotations

import argparse
import gzip
import json
from dataclasses import asdict
from pathlib import Path
from typing import Any

from gust_effect import GustEffectError, inventory_g1fx
from gust_effect_model import export_g1em_to_glb
from unpack_spiderman import split_pefc

ROOT = Path(__file__).resolve().parents[1]


def load_json(path: Path, default: Any) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--romfs", type=Path, default=Path("_work/mua3/romfs"))
    parser.add_argument("--out", type=Path, default=ROOT / "assets/vfx/geometry")
    args = parser.parse_args()

    effect_dir = args.romfs / "Effect"
    curated_path = ROOT / "assets/vfx/effects_curated.json"
    curated = load_json(curated_path, {"effects": []})
    effects: list[dict[str, Any]] = [
        entry for entry in curated.get("effects", []) if isinstance(entry, dict)
    ]
    by_pefc_path: dict[str, list[dict[str, Any]]] = {}
    for entry in effects:
        path = entry.get("path")
        if isinstance(path, str):
            by_pefc_path.setdefault(path, []).append(entry)

    args.out.mkdir(parents=True, exist_ok=True)
    index: list[dict[str, Any]] = []
    g1fx_inventory: dict[str, Any] = {}
    exported = linked = skipped = 0
    for pefc_path in sorted(effect_dir.glob("*.pefc")):
        raw = pefc_path.read_bytes()
        try:
            members = split_pefc(raw)
        except ValueError:
            skipped += 1
            continue
        for member_name, blob, kind in members:
            if kind != "g1fx":
                continue
            key = f"{pefc_path.stem}__{member_name}"
            try:
                inv = inventory_g1fx(blob)
            except GustEffectError:
                g1fx_inventory[key] = {"size": len(blob), "error": "magic/version"}
                continue
            g1fx_inventory[key] = {
                "size": len(blob),
                "declared_size": inv.declared_size,
                "field16": inv.field16,
                "field20": inv.field20,
                "sections": [asdict(section) for section in inv.sections],
            }
        g1em = next((blob for _name, blob, kind in members if kind == "g1em"), None)
        if g1em is None:
            skipped += 1
            continue
        prefix = pefc_path.stem
        out_path = args.out / f"{prefix}.glb"
        stats = export_g1em_to_glb(g1em, out_path)
        exported += 1
        geometry_ref = f"assets/vfx/geometry/{prefix}.glb"
        index.append(
            {
                "pefc": f"Effect/{prefix}.pefc",
                "file": geometry_ref,
                "submodels": stats["submodels"],
                "meshes": stats["meshes"],
                "bytes": stats["bytes"],
            }
        )
        for entry in by_pefc_path.get(f"Effect/{prefix}.pefc", []):
            entry["geometry"] = geometry_ref
            linked += 1
        print(f"{prefix}: {stats['meshes']} meshes, {stats['bytes']} bytes", flush=True)

    index_path = args.out / "index.json"
    index_path.write_text(
        json.dumps({"format": "mua3-effect-geometry-v1", "geometry": index}, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    curated_path.write_text(
        json.dumps({"format": curated.get("format", "mua3-vfx-curated-v1"), "effects": effects}, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    with gzip.open(ROOT / "assets/vfx/effects.json.gz", "wt", encoding="utf-8", compresslevel=6) as stream:
        json.dump({"format": "mua3-vfx-catalog-v1", "effects": effects}, stream, ensure_ascii=False)
    inventory_path = ROOT / "assets/vfx/g1fx_inventory.json"
    inventory_path.write_text(
        json.dumps(
            {"format": "mua3-g1fx-inventory-v1", "effects": g1fx_inventory},
            indent=2,
            ensure_ascii=False,
        )
        + "\n",
        encoding="utf-8",
    )
    print(
        f"Exportados: {exported} | entradas ligadas: {linked} | PEFC sem G1EM: {skipped} "
        f"| G1FX inventariados: {len(g1fx_inventory)}",
        flush=True,
    )


if __name__ == "__main__":
    main()
