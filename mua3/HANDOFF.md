# Handoff — MUA3 Gust Asset Viewer

> Documento de passagem para outro agente de código continuar a implementação.
> Atualizado em 2026-12-14/15. **Fonte de verdade operacional = este arquivo +
> `mua3/README.md`.** Em caso de divergência, confie no estado executável
> (arquivos, catálogos, testes) e não em resumos de conversa.

## 1. Objetivo e escopo

Extrair e importar para um viewer (Three.js) todos os personagens, animações,
trajes, VFX, texturas, geometrias de efeito e cenários **reais** de
*Marvel Ultimate Alliance 3: The Black Order* (Switch), a partir de cópia
legítima local do jogo base + update/DLC v524288.

Trabalhar **somente** em `mua3/` + `.gitignore`. Não tocar/reverter alterações
preexistentes do usuário em `mua2-viewer/`, `mua2/` ou README raiz. Não
redistribuir assets extraídos/GLBs/DDS/PNGs/chaves: os assets gerados vivem em
`mua3/assets/` (ignorado pelo Git, exceto o que já é versionado) e as chaves em
`_work/mua3/keys/` (fora do Git).

## 2. Estado Git (confirmado)

- Repositório: `https://github.com/raillen/mua2.git`
- Branch atual: `feat/mua3-pr`, **à frente de `origin/feat/mua3-pr` por 2 commits**
  no momento deste handoff (`117ccb7`, `3059943` locais; remoto estava em
  `1d06886`). Um `git push origin feat/mua3-pr` foi disparado e backgroundizado;
  **não assumir que concluiu** — verificar com:

  ```bash
  git ls-remote origin refs/heads/feat/mua3-pr
  git status --short --branch
  ```

- **PR aberto (draft): #1** — https://github.com/raillen/mua2/pull/1
  (`feat/mua3-pr` → `main`, draft). Não marcar ready sem rodar a verificação
  da seção 8.
- `main` já continha o trabalho anterior até `4e43320`
  (`fix(mua3): omite submeshes skinned esparsas fora da caixa e exporta cenário ST050_00`)
  e foi pushada. Paths sujos fora de `mua3/` (ex.: pasta do jogo, `moba-switch-check.cjs`,
  `mua2-oc.md`) **não são nossos** — não commitar.
- Commits devem incluir só `mua3/` e `.gitignore`.

Commits recentes relevantes (paths em `mua3/`):

```text
3059943 feat(mua3): completa exportação de cenários reais (153 chunks)   [local, possivelmente não pushado]
117ccb7 chore: commit do estado atual (mua2+mua3 em curso)                [local, possivelmente não pushado]
1d06886 feat(mua3): exporta chunks ST###_05–_10 de cenário (61 no catálogo)
39e1515 feat(mua3): exporta chunks ST###_03/_04 de cenário (41 no catálogo)
66556b1 feat(mua3): exporta chunks ST###_01/_02 de cenário (26 no catálogo)
45d49e8 feat(mua3): exporta chunks ST###_00 de cenário (9 no catálogo)
4e43320 fix(mua3): omite submeshes skinned esparsas fora da caixa e exporta cenário ST050_00
804d16b feat(vfx): Fase C-1b — refração ScreenDistortion em cilindro/linha/trail
86968ea fix(mua3): Ready Room usa roster MUA3 e não busca catálogos inexistentes do MUA2
bf3ddbe feat(mua3): pré-visualização da geometria G1EM no viewer (833 links)
cebdc43 feat(mua3): partículas G1FX parseadas e recriadas no viewer (827 efeitos)
0d68030 feat(mua3): filtro por categoria no navegador de animações do viewer
47ce51b feat(mua3): G1FX em dois níveis — cadeia aninhada validada (4.375 seções)
2e8508f feat(mua3): inventário G1FX com invariante declarado e seção de topo tipo 0
52fce1e docs(mua3): _act.bin descompressa (registros de 560 B), sem campo de osso
dcde7f9 docs(mua3): trailer do G1EM decomposto — hash de material sem tabela no PEFC
73f99d4 feat(mua3): merge de JOINTS_1/WEIGHTS_1 e categorias por sufixo em todo o roster
```

## 3. Onde parou (resumo executável)

### Personagens / trajes / animações — COMPLETO no escopo extraível

- **302 modelos** em `mua3/assets/models/models.json`
  (149 base + 153 trajes COS02–COS06 reais onde existem).
- **7.165 animações**, 754.927 tracks vinculadas; 3.961 tracks não vinculadas
  (sistema de camadas externas — ver §6).
- Roster: 40 jogáveis + 41 bosses/NPCs nomeados + 16 tipos de inimigo
  (0300–0315, mesclados `_00`–`_04`) + ACT/LD genéricos + 23 DLCs
  (Cyclops→Doctor Doom, Annihilus, Celestial, Torch flame/normal, balões do
  Reed, criaturas da Zona Negativa) + 11 slots só-geometria.
- COS03/COS04 reais para ~32 personagens da base; COS05/COS06 só Deadpool.
  War Machine é stub até no update (509 B / motion 8 B).
- Categorias semânticas por sufixo de clip aplicadas a todo o roster
  (5.220 clips) via `tools/tag_animation_categories.py`; rótulos específicos
  só para o Spider-Man.
- `JOINTS_1`/`WEIGHTS_1` mesclados (top-4) via `tools/merge_joints1_glb.py`
  nos GLBs existentes (151 GLBs, 76 personagens com pesos reais na camada 1).

### VFX — geometria e partículas recriadas (parcial, rotulado)

- G1EM: parser/exportador concluído; 91 PEFCs → `assets/vfx/geometry/*.glb`,
  **833 entradas ligadas** e pré-visualizáveis (`geometry` no catálogo).
  Sem textura: trailer decomposto mas hash→textura ausente do pacote (ver §6).
- G1FX: inventário estrutural (`tools/gust_effect.py`, 2.858 sub-efeitos /
  4.375 seções) + curvas (t,v) extraídas (`tools/gust_particles.py`) anexadas
  ao catálogo por `tools/export_g1fx_particles.py` (**827 entradas `partial`**).
  Viewer reproduz via `G1fxParticlesEffect` em `src/vfx-native.js`
  (emissor pontual + curvas de tamanho/alfa). **Recriação aproximada**, não
  playback autêntico.
- 414 G1FX aninhados sem curvas utilizáveis (outro stride); relaxar produz
  curvas espúrias — parser permanece estrito de propósito.

### Cenários — exportação de chunks COMPLETA

- Formato `MDLRESPK` reverso e validado: header 48 B, tabela u32 de offsets,
  membros `G1M_PACK` com um `_M1G` cada.
- `tools/export_scenarios.py` funde os membros de um chunk num GLB estático
  sem skin (`_export_static_geometries` em `gust_model.py`) usando o
  `.g1t.ZL_` irmão.
- **153 chunks reais exportados** em `mua3/assets/scenery/`
  (`ST010`–`ST101`, todos exceto stubs vazios de 128 B / count 1·0, que são
  pulados). Catálogo: `mua3/assets/scenery/scenery.json`.
- Miniaturas só até `_04/_05` (limite de disco); chunks posteriores foram
  exportados com `--no-thumbnail`.
- **Não mapeado:** posicionamento fino/interação via `.pld` (`STPL`, sem
  semântica confirmada) e arquivos satélite de estágio
  (`.lmpk`, `.scene`, `.cam`, `.bbb`, `.river`, `.grass`, `.ssu`, `.trmd`).

### Viewer / framing

- Viewer em `http://localhost:8089` (`cd mua3 && ./start.sh`).
- Framing por centro real da caixa; cenários usam `maxDistance`/névoa por
  escala e câmera `far=2000`. Personagens mantêm enquadramento clássico.
- **Não deslocar modelo após o bind** no `prepare()` (sem rebind válido
  distorce o skinning) — já corrigido; não regressar.
- Ready Room usa roster MUA3 (default `iron_man`) e não busca mais os
  catálogos 404 do MUA2.

## 4. Arquivos-chave

| Arquivo | Papel |
|---|---|
| `mua3/README.md` | estado, limitações, comandos, conclusões das reversões |
| `mua3/tools/gust_model.py` | exporter G1M→GLB (skins, `JOINTS_1`, guarda esparsa, `_export_static_geometries`, decoders BC/BGRA) |
| `mua3/tools/export_scenarios.py` | parser `MDLRESPK` + exportador de cenários |
| `mua3/tools/gust_animation.py` | decoder G1A/G2A (inclui v30; G1A sem asset real no dump) |
| `mua3/tools/gust_particles.py` | extração de curvas G1FX → spec `mua3-g1fx-particles-v1` |
| `mua3/tools/export_g1fx_particles.py` | anexa specs ao catálogo + links `geometry` |
| `mua3/tools/gust_effect.py` | inventário estrutural G1FX |
| `mua3/tools/gust_effect_model.py` | parser/exportador G1EM → GLB |
| `mua3/tools/build_spiderman.py` | build por personagem (`--id/--name`), merge de catálogos, `--allow-no-animations` |
| `mua3/tools/build_variants.py` | variantes COS02–COS06 a partir dos inventários |
| `mua3/tools/unpack_spiderman.py` | seleção/descompressão ZL_, split BIN/PEFC |
| `mua3/tools/merge_joints1_glb.py` | aplica merge JOINTS_1/WEIGHTS_1 em GLBs existentes |
| `mua3/tools/tag_animation_categories.py` | categorias por sufixo em todo o roster |
| `mua3/tools/tag_reference_clips.py` | marca clips bind (`referencia`) |
| `mua3/tools/QUARANTINE.md` | auditoria do vendor e patches locais |
| `mua3/tools/render_poses.py` | QA visual de poses sem GPU |
| `mua3/assets/models/models.json` | catálogo (302) com `?v=<sha8>` |
| `mua3/assets/scenery/scenery.json` | catálogo de cenários (153) |
| `mua3/assets/vfx/effects_curated.json` + `effects.json.gz` | catálogo VFX (1.259) |
| `mua3/src/main.js` | viewer principal (framing, prepare/bind) |
| `mua3/src/vfx-native.js` | presets nativos + `G1fxParticlesEffect` |
| `mua3/src/animation-browser.js` | navegador de animações + filtro por categoria |
| `_work/mua3/romfs/` | RomFS extraída (fonte para novos unpacks; ~4,4 GB só `STAGE/` no estado atual) |
| `_work/mua3/keys/` | `prod.keys`, `title.keys` (LOCais, fora do Git) |

## 5. Decisões técnicas (não reverter sem evidência nova)

- Extração direta XCI → NCA → RomFS; `mua3-native` descartado como caminho principal.
- Bundle G1M = esqueleto + **todas** as geometrias separadas (membros são peças
  do mesmo personagem). Métricas de escolha usam a geometria primária; grupo
  `COS*` nunca vence o build base.
- Escala Gust cm→m (`MODEL_SCALE = 0.01`); rotações G2A absolutas.
- IDs G2A v50 módulo 256 resolvidos pelo esqueleto; sufixos de clip universais.
- Slitos só-geometria catalogados com 1 clip bind (`--allow-no-animations`).
- Stubs minúsculos ignorados por tamanho/juntas; nada inventado para
  animações/VFX/vínculos sem evidência.
- Patch local no vendor `lib_g1t.py` (frames empilhados ≠6 exportam o 1º frame),
  documentado em `QUARANTINE.md`, vive em `_work/` fora do Git.

## 6. Bloqueios com evidência (NÃO são “falta de tentativa”)

Documentados no README; resumidos para não repetir varreduras:

1. **Partículas G1FX autênticas** — estrutura em dois níveis mapeada, mas
   emissores/curvas/texturas sem semântica confirmável; tabela hash→material
   ausente do PEFC. Entregue: recriação `partial` dirigida pelas curvas.
2. **Textura da geometria G1EM** — trailer = hash de material (16 B) + bitmask
   de semânticas; 0 ocorrências dos hashes no G1T irmão/G1FX. Sem tabela, sai
   sem textura (material branco double-sided).
3. **Ossos de camadas externas / cloth / física (mesh types 1/2)** — 3.961
   tracks apontam para ossos sem junta no G1MS principal; TRS não está em
   nenhum chunk exportável (verificado byte a byte). Sistema montado em runtime.
4. **ACTDATA → `action_map`** — `_act.bin.ZL_` descompressa (registros 560 B),
   mas nenhuma varredura u16/u32 encontra campo de osso/clip convincente.
5. **Submeshes esparsas do Spider-Man (`__0005`/`__0007`, COS03/04)** — causa-raiz
   não confirmada (possível buffer de animação/cloth). São **omitidas com aviso**
   pela guarda “caixa do esqueleto” (referência congelada da 1ª geometria);
   não inventar geometria substituta.
6. **War Machine e COS05/COS06** — stubs mesmo no update v524288.
7. **Posicionamento fino de cenário (`.pld`/satélites)** — `STPL` sem formato
   fechado; chunks exportados usam posições já em espaço de mundo dos membros.

## 7. Problemas operacionais conhecidos

- **Disco no limite** (~3,7 GB livres; `mua3/assets/scenery` ~4,6 GB,
  RomFS parcial ~4,4 GB só com `STAGE/`). Antes de lotes grandes: conferir
  `df -h .`, preferir `--no-thumbnail`, e apagar `_work/mua3/romfs` se precisar
  (XCI base intacto em `_work/mua3/base/`; NCA em `_work/mua3/secure/`).
- **Reinicializações do servidor matam jobs em background** — preferir comandos
  em foreground com timeout; conferir `ps aux | grep -E 'hactool|build_|blender'`
  antes de relançar para não duplicar.
- **HTTP 408 em push de GLBs grandes** (vários >50 MB; warnings GH001):
  `st030_00.glb` 58 MB, `st050_02.glb` 71 MB, `st080_04.glb` 60 MB etc.
  Push pode precisar de retry; considerar Git LFS se o problema persistir —
  **não** redesenhar o histórico sem instrução explícita.
- **Cache do navegador**: GLBs têm `?v=<sha8>` no catálogo, mas o `SimpleHTTP`
  local pode servir versão antiga; validar com URL nova (`&nocache=...`) e
  conferir `performance.getEntriesByType('resource')`.
- **Texturas DDS regeneradas** vivem sob caminhos de inventário que podem
  apontar para `mua3/unpacked/...` se o rebuild for feito do diretório errado;
  `load_inventory` resolve relativo ao inventário — rode a partir da raiz do repo.

## 8. Verificação (rodar antes de commitar)

```bash
python3 -m unittest discover -s mua3/tools -p 'test_*.py'   # 50 testes
ruff check mua3/tools
mypy --strict \
  mua3/tools/gust_model.py mua3/tools/build_spiderman.py \
  mua3/tools/build_variants.py mua3/tools/export_scenarios.py \
  mua3/tools/gust_particles.py mua3/tools/export_g1fx_particles.py \
  mua3/tools/gust_effect.py mua3/tools/gust_animation.py \
  mua3/tools/unpack_spiderman.py mua3/tools/merge_joints1_glb.py \
  mua3/tools/tag_animation_categories.py
```

Depois, conferir **um modelo no navegador** (ex.: Spider-Man base/COS03 —
sem esfera deformada; um boss como Ultimo; um cenário como `ST100_05`)
e só então commitar **somente** `mua3/` + `.gitignore`.

## 9. Próximos passos sugeridos (ordem)

1. Confirmar push da branch e estado do PR #1
   (`git ls-remote`, `gh pr view 1`); lidar com GH001/LFS se necessário.
2. Miniaturas dos cenários `_05` em diante, **se houver disco** (hoje sem thumb).
3. Mapear `.pld`/satélites de estágio (`STPL`, `.lmpk`, `.scene`, `.cam`…)
   com amostras pequenas — sem inventar transformações.
4. Só com evidência nova: semântica G1FX/G1EM, camadas externas/cloth,
   vínculo ACTDATA. Caminho realista = dump de runtime (emulador/homebrew com
   breakpoint nos getters do Gust), fora do alcance da extração estática.
5. Após qualquer rebuild: `tag_reference_clips.py`, recalcular totais dos
   `build_report.json`, atualizar `mua3/README.md` e este handoff.

## 10. Comandos úteis

```bash
# Viewer
cd mua3 && ./start.sh                      # http://localhost:8089

# Build de um personagem / variantes
python3 mua3/tools/build_spiderman.py mua3/decompiled/<id>/inventory.json \
  --id <id> --name "<Nome>" --no-thumbnail --allow-no-animations
python3 mua3/tools/build_variants.py --only <id> --force --no-thumbnail

# Cenários (lote parcial NÃO apaga o catálogo — merge implementado)
python3 mua3/tools/export_scenarios.py --no-thumbnail --only ST010_05,ST020_05

# VFX / categorias (após rebuild de animações)
python3 mua3/tools/tag_reference_clips.py
python3 mua3/tools/tag_animation_categories.py
python3 mua3/tools/export_g1fx_particles.py
```

## 11. Totais de referência (última auditoria)

- Modelos: **302** (149 base + 153 trajes) · animações **7.165** ·
  tracks vinculadas **754.927** · não vinculadas **3.961**
- Efeitos: **1.259** (833 com geometria, 827 com partículas `partial`)
- Cenários: **153** chunks reais exportados (141 stubs pulados)
- Clips de referência: 82 marcados; categorias aplicadas a 5.220 clips

