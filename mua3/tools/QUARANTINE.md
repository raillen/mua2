# Quarentena — MUA3_Tools

- Repositório: `https://github.com/ak2yny/MUA3_Tools`
- Commit auditado: `5b17a818244b4c9ca73824a3f5e8d8d7afdef904`
- Licença: GPL-3.0
- Escopo: parsers `MUA3_ZL`, `MUA3_BIN`, `MUA3_G1`, `MUA3_G1T`, `lib_gust`, `lib_g1m`, `lib_g1t`, `lib_g2a`, `lib_oid`.

## Auditoria estática

- 42 arquivos Python foram parseados com `ast.parse`.
- Nenhum import de rede foi encontrado nos parsers usados.
- `subprocess` aparece apenas em áudio/ferramentas legadas fora do caminho de modelo/textura.
- Nenhum `eval`, `exec`, `pickle`, `marshal` ou `ctypes` foi encontrado.
- Não há workflows, Makefile ou manifestos de dependência executáveis no repositório clonado.
- Binários `.exe`/`.dll` existem em `build_backup`, mas não serão executados.

## Decisão

O usuário autorizou execução direta dos parsers auditados. A execução será limitada aos módulos de formato e às pastas do jogo/`mua3`.

## Limitações observadas

- O CLI atual não decodifica G1A/G2A; o parser legado Noesis é a referência.
- O exportador G1M é parcial e usa estado global.
- O parser G1T extrai DDS, mas o repack tem erros conhecidos.
- Não há decoder de partículas G1FX.
- `MUA3_BIN` importa um módulo de áudio com problemas estáticos, mas esse caminho não é usado pelo nosso extrator próprio.
