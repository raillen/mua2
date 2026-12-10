#!/usr/bin/env python3
"""Tests for the keyless XCI secure-partition NCA copy helpers."""

from __future__ import annotations

import io
import unittest

from extract_secure_nca import HFS0_ENTRY, HFS0_HEADER, read_hfs0


def make_hfs0() -> bytes:
    names = [b"small.nca\0", b"large.nca\0"]
    entries = []
    offset = 0
    for index, (name, size) in enumerate(zip(names, (128, 4096), strict=True)):
        entries.append(HFS0_ENTRY.pack(offset, size, sum(len(item) for item in names[:index]), size, 0, bytes(32)))
        offset += size
    string_table = b"".join(names)
    return HFS0_HEADER.pack(b"HFS0", 2, len(string_table), 0) + b"".join(entries) + string_table + bytes(4224)


class Hfs0Tests(unittest.TestCase):
    def test_reads_names_sizes_and_absolute_offsets(self) -> None:
        stream = io.BytesIO(bytes(0x1000) + make_hfs0())
        entries = read_hfs0(stream, 0x1000)
        self.assertEqual([entry.name for entry in entries], ["small.nca", "large.nca"])
        self.assertEqual([entry.size for entry in entries], [128, 4096])
        header_size = HFS0_HEADER.size + 2 * HFS0_ENTRY.size + len(b"small.nca\0large.nca\0")
        self.assertEqual(entries[0].absolute_offset, 0x1000 + header_size)
        self.assertEqual(entries[1].absolute_offset, entries[0].absolute_offset + 128)

    def test_rejects_invalid_magic(self) -> None:
        stream = io.BytesIO(HFS0_HEADER.pack(b"NOPE", 0, 0, 0))
        with self.assertRaises(ValueError):
            read_hfs0(stream, 0)


if __name__ == "__main__":
    unittest.main()
