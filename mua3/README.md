# MUA3 // Gust Asset Viewer

Viewer three.js para assets extraídos de **Marvel Ultimate Alliance 3: The Black Order** (Nintendo Switch, 2019).

Este diretório é a cópia adaptada do viewer do MUA2. A interface, os controles e a estrutura de catálogos foram preservados; o pipeline e os dados são específicos do MUA3.

> Continuação por outro agente: comece por [`HANDOFF.md`](HANDOFF.md) (estado Git/PR, arquivos-chave, verificação e próximos passos).

## Rodar

```bash
cd mua3
./start.sh
# abra http://localhost:8089
```

## Interface (v0.5.0)

- **Navegador de animações** (botão com o nome do clipe, canto superior direito):
  busca por nome/ID, grupos por bloco, duração por clipe, transporte
  (anterior/play/próxima/loop/velocidade) e timeline com scrub. Aberto, ele
  desloca a câmera para o personagem continuar visível ao lado do painel.
- **Atalhos**: `←`/`→` trocam de clipe, `A` abre/fecha o navegador, `L` alterna
  loop, `P` play/pause, `Espaço` auto-rotação, `R` reset de câmera, `G` galeria,
  `W`/`T`/`B` wireframe/texturas/rig, `1–9` selecionam modelos.
- **Deep links**: `?tab=vfx&model=spiderman&anim=0019_SPIDY_mot__0010` abre a
  aba, o modelo e a animação pedidos; a URL acompanha o estado atual.
- **VFX por personagem**: grupos com avatar e contagem; efeitos sem decoder
  aparecem como *metadados apenas* (ícone de inspeção, play desabilitado),
  sem promessa de reprodução.
- **Mobile**: topbar em duas linhas e navegador de animações como bottom
  sheet; sem overflow horizontal.
- **Acessibilidade**: skip link, nomes acessíveis na navegação,
  `prefers-reduced-motion` desliga auto-rotação e transições, altura `100dvh`.

Este overhaul é só de interface: o pipeline, o GLB e os catálogos de dados
não foram alterados.

## Estado atual

- [x] Interface copiada e adaptada para MUA3.
- [x] XCI descompactado e Program NCA bruto extraído (13,25 GiB).
- [x] NCA descriptografado e validado com keyset retail público.
- [x] RomFS extraída e 31 candidatos do Spider-Man inventariados.
- [x] Modelo GLB do Spider-Man exportado e validado visualmente.
- [x] 66 animações G2A decodificadas; 7.098 tracks vinculadas ao esqueleto.
- [x] 26 texturas G1T convertidas e aplicadas ao modelo, com papéis corretos por tipo de material.
- [x] Esqueleto encaixado no personagem (rig em pé, 172/172 ossos dentro da malha).
- [x] 3 arquivos originais de VFX preservados e catalogados como `metadata-only`.
- [x] Miniatura e validação do viewer no navegador.
- [x] Variantes COS02 para 36 dos 40 personagens (geometria e texturas próprias; Vision, Valkyrie, Bolt e Medusa só têm stubs no ROM base).
- [x] Categorias semânticas das animações: os sufixos numéricos dos clips são universais no motor (validado visualmente em Spider-Man, Wolverine e Cyclops) e agora são aplicados a todo o roster (5.220 clips), com rótulos específicos para o Spider-Man e genéricos para os demais (`tools/tag_animation_categories.py`).
- [x] Pipeline generalizado por personagem; Wolverine construído de ponta a ponta.
- [x] Pacotes PEFC divididos em membros (G1EM/G1T) e sub-efeitos G1FX catalogados.
- [x] Pipeline generalizado por personagem (`--id`/`--name`, catálogos mesclados): os 40 personagens jogáveis do ROM base construídos e catalogados, mais 36 variantes COS02, 41 bosses/NPCs nomeados (Ant-Man, Cyclops, Juggernaut, Hela, MODOK, Fury, Odin, Rocket, Ronan, Ultron, Dormammu, Surtur etc.), 16 tipos de inimigo (0300–0315, animações mescladas das variantes) e os NPCs genéricos reais das séries ACT_OTHER/LD_OTHER — 151 modelos no total (ver `tools/build_variants.py`). Stubs de 497–518 bytes (War Machine, DLC 0400–0449, Blank1/2, LD_OTHER_04–49, ACT_OTHER restantes) são placeholders do ROM base e ficaram de fora.
- [x] Dump do update/DLC v524288 + Expansion Pass: 23 personagens DLC construídos e identificados (Cyclops→Doctor Doom, Annihilus, Celestial, Human Torch normal, formas balão do Mr. Fantastic, criaturas da Zona Negativa), variantes COS02–COS04 dos DLCs e COS03/COS04 (+COS05/06 do Deadpool) da base, 11 slots só-geometria catalogados — 302 modelos no total. O bundle de modelo passou a incluir TODAS as geometrias do pacote (cabeças, membros e armas vivem em arquivos secundários — ex.: Mjolnir do Thor, cabeça do Colossus), corrigindo GLBs incompletos.

Resultado do teste:

- Modelo principal: `0019_SPIDY_mdl__0003.g1m` (esqueleto) + `0019_SPIDY_mdl__0004.g1m` (geometria).
- 222 ossos, 11.932 vértices, 18.064 triângulos e 5 skins.
- Cores do traje: albedo, normal e oclusão ligados ao modelo; a máscara de especular/metal não vira emissivo.
- Rig: o G1MS já usa +Y como altura e origem nos pés; o exportador só desloca o esqueleto até o menor Y da malha. O nó raiz é identidade e as IBM fecham em identidade no bind (o viewer não precisa de gambiarra).
- 66 clips disponíveis no seletor; todas as 7.098 tracks estão vinculadas ao esqueleto.
- Os G1MG auxiliares `0005–0008` foram preservados, mas não entram no modelo principal do viewer.
- 14 arquivos de dados de ação não têm parser aplicável; as cópias brutas permanecem no inventário.
- Trajes COS02 (36 personagens): geometria e texturas próprias exportadas
  por `tools/build_variants.py`. COS03–COS06 são stubs idênticos no ROM base
  (disco de 10 cm + 4 texturas compartilhadas); os trajes reais provavelmente
  vêm de DLC/update.
- Roster completo (base + update/DLC): 40 personagens jogáveis + 41
  bosses/NPCs nomeados + 16 tipos de inimigo + 18 NPCs genéricos ACT/LD +
  23 personagens do Expansion Pass (Cyclops, Colossus, Blade, Moon Knight,
  Punisher, Morbius, Phoenix, Gambit, Iceman, Cable, Mr. Fantastic e seus
  variantes, Invisible Woman, Human Torch (chama e normal), Thing, Doctor
  Doom, Annihilus, Celestial e formas exclusivas) + 11 slots só-geometria
  (God Doom, robôs do Doom, balões do Reed, cabeças symbiote, atores Rocket)
  — 302 modelos com variantes (149 base + 153 trajes), 7.165 animações
  (754.927 tracks vinculadas; zero texturas faltando), 153 cenários-chunk
  exportados (todos os reais, ver abaixo) e 1.259 efeitos
  catalogados (833 com geometria GLB ligada e pré-visualizável no
  viewer, 827 com partículas recriadas). 82 clips de referência (bind)
  marcados automaticamente em todos os personagens
  (`tools/tag_reference_clips.py`). Atualização v524288 e Expansion Pass
  extraídos localmente (NSP→PFS0→BKTR sobre a base; ver seção abaixo);
  COS03/COS04 reais para ~32 personagens da base, COS05/COS06 seguem stubs
  (exceto Deadpool COS05/06). War Machine continua stub mesmo no update.
  Texturas G1T v1600 com frames animados
  empilhados (razão 5 no Sandman/Ultimo, 4 no Panther) exportam o primeiro
  frame; varredura dos 732 G1T de modelo do RomFS não encontrou outros
  descartes. Props LD com JOINTS de influência única e sem WEIGHTS no arquivo
  são exportados como skin rígida (1 osso/vértice), com aviso no relatório.
- PEFC dividido em G1EM + G1T + sub-efeitos G1FX por personagem; geometria
  G1EM exportada para GLB em `assets/vfx/geometry/` (91 pacotes); a
  reprodução de partículas continua pendente.

## Animações: o que já é certo e o que falta

O decodificador G2A (function1/function2) foi conferido linha a linha contra a
referência Noesis (`fmt_g1m.py`): bits das matrizes quantizadas, IDs de osso com
wrap de 256, offsets e tempos estão iguais. Os arquivos reais decodificam sem
erro e produzem as 66 tracks com frames corretos.

A convenção foi resolvida por comparação visual com `tools/render_poses.py`:
o quaternion axis-angle do G2A é a **rotação local absoluta** na mesma
convenção dos quaternions do G1MS/GLB — sem conjugação (o `transpose()`
legado emaranha os membros) e sem composição com o bind. Com essa leitura,
os clips mostram poses de corrida, salto e acrobacias anatomicamente
correitas; com qualquer composição com o rest, os membros se enrolam.

```bash
python3 mua3/tools/build_spiderman.py mua3/decompiled/spiderman/inventory.json \
  --no-thumbnail --rotation-mode absolute   # padrão
python3 mua3/tools/render_poses.py --clip 0019_SPIDY_mot__0701 --sheet
```

IDs de osso do G2A v50 são gravados módulo 256. Nos clips `__0950`–`__0963`
os IDs reais começam em 300 (ossos de teia) e são gravados como 44–151; o
decoder agora escolhe o offset inicial pelo esqueleto, o que vincula as
525 tracks restantes e elimina o alongamento dos dedos nesses clips.

O progresso real fica em `decompiled/spiderman/inventory.json` e `decompiled/spiderman/build_report.json`.

## Descriptografia

O XCI base usa o keyset retail público e não exige `title.keys` nem chaves
únicas do console. O arquivo local está em `_work/mua3/keys/prod.keys`, fora do
Git. Use o NCA já extraído:

```bash
python3 mua3/tools/extract_romfs.py \
  "_work/mua3/base/Marvel Ultimate Alliance 3 - The Black Order (World) (En,Ja,Fr,De,Es,It,Zh,Ko).xci" \
  --keys _work/mua3/keys/prod.keys \
  --nca _work/mua3/secure/c99b4f7ee1a5794e707528d908a2b49b.nca \
  --out _work/mua3/romfs
```

### Dump do update/DLC (v524288)

O update NSP traz `.tik` junto: os 16 bytes em `0x180` do ticket são o valor
que o hactool aceita via `--titlekey` (gravado em `_work/mua3/keys/title.keys`
como `<rights_id> = <valor>`, fora do Git). A RomFS do update é BKTR (patch
sobre a base), então a extração usa a NCA base como `--basenca`:

```bash
# 1) NSP completo (o .nsp avulso pode vir truncado; o .7z é a fonte íntegra)
7z x -o_work/mua3/update "<update>.7z"
# 2) Fatiar os NCAs do PFS0 (entradas de 24 B: offset u64, size u64, nameOff u32;
#    dados após header+entradas+tabela de nomes) — cópia em blocos, sem ler
#    o arquivo inteiro na RAM.
# 3) Program NCA base via tools/extract_secure_nca.py do XCI, e então:
_work/mua3-tools/hactool/hactool -x --disablekeywarns \
  -k _work/mua3/keys/prod.keys --titlekey="$(sed -n 's/.*= //p' _work/mua3/keys/title.keys)" \
  --basenca=_work/mua3/secure/c99b4f7ee1a5794e707528d908a2b49b.nca \
  --section1dir=_work/mua3/romfs_update _work/mua3/update/ncas/<program>.nca
```

Os personagens DLC 0400–0414/0420/0421/0430/0435/0440/0446 e as variantes
COS02–COS04 vêm dessa RomFS; os slots 0415/0416/0423/0447/0448 seguem stubs
de 497 B mesmo no update.

## Pipeline

```text
XCI → hactool → Program NCA → RomFS
    → .bin.ZL_ / .ZL_ → BIN offset table
    → G1M  (modelo e esqueleto)
    → G1T  (texturas DDS)
    → OID  (nomes de ossos)
    → G1A/G2A (animações)
    → G1EM/G1FX/GEPK/PEFC (VFX/geometria de efeito)
```

Comandos do teste do Spider-Man:

```bash
python3 mua3/tools/unpack_spiderman.py _work/mua3/romfs --out mua3/decompiled/spiderman
python3 mua3/tools/build_spiderman.py mua3/decompiled/spiderman/inventory.json
```

Para outro personagem (o build mescla os catálogos existentes):

```bash
python3 mua3/tools/unpack_spiderman.py _work/mua3/romfs \
  --out mua3/decompiled/wolverine --query wolverine
python3 mua3/tools/build_spiderman.py mua3/decompiled/wolverine/inventory.json \
  --id wolverine --name Wolverine
```

Ferramentas:

- `tools/extract_secure_nca.py` — copia o Program NCA bruto do XCI sem chaves.
- `tools/extract_romfs.py` — descriptografa e extrai a RomFS base com hactool.
- `tools/unpack_spiderman.py` — seleciona, copia, descomprime e inventaria os assets do Spider-Man.
- `tools/gust_model.py` — exporta G1M para GLB com esqueleto, skins e texturas.
- `tools/gust_animation.py` — decodifica G1A/G2A para o JSON do viewer.
- `tools/build_spiderman.py` — gera os catálogos e a thumbnail do site.
- `tools/gust_effect_model.py` — parser/exportador G1EM → GLB (geometria de efeito).
- `tools/export_effect_geometry.py` — exporta todos os G1EM do RomFS e liga o catálogo de efeitos.
- `_work/mua3-tools/MUA3_Tools` — parsers de formato Gust, usados apenas após auditoria estática.

## Verificação

```bash
python3 -m unittest discover -s mua3/tools -p 'test_*.py' -v
mypy --strict mua3/tools/gust_animation.py mua3/tools/gust_model.py \
  mua3/tools/gust_bones.py mua3/tools/unpack_spiderman.py \
  mua3/tools/extract_secure_nca.py mua3/tools/extract_romfs.py \
  mua3/tools/build_spiderman.py
ruff check mua3/tools
```

## Chaves

As chaves ficam em `_work/mua3/keys/`, fora do Git. O jogo base vem de um XCI e normalmente exige `prod.keys`; `title.keys` só é necessário para o update NSP.

## Limitações conhecidas

- O parser público de G1M é parcial: cloth e algumas seções auxiliares podem exigir ajustes. O exporter atual junta o esqueleto interno à geometria principal e normaliza centímetros para metros.
- O decoder G2A foi validado com os clips reais do Spider-Man (66) e do Wolverine (73), com categorias visuais para os clips do Spider-Man. O caminho G1A mantém o `transpose()` legado e ainda não tem asset real validado neste dump.
- Os tipos de textura do G1MM seguem o importador do Blender: `0` especular, `1` difusa, `2` máscara R=especular/B=metal, `3` normal, `5` oclusão (canal R), `19` emissiva e `61` máscara alpha. O tipo `2` **não** é emissivo; tratá-lo como emissivo tingia o traje inteiro de azul/rosa por causa do bloom. Especular e metal ainda não são usados no GLB (o motivo é o `metallicRoughness` do glTF exigir repack de canais).
- Não há decoder público completo de partículas G1FX no conjunto de ferramentas analisado. Os pacotes PEFC são divididos em membros e sub-efeitos G1FX catalogados (metadados), mas as partículas ainda não são reproduzidas pelo viewer.
- Vision, Valkyrie, Bolt e Medusa têm containers de movimento mínimos também no update (tamanhos idênticos ao ROM base; os clips reconstruídos a partir da RomFS do update somam 23/15/7/36 animações vinculadas, incluindo packs de trajes) — aparentemente é o conteúdo real deles no jogo.
- Texturas G1T v1600 com frames animados empilhados (Panther: 4; Sandman/Ultimo: 5): o pipeline exporta só o primeiro frame, que é o atlas base correto (validado visualmente; ver `tools/QUARANTINE.md`).
- Ossos de camadas/esqueleto externo: 3.961 tracks de 7.165 clips apontam para
  ossos globais sem junta no chunk G1MS principal (Thor 650, Captain Marvel
  550, Glaive 376, Midnight 108, Thane 104, Prisoner 84, Thanos 24 e 14 em
  NPCs ACT). Investigação: o índice do G1MS referencia 330 ossos globais, mas
  o chunk principal só define 215 juntas (verificado byte a byte — não há
  registros extras); as demais pertencem às camadas externas do Gust
  (chunks `__0005`–`__0007`, sistema de layering que o vendor marca como
  não implementado). Sem o TRS de repouso dessas juntas, as tracks ficam
  fora da reprodução — nada é inventado. As poses vinculadas foram
  conferidas (bind do Thor íntegro, sem embaralhamento).
- Arquivos ACTDATA: header de 16 bytes (contagem u32 + zeros) seguido de `count` registros de tamanho fixo por tipo — `AttachEffect` 112 B (Spider-Man: 47), `bullet` 368 B (82), `link` 144 B (110), `collision` 32 B (30), `trs` 96 B (13), `bullet_control` 256 B (43) — mas a semântica dos campos não foi confirmada. Varredura exaustiva em 8 personagens × 9 tipos: nenhum campo u16 ou u32 tem os valores dentro do conjunto de IDs do esqueleto com distribuição de ossos (os únicos acertos são enums de 4–14 valores distintos); `AttachEffect` não tem nenhum acerto. O `_act.bin.ZL_` descompressa com o decoder ZL_ existente (Spider-Man: 188.176 B = header 16 B com contagem 336 + 336 registros de 560 B, com floats 1000.0 e sentinelas `0xFFFFFFFF`), mas a mesma varredura nos campos u32/u16 dos registros não encontra campo com distribuição de IDs de osso (só dois u16 candidatos com faixas ≤161, abaixo do total de ossos). Permanecem brutos no inventário, sem vínculo inventado no `action_map`.
- Efeitos G1FX (`XF1G5200`): estrutura parcial reversa e inventário completo
  em `assets/vfx/g1fx_inventory.json` (2.858 sub-efeitos de todos os PEFCs,
  via `tools/gust_effect.py`): header 24 B (tamanho declarado = arquivo ou
  arquivo−16 conforme a variante; campo @16 = 1 no formato simples),
  matriz identidade em 24..88 e seções encadeadas a partir de 192 cujo
  header começa com os bytes restantes até o fim DECLARADO (@8), não até
  o fim do arquivo (tipo u32 pequeno, flags 0x162/0x10162). Em 1.151 dos
  1.240 arquivos com campo @16=1 há uma única seção de topo tipo 0 em
  192 cobrindo todo o restante declarado; 67 têm declarado maior que o
  arquivo. Arquivos multi-efeito (@16=2/3: 22) fogem a esse layout.
  Dentro do bloco de topo há um prelude de parâmetros (912+ B; comuns
  1056/1184/1296) e a seção aninhada (tipo 3 em 754 arquivos), cuja
  cadeia fecha exatamente no fim declarado em 808/809 casos com padrão
  estrito (266 arquivos só no padrão frouxo, aceitos com a mesma
  validação de cadeia). O prelude é um template quase fixo (283/296
  slots constantes na variante de 1184 B entre 453 arquivos; ~13
  variáveis sem rótulo confirmado). Desse payload extraímos as curvas
  (pares (t, v) monotônicos nas seções aninhadas) com
  `tools/gust_particles.py` e as anexamos ao catálogo via
  `tools/export_g1fx_particles.py` (827 entradas, status `partial`): o
  viewer as reproduz como recriação aproximada (emissor contínuo de
  pontos dirigido pelas curvas extraídas, `G1fxParticlesEffect` em
  `src/vfx-native.js`), rotulada como parcial — a semântica autêntica de
  emissores/texturas segue não reversa. O inventário
  (`tools/gust_effect.py`) usa os dois invariantes (arquivo e declarado),
  a seção de topo e a cadeia frouxa validada: 2.858 sub-efeitos, 4.375
  seções.
- Geometria de efeito G1EM (`ME1G`): formato reverso e exportação concluídos
  (`tools/gust_effect_model.py`, template 010 corrigido — o campo lido como
  `vertexStride` era na verdade o segundo modelo; o campo `unk` de cada
  modelo é o tamanho do índice: 1=u16, 2=u32). Os 91 PEFCs com G1EM do RomFS
  foram exportados para `assets/vfx/geometry/*.glb` (índice em
  `assets/vfx/geometry/index.json`; 833 entradas do catálogo ligadas via
  campo `geometry` e pré-visualizadas no viewer ao selecionar o efeito),
  com índices triangle-strip convertidos para lista e
  posições em cm→m como no G1M. O trailer de 20 B/mesh foi decomposto
  (5.086 meshes): 4×u32 = hash de material (meshes do mesmo material
  compartilham os 16 B; nenhum dos 260 hashes de um PEFC ocorre no G1T
  irmão ou nos G1FX — a tabela hash→textura não está no pacote) + u16[0]
  = bitmask das semânticas do submodelo (13/15/31, determinístico) +
  u16[1] correlacionado ao formato com exceções (17/21/29). Sem a tabela
  de materiais, as geometrias saem sem textura — geometria íntegra,
  material branco double-sided, sem vínculo inventado.
- War Machine é stub no ROM base E no update v524288 (modelo de 509 bytes, motion de 8 bytes); os slots DLC 0415/0416/0423/0447/0448 (Inf. Thanos, Dark Phoenix, Beast de jaleco, Professor) também seguem stubs de 497 B no update. Slots só-geometria (modelos reais sem motion próprio: God Doom, DLC 31/33/34, balões do Reed 41–43, atores ACT 16/17/21/22) foram catalogados com 1 clip bind via `--allow-no-animations`.
- Cenários (`STAGE/ST###/ST###_NN.pg1m.ZL_`): formato `MDLRESPK` reverso (header 48 B, tabela de offsets u32, membros `G1M_PACK` com um `_M1G` cada; validado nos 294 `.pg1m` do RomFS base re-extraído). `tools/export_scenarios.py` funde os membros de um chunk num GLB estático sem skin (`_export_static_geometries` em `gust_model.py`) usando o `.g1t.ZL_` irmão; todos os 153 chunks reais exportados e visíveis na aba Cenários (sem miniaturas a partir de `_05` por limite de disco; 141 stubs vazios de 128 B sem membros são pulados na varredura). O posicionamento fino via `.pld` (`STPL`, sem semântica confirmada) segue por mapear.
- Submeshes secundárias esparsas (Spider-Man `__0005`/`__0007` e variantes COS03/COS04): POSITIONs com volume de centenas de m³ para ~990 vértices, incompatíveis com o corpo; o exporter as omite com aviso “caixa do esqueleto” usando a caixa da primeira geometria aceita como referência congelada (bosses em dezenas de metros passam porque ficam dentro dela). A causa-raiz nos arquivos (buffer de animação/cloth vs. desalinhamento) segue não confirmada — nada foi inventado para substituí-las.
- Malhas de cloth/física (tipos 1/2) são omitidas na exportação, com aviso no relatório de build. Identificação (Thor): a malha tipo 1 é a mesma submesh nos dois conjuntos de camadas (PBB/SM) de todos os LODs, com bounds assimétricos de pano e `JOINTS` referenciando paleta inexistente no esqueleto do corpo — pertence ao mesmo sistema de camadas externas das tracks não vinculadas acima.
- O segundo conjunto de pesos (`JOINTS_1`/`WEIGHTS_1`) é mesclado ao primeiro: as influências da camada 1 entram no mesmo pool e ficam as 4 maiores por vértice (o máximo do glTF), com aviso de quantos vértices perderam influência além do top-4. 76 personagens têm pesos reais na camada 1 (varredura de todos os G1M); os GLBs existentes foram atualizados sem re-exportar texturas com `tools/merge_joints1_glb.py` (re-exporta só a geometria e copia os buffers de skin).
- A identificação por nome é usada apenas para selecionar candidatos. O inventário registra caminho, tamanho e SHA-256; associações incertas ficam marcadas como incertas.
- Os assets gerados em `mua3/assets/` são ignorados pelo Git e não devem ser redistribuídos.

## Sobre o `mua3-native`

O projeto `mua3-native` é um port nativo de Windows, não um exportador de assets. Ele também exige o dump do jogo e `prod.keys`, mas não entrega modelos G1M, animações G1A/G2A ou VFX em formato utilizável. A análise estática completa está em [`tools/MUA3_NATIVE_ANALYSIS.md`](tools/MUA3_NATIVE_ANALYSIS.md).

Recomendação: continuar com a extração direta do ROMFS. O port pode ser usado apenas como referência para captura de frames e investigação visual.

## Aviso

Os assets são © Marvel / Nintendo / Koei Tecmo. Use apenas com uma cópia legítima do jogo, para uso pessoal/estudo. Não redistribua os arquivos extraídos.
