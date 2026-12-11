#!/usr/bin/env python3
"""Parser/exportador G1EM (``ME1G``): geometria de efeitos dos pacotes PEFC.

Formato reverso a partir do template 010 (`G1EM.bt`) validado byte a byte
contra os 105 PEFC do RomFS (70 já descompactados + os demais via split):

- header 16 B: magic ``ME1G``, versão ``1000``, headerSize=16,
  u16 modelCount, u16 meshCount;
- models[modelCount]: u32 semanticCount; semantics × (i16 bufferID,
  i16 offset, i16 dataType, i16 semantic); u32 vertexCount,
  u32 vertexStride, u32 idxCount, u32 idxKind (1=u16, 2=u32);
  vértices (vertexCount × vertexStride) e índices (idxCount × idxKind);
- meshes[meshCount]: 6×u32 (modelID, primType, vOffset, vCount,
  idxOffset, idxCount) — faixas dentro do buffer do modelo;
- trailer[meshCount]: 20 B por mesh = 4×u32 (hash de material Gust;
  meshes do mesmo material compartilham os 16 B) + 2×u16:
  - u16[0]: bitmask das semânticas presentes no submodelo (bit0=POSITION,
    bit1=NORMAL, bit2=COLOR, bit3=TEXCOORD, bit4=TANGENT) — 13/15/31
    conforme o formato de vértice, determinístico nos 5.086 meshes;
  - u16[1]: também correlaciona com o formato (17/21/29) mas com
    exceções não explicadas (formatos menores ocasionalmente com 29,
    como o formato completo) — semântica fina desconhecida.
  Os 260 u32 distintos de um PEFC não ocorrem no G1T irmão (nem bruto,
  nem via g1t.json) nem nos G1FX: a tabela hash→textura não está no
  pacote, portanto a textura da geometria de efeito não é resolvível
  a partir do PEFC sem inventar vínculo.

Semânticas (enum do vendor): 0 POSITION, 3 NORMAL, 5 TEXCOORD,
6 TANGENT, 10 COLOR. ``primType`` é sempre 4 (triangle strip) nos
arquivos do jogo; a conversão para lista preserva a ordem e os
triângulos degenerados de costura do strip.

As posições são em centímetros como as do G1M (mesma convenção Gust),
portanto escala-se por 0.01 na exportação — mesma hipótese já validada
para os modelos de personagem.
"""

from __future__ import annotations

import json
import struct
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
from gust_model import MODEL_SCALE, _vertex_format

SEMANTIC_NAMES = {0: "POSITION", 3: "NORMAL", 5: "TEXCOORD", 6: "TANGENT", 10: "COLOR"}
INDEX_BYTES = {1: 2, 2: 4}
COMPONENTS = {"POSITION": 3, "NORMAL": 3, "TEXCOORD": 2, "COLOR": 4}
GLTF_TYPES = {2: "VEC2", 3: "VEC3", 4: "VEC4"}


class EffectModelError(ValueError):
    """G1EM inválido ou fora do formato reverso conhecido."""


@dataclass(frozen=True)
class Semantic:
    buffer_id: int
    offset: int
    data_type: int
    semantic: int


@dataclass(frozen=True)
class EffectSubmodel:
    semantics: tuple[Semantic, ...]
    vertex_count: int
    vertex_stride: int
    index_count: int
    index_bytes: int
    vertices_offset: int
    indices_offset: int


@dataclass(frozen=True)
class EffectMesh:
    model_id: int
    prim_type: int
    vertex_offset: int
    vertex_count: int
    index_offset: int
    index_count: int


@dataclass(frozen=True)
class EffectModelFile:
    submodels: tuple[EffectSubmodel, ...]
    meshes: tuple[EffectMesh, ...]


def parse_g1em(data: bytes) -> EffectModelFile:
    """Parseia e valida um G1EM completo; qualquer desvio levanta erro."""
    if len(data) < 16 or data[:4] != b"ME1G" or data[4:8] != b"1000":
        raise EffectModelError("G1EM inválido: magic/versão inesperados")
    header_size, model_count, mesh_count = struct.unpack_from("<Ihh", data, 8)
    if header_size != 16 or model_count < 0 or mesh_count < 0:
        raise EffectModelError("G1EM inválido: cabeçalho inconsistente")
    position = 16
    submodels: list[EffectSubmodel] = []
    for index in range(model_count):
        if position + 4 > len(data):
            raise EffectModelError(f"Modelo {index} truncado")
        semantic_count, = struct.unpack_from("<I", data, position)
        position += 4
        if not 1 <= semantic_count <= 16:
            raise EffectModelError(f"Modelo {index}: semanticCount={semantic_count}")
        semantics = tuple(
            Semantic(*struct.unpack_from("<4h", data, position + 8 * k))
            for k in range(semantic_count)
        )
        position += 8 * semantic_count
        vertex_count, vertex_stride, index_count, index_kind = struct.unpack_from(
            "<4I", data, position
        )
        position += 16
        if index_kind not in INDEX_BYTES:
            raise EffectModelError(f"Modelo {index}: idxKind={index_kind}")
        index_bytes = INDEX_BYTES[index_kind]
        end = position + vertex_count * vertex_stride + index_count * index_bytes
        if vertex_stride <= 0 or end > len(data):
            raise EffectModelError(f"Modelo {index}: buffers fora do arquivo")
        submodels.append(
            EffectSubmodel(
                semantics, vertex_count, vertex_stride, index_count,
                index_bytes, position, position + vertex_count * vertex_stride,
            )
        )
        position = end
    meshes: list[EffectMesh] = []
    for index in range(mesh_count):
        if position + 24 > len(data):
            raise EffectModelError(f"Mesh {index} truncada")
        mesh = EffectMesh(*struct.unpack_from("<6I", data, position))
        position += 24
        if mesh.model_id >= model_count:
            raise EffectModelError(f"Mesh {index}: modelID fora da tabela")
        sub = submodels[mesh.model_id]
        if mesh.vertex_offset + mesh.vertex_count > sub.vertex_count:
            raise EffectModelError(f"Mesh {index}: faixa de vértices fora do modelo")
        if mesh.index_offset + mesh.index_count > sub.index_count:
            raise EffectModelError(f"Mesh {index}: faixa de índices fora do modelo")
        if mesh.prim_type != 4:
            raise EffectModelError(f"Mesh {index}: primType={mesh.prim_type} não suportado")
        meshes.append(mesh)
    if len(data) - position != mesh_count * 20:
        raise EffectModelError("Trailer G1EM com tamanho inesperado")
    return EffectModelFile(tuple(submodels), tuple(meshes))


def _decode_attribute(
    data: bytes, submodel: EffectSubmodel, semantic: Semantic, wanted: int
) -> np.ndarray:
    """Decodifica um atributo como float32 com ``wanted`` componentes."""
    fmt = _vertex_format(semantic.data_type, "<")
    dtype = fmt.dtype
    components = fmt.size
    itemsize = dtype.itemsize * components
    raw = np.frombuffer(data, dtype=np.uint8, count=submodel.vertex_count * submodel.vertex_stride, offset=submodel.vertices_offset)
    rows = np.lib.stride_tricks.as_strided(
        raw, shape=(submodel.vertex_count, submodel.vertex_stride), strides=(submodel.vertex_stride, 1)
    )[:, semantic.offset : semantic.offset + itemsize]
    values = np.ascontiguousarray(rows).view(dtype).reshape(submodel.vertex_count, components)
    result = np.zeros((submodel.vertex_count, wanted), dtype=np.float32)
    take = min(components, wanted)
    if fmt.normalized:
        result[:, :take] = values[:, :take].astype(np.float32) / 255.0
    else:
        result[:, :take] = values[:, :take].astype(np.float32)
    if wanted == 4 and components < 4 and semantic.semantic == 10:
        result[:, 3] = 1.0
    return result


def _strip_to_list(indices: np.ndarray) -> np.ndarray:
    """Converte triangle strip em lista, com flip de winding nos ímpares."""
    if len(indices) < 3:
        return np.empty(0, dtype=np.uint32)
    a = indices[:-2]
    b = indices[1:-1]
    c = indices[2:]
    flip = (np.arange(len(a)) % 2) == 1
    first = np.where(flip, b, a)
    third = np.where(flip, a, c)
    out = np.empty((len(a), 3), dtype=np.uint32)
    out[:, 0] = first.astype(np.uint32)
    out[:, 1] = b.astype(np.uint32)
    out[:, 2] = third.astype(np.uint32)
    return out.reshape(-1)


class _GlbBuilder:
    def __init__(self) -> None:
        self.blob = bytearray()
        self.views: list[dict[str, Any]] = []
        self.accessors: list[dict[str, Any]] = []

    def add_array(self, array: np.ndarray, component_type: int, type_name: str, *, target: int | None = None, min_max: bool = False) -> int:
        raw = np.ascontiguousarray(array).tobytes()
        offset = len(self.blob)
        padding = (-offset) % 4
        if padding:
            self.blob += b"\x00" * padding
            offset = len(self.blob)
        self.blob += raw
        view: dict[str, Any] = {"buffer": 0, "byteOffset": offset, "byteLength": len(raw)}
        if target is not None:
            view["target"] = target
        self.views.append(view)
        accessor: dict[str, Any] = {
            "bufferView": len(self.views) - 1,
            "componentType": component_type,
            "count": int(array.shape[0]),
            "type": type_name,
        }
        if min_max and array.ndim == 2 and array.shape[1] > 0:
            accessor["min"] = [float(v) for v in array.min(axis=0)]
            accessor["max"] = [float(v) for v in array.max(axis=0)]
        self.accessors.append(accessor)
        return len(self.accessors) - 1

    def finish(self, document: dict[str, Any]) -> bytes:
        document["buffers"] = [{"byteLength": len(self.blob)}]
        document["bufferViews"] = self.views
        document["accessors"] = self.accessors
        json_bytes = json.dumps(document, ensure_ascii=False, separators=(",", ":")).encode()
        json_bytes += b" " * ((-len(json_bytes)) % 4)
        bin_bytes = bytes(self.blob) + b"\x00" * ((-len(self.blob)) % 4)
        total = 12 + 8 + len(json_bytes) + 8 + len(bin_bytes)
        return (
            struct.pack("<4s2I", b"glTF", 2, total)
            + struct.pack("<2I", len(json_bytes), 0x4E4F534A)
            + json_bytes
            + struct.pack("<2I", len(bin_bytes), 0x004E4942)
            + bin_bytes
        )


def export_g1em_to_glb(data: bytes, out_path: str | Path) -> dict[str, Any]:
    """Exporta um G1EM para GLB (sem texturas: o trailer não resolve para o G1T irmão)."""
    parsed = parse_g1em(data)
    builder = _GlbBuilder()
    meshes: list[dict[str, Any]] = []
    nodes: list[dict[str, Any]] = []
    decoded: dict[tuple[int, int], np.ndarray] = {}
    for mesh_index, mesh in enumerate(parsed.meshes):
        sub = parsed.submodels[mesh.model_id]
        attributes: dict[str, int] = {}
        for semantic in sub.semantics:
            name = SEMANTIC_NAMES.get(semantic.semantic)
            if name is None or name not in COMPONENTS:
                continue
            key = (mesh.model_id, semantic.semantic)
            if key not in decoded:
                arr = _decode_attribute(data, sub, semantic, COMPONENTS[name])
                if name == "POSITION":
                    arr = arr * MODEL_SCALE
                decoded[key] = arr
            full = decoded[key]
            sliced = np.ascontiguousarray(full[mesh.vertex_offset : mesh.vertex_offset + mesh.vertex_count])
            gltf_name = "TEXCOORD_0" if name == "TEXCOORD" else name
            attributes[gltf_name] = builder.add_array(
                sliced, 5126, GLTF_TYPES[COMPONENTS[name]],
                target=34962, min_max=(name == "POSITION"),
            )
        dtype = "<u2" if sub.index_bytes == 2 else "<u4"
        raw_indices = np.frombuffer(data, dtype=dtype, count=mesh.index_count, offset=sub.indices_offset + mesh.index_offset * sub.index_bytes).astype(np.int64)
        triangles = _strip_to_list(raw_indices)
        if triangles.size:
            triangles = (triangles.astype(np.int64) - mesh.vertex_offset).astype(np.uint32)
            if int(triangles.max()) >= mesh.vertex_count:
                raise EffectModelError(f"Mesh {mesh_index}: índice fora da faixa de vértices")
        index_accessor = builder.add_array(triangles, 5125, "SCALAR", target=34963)
        primitive: dict[str, Any] = {
            "attributes": attributes,
            "indices": index_accessor,
            "material": 0,
            "mode": 4,
        }
        meshes.append({"name": f"mesh{mesh_index}", "primitives": [primitive]})
        nodes.append({"name": f"mesh{mesh_index}", "mesh": mesh_index})
    document: dict[str, Any] = {
        "asset": {"version": "2.0", "generator": "mua3 gust_effect_model"},
        "scene": 0,
        "scenes": [{"nodes": list(range(len(nodes)))}],
        "nodes": nodes,
        "meshes": meshes,
        "materials": [
            {
                "name": "effect",
                "pbrMetallicRoughness": {"baseColorFactor": [1, 1, 1, 1]},
                "doubleSided": True,
            }
        ],
    }
    out = Path(out_path)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(builder.finish(document))
    return {
        "submodels": len(parsed.submodels),
        "meshes": len(parsed.meshes),
        "bytes": out.stat().st_size,
    }
