#!/usr/bin/env python3
"""Unit tests for the MUA3 Spider-Man container helpers."""

from __future__ import annotations

import struct
import unittest
import zlib
from pathlib import Path

from unpack_spiderman import decompress_zl, matches_query, split_bin, split_pefc


class ContainerTests(unittest.TestCase):
    def test_zl_roundtrip_with_multiple_chunks(self) -> None:
        raw = bytes(range(256)) * 600
        compressed = bytearray(struct.pack("<I", len(raw)))
        for offset in range(0, len(raw), 0x8000):
            chunk = zlib.compress(raw[offset:offset + 0x8000])
            compressed.extend(struct.pack("<I", len(chunk)))
            compressed.extend(chunk)
        compressed.extend(struct.pack("<I", 0))
        self.assertEqual(decompress_zl(bytes(compressed)), raw)

    def test_zl_rejects_truncated_chunk(self) -> None:
        data = struct.pack("<II", 32, 100) + b"short"
        with self.assertRaises(ValueError):
            decompress_zl(data)

    def test_bin_skips_empty_slots_and_preserves_order(self) -> None:
        first = b"_M1Gfirst"
        second = b"GT1Gsecond"
        header_size = 20
        offsets = (4, 0, header_size, 0, header_size + len(first))
        data = struct.pack("<5I", *offsets) + first + second
        self.assertEqual(split_bin(data), [(1, first), (3, second)])

    def test_bin_rejects_out_of_range_offset(self) -> None:
        data = struct.pack("<2I", 1, 999)
        with self.assertRaises(ValueError):
            split_bin(data)

    def test_pefc_splits_members_and_pack_effects(self) -> None:
        fx = b"XF1G5200" + struct.pack("<I", 32) + b"\0" * 20
        pack = bytearray(176 + len(fx))
        struct.pack_into("<8sI5I", pack, 0, b"G1E_PACK", 0x01010000, 48, len(pack), 1, 1, 0)
        struct.pack_into("<3I", pack, 32, 48, 112, 0)
        struct.pack_into("<I", pack, 48, 176)
        pack[176:] = fx
        g1em = b"ME1G" + b"\0" * 100
        total = 128 + len(g1em) + len(pack)
        data = bytearray(total)
        struct.pack_into("<8sI5I", data, 0, b"EFFRESPK", 0x01010000, 48, total, 2, 2, 0)
        struct.pack_into("<3I", data, 32, 48, 64, 0)
        struct.pack_into("<4I", data, 48, 128, 128 + len(g1em), 0, len(g1em))
        struct.pack_into("<2I", data, 60, len(g1em), len(pack))
        data[128 : 128 + len(g1em)] = g1em
        data[128 + len(g1em) :] = pack
        members = split_pefc(bytes(data))
        self.assertEqual([kind for _, _, kind in members], ["g1em", "g1fx"])
        self.assertEqual(members[1][1], fx)

    def test_candidate_filter(self) -> None:
        self.assertTrue(matches_query(Path("CHARACTER/SPIDERMAN/model.bin.zl_"), ("spiderman",)))
        self.assertTrue(matches_query(Path("ACTION/web_swing.bin"), ("web_swing",)))
        self.assertFalse(matches_query(Path("UI/webview.bin"), ("web_swing",)))
        self.assertFalse(matches_query(Path("CHARACTER/SPIDERGWEN/model.bin"), ("spider",)))


if __name__ == "__main__":
    unittest.main()
