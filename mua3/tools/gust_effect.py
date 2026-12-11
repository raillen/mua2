#!/usr/bin/env python3
"""Inventário estrutural G1FX (``XF1G5200``): headers e seções candidatas.

O que está confirmado (amostras + varredura dos 893 sub-efeitos
descompactados):

- header: magic ``XF1G``, versão ``5200``, tamanho declarado (igual ao
  arquivo ou 16 B menor, conforme a variante), campo @16 (1 no formato
  simples; 3 em arquivos multi-efeito suspeitos) e campo @20
  (24 no simples, 32 no multi);
- matriz identidade 4×4 em 24..88 no formato simples;
- seções encadeadas: header de 32 B começando com ``bytes_restantes``
  (tamanho do arquivo − offset), tipo u32 pequeno (0,1,2,3,4,6,7...),
  flags (1/0x162/0x10162), dois u32=1 e três campos ainda sem semântica.

O que NÃO está fechado: arquivos multi-efeito (campos @16>1) têm layout
interno distinto (primeira seção longe de 192, tamanhos relativos ao
efeito), e a semântica das partículas (emissores, curvas, texturas) não
foi reversa — não existe parser de referência no material auditado.
Este módulo apenas inventaria headers/seções candidatas localizadas
pelo invariante ``bytes_restantes``, sem afirmar boundaries definitivas
onde o arquivo foge ao formato simples.
"""

from __future__ import annotations

import struct
from dataclasses import dataclass


class GustEffectError(ValueError):
    """Bytes impossíveis de inventariar nem estruturalmente."""


@dataclass(frozen=True)
class GustEffectSectionCandidate:
    offset: int
    size_to_end: int
    type_code: int
    flags: int
    field6: int
    field7_signed: int
    field8: int


@dataclass(frozen=True)
class GustEffectInventory:
    declared_size: int
    field16: int
    field20: int
    sections: tuple[GustEffectSectionCandidate, ...]


def _u32(data: bytes, offset: int) -> int:
    return int(struct.unpack_from("<I", data, offset)[0])


def inventory_g1fx(data: bytes) -> GustEffectInventory:
    """Inventaria headers/seções candidatas de um G1FX (tolerante a variantes)."""
    if len(data) < 24 or data[:4] != b"XF1G" or data[4:8] != b"5200":
        raise GustEffectError("G1FX inválido: magic/versão inesperados")
    declared_size = _u32(data, 8)
    field16 = _u32(data, 16)
    field20 = _u32(data, 20)
    candidates: list[GustEffectSectionCandidate] = []
    for offset in range(24, len(data) - 31, 4):
        size_to_end = _u32(data, offset)
        if size_to_end != len(data) - offset:
            continue
        type_code, flags, f12, f16 = struct.unpack_from("<4I", data, offset + 4)
        if type_code <= 64 and f12 == 1 and f16 == 1:
            field6, field7_signed, field8 = struct.unpack_from("<IiI", data, offset + 20)
            candidates.append(
                GustEffectSectionCandidate(
                    offset, size_to_end, type_code, flags, field6, field7_signed, field8
                )
            )
    return GustEffectInventory(declared_size, field16, field20, tuple(candidates))
