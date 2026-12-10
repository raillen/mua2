#!/usr/bin/env python3
"""Catalogue Spider-Man clips into MOBA-ready animation families."""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / 'mua2-viewer/assets/animations/spiderman.json'
JSON_OUT = ROOT / 'mua2-viewer/assets/animations/spiderman_groups.json'
MD_OUT = ROOT / 'mua2-viewer/tools/SPIDERMAN_ANIMATIONS.md'

SEQUENCES: list[dict[str, Any]] = [
    {
        'id': 'jump', 'label': 'Salto', 'category': 'Locomoção', 'confidence': 'alta',
        'start': ['jump_start'], 'loop': ['jump_loop'], 'end': ['jump_land'],
        'variants': ['jump_land_sprint'],
        'notes': 'Continuidade de pose confirmada. `jump_loop` tem apenas 1 quadro e funciona como pose de ar.',
    },
    {
        'id': 'jump_smash', 'label': 'Salto com impacto', 'category': 'Ataque / Locomoção', 'confidence': 'média',
        'start': ['jump_smash'], 'loop': ['jump_smash_loop'], 'end': [],
        'variants': ['jump_smash_hold'], 'shared_end': ['jump_land'],
        'notes': '`jump_smash_hold` é a variante de preparação. O fim provável é `jump_land`, compartilhado com o salto normal.',
    },
    {
        'id': 'fusion_attack_tornado', 'label': 'Fusão — tornado de ataque', 'category': 'Fusão', 'confidence': 'alta',
        'start': ['fusion_attack_tornado_start'], 'loop': ['fusion_attack_tornado_loop'],
        'end': ['fusion_attack_tornado_end'], 'variants': [],
        'notes': 'Sequência explícita e com continuidade de pose.',
    },
    {
        'id': 'fusion_paddle_yank', 'label': 'Fusão — remada / puxão', 'category': 'Fusão', 'confidence': 'alta',
        'start': ['fusion_paddle_yank_start'], 'loop': ['fusion_paddle_yank_loop'],
        'end': ['fusion_paddle_yank_end'],
        'variants': ['fusion_paddle_yank_left', 'fusion_paddle_yank_right', 'fusion_paddle_yank_hit'],
        'notes': 'Esquerda, direita e impacto são variantes do meio da sequência, não animações iniciais separadas.',
    },
    {
        'id': 'fusion_throw_ally', 'label': 'Fusão — arremesso de aliado', 'category': 'Fusão', 'confidence': 'média',
        'start': ['fusion_throw_ally'], 'loop': [], 'end': ['fusion_throw_ally_end'],
        'variants': ['fusion_throw_ally_sprint'],
        'notes': 'O action map confirma `fusion_throw_ally` no node `fusion_throw_ally_start`. `sprint` é variante de deslocamento; não há loop explícito.',
    },
    {
        'id': 'power_1', 'label': 'Poder 1', 'category': 'Poder', 'confidence': 'alta',
        'start': ['power_1_start'], 'loop': ['power_1_loop'], 'end': ['power_1_end'],
        'variants': [], 'notes': 'Sequência explícita e contínua.',
    },
    {
        'id': 'power_2', 'label': 'Poder 2', 'category': 'Poder', 'confidence': 'alta',
        'start': ['power_2_start'], 'loop': ['power_2_loop'], 'end': ['power_2_end'],
        'variants': ['power_2'], 'notes': '`power_2_loop` é um hold de 1 quadro. `power_2` é a versão completa usada pelo powerstyle.',
    },
    {
        'id': 'power_3', 'label': 'Poder 3', 'category': 'Poder', 'confidence': 'média',
        'start': ['power_3'], 'loop': ['power_3_loop'], 'end': ['power_3_end'],
        'variants': ['power_3_loop_special'],
        'notes': '`power_3` é o estado padrão/inicial. `power_3_loop_special` corresponde ao node aéreo `power3Air`.',
    },
    {
        'id': 'power_4', 'label': 'Poder 4', 'category': 'Poder', 'confidence': 'média',
        'start': ['power_4'], 'loop': ['power_4_loop'], 'end': ['power_4_end'],
        'variants': [], 'notes': 'Sem `_start` explícito; `power_4` ocupa essa posão pela família e duração.',
    },
    {
        'id': 'power_5', 'label': 'Poder 5', 'category': 'Poder', 'confidence': 'média',
        'start': ['power_5'], 'loop': [], 'end': ['power_5_end'],
        'variants': [], 'notes': 'Sequência curta sem loop exportado.',
    },
    {
        'id': 'power_8', 'label': 'Poder 8', 'category': 'Poder', 'confidence': 'média',
        'start': ['power_8_start'], 'loop': [], 'end': [],
        'variants': ['power_8'], 'notes': '`power_8` e `power_8_start` têm a mesma duração e início quase idêntico; trate como duplicata provável.',
    },
    {
        'id': 'idle_transition', 'label': 'Transição para tédio', 'category': 'Idle', 'confidence': 'média',
        'start': ['idle_to_bored'], 'loop': ['bored_loop_1'], 'end': [],
        'variants': [], 'notes': 'Transição seguida de loop de tédio. Não é uma sequência start-loop-end de ataque.',
    },
]

SINGLE_GROUPS: list[dict[str, Any]] = [
    {
        'id': 'idle_one_shots', 'label': 'Idles one-shot', 'category': 'Idle', 'type': 'one_shot',
        'clips': ['bored_1', 'bored_2', 'bored_3', 'bored_4', 'idle'],
        'notes': 'Variações de idle. `idle` é loop natural; `bored_1..4` são takes one-shot.',
    },
    {
        'id': 'locomotion_loops', 'label': 'Locomoção contínua', 'category': 'Locomoção', 'type': 'loop',
        'clips': ['run', 'run_sprint', 'walk'], 'notes': 'Ciclos de movimento para root motion ou animação in-place.',
    },
    {
        'id': 'menu', 'label': 'Menu', 'category': 'Menu', 'type': 'mixed',
        'clips': ['menu_idle', 'menu_action'], 'notes': '`menu_idle` é loop; `menu_action` é one-shot.',
    },
    {
        'id': 'progression', 'label': 'Progressão', 'category': 'UI / Progressão', 'type': 'one_shot',
        'clips': ['levelup'], 'notes': 'Comemoração de level up.',
    },
    {
        'id': 'basic_attacks', 'label': 'Ataques básicos', 'category': 'Combate', 'type': 'one_shot',
        'clips': [
            'attack_heavy1', 'attack_knockback1', 'attack_knockback2',
            'attack_light1', 'attack_light2', 'attack_light3', 'attack_popup1',
            'attack_stun1', 'attack_stun2', 'attack_trip1', 'ground_attack1', 'ground_attack2',
        ],
        'notes': 'Ataques independentes; não há start/loop/end separado.',
    },
    {
        'id': 'defense', 'label': 'Defesa', 'category': 'Combate', 'type': 'one_shot_hold',
        'clips': ['blocking', 'pain_blocking'], 'notes': 'Bloqueio e reação a dano durante bloqueio.',
    },
    {
        'id': 'evade', 'label': 'Esquiva', 'category': 'Combate', 'type': 'one_shot',
        'clips': ['evade_backwards', 'evade_forwardroll', 'evade_left', 'evade_right'],
        'notes': 'Quatro direções independentes.',
    },
    {
        'id': 'getup', 'label': 'Levantar', 'category': 'Combate', 'type': 'one_shot',
        'clips': ['getup_back', 'getup_front'], 'notes': 'Recuperação no chão.',
    },
    {
        'id': 'fusion_one_shots', 'label': 'Fusões one-shot', 'category': 'Fusão', 'type': 'one_shot_holdable',
        'clips': ['fusion_grab_rodeo', 'fusion_target_melee', 'fusion_vortex'],
        'notes': 'Clips longos. `fusion_grab_rodeo` e `fusion_vortex` são usados em nodes persistentes, mas o clip exportado é único.',
    },
    {
        'id': 'other_powers', 'label': 'Demais poderes', 'category': 'Poder', 'type': 'mixed',
        'clips': ['power_6', 'power_7', 'power_9', 'power_10', 'power_11', 'power_15', 'power_16', 'power_17', 'power_18', 'power_19'],
        'notes': 'Sem famílias start/loop/end. `power_15` e `power_16` aparecem em nodes de loop de entidade; validar se devem virar loops no MOBA.',
    },
    {
        'id': 'double_jump', 'label': 'Salto duplo', 'category': 'Locomoção', 'type': 'start_only',
        'clips': ['jumpdouble_start'], 'notes': 'Há apenas a fase inicial; reutilizar `jump_loop`/`jump_land` ou criar transições.',
    },
    {
        'id': 'conversation_idle', 'label': 'Idle de conversa', 'category': 'Conversa', 'type': 'loop',
        'clips': ['bedidle1', 'bedidle2'], 'notes': 'Loops de conversa.',
    },
    {
        'id': 'conversation', 'label': 'Gestos e falas', 'category': 'Conversa', 'type': 'one_shot',
        'clips': [
            'conv_aff_01', 'conv_expos_01', 'conv_expos_02', 'conv_expos_03', 'conv_expos_04',
            'conv_gesture_back_01', 'conv_gesture_player_02', 'conv_gesture_player_04',
            'conv_gesture_self_01', 'conv_neg_01', 'conv_sarcasm_01',
        ],
        'notes': 'Animações narrativas independentes.',
    },
]


def clip_map(data: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {clip['name']: clip for clip in data['clips']}


def sequence_clips(spec: dict[str, Any]) -> list[str]:
    names: list[str] = []
    for key in ('start', 'loop', 'end', 'variants'):
        names.extend(spec.get(key, []))
    return names


def duration_clips(spec: dict[str, Any]) -> list[str]:
    return sequence_clips(spec) + spec.get('shared_end', [])


def duration_text(name: str, clips: dict[str, dict[str, Any]]) -> str:
    return f"`{name}` ({clips[name]['duration']:.3f}s)"


def list_text(names: list[str], clips: dict[str, dict[str, Any]]) -> str:
    return '<br>'.join(duration_text(name, clips) for name in names) if names else '—'


def main() -> None:
    data = json.loads(SOURCE.read_text(encoding='utf-8'))
    clips = clip_map(data)
    covered: list[str] = []
    for spec in SEQUENCES:
        covered.extend(sequence_clips(spec))
    for group in SINGLE_GROUPS:
        covered.extend(group['clips'])

    duplicates = sorted({name for name in covered if covered.count(name) > 1})
    missing = sorted(set(clips) - set(covered))
    shared = {name for spec in SEQUENCES for name in spec.get('shared_end', [])}
    unknown = sorted((set(covered) | shared) - set(clips))
    if duplicates or missing or unknown:
        raise SystemExit(f'Catalogue mismatch: duplicates={duplicates}, missing={missing}, unknown={unknown}')

    groups: list[dict[str, Any]] = []
    for spec in SEQUENCES:
        groups.append({
            **spec,
            'type': 'start_loop_end',
            'presentation': [*spec['start'], *spec['loop'], *spec['end'], *spec.get('shared_end', [])],
            'durations': {name: clips[name]['duration'] for name in duration_clips(spec)},
        })
    for group in SINGLE_GROUPS:
        groups.append({
            **group,
            'confidence': 'alta',
            'presentation': list(group['clips']),
            'durations': {name: clips[name]['duration'] for name in group['clips']},
        })

    output = {
        'character': 'spiderman',
        'source': 'assets/animations/spiderman.json',
        'clip_count': len(clips),
        'group_count': len(groups),
        'groups': groups,
        'unassigned': [],
    }
    JSON_OUT.write_text(json.dumps(output, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')

    lines = [
        '# Spider-Man — catálogo de animações para MOBA',
        '',
        'Fonte: `mua2-viewer/assets/animations/spiderman.json` — **97 clips**, 30 fps.',
        '',
        'O agrupamento usa o nome do clip, o action map e a continuidade da pose final/inicial. `Confiança = média` significa que a família é provável, mas o arquivo não traz uma sequência explícita completa.',
        '',
        '## Sequências start → loop → end',
        '',
        '| Grupo | Start | Loop | End | Variantes | Confiança | Observação |',
        '|---|---|---|---|---|---|---|',
    ]
    for spec in SEQUENCES:
        lines.append('| ' + ' | '.join([
            spec['label'], list_text(spec['start'], clips), list_text(spec['loop'], clips),
            list_text(spec['end'], clips), list_text(spec['variants'], clips),
            spec['confidence'], spec['notes'],
        ]) + ' |')
        if spec.get('shared_end'):
            lines.append(f"| ↳ fim compartilhado | — | — | {list_text(spec['shared_end'], clips)} | — | — | Reutilizado por outra família. |")

    lines.extend([
        '',
        '## Loops, one-shots e takes independentes',
        '',
        '| Categoria | Tipo | Clips | Observação |',
        '|---|---|---|---|',
    ])
    for group in SINGLE_GROUPS:
        lines.append('| ' + ' | '.join([
            group['label'], group['type'], list_text(group['clips'], clips), group['notes'],
        ]) + ' |')

    lines.extend([
        '',
        '## Pontos importantes para a decupagem',
        '',
        '- `jump_loop` e `power_2_loop` têm apenas 1 quadro: são poses de hold, não ciclos úteis sem interpolação.',
        '- `power_8` e `power_8_start` parecem duplicatas; confirme visualmente antes de exportar duas vezes.',
        '- `fusion_throw_ally_sprint` tem menos trilhas que os outros clips da família; provavelmente é uma variante parcial de deslocamento.',
        '- `jump_land` pode servir como fim tanto do salto normal quanto do `jump_smash`.',
        '- `power_15` e `power_16` são usados em loops de entidade; no MOBA, decida se viram loops de animação ou mantêm one-shot.',
        '- Para root motion, preserve as faixas de posição do osso `Bip01`; para animação in-place, remova esse deslocamento no pipeline.',
        '- `presentation` junta start, loop e fim (inclusive fim compartilhado) para a reprodução completa no site; variantes continuam separadas.',
        '- `mua2-viewer/moba/data/animation-bindings.json` guarda o mapeamento provisório entre ações do MOBA e esses grupos/clips.',
        '',
        'O arquivo `mua2-viewer/assets/animations/spiderman_groups.json` contém a mesma classificação em formato machine-readable.',
        '',
    ])
    MD_OUT.write_text('\n'.join(lines), encoding='utf-8')
    print(f'{len(clips)} clips assigned to {len(groups)} groups')
    print(MD_OUT)
    print(JSON_OUT)


if __name__ == '__main__':
    main()
