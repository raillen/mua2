#!/usr/bin/env python3
"""Copy and unpack Spider-Man candidate assets from a MUA3 RomFS.

The script selects files by explicit path/name keywords, decompresses the
Koei Tecmo ZL_ wrapper, splits BIN offset tables and extracts G1T textures.
Raw sources and generated files stay under mua3/decompiled/spiderman/.
"""

from __future__ import annotations

import argparse
import hashlib
import importlib
import json
import shutil
import struct
import sys
import zlib
from collections import Counter
from dataclasses import dataclass
from pathlib import Path
from typing import Any

DEFAULT_TOOLS = Path("_work/mua3-tools/MUA3_Tools/py_source")
DEFAULT_QUERIES = ("spiderman", "spider_man", "spider-man", "/spider/", "spidy", "webswing", "web_swing", "webbing", "thwip")
MAX_DECOMPRESSED = 1024 * 1024 * 1024


@dataclass(frozen=True)
class AssetRecord:
    source: str
    output: str
    kind: str
    size: int
    sha256: str


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def matches_query(relative: Path, queries: tuple[str, ...]) -> bool:
    text = relative.as_posix().lower()
    name = relative.name.lower()
    if "webview" in name or name.endswith((".webm", ".webp")):
        return False
    if any(excluded in text for excluded in ("spidergwen", "spider_gwen", "spider-gwen", "milesmorales", "miles_morales", "miles-morales")):
        return False
    return any(query in text for query in queries)


def decompress_zl(data: bytes) -> bytes:
    """Decode the v1 chunked zlib wrapper used by MUA3 .ZL_ files."""
    if len(data) < 8:
        raise ValueError("Container ZL_ muito curto")
    expected, = struct.unpack_from("<I", data, 0)
    if expected > MAX_DECOMPRESSED:
        raise ValueError(f"Container ZL_ excede o limite: {expected} bytes")
    output = bytearray()
    offset = 4
    while len(output) < expected:
        if offset + 4 > len(data):
            raise ValueError("Tabela de chunks ZL_ truncada")
        compressed_size, = struct.unpack_from("<I", data, offset)
        offset += 4
        if compressed_size == 0 or offset + compressed_size > len(data):
            raise ValueError("Chunk ZL_ inválido")
        output.extend(zlib.decompress(data[offset:offset + compressed_size]))
        offset += compressed_size
        if len(output) > expected:
            raise ValueError("Saída ZL_ maior que o cabeçalho")
    if len(output) != expected:
        raise ValueError("Tamanho ZL_ divergente")
    return bytes(output)


def split_bin(data: bytes) -> list[tuple[int, bytes]]:
    """Split a MUA3 BIN offset table, preserving original slot indexes."""
    if len(data) < 4:
        raise ValueError("BIN muito curto")
    count, = struct.unpack_from("<I", data, 0)
    if count == 0 or count > 1_000_000 or 4 + count * 4 > len(data):
        raise ValueError(f"Tabela BIN inválida: {count} entradas")
    offsets = struct.unpack_from(f"<{count}I", data, 4)
    files: list[tuple[int, bytes]] = []
    for index, offset in enumerate(offsets):
        if offset == 0:
            continue
        if offset >= len(data):
            raise ValueError(f"Offset BIN fora do arquivo: {offset}")
        end = len(data)
        for candidate in offsets[index + 1:]:
            if candidate:
                end = candidate
                break
        if end < offset:
            raise ValueError("Offsets BIN fora de ordem")
        files.append((index, data[offset:end]))
    return files


def _pefc_table(data: bytes, base: int, count: int) -> list[tuple[int, int]]:
    """Lê offsets/tamanhos da tabela do PEFC (e do G1E_PACK interno)."""
    table_offset, = struct.unpack_from("<I", data, base + 32)
    table_start = base + table_offset
    if count <= 0 or count > 1_000_000 or table_start + 16 + count * 8 > len(data):
        raise ValueError(f"Tabela PEFC inválida: {count} entradas")
    offsets = [
        struct.unpack_from("<I", data, table_start + index * 4)[0]
        for index in range(count)
    ]
    # A tabela guarda offsets e depois tamanhos (com um respiro de 4 bytes
    # no PEFC de topo); tamanhos inválidos caem para as diferenças.
    size_start = table_start + count * 4
    if size_start + 4 <= len(data) and struct.unpack_from("<I", data, size_start)[0] == 0:
        size_start += 4
    pairs: list[tuple[int, int]] = []
    for index, offset in enumerate(offsets):
        size = 0
        if size_start + index * 4 + 4 <= len(data):
            size, = struct.unpack_from("<I", data, size_start + index * 4)
        end = offsets[index + 1] if index + 1 < count else len(data) - base
        if size <= 0 or size > end - offset:
            size = end - offset
        pairs.append((offset, size))
    return pairs


def split_pefc(data: bytes) -> list[tuple[str, bytes, str]]:
    """Divide um pacote PEFC em membros (G1EM/G1T) e sub-efeitos G1FX.

    Retorna (sufixo de saída, bytes, kind): `.g1em`, `.g1t` e um `.g1fx`
    por efeito do G1E_PACK interno. Levanta ValueError se o pacote não
    fechar (offsets fora do arquivo ou tamanhos divergentes).
    """
    if len(data) < 48 or data[:8] != b"EFFRESPK":
        raise ValueError("Pacote PEFC inválido")
    count, = struct.unpack_from("<I", data, 20)
    members: list[tuple[str, bytes, str]] = []
    for index, (offset, size) in enumerate(_pefc_table(data, 0, count)):
        if offset < 0 or size < 0 or offset + size > len(data):
            raise ValueError(f"Membro PEFC fora do arquivo: índice {index}")
        member = data[offset : offset + size]
        magic = member[:4]
        if magic == b"ME1G":
            members.append((f"{index:04d}.g1em", member, "g1em"))
        elif magic == b"GT1G":
            members.append((f"{index:04d}.g1t", member, "g1t"))
        elif member[:8] == b"G1E_PACK":
            fx_count, = struct.unpack_from("<I", member, 20)
            for fx_index, (fx_offset, fx_size) in enumerate(_pefc_table(member, 0, fx_count)):
                if fx_offset + fx_size > len(member) or member[fx_offset : fx_offset + 4] != b"XF1G":
                    raise ValueError(f"Sub-efeito PEFC inválido: índice {fx_index}")
                members.append(
                    (f"{index:04d}_{fx_index:02d}.g1fx", member[fx_offset : fx_offset + fx_size], "g1fx")
                )
        else:
            members.append((f"{index:04d}.bin", member, "raw-member"))
    return members


def load_gust_helpers(tools: Path) -> tuple[Any, Any, Any]:
    """Import only the audited format helpers, never the CLI entry points."""
    search_path = sys.__dict__["path"]
    search_path.insert(0, str(tools))
    gust = importlib.import_module("CLI.lib.lib_gust")
    textures = importlib.import_module("CLI.lib.lib_g1t")
    return gust.getFileExtension, gust.setEndianMagic, textures.g1t_to_dds


def safe_output(root: Path, relative: Path) -> Path:
    candidate = (root / relative).resolve()
    if candidate != root.resolve() and root.resolve() not in candidate.parents:
        raise ValueError(f"Caminho de saída inseguro: {relative}")
    return candidate


def unpack_candidate(
    source: Path,
    relative: Path,
    raw_root: Path,
    unpacked_root: Path,
    get_extension: Any,
    set_endian: Any,
    extract_textures: Any,
    force: bool,
) -> list[AssetRecord]:
    records: list[AssetRecord] = []
    raw_output = safe_output(raw_root, relative)
    raw_output.parent.mkdir(parents=True, exist_ok=True)
    if force or not raw_output.exists():
        shutil.copyfile(source, raw_output)
    records.append(AssetRecord(relative.as_posix(), raw_output.relative_to(raw_root.parent.resolve()).as_posix(), "raw", raw_output.stat().st_size, sha256_file(raw_output)))

    lower_name = source.name.lower()
    direct_suffixes = (".g1m", ".g1t", ".g1a", ".g2a", ".g1fx", ".g1em", ".gepk", ".pefc", ".gapk", ".oid")
    if lower_name.endswith("oid.bin"):
        output_relative = Path(relative).parent / "unpacked" / relative.name
        output = safe_output(unpacked_root, output_relative)
        output.parent.mkdir(parents=True, exist_ok=True)
        if force or not output.exists():
            shutil.copyfile(source, output)
        records.append(AssetRecord(relative.as_posix(), output.relative_to(unpacked_root.parent.resolve()).as_posix(), "oid", output.stat().st_size, sha256_file(output)))
        return records
    if lower_name.endswith(".pefc"):
        data = source.read_bytes()
        stem = Path(relative.name).stem
        whole = safe_output(unpacked_root, Path(relative).parent / "unpacked" / relative.name)
        whole.parent.mkdir(parents=True, exist_ok=True)
        if force or not whole.exists():
            whole.write_bytes(data)
        records.append(AssetRecord(relative.as_posix(), whole.relative_to(unpacked_root.parent.resolve()).as_posix(), "pefc", whole.stat().st_size, sha256_file(whole)))
        for suffix, member, kind in split_pefc(data):
            member_name = f"{stem}__{suffix}"
            output = safe_output(unpacked_root, Path(relative).parent / "unpacked" / member_name)
            output.parent.mkdir(parents=True, exist_ok=True)
            if kind == "g1t":
                texture_dir = output.with_suffix("")
                if force or not texture_dir.exists():
                    extract_textures(member, texture_dir, False)
                for texture in sorted(texture_dir.glob("*")):
                    if texture.is_file():
                        texture_kind = "texture" if texture.suffix.lower() == ".dds" else "texture-metadata"
                        records.append(AssetRecord(relative.as_posix(), texture.relative_to(unpacked_root.parent.resolve()).as_posix(), texture_kind, texture.stat().st_size, sha256_file(texture)))
            else:
                if force or not output.exists():
                    output.write_bytes(member)
                records.append(AssetRecord(relative.as_posix(), output.relative_to(unpacked_root.parent.resolve()).as_posix(), kind, output.stat().st_size, sha256_file(output)))
        return records
    if lower_name.endswith(direct_suffixes):
        output_relative = Path(relative).parent / "unpacked" / relative.name
        output = safe_output(unpacked_root, output_relative)
        output.parent.mkdir(parents=True, exist_ok=True)
        if force or not output.exists():
            shutil.copyfile(source, output)
        kind = "oid" if lower_name.endswith(".oid") else lower_name.rsplit(".", 1)[-1]
        records.append(AssetRecord(relative.as_posix(), output.relative_to(unpacked_root.parent.resolve()).as_posix(), kind, output.stat().st_size, sha256_file(output)))
        return records
    if lower_name.endswith(".zl_"):
        data = decompress_zl(source.read_bytes())
        base_name = source.name[:-4]
    elif lower_name.endswith(".bin"):
        data = source.read_bytes()
        base_name = source.name
    else:
        return records

    if base_name.lower().endswith("oid.bin"):
        output_relative = Path(relative).parent / "unpacked" / base_name
        output = safe_output(unpacked_root, output_relative)
        output.parent.mkdir(parents=True, exist_ok=True)
        if force or not output.exists():
            output.write_bytes(data)
        records.append(AssetRecord(relative.as_posix(), output.relative_to(unpacked_root.parent.resolve()).as_posix(), "oid", output.stat().st_size, sha256_file(output)))
        return records

    members = split_bin(data) if base_name.lower().endswith(".bin") else [(0, data)]
    for index, member in members:
        extension = set_endian(member[:12].split(b"\0", 1)[0]) or get_extension(member[:12].split(b"\0", 1)[0])
        if extension == ".bin":
            continue
        stem = f"{Path(base_name).stem}__{index:04d}"
        output_relative = Path(relative).parent / "unpacked" / f"{stem}{extension}"
        output = safe_output(unpacked_root, output_relative)
        output.parent.mkdir(parents=True, exist_ok=True)
        if extension == ".g1t":
            texture_dir = output.with_suffix("")
            if force or not texture_dir.exists():
                extract_textures(member, texture_dir, False)
            for texture in sorted(texture_dir.glob("*")):
                if texture.is_file():
                    kind = "texture" if texture.suffix.lower() == ".dds" else "texture-metadata"
                    records.append(AssetRecord(relative.as_posix(), texture.relative_to(unpacked_root.parent.resolve()).as_posix(), kind, texture.stat().st_size, sha256_file(texture)))
        else:
            if force or not output.exists():
                output.write_bytes(member)
            records.append(AssetRecord(relative.as_posix(), output.relative_to(unpacked_root.parent.resolve()).as_posix(), extension.lstrip("."), output.stat().st_size, sha256_file(output)))
    return records


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("romfs", type=Path)
    parser.add_argument("--out", type=Path, default=Path("mua3/decompiled/spiderman"))
    parser.add_argument("--tools", type=Path, default=DEFAULT_TOOLS)
    parser.add_argument("--query", action="append", default=[], help="palavra-chave adicional; pode repetir")
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args()

    if not args.romfs.is_dir():
        raise FileNotFoundError(args.romfs)
    queries = tuple(args.query or DEFAULT_QUERIES)
    raw_root = args.out / "raw"
    unpacked_root = args.out / "unpacked"
    raw_root.mkdir(parents=True, exist_ok=True)
    unpacked_root.mkdir(parents=True, exist_ok=True)
    get_extension, set_endian, extract_textures = load_gust_helpers(args.tools)

    candidates = [path for path in args.romfs.rglob("*") if path.is_file() and matches_query(path.relative_to(args.romfs), queries)]
    candidates.sort(key=lambda path: path.relative_to(args.romfs).as_posix())
    print(f"Candidatos Spider-Man: {len(candidates)}", flush=True)

    records: list[AssetRecord] = []
    failures: list[dict[str, str]] = []
    for index, source in enumerate(candidates, start=1):
        relative = source.relative_to(args.romfs)
        try:
            records.extend(unpack_candidate(source, relative, raw_root, unpacked_root, get_extension, set_endian, extract_textures, args.force))
        except (OSError, ValueError, zlib.error, struct.error, AttributeError, TypeError, IndexError, KeyError) as error:
            raw_output = safe_output(raw_root, relative)
            if raw_output.is_file():
                records.append(AssetRecord(
                    relative.as_posix(),
                    raw_output.relative_to(raw_root.parent.resolve()).as_posix(),
                    "raw",
                    raw_output.stat().st_size,
                    sha256_file(raw_output),
                ))
            failures.append({"source": relative.as_posix(), "error": str(error)})
        if index % 100 == 0:
            print(f"Processados {index}/{len(candidates)}", flush=True)

    counts = Counter(record.kind for record in records)
    report = {
        "format": "mua3-spiderman-inventory-v1",
        "romfs": str(args.romfs),
        "queries": list(queries),
        "candidate_count": len(candidates),
        "asset_count": len(records),
        "counts": dict(sorted(counts.items())),
        "failures": failures,
        "assets": [record.__dict__ for record in records],
    }
    (args.out / "inventory.json").write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(json.dumps({key: report[key] for key in ("candidate_count", "asset_count", "counts")}, ensure_ascii=False), flush=True)
    if failures:
        print(f"Falhas: {len(failures)} (veja inventory.json)", flush=True)


if __name__ == "__main__":
    try:
        main()
    except (FileNotFoundError, ImportError, ValueError) as error:
        raise SystemExit(str(error)) from error
