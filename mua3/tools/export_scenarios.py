#!/usr/bin/env python3
"""Exporta cenários (``STAGE/ST###/ST###_NN.pg1m.ZL_``) para GLBs do viewer.

O ``.pg1m`` é um pacote ``MDLRESPK`` validado byte a byte em todos os 171
arquivos do RomFS:

- header 48 B: magic ``MDLRESPK``, versão ``00000101``, headerSize=48,
  tamanho total, memberCount (duplicado em @20/@24), zeros;
- tabela de ``memberCount`` offsets u32 a partir de 48;
- membros ``G1M_PACK`` (header PEFC-like: count=2) contendo um único
  ``_M1G`` pequeno-endian a partir de um deslocamento interno.

Cada membro é uma peça de cenário com posições já em espaço de mundo
(centímetros, mesma convenção do G1M de personagem). O `.g1t.ZL_` irmão
(``ST###_NN``) fornece as texturas, no mesmo esquema dos modelos.

Saída: ``assets/scenery/ST###_NN.glb`` + miniatura + entrada em
``assets/scenery/scenery.json`` (o catálogo que o viewer já consome).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import struct
import tempfile
from pathlib import Path
from typing import Any

from build_spiderman import render_thumbnail
from gust_model import _export_static_geometries
from unpack_spiderman import decompress_zl, load_gust_helpers

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_TOOLS = Path("_work/mua3-tools/MUA3_Tools/py_source")


def split_mdlrespk(data: bytes) -> list[bytes]:
    """Divide um pacote MDLRESPK nos seus membros G1M_PACK crus."""
    if len(data) < 48 or data[:8] != b"MDLRESPK":
        raise ValueError("Pacote MDLRESPK inválido: magic")
    header_size, total_size, count_a, count_b = struct.unpack_from("<4I", data, 12)
    if count_a == 1 and count_b == 0 and total_size == len(data):
        # Stub vazio (ex.: ST010_01, 128 B): pacote válido sem membros.
        return []
    if header_size != 48 or total_size != len(data) or count_a != count_b:
        raise ValueError("Pacote MDLRESPK inválido: cabeçalho")
    table_end = 48 + count_a * 4
    if table_end > len(data):
        raise ValueError("Tabela de membros MDLRESPK fora do arquivo")
    offsets = [struct.unpack_from("<I", data, 48 + i * 4)[0] for i in range(count_a)]
    if any(offset < table_end or offset >= len(data) for offset in offsets):
        raise ValueError("Offset de membro MDLRESPK fora do arquivo")
    if offsets != sorted(offsets) or len(set(offsets)) != len(offsets):
        raise ValueError("Offsets MDLRESPK fora de ordem ou duplicados")
    members: list[bytes] = []
    for index, offset in enumerate(offsets):
        end = offsets[index + 1] if index + 1 < len(offsets) else len(data)
        member = data[offset:end]
        if member[:8] != b"G1M_PACK":
            raise ValueError(f"Membro MDLRESPK {index} sem magic G1M_PACK")
        members.append(member)
    return members


def extract_g1m(member: bytes) -> bytes:
    """Recorta o ``_M1G`` de um membro G1M_PACK (único por membro)."""
    index = member.find(b"_M1G")
    if index < 0:
        raise ValueError("Membro G1M_PACK sem _M1G")
    return member[index:]


def _glb_stats(path: Path) -> tuple[int, int, int]:
    data = path.read_bytes()
    if len(data) < 20 or data[:4] != b"glTF":
        return 0, 0, 0
    json_length = int.from_bytes(data[12:16], "little")
    document = json.loads(data[20 : 20 + json_length])
    verts = tris = 0
    for mesh in document.get("meshes", []):
        for primitive in mesh.get("primitives", []):
            attributes = primitive.get("attributes", {})
            if "POSITION" in attributes:
                verts += int(document["accessors"][attributes["POSITION"]]["count"])
            if "indices" in primitive:
                tris += int(document["accessors"][primitive["indices"]]["count"]) // 3
    return verts, tris, len(document.get("images", []))


def export_scenario(
    stage_dir: Path,
    stem: str,
    extract_textures: Any,
    no_thumbnail: bool,
    force: bool,
) -> dict[str, Any] | None:
    """Exporta um chunk ``ST###_NN`` (todos os membros unidos num GLB)."""
    pg1m_path = stage_dir / f"{stem}.pg1m.ZL_"
    g1t_path = stage_dir / f"{stem}.g1t.ZL_"
    if not pg1m_path.is_file():
        return None
    members = split_mdlrespk(decompress_zl(pg1m_path.read_bytes()))
    geometries: list[bytes] = []
    for member in members:
        try:
            geometries.append(extract_g1m(member))
        except ValueError:
            continue
    if not geometries:
        return None
    scenario_id = stem.lower()
    out_glb = ROOT / f"assets/scenery/{scenario_id}.glb"
    thumb = ROOT / f"assets/scenery/thumbs/{scenario_id}.png"

    if out_glb.exists() and not force:
        verts, tris, images = _glb_stats(out_glb)
        version = hashlib.sha256(out_glb.read_bytes()).hexdigest()[:8]
    else:
        with tempfile.TemporaryDirectory(prefix="stage-") as tmp:
            tmp_dir = Path(tmp)
            texture_dir: Path | None = None
            if g1t_path.is_file():
                texture_dir = tmp_dir / "textures"
                extract_textures(
                    decompress_zl(g1t_path.read_bytes()), texture_dir, False
                )
            stats = _export_static_geometries(geometries, texture_dir, out_glb)
            if stats["meshes"] == 0:
                raise ValueError(f"Exportação vazia de {stem}: {stats}")
        if not no_thumbnail:
            render_thumbnail(out_glb, thumb)
        verts = int(stats.get("vertices", 0))
        tris = int(stats.get("triangles", 0))
        images = int(stats.get("images", 0))
        version = hashlib.sha256(out_glb.read_bytes()).hexdigest()[:8]
        skipped = int(stats.get("skipped_submeshes", 0))
        print(
            f"{scenario_id}: {tris} tris, {images} imagens, "
            f"{len(geometries)} membros, {skipped} submeshes omitidas",
            flush=True,
        )
    return {
        "id": scenario_id,
        "name": stem,
        "kind": "stage",
        "category": stage_dir.name.lower(),
        "file": f"assets/scenery/{scenario_id}.glb?v={version}",
        "source": f"STAGE/{stage_dir.name}/{stem}.pg1m.ZL_",
        "members": len(geometries),
        "verts": verts,
        "tris": tris,
        "thumb": thumb.relative_to(ROOT).as_posix() if thumb.exists() else None,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--romfs",
        type=Path,
        default=Path("_work/mua3/romfs"),
        help="RomFS com STAGE/ extraído",
    )
    parser.add_argument(
        "--only",
        default="",
        help="Stems separados por vírgula (padrão: todos, ex.: ST050_00)",
    )
    parser.add_argument("--tools", type=Path, default=DEFAULT_TOOLS)
    parser.add_argument("--no-thumbnail", action="store_true")
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args()

    _, _, extract_textures = load_gust_helpers(args.tools)
    only = {item.strip().upper() for item in args.only.split(",") if item.strip()}
    stage_root = args.romfs / "STAGE"
    pg1m_files = sorted(stage_root.glob("*/*.pg1m.ZL_"))
    entries: list[dict[str, Any]] = []
    for pg1m_path in pg1m_files:
        stem = pg1m_path.name[: -len(".pg1m.ZL_")]
        if only and stem.upper() not in only:
            continue
        try:
            entry = export_scenario(
                pg1m_path.parent,
                stem,
                extract_textures,
                args.no_thumbnail,
                args.force,
            )
        except (OSError, ValueError) as error:
            print(f"{stem}: IGNORADO ({error})", flush=True)
            continue
        if entry is not None:
            entries.append(entry)
    catalog_path = ROOT / "assets/scenery/scenery.json"
    catalog_path.parent.mkdir(parents=True, exist_ok=True)
    # Mescla com o catálogo existente: lotes parciais (--only) não podem
    # apagar entradas exportadas antes (aconteceu com ST050_00).
    existing: dict[str, Any] = {}
    if catalog_path.is_file():
        try:
            raw = json.loads(catalog_path.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                for item in raw.get("models", []):
                    if isinstance(item, dict) and item.get("id"):
                        existing[str(item["id"])] = item
        except (OSError, ValueError):
            existing = {}
    for entry in entries:
        existing[str(entry["id"])] = entry
    merged = [existing[key] for key in sorted(existing)]
    catalog_path.write_text(
        json.dumps({"models": merged}, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    print(f"Cenários exportados: {len(entries)} | catálogo total: {len(merged)}", flush=True)


if __name__ == "__main__":
    main()
