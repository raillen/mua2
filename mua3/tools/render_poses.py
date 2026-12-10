#!/usr/bin/env python3
"""Renderiza poses de animação do MUA3 sem depender de GPU ou navegador.

Ferramenta de QA: aplica as tracks de um clipe ao rig do GLB exportado e
rasteriza a malha deformada com o algoritmo do pintor. Serve para comparar
convenções de rotação e para revisar visualmente os ~66 clipes.

Exemplos:
    python3 mua3/tools/render_poses.py --clip 0019_SPIDY_mot__0002 --sheet
    python3 mua3/tools/render_poses.py --clip 0019_SPIDY_mot__0002 --frame 10
"""

from __future__ import annotations

import argparse
import gzip
import json
import struct
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_GLB = ROOT / "mua3/assets/models/spiderman.glb"
DEFAULT_ANIMATIONS = ROOT / "mua3/assets/animations/spiderman.json.gz"

MODES = ("abs", "rest*delta", "delta*rest")
LIGHT = np.array([0.35, -0.55, 0.75])


class PoseError(RuntimeError):
    """Falha ao interpretar o GLB ou o catálogo de animações."""


def quaternion_matrix(quaternion: np.ndarray) -> np.ndarray:
    x, y, z, w = quaternion
    norm = x * x + y * y + z * z + w * w
    if norm < 1e-12:
        return np.eye(3)
    scale = 2.0 / norm
    sx, sy, sz, sw = x * scale, y * scale, z * scale, w * scale
    return np.array(
        [
            [1 - (sy * y + sz * z), sx * y - sw * z, sx * z + sw * y],
            [sx * y + sw * z, 1 - (sx * x + sz * z), sy * z - sw * x],
            [sx * z - sw * y, sy * z + sw * x, 1 - (sx * x + sy * y)],
        ]
    )


def quaternion_multiply(left: np.ndarray, right: np.ndarray) -> np.ndarray:
    ax, ay, az, aw = left
    bx, by, bz, bw = right
    return np.array(
        [
            aw * bx + ax * bw + ay * bz - az * by,
            aw * by - ax * bz + ay * bw + az * bx,
            aw * bz + ax * by - ay * bx + az * bw,
            aw * bw - ax * bx - ay * by - az * bz,
        ]
    )


class Rig:
    """Hierarquia de nós, skins e vértices do GLB exportado."""

    def __init__(self, path: Path) -> None:
        data = path.read_bytes()
        if len(data) < 20 or data[:4] != b"glTF":
            raise PoseError("GLB inválido")
        json_length = struct.unpack_from("<I", data, 12)[0]
        self.document: dict[str, Any] = json.loads(data[20 : 20 + json_length])
        offset = 12
        binary: bytes | None = None
        while offset < len(data):
            length, kind = struct.unpack_from("<II", data, offset)
            offset += 8
            if kind == 0x004E4942:
                binary = data[offset : offset + length]
            offset += length
        if binary is None:
            raise PoseError("GLB sem chunk binário")
        self._binary = binary
        self.nodes: list[dict[str, Any]] = self.document["nodes"]
        self.index_of = {
            node.get("name"): index for index, node in enumerate(self.nodes)
        }
        self.parents = [-1] * len(self.nodes)
        self.children: list[list[int]] = [[] for _ in self.nodes]
        for index, node in enumerate(self.nodes):
            for child in node.get("children", []):
                self.parents[child] = index
                self.children[index].append(child)
        self.meshes = self._load_meshes()

    def _accessor(self, index: int, components: int) -> np.ndarray:
        accessor = self.document["accessors"][index]
        view = self.document["bufferViews"][accessor["bufferView"]]
        start = view.get("byteOffset", 0) + accessor.get("byteOffset", 0)
        dtype = {
            5126: np.float32,
            5123: np.uint16,
            5125: np.uint32,
            5121: np.uint8,
        }[accessor["componentType"]]
        count = accessor["count"]
        values = np.frombuffer(
            self._binary, dtype=dtype, count=count * components, offset=start
        )
        return values.reshape(count, components).astype(np.float64)

    def _load_meshes(self) -> list[dict[str, Any]]:
        meshes: list[dict[str, Any]] = []
        for node in self.nodes:
            if "mesh" not in node or "skin" not in node:
                continue
            primitive = self.document["meshes"][node["mesh"]]["primitives"][0]
            skin = self.document["skins"][node["skin"]]
            inverse_bind = self._accessor(
                skin["inverseBindMatrices"], 16
            ).reshape(-1, 4, 4)
            meshes.append(
                {
                    "positions": self._accessor(primitive["attributes"]["POSITION"], 3),
                    "weights": self._accessor(primitive["attributes"]["WEIGHTS_0"], 4),
                    "joints": self._accessor(
                        primitive["attributes"]["JOINTS_0"], 4
                    ).astype(np.int64),
                    "indices": self._accessor(primitive["indices"], 1)
                    .ravel()
                    .astype(int)
                    .reshape(-1, 3),
                    "skin_joints": skin["joints"],
                    # O glTF guarda MAT4 em ordem de coluna.
                    "inverse_bind": inverse_bind.transpose(0, 2, 1),
                }
            )
        return meshes

    def rest_rotation(self, index: int) -> np.ndarray:
        return np.array(self.nodes[index].get("rotation", [0.0, 0.0, 0.0, 1.0]))

    def worlds(self, overrides: dict[int, dict[str, Any]]) -> list[np.ndarray]:
        matrices: list[np.ndarray | None] = [None] * len(self.nodes)

        def visit(index: int, parent: np.ndarray) -> None:
            node = self.nodes[index]
            translation = np.array(node.get("translation", [0.0, 0.0, 0.0]), float)
            rotation = np.array(node.get("rotation", [0.0, 0.0, 0.0, 1.0]), float)
            scale = np.array(node.get("scale", [1.0, 1.0, 1.0]), float)
            override = overrides.get(index)
            if override is not None:
                rotation = override.get("rotation", rotation)
                translation = override.get("translation", translation)
            matrix = np.eye(4)
            matrix[:3, :3] = quaternion_matrix(rotation) * scale[None, :]
            matrix[:3, 3] = translation
            world = parent @ matrix
            matrices[index] = world
            for child in self.children[index]:
                visit(child, world)

        for index in range(len(self.nodes)):
            if self.parents[index] < 0:
                visit(index, np.eye(4))
        return [matrix if matrix is not None else np.eye(4) for matrix in matrices]

    def skin(self, worlds: list[np.ndarray]) -> list[tuple[np.ndarray, np.ndarray]]:
        parts: list[tuple[np.ndarray, np.ndarray]] = []
        for mesh in self.meshes:
            matrices = np.stack(
                [
                    worlds[joint] @ mesh["inverse_bind"][index]
                    for index, joint in enumerate(mesh["skin_joints"])
                ]
            )
            positions = np.hstack(
                [mesh["positions"], np.ones((len(mesh["positions"]), 1))]
            )
            deformed = np.zeros((len(mesh["positions"]), 3))
            for slot in range(4):
                weight = mesh["weights"][:, slot]
                active = weight > 1e-6
                if not active.any():
                    continue
                influence = matrices[mesh["joints"][active, slot]][:, :3, :]
                deformed[active] += weight[active, None] * np.einsum(
                    "nij,nj->ni", influence, positions[active]
                )
            parts.append((deformed, mesh["indices"]))
        return parts


def load_animations(path: Path) -> dict[str, Any]:
    opener = gzip.open if path.suffix == ".gz" else open
    with opener(path, "rt", encoding="utf-8") as stream:
        document: dict[str, Any] = json.load(stream)
    return document


def frame_overrides(
    rig: Rig, clip: dict[str, Any], frame: int, mode: str
) -> dict[int, dict[str, Any]]:
    """Constrói as rotações locais do frame aplicando a convenção escolhida."""

    overrides: dict[int, dict[str, Any]] = {}
    for track in clip.get("tracks", []):
        index = rig.index_of.get(track["bone"])
        if index is None:
            continue
        rotations = np.array(track["quaternions"], float).reshape(-1, 4)
        sample = rotations[min(frame, len(rotations) - 1)]
        rest = rig.rest_rotation(index)
        if mode == "rest*delta":
            sample = quaternion_multiply(rest, sample)
        elif mode == "delta*rest":
            sample = quaternion_multiply(sample, rest)
        entry: dict[str, Any] = {"rotation": sample}
        if track.get("positions"):
            positions = np.array(track["positions"], float).reshape(-1, 3)
            entry["translation"] = positions[min(frame, len(positions) - 1)]
        overrides[index] = entry
    return overrides


def render(
    parts: list[tuple[np.ndarray, np.ndarray]],
    output: Path,
    width: int,
    height: int,
    label: str = "",
    frame: tuple[np.ndarray, float] | None = None,
) -> tuple[float, float, float]:
    """Rasteriza as partes com pintor e iluminação chapada.

    ``frame`` fixa centro e escala (útil para comparar frames sem a câmera
    mudar). Sem ele, o enquadramento é calculado da própria pose.
    """

    points = np.vstack([deformed for deformed, _ in parts])
    if frame is None:
        centre = (points.max(axis=0) + points.min(axis=0)) * 0.5
        extent = float((points.max(axis=0) - points.min(axis=0)).max())
    else:
        centre, extent = frame
    image = Image.new("RGB", (width, height), (24, 24, 28))
    draw = ImageDraw.Draw(image)
    scale = min(width, height) * 0.78 / max(extent, 1e-6)
    forward = np.array([0.35, 0.12, 1.0])
    forward /= np.linalg.norm(forward)
    right = np.cross(np.array([0.0, 1.0, 0.0]), forward)
    right /= np.linalg.norm(right)
    up = np.cross(forward, right)
    light = LIGHT / np.linalg.norm(LIGHT)

    faces: list[tuple[float, list[tuple[float, float]], tuple[int, int, int]]] = []
    for deformed, triangles in parts:
        local = deformed - centre
        screen_x = local @ right
        screen_y = local @ up
        depth = local @ forward
        perspective = (extent * 2.2) / (depth + extent * 2.2 + 1e-6)
        px = width / 2 + screen_x * scale * perspective * 1.8
        py = height / 2 - screen_y * scale * perspective * 1.8
        vertices = deformed[triangles]
        normals = np.cross(
            vertices[:, 1] - vertices[:, 0], vertices[:, 2] - vertices[:, 0]
        )
        lengths = np.linalg.norm(normals, axis=1)
        lengths[lengths < 1e-12] = 1.0
        shade = np.abs((normals / lengths[:, None]) @ light)
        face_depth = depth[triangles].mean(axis=1)
        for row, value in enumerate(face_depth):
            a, b, c = triangles[row]
            tone = int(45 + 190 * float(shade[row]))
            faces.append(
                (
                    float(value),
                    [(px[a], py[a]), (px[b], py[b]), (px[c], py[c])],
                    (min(255, tone + 25), min(255, int(tone * 0.34)), min(255, int(tone * 0.34))),
                )
            )
    for _depth, polygon, color in sorted(faces, key=lambda item: -item[0]):
        draw.polygon(polygon, fill=color)
    if label:
        draw.text((5, height - 14), label, fill=(210, 210, 220))
    output.parent.mkdir(parents=True, exist_ok=True)
    image.save(output)
    return (
        float(np.ptp(points[:, 0])),
        float(np.ptp(points[:, 1])),
        float(np.ptp(points[:, 2])),
    )


def pose_frame(
    rig: Rig, clip: dict[str, Any], frame: int, mode: str
) -> list[tuple[np.ndarray, np.ndarray]]:
    worlds = rig.worlds(frame_overrides(rig, clip, frame, mode))
    return rig.skin(worlds)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--glb", type=Path, default=DEFAULT_GLB)
    parser.add_argument("--animations", type=Path, default=DEFAULT_ANIMATIONS)
    parser.add_argument("--clip", required=True)
    parser.add_argument("--frame", type=int, default=0)
    parser.add_argument("--mode", choices=MODES, default="abs")
    parser.add_argument("--sheet", action="store_true", help="Sequência de 8 frames")
    parser.add_argument("--out", type=Path, default=Path("/tmp/pose.png"))
    parser.add_argument("--width", type=int, default=150)
    parser.add_argument("--height", type=int, default=210)
    args = parser.parse_args(argv)

    rig = Rig(args.glb)
    animation = load_animations(args.animations)
    clip = next(
        (item for item in animation["clips"] if item["name"] == args.clip), None
    )
    if clip is None:
        raise PoseError(f"clipe não encontrado: {args.clip}")

    frames = [
        max(len(track["quaternions"]) // 4 for track in clip["tracks"] if track.get("quaternions"))
        if clip.get("tracks")
        else 1
    ][0]

    bind = rig.skin(rig.worlds({}))
    bind_points = np.vstack([deformed for deformed, _ in bind])
    viewport = (
        (bind_points.max(axis=0) + bind_points.min(axis=0)) * 0.5,
        float((bind_points.max(axis=0) - bind_points.min(axis=0)).max()),
    )

    if not args.sheet:
        parts = pose_frame(rig, clip, args.frame, args.mode)
        size = render(
            parts,
            args.out,
            args.width * 2,
            args.height * 2,
            f"{args.clip} f{args.frame} {args.mode}",
            viewport,
        )
        print(f"{args.out} dims {size[0]:.2f} x {size[1]:.2f} x {size[2]:.2f}")
        return 0

    columns = 8
    sheet = Image.new("RGB", (columns * args.width, args.height), (18, 18, 22))
    for column in range(columns):
        frame = max(0, int(frames * column / columns))
        parts = pose_frame(rig, clip, frame, args.mode)
        render(
            parts,
            Path("/tmp/_pose_frame.png"),
            args.width,
            args.height,
            f"f{frame}",
            viewport,
        )
        sheet.paste(Image.open("/tmp/_pose_frame.png"), (column * args.width, 0))
    sheet.save(args.out)
    print(f"{args.out} ({columns} frames, clipe com {frames} frames)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())