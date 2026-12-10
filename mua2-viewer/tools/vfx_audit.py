#!/usr/bin/env python3
"""Audit VFX source coverage, runtime asset resolution and recreation safety."""
from __future__ import annotations

import gzip
import json
import re
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
VIEWER = ROOT / 'mua2-viewer'
VFX = VIEWER / 'assets/vfx'


def load_catalog() -> list[dict[str, Any]]:
    with gzip.open(VFX / 'effects.json.gz', 'rt', encoding='utf-8') as stream:
        return json.load(stream)['effects']


def ref_variants(ref: str) -> set[str]:
    clean = ref.replace('\\', '/').lower()
    if clean.endswith(('.igb', '.igz')):
        clean = clean.rsplit('.', 1)[0]
    return {clean, clean.removeprefix('models/'), clean.removeprefix('actors/'), Path(clean).name, Path(clean).stem}


def procedural_texture(ref: str) -> bool:
    name = ref.lower()
    return any(token in name for token in (
        'lightning', 'electric', 'shckbnd', 'spark', 'flame', 'fire', 'burn', 'scorch',
        'candle', 'ice', 'frost', 'snow', 'bubble', 'crack', 'debris', 'ripple', 'wave',
        'puddle', 'rain', 'water', 'spray', 'splash', 'feather', 'fur', 'hair', 'halo',
        'flare', 'spots', 'glow',
    ))


def main() -> None:
    effects = load_catalog()
    recreated_data = json.loads((VFX / 'recreated.json').read_text(encoding='utf-8'))
    recreated = recreated_data['effects']
    action_map = json.loads((VFX / 'action_map.json').read_text(encoding='utf-8'))
    model_map = json.loads((VFX / 'model_map.json').read_text(encoding='utf-8'))
    texture_map = json.loads((VFX / 'texture_map.json').read_text(encoding='utf-8'))
    sound_map = json.loads((VFX / 'sound_map.json').read_text(encoding='utf-8'))

    authentic_by_id = {effect['id']: effect for effect in effects}
    recreated_ids = {effect['id'] for effect in recreated}
    source_ids = {path.relative_to(ROOT / '_work/igz_effects').with_suffix('').as_posix() for path in (ROOT / '_work/igz_effects').rglob('*.igz')}

    model_refs = {prim['modelRef'] for effect in effects for prim in effect.get('definition', {}).get('primitives', []) if prim.get('modelRef')}
    missing_models = sorted(ref for ref in model_refs if not any(variant in model_map for variant in ref_variants(ref)))

    texture_refs = {texture for effect in effects for prim in effect.get('definition', {}).get('primitives', []) for texture in prim.get('shaderTextures', [])}
    missing_textures = sorted(ref for ref in texture_refs if not any(variant in texture_map for variant in ref_variants(ref)))

    unresolved_sounds = []
    unresolved_sound_pairs: set[tuple[str, str | None]] = set()
    for effect in effects:
        for prim in effect.get('definition', {}).get('primitives', []):
            bank = prim.get('soundBank')
            if not bank:
                continue
            bank_key = re.sub(r'\.(?:mp3|wav)$', '', bank.lower().replace('\\', '/').split('/')[-1])
            sound_key = re.sub(r'\.(?:mp3|wav)$', '', (prim.get('soundName') or '').lower().strip())
            bank_data = sound_map.get(bank_key) or sound_map.get(f'{bank_key}_bank') or {}
            if sound_key not in bank_data and re.sub(r'_(0?1)$', '', sound_key) not in bank_data and 'default' not in bank_data:
                guessed = VIEWER / f'assets/vfx/sounds/{bank_key}_bank/{sound_key}.wav'
                if not guessed.is_file():
                    unresolved_sound_pairs.add((bank, prim.get('soundName')))
                    unresolved_sounds.append((effect['id'], bank, prim.get('soundName')))

    mapped_targets = set(model_map.values()) | {path for bank in sound_map.values() for path in bank.values()}
    missing_targets = sorted(rel for rel in mapped_targets if not (VIEWER / rel).is_file())
    action_missing = set(action_map['stats']['unresolvedEffectNames'])

    report = {
        'catalog': {
            'source_files': len(source_ids),
            'effects': len(effects),
            'decoded': sum(effect['status'] == 'decoded' for effect in effects),
            'partial': sum(effect['status'] == 'partial' for effect in effects),
            'missing_from_source': sorted(source_ids - set(authentic_by_id)),
            'catalog_without_source': sorted(set(authentic_by_id) - source_ids),
        },
        'recreations': {
            'count': len(recreated),
            'decoded_authentic_overwritten': sorted(recreated_ids & {eid for eid, effect in authentic_by_id.items() if effect['status'] == 'decoded'}),
            'without_primitives': sorted(effect['id'] for effect in recreated if not effect.get('definition', {}).get('primitives')),
            'missing_action_refs_covered': sorted(action_missing & recreated_ids),
            'missing_action_refs_not_covered': sorted(action_missing - recreated_ids),
        },
        'models': {
            'unique_refs': len(model_refs),
            'unresolved': len(missing_models),
            'procedural_fallback_available': sum(any(token in ref.lower() for token in ('arrow', 'bullet', 'dart', 'ice', 'frost', 'rubble', 'chunk', 'debris', 'rock', 'wood', 'shield', 'hammer', 'weapon', 'blade', 'knife')) for ref in missing_models),
            'unresolved_refs': missing_models,
        },
        'textures': {
            'unique_primitive_refs': len(texture_refs),
            'unresolved': len(missing_textures),
            'procedural_fallback_available': sum(procedural_texture(ref) for ref in missing_textures),
            'unresolved_without_fallback': sorted(ref for ref in missing_textures if not procedural_texture(ref)),
        },
        'audio': {
            'unresolved_pairs': len(unresolved_sound_pairs),
            'unresolved_occurrences': len(unresolved_sounds),
            'procedural_fallback_available': len(unresolved_sound_pairs),
            'examples': unresolved_sounds[:30],
        },
        'mapped_targets': {
            'count': len(mapped_targets),
            'missing': missing_targets,
        },
    }
    print(json.dumps(report, ensure_ascii=False, indent=2))
    if report['catalog']['missing_from_source'] or report['catalog']['catalog_without_source']:
        raise SystemExit(1)
    if report['recreations']['decoded_authentic_overwritten'] or report['recreations']['without_primitives']:
        raise SystemExit(1)
    if missing_targets:
        raise SystemExit(1)


if __name__ == '__main__':
    main()
