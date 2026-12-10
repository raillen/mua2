#!/usr/bin/env python3
"""Inspect Gust G1M skeletons and resolve G1A/G2A bone IDs to names."""

from __future__ import annotations

import argparse
import importlib
import json
import struct
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any

DEFAULT_TOOLS = Path("_work/mua3-tools/MUA3_Tools/py_source")


@dataclass(frozen=True)
class G1MInspection:
    path: Path
    size: int
    skeleton_count: int
    internal_skeleton_count: int
    joint_count: int
    submesh_count: int
    material_count: int
    texture_reference_count: int
    bone_id_to_name: dict[int, str]


def load_parsers(tools: Path) -> tuple[Any, Any, Any, Any]:
    search_path = sys.__dict__["path"]
    search_path.insert(0, str(tools))
    gust = importlib.import_module("CLI.lib.lib_gust")
    g1m = importlib.import_module("CLI.lib.lib_g1m")
    oid = importlib.import_module("CLI.lib.lib_oid")
    gust.setEndianMagic(b"_M1G")
    return gust, g1m, oid, struct


def inspect_g1m(path: Path, tools: Path = DEFAULT_TOOLS, oid_data: bytes | None = None) -> G1MInspection:
    """Read skeleton/geometry counts without exporting the model."""
    gust, g1m, oid_module, _ = load_parsers(tools)
    data = path.read_bytes()
    if len(data) < 24 or data[:4] != b"_M1G":
        raise ValueError(f"Não é G1M little-endian: {path}")
    header = g1m.G1MHeader(*struct.unpack_from("<3I", data, 12))
    pos = header.firstChunkOffset
    skeletons: list[Any] = []
    geometries: list[Any] = []
    for _ in range(header.chunkCount):
        if pos + 12 > len(data):
            raise ValueError(f"Cabeçalho de chunk truncado: {path}")
        chunk = g1m.GResourceHeader(*struct.unpack_from("<4s2I", data, pos))
        magic = gust.GUST_MAGICS.get(chunk.magic)
        if magic == "G1MS":
            skeletons.append(g1m.G1MS(data, pos, chunk.chunkVersion))
        elif magic == "G1MG":
            geometries.append(g1m.G1MG(*struct.unpack_from(f"<4s2I{g1m.G1MG_HEADER_STRUCT.format}", data, pos), data, pos))
        pos += chunk.chunkSize
    if not skeletons:
        raise ValueError(f"G1M sem esqueleto: {path}")

    if oid_data:
        oid_module.GLOBAL2OID.clear()
        oid_module.OID(oid_data)

    skeleton = next((item for item in skeletons if item.bIsInternal), skeletons[0])
    bone_names: dict[int, str] = {}
    for local_index in range(skeleton.header.jointCount):
        global_id = skeleton.localIDToGlobalID.get(local_index)
        if global_id is None:
            continue
        name = oid_module.GLOBAL2OID.get(global_id, f"bone_{global_id}")
        bone_names[global_id] = name

    geometry = geometries[-1] if geometries else None
    return G1MInspection(
        path=path,
        size=path.stat().st_size,
        skeleton_count=len(skeletons),
        internal_skeleton_count=sum(1 for item in skeletons if item.bIsInternal),
        joint_count=skeleton.header.jointCount,
        submesh_count=len(geometry.submeshes) if geometry else 0,
        material_count=len(geometry.materials) if geometry else 0,
        texture_reference_count=sum(len(material.g1mgTextures) for material in geometry.materials) if geometry else 0,
        bone_id_to_name=bone_names,
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("g1m", type=Path)
    parser.add_argument("--tools", type=Path, default=DEFAULT_TOOLS)
    parser.add_argument("--oid", type=Path)
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    result = inspect_g1m(args.g1m, args.tools, args.oid.read_bytes() if args.oid else None)
    payload = {
        "path": str(result.path),
        "size": result.size,
        "skeleton_count": result.skeleton_count,
        "internal_skeleton_count": result.internal_skeleton_count,
        "joint_count": result.joint_count,
        "submesh_count": result.submesh_count,
        "material_count": result.material_count,
        "texture_reference_count": result.texture_reference_count,
        "bones": result.bone_id_to_name,
    }
    text = json.dumps(payload, indent=2, ensure_ascii=False) + "\n"
    if args.out:
        args.out.write_text(text, encoding="utf-8")
    else:
        print(text, end="")


if __name__ == "__main__":
    try:
        main()
    except (FileNotFoundError, ValueError, struct.error) as error:
        raise SystemExit(str(error)) from error
