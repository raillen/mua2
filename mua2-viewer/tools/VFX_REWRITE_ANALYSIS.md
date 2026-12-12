# Análise: reescrever todos os VFX/partículas diretamente em Three.js?

Data: 2026-12-11. Método: capturas reais com Playwright (Chromium headless,
SwiftShader) de **35 efeitos** selecionados por categoria/personagem/tipo de
primitivo, disparados pelo caminho real do viewer (`selectEffect` →
`resolveSelection` → auto-load do modelo/clip → `runtime.replay()`).
Evidências em `tools/vfx-audit-shots/` (3 contact-sheets + tiras multi-frame).
Limitação do método: frames em instantes fixos podem perder flashes curtos;
os casos “invisíveis” foram reconfirmados com 4 frames (0,4s–2,8s).

## 1. Inventário do catálogo decodificado

5.333 efeitos (5.235 decoded, 98 partial) + 90 recreações autorais;
**35.6k primitivos** (média 6,7/efeito, máx. 56). Texturas resolvidas em
~99% dos primitivos dos tipos dominantes; modelRefs ~92% resolvidos.

| Tipo | Prims | Textura resolv. | Modelo resolv. | Shader principal |
|---|---:|---:|---:|---|
| SPRITE | 7.233 | 7.167 | – | ScreenDistortion ×1.097 |
| ORIENTED_SPRITE | 5.717 | 5.591 | – | ScreenDistortion ×662 |
| CYLINDER | 3.612 | 3.560 | – | ScreenDistortion ×625 |
| PARTICLE_CLOUD | 3.583 | 3.497 | – | – |
| HAVOKMODEL | 2.449 | – | 2.260 | \*UberShader ×929 |
| MODEL | 2.380 | – | 2.167 | ScreenDistortion ×227 |
| TRAIL | 1.436 | 1.422 | – | ScreenDistortion ×232 |
| LINE | 1.238 | 1.213 | – | ScreenDistortion ×79 |
| SOUND | 1.200 | 1.200 | – | – |
| CAMERA_SHAKE | 1.197 | 1.197 | – | – |
| LIGHTNING | 880 | 876 | – | – |
| SPARK | 823 | 816 | – | – |
| LIGHT | 822 | 795 | – | – |
| SCREENFLASH | 673 | 644 | – | ScreenDistortion ×12 |
| BEZIER | 626 | 586 | – | \*UberShader ×35 |
| ENTITY | 607 | 95 | 371 | \*UberShader ×291 |
| HAVOKFORCE | 455 | 452 | – | – |
| SCREEN_SPRITE / EMPTY / HAVOK_SPRITE / FLARE / PARENT_RENDER / HDR / POST_PROCESS / WEATHERFX | 219/136/135/79/77/25/25/2 | ~99% | – | – |

Shaders proprietários: **ScreenDistortion** (2.976 primitivos) e
**\*UberShader** (1.987). Categorias: char 2.682, base 1.272, map 1.078,
common 121, test 79, renderfx 63, menu 21, flares 17.

## 2. Como renderiza hoje (interpretador em `src/vfx.js`)

O runner já é data-driven por primitivo (`VfxPrimitiveRunner`):
sprite/oriented → pools de quads billboard; cloud/weather/spark → pontos;
cylinder → malha; line/lightning/bezier → ribbon segmentado; trail → fita de
histórico; screenflash/HDR/post-process → quad de tela; light → point light;
model/havokmodel → GLB. Curvas quadráticas, cores, blend modes, timeline
(delay/life/count), filhos (death/interval), shake e sons são consumidos.

Aproximações estruturais (o que a reescrita teria de substituir):

- **ScreenDistortion vira blending aditivo** (`resolveBlendMode`, vfx.js:235):
  não há passe de refração. É o shader de ~3 mil primitivos.
- **HDR/PostProcess viram quad `screenflash`** translúcido (vfx.js:1301).
- **LIGHT vira ponto de luz real** + bloom global: intensidade sem clamp
  por-primitivo estoura (ver §3).
- **Tamanhos** vêm de `_rqSize` × escala do rig; primitivos de tela/oriented
  com curvas grandes viram quads gigantes quando a câmera está perto
  (efeito de impacto de clap do Hulk: `_rqSize` até ~313 × rigScale ≈ 6 m).
- **Spawns** usam `_rvOrigin` + variância como volume único; a distribuição
  real (cone/esfera/linha ao redor de entidade) vivia no engine C++.

## 3. Resultados visuais (35 efeitos amostrados)

| Classe | Qtd. | Exemplos |
|---|---:|---|
| Reconhecível/bom | 8 | teia do Spider-Man (BEZIER), feixe do Gambit (LINE), trail da Carnificina, poeira/debris da She-Hulk, anel do renderfx, chaminhas do test, repulsor do Iron Man (tímido), acid puddles (map) |
| Fraco/parcial | 9 | Cable (ponto de luz), Deadpool, Cap. América, Mr. Fantástico, Iceman (brilho nos pés), Warmachine (fumaça), Venom (ponto no pé), Invisible Woman (sai do enquadramento), candleglow (pool no chão em vez de chama) |
| Blowout (branco/quad gigante) | 4 | Hulk (quad translúcido cobre a tela), Bishop (cilindro branco no frame de 2,8s), Psylocke e Songbird (LIGHT estourado na cabeça/torso) |
| Invisível confirmado em multi-frame | 4 | Thor (raios nunca aparecem), Storm (só névoa), Human Torch `flameon` (7 sprites, zero chamas em 2,8s), `console_nanite_swarm` (56 sprites → 1 cúpula minúscula no chão) |
| Sem efeito visível no frame único | 7 | Daredevil, bphero (partial/recreated), abomb billiard, mrfantastic já contado, etc. — mistura de timing (delay até 6,1s no Bishop) e invisibilidade real |
| Vazio correto | 3 | sound-only, menu (EMPTY), parent-render sem alvo |

Causas por classe, conferidas nos dados:

- **Blowouts**: curvas `_rqSize`/`_rqAlpha` grandes em primitivos de tela
  (Hulk: oriented sprites com pico de tamanho ~313) + LIGHT sem clamp +
  bloom. No jogo, o mesmo primitivo era refração/pico curto com câmera longe.
- **Invisíveis**: `flameon` tem curvas/texturas/counts sãos (alpha de pico
  ~0,64, tamanhos 20–58) — a perda está na ancoragem/escala do runner para
  sprites ScreenDistortion, não nos dados. `nanite_swarm`: 56 sprites de
  `count=1`, `_rqSize≈2`, delays até ~6s ancorados na origem — sem o volume
  de spawn do engine eles empilham no chão. Raios do Thor: BEZIER de vida
  0,2s ancorado entre pontos do efeito (não segue o personagem como no jogo).
- **Timing**: efeitos de fusão/puzzle têm `delay` até 6,1s com `loopTime=1s`;
  captura em instante fixo perde fases — parte dos “invisíveis” de frame
  único é só isso (o multi-frame separou os dois casos).

## 4. O que dá e o que não dá para reescrever fielmente

Está nos `.igz` decodificados (reutilizável como está): curvas temporais
completas (`CRangedQuadraticMetaField` ×14 + vetores + floats), cores,
blend modes, texturas (99%), modelos (92%), âncoras ósseas, timeline
(`delay/life/count/loopTime`), filhos, shake, sons, slots de shader
(`shaderTextures` do UberShader, máscaras de distorção).

**Não** está nos dados (vivia no `Alliance.exe`): taxa/distribuição de
emissão ao redor de `_rvOrigin`, física e colisão dos HavokModel, o shader
de refração ScreenDistortion e o material \*UberShader como programas, e a
camada de eventos FMOD (§VFX_PROVENANCE). Nenhuma reescrita recupera
autenticidade nesses pontos — no máximo aproximações melhores. Manter a
marcação `recreated`/parcial é obrigatório para não vender invenção como original.

## 5. Opções e custos relativos

**A. Presets autorais por efeito** (modelo atual de `vfx-native.js`, 5 powers):
fidelidade alta nos escolhidos, mas 5.333 efeitos × autoria manual é
inviável; serve só para signature powers de heróis. Custo: ~1 efeito/dia de
iteração visual. **Não escala para “todos”.**

**B. Correções cirúrgicas no runner atual** (maior custo-benefício imediato):
clamp de intensidade de LIGHT e de tamanho/alpha de primitivos de tela;
diagnóstico por-primitivo dos invisíveis (`flameon`, swarm, raios) com
fixtures visuais; âncoras de fusão seguindo o osso/ator. Resolve blowouts e
parte dos invisíveis sem trocar a arquitetura. Custo relativo: **baixo**.

**C. Backend novo por família de primitivos, mantendo decoders/catálogo/testes:**
(1) passe de refração real para ScreenDistortion (render-target da cena —
2.976 prims, maior ganho); (2) `THREE.Points` com shader próprio para
sprites/clouds/sparks avaliando curvas em GPU; (3) material estilo
UberShader com os 6 slots decodificados (1.987 prims); (4) HDR/post-process
com uniformes em vez de quad translúcido. Risco: regressão nos 305+121
assertions de runtime/exportação; ganho real só onde §3 mostra defeito.
Custo relativo: **alto** (várias vezes B), mas **não é reescrever do zero** —
timeline, sync ósseo, filhos, shake, áudio e catálogo ficam.

## 6. Recomendação

**Não reescrever todos os VFX do zero, nem um preset por efeito.** Fazer B
agora (blowouts + invisíveis diagnosticados por primitivo, com as capturas
desta análise como fixtures), depois C em fases — refração primeiro — e
reservar A para os powers-assinatura dos heróis jogáveis. A limitação de
fidelidade que sobra depois disso é a mesma para qualquer opção: o que o
engine C++ nunca escreveu nos arquivos.

Evidências: `tools/vfx-audit-shots/contact_1..3.png` (35 efeitos) e
`thor_/humantorch_/bishop_/console_nanite_swarm_*_strip.png` (multi-frame).

## Adendo (2026-12-11): Fase B aplicada no runner atual

Diagnóstico por-primitivo em Node (`VfxRuntime` + THREE real) separou bug
real de artefato de amostragem:

- **`flameon` invisível = filtro `fxLevel`**: o binding de entrada do catálogo
  tem nível 1, mas os 7 primitivos só têm a máscara do nível 6
  (`flags.primitive=0xdf000000`) → filtro zerava tudo. Com `fxLevel=null` os
  7 sprites renderizam (alpha 0,25–1,0). Correção: em `setEffect` (e nos
  filhos), se o filtro esvazia mas há primitivos, usa-se a lista completa —
  a semântica de `filterEffectPrimitives` em si não mudou (teste unitário
  existente continua valendo).
- **HDR/POST_PROCESS sem opacity**: o caminho de fallback do runner só
  chamava `_updateScreenFlash` para `SCREENFLASH`; HDR ficava com
  `opacity=1` de tela cheia (whiteout do Bishop). Corrigido + caps:
  SCREENFLASH ×0,6, HDR/post ×0,35.
- **LIGHT**: curvas com pico até 100 (p90=10) sob decay físico do THREE
  estouravam; agora decay linear (intenção autoral legada) + clamp ≤8.
- **ScreenDistortion**: cap de alpha 0,25 → 0,15 (o quad de distorção do
  Hulk era aditivo de ~6m; sem passe de refração, mais fraco = menos branco).
- **Thor/Storm/Daredevil**: ribbons de vida 0,2s com duty cycle baixo —
  ausentes nos frames amostrados, mas presentes e visíveis ao redor do
  instante certo; não era bug de render. `nanite_swarm` segue limitado pelo
  volume de spawn do engine (ausente dos dados), documentado na §4.

Suítes: runtime 126 assertions (5 novas cobrindo os 4 itens acima),
interpretador (varredura dos 5.235) e demais verdes.

## Adendo (2026-12-11): Fase C-1 — refração real para ScreenDistortion (quad pools)

Aplicado em `src/vfx.js` + snapshot em `src/main.js`:

- **Escopo**: primitivos ScreenDistortion de quad pool (SPRITE 1.097,
  ORIENTED_SPRITE 662, FLARE/SCREEN_SPRITE/HAVOK_SPRITE/SPARK/CLOUD/WEATHERFX —
  1.773 no total) usam `ShaderMaterial` de refração quando a textura vetorial
  (`*distort*`, slots `shaderTextureSlots`) resolve; sem ela, mantêm o fallback
  aditivo com o teto de alpha 0,15 da Fase B. CYLINDER/LINE/BEZIER/TRAIL (961)
  e MODEL (227) seguem no fallback até C-1b.
- **Shader**: amostra o snapshot linear da cena (render extra para
  `WebGLRenderTarget` HalfFloat no loop principal, só quando há malha de
  distorção visível, com os quads ocultos) e desloca a UV de tela por
  `(textura.rg − 0,5) × 2 × 0,04`, modulado pela máscara do slot `*mask*`
  (forma no alpha; sem máscara — 598 primitivos — feather de borda do quad,
  já que o canal B da textura de distorção é ~constante, medido) e pelo alpha
  da curva. `#include <tonemapping_fragment>` +
  `<colorspace_fragment>`: no caminho composer o OutputPass converte; no
  caminho direto a conversão acontece no shader (three r170 só aplica
  tonemapping/colorspace fora de render target).
- **Scroll**: `scrollVelocity`/`rqUVScroll`/`rqUVScale` (presentes em 97% dos
  primitivos do escopo) são espelhados em uniforms `uUvOffset`/`uUvScale` a
  cada update/reset, do `ownedTexture` clonado ou de estado local quando não
  há clone.
- **Verificação**: suíte de runtime com 145 assertions (19 novas: factory,
  uniforms compartilhados, registro/dispose, alpha sem o teto aditivo, sync de
  scroll) e demais suítes verdes. No browser (Playwright/SwiftShader):
  `hulk_clap_impact` sem o blowout branco documentado (frame capturado com o
  prim visível via polling em rAF) e `cable_energyshield` com snapshot ativo
  em todas as amostras, com e sem Bloom; nenhum erro de compilação de shader
  no console.

## Adendo (2026-12-12): Fase C-1b — refração em CYLINDER/LINE/BEZIER/TRAIL

Os 962 primitivos ScreenDistortion restantes com materiais próprios do runner
(CYLINDER 625, TRAIL 232, LINE 79, BEZIER 25, LIGHTNING 1) passam a usar o
mesmo material de refração da C-1:

- Cilindro/ribbon: atributo `color` vec4 adicionado às geometrias por
  instância; o update escreve cor/alpha por vértice (antes era
  `material.color/opacity`, que não existe no ShaderMaterial). Cada submalha
  é registrada individualmente no snapshot; o sync de scroll cobre todos os
  materiais do runner (`refractionMaterials`).
- Trail: idem na malha única (alpha uniforme; o taper existente é de largura,
  o fade continua na textura/máscara ao longo do `v`).
- Sprite de distorção elegível nunca cai no caminho `single_sprite`
  (SpriteMaterial não tem shader) — vai sempre para o quad pool.
- MODEL (227) e SCREENFLASH (12) ScreenDistortion seguem no fallback até C-2.

Verificação: runtime com 169 assertions (24 novas na C-1b: materiais por
instância, registro/desregistro de submalhas, alpha por vértice sem o teto
aditivo, sync de scroll multi-material, fallback preservado) e demais suítes
verdes. No browser: `jeangrey_p4_bubble` (cilindro) com 16 submalhas de
refração e ondulação visível em frame capturado (`stillVisible`); trail em
`captainamerica_fusionrange_power` com snapshot ativo — o wash vermelho
desse efeito persiste ocultando as duas malhas de refração (A/B via setter de
`visible`), ou seja, é dos primitivos MODEL pré-existentes, não da C-1b.
