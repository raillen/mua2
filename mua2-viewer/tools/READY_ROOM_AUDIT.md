# Ready Room — auditoria e entrega

Data: 2026-11-27

## Escopo entregue

A Ready Room é um modo sobre o viewer existente. Não foi criado um segundo renderer, loader GLB, `AnimationMixer` ou interpretador VFX.

**Entregue**

- Catálogo de Character Sets derivado dos dados existentes.
- Seleção de personagem e variante com filtros funcionais.
- Moveset autêntico e classificações editoriais explicitamente marcadas.
- Visualização integrada ao viewport Three.js.
- Reprodução sincronizada de animação, múltiplos VFX, áudio e camera shake.
- Props/attachments independentes, com ocultação padrão quando o osso não está resolvido.
- Inspector opcional e overrides manuais reversíveis.
- Validação com blockers e warnings.
- Exportação ZIP e GLB animado append-only.
- Reimportação do GLB exportado antes do download.
- Testes de resolver, playback, exportação e regressão VFX/skinning.

**Fora do escopo desta entrega**

- Timeline visual (removida a pedido do usuário; o relógio compartilhado continua no controller).
- Motor de combate, dano, colisões, hitboxes ou transições complexas.
- Adaptadores nativos para Unity, Unreal, Godot ou Blender.
- Preenchimento artificial de clipes, sons, modelos ou tempos ausentes.

## Arquitetura implementada

```text
main.js
  └─ ViewerServices (adapter)
      ├─ loadEntry / getModel / getMixer / getAnimClips
      ├─ scene / camera / renderer / controls / composer / loader
      └─ ciclo de render único

ready-room-loader.js
  └─ fetch/cache dos catálogos estáticos

ready-room-data.js
  └─ CharacterSetResolver puro + validação + manifesto

action-playback.js
  └─ relógio compartilhado + AnimationMixer + pool de VfxRuntime

attachments.js
  └─ props/equipamentos independentes e vínculos manuais/verificados

ready-room.js
  └─ UI de visualização, filtros, inspector e exportação

download.js
  └─ injeção append-only em GLB + ZIP STORE + metadados
```

Dependências proibidas:

- `ready-room-data.js` não importa DOM, Three ou UI.
- `download.js` não importa UI.
- `action-playback.js` não conhece IDs de elementos DOM.
- `ready-room.js` não reimplementa renderização, carregamento GLB ou primitivas VFX.

## Evidências dos catálogos

| Área | Cobertura real |
|---|---:|
| Modelos | 184 IDs únicos |
| Modelos com rota de animação | 180 |
| Modelos sem rota de animação | 4 |
| Arquivos canônicos de animação | 136 |
| Clipes exportados | 7.394 |
| Personagens canônicos no action map | 79 |
| Efeitos com actions autênticas | 1.595 |
| Entradas de action map | 7.998 |
| VFX catalogados | 5.333 |
| VFX decoded | 5.235 |
| Props exportados | 71 |

Relacionamentos confirmados:

- `models.id` ↔ `animations/index.json[id]` ↔ `animation_sources.json[id]`.
- RPG hero `skin` ↔ `models.source = actors/<skin>` ↔ `powerstyle`.
- `action_map.effects[effectId][]` ↔ ator, clip, trigger, osso e efeito.
- Packages ↔ `actorskin`, `havokanimdb`, `model`, `effect`, `texture` e `fightstyle`.
- Mapas VFX ↔ paths reais de texturas, modelos e samples.

Lacunas preservadas:

- 4 modelos sem animação (policiais ambientais sem arquivo numerado no disco;
  `intmerclight_anti_2` e `capekiller_pro_1_4`, cujos irmãos divergem entre si).
  Os demais 47 foram recuperados por `tools/recover_missing_animations.py`
  (pacotes, família roteada e numeração ator→arquivo do próprio jogo).
- Tracks descartados quando o osso não existe na variante.
- Actions com `clip=null` ou tempo desconhecido.
- Efeitos parciais, modelos e samples ausentes.
- `action_map.provenance.catalogSha256` desatualizado em relação ao catálogo atual.
- Props exportados são estáticos e não carregam skeleton/animimação própria.

## Decisões de fidelidade

- Relacionamentos por nome similar não são promovidos a Verified.
- Categorias do moveset são marcadas como `Editorial`.
- Tempo de trigger ausente usa zero apenas como preview e gera `Partial`.
- Efeito sem âncora não é anexado a um osso inventado.
- Props sem osso resolvido ficam ocultos até vínculo manual.
- Overrides ficam em `localStorage`, separados dos catálogos e são reversíveis.
- Um personagem com clipes ausentes não é classificado como game-ready.

## Exportação

- GLB original lido em bytes.
- BIN existente preservado byte a byte no prefixo.
- Novos accessors/bufferViews acrescentados ao final.
- Canais ligados por índice de nó glTF e filtrados pelos joints da skin.
- Quaternions normalizados.
- Clips estáticos recebem chave final em `duration` para preservar a duração.
- ZIP32 STORE com CRC-32 local, sem dependências externas.
- Texturas embutidas também são oferecidas como sidecars; o GLB continua autossuficiente.
- Partículas, áudio, shake e gameplay são documentados como recursos auxiliares.

Modos:

- Model Only.
- Model + Animations.
- Selected Action.
- Complete Character Package.

No modo **Selected Action**, se o clip da ação pertence a um ciclo
início → loop → fim (`src/animation-cycles.js`), as fases são fundidas em um
único clip exportado (loop uma vez, tempos deslocados por fase) em vez de só o
clip do nome da ação. Nos demais modos os clips crus são exportados como no
original. A prévia da Ready Room também usa o clip fundido do ciclo, com o
loop do transporte restrito ao segmento de loop (`loopStart`/`loopEnd`);
desligar o loop atravessa início → loop → fim uma única vez. Gatilhos de VFX
seguem os tempos do action map (fase inicial inalterada no merge).

## Baseline e regressão

Passaram:

- `node tools/test_vfx_interpreter.mjs`
- `node tools/test_vfx_native.mjs`
- `python3 tools/test_skinning_regression.py`
- `node tools/test_ready_room.mjs`
- `node tools/test_action_playback.mjs`
- `node tools/test_ready_room_export.mjs`
- `python3 -m zipfile -t` nos ZIPs gerados.

Limitação do ambiente:

- `python3 tools/test_vfx_regression.py` depende de `_work/igz_effects/...`, ausente no working tree atual. A falha é de ground truth ausente, não da Ready Room.

## Verificação funcional no navegador

Validado:

- Iron Man: 113 ações, 52 VFX, 51 decoded e 1 partial.
- Gambit: 94 ações, 53 VFX, cartas e cajado como attachments.
- Filtros de personagem, variante, busca, categoria e integridade.
- Seleção de `power_3` com quatro workers VFX simultâneos.
- Play/pause/loop e reprodução automática.
- Exportação `ironman_action.zip` com GLB reimportado antes do download.
- Nenhum erro de console nos fluxos testados.
- Timeline e bloco “Character Workspace” removidos; rodapés informativos removidos das galerias.
