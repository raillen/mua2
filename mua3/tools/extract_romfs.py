#!/usr/bin/env python3
"""Extract the base MUA3 RomFS from an XCI with hactool.

Keys are read from a local file and are never printed. The update NSP is not
needed for the base-game Spider-Man test.
"""

from __future__ import annotations

import argparse
import subprocess
from pathlib import Path


def run(command: list[str]) -> None:
    """Run one hactool command without a shell."""
    subprocess.run(command, check=True)


def largest_nca(directory: Path) -> Path:
    """Return the largest NCA in an extracted secure partition."""
    candidates = sorted(directory.glob("*.nca"), key=lambda path: path.stat().st_size, reverse=True)
    if not candidates:
        raise FileNotFoundError(f"Nenhum NCA encontrado em {directory}")
    return candidates[0]


def prepare_output(path: Path, force: bool) -> None:
    """Refuse to overwrite a non-empty output directory unless requested."""
    if path.exists() and any(path.iterdir()) and not force:
        raise FileExistsError(f"Saída não vazia: {path}. Use --force para substituir.")
    path.mkdir(parents=True, exist_ok=True)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("xci", type=Path, help="XCI base do MUA3")
    parser.add_argument("--keys", type=Path, required=True, help="prod.keys local")
    parser.add_argument("--hactool", type=Path, default=Path("_work/mua3-tools/hactool/hactool"))
    parser.add_argument("--nca", type=Path, help="NCA bruto já extraído; evita repetir a partição secure")
    parser.add_argument("--out", type=Path, default=Path("_work/mua3/romfs"))
    parser.add_argument("--force", action="store_true", help="substitui saídas existentes")
    args = parser.parse_args()

    if not args.xci.is_file():
        raise FileNotFoundError(args.xci)
    if not args.keys.is_file():
        raise FileNotFoundError(f"Arquivo de chaves não encontrado: {args.keys}")
    if not args.hactool.is_file():
        raise FileNotFoundError(f"hactool não encontrado: {args.hactool}")

    if args.nca:
        program = args.nca
        if not program.is_file():
            raise FileNotFoundError(program)
    else:
        secure = args.out.parent / "secure"
        prepare_output(secure, args.force)
        print("Extraindo partição segura do XCI…", flush=True)
        run([
            str(args.hactool),
            "--disablekeywarns",
            "-k", str(args.keys),
            f"--securedir={secure}",
            str(args.xci),
        ])
        program = largest_nca(secure)
    print(f"Program NCA: {program.name} ({program.stat().st_size / 1024**3:.2f} GiB)", flush=True)
    prepare_output(args.out, args.force)
    print("Extraindo RomFS…", flush=True)
    run([
        str(args.hactool),
        "--disablekeywarns",
        "-t", "nca",
        "-k", str(args.keys),
        f"--romfsdir={args.out}",
        str(program),
    ])
    print(f"RomFS pronta: {args.out}", flush=True)


if __name__ == "__main__":
    try:
        main()
    except (FileNotFoundError, FileExistsError, subprocess.CalledProcessError) as error:
        raise SystemExit(str(error)) from error
