#!/usr/bin/env python3
"""Copy the largest NCA from an XCI secure HFS0 partition without keys.

This only extracts the encrypted NCA container. Decrypting its header and
RomFS still requires the console's prod.keys.
"""

from __future__ import annotations

import argparse
import struct
from dataclasses import dataclass
from pathlib import Path
from typing import BinaryIO

HFS0_HEADER = struct.Struct("<4sIII")
HFS0_ENTRY = struct.Struct("<QQIIQ32s")


@dataclass(frozen=True)
class Hfs0Entry:
    name: str
    offset: int
    size: int
    absolute_offset: int


def read_hfs0(stream: BinaryIO, base: int) -> list[Hfs0Entry]:
    stream.seek(base)
    raw = stream.read(HFS0_HEADER.size)
    if len(raw) != HFS0_HEADER.size:
        raise ValueError("Cabeçalho HFS0 truncado")
    magic, count, string_size, _ = HFS0_HEADER.unpack(raw)
    if magic != b"HFS0" or count > 100_000:
        raise ValueError("Cabeçalho HFS0 inválido")
    entries = [HFS0_ENTRY.unpack(stream.read(HFS0_ENTRY.size)) for _ in range(count)]
    strings = stream.read(string_size)
    data_base = base + HFS0_HEADER.size + count * HFS0_ENTRY.size + string_size
    output: list[Hfs0Entry] = []
    for offset, size, string_offset, _, _, _ in entries:
        if string_offset >= len(strings):
            raise ValueError("Tabela de nomes HFS0 inválida")
        end = strings.find(b"\0", string_offset)
        if end < 0:
            raise ValueError("Nome HFS0 sem terminador")
        name = strings[string_offset:end].decode("utf-8")
        output.append(Hfs0Entry(name, offset, size, data_base + offset))
    return output


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("xci", type=Path)
    parser.add_argument("--out", type=Path, default=Path("_work/mua3/secure"))
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args()
    if not args.xci.is_file():
        raise FileNotFoundError(args.xci)

    with args.xci.open("rb") as stream:
        stream.seek(0x100)
        header = stream.read(0x200)
        if len(header) != 0x200 or header[:4] != b"HEAD":
            raise ValueError("Cabeçalho XCI inválido")
        # xci_header_t: hfs0_offset fica em 0x130 (0x30 após o magic HEAD).
        hfs0_offset, = struct.unpack_from("<Q", header, 0x30)
        root = read_hfs0(stream, hfs0_offset)
        secure = next((entry for entry in root if entry.name == "secure"), None)
        if secure is None:
            raise ValueError("Partição secure não encontrada")
        files = read_hfs0(stream, secure.absolute_offset)
        candidates = [entry for entry in files if entry.name.lower().endswith(".nca")]
        if not candidates:
            raise ValueError("Nenhum NCA na partição secure")
        largest = max(candidates, key=lambda entry: entry.size)
        args.out.mkdir(parents=True, exist_ok=True)
        output = args.out / largest.name
        existing = output.stat().st_size if output.exists() else 0
        if existing > largest.size and not args.force:
            raise FileExistsError(f"Arquivo existente é maior que o NCA: {output}. Use --force.")
        if existing == largest.size:
            print(f"NCA já extraído: {output}")
            return
        if args.force:
            existing = 0
        if existing:
            print(f"Retomando extração de {existing} bytes…", flush=True)
        else:
            print(f"Extraindo {largest.name} ({largest.size / 1024**3:.2f} GiB)…", flush=True)
        stream.seek(largest.absolute_offset + existing)
        remaining = largest.size - existing
        with output.open("r+b" if existing else "wb") as target:
            if not existing:
                target.truncate(0)
            target.seek(existing)
            while remaining:
                chunk = stream.read(min(16 * 1024 * 1024, remaining))
                if not chunk:
                    raise ValueError("XCI terminou antes do fim do NCA")
                target.write(chunk)
                remaining -= len(chunk)
        if output.stat().st_size != largest.size:
            raise ValueError("Tamanho do NCA extraído divergente")
        print(f"NCA bruto: {output}", flush=True)


if __name__ == "__main__":
    try:
        main()
    except (FileNotFoundError, FileExistsError, ValueError, OSError) as error:
        raise SystemExit(str(error)) from error
