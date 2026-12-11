import struct
import unittest

from gust_effect import GustEffectError, inventory_g1fx


def build_synthetic_g1fx() -> bytes:
    # Header 24 B + matriz identidade (64 B) + prelude até 192 + 1 seção
    # de tipo 3 em 192 com bytes_restantes corretos.
    total = 192 + 64
    data = bytearray(total)
    data[0:4] = b"XF1G"
    data[4:8] = b"5200"
    struct.pack_into("<I", data, 8, total)
    struct.pack_into("<I", data, 12, 8)
    struct.pack_into("<I", data, 16, 1)
    struct.pack_into("<I", data, 20, 24)
    for i in (0, 5, 10, 15):
        struct.pack_into("<f", data, 24 + i * 4, 1.0)
    struct.pack_into("<8I", data, 192, total - 192, 3, 0x162, 1, 1, 684, 0xFFFFFB28, 612)
    struct.pack_into("<i", data, 192 + 24, -1240)
    return bytes(data)


class GustEffectTest(unittest.TestCase):
    def test_inventory_finds_section(self) -> None:
        inv = inventory_g1fx(build_synthetic_g1fx())
        self.assertEqual(inv.declared_size, 256)
        self.assertEqual(len(inv.sections), 1)
        section = inv.sections[0]
        self.assertEqual(section.offset, 192)
        self.assertEqual(section.type_code, 3)
        self.assertEqual(section.flags, 0x162)
        self.assertEqual(section.field7_signed, -1240)

    def test_inventory_finds_declared_relative_top_section(self) -> None:
        # Variante real: declarado = arquivo + 16; a seção de topo tipo 0
        # em 192 cobre declared−192 (maior que os bytes restantes).
        data = bytearray(build_synthetic_g1fx())
        struct.pack_into("<I", data, 8, len(data) + 16)
        struct.pack_into("<8I", data, 192, len(data) + 16 - 192, 0, 1, 1, 1, 0, 56, 56)
        inv = inventory_g1fx(bytes(data))
        self.assertEqual(len(inv.sections), 1)
        section = inv.sections[0]
        self.assertEqual(section.offset, 192)
        self.assertEqual(section.type_code, 0)
        self.assertEqual(section.size_to_end, len(data) + 16 - 192)
        self.assertEqual(section.field6, 0)
        self.assertEqual(section.field7_signed, 56)
        self.assertEqual(section.field8, 56)

    def test_inventory_accepts_loose_nested_chain(self) -> None:
        # Seção aninhada com f12≠1 (padrão frouxo) só entra se a cadeia
        # fechar exatamente no fim declarado.
        total = 512
        data = bytearray(total)
        data[0:4] = b"XF1G"
        data[4:8] = b"5200"
        struct.pack_into("<I", data, 8, total)
        struct.pack_into("<I", data, 16, 1)
        struct.pack_into("<8I", data, 192, total - 192, 0, 1, 1, 1, 0, 56, 56)
        struct.pack_into("<8I", data, 256, total - 256, 3, 0x162, 7, 1, 0, 0, 0)
        inv = inventory_g1fx(bytes(data))
        self.assertEqual([s.offset for s in inv.sections], [192, 256])
        self.assertEqual(inv.sections[1].type_code, 3)

    def test_rejects_bad_magic(self) -> None:
        with self.assertRaises(GustEffectError):
            inventory_g1fx(b"XXXX" + b"\x00" * 64)


if __name__ == "__main__":
    unittest.main()
