#!/usr/bin/env python3
"""Exporta modelos G1M de MUA3 para GLB 2.0, sem executar o ROM.

O parser de formato é carregado dinamicamente da cópia local auditada em
``_work/mua3-tools/MUA3_Tools/py_source``. Texturas G1T devem ser previamente
extraídas para um diretório contendo arquivos como ``0000.dds``/``0000.png``.
"""

from __future__ import annotations

import argparse
import importlib
import io
import json
import math
import struct
import subprocess
import sys
import threading
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from types import ModuleType
from typing import Any, Protocol, TextIO, TypeAlias, TypedDict, cast

import numpy as np
from numpy.typing import NDArray

ROOT_NAME = "MUA3_Rig_to_Mesh"
MODEL_SCALE = 0.01  # Gust usa centímetros; o viewer trabalha em metros.
DEFAULT_PARSER_ROOT = (
    Path(__file__).resolve().parents[2]
    / "_work"
    / "mua3-tools"
    / "MUA3_Tools"
    / "py_source"
)
GLB_MAGIC = b"glTF"
JSON_CHUNK_TYPE = 0x4E4F534A
BIN_CHUNK_TYPE = 0x004E4942
ARRAY_BUFFER = 34962
ELEMENT_ARRAY_BUFFER = 34963
PARSER_LOCK = threading.RLock()

Array: TypeAlias = NDArray[Any]
JsonScalar: TypeAlias = None | bool | int | float | str
JsonValue: TypeAlias = JsonScalar | list["JsonValue"] | dict[str, "JsonValue"]
JsonObject: TypeAlias = dict[str, JsonValue]
BoneNames: TypeAlias = Mapping[int, str] | Mapping[str, str]


class G1MFormatError(ValueError):
    """O arquivo G1M é inválido ou usa uma estrutura não suportada."""


class ExportStats(TypedDict):
    output: str
    glb_bytes: int
    binary_bytes: int
    geometry_chunks: int
    skeletons: int
    joints: int
    skins: int
    meshes: int
    primitives: int
    vertices: int
    triangles: int
    materials: int
    textures: int
    images: int
    source_submeshes: int
    skipped_submeshes: int
    lod0_only: bool
    rig_offset: list[float]
    rig_roots: list[str]
    rig_rest_rotations: dict[str, list[float]]
    warnings: list[str]


class SkeletonHeader(Protocol):
    jointCount: int


class Joint(Protocol):
    sx: float
    sy: float
    sz: float
    parentID: int
    rx: float
    ry: float
    rz: float
    rw: float
    px: float
    py: float
    pz: float


class Skeleton(Protocol):
    header: SkeletonHeader
    joints: list[Joint]
    localIDToGlobalID: dict[int, int]
    globalIDToLocalID: dict[int, int]
    bIsInternal: bool


class VertexAttribute(Protocol):
    bufferID: int
    offset: int
    dataType: int
    semantic: str
    layer: int


class VertexAttributeSet(Protocol):
    vBufferIndices: tuple[int, ...]
    attributes: list[VertexAttribute]


class VertexBuffer(Protocol):
    stride: int
    count: int
    offset: int


class IndexBuffer(Protocol):
    count: int
    dataType: int
    bitwidth: int
    offset: int


class PaletteEntry(Protocol):
    jointIndex: int


class JointPalette(Protocol):
    joints: list[PaletteEntry]


class TextureReference(Protocol):
    index: int
    layer: int
    textureType: int
    subtype: int
    tileModeX: int
    tileModeY: int


class Material(Protocol):
    IDStart: int
    idxType: int
    primType: int
    g1mgTextures: list[TextureReference]


class Submesh(Protocol):
    submeshType: int
    vertexBufferIndex: int
    bonePaletteIndex: int
    materialIndex: int
    indexBufferIndex: int
    indexBufferPrimType: int
    vertexBufferOffset: int
    vertexCount: int
    indexBufferOffset: int
    indexCount: int


class MeshInfo(Protocol):
    name: str
    meshType: int
    indices: tuple[int, ...]


class MeshGroup(Protocol):
    LOD: int
    meshes: list[MeshInfo]


class Geometry(Protocol):
    materials: list[Material]
    vertex_buffers: list[VertexBuffer]
    vertexAttributeSets: list[VertexAttributeSet]
    joint_palettes: list[JointPalette]
    index_buffers: list[IndexBuffer]
    submeshes: list[Submesh]
    meshGroups: list[MeshGroup]


@dataclass(frozen=True)
class ParsedG1M:
    data: bytes
    geometries: list[Geometry]
    skeletons: list[Skeleton]
    skeleton: Skeleton | None
    endian: str


@dataclass(frozen=True)
class G1MChunk:
    magic: bytes
    version: int
    size: int
    offset: int
    data: bytes


@dataclass(frozen=True)
class VertexFormat:
    dtype: np.dtype[Any]
    size: int
    normalized: bool = False


@dataclass
class SkeletonExport:
    nodes: list[JsonObject]
    roots: list[int]
    absolute_matrices: list[Array]
    names: list[str]


@dataclass
class ExportContext:
    warnings: list[str]
    _seen_warnings: set[str]

    def warn(self, message: str) -> None:
        if message not in self._seen_warnings:
            self._seen_warnings.add(message)
            self.warnings.append(message)


@lru_cache(maxsize=1)
def load_g1m_parsers() -> tuple[ModuleType, ModuleType]:
    """Carrega somente os dois módulos de formato locais auditados."""
    py_source = DEFAULT_PARSER_ROOT.resolve()
    expected_g1m = (py_source / "CLI" / "lib" / "lib_g1m.py").resolve()
    expected_gust = (py_source / "CLI" / "lib" / "lib_gust.py").resolve()
    if not expected_g1m.is_file() or not expected_gust.is_file():
        raise FileNotFoundError(f"Parsers G1M locais não encontrados em {py_source}")

    path_text = str(py_source)
    sys_path = cast(list[str], vars(sys)["path"])
    if path_text not in sys_path:
        sys_path.insert(0, path_text)
    importlib.invalidate_caches()
    try:
        g1m_module = importlib.import_module("CLI.lib.lib_g1m")
        gust_module = importlib.import_module("CLI.lib.lib_gust")
    except ImportError as error:
        raise ImportError(
            "Falha ao importar os parsers locais; NumPy é obrigatório"
        ) from error

    g1m_file = Path(getattr(g1m_module, "__file__", "")).resolve()
    gust_file = Path(getattr(gust_module, "__file__", "")).resolve()
    if g1m_file != expected_g1m or gust_file != expected_gust:
        raise ImportError(
            "CLI.lib.resolveu para fora da cópia local auditada; "
            "remova módulos CLI conflitantes do processo"
        )
    return g1m_module, gust_module


def _read_g1m_chunks(data: bytes) -> tuple[int, list[G1MChunk]]:
    if len(data) < 24:
        raise G1MFormatError("G1M truncado: cabeçalho principal tem menos de 24 bytes")
    _, gust_module = load_g1m_parsers()
    if data[:4] not in {b"_M1G", b"G1M_"}:
        raise G1MFormatError("Magic inválido: esperado _M1G/G1M_")
    gust_module.setEndianMagic(data[:4])
    endian = str(gust_module.E)
    version, _declared_size, first_chunk_offset, _reserved, chunk_count = struct.unpack_from(
        endian + "4s5I", data, 0
    )[1:]
    if chunk_count > 1_000_000:
        raise G1MFormatError("Número de chunks G1M excede o limite")
    if first_chunk_offset < 24 or first_chunk_offset > len(data):
        raise G1MFormatError("Offset do primeiro chunk fora do arquivo")

    chunks: list[G1MChunk] = []
    position = first_chunk_offset
    for chunk_index in range(chunk_count):
        if position + 12 > len(data):
            raise G1MFormatError(f"Cabeçalho do chunk {chunk_index} truncado")
        magic, chunk_version, chunk_size = struct.unpack_from(
            endian + "4s2I", data, position
        )
        if chunk_size < 12 or position + chunk_size > len(data):
            raise G1MFormatError(f"Tamanho inválido no chunk {chunk_index}")
        chunks.append(G1MChunk(magic, chunk_version, chunk_size, position, data[position : position + chunk_size]))
        position += chunk_size
    return version, chunks


def _parse_g1m(data: bytes) -> ParsedG1M:
    g1m_module, gust_module = load_g1m_parsers()
    gust_module.setEndianMagic(data[:4])
    endian = str(gust_module.E)
    _, chunks = _read_g1m_chunks(data)
    geometries: list[Geometry] = []
    skeletons: list[Skeleton] = []
    with PARSER_LOCK:
        # O parser usa E como estado global; o lock também protege exportações concorrentes.
        gust_module.setEndianMagic(data[:4])
        for chunk in chunks:
            position = chunk.offset
            if endian == "<":
                chunk_magic = gust_module.GUST_MAGICS.get(chunk.magic)
            else:
                try:
                    chunk_magic = chunk.magic.decode("ascii")
                except UnicodeDecodeError as error:
                    raise G1MFormatError("Magic de chunk não ASCII") from error
            try:
                if chunk_magic == "G1MG":
                    header_format = g1m_module.G1MG_HEADER_STRUCT.format
                    values = struct.unpack_from(
                        endian + "4s2I" + header_format, data, position
                    )
                    geometry = cast(Geometry, g1m_module.G1MG(*values, data, position))
                    geometries.append(geometry)
                elif chunk_magic == "G1MS":
                    skeletons.append(
                        cast(Skeleton, g1m_module.G1MS(data, position, chunk.version))
                    )
            except (struct.error, IndexError, KeyError, UnicodeDecodeError) as error:
                raise G1MFormatError(
                    f"Falha ao interpretar chunk {chunk_magic!r}: {error}"
                ) from error

    if not geometries:
        raise G1MFormatError("Nenhum chunk G1MG encontrado")
    skeleton = next((item for item in skeletons if item.bIsInternal), None)
    if skeleton is None and skeletons:
        skeleton = skeletons[0]
    return ParsedG1M(data, geometries, skeletons, skeleton, endian)


def combine_g1m_bundle(skeleton_path: str | Path, geometry_paths: Sequence[str | Path]) -> bytes:
    """Combina um G1MS interno com G1MGs separados em um container G1M válido."""
    skeleton_source = Path(skeleton_path)
    geometry_sources = [Path(path) for path in geometry_paths]
    if not geometry_sources:
        raise ValueError("O bundle G1M precisa de pelo menos uma geometria")
    for source in (skeleton_source, *geometry_sources):
        if not source.is_file():
            raise FileNotFoundError(source)

    skeleton_data = skeleton_source.read_bytes()
    if skeleton_data[:4] != b"_M1G":
        raise G1MFormatError("O esqueleto do bundle precisa ser little-endian _M1G")
    version, skeleton_chunks = _read_g1m_chunks(skeleton_data)
    skeleton_chunk = next((chunk for chunk in skeleton_chunks if chunk.magic == b"SM1G"), None)
    if skeleton_chunk is None:
        raise G1MFormatError(f"G1M sem esqueleto: {skeleton_source}")

    geometry_chunks: list[G1MChunk] = []
    for source in geometry_sources:
        data = source.read_bytes()
        if data[:4] != b"_M1G":
            raise G1MFormatError(f"Geometria do bundle precisa ser little-endian _M1G: {source}")
        _, chunks = _read_g1m_chunks(data)
        selected = [chunk for chunk in chunks if chunk.magic == b"GM1G"]
        if not selected:
            raise G1MFormatError(f"G1M sem geometria: {source}")
        geometry_chunks.extend(selected)

    payload = skeleton_chunk.data + b"".join(chunk.data for chunk in geometry_chunks)
    header = struct.pack(
        "<4s5I", b"_M1G", version, 24 + len(payload), 24, 0, 1 + len(geometry_chunks)
    )
    return header + payload


def _vertex_format(data_type: int, endian: str) -> VertexFormat:
    formats: dict[int, tuple[str, int, bool]] = {
        0x00: ("f4", 1, False),
        0x01: ("f4", 2, False),
        0x02: ("f4", 3, False),
        0x03: ("f4", 4, False),
        0x05: ("u1", 4, False),
        0x07: ("u2", 4, False),
        0x09: ("u4", 4, False),
        0x0A: ("f2", 2, False),
        0x0B: ("f2", 4, False),
        0x0D: ("u1", 4, True),
    }
    if data_type not in formats:
        raise G1MFormatError(f"Formato de vértice não suportado: 0x{data_type:02x}")
    code, size, normalized = formats[data_type]
    return VertexFormat(np.dtype(endian + code), size, normalized)


def _read_attribute(
    data: bytes,
    attribute: VertexAttribute,
    attribute_set: VertexAttributeSet,
    vertex_buffers: list[VertexBuffer],
    start: int,
    count: int,
    endian: str,
) -> Array:
    if attribute.bufferID >= len(attribute_set.vBufferIndices):
        raise G1MFormatError("bufferID de atributo fora da tabela")
    buffer_index = attribute_set.vBufferIndices[attribute.bufferID]
    if buffer_index >= len(vertex_buffers):
        raise G1MFormatError("Índice de vertex buffer fora da tabela")
    vertex_buffer = vertex_buffers[buffer_index]
    fmt = _vertex_format(attribute.dataType, endian)
    if vertex_buffer.stride <= 0 or vertex_buffer.stride % fmt.dtype.itemsize:
        raise G1MFormatError("Stride de vertex buffer incompatível com o formato")
    if attribute.offset % fmt.dtype.itemsize:
        raise G1MFormatError("Offset de atributo não alinhado ao componente")
    if count < 0 or start < 0 or start + count > vertex_buffer.count:
        raise G1MFormatError("Subrange de vértices fora do vertex buffer")

    items_per_vertex = vertex_buffer.stride // fmt.dtype.itemsize
    component_offset = attribute.offset // fmt.dtype.itemsize
    if component_offset + fmt.size > items_per_vertex:
        raise G1MFormatError("Atributo ultrapassa o stride do vertex buffer")
    item_count = vertex_buffer.count * items_per_vertex
    try:
        raw = np.frombuffer(
            data, dtype=fmt.dtype, count=item_count, offset=vertex_buffer.offset
        ).reshape(vertex_buffer.count, items_per_vertex)
    except (ValueError, TypeError) as error:
        raise G1MFormatError("Vertex buffer truncado ou offset inválido") from error
    return raw[start : start + count, component_offset : component_offset + fmt.size]


def triangle_strip_to_list(
    indices: Sequence[int], vertex_count: int | None = None
) -> list[int]:
    """Converte um triangle strip preservando a orientação alternada."""
    if len(indices) < 3:
        raise ValueError("Triangle strip precisa de pelo menos 3 índices")
    values = [int(index) for index in indices]
    if any(index < 0 for index in values):
        raise ValueError("Triangle strip contém índice negativo")
    if vertex_count is not None and any(index >= vertex_count for index in values):
        raise ValueError("Triangle strip contém índice fora do submesh")
    output: list[int] = []
    for triangle in range(len(values) - 2):
        first, second, third = values[triangle : triangle + 3]
        if triangle % 2:
            output.extend((second, first, third))
        else:
            output.extend((first, second, third))
    return output


def _triangle_list(indices: Sequence[int], vertex_count: int) -> list[int]:
    values = [int(index) for index in indices]
    if len(values) % 3:
        raise ValueError("Triangle list tem índice count não divisível por 3")
    if any(index < 0 or index >= vertex_count for index in values):
        raise ValueError("Triangle list contém índice fora do submesh")
    return values


def accessor_bounds(values: Array) -> dict[str, list[float]]:
    """Calcula min/max exatos de um accessor posicional já convertido para float32."""
    array = np.asarray(values)
    if array.ndim != 2 or array.shape[0] == 0 or array.shape[1] == 0:
        raise ValueError("Bounds de accessor exigem array não vazio NxM")
    if not np.isfinite(array).all():
        raise ValueError("Bounds de accessor não aceitam NaN/infinito")
    minima = np.min(array, axis=0)
    maxima = np.max(array, axis=0)
    return {
        "min": [float(value) for value in minima],
        "max": [float(value) for value in maxima],
    }


class GLBBinary:
    """Acumula BIN, bufferViews e accessors alinhados para um GLB."""

    def __init__(self) -> None:
        self.data = bytearray()
        self.buffer_views: list[JsonObject] = []
        self.accessors: list[JsonObject] = []

    def add_view(self, data: bytes, target: int | None = None) -> int:
        while len(self.data) % 4:
            self.data.append(0)
        offset = len(self.data)
        self.data.extend(data)
        view: JsonObject = {
            "buffer": 0,
            "byteOffset": offset,
            "byteLength": len(data),
        }
        if target is not None:
            view["target"] = target
        self.buffer_views.append(view)
        return len(self.buffer_views) - 1

    def add_accessor(
        self,
        values: Array,
        component_type: int,
        accessor_type: str,
        *,
        normalized: bool = False,
        target: int | None = None,
        with_bounds: bool = False,
    ) -> int:
        array = np.ascontiguousarray(values)
        if array.ndim == 0 or array.shape[0] == 0:
            raise ValueError("Accessor não pode ser vazio")
        array = array.astype(array.dtype.newbyteorder("<"), copy=False)
        view_index = self.add_view(array.tobytes(order="C"), target)
        accessor: JsonObject = {
            "bufferView": view_index,
            "componentType": component_type,
            "count": int(array.shape[0]),
            "type": accessor_type,
        }
        if normalized:
            accessor["normalized"] = True
        if with_bounds:
            accessor.update(cast(JsonObject, accessor_bounds(array)))
        self.accessors.append(accessor)
        return len(self.accessors) - 1


def pack_glb(document: Mapping[str, JsonValue], binary: bytes) -> bytes:
    """Empacota documento glTF e BIN no container binário GLB 2.0."""
    json_bytes = json.dumps(
        dict(document), ensure_ascii=False, allow_nan=False, separators=(",", ":")
    ).encode("utf-8")
    json_bytes += b" " * ((-len(json_bytes)) % 4)
    binary_chunk = bytes(binary) + b"\x00" * ((-len(binary)) % 4)
    total_length = 12 + 8 + len(json_bytes) + 8 + len(binary_chunk)
    header = struct.pack("<4sII", GLB_MAGIC, 2, total_length)
    json_header = struct.pack("<II", len(json_bytes), JSON_CHUNK_TYPE)
    bin_header = struct.pack("<II", len(binary_chunk), BIN_CHUNK_TYPE)
    return header + json_header + json_bytes + bin_header + binary_chunk


def _bc_color_palette(c0: np.ndarray, c1: np.ndarray) -> np.ndarray:
    """Paleta BC1 de dois endpoints RGB565 (arrays uint16) -> (..., 4, 3) float."""

    def expand(c: np.ndarray) -> np.ndarray:
        r = ((c >> 11) & 0x1F).astype(np.float32) * 255.0 / 31.0
        g = ((c >> 5) & 0x3F).astype(np.float32) * 255.0 / 63.0
        b = (c & 0x1F).astype(np.float32) * 255.0 / 31.0
        return np.stack([r, g, b], axis=-1)

    col0 = expand(c0)
    col1 = expand(c1)
    return np.stack([col0, col1, (2 * col0 + col1) / 3, (col0 + 2 * col1) / 3], axis=-2)


def _decode_bc_dx10_dds(data: bytes) -> bytes | None:
    """Decodifica DDS DX10 BC1/BC2/BC3 (71–78), que Pillow/ImageMagick recusam."""
    if len(data) < 148 or data[:4] != b"DDS " or data[84:88] != b"DX10":
        return None
    dxgi_format, = struct.unpack_from("<I", data, 128)
    width, height = struct.unpack_from("<II", data, 12)
    if width == 0 or height == 0 or width % 4 or height % 4:
        return None
    blocks_x = width // 4
    blocks_y = height // 4
    nblocks = blocks_x * blocks_y
    if dxgi_format in (71, 72):
        block_bytes = 8
        kind = "bc1"
    elif dxgi_format in (74, 75):
        block_bytes = 16
        kind = "bc2"
    elif dxgi_format in (77, 78):
        block_bytes = 16
        kind = "bc3"
    else:
        return None
    payload = data[148 : 148 + nblocks * block_bytes]
    if len(payload) < nblocks * block_bytes:
        return None
    raw = np.frombuffer(payload, dtype=np.uint8).reshape(nblocks, block_bytes)
    color_offset = 0 if kind == "bc1" else 8
    color = raw[:, color_offset : color_offset + 8]
    c0 = color[:, 0].astype(np.uint16) | (color[:, 1].astype(np.uint16) << 8)
    c1 = color[:, 2].astype(np.uint16) | (color[:, 3].astype(np.uint16) << 8)
    palette = _bc_color_palette(c0, c1)
    indices = np.zeros((nblocks, 16), dtype=np.int64)
    for pixel in range(16):
        byte = 4 + pixel // 4
        indices[:, pixel] = (color[:, byte] >> ((pixel % 4) * 2)) & 3
    rgba = palette[np.arange(nblocks)[:, None], indices]  # (n, 16, 3)
    alpha = np.full((nblocks, 16), 255.0, dtype=np.float32)
    if kind == "bc2":
        nibbles = np.stack(
            [raw[:, pixel // 2] >> (4 * (pixel % 2)) & 0xF for pixel in range(16)], axis=1
        )
        alpha = nibbles.astype(np.float32) * 17.0
    elif kind == "bc3":
        a0 = raw[:, 0].astype(np.float32)
        a1 = raw[:, 1].astype(np.float32)
        packed = raw[:, 2:8].astype(np.uint64)
        bits = (
            packed[:, 0] | (packed[:, 1] << 8) | (packed[:, 2] << 16)
            | (packed[:, 3] << 24) | (packed[:, 4] << 32) | (packed[:, 5] << 40)
        )
        alpha_indices = np.stack(
            [(bits >> (3 * pixel)) & 7 for pixel in range(16)], axis=1
        )
        # a0 <= a1: 4 intermediários + 0/255. a0 > a1: 6 intermediários (7 degraus).
        palette_le = np.stack(
            [
                a0,
                a1,
                (4 * a0 + a1) / 5,
                (3 * a0 + 2 * a1) / 5,
                (2 * a0 + 3 * a1) / 5,
                (a0 + 4 * a1) / 5,
                np.zeros_like(a0),
                np.full_like(a0, 255.0),
            ],
            axis=1,
        )
        palette_gt = np.stack(
            [
                a0,
                a1,
                (6 * a0 + a1) / 7,
                (5 * a0 + 2 * a1) / 7,
                (4 * a0 + 3 * a1) / 7,
                (3 * a0 + 4 * a1) / 7,
                (2 * a0 + 5 * a1) / 7,
                (a0 + 6 * a1) / 7,
            ],
            axis=1,
        )
        chosen = np.where((a0 > a1)[:, None], palette_gt, palette_le)
        alpha = chosen[np.arange(nblocks)[:, None], alpha_indices]
    image_rgba = np.zeros((height, width, 4), dtype=np.uint8)
    blocks_rgba = np.concatenate(
        [rgba, alpha[:, :, None]], axis=2
    ).astype(np.uint8).reshape(blocks_y, blocks_x, 4, 4, 4)
    image_rgba = blocks_rgba.transpose(0, 2, 1, 3, 4).reshape(height, width, 4)
    try:
        pillow_image = importlib.import_module("PIL.Image")
    except ImportError:
        return None
    image = pillow_image.fromarray(np.ascontiguousarray(image_rgba), mode="RGBA")
    output = io.BytesIO()
    image.save(output, format="PNG")
    return bytes(output.getbuffer())


def _decode_uncompressed_dx10_dds(data: bytes) -> bytes | None:
    """Decodifica DDS DX10 B8G8R8A8 (87/91) sem compressão, via NumPy+Pillow."""
    if len(data) < 148 or data[:4] != b"DDS " or data[84:88] != b"DX10":
        return None
    dxgi_format, = struct.unpack_from("<I", data, 128)
    if dxgi_format not in (87, 91):
        return None
    width, height = struct.unpack_from("<II", data, 12)
    needed = width * height * 4
    raw = data[148 : 148 + needed]
    if len(raw) < needed:
        return None
    try:
        pillow_image = importlib.import_module("PIL.Image")
    except ImportError:
        return None
    pixels = np.frombuffer(raw, dtype=np.uint8).reshape(height, width, 4)
    rgba = np.ascontiguousarray(pixels[:, :, [2, 1, 0, 3]])
    image = pillow_image.fromarray(rgba, mode="RGBA")
    output = io.BytesIO()
    image.save(output, format="PNG")
    return bytes(output.getbuffer())


def _image_to_png(path: Path) -> bytes:
    """Converte uma imagem em PNG usando Pillow e, para DDS, magick em fallback."""
    try:
        pillow_image = importlib.import_module("PIL.Image")
    except ImportError:
        pillow_image = None

    if pillow_image is not None:
        try:
            with pillow_image.open(path) as source:
                rgba = source.convert("RGBA")
                output = io.BytesIO()
                rgba.save(output, format="PNG")
                return bytes(output.getbuffer())
        except (OSError, ValueError, NotImplementedError):
            # Pillow levanta NotImplementedError para formatos DXGI BC4-BC7;
            # nesses casos o fallback é o ImageMagick abaixo.
            if path.suffix.casefold() != ".dds":
                raise

    if path.suffix.casefold() != ".dds":
        raise ValueError(f"Não foi possível converter {path.name} em PNG")
    decoded = _decode_uncompressed_dx10_dds(path.read_bytes())
    if decoded is not None:
        return decoded
    decoded = _decode_bc_dx10_dds(path.read_bytes())
    if decoded is not None:
        return decoded
    try:
        result = subprocess.run(
            ["magick", str(path), "png:-"],
            capture_output=True,
            check=False,
            timeout=120,
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        raise ValueError(f"Fallback ImageMagick falhou para {path.name}") from error
    if result.returncode != 0 or not result.stdout.startswith(b"\x89PNG\r\n\x1a\n"):
        message = result.stderr.decode("utf-8", errors="replace").strip()
        raise ValueError(f"ImageMagick não gerou PNG para {path.name}: {message}")
    return bytes(result.stdout)


def _find_texture(texture_dir: Path, index: int) -> Path | None:
    supported = {".dds", ".png", ".jpg", ".jpeg", ".webp", ".tga", ".bmp"}
    for width in (4, 3, 5, 2, 6, 1):
        for suffix in sorted(supported):
            candidate = texture_dir / f"{index:0{width}d}{suffix}"
            if candidate.is_file():
                return candidate
            upper = texture_dir / f"{index:0{width}d}{suffix.upper()}"
            if upper.is_file():
                return upper
    return None


def _normalise_bone_names(names: BoneNames | None) -> dict[int, str]:
    if names is None:
        return {}
    output: dict[int, str] = {}
    for raw_id, raw_name in names.items():
        if isinstance(raw_id, int):
            global_id = raw_id
        elif raw_id.isdecimal():
            global_id = int(raw_id, 10)
        else:
            try:
                global_id = int(raw_id, 0)
            except ValueError as error:
                raise ValueError(f"ID de osso inválido no JSON: {raw_id!r}") from error
        if global_id < 0 or not isinstance(raw_name, str) or not raw_name.strip():
            raise ValueError(f"Nome inválido para o osso {global_id}")
        name = raw_name.strip()
        if global_id in output and output[global_id] != name:
            raise ValueError(f"ID de osso duplicado: {global_id}")
        output[global_id] = name
    return output


def load_bone_names_json(path: str | Path) -> dict[int, str]:
    """Lê um OID JSON direto ou os formatos ``bones``/``global_to_oid``."""
    source = Path(path)
    with source.open("r", encoding="utf-8") as stream:
        payload = json.load(stream)
    if not isinstance(payload, dict):
        raise TypeError("OID JSON deve conter um objeto")
    for key in ("bones", "global_to_oid"):
        nested = payload.get(key)
        if isinstance(nested, dict):
            payload = nested
            break
    if not all(isinstance(value, str) for value in payload.values()):
        raise ValueError("OID JSON deve mapear IDs para nomes de string")
    return _normalise_bone_names(cast(BoneNames, payload))


def _quaternion_matrix(w: float, x: float, y: float, z: float) -> Array:
    norm = math.sqrt(w * w + x * x + y * y + z * z)
    if not math.isfinite(norm) or norm < 1e-12:
        raise G1MFormatError("Quaternion de osso inválido")
    w, x, y, z = w / norm, x / norm, y / norm, z / norm
    return np.array(
        [
            [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), 0.0],
            [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), 0.0],
            [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y), 0.0],
            [0.0, 0.0, 0.0, 1.0],
        ],
        dtype=np.float32,
    )


def _model_min_y(parsed: ParsedG1M, context: ExportContext) -> float | None:
    """Menor Y (já em metros) entre todas as POSITION exportadas.

    O G1MS tem origem nos pés e o eixo de altura no -Z; o G1MG tem origem no
    centro do corpo e altura no +Y. O nó raiz precisa girar o esqueleto e
    deslocá-lo para o pés coincidirem com os vértices.
    """
    minimum: float | None = None
    for geometry_index, geometry in enumerate(parsed.geometries):
        selected, _lod0_only = _select_submeshes(geometry, geometry_index, context)
        for submesh_index, submesh, _mesh_name in selected:
            if submesh.vertexCount <= 0 or submesh.indexCount <= 0:
                continue
            if submesh.vertexBufferIndex >= len(geometry.vertexAttributeSets):
                continue
            attribute_set = geometry.vertexAttributeSets[submesh.vertexBufferIndex]
            for attribute in attribute_set.attributes:
                if str(attribute.semantic) != "POSITION" or int(attribute.layer) != 0:
                    continue
                try:
                    values = _read_attribute(
                        parsed.data,
                        attribute,
                        attribute_set,
                        geometry.vertex_buffers,
                        submesh.vertexBufferOffset,
                        submesh.vertexCount,
                        parsed.endian,
                    )
                except G1MFormatError:
                    context.warn(
                        f"Submesh {submesh_index}: POSITION ilegível no cálculo do offset"
                    )
                    continue
                if values.shape[1] < 3 or values.size == 0:
                    continue
                current = float(np.min(values[:, 1]) * MODEL_SCALE)
                minimum = current if minimum is None else min(minimum, current)
    return minimum


def _root_matrix(min_y: float) -> Array:
    """Transformação que leva o esqueleto G1MS para o espaço da malha G1MG.

    O G1MS já usa +Y como altura, mas sua origem fica nos pés; o G1MG tem
    origem no centro do corpo. Basta deslocar em Y até os pés coincidirem —
    qualquer rotação aqui deitaria o rig (era o bug dos ossos deitados).
    """
    matrix = np.eye(4, dtype=np.float64)
    matrix[1, 3] = min_y
    return matrix


def _decompose_matrix(
    matrix: Array,
) -> tuple[list[float], list[float], list[float]]:
    """Divide uma matriz 4x4 em translação, quaternion (xyzw) e escala."""
    translation = [float(value) for value in matrix[:3, 3]]
    basis = np.array(matrix[:3, :3], dtype=np.float64)
    scale = [float(np.linalg.norm(basis[:, column])) for column in range(3)]
    if float(np.linalg.det(basis)) < 0.0:
        scale[0] = -scale[0]
    rotation = np.eye(3, dtype=np.float64)
    for column in range(3):
        if scale[column] != 0.0:
            rotation[:, column] = basis[:, column] / scale[column]
    trace = rotation[0, 0] + rotation[1, 1] + rotation[2, 2]
    if trace > 0.0:
        root = math.sqrt(trace + 1.0) * 2.0
        w = 0.25 * root
        x = (rotation[2, 1] - rotation[1, 2]) / root
        y = (rotation[0, 2] - rotation[2, 0]) / root
        z = (rotation[1, 0] - rotation[0, 1]) / root
    elif rotation[0, 0] > rotation[1, 1] and rotation[0, 0] > rotation[2, 2]:
        root = math.sqrt(1.0 + rotation[0, 0] - rotation[1, 1] - rotation[2, 2]) * 2.0
        w = (rotation[2, 1] - rotation[1, 2]) / root
        x = 0.25 * root
        y = (rotation[0, 1] + rotation[1, 0]) / root
        z = (rotation[0, 2] + rotation[2, 0]) / root
    elif rotation[1, 1] > rotation[2, 2]:
        root = math.sqrt(1.0 + rotation[1, 1] - rotation[0, 0] - rotation[2, 2]) * 2.0
        w = (rotation[0, 2] - rotation[2, 0]) / root
        x = (rotation[0, 1] + rotation[1, 0]) / root
        y = 0.25 * root
        z = (rotation[1, 2] + rotation[2, 1]) / root
    else:
        root = math.sqrt(1.0 + rotation[2, 2] - rotation[0, 0] - rotation[1, 1]) * 2.0
        w = (rotation[1, 0] - rotation[0, 1]) / root
        x = (rotation[0, 2] + rotation[2, 0]) / root
        y = (rotation[1, 2] + rotation[2, 1]) / root
        z = 0.25 * root
    norm = math.sqrt(w * w + x * x + y * y + z * z)
    if not math.isfinite(norm) or norm < 1e-12:
        raise G1MFormatError("Escala degenerada no osso")
    return translation, [x / norm, y / norm, z / norm, w / norm], scale


def _build_skeleton(
    skeleton: Skeleton,
    bone_names: BoneNames | None,
    alignment: Array,
) -> SkeletonExport:
    names_by_global = _normalise_bone_names(bone_names)
    used_names = {ROOT_NAME}
    nodes: list[JsonObject] = []
    names: list[str] = []
    parents: list[int | None] = []

    for local_id, joint in enumerate(skeleton.joints):
        global_id = int(skeleton.localIDToGlobalID.get(local_id, local_id))
        base_name = names_by_global.get(global_id, f"bone_{global_id}")
        name = base_name
        suffix = 2
        while name in used_names:
            name = f"{base_name}_{suffix}"
            suffix += 1
        used_names.add(name)
        names.append(name)

        parent_value = int(joint.parentID) & 0xFFFFFFFF
        if parent_value in (0xFFFFFFFF, 0x80000000):
            parent = None
        elif parent_value & 0x80000000:
            raise G1MFormatError(f"Osso {name} referencia um esqueleto externo ausente")
        elif parent_value >= len(skeleton.joints):
            raise G1MFormatError(f"ParentID fora do esqueleto no osso {name}")
        else:
            parent = parent_value
        parents.append(parent)

        w, x, y, z = float(joint.rw), float(joint.rx), float(joint.ry), float(joint.rz)
        norm = math.sqrt(w * w + x * x + y * y + z * z)
        if not math.isfinite(norm) or norm < 1e-12:
            raise G1MFormatError(f"Quaternion inválido no osso {name}")
        node: JsonObject = {"name": name}
        nodes.append(node)

    roots: list[int] = []
    for local_id, parent in enumerate(parents):
        node_index = local_id + 1  # o nó 0 é a conversão de eixos
        if parent is None:
            roots.append(node_index)
        else:
            children = cast(list[JsonValue], nodes[parent].setdefault("children", []))
            children.append(node_index)

    absolute: list[Array | None] = [None] * len(nodes)
    visiting: set[int] = set()

    def resolve(local_id: int) -> Array:
        existing = absolute[local_id]
        if existing is not None:
            return existing
        if local_id in visiting:
            raise G1MFormatError("Ciclo na hierarquia do esqueleto")
        visiting.add(local_id)
        joint = skeleton.joints[local_id]
        local = _quaternion_matrix(joint.rw, joint.rx, joint.ry, joint.rz)
        local[:3, :3] = local[:3, :3] @ np.diag([joint.sx, joint.sy, joint.sz]).astype(
            np.float32
        )
        local[:3, 3] = [
            joint.px * MODEL_SCALE,
            joint.py * MODEL_SCALE,
            joint.pz * MODEL_SCALE,
        ]
        parent = parents[local_id]
        matrix = local if parent is None else resolve(parent) @ local
        if not np.isfinite(matrix).all():
            raise G1MFormatError(f"Matriz não finita no osso {names[local_id]}")
        absolute[local_id] = matrix
        visiting.remove(local_id)
        return matrix

    raw_matrices = [resolve(index) for index in range(len(nodes))]

    # O G1MS usa -Z como altura e origem nos pés; o G1MG usa +Y com origem no
    # centro. Assar a conversão nos ossos deixa o nó raiz identidade e mantém
    # esqueleto e malha no mesmo espaço — evita gambiarra no viewer.
    aligned = [alignment @ matrix for matrix in raw_matrices]
    for local_id, node in enumerate(nodes):
        parent = parents[local_id]
        local = (
            aligned[local_id]
            if parent is None
            else np.linalg.inv(aligned[parent]) @ aligned[local_id]
        )
        translation, rotation, scale = _decompose_matrix(local)
        if not all(math.isfinite(value) for value in translation + rotation + scale):
            raise G1MFormatError(f"TRS não finito no osso {names[local_id]}")
        node["rotation"] = cast(list[JsonValue], rotation)
        if max(abs(value) for value in translation) > 1e-9:
            node["translation"] = cast(list[JsonValue], translation)
        if max(abs(value - 1.0) for value in scale) > 1e-9:
            node["scale"] = cast(list[JsonValue], scale)

    return SkeletonExport(nodes, roots, aligned, names)


def _build_materials(
    geometries: list[Geometry],
    texture_dir: Path | None,
    binary: GLBBinary,
    context: ExportContext,
) -> tuple[list[JsonObject], list[JsonObject], list[JsonObject], list[JsonObject]]:
    materials: list[JsonObject] = []
    textures: list[JsonObject] = []
    images: list[JsonObject] = []
    texture_cache: dict[int, int | None] = {}
    samplers: list[JsonObject] = [
        {"magFilter": 9729, "minFilter": 9729, "wrapS": 10497, "wrapT": 10497}
    ]
    if texture_dir is not None and not texture_dir.is_dir():
        raise FileNotFoundError(f"Diretório de texturas não encontrado: {texture_dir}")

    def image_for(index: int) -> int | None:
        if index in texture_cache:
            return texture_cache[index]
        if texture_dir is None:
            context.warn(f"Textura G1T {index} omitida: --textures não informado")
            texture_cache[index] = None
            return None
        path = _find_texture(texture_dir, index)
        if path is None:
            context.warn(f"Textura G1T {index} não encontrada em {texture_dir}")
            texture_cache[index] = None
            return None
        try:
            png = _image_to_png(path)
        except ValueError as error:
            context.warn(str(error))
            texture_cache[index] = None
            return None
        view_index = binary.add_view(png)
        image_index = len(images)
        images.append(
            {
                "bufferView": view_index,
                "mimeType": "image/png",
                "name": f"g1t_{index:04d}",
            }
        )
        texture_cache[index] = image_index
        return image_index

    # Papéis de textura do G1MM conforme ``MUA3_Blender_import.py``.
    # 0 = especular, 1 = difusa, 2 = máscara R:especular/B:metal/G:?, 3 = normal,
    # 5 = oclusão (canal R), 19 = emissiva, 38 = desconhecida, 61 = máscara alpha.
    unmapped_roles: dict[int, str] = {
        0: "specular",
        2: "specular_metal_mask",
        61: "alpha_mask",
    }
    emissive_types = {19}
    mapped_types = {1, 3, 5} | emissive_types

    for geometry_index, geometry in enumerate(geometries):
        for material_index, source in enumerate(geometry.materials):
            material: JsonObject = {
                "name": f"Material_{geometry_index}_{material_index}",
                "pbrMetallicRoughness": {
                    "metallicFactor": 0.0,
                    "roughnessFactor": 0.6,
                },
                "extras": {
                    "gustMaterial": {
                        "IDStart": source.IDStart,
                        "idxType": source.idxType,
                        "primType": source.primType,
                    }
                },
            }
            # A lista abaixo mantém todas as referências, inclusive tipos sem slot glTF.
            gust_textures: list[JsonValue] = []
            gust_material_extras = cast(
                dict[str, JsonValue],
                cast(dict[str, JsonValue], material["extras"])["gustMaterial"],
            )
            gust_material_extras["textures"] = gust_textures
            for reference in source.g1mgTextures:
                image_index = image_for(reference.index)
                gltf_texture_index: int | None = None
                if image_index is not None:
                    gltf_texture_index = len(textures)
                    textures.append({"source": image_index, "sampler": 0})
                destination: str | None = None
                if gltf_texture_index is not None:
                    info: JsonObject = {
                        "index": gltf_texture_index,
                        "texCoord": reference.layer,
                    }
                    if reference.textureType == 1:
                        pbr = cast(
                            dict[str, JsonValue], material["pbrMetallicRoughness"]
                        )
                        pbr["baseColorTexture"] = info
                    elif reference.textureType == 3:
                        material["normalTexture"] = info
                    elif reference.textureType == 5:
                        material["occlusionTexture"] = info
                    elif reference.textureType in emissive_types:
                        material["emissiveTexture"] = info
                        material["emissiveFactor"] = [1.0, 1.0, 1.0]
                if reference.textureType not in mapped_types:
                    destination = unmapped_roles.get(
                        reference.textureType,
                        f"unknown_{reference.textureType}",
                    )
                gust_textures.append(
                    {
                        "g1tIndex": reference.index,
                        "gltfTexture": gltf_texture_index,
                        "layer": reference.layer,
                        "textureType": reference.textureType,
                        "subtype": reference.subtype,
                        "tileModeX": reference.tileModeX,
                        "tileModeY": reference.tileModeY,
                        "unmappedRole": destination,
                    }
                )
            materials.append(material)
    return materials, textures, images, samplers


def _select_submeshes(
    geometry: Geometry, geometry_index: int, context: ExportContext
) -> tuple[list[tuple[int, Submesh, str]], bool]:
    if geometry.meshGroups:
        selected: list[int] = []
        mesh_names: dict[int, str] = {}
        for group in geometry.meshGroups:
            if group.LOD != 0:
                continue
            for mesh in group.meshes:
                if mesh.meshType in (1, 2):
                    context.warn(
                        f"G1MG {geometry_index}: mesh {mesh.name!r} do tipo "
                        f"{mesh.meshType} omitido (física/cloth não implementado)"
                    )
                    continue
                for submesh_index in mesh.indices:
                    if submesh_index < 0 or submesh_index >= len(geometry.submeshes):
                        raise G1MFormatError("MeshGroup referencia submesh inexistente")
                    if submesh_index not in selected:
                        selected.append(submesh_index)
                    mesh_names.setdefault(
                        submesh_index, mesh.name or f"Mesh_{submesh_index}"
                    )
        if not selected:
            # Geometrias secundárias de pacote podem ser só cloth/LOD>0:
            # ignorar com aviso em vez de abortar o personagem inteiro.
            context.warn(f"G1MG {geometry_index} sem meshes LOD0 exportáveis; ignorado")
            return [], True
        return [
            (index, geometry.submeshes[index], mesh_names[index]) for index in selected
        ], True

    context.warn(
        f"G1MG {geometry_index} não tem meshGroups; exportando todos os submeshes"
    )
    return [
        (index, submesh, f"Mesh_{index}")
        for index, submesh in enumerate(geometry.submeshes)
    ], False


def _read_indices(
    data: bytes, geometry: Geometry, submesh: Submesh
) -> tuple[list[int], int]:
    if submesh.indexBufferIndex >= len(geometry.index_buffers):
        raise G1MFormatError("Índice de index buffer fora da tabela")
    index_buffer = geometry.index_buffers[submesh.indexBufferIndex]
    if (
        index_buffer.dataType not in (8, 16, 32)
        or index_buffer.bitwidth * 8 != index_buffer.dataType
    ):
        raise G1MFormatError("Index buffer precisa ser UINT8/16/32")
    if (
        submesh.indexBufferOffset < 0
        or submesh.indexCount < 0
        or submesh.indexBufferOffset + submesh.indexCount > index_buffer.count
    ):
        raise G1MFormatError("Subrange de índices fora do index buffer")
    dtype = np.dtype(f"u{index_buffer.bitwidth}")
    try:
        raw = np.frombuffer(
            data,
            dtype=dtype,
            count=index_buffer.count,
            offset=index_buffer.offset,
        )
    except (ValueError, TypeError) as error:
        raise G1MFormatError("Index buffer truncado ou offset inválido") from error
    return [
        int(value)
        for value in raw[
            submesh.indexBufferOffset : submesh.indexBufferOffset + submesh.indexCount
        ]
    ], index_buffer.bitwidth


def _unsigned_joint_dtype(maximum: int) -> np.dtype[Any]:
    if maximum <= np.iinfo(np.uint8).max:
        return np.dtype(np.uint8)
    if maximum <= np.iinfo(np.uint16).max:
        return np.dtype(np.uint16)
    return np.dtype(np.uint32)


def export_g1m_to_glb(
    g1m_path: str | Path,
    texture_dir: str | Path | None,
    out_glb: str | Path,
    bone_names: BoneNames | None = None,
) -> ExportStats:
    """Exporta um G1M para GLB 2.0 e retorna estatísticas da conversão."""
    source_path = Path(g1m_path)
    if not source_path.is_file():
        raise FileNotFoundError(f"G1M não encontrado: {source_path}")
    return _export_g1m_data(
        source_path.read_bytes(), source_path, texture_dir, out_glb, bone_names
    )


def export_g1m_bundle_to_glb(
    skeleton_path: str | Path,
    geometry_paths: Sequence[str | Path],
    texture_dir: str | Path | None,
    out_glb: str | Path,
    bone_names: BoneNames | None = None,
) -> ExportStats:
    """Exporta um esqueleto interno e várias geometrias G1MG separadas."""
    source_path = Path(skeleton_path)
    if not source_path.is_file():
        raise FileNotFoundError(f"G1M do esqueleto não encontrado: {source_path}")
    data = combine_g1m_bundle(source_path, geometry_paths)
    return _export_g1m_data(data, source_path, texture_dir, out_glb, bone_names)


def _export_static_geometries(
    geometry_datas: Sequence[bytes],
    texture_dir: str | Path | None,
    out_glb: str | Path,
) -> ExportStats:
    """Funde várias geometrias G1MG estáticas num único GLB sem skin.

    Usado pelos cenários (STAGE): cada membro do MDLRESPK é um G1M com
    esqueleto trivial e posições já em espaço de mundo, mas com paletas
    próprias — fundir via ``combine_g1m_bundle`` perderia submeshes cuja
    paleta referencia o esqueleto de outro membro. Aqui as submeshes são
    exportadas sem JOINTS/WEIGHTS (posições já são finais), reaproveitando
    os materiais/texturas do irmão ``.g1t``.
    """
    output_path = Path(out_glb)
    textures_path = Path(texture_dir) if texture_dir is not None else None
    context = ExportContext([], set())
    binary = GLBBinary()
    all_parsed = [_parse_g1m(data) for data in geometry_datas]
    all_geometries: list[Any] = []
    for parsed in all_parsed:
        all_geometries.extend(parsed.geometries)
    materials, textures, images, samplers = _build_materials(
        all_geometries, textures_path, binary, context
    )
    meshes: list[JsonObject] = []
    nodes: list[JsonObject] = []
    root_children: list[JsonValue] = []
    used_node_names: set[str] = set()
    primitive_count = 0
    vertex_count_total = 0
    triangle_count_total = 0
    skipped_submeshes = 0
    material_offset = 0
    for parsed in all_parsed:
        for geometry in parsed.geometries:
            selected, _lod0_only = _select_submeshes(geometry, 0, context)
            for submesh_index, submesh, mesh_name in selected:
                try:
                    if submesh.vertexCount <= 0 or submesh.indexCount <= 0:
                        raise G1MFormatError("Submesh vazio")
                    if submesh.vertexBufferIndex >= len(geometry.vertexAttributeSets):
                        raise G1MFormatError(
                            "Índice de vertex attribute set fora da tabela"
                        )
                    attribute_set = geometry.vertexAttributeSets[submesh.vertexBufferIndex]
                    start = submesh.vertexBufferOffset
                    count = submesh.vertexCount
                    semantic_values: dict[tuple[str, int], Array] = {}
                    for attribute in attribute_set.attributes:
                        semantic = str(attribute.semantic)
                        key = (semantic, int(attribute.layer))
                        if key in semantic_values:
                            raise G1MFormatError(
                                f"Atributo duplicado {semantic}_{attribute.layer}"
                            )
                        if semantic not in {
                            "POSITION",
                            "NORMAL",
                            "TANGENT",
                            "TEXCOORD",
                            "COLOR",
                            "JOINTS",
                            "WEIGHTS",
                        }:
                            continue
                        if semantic in {"JOINTS", "WEIGHTS"}:
                            continue  # estático: posições já são finais
                        if (
                            semantic in {"POSITION", "NORMAL", "TANGENT"}
                            and attribute.layer != 0
                        ):
                            continue
                        semantic_values[key] = _read_attribute(
                            parsed.data,
                            attribute,
                            attribute_set,
                            geometry.vertex_buffers,
                            start,
                            count,
                            parsed.endian,
                        )
                    if ("POSITION", 0) not in semantic_values:
                        raise G1MFormatError("Submesh não contém POSITION_0")
                    positions = semantic_values[("POSITION", 0)]
                    if positions.shape[1] < 3:
                        raise G1MFormatError("POSITION precisa de pelo menos 3 componentes")
                    positions = np.ascontiguousarray(
                        positions[:, :3] * MODEL_SCALE, dtype=np.float32
                    )
                    if not np.isfinite(positions).all():
                        raise G1MFormatError("POSITION contém NaN ou infinito")
                    raw_indices, _index_width = _read_indices(
                        parsed.data, geometry, submesh
                    )
                    if submesh.indexBufferPrimType == 4:
                        indices = triangle_strip_to_list(raw_indices)
                    elif submesh.indexBufferPrimType == 3:
                        indices = _triangle_list(raw_indices, start + count)
                    else:
                        raise G1MFormatError(
                            f"Primitive type não suportado: {submesh.indexBufferPrimType}"
                        )
                    indices_array = np.asarray(indices, dtype=np.int64) - start
                    if np.any(indices_array < 0) or np.any(indices_array >= count):
                        raise G1MFormatError(
                            "Índice fora do subrange vertexBufferOffset/vertexCount"
                        )
                    if count <= np.iinfo(np.uint16).max:
                        output_indices = indices_array.astype(np.uint16)
                        index_component_type = 5123
                    else:
                        output_indices = indices_array.astype(np.uint32)
                        index_component_type = 5125
                    attributes: dict[str, JsonValue] = {
                        "POSITION": binary.add_accessor(
                            positions, 5126, "VEC3", target=ARRAY_BUFFER
                        )
                    }
                    for semantic in ("NORMAL", "TANGENT"):
                        values = semantic_values.get((semantic, 0))
                        if values is None:
                            continue
                        components = 3
                        arr = np.ascontiguousarray(
                            values[:, :components], dtype=np.float32
                        )
                        attributes[semantic] = binary.add_accessor(
                            arr, 5126, f"VEC{components}", target=ARRAY_BUFFER
                        )
                    for layer in (0, 1):
                        values = semantic_values.get(("TEXCOORD", layer))
                        if values is None:
                            continue
                        components = int(values.shape[1])
                        if components not in (2, 3, 4):
                            continue
                        arr = np.ascontiguousarray(
                            values[:, :components], dtype=np.float32
                        )
                        attributes[f"TEXCOORD_{layer}"] = binary.add_accessor(
                            arr, 5126, f"VEC{components}", target=ARRAY_BUFFER
                        )
                    for layer in (0, 1):
                        values = semantic_values.get(("COLOR", layer))
                        if values is None:
                            continue
                        arr = np.array(values[:, :4], dtype=np.float32, copy=True)
                        if arr.shape[1] == 3:
                            arr = np.column_stack(
                                (arr, np.ones(count, dtype=np.float32))
                            )
                        attributes[f"COLOR_{layer}"] = binary.add_accessor(
                            np.ascontiguousarray(arr, dtype=np.float32),
                            5126,
                            "VEC4",
                            target=ARRAY_BUFFER,
                        )
                    index_accessor = binary.add_accessor(
                        output_indices,
                        index_component_type,
                        "SCALAR",
                        target=ELEMENT_ARRAY_BUFFER,
                    )
                    primitive: JsonObject = {
                        "attributes": attributes,
                        "indices": index_accessor,
                        "mode": 4,
                    }
                    material_index = material_offset + submesh.materialIndex
                    if 0 <= material_index < len(materials):
                        primitive["material"] = material_index
                    mesh_index = len(meshes)
                    meshes.append(
                        {
                            "name": f"{mesh_name}_{submesh_index}",
                            "primitives": [primitive],
                        }
                    )
                    node_name = f"{mesh_name}_{submesh_index}"
                    unique_name = node_name
                    suffix = 2
                    while unique_name in used_node_names:
                        unique_name = f"{node_name}_{suffix}"
                        suffix += 1
                    used_node_names.add(unique_name)
                    node_index = len(nodes)
                    nodes.append({"mesh": mesh_index, "name": unique_name})
                    root_children.append(node_index)
                    primitive_count += 1
                    vertex_count_total += count
                    triangle_count_total += len(indices) // 3
                except (G1MFormatError, IndexError, KeyError, ValueError) as error:
                    skipped_submeshes += 1
                    context.warn(f"Submesh {submesh_index} omitido: {error}")
            material_offset += len(geometry.materials)
    shifted_children: list[JsonValue] = [child + 1 if isinstance(child, int) else child for child in root_children]
    root_node: JsonObject = {"name": ROOT_NAME, "children": shifted_children}
    nodes.insert(0, root_node)
    while len(binary.data) % 4:
        binary.data.append(0)
    if not binary.data:
        binary.data.extend(b"\x00\x00\x00\x00")
    document: JsonObject = {
        "asset": {"version": "2.0", "generator": "MUA3 G1M to GLB exporter"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": cast(list[JsonValue], nodes),
        "meshes": cast(list[JsonValue], meshes),
    }
    if materials:
        document["materials"] = cast(list[JsonValue], materials)
    if textures:
        document["textures"] = cast(list[JsonValue], textures)
        document["samplers"] = cast(list[JsonValue], samplers)
    if images:
        document["images"] = cast(list[JsonValue], images)
    document["accessors"] = cast(list[JsonValue], binary.accessors)
    document["bufferViews"] = cast(list[JsonValue], binary.buffer_views)
    document["buffers"] = [{"byteLength": len(binary.data)}]
    glb = pack_glb(document, bytes(binary.data))
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_bytes(glb)
    return cast(
        ExportStats,
        {
            "output": str(output_path),
            "glb_bytes": len(glb),
            "binary_bytes": len(binary.data),
            "geometry_chunks": len(all_geometries),
            "skeletons": 0,
            "joints": 0,
            "skins": 0,
            "meshes": len(meshes),
            "primitives": primitive_count,
            "vertices": vertex_count_total,
            "triangles": triangle_count_total,
            "materials": len(materials),
            "textures": len(textures),
            "images": len(images),
            "source_submeshes": sum(len(item.submeshes) for item in all_geometries),
            "skipped_submeshes": skipped_submeshes,
            "lod0_only": any(item.meshGroups for item in all_geometries),
            "rig_offset": [0.0, 0.0, 0.0],
            "rig_roots": [],
            "rig_rest_rotations": {},
            "warnings": context.warnings,
        },
    )


def _export_g1m_data(
    data: bytes,
    source_path: Path,
    texture_dir: str | Path | None,
    out_glb: str | Path,
    bone_names: BoneNames | None,
) -> ExportStats:
    output_path = Path(out_glb)
    textures_path = Path(texture_dir) if texture_dir is not None else None
    if source_path.resolve() == output_path.resolve():
        raise ValueError("O GLB de saída não pode sobrescrever o G1M de entrada")
    normalised_names = _normalise_bone_names(bone_names)
    parsed = _parse_g1m(data)
    context = ExportContext([], set())
    if len(parsed.skeletons) > 1:
        context.warn(
            f"Encontrados {len(parsed.skeletons)} G1MS; usando o primeiro esqueleto interno"
        )
    if parsed.skeleton is not None and not parsed.skeleton.bIsInternal:
        context.warn(
            "G1MS é externo; referências a esqueletos externos podem não resolver"
        )

    binary = GLBBinary()
    mesh_min_y = _model_min_y(parsed, context)
    if mesh_min_y is None:
        context.warn("Bounds da malha indisponíveis; esqueleto sem offset vertical")
        mesh_min_y = 0.0
    alignment = _root_matrix(mesh_min_y)
    root_children: list[JsonValue] = []
    root_node: JsonObject = {
        "name": ROOT_NAME,
        "children": root_children,
    }
    nodes: list[JsonObject] = [root_node]
    skeleton_export: SkeletonExport | None = None
    if parsed.skeleton is not None:
        skeleton_export = _build_skeleton(parsed.skeleton, normalised_names, alignment)
        nodes.extend(skeleton_export.nodes)
        root_children.extend(skeleton_export.roots)

    materials, textures, images, samplers = _build_materials(
        parsed.geometries, textures_path, binary, context
    )
    meshes: list[JsonObject] = []
    skins: list[JsonObject] = []
    skin_cache: dict[tuple[int, int], int] = {}
    used_node_names = {ROOT_NAME}
    if skeleton_export is not None:
        used_node_names.update(skeleton_export.names)
    primitive_count = 0
    vertex_count_total = 0
    triangle_count_total = 0
    skipped_submeshes = 0

    def get_skin(geometry_index: int, palette_index: int) -> int:
        key = (geometry_index, palette_index)
        if key in skin_cache:
            return skin_cache[key]
        if skeleton_export is None or parsed.skeleton is None:
            raise G1MFormatError("Skin encontrada sem esqueleto G1MS")
        geometry = parsed.geometries[geometry_index]
        if palette_index >= len(geometry.joint_palettes):
            raise G1MFormatError("Índice de paleta de ossos fora da tabela")
        palette = geometry.joint_palettes[palette_index].joints
        if not palette:
            raise G1MFormatError("Paleta de ossos vazia")
        joint_nodes: list[int] = []
        matrices: list[Array] = []
        for entry in palette:
            local_id = int(entry.jointIndex) & 0xFFFF
            if local_id >= len(skeleton_export.absolute_matrices):
                raise G1MFormatError("Paleta referencia osso inexistente")
            node_index = local_id + 1
            if node_index in joint_nodes:
                raise G1MFormatError("Paleta contém o mesmo osso mais de uma vez")
            joint_nodes.append(node_index)
            # Os ossos já estão no espaço da malha; IBM = inverse(bindMatrix).
            try:
                matrices.append(
                    np.linalg.inv(skeleton_export.absolute_matrices[local_id])
                )
            except np.linalg.LinAlgError as error:
                raise G1MFormatError(
                    "Matriz de bind singular na paleta de ossos"
                ) from error
        matrix_array = np.stack(matrices).astype(np.float32)
        matrix_accessor = binary.add_accessor(
            matrix_array.transpose(0, 2, 1), 5126, "MAT4"
        )
        skin: JsonObject = {
            "name": f"Skin_{geometry_index}_{palette_index}",
            "joints": cast(list[JsonValue], joint_nodes),
            "inverseBindMatrices": matrix_accessor,
        }
        if len(skeleton_export.roots) == 1:
            skin["skeleton"] = skeleton_export.roots[0]
        skin_index = len(skins)
        skins.append(skin)
        skin_cache[key] = skin_index
        return skin_index

    # Caixa acumulada das submeshes já aceitas (todas as geometrias do
    # bundle): referência corporal para detectar submeshes secundárias
    # esparsas cujas POSITIONs estouram sozinhas (ver guarda abaixo).
    _accepted_min: Any = None
    _accepted_max: Any = None

    for geometry_index, geometry in enumerate(parsed.geometries):
        selected, _lod0_only = _select_submeshes(geometry, geometry_index, context)
        material_offset = sum(
            len(item.materials) for item in parsed.geometries[:geometry_index]
        )
        for submesh_index, submesh, mesh_name in selected:
            try:
                if submesh.vertexCount <= 0 or submesh.indexCount <= 0:
                    raise G1MFormatError("Submesh vazio")
                if submesh.vertexBufferIndex >= len(geometry.vertexAttributeSets):
                    raise G1MFormatError(
                        "Índice de vertex attribute set fora da tabela"
                    )
                attribute_set = geometry.vertexAttributeSets[submesh.vertexBufferIndex]
                start = submesh.vertexBufferOffset
                count = submesh.vertexCount
                semantic_values: dict[tuple[str, int], Array] = {}
                for attribute in attribute_set.attributes:
                    semantic = str(attribute.semantic)
                    key = (semantic, int(attribute.layer))
                    if key in semantic_values:
                        raise G1MFormatError(
                            f"Atributo duplicado {semantic}_{attribute.layer}"
                        )
                    if semantic not in {
                        "POSITION",
                        "NORMAL",
                        "TANGENT",
                        "TEXCOORD",
                        "COLOR",
                        "JOINTS",
                        "WEIGHTS",
                    }:
                        context.warn(
                            f"Submesh {submesh_index}: atributo {semantic} omitido"
                        )
                        continue
                    if semantic in {"JOINTS", "WEIGHTS"} and attribute.layer > 1:
                        context.warn(
                            f"Submesh {submesh_index}: {semantic}_{attribute.layer} omitido; "
                            "glTF suporta somente JOINTS_0/WEIGHTS_0 (+1 mesclado)"
                        )
                        continue
                    if (
                        semantic in {"POSITION", "NORMAL", "TANGENT"}
                        and attribute.layer != 0
                    ):
                        context.warn(
                            f"Submesh {submesh_index}: {semantic}_{attribute.layer} omitido"
                        )
                        continue
                    semantic_values[key] = _read_attribute(
                        parsed.data,
                        attribute,
                        attribute_set,
                        geometry.vertex_buffers,
                        start,
                        count,
                        parsed.endian,
                    )

                position_key = ("POSITION", 0)
                if position_key not in semantic_values:
                    raise G1MFormatError("Submesh não contém POSITION_0")
                positions = semantic_values[position_key]
                if positions.shape[1] < 3:
                    raise G1MFormatError("POSITION precisa de pelo menos 3 componentes")
                if positions.shape[1] > 3:
                    context.warn(
                        f"Submesh {submesh_index}: POSITION com {positions.shape[1]} componentes; "
                        "usando XYZ"
                    )
                positions = np.ascontiguousarray(
                    positions[:, :3] * MODEL_SCALE, dtype=np.float32
                )
                if not np.isfinite(positions).all():
                    raise G1MFormatError("POSITION contém NaN ou infinito")

                raw_indices, _index_width = _read_indices(
                    parsed.data, geometry, submesh
                )
                if submesh.indexBufferPrimType == 4:
                    indices = triangle_strip_to_list(raw_indices)
                elif submesh.indexBufferPrimType == 3:
                    indices = _triangle_list(raw_indices, start + count)
                else:
                    raise G1MFormatError(
                        f"Primitive type não suportado: {submesh.indexBufferPrimType}"
                    )
                indices_array = np.asarray(indices, dtype=np.int64) - start
                if np.any(indices_array < 0) or np.any(indices_array >= count):
                    raise G1MFormatError(
                        "Índice fora do subrange vertexBufferOffset/vertexCount"
                    )
                if count <= np.iinfo(np.uint16).max:
                    output_indices = indices_array.astype(np.uint16)
                    index_component_type = 5123
                else:
                    output_indices = indices_array.astype(np.uint32)
                    index_component_type = 5125

                attributes: dict[str, JsonValue] = {}
                attributes["POSITION"] = binary.add_accessor(
                    positions, 5126, "VEC3", target=ARRAY_BUFFER, with_bounds=True
                )
                normal = semantic_values.get(("NORMAL", 0))
                if normal is not None:
                    if normal.shape[1] < 3:
                        raise G1MFormatError("NORMAL precisa de 3 componentes")
                    source_format = next(
                        (
                            _vertex_format(item.dataType, parsed.endian)
                            for item in attribute_set.attributes
                            if item.semantic == "NORMAL" and item.layer == 0
                        ),
                        None,
                    )
                    if source_format is not None and source_format.normalized:
                        normal = normal.astype(np.float32) * 2.0 - 1.0
                    attributes["NORMAL"] = binary.add_accessor(
                        np.ascontiguousarray(normal[:, :3], dtype=np.float32),
                        5126,
                        "VEC3",
                        target=ARRAY_BUFFER,
                    )
                tangent = semantic_values.get(("TANGENT", 0))
                if tangent is not None:
                    if tangent.shape[1] < 3:
                        raise G1MFormatError("TANGENT precisa de 3 ou 4 componentes")
                    tangent = tangent.astype(np.float32)
                    xyz = tangent[:, :3]
                    lengths = np.linalg.norm(xyz, axis=1)
                    if np.any(lengths < 1e-12) or not np.isfinite(lengths).all():
                        raise G1MFormatError("TANGENT contém vetor XYZ inválido")
                    xyz = xyz / lengths[:, None]
                    handedness = (
                        np.sign(tangent[:, 3]).astype(np.float32)
                        if tangent.shape[1] >= 4
                        else np.ones(count, dtype=np.float32)
                    )
                    attributes["TANGENT"] = binary.add_accessor(
                        np.ascontiguousarray(
                            np.column_stack((xyz, handedness)), dtype=np.float32
                        ),
                        5126,
                        "VEC4",
                        target=ARRAY_BUFFER,
                    )
                for (semantic, layer), values in semantic_values.items():
                    if semantic == "TEXCOORD" and values.shape[1] >= 2:
                        attributes[f"TEXCOORD_{layer}"] = binary.add_accessor(
                            np.ascontiguousarray(values[:, :2], dtype=np.float32),
                            5126,
                            "VEC2",
                            target=ARRAY_BUFFER,
                        )
                    elif semantic == "COLOR" and values.shape[1] in (3, 4):
                        colors = values.astype(np.float32)
                        color_format = next(
                            (
                                _vertex_format(item.dataType, parsed.endian)
                                for item in attribute_set.attributes
                                if item.semantic == "COLOR" and item.layer == layer
                            ),
                            None,
                        )
                        if color_format is not None and (
                            color_format.normalized or color_format.dtype.kind in "ui"
                        ):
                            colors /= 255.0
                        if colors.shape[1] == 3:
                            colors = np.column_stack(
                                (colors, np.ones(count, dtype=np.float32))
                            )
                        attributes[f"COLOR_{layer}"] = binary.add_accessor(
                            np.ascontiguousarray(colors, dtype=np.float32),
                            5126,
                            "VEC4",
                            target=ARRAY_BUFFER,
                        )

                skin_index: int | None = None
                joints = semantic_values.get(("JOINTS", 0))
                weights = semantic_values.get(("WEIGHTS", 0))
                if joints is not None or weights is not None:
                    if joints is None:
                        raise G1MFormatError(
                            "JOINTS_0 e WEIGHTS_0 devem existir em pares"
                        )
                    if weights is None:
                        # Props Gust (ex.: torres LD_OTHER) gravam JOINTS de
                        # influência única por vértice (slots 1.. zerados) e
                        # nenhum WEIGHTS: skin rígida no 1º slot, sem inventar
                        # distribuição. Qualquer 2ª influência volta ao erro.
                        rigid = np.zeros_like(joints)
                        rigid[:, 0] = joints[:, 0]
                        if not np.array_equal(rigid, joints):
                            raise G1MFormatError(
                                "JOINTS_0 e WEIGHTS_0 devem existir em pares"
                            )
                        weights = np.zeros(joints.shape, dtype=np.float32)
                        weights[:, 0] = 1.0
                        context.warn(
                            f"Submesh {submesh_index}: JOINTS sem WEIGHTS no "
                            "arquivo-fonte; exportado como skin rígida (1 osso/vértice)"
                        )
                    if skeleton_export is None:
                        context.warn(
                            f"Submesh {submesh_index}: skins omitidas porque não há G1MS"
                        )
                    else:
                        # Submeshes secundárias de alguns arquivos têm
                        # POSITIONs esparsas/desalinhadas (ex.: Spider-Man
                        # __0005/__0007: 990 vértices num volume de ~224-758
                        # m³ contra ~1,5 m do corpo). Bosses legítimos são
                        # grandes mas coerentes com o próprio esqueleto, por
                        # isso a referência é a caixa ACUMULADA das
                        # submeshes já aceitas do bundle (a primeira
                        # geometria define o corpo). Omitimos apenas quando
                        # a submesh domina essa caixa e é esparsa.
                        _pos_min = np.min(positions, axis=0)
                        _pos_max = np.max(positions, axis=0)
                        if _accepted_min is not None and _accepted_max is not None:
                            _ref_min = _accepted_min
                            _ref_max = _accepted_max
                            _ref_ext = np.maximum(_ref_max - _ref_min, 1e-6)
                            _pos_ext = np.maximum(_pos_max - _pos_min, 1e-6)
                            _vol = float(np.prod(_pos_ext))
                            _ref_vol = float(np.prod(_ref_ext))
                            _density = _vol / max(1, int(positions.shape[0]))
                            _dominates = _vol > 8.0 * max(_ref_vol, 1e-9)
                            _sparse_huge = _vol > 20.0 and _density > 0.02
                            _ref_slack = _ref_ext * 1.5 + 0.25
                            _lo = _ref_min - _ref_slack
                            _hi = _ref_max + _ref_slack
                            _inside = np.all(
                                (positions >= _lo) & (positions <= _hi), axis=1
                            )
                            if _dominates and _sparse_huge and float(np.mean(_inside)) < 0.20:
                                raise G1MFormatError(
                                    "Submesh skinned fora da caixa do esqueleto "
                                    f"(min={_pos_min.round(2).tolist()}, "
                                    f"max={_pos_max.round(2).tolist()}, "
                                    f"referência min={_ref_min.round(2).tolist()}, "
                                    f"max={_ref_max.round(2).tolist()}); omitida"
                                )
                        if joints.shape[1] > 4 or weights.shape[1] > joints.shape[1]:
                            raise G1MFormatError(
                                "Número de componentes de skin inválido"
                            )
                        palette = geometry.joint_palettes[
                            submesh.bonePaletteIndex
                        ].joints
                        if not palette:
                            raise G1MFormatError("Paleta de skin vazia")
                        raw_joints = joints.astype(np.int64)
                        if np.any(raw_joints < 0):
                            raise G1MFormatError("JOINTS contém valor negativo")
                        palette_indices = raw_joints // 3
                        if np.any(palette_indices >= len(palette)):
                            raise G1MFormatError("JOINTS referencia paleta inexistente")
                        if np.any(raw_joints % 3):
                            context.warn(
                                f"Submesh {submesh_index}: JOINTS usa passo 3; "
                                "valores não múltiplos de 3 foram truncados"
                            )
                        component_count = joints.shape[1]
                        converted_weights = np.zeros(
                            (count, component_count), dtype=np.float32
                        )
                        converted_weights[:, : weights.shape[1]] = weights.astype(
                            np.float32
                        )
                        # Camada 1 (JOINTS_1/WEIGHTS_1): mescla as influências
                        # reais da segunda camada às da primeira e mantém as
                        # 4 maiores por vértice (limite do glTF). Pesos fora
                        # do top-4 são descartados com aviso; a renormalização
                        # abaixo segue a mesma regra já usada para a camada 0.
                        joints1 = semantic_values.get(("JOINTS", 1))
                        weights1 = semantic_values.get(("WEIGHTS", 1))
                        if (joints1 is None) != (weights1 is None):
                            context.warn(
                                f"Submesh {submesh_index}: JOINTS_1/WEIGHTS_1 "
                                "incompletos; camada 1 ignorada"
                            )
                        elif joints1 is not None and weights1 is not None:
                            raw1 = joints1.astype(np.int64)
                            if np.any(raw1 < 0):
                                raise G1MFormatError("JOINTS_1 contém valor negativo")
                            pal1 = raw1 // 3
                            if np.any(pal1 >= len(palette)):
                                raise G1MFormatError(
                                    "JOINTS_1 referencia paleta inexistente"
                                )
                            w1 = np.zeros(
                                (count, joints1.shape[1]), dtype=np.float32
                            )
                            take1 = min(weights1.shape[1], joints1.shape[1])
                            w1[:, :take1] = weights1[:, :take1].astype(np.float32)
                            merged_idx = np.concatenate([palette_indices, pal1], axis=1)
                            merged_w = np.concatenate([converted_weights, w1], axis=1)
                            if merged_w.shape[1] > 4:
                                order = np.argsort(-merged_w, axis=1, kind="stable")[:, :4]
                                dropped = np.take_along_axis(merged_w, order, axis=1)
                                kept_sum = dropped.sum(axis=1)
                                total_sum = merged_w.sum(axis=1)
                                lost = int(np.count_nonzero(total_sum - kept_sum > 1e-6))
                                if lost:
                                    context.warn(
                                        f"Submesh {submesh_index}: JOINTS_1 mesclado; "
                                        f"influências além do top-4 descartadas em {lost} vértices"
                                    )
                                palette_indices = np.take_along_axis(merged_idx, order, axis=1)
                                converted_weights = dropped
                            else:
                                palette_indices = merged_idx
                                converted_weights = merged_w
                            component_count = converted_weights.shape[1]
                        if not np.isfinite(converted_weights).all() or np.any(
                            converted_weights < 0
                        ):
                            raise G1MFormatError("WEIGHTS contém valor inválido")
                        totals = converted_weights.sum(axis=1)
                        zero_rows = totals <= 1e-12
                        converted_weights[zero_rows, 0] = 1.0
                        totals[zero_rows] = 1.0
                        converted_weights /= totals[:, None]
                        joint_dtype = _unsigned_joint_dtype(len(palette) - 1)
                        attributes["JOINTS_0"] = binary.add_accessor(
                            palette_indices.astype(joint_dtype),
                            {1: 5121, 2: 5123, 4: 5125}[joint_dtype.itemsize],
                            f"VEC{component_count}",
                            target=ARRAY_BUFFER,
                        )
                        attributes["WEIGHTS_0"] = binary.add_accessor(
                            np.ascontiguousarray(converted_weights, dtype=np.float32),
                            5126,
                            f"VEC{component_count}",
                            target=ARRAY_BUFFER,
                        )
                        skin_index = get_skin(geometry_index, submesh.bonePaletteIndex)

                index_accessor = binary.add_accessor(
                    output_indices,
                    index_component_type,
                    "SCALAR",
                    target=ELEMENT_ARRAY_BUFFER,
                )
                primitive: JsonObject = {
                    "attributes": attributes,
                    "indices": index_accessor,
                    "mode": 4,
                }
                material_index = material_offset + submesh.materialIndex
                if 0 <= material_index < len(materials):
                    primitive["material"] = material_index
                else:
                    context.warn(
                        f"Submesh {submesh_index}: materialIndex {submesh.materialIndex} inválido"
                    )
                mesh_index = len(meshes)
                meshes.append(
                    {
                        "name": f"{mesh_name}_{submesh_index}",
                        "primitives": [primitive],
                    }
                )
                node_name = f"{mesh_name}_{submesh_index}"
                unique_name = node_name
                name_suffix = 2
                while unique_name in used_node_names:
                    unique_name = f"{node_name}_{name_suffix}"
                    name_suffix += 1
                used_node_names.add(unique_name)
                mesh_node: JsonObject = {"mesh": mesh_index, "name": unique_name}
                if skin_index is not None:
                    mesh_node["skin"] = skin_index
                node_index = len(nodes)
                nodes.append(mesh_node)
                root_children.append(node_index)
                primitive_count += 1
                vertex_count_total += count
                triangle_count_total += len(indices) // 3
                # A caixa de referência é CONGELADA na primeira geometria
                # aceita: se crescesse com cada submesh, a primeira
                # inválida (aceita por volume absoluto) envenenaria a
                # referência e a segunda escaparia. Geometrias seguintes
                # legítimas (armas/cauda) são examinadas contra ela.
                if _accepted_min is None or _accepted_max is None:
                    _accepted_min = _pos_min.copy()
                    _accepted_max = _pos_max.copy()
                elif geometry_index == 0:
                    _accepted_min = np.minimum(_accepted_min, _pos_min)
                    _accepted_max = np.maximum(_accepted_max, _pos_max)
            except (G1MFormatError, IndexError, KeyError) as error:
                skipped_submeshes += 1
                context.warn(f"Submesh {submesh_index} omitido: {error}")

    while len(binary.data) % 4:
        binary.data.append(0)
    if not binary.data:
        binary.data.extend(b"\x00\x00\x00\x00")
    document: JsonObject = {
        "asset": {"version": "2.0", "generator": "MUA3 G1M to GLB exporter"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": cast(list[JsonValue], nodes),
        "meshes": cast(list[JsonValue], meshes),
    }
    if materials:
        document["materials"] = cast(list[JsonValue], materials)
    if textures:
        document["textures"] = cast(list[JsonValue], textures)
        document["samplers"] = cast(list[JsonValue], samplers)
    if images:
        document["images"] = cast(list[JsonValue], images)
    if skins:
        document["skins"] = cast(list[JsonValue], skins)
    document["accessors"] = cast(list[JsonValue], binary.accessors)
    document["bufferViews"] = cast(list[JsonValue], binary.buffer_views)
    document["buffers"] = [{"byteLength": len(binary.data)}]
    glb = pack_glb(document, bytes(binary.data))
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_bytes(glb)

    return cast(
        ExportStats,
        {
            "output": str(output_path),
            "glb_bytes": len(glb),
            "binary_bytes": len(binary.data),
            "geometry_chunks": len(parsed.geometries),
            "skeletons": len(parsed.skeletons),
            "joints": len(parsed.skeleton.joints) if parsed.skeleton is not None else 0,
            "skins": len(skins),
            "meshes": len(meshes),
            "primitives": primitive_count,
            "vertices": vertex_count_total,
            "triangles": triangle_count_total,
            "materials": len(materials),
            "textures": len(textures),
            "images": len(images),
            "source_submeshes": sum(len(item.submeshes) for item in parsed.geometries),
            "skipped_submeshes": skipped_submeshes,
            "lod0_only": any(item.meshGroups for item in parsed.geometries),
            "rig_offset": [0.0, float(mesh_min_y), 0.0],
            "rig_roots": (
                []
                if skeleton_export is None
                else [
                    skeleton_export.names[root - 1]
                    for root in skeleton_export.roots
                ]
            ),
            # Rotação de bind por osso: o build das animações precisa dela para
            # converter as rotações do G2A (delta) para o espaço local do rig.
            "rig_rest_rotations": (
                {}
                if skeleton_export is None
                else {
                    name: cast(list[float], node["rotation"])
                    for name, node in zip(
                        skeleton_export.names, skeleton_export.nodes
                    )
                    if "rotation" in node
                }
            ),
            "warnings": context.warnings,
        },
    )


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("g1m", type=Path, help="arquivo G1M de entrada")
    parser.add_argument(
        "--textures",
        type=Path,
        help="diretório com texturas G1T extraídas (0000.dds etc.)",
    )
    parser.add_argument(
        "--out", type=Path, help="GLB de saída (padrão: mesmo stem .glb)"
    )
    parser.add_argument("--bones", type=Path, help="OID JSON com nomes de ossos")
    args = parser.parse_args(argv)
    output = args.out if args.out is not None else args.g1m.with_suffix(".glb")
    try:
        names = load_bone_names_json(args.bones) if args.bones is not None else None
        stats = export_g1m_to_glb(args.g1m, args.textures, output, names)
    except (OSError, ImportError, TypeError, ValueError, struct.error) as error:
        print(f"Erro: {error}", file=cast(TextIO, vars(sys)["stderr"]))
        return 1
    print(json.dumps(stats, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
