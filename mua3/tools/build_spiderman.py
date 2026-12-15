#!/usr/bin/env python3
"""Build the MUA3 Spider-Man viewer assets from an extraction inventory."""

from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import re
import struct
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Any, cast

from animation_categories import category_for_clip, category_for_suffix
from gust_animation import decode_animation
from gust_bones import inspect_g1m
from gust_model import (
    MODEL_SCALE,
    _image_to_png,
    export_g1m_bundle_to_glb,
    export_g1m_to_glb,
)

ROOT = Path(__file__).resolve().parents[1]


@dataclass(frozen=True)
class InventoryAsset:
    source: str
    output: str
    kind: str
    size: int
    sha256: str

    @property
    def path(self) -> Path:
        return (ROOT / self.output).resolve()


def load_inventory(path: Path) -> list[InventoryAsset]:
    data = json.loads(path.read_text(encoding="utf-8"))
    assets: list[InventoryAsset] = []
    inventory_root = path.resolve().parent
    project_root = ROOT.resolve()
    for raw in data.get("assets", []):
        item = dict(raw)
        output = Path(item["output"])
        direct = (project_root / output).resolve()
        relative = (inventory_root / output).resolve()
        resolved = relative if relative.is_file() and not direct.is_file() else direct
        item["output"] = resolved.relative_to(project_root).as_posix()
        assets.append(InventoryAsset(**item))
    if not assets:
        raise ValueError(f"Inventário vazio: {path}")
    return assets


def write_json(path: Path, data: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def write_compact_json(path: Path, data: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(",", ":")) + "\n",
        encoding="utf-8",
    )


def choose_model(assets: list[InventoryAsset], tools: Path) -> tuple[InventoryAsset, Any]:
    candidates = [asset for asset in assets if asset.kind == "g1m" and asset.path.is_file()]
    if not candidates:
        raise FileNotFoundError("Nenhum G1M encontrado no inventário")
    scored: list[tuple[int, int, int, int, int, InventoryAsset, Any]] = []
    failures: list[dict[str, str]] = []
    for asset in candidates:
        try:
            info = inspect_g1m(asset.path, tools)
            score = (
                1 if info.internal_skeleton_count else 0,
                1 if info.joint_count > 1 else 0,
                info.submesh_count,
                info.texture_reference_count,
                info.size,
            )
            scored.append((*score, asset, info))
        except (OSError, ValueError, IndexError, KeyError, struct.error) as error:
            failures.append({"path": asset.output, "error": str(error)})
    if not scored:
        raise ValueError(f"Nenhum G1M pôde ser inspecionado: {failures}")
    scored.sort(key=lambda item: item[:5], reverse=True)
    _, _, _, _, _, model, info = scored[0]
    print(f"Modelo selecionado: {model.output} ({info.joint_count} ossos, {info.submesh_count} submeshes)", flush=True)
    return model, info


def choose_model_bundle(
    assets: list[InventoryAsset], tools: Path
) -> tuple[InventoryAsset, list[InventoryAsset], Any]:
    """Escolhe um modelo completo, aceitando esqueleto e geometrias separados."""
    candidates = [asset for asset in assets if asset.kind == "g1m" and asset.path.is_file()]
    if not candidates:
        raise FileNotFoundError("Nenhum G1M encontrado no inventário")
    inspections: dict[str, Any] = {}
    failures: list[dict[str, str]] = []
    for asset in candidates:
        try:
            inspections[asset.output] = inspect_g1m(asset.path, tools)
        except (OSError, ValueError, IndexError, KeyError, struct.error) as error:
            failures.append({"path": asset.output, "error": str(error)})

    groups: dict[str, list[InventoryAsset]] = {}
    for asset in candidates:
        groups.setdefault(asset.source, []).append(asset)
    scored: list[tuple[int, int, int, int, int, int, InventoryAsset, list[InventoryAsset], Any]] = []
    for source, group in groups.items():
        skeletons = [
            asset for asset in group
            if asset.output in inspections
            and inspections[asset.output].internal_skeleton_count
            and inspections[asset.output].joint_count > 1
        ]
        if not skeletons:
            continue
        skeleton = max(skeletons, key=lambda asset: inspections[asset.output].joint_count)
        info = inspections[skeleton.output]
        complete = [
            asset for asset in group
            if asset.output in inspections and inspections[asset.output].submesh_count > 0
        ]
        if any(inspections[asset.output].internal_skeleton_count for asset in complete):
            geometries: list[InventoryAsset] = []
        elif complete:
            # Todas as geometrias do pacote são peças do mesmo personagem
            # (cabeça, membros, arma e cloth em arquivos separados — ex.:
            # cabeça do Colossus, corpo do Reed Richards). LODs ficam dentro
            # de cada G1MG (meshGroups), não entre arquivos.
            geometries = complete
        else:
            geometries = []
        # Métricas da geometria primária (como antes de incluir todas): a
        # soma sobre todas as peças distorcia a escolha entre grupos
        # base/COS e entre variantes _00-_04 de inimigos.
        primary = (
            max(geometries, key=lambda asset: inspections[asset.output].submesh_count)
            if geometries
            else None
        )
        # O build "base" nunca deve cair num grupo COS*: trajes do update
        # têm esqueletos reais com mais juntas e venceriam pelos critérios
        # geométricos (como acontecia com os stubs do RomFS base, que
        # perdiam por terem 1 junta).
        score = (
            0 if re.search(r"_COS\d", Path(source).name.upper()) else 1,
            info.joint_count,
            1 if geometries else 0,
            inspections[primary.output].submesh_count if primary else 0,
            inspections[primary.output].texture_reference_count if primary else 0,
            sum(asset.size for asset in group),
        )
        scored.append((*score, skeleton, geometries, info))
    if not scored:
        raise ValueError(f"Nenhum bundle G1M pôde ser inspecionado: {failures}")
    scored.sort(key=lambda item: item[:6], reverse=True)
    _, _, _, _, _, _, model, geometries, info = scored[0]
    detail = f"{len(geometries)} geometrias separadas" if geometries else "modelo único"
    print(
        f"Modelo selecionado: {model.output} ({info.joint_count} ossos, {detail})",
        flush=True,
    )
    return model, geometries, info


def choose_textures(assets: list[InventoryAsset], model: InventoryAsset) -> Path | None:
    metadata = [
        asset for asset in assets
        if asset.kind == "texture-metadata" and asset.path.name == "g1t.json"
    ]
    if not metadata:
        return None
    model_prefix = Path(model.source).name.split("_mdl", 1)[0]
    metadata.sort(key=lambda asset: (
        1 if Path(asset.source).name.startswith(model_prefix) else 0,
        1 if "_COS" not in Path(asset.source).name.upper() else 0,
        len(set(Path(asset.source).parent.parts) & set(Path(model.source).parent.parts)),
        asset.size,
    ), reverse=True)
    return metadata[0].path.parent


def choose_oid(assets: list[InventoryAsset], model: InventoryAsset) -> Path | None:
    candidates = [asset for asset in assets if asset.kind == "oid" and asset.path.is_file()]
    if not candidates:
        return None
    model_parent = Path(model.source).parent
    candidates.sort(key=lambda asset: (
        1 if asset.source == model.source else 0,
        len(set(Path(asset.source).parent.parts) & set(model_parent.parts)),
    ), reverse=True)
    return candidates[0].path


def convert_textures(texture_dir: Path | None, output_dir: Path) -> list[str]:
    if texture_dir is None:
        return []
    output_dir.mkdir(parents=True, exist_ok=True)
    converted: list[str] = []
    suffixes = {".dds", ".png", ".jpg", ".jpeg", ".webp", ".tga", ".bmp"}
    sources = sorted(path for path in texture_dir.iterdir() if path.is_file() and path.suffix.lower() in suffixes)
    for source in sources:
        target = output_dir / f"{source.stem}.png"
        try:
            from PIL import Image

            with Image.open(source) as image:
                image.convert("RGBA").save(target)
        except (OSError, ValueError, NotImplementedError, subprocess.CalledProcessError):
            if source.suffix.lower() != ".dds":
                raise
            try:
                target.write_bytes(_image_to_png(source))
            except (OSError, ValueError, subprocess.CalledProcessError) as error:
                print(f"Aviso: textura {source.name} não convertida ({error})", flush=True)
                continue
        converted.append(target.relative_to(ROOT).as_posix())
    return converted


def _quaternion_multiply(left: list[float], right: list[float]) -> list[float]:
    ax, ay, az, aw = left
    bx, by, bz, bw = right
    return [
        aw * bx + ax * bw + ay * bz - az * by,
        aw * by - ax * bz + ay * bw + az * bx,
        aw * bz + ax * by - ay * bx + az * bw,
        aw * bw - ax * bx - ay * by - az * bz,
    ]


def _quaternion_conjugate(value: list[float]) -> list[float]:
    return [-value[0], -value[1], -value[2], value[3]]


def build_animations(
    assets: list[InventoryAsset],
    info: Any,
    output: Path,
    rig_offset: tuple[float, float, float] = (0.0, 0.0, 0.0),
    rig_roots: frozenset[str] = frozenset(),
    rotation_mode: str = "absolute",
    rest_rotations: dict[str, list[float]] | None = None,
    character_id: str = "spiderman",
    apply_categories: bool = True,
) -> tuple[dict[str, Any], list[dict[str, str]]]:
    clips: list[Any] = []
    provenance: list[dict[str, Any]] = []
    failures: list[dict[str, str]] = []
    unbound_track_count = 0
    bound_track_count = 0
    known_bones = set(info.bone_id_to_name.values())
    seen: set[str] = set()
    candidates = [asset for asset in assets if asset.kind in {"g1a", "g2a"} and asset.path.is_file()]
    for asset in candidates:
        name = asset.path.stem
        if name in seen:
            name = f"{name}_{asset.sha256[:8]}"
        seen.add(name)
        try:
            document = decode_animation(asset.path.read_bytes(), name, info.bone_id_to_name)
            clip = document["clips"][0]
            bound_tracks = [track for track in clip["tracks"] if track["bone"] in known_bones]
            unbound_track_count += len(clip["tracks"]) - len(bound_tracks)
            bound_track_count += len(bound_tracks)
            if not bound_tracks:
                failures.append({"path": asset.output, "error": "Nenhuma track vinculada ao esqueleto"})
                continue
            clip["tracks"] = bound_tracks
            for track in bound_tracks:
                track["positions"] = [value * MODEL_SCALE for value in track["positions"]]
                # Modo delta (comparação): q * rest^-1. O padrão absoluto
                # usa o quaternion axis-angle direto, que é a rotação
                # local absoluta na convenção do GLB (ver README).
                if rotation_mode == "delta" and rest_rotations:
                    rest = rest_rotations.get(track["bone"])
                    if rest is not None:
                        inverse = _quaternion_conjugate(rest)
                        quaternions = track["quaternions"]
                        converted: list[float] = []
                        for offset in range(0, len(quaternions) - 3, 4):
                            converted.extend(
                                _quaternion_multiply(
                                    quaternions[offset : offset + 4], inverse
                                )
                            )
                        track["quaternions"] = converted
                # Os ossos raiz recebem o offset do rig no bind; se a track de
                # posição sobrescreve a posição local, o mesmo offset precisa
                # ser aplicado para o personagem não "pular" ao tocar o clipe.
                if track["bone"] in rig_roots and rig_offset != (0.0, 0.0, 0.0):
                    positions = track["positions"]
                    for index in range(0, len(positions) - 2, 3):
                        for axis in range(3):
                            positions[index + axis] += rig_offset[axis]
            if not apply_categories:
                category = None
            elif character_id == "spiderman":
                category = category_for_clip(str(clip["name"]))
            else:
                category = category_for_suffix(str(clip["name"])[-4:])
            if category is not None:
                clip_record = cast(dict[str, Any], clip)
                clip_record["category"] = category[0]
                clip_record["label"] = category[1]
            clips.append(clip)
            provenance.append({"file": asset.output, "source": asset.source, "sha256": asset.sha256, "clip_count": 1})
        except (OSError, ValueError, IndexError, KeyError, struct.error) as error:
            failures.append({"path": asset.output, "error": str(error)})
    data = {
        "format": "mua3-authentic-gust-v1",
        "character": character_id,
        "provenance": {"exporter": "tools/build_spiderman.py", "sources": provenance},
        "clip_count": len(clips),
        "bound_track_count": bound_track_count,
        "unbound_track_count": unbound_track_count,
        "clips": clips,
    }
    write_compact_json(output, data)
    return data, failures


def build_vfx_catalog(
    assets: list[InventoryAsset], character_id: str = "spiderman"
) -> list[dict[str, Any]]:
    # Membros de um mesmo pacote PEFC compartilham o `source`; a chave é o
    # output para não colapsar os sub-efeitos. O raw só entra se não
    # houver membro descompactado do mesmo pacote.
    selected: dict[str, InventoryAsset] = {}
    unpacked_sources: set[str] = set()
    for asset in assets:
        if asset.kind in {"g1fx", "g1em", "gepk", "pefc", "gapk", "g1epack"}:
            unpacked_sources.add(asset.source)
    for asset in assets:
        source_name = Path(asset.source).name.lower()
        raw_effect = (
            asset.kind == "raw"
            and ("/effect/" in f"/{asset.source.lower()}" or "attacheffect" in source_name)
        )
        if asset.kind not in {"g1fx", "g1em", "gepk", "pefc", "gapk", "g1epack"} and not raw_effect:
            continue
        if asset.kind == "raw" and asset.source in unpacked_sources:
            continue
        selected[asset.output] = asset

    effects: list[dict[str, Any]] = []
    for asset in sorted(selected.values(), key=lambda item: (item.source, item.output)):
        identifier = asset.output.replace("\\", "/")
        effects.append({
            "id": identifier,
            "name": asset.path.stem,
            "path": asset.source,
            "category": "gust",
            "character": character_id,
            "textures": [],
            "status": "metadata-only",
            "unsupported": ["Gust particle decoder unavailable"],
            "definition": {
                "format": asset.kind,
                "size": asset.size,
                "sha256": asset.sha256,
                "original": asset.output,
            },
        })
    return effects


def render_thumbnail(glb: Path, output: Path) -> None:
    output.parent.mkdir(parents=True, exist_ok=True)
    script = Path(__file__).with_name("render_thumbnail.py")
    subprocess.run([
        "blender", "--background", "--factory-startup",
        "--python", str(script),
        "--", str(glb), str(output),
    ], check=True)


def _read_json(path: Path, default: dict[str, Any]) -> dict[str, Any]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default
    return data if isinstance(data, dict) else default


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("inventory", type=Path)
    parser.add_argument("--id", default="spiderman", help="ID do personagem no catálogo (padrão: spiderman)")
    parser.add_argument("--name", default="Spider-Man", help="Nome de exibição (padrão: Spider-Man)")
    parser.add_argument("--tools", type=Path, default=Path("_work/mua3-tools/MUA3_Tools/py_source"))
    parser.add_argument("--no-thumbnail", action="store_true")
    parser.add_argument(
        "--allow-no-animations",
        action="store_true",
        help="Permite modelos sem clips vinculados (slots só-geometria, ex.: atores de cutscene e boss forms)",
    )
    parser.add_argument(
        "--rotation-mode",
        choices=("delta", "absolute"),
        default="absolute",
        help="Como interpretar as rotações G2A (padrão: absolute = quaternion direto)",
    )
    args = parser.parse_args()

    character_id = str(args.id).lower()
    display_name = str(args.name)
    assets = load_inventory(args.inventory)
    model, geometries, info = choose_model_bundle(assets, args.tools)
    oid = choose_oid(assets, model)
    if oid:
        info = inspect_g1m(model.path, args.tools, oid.read_bytes())
    texture_dir = choose_textures(assets, model)

    model_out = ROOT / f"assets/models/{character_id}.glb"
    texture_out = ROOT / f"assets/models/{character_id}/textures"
    if geometries:
        stats = export_g1m_bundle_to_glb(
            model.path,
            [asset.path for asset in geometries],
            texture_dir,
            model_out,
            info.bone_id_to_name,
        )
    else:
        stats = export_g1m_to_glb(model.path, texture_dir, model_out, info.bone_id_to_name)
    _skipped = int(stats.get("skipped_submeshes", 0))
    _warnings = [str(w) for w in stats.get("warnings", [])]
    _invalid_skips = [
        w for w in _warnings if "caixa do esqueleto" in w
    ]
    if stats["meshes"] == 0 or (_skipped and len(_invalid_skips) != _skipped):
        raise ValueError(f"Exportação incompleta do modelo: {stats}")
    if _skipped:
        print(
            f"Aviso: {_skipped} submesh(es) inválida(s) fora da caixa do "
            f"esqueleto omitida(s): {_invalid_skips}",
            flush=True,
        )
    textures = convert_textures(texture_dir, texture_out)
    animation_out = ROOT / f"assets/animations/{character_id}.json"
    raw_offset = [float(value) for value in stats.get("rig_offset", (0.0, 0.0, 0.0))]
    rig_offset = (
        raw_offset[0] if len(raw_offset) > 0 else 0.0,
        raw_offset[1] if len(raw_offset) > 1 else 0.0,
        raw_offset[2] if len(raw_offset) > 2 else 0.0,
    )
    rig_roots = frozenset(str(name) for name in stats.get("rig_roots", ()))
    rest_rotations = {
        str(name): [float(value) for value in rotation]
        for name, rotation in stats.get("rig_rest_rotations", {}).items()
    }
    animations, animation_failures = build_animations(
        assets,
        info,
        animation_out,
        rig_offset,
        rig_roots,
        args.rotation_mode,
        rest_rotations,
        character_id,
        True,
    )
    if animations["clip_count"] == 0 and not args.allow_no_animations:
        raise ValueError("Nenhuma animação pôde ser vinculada ao esqueleto")
    animation_gzip = animation_out.with_suffix(".json.gz")
    with gzip.open(animation_gzip, "wt", encoding="utf-8", compresslevel=6) as stream:
        json.dump(animations, stream, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
    if character_id == "spiderman":
        write_json(
            ROOT / "assets/animations/categories.json",
            {
                str(entry["name"]): {
                    "category": entry.get("category"),
                    "label": entry.get("label"),
                }
                for entry in animations["clips"]
            },
        )
    effects = build_vfx_catalog(assets, character_id)

    thumbnail = ROOT / f"assets/models/thumbs/{character_id}.png"
    if not args.no_thumbnail:
        render_thumbnail(model_out, thumbnail)

    # Variante COS02: mesmo esqueleto/geometria do base, texturas próprias.
    variant_entries: list[dict[str, Any]] = []
    cos02_assets = [asset for asset in assets if asset.kind != "g1m" or "COS02" in asset.source]
    if character_id == "spiderman" and any(
        asset.kind == "g1m" and "COS02" in asset.source for asset in assets
    ):
        cos02_model, cos02_geometries, cos02_info = choose_model_bundle(cos02_assets, args.tools)
        cos02_texture_dir = choose_textures(assets, cos02_model)
        cos02_out = ROOT / "assets/models/spiderman_cos02.glb"
        if cos02_geometries:
            cos02_stats = export_g1m_bundle_to_glb(
                cos02_model.path,
                [asset.path for asset in cos02_geometries],
                cos02_texture_dir,
                cos02_out,
                cos02_info.bone_id_to_name,
            )
        else:
            cos02_stats = export_g1m_to_glb(
                cos02_model.path, cos02_texture_dir, cos02_out, cos02_info.bone_id_to_name
            )
        _cos_skipped = int(cos02_stats.get("skipped_submeshes", 0))
        _cos_warnings = [str(w) for w in cos02_stats.get("warnings", [])]
        _cos_invalid = [w for w in _cos_warnings if "caixa do esqueleto" in w]
        if cos02_stats["meshes"] == 0 or (
            _cos_skipped and len(_cos_invalid) != _cos_skipped
        ):
            raise ValueError(f"Exportação incompleta do COS02: {cos02_stats}")
        if _cos_skipped:
            print(
                f"Aviso: {_cos_skipped} submesh(es) inválida(s) fora da caixa "
                f"do esqueleto omitida(s) no COS02: {_cos_invalid}",
                flush=True,
            )
        cos02_textures = convert_textures(
            cos02_texture_dir, ROOT / "assets/models/spiderman_cos02/textures"
        )
        cos02_thumb = ROOT / "assets/models/thumbs/spiderman_cos02.png"
        if not args.no_thumbnail:
            render_thumbnail(cos02_out, cos02_thumb)
        cos02_glb = Path(str(cos02_stats.get("output", "")))
        cos02_version = (
            hashlib.sha256(cos02_glb.read_bytes()).hexdigest()[:8] if cos02_glb.is_file() else "2"
        )
        variant_entries.append({
            "id": "spiderman_cos02",
            "name": "Spider-Man",
            "costume": "COS02",
            "file": f"assets/models/spiderman_cos02.glb?v={cos02_version}",
            "source": cos02_model.source,
            "geometry_sources": [asset.source for asset in cos02_geometries],
            "textures": len(cos02_textures),
            "verts": cos02_stats.get("vertices", 0),
            "tris": cos02_stats.get("triangles", 0),
            "bones": cos02_stats.get("joints", cos02_info.joint_count),
            "accent": "#3b82c4",
            "thumb": cos02_thumb.relative_to(ROOT).as_posix() if cos02_thumb.exists() else None,
        })

    glb_path = Path(str(stats.get("output", "")))
    glb_version = (
        hashlib.sha256(glb_path.read_bytes()).hexdigest()[:8]
        if glb_path.is_file()
        else "2"
    )
    base_entry = {
        "id": character_id,
        "name": display_name,
        "costume": "Base",
        "file": f"assets/models/{character_id}.glb?v={glb_version}",
        "source": model.source,
        "geometry_sources": [asset.source for asset in geometries],
        "textures": len(textures),
        "verts": stats.get("vertices", 0),
        "tris": stats.get("triangles", 0),
        "bones": stats.get("joints", info.joint_count),
        "accent": "#e62429" if character_id == "spiderman" else "#8b95a1",
        "thumb": thumbnail.relative_to(ROOT).as_posix() if thumbnail.exists() else None,
    }
    models_path = ROOT / "assets/models/models.json"
    existing_models = _read_json(models_path, {"models": []})
    replaced_ids = {character_id, *[str(entry["id"]) for entry in variant_entries]}
    kept_models = [
        entry for entry in existing_models.get("models", [])
        if isinstance(entry, dict) and entry.get("id") not in replaced_ids
    ]
    write_json(models_path, {
        "format": "mua3-models-v1",
        "game": "Marvel Ultimate Alliance 3: The Black Order",
        "models": [*kept_models, base_entry, *variant_entries],
    })
    animation_version = hashlib.sha256(animation_gzip.read_bytes()).hexdigest()[:8]
    # `spiderman` fica com o nome puro para clientes antigos continuarem
    # funcionando; o sufixo de versão é um campo separado que o viewer novo
    # usa para furar cache sem quebrar quem tem JS velho em cache.
    animation_index: dict[str, str] = {
        character_id: f"{character_id}.json.gz",
        f"{character_id}_version": animation_version,
    }
    for entry in variant_entries:
        animation_index[str(entry["id"])] = f"{character_id}.json.gz"
    index_path = ROOT / "assets/animations/index.json"
    merged_index = _read_json(index_path, {})
    merged_index.update(animation_index)
    write_json(index_path, merged_index)
    curated_path = ROOT / "assets/vfx/effects_curated.json"
    existing_effects = _read_json(curated_path, {"effects": []}).get("effects", [])
    kept_effects = [
        entry for entry in existing_effects
        if isinstance(entry, dict) and entry.get("character") != character_id
    ]
    merged_effects = [*kept_effects, *effects]
    write_json(curated_path, {"format": "mua3-vfx-curated-v1", "effects": merged_effects})
    with gzip.open(ROOT / "assets/vfx/effects.json.gz", "wt", encoding="utf-8") as stream:
        json.dump({"format": "mua3-vfx-catalog-v1", "effects": merged_effects}, stream)
    action_map_path = ROOT / "assets/vfx/action_map.json"
    existing_action_map = _read_json(action_map_path, {})
    action_characters = existing_action_map.get("characters", {})
    if not isinstance(action_characters, dict):
        action_characters = {}
    action_characters[character_id] = {
        "representativeModel": character_id,
        "modelIds": [character_id, *[str(entry["id"]) for entry in variant_entries]],
        "clipCount": animations["clip_count"],
    }
    write_json(action_map_path, {
        "format": "mua3_vfx_action_map_v1",
        "characters": action_characters,
        "actors": existing_action_map.get("actors", {}),
        "effects": existing_action_map.get("effects", {}),
    })
    write_json(args.inventory.resolve().parent / "build_report.json", {
        "model": model.__dict__,
        "geometries": [asset.__dict__ for asset in geometries],
        "model_stats": stats,
        "texture_dir": str(texture_dir) if texture_dir else None,
        "textures": textures,
        "animation_count": animations["clip_count"],
        "animation_rotation_mode": args.rotation_mode,
        "animation_bound_tracks": animations["bound_track_count"],
        "animation_unbound_tracks": animations["unbound_track_count"],
        "animation_failures": animation_failures,
        "vfx_count": len(effects),
        "thumbnail": str(thumbnail) if thumbnail.exists() else None,
    })
    print(f"Pronto: {animations['clip_count']} animações, {len(textures)} texturas, {len(effects)} VFX", flush=True)


if __name__ == "__main__":
    try:
        main()
    except (FileNotFoundError, ValueError, subprocess.CalledProcessError) as error:
        raise SystemExit(str(error)) from error
