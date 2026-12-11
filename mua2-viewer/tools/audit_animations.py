#!/usr/bin/env python3
"""Auditoria estrutural de todos os JSONs canônicos de animação exportados.

Mede, por clip: NaN/Inf, norma de quaternion, escalas ~0 ou extremas,
magnitudes de posição, tempos não-monotônicos, comprimentos inconsistentes,
tracks vazios e bones animados. Imprime o resumo e os piores ofensores.
"""
from __future__ import annotations

import json
import math
import os
import sys
from pathlib import Path

ANIM_DIR = Path(__file__).resolve().parent.parent / 'assets/animations'


def quat_deviation(values):
    worst = 0.0
    for i in range(0, len(values) - 3, 4):
        n = math.sqrt(values[i] ** 2 + values[i + 1] ** 2 + values[i + 2] ** 2 + values[i + 3] ** 2)
        worst = max(worst, abs(n - 1.0))
    return worst


def main():
    files = sorted(p for p in ANIM_DIR.glob('*.json') if p.name not in ('index.json', 'export_report.json', 'spiderman_groups.json'))
    totals = dict(clips=0, nan_clips=0, quat_bad=0, scale_zero=0, scale_extreme=0,
                  pos_huge=0, times_bad=0, len_mismatch=0, empty_tracks=0, zero_duration=0, dup_names=0)
    offenders = {k: [] for k in ('quat', 'scale', 'pos', 'tracks')}
    bone_counts = []

    for path in files:
        data = json.loads(path.read_text())
        names = [c.get('name') for c in data.get('clips', [])]
        totals['dup_names'] += len(names) - len(set(names))
        for clip in data.get('clips', []):
            totals['clips'] += 1
            label = f"{path.name}:{clip.get('name')}"
            dur = clip.get('duration') or 0
            if dur <= 0:
                totals['zero_duration'] += 1
                offenders['tracks'].append((label, 'duration<=0'))
            times = clip.get('times') or []
            if any(b < a for a, b in zip(times, times[1:])):
                totals['times_bad'] += 1
                offenders['tracks'].append((label, 'times não-monotônico'))
            nan_found = False
            worst_quat = 0.0
            min_scale = None
            max_scale_dev = 0.0
            max_pos = 0.0
            n_tracks = 0
            for tr in clip.get('tracks', []):
                n_tracks += 1
                for key in ('quaternions', 'positions', 'scales'):
                    vals = tr.get(key) or []
                    if any(not math.isfinite(v) for v in vals):
                        nan_found = True
                if tr.get('quaternions'):
                    worst_quat = max(worst_quat, quat_deviation(tr['quaternions']))
                    rt = tr.get('rotTimes') or times
                    if len(tr['quaternions']) != len(rt) * 4:
                        totals['len_mismatch'] += 1
                if tr.get('positions'):
                    pt = tr.get('posTimes') or times
                    if len(tr['positions']) != len(pt) * 3:
                        totals['len_mismatch'] += 1
                    for i in range(0, len(tr['positions']) - 2, 3):
                        mag = math.sqrt(sum(v * v for v in tr['positions'][i:i + 3]))
                        max_pos = max(max_pos, mag)
                if tr.get('scales'):
                    st = tr.get('sclTimes') or times
                    if len(tr['scales']) != len(st) * 3:
                        totals['len_mismatch'] += 1
                    for v in tr['scales']:
                        min_scale = v if min_scale is None else min(min_scale, v)
                        max_scale_dev = max(max_scale_dev, abs(v - 1.0))
                if not (tr.get('quaternions') or tr.get('positions') or tr.get('scales')):
                    totals['empty_tracks'] += 1
            bone_counts.append(n_tracks)
            if nan_found:
                totals['nan_clips'] += 1
                offenders['tracks'].append((label, 'NaN/Inf'))
            if worst_quat > 0.05:
                totals['quat_bad'] += 1
                offenders['quat'].append((round(worst_quat, 3), label))
            if min_scale is not None and min_scale < 0.05:
                totals['scale_zero'] += 1
                offenders['scale'].append((round(min_scale, 4), label))
            elif max_scale_dev > 0.5:
                totals['scale_extreme'] += 1
                offenders['scale'].append((round(max_scale_dev, 3), label + ' (desvio)'))
            if max_pos > 500:
                totals['pos_huge'] += 1
                offenders['pos'].append((round(max_pos, 1), label))

    bone_counts.sort()
    print(f"arquivos: {len(files)}")
    print(f"clips: {totals['clips']} | bones/clip min={bone_counts[0]} mediana={bone_counts[len(bone_counts)//2]} max={bone_counts[-1]}")
    for k, v in totals.items():
        print(f"  {k}: {v}")
    for cat in ('quat', 'scale', 'pos'):
        print(f"--- piores {cat} ---")
        for val, label in sorted(offenders[cat], reverse=True)[:12]:
            print(f"  {val}  {label}")
    print('--- estruturais ---')
    for label, why in offenders['tracks'][:15]:
        print(f"  {why}  {label}")
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
