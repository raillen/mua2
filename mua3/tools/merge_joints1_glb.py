#!/usr/bin/env python3
"""Aplica o merge de JOINTS_1/WEIGHTS_1 nos GLBs já exportados.

O exporter (`gust_model.py`) mescla as influências da segunda camada de skin
às da primeira e mantém as 4 maiores. Este script re-exporta apenas a
geometria (sem texturas) para um GLB temporário e copia os buffers de
`JOINTS_0`/`WEIGHTS_0` para o GLB existente, byte a byte, sem alterar o JSON
(portanto sem perder texturas, materiais ou hierarquia de nós).

A correspondência é validada por malha/primitiva: contagem de vértices,
tipo e componentType dos acessores precisam bater exatamente; qualquer
divergência aborta aquele GLB (nada é escrito parcialmente).
"""

from __future__ import annotations

import argparse
import json
import struct
import tempfile
from pathlib import Path
from typing import Any

from build_spiderman import ROOT, choose_model_bundle, choose_oid, load_inventory
from gust_bones import inspect_g1m
from gust_model import export_g1m_bundle_to_glb, export_g1m_to_glb

COSTUMES = ("COS02", "COS03", "COS04", "COS05", "COS06")
DEFAULT_TOOLS = Path("_work/mua3-tools/MUA3_Tools/py_source")
GLB_MAGIC = 0x46546C67
CHUNK_JSON = 0x4E4F534A
CHUNK_BIN = 0x004E4942
_COMPONENT_SIZES = {5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4}
_TYPE_COMPONENTS = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}


def parse_glb(path: Path) -> tuple[bytes, dict[str, Any], int]:
    """(bytes do arquivo, JSON, offset do chunk BIN dentro do arquivo)."""
    data = path.read_bytes()
    magic, version, length = struct.unpack_from("<III", data, 0)
    if magic != GLB_MAGIC or version != 2 or length != len(data):
        raise ValueError(f"GLB inválido: {path}")
    offset = 12
    document: dict[str, Any] | None = None
    bin_offset = -1
    while offset < length:
        chunk_length, chunk_type = struct.unpack_from("<II", data, offset)
        if chunk_type == CHUNK_JSON:
            document = json.loads(data[offset + 8 : offset + 8 + chunk_length])
        elif chunk_type == CHUNK_BIN:
            bin_offset = offset + 8
        offset += 8 + chunk_length
    if document is None or bin_offset < 0:
        raise ValueError(f"GLB sem JSON ou BIN: {path}")
    return data, document, bin_offset


def accessor_span(
    document: dict[str, Any], accessor_index: int
) -> tuple[int, int, dict[str, Any]]:
    """(offset relativo ao BIN, tamanho em bytes, acessor) de um acessor."""
    accessor = document["accessors"][accessor_index]
    view = document["bufferViews"][accessor["bufferView"]]
    element = _COMPONENT_SIZES[accessor["componentType"]] * _TYPE_COMPONENTS[accessor["type"]]
    start = int(view.get("byteOffset", 0)) + int(accessor.get("byteOffset", 0))
    return start, int(accessor["count"]) * element, accessor


def splice(old_path: Path, new_path: Path) -> int:
    """Copia JOINTS_0/WEIGHTS_0 do GLB novo para o antigo; retorna bytes."""
    old_data, old_doc, old_bin = parse_glb(old_path)
    new_data, new_doc, new_bin = parse_glb(new_path)
    old_meshes = old_doc.get("meshes", [])
    new_meshes = new_doc.get("meshes", [])
    if len(old_meshes) != len(new_meshes):
        raise ValueError(f"{old_path.name}: malhas {len(old_meshes)} != {len(new_meshes)}")
    buffer = bytearray(old_data)
    copied = 0
    for mesh_index, (old_mesh, new_mesh) in enumerate(zip(old_meshes, new_meshes)):
        old_prims = old_mesh.get("primitives", [])
        new_prims = new_mesh.get("primitives", [])
        if len(old_prims) != len(new_prims):
            raise ValueError(
                f"{old_path.name}: malha {mesh_index} primitivas "
                f"{len(old_prims)} != {len(new_prims)}"
            )
        for prim_index, (old_prim, new_prim) in enumerate(zip(old_prims, new_prims)):
            old_attrs = old_prim.get("attributes", {})
            new_attrs = new_prim.get("attributes", {})
            old_pos = old_attrs.get("POSITION")
            new_pos = new_attrs.get("POSITION")
            if old_pos is not None and new_pos is not None:
                old_count = old_doc["accessors"][old_pos]["count"]
                new_count = new_doc["accessors"][new_pos]["count"]
                if old_count != new_count:
                    raise ValueError(
                        f"{old_path.name}: malha {mesh_index} primitiva "
                        f"{prim_index} vértices {old_count} != {new_count}"
                    )
            for key in ("JOINTS_0", "WEIGHTS_0"):
                if key not in old_attrs and key not in new_attrs:
                    continue
                if key not in old_attrs or key not in new_attrs:
                    raise ValueError(
                        f"{old_path.name}: malha {mesh_index} primitiva "
                        f"{prim_index} {key} ausente de um dos lados"
                    )
                old_start, old_size, old_acc = accessor_span(old_doc, old_attrs[key])
                new_start, new_size, new_acc = accessor_span(new_doc, new_attrs[key])
                if old_size != new_size or any(
                    old_acc[field] != new_acc[field]
                    for field in ("count", "componentType", "type")
                ):
                    raise ValueError(
                        f"{old_path.name}: malha {mesh_index} primitiva "
                        f"{prim_index} {key} incompatível"
                    )
                buffer[old_bin + old_start : old_bin + old_start + old_size] = (
                    new_data[new_bin + new_start : new_bin + new_start + new_size]
                )
                copied += old_size
    old_path.write_bytes(bytes(buffer))
    return copied


def export_temp(
    model: Any, geometries: list[Any], info: Any, tools: Path, out: Path
) -> None:
    """Re-exporta só a geometria (sem texturas) com o merge da camada 1."""
    if geometries:
        export_g1m_bundle_to_glb(
            model.path,
            [asset.path for asset in geometries],
            None,
            out,
            info.bone_id_to_name,
        )
    else:
        export_g1m_to_glb(model.path, None, out, info.bone_id_to_name)


def merge_one(
    character_id: str,
    costume: str | None,
    tools: Path,
    tmp_dir: Path,
) -> str | None:
    """Aplica o merge em um GLB (base ou traje). Retorna linha de status."""
    inventory = ROOT / f"decompiled/{character_id}/inventory.json"
    if not inventory.is_file():
        return None
    assets = load_inventory(inventory)
    if costume is None:
        glb = ROOT / f"assets/models/{character_id}.glb"
        candidates = assets
    else:
        glb = ROOT / f"assets/models/{character_id}_{costume.lower()}.glb"
        candidates = [a for a in assets if a.kind == "g1m" and costume in a.source]
        if not candidates:
            return None
    if not glb.is_file() or not candidates:
        return None
    model, geometries, info = choose_model_bundle(candidates, tools)
    oid = choose_oid(assets, model)
    if oid:
        info = inspect_g1m(model.path, tools, oid.read_bytes())
    if costume is not None:
        total = sum(asset.size for asset in geometries)
        if info.joint_count <= 1 or total < 50_000:
            return None
    tmp = tmp_dir / f"{glb.stem}.glb"
    export_temp(model, geometries, info, tools, tmp)
    try:
        copied = splice(glb, tmp)
    finally:
        tmp.unlink(missing_ok=True)
    return f"{glb.stem}: {copied} bytes de skin atualizados"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--only", default="", help="IDs separados por vírgula (padrão: todos)")
    parser.add_argument("--variants", action="store_true", help="Inclui trajes COS02–COS06")
    parser.add_argument("--tools", type=Path, default=DEFAULT_TOOLS)
    args = parser.parse_args()

    only = {item.strip() for item in args.only.split(",") if item.strip()}
    character_ids = sorted(
        path.parent.name for path in (ROOT / "decompiled").glob("*/inventory.json")
    )
    merged = 0
    skipped = 0
    with tempfile.TemporaryDirectory(prefix="joints1-") as tmp:
        tmp_dir = Path(tmp)
        for character_id in character_ids:
            if only and character_id not in only:
                continue
            entries: list[tuple[str, str | None]] = [(character_id, None)]
            if args.variants:
                entries += [(character_id, costume) for costume in COSTUMES]
            for char_id, costume in entries:
                try:
                    line = merge_one(char_id, costume, args.tools, tmp_dir)
                except (OSError, ValueError, IndexError, KeyError, struct.error) as error:
                    skipped += 1
                    print(f"{char_id} {costume or 'base'}: IGNORADO ({error})", flush=True)
                    continue
                if line:
                    merged += 1
                    print(line, flush=True)
    print(f"GLBs atualizados: {merged}; ignorados: {skipped}", flush=True)


if __name__ == "__main__":
    main()
