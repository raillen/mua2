#!/usr/bin/env python3
"""Inventário estrutural G1FX (``XF1G5200``): headers e seções candidatas.

O que está confirmado (amostras + varredura dos 893 sub-efeitos
descompactados):

- header: magic ``XF1G``, versão ``5200``, tamanho declarado (igual ao
  arquivo ou 16 B menor, conforme a variante), campo @16 (1 no formato
  simples; 3 em arquivos multi-efeito suspeitos) e campo @20
  (24 no simples, 32 no multi);
- matriz identidade 4×4 em 24..88 no formato simples;
- seções encadeadas: header de 32 B começando com ``bytes_restantes``,
  tipo u32 pequeno (0,1,2,3,4,6,7...), flags (1/0x162/0x10162), dois
  u32=1 e três campos ainda sem semântica. O invariante é relativo ao
  tamanho DECLARADO (@8), não ao arquivo: em 1.151 dos 1.240 G1FX com
  campo @16=1 há uma única seção de topo tipo 0 em 192 cobrindo
  ``declared−192`` bytes (o payload interno tem estrutura própria —
  floats de emissor/curva ainda não mapeados); 67 arquivos têm
  declarado maior que o arquivo, e os multi-efeito (@16=2: 19, @16=3: 3)
  fogem ao layout. Dentro do bloco de topo há um prelude (912+ bytes,
  tamanhos comuns 1056/1184/1296, provável bloco de parâmetros do
  emissor) e então a seção aninhada (tipo 3 em 754 arquivos, 0 em 44,
  1 em 6, 2 em 5), cuja cadeia fecha exatamente no fim declarado em
  808/809 casos; 266 arquivos só têm a aninhada no padrão frouxo
  (f12/f16≠1), aceita aqui somente com essa cadeia exata. O prelude é
  um template quase fixo: na variante de 1184 B, 283 dos 296 slots u32
  são constantes entre 453 arquivos (sobram ~13 variáveis — p.ex. um
  float {0.125, 0.2} e contadores pequenos); sem rótulos confirmados,
  seus campos não recebem nomes.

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
    seen_offsets: set[int] = set()

    def record(offset: int) -> None:
        size_to_end, type_code, flags, f12, f16 = struct.unpack_from(
            "<5I", data, offset
        )
        if type_code > 64 or f12 != 1 or f16 != 1:
            return
        field6, field7_signed, field8 = struct.unpack_from("<IiI", data, offset + 20)
        candidates.append(
            GustEffectSectionCandidate(
                offset, size_to_end, type_code, flags, field6, field7_signed, field8
            )
        )
        seen_offsets.add(offset)

    # Seção de topo em 192 (formato simples: cobre declared−192).
    if len(data) >= 224 and _u32(data, 192) == declared_size - 192:
        record(192)
    for offset in range(24, len(data) - 31, 4):
        if offset in seen_offsets:
            continue
        size_to_end = _u32(data, offset)
        if size_to_end not in (len(data) - offset, declared_size - offset):
            continue
        record(offset)
    # Candidatos frouxos: 266 arquivos têm a seção aninhada com f12/f16≠1.
    # Aceitos somente se encadearem exatamente até o fim declarado
    # (808/809 arquivos com seção aninhada estrita fecham assim).
    if not any(section.offset != 192 for section in candidates):
        loose: dict[int, GustEffectSectionCandidate] = {}
        limit = min(len(data) - 31, declared_size - 31)
        for offset in range(224, limit, 4):
            if offset in seen_offsets:
                continue
            size_to_end = _u32(data, offset)
            type_code = _u32(data, offset + 4)
            if type_code > 64 or size_to_end != declared_size - offset:
                continue
            flags = _u32(data, offset + 8)
            field6, field7_signed, field8 = struct.unpack_from(
                "<IiI", data, offset + 20
            )
            loose[offset] = GustEffectSectionCandidate(
                offset, size_to_end, type_code, flags, field6, field7_signed, field8
            )
        for start in sorted(loose):
            offset = start
            chain: list[GustEffectSectionCandidate] = []
            guard = 0
            while offset in loose and guard < 100:
                section = loose[offset]
                chain.append(section)
                offset += section.size_to_end
                guard += 1
            if chain and offset == declared_size:
                candidates.extend(chain)
                break
    candidates.sort(key=lambda section: section.offset)
    return GustEffectInventory(declared_size, field16, field20, tuple(candidates))
