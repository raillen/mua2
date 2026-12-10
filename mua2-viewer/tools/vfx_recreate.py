#!/usr/bin/env python3
"""Build clearly-marked Three.js recreations for empty/missing combat VFX.

Authentic decoded effects are never overwritten. The output is a runtime overlay,
not a modification of effects.json.gz, so provenance remains auditable.
"""
from __future__ import annotations

import gzip
import json
import re
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
CATALOG_PATH = ROOT / 'mua2-viewer/assets/vfx/effects.json.gz'
ACTION_PATH = ROOT / 'mua2-viewer/assets/vfx/action_map.json'
OUTPUT_PATH = ROOT / 'mua2-viewer/assets/vfx/recreated.json'

PRIMITIVE_TYPES = {
    'PARTICLE_CLOUD': 2,
    'SPRITE': 3,
    'FLARE': 4,
    'LINE': 8,
    'LIGHTNING': 9,
    'CYLINDER': 10,
    'LIGHT': 15,
    'SCREENFLASH': 16,
    'TRAIL': 18,
}

ACTOR_ALIASES = {
    'fury': 'nickfury',
    'nickfuryhero': 'nickfury',
    'nanitenickfury': 'nickfury',
    'thing': 'thething',
    'cablehero': 'cable',
    'bphero': 'blackpanther',
    'blackpantherhero': 'blackpanther',
    'warbird': 'msmarvel',
    'spidwm': 'spiderwoman',
    'vanbardos': 'luciavonbardas',
    'moltonman': 'moltenman',
}


def color_for(effect_id: str) -> tuple[str, str]:
    text = effect_id.lower()
    if any(name in text for name in ('ironman', 'ultrm', 'fury', 'nickfury')):
        return '0xff40c8ff', '0xff80f4ff'
    if 'thor' in text:
        return '0xff60c8ff', '0xffffe38a'
    if any(name in text for name in ('hulk', 'thing', 'lukecage')):
        return '0xff55e07a', '0xffd8ffb0'
    if any(name in text for name in ('venom', 'carnage')):
        return '0xff9040ff', '0xff70ff90'
    if any(name in text for name in ('iceman', 'storm')):
        return '0xff80d8ff', '0xffe8fbff'
    if any(name in text for name in ('humantorch', 'firestar')):
        return '0xff4080ff', '0xffffc040'
    if any(name in text for name in ('gambit', 'psylocke', 'jeangrey', 'penance')):
        return '0xffc040ff', '0xffff80d0'
    if 'daredevil' in text:
        return '0xff3040ff', '0xffff6060'
    if 'magneto' in text:
        return '0xff4050ff', '0xffff4040'
    return '0xffb8e8ff', '0xffffffff'


def template_for(effect_id: str) -> str:
    text = effect_id.lower()
    if 'empty' in text:
        return 'none'
    if 'sound' in text:
        return 'flare'
    if 'trail' in text:
        return 'trail'
    if 'blocking' in text or 'shield' in text:
        return 'shield'
    if any(word in text for word in ('tornado', 'vortex', 'rodeo', 'billiard')):
        return 'tornado'
    if any(word in text for word in ('impact', 'hit', 'explode', 'explosion', 'death', 'grabsmash', 'special_attack', 'dp_power')):
        return 'explosion'
    if any(word in text for word in ('beam', 'blast', 'charge_loop', 'charge_start', 'charge_trans', 'charge_power')):
        return 'beam'
    if any(word in text for word in ('throw', 'proj', 'projectile', 'arrow', 'shoot')):
        return 'projectile'
    if any(word in text for word in ('healing', 'buff', 'aura', 'collect')):
        return 'aura'
    return 'flare'


def base_primitive(kind: str, effect_id: str, *, delay: float = 0, life: float = 1,
                   count: int = 1, size: float = 40, blend: int = 3) -> dict[str, Any]:
    start, end = color_for(effect_id)
    return {
        'type': PRIMITIVE_TYPES[kind],
        'typeName': f'FXPRIM_TYPE_{kind}',
        'delay': delay,
        'count': count,
        'life': life,
        'rqSize': [0, 0, size, 0, 10000],
        'rqAlpha': [0, 0, 1, 0, 1],
        'rqLength': [0, 0, 1, 0, 100],
        'colors': {'start1': start, 'mid1': start, 'end1': end},
        'blendMode': blend,
        'shaderTextures': [f'procedural:{texture_kind(effect_id, kind)}'],
        'flags': {'primitive': '0x00000000', 'primitive2': '0x00000000', 'spawn': '0x00000000'},
        'renderFlags': {'show': True, 'depthTest': True},
        'rvOrigin': [0, 0, 0],
    }


def texture_kind(effect_id: str, primitive_kind: str) -> str:
    text = effect_id.lower()
    if any(word in text for name in ('iceman', 'storm') for word in (name,)):
        return 'ice'
    if any(word in text for name in ('humantorch', 'firestar') for word in (name,)):
        return 'flame'
    if primitive_kind in ('LINE', 'LIGHTNING', 'CYLINDER'):
        return 'lightning'
    if primitive_kind == 'TRAIL':
        return 'streak'
    return 'glow'


def build_primitives(effect_id: str, template: str) -> tuple[list[dict[str, Any]], float, bool]:
    if template == 'none':
        return [], 0.2, False
    if template == 'beam':
        beam = base_primitive('CYLINDER', effect_id, life=1.2, size=18)
        beam['rvOrigin2'] = [140, 0, 0]
        beam['numSegments'] = 20
        glow = base_primitive('FLARE', effect_id, life=1.2, size=55)
        return [beam, glow], 1.2, True
    if template == 'explosion':
        cloud = base_primitive('PARTICLE_CLOUD', effect_id, life=0.9, count=28, size=32)
        cloud['rvVelocity'] = [35, 35, 20]
        cloud['particleTravelTime'] = 0.55
        cloud['particleSpawnTime'] = 0.25
        light = base_primitive('LIGHT', effect_id, life=0.35, size=60, blend=1)
        light['lightIntensity'] = [0, -8, 6, 0, 20]
        flash = base_primitive('SCREENFLASH', effect_id, life=0.18, size=10, blend=1)
        return [cloud, light, flash], 0.9, False
    if template == 'tornado':
        core = base_primitive('CYLINDER', effect_id, life=2.0, count=3, size=45)
        core['rvOrigin2'] = [0, 0, 120]
        core['rqRotation'] = [0, 8, 0, -20, 20]
        cloud = base_primitive('PARTICLE_CLOUD', effect_id, life=2.0, count=36, size=22)
        cloud['rvVelocity'] = [25, 30, 45]
        cloud['particleTravelTime'] = 1.2
        cloud['particleSpawnTime'] = 1.0
        return [core, cloud], 2.0, True
    if template == 'shield':
        arcs = base_primitive('CYLINDER', effect_id, life=1.4, count=8, size=65, blend=0)
        arcs['rqStartArc'] = [0, 0, 0, -10, 10]
        arcs['rqEndArc'] = [0, 6.28, 0, 0, 7]
        arcs['numSegments'] = 28
        return [arcs], 1.4, False
    if template == 'trail':
        trail = base_primitive('TRAIL', effect_id, life=0.65, size=14)
        return [trail], 0.65, False
    if template == 'projectile':
        glow = base_primitive('FLARE', effect_id, life=0.8, size=28)
        glow['rvVelocity'] = [180, 0, 0]
        trail = base_primitive('TRAIL', effect_id, delay=0.02, life=0.6, size=10)
        return [glow, trail], 0.8, False
    if template == 'aura':
        cloud = base_primitive('PARTICLE_CLOUD', effect_id, life=1.6, count=24, size=38)
        cloud['rvVelocity'] = [12, 12, 25]
        cloud['particleTravelTime'] = 1.0
        cloud['particleSpawnTime'] = 0.8
        return [cloud], 1.6, True
    flare = base_primitive('FLARE', effect_id, life=0.7, size=48)
    return [flare], 0.7, False


def actor_for(effect_id: str, entries: list[dict[str, Any]]) -> str | None:
    for entry in entries:
        if entry.get('actor'):
            return entry['actor']
    parts = effect_id.split('/')
    return parts[1] if len(parts) > 2 else None


def build_overlay() -> dict[str, Any]:
    with gzip.open(CATALOG_PATH, 'rt', encoding='utf-8') as stream:
        authentic = json.load(stream)['effects']
    action_map = json.loads(ACTION_PATH.read_text(encoding='utf-8'))
    by_id = {effect['id']: effect for effect in authentic}
    character_models: dict[str, list[str]] = {}
    for effect in authentic:
        character = effect.get('character')
        model_ids = effect.get('modelIds') or []
        if character and model_ids:
            character_models.setdefault(character, list(model_ids))

    candidates: set[str] = set(action_map['stats']['unresolvedEffectNames'])
    attack_name = re.compile(r'attack|skill|power|melee|ranged|ability|impact|explode|explosion|beam|charge|tornado|projectile', re.IGNORECASE)
    for effect_id, effect in by_id.items():
        if effect['status'] != 'decoded' and (
            effect_id in action_map['effects']
            or (effect_id.startswith('char/') and attack_name.search(effect_id))
        ):
            candidates.add(effect_id)

    recreated = []
    for effect_id in sorted(candidates):
        existing = by_id.get(effect_id)
        if existing and existing['status'] == 'decoded':
            continue
        template = template_for(effect_id)
        if template == 'none':
            continue
        primitives, duration, loop = build_primitives(effect_id, template)
        entries = action_map['effects'].get(effect_id, [])
        actor = actor_for(effect_id, entries)
        if actor:
            actor = ACTOR_ALIASES.get(actor, actor)
        character_info = action_map['characters'].get(actor, {})
        model_ids = list(character_info.get('modelIds', []))
        if not model_ids and actor:
            model_ids = list(character_models.get(actor, []))
        representative = character_info.get('representativeModel')
        if representative and representative not in model_ids:
            model_ids = [representative, *model_ids]
        recreated.append({
            'id': effect_id,
            'path': f'{effect_id}.igz',
            'name': effect_id.split('/')[-1].replace('_', ' ').title(),
            'category': 'char',
            'character': actor,
            'modelIds': model_ids,
            'textures': sorted({texture for prim in primitives for texture in prim['shaderTextures']}),
            'thumb': None,
            'status': 'decoded',
            'unsupported': ['authored_threejs_recreation'],
            'recreated': True,
            'recreationTemplate': template,
            'definition': {
                'templates': [{
                    'fileName': f'recreated:{effect_id}',
                    'loopTime': duration,
                    'randLoopTime': 0,
                    'persistLoop': int(loop),
                    'poolID': 0,
                }],
                'primitives': primitives,
            },
        })

    return {
        'format': 'mua2-vfx-recreated-v1',
        'notice': 'Authored Three.js recreations for empty or missing combat effects. Authentic decoded effects are never replaced.',
        'effects': recreated,
    }


def main() -> None:
    overlay = build_overlay()
    OUTPUT_PATH.write_text(json.dumps(overlay, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(f'{len(overlay["effects"])} combat VFX recreations written to {OUTPUT_PATH}')


if __name__ == '__main__':
    main()
