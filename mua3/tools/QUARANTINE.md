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

## Patches locais (não versionados; `_work/` é ignorado pelo Git)

Correções aplicadas na cópia local de `CLI/lib/lib_g1t.py` para os assets
reais. Se o vendor for reclonado, reaplicar:

1. `to_dds`: o campo `dxgiFormat` é gravado como inteiro (`int/getattr` com
   fallback), inclusive no ramo sRGB — o upstream mistura enum e sentinela
   `-2` e quebrava com `AttributeError`/`struct.error`.
2. `g1t_to_dds`: texturas G1T v1600 empilham frames animados da mesma
   textura (razões exatas 4 no Panther e 5 no Sandman/Ultimo; varredura dos
   732 G1T de modelo do RomFS: razões só 1/4/5, nenhum outro problema);
   exportar só o primeiro frame (atlas base, validado visualmente) em vez
   de descartar a textura como cubemap inválido. Razão 6 continua cubemap.
