# Marvel Ultimate Alliance 2 e 3 — extração de assets + viewers three.js

Este diretório contém o resultado da extração dos modelos 3D, texturas e
efeitos do **Marvel: Ultimate Alliance 2 (PC, 2016)**, além de um viewer
interativo em three.js. Também contém o pipeline e o site adaptado para
**Marvel Ultimate Alliance 3: The Black Order (Switch, 2019)**.

## MUA3 — teste com Spider-Man

```bash
cd mua3
./start.sh
# abra http://localhost:8089
```

O pipeline e o estado da extração estão em [`mua3/README.md`](mua3/README.md).
Os arquivos brutos e decompilados do personagem ficam em `mua3/decompiled/spiderman/`.

O teste já inclui o Spider-Man real com **222 ossos**, 26 texturas,
66 animações decodificadas e 3 arquivos VFX catalogados sem reprodução. Os assets
extraídos ficam fora do Git e não devem ser redistribuídos.

## MUA2 — começar por aqui

```bash
cd mua2-viewer
./start.sh
# abra http://localhost:8088
```

![Personagens](mua2-viewer/contact_sheet.png)

## O que foi extraído

| Pacote | Conteúdo | Onde está |
|---|---|---|
| `actors.bin` | 327 modelos de atores/personagens (`.igz`) | `_work/igz_actors` |
| `models.bin` | 5.341 modelos de cenário/props/efeitos | `_work/igz` |
| `materials.bin` | 7.028 texturas/materiais | `_work/igz_materials` |
| `textures.bin` | 1.817 texturas de UI/efeitos | `_work/igz_textures` |
| `effects_igx.bin` | 5.333 definições de VFX | `_work/igz_effects` |
| `anims.bin` | animações (não convertidas) | `_work/extracted` |

O viewer inclui **184 personagens, variantes, NPCs e props** em glTF 2.0 com diffuse + normal map
(Spider-Man, Iron Man, Wolverine, Capitão América, Hulk, Deadpool, Thor,
Venom, Magneto, Storm, Psylocke e Sr. Fantástico), **71 props e armas**,
uma **galeria VFX com 5.235 efeitos decodificados e 90 recreações de combate**,
**2.857 cenários, arenas, chunks e assets de mundo** em GLB e uma **Ready Room**
para montar, visualizar, validar e exportar Character Packages parciais ou completos.
Desde a v0.7.0 a interface do MUA2 acompanha o viewer do MUA3: **navegador de
animações** com busca, grupos, transporte e timeline, **deep links**
(`?tab=&model=&anim=`), atalhos de teclado, layout mobile em duas linhas e
acessibilidade (`prefers-reduced-motion`, skip link). e **download de cada modelo** em `.zip` com texturas PNG
e animações embutidas no glTF, pronto para Blender.
## Pipeline

```
ISO → setup-1.bin (FreeArc 4x4+LZ4+REP) → .bin do jogo
    → .igz (Alchemy 6 / IGZ v6) → glTF 2.0 → three.js
```

Detalhes e ferramentas: [`mua2-viewer/tools/README.md`](mua2-viewer/tools/README.md).

## Limitações

- Modelos com **esqueleto e skinning completos** (glTF `skins` com hierarquia de ossos e pesos de 4 influências por vértice). Animações do jogo catalogadas em Havok `.hkx` (447 arquivos).
- VFX: o viewer interpreta o catálogo decompilado; shaders e comportamentos
  proprietários do motor Alchemy podem continuar aproximados.
- Cenários: materiais são aproximados para PBR. Lightmaps, reflexos, splats,
  física destrutível e spawn de entidades em tempo de execução não são reconstruídos.
- Texturas corrigidas: o `data_off` do pixel buffer estava adiantado em
  23 blocos DXT por causa do cálculo da cadeia de mips, o que deslocava
  toda textura 92 texels de lado e desalinhava as ilhas UV da arte.
- Uniformes alternativos (`Alt`/`Anti`) são variantes reais do jogo.

## Aviso legal

Os assets do MUA2 são © Marvel / Activision / Vicarious Visions. Os assets do
MUA3 são © Marvel / Nintendo / Koei Tecmo. Use apenas com uma cópia legítima
dos jogos, para uso pessoal/estudo. Não redistribua os arquivos extraídos.
