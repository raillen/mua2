#!/usr/bin/env python3
"""Exporta trajes variantes (COS02–COS06) já inventariados por personagem.

Reutiliza o bundle base de cada personagem: para cada token de traje com
geometria real no inventário, exporta um GLB próprio (mesmo esqueleto,
texturas do traje), gera a miniatura e registra a entrada em
`assets/models/models.json`, ligando as animações do personagem base.
Stubs do ROM base (disco de 10 cm, geometria minúscula) são ignorados.
"""

from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
from typing import Any

from build_spiderman import (
    ROOT,
    choose_model_bundle,
    choose_oid,
    choose_textures,
    load_inventory,
    render_thumbnail,
    write_json,
)
from gust_bones import inspect_g1m
from gust_model import export_g1m_bundle_to_glb, export_g1m_to_glb

COSTUMES = ("COS02", "COS03", "COS04", "COS05", "COS06")
DEFAULT_TOOLS = Path("_work/mua3-tools/MUA3_Tools/py_source")


def _glb_stats(path: Path) -> tuple[int, int, int]:
    """(vértices, triângulos, imagens) lidos do JSON de um GLB existente."""
    data = path.read_bytes()
    if len(data) < 20 or data[:4] != b"glTF":
        return 0, 0, 0
    json_length = int.from_bytes(data[12:16], "little")
    document = json.loads(data[20 : 20 + json_length])
    verts = 0
    tris = 0
    for mesh in document.get("meshes", []):
        for primitive in mesh.get("primitives", []):
            attributes = primitive.get("attributes", {})
            if "POSITION" in attributes:
                verts += int(document["accessors"][attributes["POSITION"]]["count"])
            if "indices" in primitive:
                tris += int(document["accessors"][primitive["indices"]]["count"]) // 3
    return verts, tris, len(document.get("images", []))


def read_json(path: Path, default: dict[str, Any]) -> dict[str, Any]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default
    return data if isinstance(data, dict) else default


def build_variant(
    character_id: str,
    costume: str,
    inventory: Path,
    tools: Path,
    no_thumbnail: bool,
    force: bool,
) -> dict[str, Any] | None:
    assets = load_inventory(inventory)
    costume_assets = [a for a in assets if a.kind == "g1m" and costume in a.source]
    if not costume_assets:
        return None
    model, geometries, info = choose_model_bundle(costume_assets, tools)
    total_geometry_bytes = sum(a.size for a in geometries)
    if info.joint_count <= 1 or total_geometry_bytes < 50_000:
        print(f"{character_id} {costume}: stub ignorado ({total_geometry_bytes} bytes)", flush=True)
        return None
    oid = choose_oid(assets, model)
    if oid:
        info = inspect_g1m(model.path, tools, oid.read_bytes())
    texture_dir = choose_textures(assets, model)
    variant_id = f"{character_id}_{costume.lower()}"
    out_glb = ROOT / f"assets/models/{variant_id}.glb"
    texture_count = (
        sum(1 for p in texture_dir.iterdir() if p.suffix.lower() == ".dds")
        if texture_dir
        else 0
    )
    if out_glb.exists() and not force:
        print(f"{variant_id}: GLB já existe, registrando catálogo", flush=True)
        verts, tris, images = _glb_stats(out_glb)
        version = hashlib.sha256(out_glb.read_bytes()).hexdigest()[:8]
        thumb = ROOT / f"assets/models/thumbs/{variant_id}.png"
        return {
            "id": variant_id,
            "name": model.source.split("/")[-1],
            "costume": costume,
            "file": f"assets/models/{variant_id}.glb?v={version}",
            "source": model.source,
            "geometry_sources": [a.source for a in geometries],
            "textures": texture_count,
            "verts": verts,
            "tris": tris,
            "bones": info.joint_count,
            "accent": "#8b95a1",
            "thumb": thumb.relative_to(ROOT).as_posix() if thumb.exists() else None,
            "_character": character_id,
            "_images": images,
        }
    if geometries:
        stats = export_g1m_bundle_to_glb(
            model.path, [a.path for a in geometries], texture_dir, out_glb, info.bone_id_to_name
        )
    else:
        stats = export_g1m_to_glb(model.path, texture_dir, out_glb, info.bone_id_to_name)
    _skipped = int(stats.get("skipped_submeshes", 0))
    _warnings = [str(w) for w in stats.get("warnings", [])]
    _invalid_skips = [w for w in _warnings if "caixa do esqueleto" in w]
    if stats["meshes"] == 0 or (_skipped and len(_invalid_skips) != _skipped):
        raise ValueError(f"Exportação incompleta de {variant_id}: {stats}")
    if _skipped:
        print(
            f"Aviso: {_skipped} submesh(es) inválida(s) fora da caixa do "
            f"esqueleto omitida(s) em {variant_id}",
            flush=True,
        )
    thumb = ROOT / f"assets/models/thumbs/{variant_id}.png"
    if not no_thumbnail:
        render_thumbnail(out_glb, thumb)
    version = hashlib.sha256(out_glb.read_bytes()).hexdigest()[:8]
    print(
        f"{variant_id}: {stats['triangles']} tris, {stats['images']} imagens embutidas",
        flush=True,
    )
    return {
        "id": variant_id,
        "name": model.source.split("/")[-1],
        "costume": costume,
        "file": f"assets/models/{variant_id}.glb?v={version}",
        "source": model.source,
        "geometry_sources": [a.source for a in geometries],
        "textures": texture_count,
        "verts": stats.get("vertices", 0),
        "tris": stats.get("triangles", 0),
        "bones": stats.get("joints", info.joint_count),
        "accent": "#8b95a1",
        "thumb": thumb.relative_to(ROOT).as_posix() if thumb.exists() else None,
        "_character": character_id,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--only", default="", help="IDs separados por vírgula (padrão: todos)")
    parser.add_argument("--tools", type=Path, default=DEFAULT_TOOLS)
    parser.add_argument("--no-thumbnail", action="store_true")
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args()

    only = {item.strip() for item in args.only.split(",") if item.strip()}
    models_path = ROOT / "assets/models/models.json"
    catalog = read_json(models_path, {"models": []})
    base_names = {
        str(entry["id"]): str(entry.get("name", entry["id"]))
        for entry in catalog.get("models", [])
        if isinstance(entry, dict) and entry.get("costume") == "Base"
    }
    existing_ids = {
        str(entry["id"]) for entry in catalog.get("models", []) if isinstance(entry, dict)
    }
    new_entries: list[dict[str, Any]] = []
    character_ids = sorted(base_names)
    for character_id in character_ids:
        if only and character_id not in only:
            continue
        inventory = ROOT / f"decompiled/{character_id}/inventory.json"
        if not inventory.is_file():
            print(f"{character_id}: sem inventário, ignorando", flush=True)
            continue
        for costume in COSTUMES:
            variant_id = f"{character_id}_{costume.lower()}"
            if variant_id in existing_ids and not args.force:
                continue
            try:
                entry = build_variant(
                    character_id, costume, inventory, args.tools, args.no_thumbnail, args.force
                )
            except (ValueError, FileNotFoundError, OSError) as error:
                print(f"{character_id} {costume}: ignorado ({error})", flush=True)
                continue
            if entry is None:
                continue
            entry["name"] = base_names[character_id]
            new_entries.append(entry)

    if new_entries:
        kept = [
            entry
            for entry in catalog.get("models", [])
            if isinstance(entry, dict) and entry.get("id") not in {e["id"] for e in new_entries}
        ]
        for entry in new_entries:
            entry.pop("_character", None)
            entry.pop("_images", None)
        catalog["models"] = [*kept, *new_entries]
        write_json(models_path, catalog)
        index_path = ROOT / "assets/animations/index.json"
        index = read_json(index_path, {})
        for entry in new_entries:
            character = entry["id"].rsplit("_cos", 1)[0]
            index[entry["id"]] = str(index.get(character, f"{character}.json.gz"))
        write_json(index_path, index)
        action_path = ROOT / "assets/vfx/action_map.json"
        action_map = read_json(action_path, {})
        characters = action_map.get("characters", {})
        if isinstance(characters, dict):
            for entry in new_entries:
                character = entry["id"].rsplit("_cos", 1)[0]
                record = characters.setdefault(
                    character, {"representativeModel": character, "modelIds": [], "clipCount": 0}
                )
                model_ids = record.setdefault("modelIds", [])
                if entry["id"] not in model_ids:
                    model_ids.append(entry["id"])
            write_json(action_path, action_map)
    print(f"Variantes novas: {len(new_entries)}", flush=True)


if __name__ == "__main__":
    main()
