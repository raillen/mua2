#!/usr/bin/env python3
"""Decode little-endian Gust G1A/G2A animations into the viewer JSON format.

The binary layout follows the static G1A/G2A research templates and the
processG1A/processG2A reference implementation. No game files, keys, external
parsers, or third-party Python packages are needed.
"""

from __future__ import annotations

import argparse
import json
import math
import struct
from bisect import bisect_left
from dataclasses import dataclass
from pathlib import Path
from typing import Literal, TypedDict, cast


class GustAnimationError(ValueError):
    """Raised when an animation is malformed or cannot be decoded safely."""


class TrackData(TypedDict):
    bone: str
    rotTimes: list[float]
    quaternions: list[float]
    posTimes: list[float]
    positions: list[float]
    sclTimes: list[float]
    scales: list[float]


class ClipData(TypedDict):
    name: str
    duration: float
    tracks: list[TrackData]


class AnimationDocument(TypedDict):
    format: Literal["mua3-authentic-gust-v1"]
    clip_count: int
    clips: list[ClipData]


Float3 = tuple[float, float, float]
Float4 = tuple[float, float, float, float]
MatrixRow = tuple[int, int, int, int]


@dataclass(frozen=True)
class _G1ACurve:
    coefficients: tuple[Float4, ...]
    times: tuple[float, ...]


@dataclass(frozen=True)
class _Channel:
    times: tuple[float, ...]
    values: tuple[tuple[float, ...], ...]


@dataclass(frozen=True)
class _G2AHeader:
    version: int
    fps: float
    frame_count: int
    bone_info_size: int
    timing_size: int
    entry_count: int
    header_size: int
    bone_base: int
    timing_base: int
    quantized_base: int


@dataclass(frozen=True)
class _G2ASpline:
    opcode: int
    key_times: tuple[int, ...]
    matrices: tuple[MatrixRow, ...]


_U16 = struct.Struct("<H")
_U32 = struct.Struct("<I")
_U64 = struct.Struct("<Q")
_F32 = struct.Struct("<f")
_F32X4 = struct.Struct("<4f")

# (channel, first component, component count), as defined by G1A.bt.
_G1A_LAYOUTS: dict[int, tuple[tuple[str, int, int], ...]] = {
    1: (("scale", 0, 3),),
    2: (("rotation", 0, 4),),
    3: (("position", 0, 3),),
    4: (("rotation", 0, 4), ("position", 4, 3)),
    6: (("scale", 0, 3), ("rotation", 3, 4), ("position", 7, 3)),
    8: (("scale", 0, 3), ("rotation", 3, 4),),
}
_G2A_CHANNELS = {0: "rotation", 1: "position", 2: "scale"}


class _Reader:
    """Bounds-checked reads confined to the declared resource section."""

    def __init__(self, data: bytes, limit: int | None = None) -> None:
        self.data = data
        self.limit = len(data) if limit is None else limit

    def require_range(self, offset: int, size: int, label: str) -> None:
        if offset < 0 or size < 0 or offset > self.limit or size > self.limit - offset:
            raise GustAnimationError(
                f"{label} fora dos limites: offset={offset}, tamanho={size}, "
                f"limite={self.limit}"
            )

    def bytes(self, offset: int, size: int, label: str) -> bytes:
        self.require_range(offset, size, label)
        return self.data[offset : offset + size]

    def uint16(self, offset: int, label: str) -> int:
        self.require_range(offset, _U16.size, label)
        return cast(int, _U16.unpack_from(self.data, offset)[0])

    def uint32(self, offset: int, label: str) -> int:
        self.require_range(offset, _U32.size, label)
        return cast(int, _U32.unpack_from(self.data, offset)[0])

    def uint64(self, offset: int, label: str) -> int:
        self.require_range(offset, _U64.size, label)
        return cast(int, _U64.unpack_from(self.data, offset)[0])

    def float32(self, offset: int, label: str) -> float:
        self.require_range(offset, _F32.size, label)
        return cast(float, _F32.unpack_from(self.data, offset)[0])

    def float32x4(self, offset: int, label: str) -> Float4:
        self.require_range(offset, _F32X4.size, label)
        return _F32X4.unpack_from(self.data, offset)


def _align_up(value: int, alignment: int) -> int:
    return (value + alignment - 1) & ~(alignment - 1)


def _align_down(value: int, alignment: int) -> int:
    return value & ~(alignment - 1)


def _open_section(data: bytes, expected_magic: bytes) -> tuple[_Reader, bytes]:
    reader = _Reader(data)
    magic = reader.bytes(0, 4, "magic")
    if magic != expected_magic:
        raise GustAnimationError(f"magic inválido: esperado {expected_magic!r}, obtido {magic!r}")

    version = reader.bytes(4, 4, "versão")
    if any(byte < ord("0") or byte > ord("9") for byte in version):
        raise GustAnimationError(f"versão não ASCII decimal: {version!r}")

    declared_size = reader.uint32(8, "tamanho do recurso")
    if declared_size < 12:
        raise GustAnimationError("tamanho do recurso menor que o cabeçalho")
    if declared_size > len(data):
        raise GustAnimationError(
            f"arquivo truncado: cabeçalho declara {declared_size} bytes, há {len(data)}"
        )
    # Bytes after the declared section are permitted as container padding, but
    # every read below remains confined to the declared G1A/G2A resource.
    return _Reader(data, declared_size), version


def _validate_bone_map(bone_id_to_name: dict[int, str]) -> None:
    for bone_id, bone_name in bone_id_to_name.items():
        if not isinstance(bone_id, int) or isinstance(bone_id, bool) or bone_id < 0:
            raise TypeError("bone_id_to_name deve usar IDs inteiros não negativos")
        if not isinstance(bone_name, str) or not bone_name:
            raise TypeError("bone_id_to_name deve usar nomes de osso não vazios")


def _bone_name(bone_id: int, bone_id_to_name: dict[int, str]) -> str:
    # A partial bone map is useful while inspecting an asset. Unmapped IDs stay
    # visible as decimal strings; the viewer will ignore names it cannot bind.
    return bone_id_to_name.get(bone_id, str(bone_id))


def _empty_track(bone: str) -> TrackData:
    return {
        "bone": bone,
        "rotTimes": [],
        "quaternions": [],
        "posTimes": [],
        "positions": [],
        "sclTimes": [],
        "scales": [],
    }


def _set_channel(track: TrackData, channel: str, decoded: _Channel) -> None:
    values = [component for value in decoded.values for component in value]
    if not decoded.times:
        return
    if channel == "rotation":
        track["rotTimes"] = list(decoded.times)
        track["quaternions"] = values
    elif channel == "position":
        track["posTimes"] = list(decoded.times)
        track["positions"] = values
    elif channel == "scale":
        track["sclTimes"] = list(decoded.times)
        track["scales"] = values
    else:
        raise ValueError(f"canal desconhecido: {channel}")


def _transpose_quaternion(value: tuple[float, ...]) -> Float4:
    """Match NoeQuat.transpose(): conjugate x/y/z and retain w."""
    return (-value[0], -value[1], -value[2], value[3])


def _evaluate_g1a_curve(curve: _G1ACurve, time: float) -> float:
    # Each record is a cubic on [previous key time, this key time]. Selecting
    # the first record whose time is >= t preserves the legacy endpoint rule.
    index = bisect_left(curve.times, time)
    if index == len(curve.times):
        index -= 1
    start = 0.0 if index == 0 else curve.times[index - 1]
    end = curve.times[index]
    a, b, c, d = curve.coefficients[index]
    if end == start:
        # A first key at t=0 has the value in its constant coefficient.
        return d
    ratio = (time - start) / (end - start)
    try:
        value = a * ratio**3 + b * ratio**2 + c * ratio + d
    except OverflowError as error:
        raise GustAnimationError("spline G1A excedeu o limite numérico") from error
    if not math.isfinite(value):
        raise GustAnimationError("spline G1A produziu valor não finito")
    return value


def _sample_g1a(curves: list[_G1ACurve]) -> _Channel:
    sample_times = sorted({0.0} | {time for curve in curves for time in curve.times})
    values: list[tuple[float, ...]] = []
    for time in sample_times:
        value = tuple(_evaluate_g1a_curve(curve, time) for curve in curves)
        values.append(value)
    return _Channel(tuple(sample_times), tuple(values))


def _parse_g1a_curve(
    reader: _Reader,
    descriptor_offset: int,
    spline_offset: int,
    minimum_data_offset: int,
    duration: float,
    component_index: int,
) -> _G1ACurve:
    label = f"canal G1A {component_index}"
    key_count = reader.uint32(descriptor_offset, f"contagem de keys {label}")
    data_pointer = reader.uint32(descriptor_offset + 4, f"ponteiro de dados {label}")
    if key_count == 0:
        raise GustAnimationError(f"{label} sem keyframes")

    data_offset = spline_offset + data_pointer * 16
    if data_offset < minimum_data_offset:
        raise GustAnimationError(f"dados {label} sobrepõem o descritor da spline")
    reader.require_range(data_offset, key_count * 20, f"dados {label}")

    coefficients = tuple(
        reader.float32x4(data_offset + index * 16, f"coeficientes {label}[{index}]")
        for index in range(key_count)
    )
    times = tuple(
        reader.float32(
            data_offset + key_count * 16 + index * 4,
            f"tempo {label}[{index}]",
        )
        for index in range(key_count)
    )

    previous_time = -1.0
    for index, (coefficient, time) in enumerate(zip(coefficients, times, strict=True)):
        if not all(math.isfinite(value) for value in coefficient):
            raise GustAnimationError(f"coeficiente não finito em {label}[{index}]")
        if not math.isfinite(time) or time < 0.0:
            raise GustAnimationError(f"tempo inválido em {label}[{index}]: {time}")
        if time > duration + 1e-6:
            raise GustAnimationError(f"tempo {time} excede a duração {duration} em {label}[{index}]")
        if time <= previous_time:
            raise GustAnimationError(f"tempos não estritamente crescentes em {label}[{index}]")
        previous_time = time
    return _G1ACurve(coefficients, times)


def _decode_g1a(
    reader: _Reader,
    name: str,
    bone_id_to_name: dict[int, str],
) -> ClipData:
    reader.require_range(0, 48, "cabeçalho G1A")
    duration = reader.float32(16, "duração G1A")
    if not math.isfinite(duration) or duration <= 0.0:
        raise GustAnimationError(f"duração G1A inválida: {duration}")

    spline_base = 48
    bone_count = reader.uint16(48, "contagem de ossos G1A")
    reader.uint16(50, "ID máximo G1A")
    bone_table_end = 52 + bone_count * 8
    reader.require_range(52, bone_count * 8, "tabela de ossos G1A")

    tracks: list[TrackData] = []
    for index in range(bone_count):
        entry_offset = 52 + index * 8
        bone_id = reader.uint32(entry_offset, f"ID do osso G1A[{index}]")
        spline_pointer = reader.uint32(entry_offset + 4, f"ponteiro da spline G1A[{index}]")
        spline_offset = spline_base + spline_pointer * 16
        if spline_offset < bone_table_end:
            raise GustAnimationError(f"spline G1A[{index}] sobrepõe a tabela de ossos")
        reader.require_range(spline_offset, 4, f"spline G1A[{index}]")

        opcode = reader.uint32(spline_offset, f"opcode G1A[{index}]")
        layout = _G1A_LAYOUTS.get(opcode)
        if layout is None:
            raise GustAnimationError(f"opcode G1A não suportado: {opcode}")
        component_count = max(first + count for _, first, count in layout)
        descriptors_end = spline_offset + 4 + component_count * 8
        reader.require_range(spline_offset + 4, component_count * 8, f"descritores G1A[{index}]")

        curves = [
            _parse_g1a_curve(
                reader,
                spline_offset + 4 + component * 8,
                spline_offset,
                descriptors_end,
                duration,
                component,
            )
            for component in range(component_count)
        ]
        track = _empty_track(_bone_name(bone_id, bone_id_to_name))
        for channel, first, count in layout:
            decoded = _sample_g1a(curves[first : first + count])
            if channel == "rotation":
                decoded = _Channel(
                    decoded.times,
                    tuple(_transpose_quaternion(value) for value in decoded.values),
                )
            _set_channel(track, channel, decoded)
        tracks.append(track)

    return {"name": name, "duration": duration, "tracks": tracks}


def _signed_int32(value: int) -> int:
    value &= 0xFFFFFFFF
    return value - 0x100000000 if value & 0x80000000 else value


def _packed_float(row: int) -> float:
    bits = ((row >> 0x25) & 0x7800000) + 0x32000000
    return cast(float, _F32.unpack(_U32.pack(bits))[0])


def _quantized_component(row: int, shift: int) -> int:
    if shift == 28:
        value = (row >> 28) & 0xFFFFF000
    elif shift == 8:
        value = (row >> 8) & 0xFFFFF000
    elif shift == 12:
        value = (row << 12) & 0xFFFFFFFF
    else:
        raise ValueError(f"deslocamento quantizado inválido: {shift}")
    return _signed_int32(value)


def _decode_quantized_matrix(matrix: MatrixRow, current_time: int, total_time: int) -> Float3:
    """Evaluate one G2A 4xuint64 cubic using the legacy function1 layout."""
    if total_time <= 0:
        raise ValueError("intervalo quantizado deve ser positivo")
    ratio = current_time / total_time
    powers = (1.0, ratio, ratio**2, ratio**3)
    factors = tuple(_packed_float(row) for row in matrix)
    # Rows are polynomial terms (constant, linear, quadratic, cubic). Each
    # output component uses a different packed field in each row.
    fields = (
        ((0, 28), (1, 28), (2, 28), (3, 28)),
        ((0, 8), (1, 8), (2, 8), (3, 8)),
        ((0, 12), (1, 12), (2, 12), (3, 12)),
    )
    result: list[float] = []
    for component_fields in fields:
        value = sum(
            _quantized_component(matrix[row], shift) * factors[row] * powers[power]
            for power, (row, shift) in enumerate(component_fields)
        )
        if not math.isfinite(value):
            raise GustAnimationError("spline G2A produziu valor não finito")
        result.append(value)
    return (result[0], result[1], result[2])


def _axis_angle_to_quaternion(vector: Float3) -> Float4:
    """Convert a G2A rotation vector to xyzw, matching legacy function2."""
    angle = math.sqrt(sum(component * component for component in vector))
    if angle > 0.000011920929:
        factor = math.sin(angle * 0.5) / angle
    else:
        factor = 0.5
    quaternion = (vector[0] * factor, vector[1] * factor, vector[2] * factor, math.cos(angle * 0.5))
    if not all(math.isfinite(component) for component in quaternion):
        raise GustAnimationError("rotação G2A produziu valor não finito")
    return quaternion


def _parse_g2a_header(reader: _Reader, version_bytes: bytes) -> _G2AHeader:
    if version_bytes == b"0300":
        version = 30
        header_size = 28  # v30 não tem o uint32 reservado dos v40/v50
    elif version_bytes == b"0400":
        version = 40
        header_size = 32
    elif version_bytes == b"0500":
        version = 50
        header_size = 32
    else:
        raise GustAnimationError(f"versão G2A não suportada: {version_bytes!r}")

    reader.require_range(0, header_size, "cabeçalho G2A")
    fps = reader.float32(12, "FPS G2A")
    packed_info = reader.uint32(16, "packed info G2A")
    timing_size = reader.uint32(20, "tamanho da seção de tempos G2A")
    entry_count = reader.uint32(24, "contagem de matrizes G2A")
    if header_size == 32:
        reader.uint32(28, "reservado G2A")

    # Noesis reads the low 18 bits as length, then the high 14 as blob size.
    # The template's disassembly notes that the intervening real-data bits are
    # reserved; retaining all 18 bits follows processG2A exactly.
    frame_count = packed_info & 0x3FFFF
    bone_info_size = packed_info >> 18
    if frame_count == 0:
        raise GustAnimationError("G2A sem duração em frames")
    if not math.isfinite(fps) or fps <= 0.0:
        raise GustAnimationError(f"FPS G2A inválido: {fps}")
    if bone_info_size % 4 != 0:
        raise GustAnimationError("seção bone info G2A não é múltiplo de 4")

    bone_base = header_size
    timing_base = bone_base + bone_info_size
    quantized_base = timing_base + timing_size
    reader.require_range(bone_base, bone_info_size, "tabela bone info G2A")
    reader.require_range(timing_base, timing_size, "seção de tempos G2A")
    reader.require_range(quantized_base, entry_count * 32, "dados quantizados G2A")
    return _G2AHeader(
        version=version,
        fps=fps,
        frame_count=frame_count,
        bone_info_size=bone_info_size,
        timing_size=timing_size,
        entry_count=entry_count,
        header_size=header_size,
        bone_base=bone_base,
        timing_base=timing_base,
        quantized_base=quantized_base,
    )


def _parse_g2a_splines(
    reader: _Reader,
    header: _G2AHeader,
    packed_bone_info: int,
) -> list[_G2ASpline]:
    spline_count = packed_bone_info & 0xF
    shift = 12 if header.version == 50 else 14
    raw_timing_offset = packed_bone_info >> shift
    cursor = _align_down(header.timing_base + raw_timing_offset, 4)
    if cursor < header.timing_base or cursor > header.timing_base + header.timing_size:
        raise GustAnimationError("offset de tempos G2A fora da seção")

    splines: list[_G2ASpline] = []
    for index in range(spline_count):
        reader.require_range(cursor, 8, f"cabeçalho da spline G2A[{index}]")
        opcode = reader.uint16(cursor, f"opcode G2A[{index}]")
        key_count = reader.uint16(cursor + 2, f"contagem de keys G2A[{index}]")
        first_matrix = reader.uint32(cursor + 4, f"índice da matriz G2A[{index}]")
        if opcode not in _G2A_CHANNELS:
            raise GustAnimationError(f"opcode G2A não suportado: {opcode}")
        if key_count == 0:
            raise GustAnimationError(f"spline G2A[{index}] sem keyframes")
        if first_matrix > header.entry_count or key_count > header.entry_count - first_matrix:
            raise GustAnimationError(f"matrizes G2A[{index}] excedem entry_count")

        timing_bytes = key_count * 2
        timing_end = header.timing_base + header.timing_size
        if cursor + 8 + timing_bytes > timing_end:
            raise GustAnimationError(f"tempos G2A[{index}] excedem a seção de tempos")
        reader.require_range(cursor + 8, timing_bytes, f"tempos G2A[{index}]")
        key_times = tuple(
            reader.uint16(cursor + 8 + key * 2, f"tempo G2A[{index}][{key}]")
            for key in range(key_count)
        )
        cursor = _align_up(cursor + 8 + timing_bytes, 4)
        if cursor > header.timing_base + header.timing_size:
            raise GustAnimationError(f"alinhamento G2A[{index}] excede a seção de tempos")

        previous_time = -1
        for key, time in enumerate(key_times):
            if time > header.frame_count:
                raise GustAnimationError(f"tempo G2A[{index}][{key}] excede a duração")
            if time <= previous_time:
                raise GustAnimationError(f"tempos G2A[{index}] não estritamente crescentes")
            previous_time = time

        matrix_offset = header.quantized_base + first_matrix * 32
        reader.require_range(matrix_offset, key_count * 32, f"matrizes G2A[{index}]")
        matrices: list[MatrixRow] = []
        for key in range(key_count):
            row_offset = matrix_offset + key * 32
            rows = tuple(reader.uint64(row_offset + row * 8, f"matriz G2A[{index}][{key}]") for row in range(4))
            matrices.append((rows[0], rows[1], rows[2], rows[3]))
        splines.append(_G2ASpline(opcode, key_times, tuple(matrices)))
    return splines


def _sample_g2a(spline: _G2ASpline, fps: float) -> _Channel:
    matrices = spline.matrices
    key_times = spline.key_times
    if len(matrices) == 1:
        values: list[tuple[float, ...]] = [_decode_quantized_matrix(matrices[0], 0, 1)]
        times: tuple[float, ...] = (0.0,)
    else:
        sampled_times: list[float] = []
        sampled_values: list[tuple[float, ...]] = []
        # processG2A samples [key[k], key[k+1]) and holds the final value until
        # clip.duration. The last matrix is present in the file but unused.
        for index in range(len(matrices) - 1):
            span = key_times[index + 1] - key_times[index]
            for step in range(span):
                sampled_times.append((key_times[index] + step) / fps)
                sampled_values.append(_decode_quantized_matrix(matrices[index], step, span))
        times = tuple(sampled_times)
        values = sampled_values

    if spline.opcode == 0:
        # O quaternion axis-angle é a rotação local absoluta na mesma
        # convenção dos quaternions do G1MS/GLB. Conjugar (transpose
        # legado) emaranha os membros — validado visualmente com
        # render_poses.py nos clips reais (corrida/salto vs. nós).
        vectors: list[Float3] = [(value[0], value[1], value[2]) for value in values]
        values = [_axis_angle_to_quaternion(vector) for vector in vectors]
    return _Channel(times, tuple(values))


def _g2a_bone_ids(
    reader: _Reader,
    header: _G2AHeader,
    bone_id_to_name: dict[int, str],
) -> list[int]:
    """Reconstrói os IDs globais gravados módulo `wrap` (256 no v50).

    Sequências que começam acima de um múltiplo do wrap (ex.: IDs reais
    300–407 gravados como 44–151) nunca diminuem, então só o wrap por
    queda não basta. Quando um mapa de ossos é fornecido, o offset inicial
    é o que mais IDs presentes no esqueleto produz (empate: menor offset).
    Sem mapa, mantém-se o comportamento legado (offset inicial zero).
    """
    bone_count = header.bone_info_size // 4
    id_mask = 0xFF if header.version == 50 else 0x3FF
    id_wrap = 256 if header.version == 50 else 1024
    raw_ids = [
        (reader.uint32(header.bone_base + index * 4, f"bone info G2A[{index}]") >> 4)
        & id_mask
        for index in range(bone_count)
    ]

    def reconstruct(initial_offset: int) -> list[int]:
        offset = initial_offset
        last_id = -1
        reconstructed: list[int] = []
        for raw_bone_id in raw_ids:
            if raw_bone_id < last_id:
                offset += 1
            reconstructed.append(raw_bone_id + offset * id_wrap)
            last_id = raw_bone_id
        return reconstructed

    if not bone_id_to_name or not raw_ids:
        return reconstruct(0)
    max_offset = max(bone_id_to_name) // id_wrap
    best_ids = reconstruct(0)
    best_score = sum(1 for bone_id in best_ids if bone_id in bone_id_to_name)
    for candidate in range(1, max_offset + 1):
        candidate_ids = reconstruct(candidate)
        score = sum(1 for bone_id in candidate_ids if bone_id in bone_id_to_name)
        if score > best_score:
            best_ids = candidate_ids
            best_score = score
    return best_ids


def _decode_g2a(
    reader: _Reader,
    version_bytes: bytes,
    name: str,
    bone_id_to_name: dict[int, str],
) -> ClipData:
    header = _parse_g2a_header(reader, version_bytes)
    bone_count = header.bone_info_size // 4
    bone_ids = _g2a_bone_ids(reader, header, bone_id_to_name)
    tracks: list[TrackData] = []

    for index in range(bone_count):
        packed_bone_info = reader.uint32(
            header.bone_base + index * 4,
            f"bone info G2A[{index}]",
        )
        bone_id = bone_ids[index]

        splines = _parse_g2a_splines(reader, header, packed_bone_info)
        if not splines:
            continue
        track = _empty_track(_bone_name(bone_id, bone_id_to_name))
        seen_opcodes: set[int] = set()
        for spline in splines:
            if spline.opcode in seen_opcodes:
                raise GustAnimationError(f"canal G2A duplicado para o osso {bone_id}")
            seen_opcodes.add(spline.opcode)
            _set_channel(track, _G2A_CHANNELS[spline.opcode], _sample_g2a(spline, header.fps))
        tracks.append(track)

    return {
        "name": name,
        "duration": header.frame_count / header.fps,
        "tracks": tracks,
    }


def decode_animation(
    data: bytes,
    name: str,
    bone_id_to_name: dict[int, str],
) -> AnimationDocument:
    """Decode one complete little-endian G1A/G2A resource.

    Unmapped bone IDs are exported as decimal strings. Trailing bytes after the
    declared resource size are ignored, while truncated sections and all
    out-of-range offsets/counts raise GustAnimationError.
    """
    if not isinstance(data, bytes):
        raise TypeError("data deve ser bytes")
    if not isinstance(name, str) or not name:
        raise ValueError("name deve ser uma string não vazia")
    if not isinstance(bone_id_to_name, dict):
        raise TypeError("bone_id_to_name deve ser dict[int, str]")
    _validate_bone_map(bone_id_to_name)
    if len(data) < 12:
        raise GustAnimationError("arquivo de animação muito curto")

    magic = data[:4]
    if magic == b"_A1G":
        reader, _ = _open_section(data, magic)
        clip = _decode_g1a(reader, name, bone_id_to_name)
    elif magic == b"_A2G":
        reader, version = _open_section(data, magic)
        clip = _decode_g2a(reader, version, name, bone_id_to_name)
    else:
        raise GustAnimationError(f"formato não reconhecido: {magic!r}")

    return {
        "format": "mua3-authentic-gust-v1",
        "clip_count": 1,
        "clips": [clip],
    }


def decode_animation_file(
    path: str | Path,
    bone_id_to_name: dict[int, str],
) -> AnimationDocument:
    """Read and decode an animation file, using its stem as the clip name."""
    source = Path(path)
    return decode_animation(source.read_bytes(), source.stem, bone_id_to_name)


def _load_bones(path: Path | None) -> dict[int, str]:
    if path is None:
        return {}
    payload: object = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(payload, dict):
        raise TypeError("--bones deve conter um objeto JSON de ID -> nome")
    bones: dict[int, str] = {}
    for raw_id, raw_name in payload.items():
        if not isinstance(raw_id, str) or not raw_id.isascii() or not raw_id.isdecimal():
            raise ValueError(f"ID de osso inválido no JSON: {raw_id!r}")
        if not isinstance(raw_name, str) or not raw_name:
            raise ValueError(f"nome de osso inválido para ID {raw_id}")
        bone_id = int(raw_id, 10)
        if bone_id in bones:
            raise ValueError(f"ID de osso duplicado no JSON: {bone_id}")
        bones[bone_id] = raw_name
    return bones


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("files", nargs="+", type=Path, help="arquivos G1A/G2A")
    parser.add_argument("--bones", type=Path, help="JSON opcional com IDs inteiros e nomes dos ossos")
    parser.add_argument("--out", type=Path, required=True, help="diretório de saída ou arquivo .json único")
    args = parser.parse_args(argv)

    if len(args.files) > 1 and args.out.suffix.lower() == ".json":
        raise ValueError("--out deve ser um diretório quando há vários arquivos")
    outputs: list[Path] = []
    if len(args.files) == 1 and args.out.suffix.lower() == ".json":
        outputs = [args.out]
    else:
        outputs = [args.out / f"{source.stem}.json" for source in args.files]
        if len(set(outputs)) != len(outputs):
            raise ValueError("arquivos de entrada com o mesmo stem gerariam a mesma saída")

    bones = _load_bones(args.bones)
    for source, output in zip(args.files, outputs, strict=True):
        document = decode_animation_file(source, bones)
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(
            json.dumps(document, indent=2, ensure_ascii=False, allow_nan=False) + "\n",
            encoding="utf-8",
        )
        print(output)
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, TypeError, ValueError) as error:
        raise SystemExit(f"Erro: {error}") from error
