# Análise estática — KaikoClanworth1/mua3-native

- Repositório: `https://github.com/KaikoClanworth1/mua3-native`
- Commit analisado: `2a1b5203cb50c643617a96f22b73e738ea521ed0`
- Release consultada: `v0.4.5` (26/11/2026)
- Método: leitura estática de README, documentação e fontes; nenhum build ou executável foi rodado.

## Conclusão

**Não é melhor trocar a extração direta pelo `mua3-native` para obter modelos, animações e VFX.**

O projeto é um **port nativo de Windows** que recompila o código AArch64 do jogo para x64 e implementa os serviços do Switch e a API gráfica NVN em Direct3D 11. Ele não é um exportador de assets.

O próprio README informa que o pacote não contém código, dados ou chaves do jogo. Para usá-lo, ainda são necessários:

- dump base `.nsp` ou `.xci`;
- update 4.0.1;
- `prod.keys`;
- Windows 10/11 x64;
- Visual Studio 2026 com C++, CMake e cerca de 30 GB livres;
- aproximadamente uma hora para recompilar o jogo em 8 threads.

## O que o projeto realmente oferece

### 1. Instalador/extrator de RomFS

`src/tools/nxextract.cpp` chama `loader::InstallGame`, que:

- abre XCI/NSP;
- lê `prod.keys` e `title.keys`;
- descriptografa NCA;
- extrai ExeFS, RomFS, controle e DLC;
- aplica update BKTR quando fornecido.

Isso é uma **alternativa ao hactool**, não um conversor de modelos. O instalador está em C++ Windows e depende de toda a infraestrutura do port.

### 2. Captura de um frame

`docs/bug_capture.md` e `src/gpu/d3d11/frame_capture.cpp` implementam a captura F4. Ela salva:

- `events.jsonl`: draws, dispatches, clears e apresentação;
- `states.bin`: estado gráfico de cada draw;
- `buf/`: vertex buffers, index buffers, constant buffers e memória de compute;
- `tex/`: texturas amostradas em DDS;
- `rt/`: render targets em BMP;
- `shaders/`: programas Maxwell usados no frame;
- screenshot e logs.

Essa captura pode ajudar a **inspecionar um problema visual ou reconstruir uma pose renderizada**, mas não preserva automaticamente:

- hierarquia de ossos e nomes;
- clipes de animação completos;
- UVs, materiais e texturas na semântica original dos modelos;
- definições de emissores, partículas e timelines de VFX;
- relações entre personagem, ação, animação e efeito.

Além disso, a captura é limitada a **um frame**, com teto de 2,5 GB. Para obter todas as animações do Homem-Aranha, seria necessário capturar e reconstruir cada ação separadamente.

### 3. Código de formatos gráficos

`src/gpu/formats.cpp` contém:

- mapeamento de formatos de textura NVN/TIC para DXGI;
- desbloqueio block-linear da Switch;
- cálculo de tamanho de texturas block-linear;
- um decoder ASTC que, no commit analisado, é apenas um placeholder cinza.

Esse código pode servir como **referência técnica** para texturas difíceis, mas não substitui o parser G1T nem resolve G1M/G1A/G1FX.

## Busca por exportadores

A busca estática por `G1M`, `G1A`, `G1T`, `G1FX`, `G2A`, `glTF`, `GLB` e exportação de modelos não encontrou um pipeline próprio do jogo. As únicas menções relevantes são:

- `docs/mods.md`: `ACTION\\MODEL\\*_mdl.bin.ZL_` como arquivos de modelo;
- `docs/mods.md`: `ACTION\\TEXTURE\\*.g1t.ZL_` como texturas;
- código do renderer mencionando skinning e partículas em buffers de compute;
- documentação de bibliotecas de terceiros que menciona loaders glTF, skinning e animação, mas não são exportadores dos assets do MUA3.

## Comparação para este projeto

| Objetivo | `mua3-native` | Extração direta do ROMFS |
|---|---|---|
| Obter o arquivo original do personagem | Não | Sim |
| Exportar modelo G1M | Não | Sim, com parser próprio/auditado |
| Exportar animações G1A/G2A | Não | Sim, com decoder implementado |
| Extrair texturas G1T | Não | Sim |
| Decodificar VFX G1FX | Não | Ainda pendente, mas os arquivos podem ser preservados e catalogados |
| Capturar geometria já renderizada | Sim, um frame por captura | Não |
| Funciona no Linux | Não | Sim |
| Exige chaves do console | Sim | Sim |
| Custo de setup | Alto: Windows, Visual Studio, build do port | Baixo: hactool + parsers locais |

## Recomendação

1. **Continuar com a extração direta do ROMFS.** Ela é mais simples, funciona no Linux e preserva os assets originais.
2. **Usar `mua3-native` apenas como referência**, principalmente para:
   - validar visualmente uma captura;
   - comparar texturas block-linear;
   - investigar VFX renderizados em um frame específico.
3. **Não copiar código do port sem esclarecer a licença.** O repositório analisado não possui um arquivo `LICENSE` na raiz; o README lista licenças de terceiros, mas não define claramente a licença do código próprio.

## Evidências principais

- `README.md`: ausência de código/dados/chaves do jogo e requisitos de Windows/build.
- `docs/building.md`: recompilação estática, instalador e comando de build.
- `src/tools/nxextract.cpp`: instalador CLI de XCI/NSP.
- `src/loader/installer.cpp`: descriptografia e extração de RomFS/ExeFS/DLC.
- `src/loader/formats.cpp`: parser NCA, XCI, HFS0, PFS0, RomFS e BKTR.
- `docs/bug_capture.md`: conteúdo e limites da captura de frame.
- `src/gpu/d3d11/frame_capture.cpp`: gravação de buffers, texturas DDS, render targets e shaders.
- `src/gpu/formats.cpp`: formatos de textura e placeholder ASTC.
