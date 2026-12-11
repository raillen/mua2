#!/usr/bin/env python3
"""Extrai a especificação de partículas de um G1FX para recriação no viewer.

O que o parser afirma (estrutural, verificado):
- header ``XF1G5200``, tamanho declarado, campo @16;
- seção de topo tipo 0 em 192 e prelude de parâmetros (224 até a primeira
  seção aninhada) — os slots variáveis conhecidos são expostos crus,
  por offset, sem nomes inventados;
- seções aninhadas (cadeia validada por `gust_effect.inventory_g1fx`);
- curvas do payload: sequências de pares (t, v) f32 com t em [0, 1]
  não-decrescente (≥4 pontos) — são as curvas de animação do efeito.

O que NÃO é afirmado: a semântica fina de cada campo do prelude e a
amostragem do emissor. A especificação resultante alimenta a recriação
documentada como aproximada no viewer (emissor pontual com as curvas
extraídas); valores crus ficam registrados para revisão futura.
414 arquivos com seções aninhadas não têm curvas (t, v) sob os critérios
atuais. Sondar strides alternativos (3/4) não discrimina: todos os
combos produzem runs monotônicas espúrias também nos arquivos já
parseados, então ficam sem spec em vez de curvas inventadas.
"""

from __future__ import annotations

import math
import struct
from typing import Any

MIN_CURVE_SPAN = 0.05

from gust_effect import GustEffectError, inventory_g1fx

MAX_CURVES = 4
MAX_POINTS = 24
MIN_CURVE_POINTS = 4

# Slots variáveis do prelude (variante 1184 B) expostos crus por offset.
PRELUDE_SLOTS_F32 = (12, 36)
PRELUDE_SLOTS_U32 = (456,)


def _f32(data: bytes, offset: int) -> float:
    return float(struct.unpack_from("<f", data, offset)[0])


def _u32(data: bytes, offset: int) -> int:
    return int(struct.unpack_from("<I", data, offset)[0])


def extract_curves(payload: bytes) -> list[list[list[float]]]:
    """Sequências (t, v) monotônicas em t∈[0,1] do payload f32, mais longas primeiro."""
    count = len(payload) // 4
    if count < 2 * MIN_CURVE_POINTS:
        return []
    values = struct.unpack_from(f"<{count}f", payload, 0)
    curves: list[list[list[float]]] = []
    index = 0
    while index + 2 * MIN_CURVE_POINTS - 1 < count:
        t0 = values[index]
        v0 = values[index + 1]
        if 0.0 <= t0 <= 1.0 and math.isfinite(v0):
            points = [[t0, v0]]
            t = t0
            j = index + 2
            while (
                j + 1 < count
                and 0.0 <= values[j] <= 1.0
                and values[j] >= t
                and math.isfinite(values[j + 1])
            ):
                t = values[j]
                points.append([t, values[j + 1]])
                j += 2
            distinct_t = {point[0] for point in points}
            has_signal = any(point[1] != 0.0 for point in points)
            if (
                has_signal
                and len(points) >= MIN_CURVE_POINTS
                and len(distinct_t) >= MIN_CURVE_POINTS
                and points[-1][0] - points[0][0] >= MIN_CURVE_SPAN
            ):
                curves.append(
                    [[round(x, 4) for x in point] for point in points[:MAX_POINTS]]
                )
                index = j
                continue
        index += 1
    curves.sort(key=len, reverse=True)
    return curves[:MAX_CURVES]


def parse_g1fx_particles(data: bytes) -> dict[str, Any] | None:
    """Especificação de recriação de partículas de um G1FX (≠ None se houver curvas)."""
    try:
        inventory = inventory_g1fx(data)
    except GustEffectError:
        return None
    sections = sorted(inventory.sections, key=lambda s: s.offset)
    nested = [s for s in sections if s.offset != 192]
    if not nested:
        return None
    first = nested[0]
    prelude_size = first.offset - 224
    if prelude_size < 0:
        return None
    curves: list[list[list[float]]] = []
    for section in nested:
        start = section.offset + 32
        end = section.offset + section.size_to_end
        if start >= len(data) or end > len(data):
            continue
        curves.extend(extract_curves(data[start:end]))
        if len(curves) >= MAX_CURVES:
            break
    if not curves:
        return None
    curves = curves[:MAX_CURVES]
    life = max(point[0] for curve in curves for point in curve)
    # Multi-effect files (field16>1) concatenate effect blocks: the first
    # nested section found belongs to a later block, so the "prelude" span
    # crosses a boundary and its slots are meaningless — only expose them
    # for single-effect files with a sane prelude size.
    sane_prelude = inventory.field16 == 1 and prelude_size <= 4096
    prelude: dict[str, Any] = {"size": prelude_size}
    if not sane_prelude:
        return {
            "format": "mua3-g1fx-particles-v1",
            "declared_size": inventory.declared_size,
            "field16": inventory.field16,
            "prelude": prelude,
            "nested": [
                {"offset": s.offset, "type": s.type_code, "flags": s.flags}
                for s in nested
            ],
            "life": round(max(life, 0.4), 4) if life > 0 else 1.0,
            "curves": curves,
            "multi_effect": True,
        }
    for slot in PRELUDE_SLOTS_F32:
        if prelude_size > slot:
            value = _f32(data, 224 + slot)
            prelude[f"f32_{slot}"] = round(value, 4) if math.isfinite(value) else 0.0
    for slot in PRELUDE_SLOTS_U32:
        if prelude_size > slot:
            prelude[f"u32_{slot}"] = _u32(data, 224 + slot)
    return {
        "format": "mua3-g1fx-particles-v1",
        "declared_size": inventory.declared_size,
        "field16": inventory.field16,
        "prelude": prelude,
        "nested": [
            {"offset": s.offset, "type": s.type_code, "flags": s.flags} for s in nested
        ],
        "life": round(max(life, 0.4), 4) if life > 0 else 1.0,
        "curves": curves,
    }
