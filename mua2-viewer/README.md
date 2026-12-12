# MUA2 // Alchemy Asset Viewer

Visualizador **three.js** para modelos, texturas e efeitos extraídos de
**Marvel: Ultimate Alliance 2 (PC, 2016 – Alchemy 6 / IGZ v6)**.

![contato](contact_sheet.png)

## Rodar

```bash
cd mua2-viewer
./start.sh          # ou: python3 -m http.server 8088
# abra http://localhost:8088
```

Controles:

| Ação | Como |
|---|---|
| Orbitar | arrastar com o botão esquerdo |
| Zoom | scroll |
| Pan | botão direito / dois dedos |
| Trocar personagem | clique na lista ou teclas `1`–`9` |
| Trocar catálogo | abas **Personagens**, **Props / Armas**, **Cenários**, **VFX** e **Ready Room** |
| Ready Room | selecionar personagem/variante, explorar actions, visualizar e exportar |
| Navegador de animações | botão do clipe no canto superior direito ou tecla `A` |
| Clipe anterior / próximo | `←` / `→` (ou botões no transporte) |
| Play / pause | `P` |
| Loop ligado/desligado | `L` |
| Velocidade | botão `1.0x` no transporte ou no navegador |
| Atalhos | `?` abre a lista completa |
| Wireframe | `W` |
| Texturas on/off | `T` |
| Reset da câmera | `R` |
| Toggle do Rig (ossos) | `B` ou botão `🦴 Rig` |
| Auto-rotação | `Espaço` |
| Galeria VFX | botão `✦ VFX` |
| Baixar modelo | botão **Baixar** no canto superior esquerdo ou ícone ↓ em cada card/linha |

## O que está incluído

- **184 personagens, variantes, NPCs e props** em glTF 2.0 (`.glb`) com diffuse + normal map:
  Spider-Man, Iron Man, Wolverine, Capitão América, Hulk, Deadpool,
  Thor, Venom, Magneto, Storm, Psylocke, Sr. Fantástico, Demolidor,
  Gambit, Homem de Gelo, Pantera Negra, Cable, Yellowjacket, Jean Grey,
  Tocha Humana, Ms. Marvel, Nick Fury, Luke Cage, Duende Verde,
  Mulher Invisível, She-Hulk, Colossus, Goliath, Hércules, O Coisa
  e outros. Use a busca da barra lateral para filtrar.
- **Download por modelo**: o botão **Baixar** (ou o ícone ↓ nos cards) gera um
  `.zip` com o modelo `.glb`, as texturas extraídas em PNG e os clipes Havok.
  Quando há animações catalogadas, elas também são embutidas no `.glb`
  (`gltf.animations`), pronto para importar no Blender.
- **Galeria VFX** com 54 efeitos e as texturas originais extraídas de
  `effects_igx.bin` (`assets/vfx/effects_curated.json`).
- **Galeria VFX** com 5.235 efeitos decodificados, 90 recreações de combate
  identificadas e intérprete nativo no navegador para emissores, partículas,
  texturas, áudio e vínculos com atores.
- **Ready Room** com Character Sets, seleção de variantes, moveset autêntico,
  reprodução sincronizada de animação/VFX, inspector opcional e exportação de
  Character Packages em ZIP com GLB animado, manifestos e validação.
- **Navegador de animações** (v0.7.0): busca por nome/ID, grupos por sistema
  (`Poderes`, `Ataques`, `Fusões`, `Salto`…), duração por clipe, transporte
  anterior/play/próxima/loop/velocidade e timeline com scrub. Aberto, ele
  desloca a câmera para o personagem continuar visível ao lado do painel.
  Clipes de um mesmo ciclo (`power_1_start`/`_loop`/`_end`) aparecem como uma
  única entrada e tocam em sequência — início → loop → fim; com o loop ligado
  o segmento de loop repete como no jogo (ação segurada) e desligado o ciclo
  atravessa as fases uma vez. O clip completo que divide o nome com um ciclo
  (ex.: `power_2`) continua selecionável separado.
- **Deep links**: `?tab=vfx&model=ironman&anim=power_1` abre aba, modelo e
  animação; a URL acompanha o estado atual sem empilhar histórico.
- **Mobile e acessibilidade**: topbar em duas linhas, navegador de animações
  como bottom sheet, skip link, nomes acessíveis e `prefers-reduced-motion`.
- **Props & Armas** com 71 modelos exportados em `assets/props/props.json`.
- **Cenários & Arenas** com 2.857 GLBs exportados de 2.858 fontes,
  incluindo mapas, chunks destrutíveis e assets de mundo em
  `assets/scenery/scenery.json`.- **Esqueleto & Rig integrados**: cada modelo agora carrega sua
  hierarquia completa de ossos (`skins` glTF 2.0, `JOINTS_0` + `WEIGHTS_0`)
  extraída do `igSkeleton2` e `igSkeletonBoneList` da Alchemy 6.
  Use o botão **🦴 Rig** ou a tecla <kbd>B</kbd> para ligar a visualização
  dos ossos (SkeletonHelper do three.js).
- As animações do jogo estão em `_work/igz_anims/` (447 arquivos Havok 6.1
  `.hkx` catalogados em `tools/hkx_catalog.py`); as poses dos modelos
  podem ser manipuladas diretamente via `skinnedMesh.skeleton.bones`.
- Texturas DXT1/DXT5/ATI2 decodificadas para PNG.
- **Correção do `data_off`**: o tamanho da cadeia de mips tem que usar a
  contagem real de mips do `igImage2` (`+0x1A`). Calcular a cadeia até
  1×1 em vez disso adianta `data_off` em 23 blocos DXT (92 texels) e
  **desloca toda textura de lado** — as ilhas UV da malha deixavam de
  bater com a arte (manchas cinzas, textura "errada" em todo personagem).
- DXT1 difuso decodificado como opaco (modo 4 cores, fiel ao jogo:
  ~30% dos blocos têm `c0<=c1`, que no DXT1 padrão seria alpha).
  `alphaMode: MASK` só quando há alpha real.
- Normal maps DirectX (Y-) convertidos para OpenGL (Y+) no bake.
- Fundo cinza dos atlas preenchido por *inpainting* (detecção por
  distância à cor `[90,89,90]` com guarda de saturação, incluindo vãos
  internos entre ilhas UV).

## Pipeline (resumo)

```
ISO (UDF)
  └─ setup-1.bin (FreeArc: 4x4 + LZ4 + REP)
      └─ arquivos do jogo: models.bin, materials.bin, textures.bin, actors.bin...
          └─ .bin (Zoe Mode: XOR + zlib)  →  .igz (Alchemy 6)
              └─ IGZ v6 (fixups, RVTB, nós, geometria, materiais)
                  └─ glTF 2.0 (.glb)  →  three.js
```

Ferramentas em `tools/`:

- `mua2bin.cpp` — extrai os arquivos `.bin` (XOR + zlib).
- `mua2_glb.py` — lê IGZ v6, extrai geometria e materiais e gera GLB.
- `index_textures.py` — indexa hash → textura (DXT/ATI2).
- `index_effects.py` — indexa os `effects_igx` e gera thumbnails.
- `export_all.py` — exporta o lote de personagens.
- `export_props.py` — exporta armas, acessórios, coletáveis e objetos comuns.
- `export_scenery.py` — exporta mapas, arenas, chunks e assets de mundo.
- `vfx_scan.py`, `vfx_decode.py` e `vfx_actions.py` — decompilam o catálogo VFX.
- `extract.cpp` — decodifica o bloco FreeArc do instalador (4x4+LZ4+REP).

Dependências Python: `numpy`, `scipy`, `Pillow`.
O parser IGZ usa o projeto **[igb-blender](https://github.com/KaikoClanworth1/igb-blender)**
(GPL-3.0) como dependência externa — veja `tools/README.md`.

## Verificação

```bash
python3 mua2-viewer/tools/test_vfx_regression.py
python3 mua2-viewer/tools/test_scenery_regression.py
python3 mua2-viewer/tools/vfx_audit.py
node mua2-viewer/tools/test_vfx_runtime_regression.mjs
node mua2-viewer/tools/test_vfx_interpreter.mjs
node mua2-viewer/tools/test_vfx_native.mjs
python3 mua2-viewer/tools/test_skinning_regression.py
node mua2-viewer/tools/test_ready_room.mjs
node mua2-viewer/tools/test_action_playback.mjs
node mua2-viewer/tools/test_ready_room_export.mjs
node mua2-viewer/tools/test_animation_cycles.mjs
node mua2-viewer/tools/test_model_download.mjs
```

## Limitações conhecidas

- **Animações e variantes**: 180 modelos têm rota de animação autêntica; 4
  não têm (policiais ambientais sem arquivo de animação no disco e variantes
  cujos irmãos divergem — ver `tools/recover_missing_animations.py`). Alguns clipes
  compartilhados perdem tracks de ossos ausentes em variantes específicas
  (sobretudo faciais). A Ready Room e os packages exportados relatam essas
  perdas em vez de gerar animações substitutas. Escalas espelhadas do rig
  Havok (bind `(-1,1,1)` vs bind `(1,1,1)` do GLB — garras do Wolverine,
  attach bones) são corrigidas em runtime por `correctMirrorScale`
  (`src/animation-cycles.js`) nos quatro caminhos que constroem
  tracks/animações (viewer, MOBA, export Ready Room e download rápido);
  transições início→loop→fim dos ciclos usam crossfade de 150ms em vez de
  corte seco. Auditoria estrutural do catálogo: `tools/audit_animations.py`.
- **VFX**: o intérprete reproduz o catálogo decompilado, mas shaders e
  comportamentos proprietários do motor Alchemy podem continuar aproximados.
  Primitivos `ScreenDistortion` de sprite/oriented/cilindro/linha/trail
  (2.735) já refratam a cena de verdade via passe de refração (Fases C-1/C-1b,
  `tools/VFX_REWRITE_ANALYSIS.md`); os de modelo e screenflash ainda usam a
  aproximação aditiva.
- **Character Packages**: partículas, áudio, camera shake e lógica de gameplay
  são exportados como recursos auxiliares; não são transportados automaticamente
  pelo glTF. Pacotes parciais incluem relatório de validação e não são chamados
  de game-ready quando faltam clipes ou dependências essenciais.
- **Cenários**: materiais são aproximados para PBR. Lightmaps, reflexos,
  splats, física destrutível e spawn de entidades em tempo de execução não
  são reconstruídos.- Alguns atlas têm regiões cinzas que aparecem como manchas em certos
  modelos (ex.: antebraço do Spider-Man); o inpainting reduz, mas não
  elimina 100%.
- Texturas DXT1 são decodificadas no modo 4 cores (o jogo usa esse modo,
  não o 3 cores + alpha padrão).

## Aviso

Os assets são © Marvel / Activision / Vicarious Visions. Use apenas com
uma cópia legítima do jogo, para uso pessoal/estudo. Não redistribua os
arquivos extraídos.
