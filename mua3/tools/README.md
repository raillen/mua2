# Ferramentas de extração — MUA3 Switch (Gust / Koei Tecmo)

## 1. XCI → RomFS

```bash
python3 mua3/tools/extract_romfs.py \
  "_work/mua3/base/Marvel Ultimate Alliance 3 - The Black Order (World) (En,Ja,Fr,De,Es,It,Zh,Ko).xci" \
  --keys _work/mua3/keys/prod.keys \
  --nca _work/mua3/secure/c99b4f7ee1a5794e707528d908a2b49b.nca \
  --out _work/mua3/romfs
```

O script extrai a partição segura, escolhe o maior NCA (Program NCA) e extrai a RomFS. Não imprime chaves.

Para copiar somente o NCA bruto, sem descriptografar:

```bash
python3 mua3/tools/extract_secure_nca.py \
  "_work/mua3/base/Marvel Ultimate Alliance 3 - The Black Order (World) (En,Ja,Fr,De,Es,It,Zh,Ko).xci" \
  --out _work/mua3/secure
```

## 2. Spider-Man → inventário

```bash
python3 mua3/tools/unpack_spiderman.py _work/mua3/romfs \
  --out mua3/decompiled/spiderman
```

Saídas:

- `raw/` — todos os arquivos originais selecionados, inclusive os sem parser;
- `unpacked/` — membros G1M/G1T/G1A/G2A/G1FX e texturas;
- `inventory.json` — caminhos, tipos, tamanhos, SHA-256, falhas e assets brutos preservados.

Depois, gere os assets do viewer:

```bash
python3 mua3/tools/build_spiderman.py mua3/decompiled/spiderman/inventory.json
```

Ferramentas de conversão:

- `gust_model.py` — G1M → GLB com esqueleto separado, skins, texturas e escala em metros. Os papéis de textura vêm do `textureType` do G1MM (tipo 2 é máscara especular/metal e **não** emissivo). O rig G1MS é Y-up com origem nos pés; o exportador assa só o deslocamento até o menor Y da malha e as IBM ficam em identidade no bind.
- `gust_animation.py` — G1A/G2A → JSON de animações. Bitstream conferido contra a referência Noesis; no G2A o quaternion axis-angle é absoluto sem conjugação (validado visualmente). O build ainda aceita `--rotation-mode delta|absolute` para comparação.
- `render_poses.py` — rasteriza poses de um clipe em PNG (sem GPU) para revisar animações e comparar convenções de rotação.
- `gust_bones.py` — inspeciona G1MS/OID e resolve nomes de ossos.
- `build_spiderman.py` — monta catálogos, animações compactas/gzip, texturas e thumbnail.

Palavras-chave adicionais:

```bash
python3 mua3/tools/unpack_spiderman.py _work/mua3/romfs \
  --query spiderman --query spider_man --query web
```

## Formatos observados

| Formato | Conteúdo |
|---|---|
| `.bin.ZL_` | container zlib chunked + tabela de offsets |
| `.g1m` | modelo, materiais e esqueleto |
| `.g1t` | arquivo de texturas |
| `.oid` | nomes de ossos |
| `.g1a` / `.g2a` | animações |
| `.g1em` | geometria associada a efeito |
| `.g1fx` | definição de efeito |
| `.gepk` / `.pefc` | pacotes de efeito |

## Proveniência

Os parsers de formato vêm de [ak2yny/MUA3_Tools](https://github.com/ak2yny/MUA3_Tools), GPL-3.0, commit `5b17a818244b4c9ca73824a3f5e8d8d7afdef904`. A auditoria estática e as limitações estão em `QUARANTINE.md`.
