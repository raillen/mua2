# MUA2 MOBA Lab

Área interna de criação de personagens, disponível em `/moba`.

A rota não possui link no site público e usa `<meta name="robots" content="noindex,nofollow">`.

## Estrutura

- `index.html` — layout da tela.
- `moba.css` — sistema visual e responsividade.
- `moba.js` — viewport Three.js, roster, skills e biblioteca de animações.
- `data/skills.json` — fichas de design por personagem.
- `data/global-mechanics.json` — regras globais do jogo, como a Guarda Territorial.
- `data/animation-bindings.json` — vínculos provisórios entre ações do MOBA e animações.

## Adicionar ou editar skills

Cada personagem usa a chave equivalente ao `id` em `assets/models/models.json`:

```json
{
  "spiderman": {
    "class": "Lutador",
    "passive": { "name": "...", "summary": "...", "description": "...", "tags": [], "combos": "...", "status": "defined" },
    "q": { "status": "defined" },
    "w": { "status": "defined" },
    "e": { "status": "defined" },
    "r": { "status": "defined" }
  }
}
```

Quando uma skill não existe ou `status !== "defined"`, a interface mostra **Não definidas**.

A Guarda Territorial não é uma passiva de personagem. Ela fica em `data/global-mechanics.json` e é acessada pelo botão **Mecânicas globais**. A passiva do Spider-Man continua indefinida.

## Animações

O Spider-Man usa `assets/animations/spiderman_groups.json`, gerado por `tools/categorize_spiderman_animations.py`.

Cada etapa permanece acessível individualmente na lista: início, loop, fim e variantes. As famílias `start → loop → end` também têm **Reproduzir tudo**, que junta as etapas em uma única apresentação sem apagar os clips separados.

`data/animation-bindings.json` liga movimento, Q, W, E e R aos grupos ou clips provisórios. Um `clip` específico é usado quando o grupo reúne animações independentes; assim, a skill não toca várias ações sem relação.

Um binding de skill aceita três formas: `group` (família start/loop/end), `clip` (um clip) ou `sequence` (lista de clips encadeados, usada no W e no R-combo). `status: "preview"` marca um candidato a avaliar: o modal da skill mostra o rationale, as etapas da sequência e botões de reproduzir, incluindo `alternatives` para comparar. `status: "mapped"` é uma animação já decidida pelo design.

Os demais personagens usam os clips de `assets/animations/<arquivo>.json`, agrupados por categoria.

## Verificação

Com o servidor no ar (`./start.sh`, porta 8088), rode na raiz do repositório:

```bash
node moba-switch-check.cjs
```

O teste confere: carregamento do Spider-Man, **Reproduzir tudo** (sequência com duração > 0), troca para o Iron Man com estado de *loading* imediato na biblioteca (sem listar animações do personagem anterior) e uma corrida de cliques rápidos Spider-Man → Iron Man. Deve terminar sem erros de console.

O JSON de animações (~8 MB por personagem) baixa em paralelo com o GLB; a biblioteca só é preenchida quando o modelo do personagem selecionado termina de carregar.

## Modo Jogar

O botão **Jogar** no topo abre uma arena circular de treino (`play.js`), com um dummy NPC (Soldado Latveriano) para bater. Ainda **sem valores de dano**: o foco é mecânica e sensação.

Controles (estilo League of Legends):

- **Botão direito** no chão: mover. No dummy: atacar (auto-ataque ao entrar no alcance).
- **Q (segurar)**: Estilingue Aranha. A área de alcance expande conforme a carga; soltar projeta o salto.
- **W**: chute que reposiciona atrás do alvo e o empurra.
- **E**: teia frontal. Um retângulo mostra o alcance do projétil; acertar prende o dummy.
- **R**: combo da Luva de Teia (`fusion_grab_rodeo`). **Shift+R**: casulo defensivo (placeholder).
- **S**: parar. **Roda do mouse**: zoom. **Sair**: volta ao lab.

A simulação roda em passo fixo (60 Hz) separado do render. Os telegraphs são meshes reutilizáveis. As animações e velocidades de cada skill vêm de `data/animation-bindings.json` (mesma fonte do lab), então editar o binding reflete no modo Jogar.
