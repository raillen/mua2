#!/usr/bin/env python3
"""Recuperar rotas de animação autênticas para modelos hoje sem animação.

Duas fontes, ambas já usadas pelo pipeline existente — nada é inventado:

A) Pacotes do jogo (`assets/data/packages.json`): cada pacote de personagem
   declara seus `havokanimdb`. Para modelos sem rota, a união deduplicada dos
   animdbs de todos os pacotes com o mesmo número de ator (`actors/<num>`)
   é a lista de fontes — exatamente os arquivos que o jogo carrega para
   aquele ator nas fases em que ele aparece.

B) Variante de família já roteada: precedente do próprio
   `animation_sources.json` (ex.: `spiderman_alt` compartilha a lista de
   `spiderman`). Só para variantes cujo irmão roteado existe e cujo pacote
   não declara animdb próprio.

C) Numeração do próprio jogo: o número do ator (`actors/<charnum><variante>`)
   codifica o personagem (`charnum`), e os arquivos de animação de personagem
   usam esse prefixo (`222_ped_officemale_large.hkx` para o ator `22201`).
   Em todos os modelos roteados com arquivos numerados essa correspondência
   se confirma (126 casos; exceções são rotas por pacote/família). Só entra
   quando o nome do arquivo também corresponde ao modelo (pedestres) ou o
   tamanho nomeado bate (prisioneiros: heavy↔large 63, medium↔small 64) e os
   conjuntos de ossos do GLB são idênticos aos do rig de referência —
   tabela explícita `CHARNUM` abaixo, sem busca por nome genérica.

Modelos sem nenhuma das três fontes permanecem `null` (documentado no
relatório impresso). Exporta apenas os grupos novos via
`export_animations.export_character_animations` e atualiza
`tools/animation_sources.json` + `assets/animations/index.json` somente para
os sucessos.
"""
from __future__ import annotations

import json
import re
import sys
from collections import defaultdict
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

REPO_ROOT = SCRIPT_DIR.parents[1]
VIEWER_DIR = REPO_ROOT / 'mua2-viewer'
HKX_DIR = REPO_ROOT / '_work/igz_anims'
MODELS_DIR = VIEWER_DIR / 'assets/models'

from export_animations import export_character_animations, get_base_character  # noqa: E402

# B) Variante -> irmão roteado cuja lista de fontes é compartilhada.
FAMILY_SHARE = {
    'wolverine_anti_2': 'wolverine_alt',
    'ironman_pro_1': 'ironman',
    'spiderwoman_pro_2': 'spiderwoman_pro_1',
    'tinkererwalker_01_2': 'tinkererwalker_01',
    'tinkerer_anti_head_1_2': 'tinkerer_anti_head_1',
    'tinkerer_anti_head_1_3': 'tinkerer_anti_head_1',
    # Líder da mesma família 109 (ator 10902 × 10901 roteado).
    'cyborgbladeleader_1': 'latveriancyborg_blade_pro_1',
}

# C) Numeração ator→animação do próprio jogo (ver docstring). Só modelos cujos
# pacotes não declaram havokanimdb (ambientais) e cujo arquivo numerado existe.
CHARNUM = {
    'ped_officemale_large_1': ['222_ped_officemale_large.hkx'],
    # Mesmo personagem/rig do 22201 (joints idênticos); ator 22501 sem arquivo próprio.
    'ped_officemale_large_1_2': ['222_ped_officemale_large.hkx'],
    'pedf1_lower': ['223_ped_female_1.hkx'],
    'pedf2_lower': ['224_ped_female_2.hkx'],
    'escapedprisonerheavy1_anti_1': ['63_naniteinmate_large.hkx', '63_naniteinmate_large_4_combat.hkx'],
    'escapedprisonerheavy2_anti_1': ['63_naniteinmate_large.hkx', '63_naniteinmate_large_4_combat.hkx'],
    'escapedprisonerheavy3_anti_1': ['63_naniteinmate_large.hkx', '63_naniteinmate_large_4_combat.hkx'],
    'escapedprisonermedium1_anti_1': ['64_naniteinmate_small.hkx', '64_naniteinmate_small_4_combat.hkx'],
    'escapedprisonermedium2_anti_1': ['64_naniteinmate_small.hkx', '64_naniteinmate_small_4_combat.hkx'],
    'escapedprisonermedium3_anti_1': ['64_naniteinmate_small.hkx', '64_naniteinmate_small_4_combat.hkx'],
}


def package_anims_by_actor(packages: dict) -> dict[str, list[str]]:
    by_num: dict[str, list[str]] = defaultdict(list)
    seen: dict[str, set[str]] = defaultdict(set)

    def walk(node, emit):
        attrs = dict(node.get('attributes', []))
        if node.get('tag') == 'havokanimdb' and attrs.get('filename'):
            emit(attrs['filename'].rsplit('/', 1)[-1])
        for child in node.get('children', []):
            walk(child, emit)

    for record in packages['records']:
        name = record['sourcePath'].rsplit('/', 1)[-1]
        match = re.search(r'_(\d+)\.pkgb$', name)
        if not match:
            continue
        num = match.group(1)

        def emit(fname, num=num):
            if fname not in seen[num]:
                seen[num].add(fname)
                by_num[num].append(fname)

        walk(record['tree'], emit)
    return by_num


def main() -> int:
    models = json.loads((VIEWER_DIR / 'assets/models/models.json').read_text())['models']
    sources_path = VIEWER_DIR / 'tools/animation_sources.json'
    sources = json.loads(sources_path.read_text())
    manifest_path = VIEWER_DIR / 'assets/animations/index.json'
    manifest = json.loads(manifest_path.read_text())
    packages = json.loads((VIEWER_DIR / 'assets/data/packages.json').read_text())
    by_num = package_anims_by_actor(packages)
    hkx_on_disk = {p.name for p in HKX_DIR.iterdir()} if HKX_DIR.is_dir() else set()

    missing = [mid for mid, files in sources.items() if not files]
    planned: dict[str, tuple[list[str], str]] = {}  # model -> (files, rule)
    skipped: dict[str, str] = {}

    for model_id in missing:
        model = next(m for m in models if m['id'] == model_id)
        num_match = re.search(r'actors/(\d+)', model.get('source', ''))
        pkg_files = []
        if num_match:
            pkg_files = [f for f in by_num.get(num_match.group(1), []) if f in hkx_on_disk]
        charnum_files = [f for f in CHARNUM.get(model_id, []) if f in hkx_on_disk]
        if pkg_files:
            planned[model_id] = (pkg_files, 'packages')
        elif model_id in FAMILY_SHARE and sources.get(FAMILY_SHARE[model_id]):
            planned[model_id] = (list(sources[FAMILY_SHARE[model_id]]), 'family-share')
        elif charnum_files:
            planned[model_id] = (charnum_files, 'charnum')
        else:
            skipped[model_id] = 'sem pacote com havokanimdb, irmão roteado ou arquivo por numeração'

    print(f"Planejados: {len(planned)} (packages: {sum(1 for _, r in planned.values() if r == 'packages')}, "
          f"family-share: {sum(1 for _, r in planned.values() if r == 'family-share')}, "
          f"charnum: {sum(1 for _, r in planned.values() if r == 'charnum')}); pulados: {len(skipped)}")

    # Grupos canônicos novos (mesma chave do batch_export), excluindo os que só
    # compartilham lista de família já exportada (só precisam de mapeamento).
    already_exported = {
        (tuple(files), get_base_character(mid))
        for mid, files in sources.items() if files
    }
    new_groups: dict[tuple, list[str]] = defaultdict(list)
    for model_id, (files, rule) in planned.items():
        key = (tuple(files), get_base_character(model_id))
        if key not in already_exported:
            new_groups[key].append(model_id)

    canonical_for: dict[str, str] = {}
    failures: dict[str, str] = {}
    for (files, family), members in sorted(new_groups.items(), key=lambda kv: kv[1][0]):
        canonical_name = family if family in members else sorted(members)[0]
        json_filename = f'{canonical_name}.json'
        member_glbs = [MODELS_DIR / f'{m}.glb' for m in members if (MODELS_DIR / f'{m}.glb').is_file()]
        try:
            result = export_character_animations(
                [HKX_DIR / f for f in files],
                VIEWER_DIR / 'assets/animations' / json_filename,
                glb_path=member_glbs,
                character_name=canonical_name,
            )
            print(f"exportado {json_filename}: {result['clip_count']} clips <- {members}")
            for member in members:
                canonical_for[member] = json_filename
        except Exception as err:  # keep going: failures stay null
            for member in members:
                failures[member] = str(err)
            print(f"FALHA {json_filename} <- {members}: {err}", file=sys.stderr)

    # Mapear family-share para o canônico já existente do irmão.
    for model_id, (files, rule) in planned.items():
        if model_id in canonical_for or model_id in failures:
            continue
        sibling = FAMILY_SHARE[model_id]
        target = manifest.get(sibling)
        if target:
            canonical_for[model_id] = target
        else:
            failures[model_id] = f'irmão {sibling} sem mapeamento no índice'

    for model_id, json_filename in canonical_for.items():
        manifest[model_id] = json_filename
        sources[model_id] = planned[model_id][0]

    manifest_path.write_text(json.dumps({k: manifest[k] for k in sorted(manifest)}, indent=2) + '\n')
    sources_path.write_text(json.dumps({k: sources[k] for k in sorted(sources)}, indent=2) + '\n')

    still_null = sorted(mid for mid, files in sources.items() if not files)
    print(f"\nRecuperados: {len(canonical_for)}; falhas: {len(failures)}; ainda null: {len(still_null)}")
    for mid in still_null:
        print(f"  null {mid}: {skipped.get(mid, failures.get(mid, 'exportação falhou'))}")
    for mid, err in failures.items():
        print(f"  falha {mid}: {err}", file=sys.stderr)
    return 1 if failures else 0


if __name__ == '__main__':
    raise SystemExit(main())
