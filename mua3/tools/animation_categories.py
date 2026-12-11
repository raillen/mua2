#!/usr/bin/env python3
"""Categorias semânticas dos clips do Spider-Man (MUA3).

Classificação visual feita com folhas de contato de `render_poses.py`
(3 frames por clip: início, meio e fim). As chaves são os sufixos
numéricos dos clips (`0019_SPIDY_mot__XXXX`); os nomes dos clips no
catálogo continuam sendo os IDs originais.
"""

from __future__ import annotations

# sufixo -> (categoria, rótulo)
ANIMATION_CATEGORIES: dict[str, tuple[str, str]] = {
    "0000": ("idle", "Idle agachado"),
    "0002": ("corrida", "Corrida (transição)"),
    "0003": ("corrida", "Corrida"),
    "0004": ("corrida", "Corrida com salto"),
    "0010": ("idle", "Idle de teia"),
    "0011": ("idle", "Idle de teia 2"),
    "0012": ("idle", "Idle de teia 3"),
    "0013": ("idle", "Idle de teia 4"),
    "0020": ("salto", "Salto"),
    "0021": ("salto", "Pose aérea"),
    "0022": ("salto", "Salto mortal"),
    "0023": ("balanco", "Balanço de teia"),
    "0024": ("balanco", "Balanço de teia 2"),
    "0025": ("salto", "Queda e pouso"),
    "0026": ("salto", "Queda e pouso 2"),
    "0027": ("balanco", "Balanço de teia 3"),
    "0040": ("ataque", "Ataque curto"),
    "0041": ("idle", "Guarda agachado"),
    "0042": ("ataque", "Ataque agachado"),
    "0050": ("idle", "Guarda agachado 2"),
    "0060": ("ataque", "Chute baixo"),
    "0061": ("ataque", "Avanço com ataque"),
    "0090": ("salto", "Giro aéreo"),
    "0091": ("salto", "Mergulho e pouso"),
    "0100": ("levantar", "Levantando (queda)"),
    "0101": ("levantar", "Levantando (queda 2)"),
    "0110": ("dano", "Reação a dano"),
    "0111": ("dano", "Ajoelhado"),
    "0112": ("levantar", "Levantando ajoelhado"),
    "0113": ("levantar", "Levantando do chão"),
    "0114": ("levantar", "Levantando do chão 2"),
    "0400": ("combo", "Combo de ataque"),
    "0401": ("combo", "Combo longo"),
    "0412": ("idle", "Idle herói"),
    "0414": ("ataque", "Ataque com giro"),
    "0415": ("pose", "Pose de herói"),
    "0416": ("ataque", "Ataque"),
    "0500": ("ataque", "Ataque com giro 2"),
    "0501": ("combo", "Combo de socos"),
    "0502": ("combo", "Combo"),
    "0503": ("ataque", "Arremesso/queda"),
    "0504": ("combo", "Combo acrobático"),
    "0520": ("ataque", "Ataque aéreo"),
    "0570": ("salto", "Salto 2"),
    "0571": ("salto", "Salto com ataque"),
    "0572": ("salto", "Salto 3"),
    "0580": ("salto", "Mergulho"),
    "0581": ("referencia", "T-Pose de referência"),
    "0582": ("salto", "Queda e pouso 3"),
    "0600": ("ataque", "Tiro de teia"),
    "0601": ("ataque", "Ataque médio"),
    "0602": ("ataque", "Ataque médio 2"),
    "0610": ("ataque", "Ataque 2"),
    "0611": ("ataque", "Ataque 3"),
    "0620": ("ataque", "Tiro de teia 2"),
    "0630": ("combo", "Combo de chutes"),
    "0640": ("ataque", "Ataque aéreo 2"),
    "0700": ("rastejo", "Rastejo"),
    "0701": ("rastejo", "Rastejo longo"),
    "0950": ("referencia", "Bind (ossos de teia)"),
    "0951": ("referencia", "Bind (ossos de teia 2)"),
    "0952": ("referencia", "Bind (ossos de teia 3)"),
    "0960": ("referencia", "Bind (ossos de teia 4)"),
    "0961": ("referencia", "Bind (ossos de teia 5)"),
    "0962": ("referencia", "Bind (ossos de teia 6)"),
    "0963": ("referencia", "Bind (ossos de teia 7)"),
}


def category_for_clip(clip_name: str) -> tuple[str, str] | None:
    """Categoria/rótulo de um clip pelo sufixo numérico final."""
    suffix = clip_name[-4:]
    if not suffix.isdecimal():
        return None
    return ANIMATION_CATEGORIES.get(suffix)


# Rótulos genéricos por categoria para personagens além do Spider-Man: os
# sufixos têm significado universal no motor (validado visualmente em
# Wolverine/Cyclops: __0003=corrida, __0020=salto, __0412=idle, __0415=pose),
# mas rótulos específicos ("Idle de teia") só valem para o Spider-Man.
GENERIC_CATEGORY_LABELS: dict[str, str] = {
    "idle": "Idle",
    "corrida": "Corrida",
    "salto": "Salto",
    "balanco": "Balanço",
    "ataque": "Ataque",
    "combo": "Combo",
    "dano": "Dano",
    "levantar": "Levantando",
    "pose": "Pose",
    "referencia": "Pose de referência (bind)",
}


def category_for_suffix(suffix: str) -> tuple[str, str] | None:
    """Categoria genérica de um sufixo numérico (qualquer personagem)."""
    if len(suffix) != 4 or not suffix.isdecimal():
        return None
    entry = ANIMATION_CATEGORIES.get(suffix)
    if entry is None:
        return None
    category = entry[0]
    return category, GENERIC_CATEGORY_LABELS.get(category, entry[1])
