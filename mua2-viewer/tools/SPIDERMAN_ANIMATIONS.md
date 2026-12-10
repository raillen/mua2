# Spider-Man — catálogo de animações para MOBA

Fonte: `mua2-viewer/assets/animations/spiderman.json` — **97 clips**, 30 fps.

O agrupamento usa o nome do clip, o action map e a continuidade da pose final/inicial. `Confiança = média` significa que a família é provável, mas o arquivo não traz uma sequência explícita completa.

## Sequências start → loop → end

| Grupo | Start | Loop | End | Variantes | Confiança | Observação |
|---|---|---|---|---|---|---|
| Salto | `jump_start` (0.767s) | `jump_loop` (0.033s) | `jump_land` (0.633s) | `jump_land_sprint` (0.333s) | alta | Continuidade de pose confirmada. `jump_loop` tem apenas 1 quadro e funciona como pose de ar. |
| Salto com impacto | `jump_smash` (0.800s) | `jump_smash_loop` (1.667s) | — | `jump_smash_hold` (0.800s) | média | `jump_smash_hold` é a variante de preparação. O fim provável é `jump_land`, compartilhado com o salto normal. |
| ↳ fim compartilhado | — | — | `jump_land` (0.633s) | — | — | Reutilizado por outra família. |
| Fusão — tornado de ataque | `fusion_attack_tornado_start` (0.800s) | `fusion_attack_tornado_loop` (1.000s) | `fusion_attack_tornado_end` (2.200s) | — | alta | Sequência explícita e com continuidade de pose. |
| Fusão — remada / puxão | `fusion_paddle_yank_start` (5.333s) | `fusion_paddle_yank_loop` (1.000s) | `fusion_paddle_yank_end` (0.600s) | `fusion_paddle_yank_left` (1.500s)<br>`fusion_paddle_yank_right` (1.500s)<br>`fusion_paddle_yank_hit` (1.500s) | alta | Esquerda, direita e impacto são variantes do meio da sequência, não animações iniciais separadas. |
| Fusão — arremesso de aliado | `fusion_throw_ally` (2.400s) | — | `fusion_throw_ally_end` (1.200s) | `fusion_throw_ally_sprint` (0.700s) | média | O action map confirma `fusion_throw_ally` no node `fusion_throw_ally_start`. `sprint` é variante de deslocamento; não há loop explícito. |
| Poder 1 | `power_1_start` (0.467s) | `power_1_loop` (0.333s) | `power_1_end` (0.200s) | — | alta | Sequência explícita e contínua. |
| Poder 2 | `power_2_start` (0.500s) | `power_2_loop` (0.033s) | `power_2_end` (1.600s) | `power_2` (1.100s) | alta | `power_2_loop` é um hold de 1 quadro. `power_2` é a versão completa usada pelo powerstyle. |
| Poder 3 | `power_3` (1.133s) | `power_3_loop` (0.800s) | `power_3_end` (0.367s) | `power_3_loop_special` (1.000s) | média | `power_3` é o estado padrão/inicial. `power_3_loop_special` corresponde ao node aéreo `power3Air`. |
| Poder 4 | `power_4` (1.600s) | `power_4_loop` (0.300s) | `power_4_end` (0.700s) | — | média | Sem `_start` explícito; `power_4` ocupa essa posão pela família e duração. |
| Poder 5 | `power_5` (1.400s) | — | `power_5_end` (0.600s) | — | média | Sequência curta sem loop exportado. |
| Poder 8 | `power_8_start` (1.067s) | — | — | `power_8` (1.067s) | média | `power_8` e `power_8_start` têm a mesma duração e início quase idêntico; trate como duplicata provável. |
| Transição para tédio | `idle_to_bored` (1.167s) | `bored_loop_1` (3.833s) | — | — | média | Transição seguida de loop de tédio. Não é uma sequência start-loop-end de ataque. |

## Loops, one-shots e takes independentes

| Categoria | Tipo | Clips | Observação |
|---|---|---|---|
| Idles one-shot | one_shot | `bored_1` (3.167s)<br>`bored_2` (3.200s)<br>`bored_3` (5.067s)<br>`bored_4` (4.000s)<br>`idle` (2.100s) | Variações de idle. `idle` é loop natural; `bored_1..4` são takes one-shot. |
| Locomoção contínua | loop | `run` (0.767s)<br>`run_sprint` (0.833s)<br>`walk` (1.367s) | Ciclos de movimento para root motion ou animação in-place. |
| Menu | mixed | `menu_idle` (5.667s)<br>`menu_action` (5.667s) | `menu_idle` é loop; `menu_action` é one-shot. |
| Progressão | one_shot | `levelup` (1.500s) | Comemoração de level up. |
| Ataques básicos | one_shot | `attack_heavy1` (0.367s)<br>`attack_knockback1` (0.500s)<br>`attack_knockback2` (0.733s)<br>`attack_light1` (0.667s)<br>`attack_light2` (0.700s)<br>`attack_light3` (0.900s)<br>`attack_popup1` (0.933s)<br>`attack_stun1` (0.700s)<br>`attack_stun2` (0.833s)<br>`attack_trip1` (0.867s)<br>`ground_attack1` (0.900s)<br>`ground_attack2` (0.667s) | Ataques independentes; não há start/loop/end separado. |
| Defesa | one_shot_hold | `blocking` (0.767s)<br>`pain_blocking` (0.367s) | Bloqueio e reação a dano durante bloqueio. |
| Esquiva | one_shot | `evade_backwards` (0.867s)<br>`evade_forwardroll` (0.867s)<br>`evade_left` (0.867s)<br>`evade_right` (0.867s) | Quatro direções independentes. |
| Levantar | one_shot | `getup_back` (1.067s)<br>`getup_front` (1.033s) | Recuperação no chão. |
| Fusões one-shot | one_shot_holdable | `fusion_grab_rodeo` (7.500s)<br>`fusion_target_melee` (6.000s)<br>`fusion_vortex` (4.333s) | Clips longos. `fusion_grab_rodeo` e `fusion_vortex` são usados em nodes persistentes, mas o clip exportado é único. |
| Demais poderes | mixed | `power_6` (1.600s)<br>`power_7` (1.200s)<br>`power_9` (0.900s)<br>`power_10` (0.900s)<br>`power_11` (0.200s)<br>`power_15` (0.800s)<br>`power_16` (0.800s)<br>`power_17` (1.233s)<br>`power_18` (0.567s)<br>`power_19` (0.567s) | Sem famílias start/loop/end. `power_15` e `power_16` aparecem em nodes de loop de entidade; validar se devem virar loops no MOBA. |
| Salto duplo | start_only | `jumpdouble_start` (0.933s) | Há apenas a fase inicial; reutilizar `jump_loop`/`jump_land` ou criar transições. |
| Idle de conversa | loop | `bedidle1` (2.000s)<br>`bedidle2` (2.000s) | Loops de conversa. |
| Gestos e falas | one_shot | `conv_aff_01` (3.567s)<br>`conv_expos_01` (2.700s)<br>`conv_expos_02` (5.133s)<br>`conv_expos_03` (7.467s)<br>`conv_expos_04` (6.367s)<br>`conv_gesture_back_01` (5.033s)<br>`conv_gesture_player_02` (4.500s)<br>`conv_gesture_player_04` (5.400s)<br>`conv_gesture_self_01` (3.967s)<br>`conv_neg_01` (5.233s)<br>`conv_sarcasm_01` (3.933s) | Animações narrativas independentes. |

## Pontos importantes para a decupagem

- `jump_loop` e `power_2_loop` têm apenas 1 quadro: são poses de hold, não ciclos úteis sem interpolação.
- `power_8` e `power_8_start` parecem duplicatas; confirme visualmente antes de exportar duas vezes.
- `fusion_throw_ally_sprint` tem menos trilhas que os outros clips da família; provavelmente é uma variante parcial de deslocamento.
- `jump_land` pode servir como fim tanto do salto normal quanto do `jump_smash`.
- `power_15` e `power_16` são usados em loops de entidade; no MOBA, decida se viram loops de animação ou mantêm one-shot.
- Para root motion, preserve as faixas de posição do osso `Bip01`; para animação in-place, remova esse deslocamento no pipeline.
- `presentation` junta start, loop e fim (inclusive fim compartilhado) para a reprodução completa no site; variantes continuam separadas.
- `mua2-viewer/moba/data/animation-bindings.json` guarda o mapeamento provisório entre ações do MOBA e esses grupos/clips.

O arquivo `mua2-viewer/assets/animations/spiderman_groups.json` contém a mesma classificação em formato machine-readable.
