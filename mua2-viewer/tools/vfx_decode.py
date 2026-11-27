#!/usr/bin/env python3
"""MUA2 VFX IGZ decoder: parses Alchemy v6 CFxTemplate and CFxPrimitiveTemplate structures."""
import gzip
import json
import math
import os
import struct

IGZ_MAGIC = 0x49475A01
V6_INNER_HDR_SIZE = 28  # 0x1C
# Generated data, 56 MB of JSON that gzips to ~1.9 MB. Tracked compressed so
# the repo and clones stay small; gzip is deterministic enough that a re-export
# with no decoder change produces a byte-identical file.
CATALOG_FILENAME = 'effects.json.gz'

TAG_MAP = {
    0: 'TMET', 1: 'TSTR', 2: 'EXNM', 4: 'RSTT',
    5: 'RVTB', 6: 'ROFS', 7: 'REXT', 8: 'ROOT',
    9: 'ONAM', 11: 'EXID', 12: 'RHND', 13: 'MTSZ',
    14: 'NSPC', 16: 'RPID',
}

PRIM_TYPES = {
    0: 'FXPRIM_TYPE_NONE',
    1: 'FXPRIM_TYPE_EMPTY',
    2: 'FXPRIM_TYPE_PARTICLE_CLOUD',
    3: 'FXPRIM_TYPE_SPRITE',
    4: 'FXPRIM_TYPE_FLARE',
    5: 'FXPRIM_TYPE_WEATHERFX',
    6: 'FXPRIM_TYPE_ORIENTED_SPRITE',
    7: 'FXPRIM_TYPE_SPARK',
    8: 'FXPRIM_TYPE_LINE',
    9: 'FXPRIM_TYPE_LIGHTNING',
    10: 'FXPRIM_TYPE_CYLINDER',
    11: 'FXPRIM_TYPE_MODEL',
    12: 'FXPRIM_TYPE_HAVOKMODEL',
    13: 'FXPRIM_TYPE_HAVOKFORCE',
    14: 'FXPRIM_TYPE_ENTITY',
    15: 'FXPRIM_TYPE_LIGHT',
    16: 'FXPRIM_TYPE_SCREENFLASH',
    17: 'FXPRIM_TYPE_CAMERA_SHAKE',
    18: 'FXPRIM_TYPE_TRAIL',
    19: 'FXPRIM_TYPE_BEZIER',
    20: 'FXPRIM_TYPE_TEXT',
    21: 'FXPRIM_TYPE_SOUND',
    22: 'FXPRIM_TYPE_HAVOK_SPRITE',
    23: 'FXPRIM_TYPE_HDR',
    24: 'FXPRIM_TYPE_SCREEN_SPRITE',
    25: 'FXPRIM_TYPE_PARENT_RENDER',
    26: 'FXPRIM_TYPE_POST_PROCESS',
}

def decode_nibbles(data, offset, count, add_one=True):
    """Decode Alchemy delta-nibble stream into offset list."""
    res = []
    p = offset
    val = 0
    shift = 0
    data_len = len(data)
    while len(res) < count and p < data_len:
        b = data[p]
        p += 1
        for i in range(2):
            n = (b >> (i * 4)) & 0xF
            val |= ((n & 7) << shift)
            shift += 3
            if not (n & 8):
                last = res[-1] if res else 0
                res.append(last + (val + 1) * 4 if add_one else last + val * 4)
                if len(res) >= count:
                    break
                val = 0
                shift = 0
    return res

def _parse_strings(data, start, end, count):
    """Parse counted, null-terminated ASCII strings, preserving empty entries."""
    res = []
    p = start
    for _ in range(count):
        if p >= end:
            break
        try:
            np = data.index(0, p, end)
        except ValueError:
            np = end
        res.append(data[p:np].decode('ascii', errors='replace'))
        p = np + 1
    return res

def parse_igz_v6(data):
    """Parse raw bytes of an IGZ v6 file into fixup tables and chunk geometry."""
    if len(data) < 16:
        return None
    magic, ver, plat = struct.unpack_from('<3I', data, 0)
    if magic != IGZ_MAGIC:
        return None

    pos = 16
    chunks = []
    data_len = len(data)
    while pos + 16 <= data_len:
        off, size, align, ident = struct.unpack_from('<4I', data, pos)
        if off == 0:
            break
        chunks.append((off, size, align, ident))
        pos += 16

    if not chunks:
        return None

    sec0_off = chunks[0][0]
    if sec0_off + 20 > data_len:
        return None

    inner_magic, _, _, _, num_blocks = struct.unpack_from('<5I', data, sec0_off)
    if inner_magic != IGZ_MAGIC:
        return None

    pos = sec0_off + V6_INNER_HDR_SIZE
    blocks = {}
    for _ in range(num_blocks):
        if pos + 24 > data_len:
            break
        tag, u1, u2, count, total_sz, hdr_sz = struct.unpack_from('<6I', data, pos)
        name = TAG_MAP.get(tag, f'UNK_{tag}')
        blocks[name] = (count, pos + hdr_sz, pos + total_sz)
        pos += total_sz

    tstr = _parse_strings(data, blocks['TSTR'][1], blocks['TSTR'][2], blocks['TSTR'][0]) if 'TSTR' in blocks else []
    tmet = _parse_strings(data, blocks['TMET'][1], blocks['TMET'][2], blocks['TMET'][0]) if 'TMET' in blocks else []
    mtsz = []
    if 'MTSZ' in blocks:
        start, count = blocks['MTSZ'][1], blocks['MTSZ'][0]
        mtsz = [struct.unpack_from('<I', data, start + i * 4)[0] for i in range(count)]

    def get_global_offset(enc):
        if enc <= 0x7FFFFFF:
            return chunks[1][0] + enc
        idx = (enc >> 0x1B) + 1
        return chunks[idx][0] + (enc & 0x7FFFFFF) if idx < len(chunks) else enc

    rvtb = [get_global_offset(o) for o in decode_nibbles(data, blocks['RVTB'][1], blocks['RVTB'][0])] if 'RVTB' in blocks else []
    rofs = [get_global_offset(o) for o in decode_nibbles(data, blocks['ROFS'][1], blocks['ROFS'][0])] if 'ROFS' in blocks else []
    rstt = [get_global_offset(o) for o in decode_nibbles(data, blocks['RSTT'][1], blocks['RSTT'][0])] if 'RSTT' in blocks else []

    return {
        'version': ver,
        'platform': plat,
        'chunks': chunks,
        'tstr': tstr,
        'tmet': tmet,
        'mtsz': mtsz,
        'rvtb': rvtb,
        'rofs': rofs,
        'rstt': rstt,
        'get_global_offset': get_global_offset,
    }

RQ_EXTRA_SPECS = [
    ('rqOffset', 112, None),
    ('rqRotation', 144, None),
    ('rqRotationRadius', 176, None),
    ('rqChaos', 208, None),
    ('rqAttenuation', 240, None),
    ('rqStartArc', 272, None),
    ('rqEndArc', 304, None),
    ('rqSize2', 336, None),
    ('rqUVScroll', 368, None),
    ('rqUVScale', 400, (0.0, 0.0, 1.0, -10000.0, 10000.0, 0.0, 0.0, 0.0)),
    ('lightIntensity', 432, (0.0, 0.0, 2.0, -10000.0, 10000.0, 0.0, 0.0, 0.0)),
]

RV_SPECS = [
    ('rvOrigin', 464),
    ('rvVelocity', 488),
    ('rvAcceleration', 512),
    ('rvRotationAxis', 536),
    ('rvOrientAxis', 560),
    ('rvOrigin2', 584),
    ('rvVelocity2', 608),
    ('rvAcceleration2', 632),
    ('rvTransformRotation', 656),
    ('rvStartVec', 680),
    ('rvEndVec', 704),
    ('havokAngularVelocity', 728),
]

RF_SPECS = [
    ('delay', 752),
    ('count', 760),
    ('life', 768),
    ('drag', 776),
    ('gravity', 784),
    ('radius', 792),
    ('radius2', 800),
    ('height', 808),
    ('drag2', 816),
    ('gravity2', 824),
    ('particleTravelTime', 832),
    ('particleSpawnTime', 840),
]

RENDER_BOOL_SPECS = [
    ('animatedFrameEnable', 1254, 0),
    ('show', 1255, 1),
    ('actOnCollision', 1256, 0),
    ('removeOnCollision', 1257, 0),
    ('actOnTime', 1258, 0),
    ('havokForceDebug', 1259, 0),
    ('depthTest', 1260, 1),
    ('shadowCaster', 1261, 1),
    ('softParticle', 1262, 1),
    ('forceBloom', 1263, 0),
    ('completeBoltage', 1264, 0),
    ('inheritAnimation', 1265, 0),
    ('inheritModel', 1266, 0),
    ('blendUsingDepth', 1267, 0),
    ('removeHavokModelOnDeath', 1268, 0),
    ('soundShouldFade', 1269, 1),
    ('flareCollidesWithParent', 1270, 1),
    ('useSize2', 1271, 0),
    ('overrideOrientation', 1272, 0),
    ('edgeGlowState', 1273, 0),
]

HAVOK_SHAPES = {0: 'Box', 1: 'Capsule', 2: 'Sphere', 3: 'List', 4: 'Undefined'}
HAVOK_FORCE_DIRS = {0: 'Attract', 1: 'Repel', 2: 'Directional', 3: 'FrontFacing'}
HAVOK_FORCE_TYPES = {0: 'Force', 1: 'Impulse', 2: 'Damage'}
PARENT_ALPHA_TYPES = {0: 'None', 1: 'Source', 2: 'Add', 3: 'Subtract'}


def _r4(val):
    f = float(val)
    return round(f, 4) if math.isfinite(f) else 0.0


def _decode_parent_render(data, obj):
    g = obj['g']
    if g + 148 > len(data):
        return None
    sh = [_r4(x) for x in struct.unpack_from('<27f', data, g + 16)]
    alpha_type = struct.unpack_from('<i', data, g + 124)[0]
    sh_int, scene_key, bloom_cut = struct.unpack_from('<3f', data, g + 128)
    flags = data[g + 140:g + 146]
    out = {
        'alphaType': PARENT_ALPHA_TYPES.get(alpha_type, str(alpha_type)),
        'shIntensity': _r4(sh_int),
        'sceneKey': _r4(scene_key),
        'bloomCutoff': _r4(bloom_cut),
        'useFullBright': bool(flags[0]),
        'useTint': bool(flags[1]),
        'useDrawSolid': bool(flags[2]),
        'useSphericalHarmonics': bool(flags[3]),
        'useHDR': bool(flags[4]),
        'useParentAlpha': bool(flags[5]),
    }
    if any(abs(v) > 1e-6 for v in sh):
        out['sphericalHarmonics'] = sh
    return out


def _decode_anim_data_list(data, objs, rofs_global, obj):
    g = obj['g']
    if g + 40 > len(data):
        return None
    count = struct.unpack_from('<I', data, g + 16)[0]
    arr_off = obj['rofs'].get(32, 0)
    if not count or not arr_off:
        return None
    entries = []
    for i in range(count):
        item_g = rofs_global.get(arr_off + i * 8, 0)
        item = objs.get(item_g)
        if not item or item['type'] != 'CFxMeshPrimitiveAnimationData' or item_g + 64 > len(data):
            continue
        name = item['rstt'].get(16, '')
        speed, start_t, start_pct, pct_play, loop_t = struct.unpack_from('<5f', data, item_g + 24)
        num_loops = struct.unpack_from('<i', data, item_g + 44)[0]
        bflags = data[item_g + 48:item_g + 54]
        bmode = struct.unpack_from('<i', data, item_g + 56)[0]
        btime = struct.unpack_from('<f', data, item_g + 60)[0]
        entries.append({
            'name': name,
            'speed': _r4(speed),
            'startTime': _r4(start_t),
            'startPercent': _r4(start_pct),
            'percentToPlay': _r4(pct_play),
            'loopTime': _r4(loop_t),
            'numLoops': num_loops,
            'lockTranslation': bool(bflags[0]),
            'loopByCount': bool(bflags[1]),
            'loopByTime': bool(bflags[2]),
            'loopReverse': bool(bflags[3]),
            'syncToEffectLifetime': bool(bflags[4]),
            'blend': bool(bflags[5]),
            'blendMode': bmode,
            'blendTime': _r4(btime),
        })
    return entries or None


def _decode_rigid_body(data, obj):
    g = obj['g']
    if g + 96 > len(data):
        return None
    shape = struct.unpack_from('<i', data, g + 16)[0]
    bmin = [_r4(x) for x in struct.unpack_from('<3f', data, g + 48)]
    bmax = [_r4(x) for x in struct.unpack_from('<3f', data, g + 60)]
    mass, rest, max_vel, damp = struct.unpack_from('<4f', data, g + 72)
    phantom = struct.unpack_from('<f', data, g + 88)[0]
    return {
        'shape': HAVOK_SHAPES.get(shape, str(shape)),
        'boundsMin': bmin,
        'boundsMax': bmax,
        'mass': _r4(mass),
        'restitution': _r4(rest),
        'maxLinearVelocity': _r4(max_vel),
        'linearDamping': _r4(damp),
        'phantomCollision': _r4(phantom),
    }


def _decode_havok_force(data, obj):
    g = obj['g']
    if g + 88 > len(data):
        return None
    direction, force_type = struct.unpack_from('<2i', data, g + 16)
    mag = struct.unpack_from('<f', data, g + 24)[0]
    cflags = struct.unpack_from('<I', data, g + 28)[0]
    params = [_r4(x) for x in struct.unpack_from('<7f', data, g + 40)]
    pers, max_obj, var = struct.unpack_from('<fif', data, g + 72)
    return {
        'direction': HAVOK_FORCE_DIRS.get(direction, str(direction)),
        'forceType': HAVOK_FORCE_TYPES.get(force_type, str(force_type)),
        'magnitude': _r4(mag),
        'collisionFlags': f'0x{cflags:08x}',
        'params': params,
        'persistenceTime': _r4(pers),
        'maxObjects': max_obj,
        'variation': _r4(var),
    }


def decode_effect_data(data, filepath=''):
    """Decode an effect file into contract-compliant definition and metadata."""
    parsed = parse_igz_v6(data)
    if not parsed:
        return None, 'error', ['invalid_igz_or_corrupt_header'], []

    tstr = parsed['tstr']
    tmet = parsed['tmet']
    mtsz = parsed['mtsz']
    rvtb = parsed['rvtb']
    rofs = parsed['rofs']
    rstt = parsed['rstt']
    get_g = parsed['get_global_offset']
    data_len = len(data)

    # Collect all texture-like strings declared in TSTR
    all_textures = []
    seen_tex = set()
    for s in tstr:
        norm = s.replace('\\', '/').strip()
        if norm.lower().endswith(('.tga', '.dds')) and norm not in seen_tex:
            seen_tex.add(norm)
            all_textures.append(norm)

    # Map global objects
    objs = {}
    for g in rvtb:
        if g + 4 > data_len:
            continue
        t_idx = struct.unpack_from('<I', data, g)[0]
        if t_idx < len(tmet):
            t_name = tmet[t_idx]
            t_sz = mtsz[t_idx] if t_idx < len(mtsz) else 0
            objs[g] = {'type': t_name, 'size': t_sz, 'g': g, 'rofs': {}, 'rstt': {}}

    rofs_global = {}
    for r in rofs:
        if r + 4 > data_len:
            continue
        target_enc = struct.unpack_from('<I', data, r)[0]
        target_g = get_g(target_enc) if target_enc != 0 else 0
        rofs_global[r] = target_g
        for g, obj in objs.items():
            if g <= r < g + obj['size']:
                obj['rofs'][r - g] = target_g
                break

    for r in rstt:
        if r + 4 > data_len:
            continue
        s_idx = struct.unpack_from('<I', data, r)[0]
        if s_idx >= len(tstr):
            continue
        for g, obj in objs.items():
            if g <= r < g + obj['size']:
                obj['rstt'][r - g] = tstr[s_idx]
                break

    templates = [o for o in objs.values() if o['type'] == 'CFxTemplate']
    primitives_by_g = {o['g']: o for o in objs.values() if o['type'] == 'CFxPrimitiveTemplate'}

    if not templates and not primitives_by_g:
        # ponytail: metadata-only status preserves all strings without inventing mock primitive trees
        return {'strings': tstr}, 'metadata-only', [], all_textures

    unsupported = []
    decoded_templates = []
    ordered_prims = []
    seen_prims = set()

    for t in templates:
        g = t['g']
        lt, rlt, pl, pid = struct.unpack_from('<ffii', data, g + 32)
        fn = t['rstt'].get(16, '')
        first_prim = t['rofs'].get(24, 0)
        decoded_templates.append({
            'fileName': fn,
            'loopTime': _r4(lt),
            'randLoopTime': _r4(rlt),
            'persistLoop': pl,
            'poolID': pid,
            'firstPrimitiveOffset': first_prim,
        })
        cur = first_prim
        while cur and cur in primitives_by_g and cur not in seen_prims:
            seen_prims.add(cur)
            prim_obj = primitives_by_g[cur]
            ordered_prims.append(prim_obj)
            cur = prim_obj['rofs'].get(928, 0)

    for g, prim_obj in primitives_by_g.items():
        if g not in seen_prims:
            ordered_prims.append(prim_obj)

    decoded_prims = []
    for p in ordered_prims:
        g = p['g']
        if g + 1312 > data_len:
            unsupported.append(f'truncated_primitive_at_0x{g:X}')
            continue

        ptype = struct.unpack_from('<i', data, g + 920)[0]
        type_name = PRIM_TYPES.get(ptype)
        if type_name is None:
            type_name = f'FXPRIM_TYPE_UNKNOWN_{ptype}'
            unsupported.append(f'unknown_primitive_type_{ptype}')

        # 14 CRangedQuadraticMetaField (+16..+463)
        rq_size_8 = [_r4(x) for x in struct.unpack_from('<8f', data, g + 16)]
        rq_alpha_8 = [_r4(x) for x in struct.unpack_from('<8f', data, g + 48)]
        rq_length_8 = [_r4(x) for x in struct.unpack_from('<8f', data, g + 80)]
        rq_size = rq_size_8[:5]
        rq_alpha = rq_alpha_8[:5]
        rq_length = rq_length_8[:5]

        extra_fields = {}
        if any(abs(v) > 1e-6 for v in rq_size_8[5:]):
            extra_fields['rqSizeVar'] = rq_size_8[5:]
        if any(abs(v) > 1e-6 for v in rq_alpha_8[5:]):
            extra_fields['rqAlphaVar'] = rq_alpha_8[5:]
        if any(abs(v) > 1e-6 for v in rq_length_8[5:]):
            extra_fields['rqLengthVar'] = rq_length_8[5:]

        for rq_name, rq_off, rq_default in RQ_EXTRA_SPECS:
            vals = [_r4(x) for x in struct.unpack_from('<8f', data, g + rq_off)]
            if rq_default is not None:
                if any(abs(vals[idx] - rq_default[idx]) > 1e-5 for idx in range(8)):
                    extra_fields[rq_name] = vals
            elif any(abs(v) > 1e-6 for v in vals[:3]) or any(abs(v) > 1e-6 for v in vals[5:]):
                extra_fields[rq_name] = vals

        # 12 CRangedVectorMetaField (+464..+751)
        for rv_name, rv_off in RV_SPECS:
            vals = [_r4(x) for x in struct.unpack_from('<6f', data, g + rv_off)]
            if any(abs(v) > 1e-6 for v in vals):
                extra_fields[rv_name] = vals

        # 15 CRangedFloatMetaField (+752..+871)
        rf_vals = {}
        for rf_name, rf_off in RF_SPECS:
            base_v, var_v = struct.unpack_from('<2f', data, g + rf_off)
            rf_vals[rf_name] = _r4(base_v)
            if abs(var_v) > 1e-6:
                extra_fields[f'{rf_name}Var'] = _r4(var_v)

        sv1, sv1v, sv2, sv2v, sv3, sv3v = struct.unpack_from('<6f', data, g + 848)
        scroll_vel = [_r4(sv1), _r4(sv2), _r4(sv3)]
        if any(abs(v) > 1e-6 for v in (sv1v, sv2v, sv3v)):
            extra_fields['scrollVelocityVar'] = [_r4(sv1v), _r4(sv2v), _r4(sv3v)]

        # Pre-flags tail (+872..+919)
        flare_col_off = struct.unpack_from('<f', data, g + 880)[0]
        playfield = struct.unpack_from('<i', data, g + 884)[0]
        geom_loc = struct.unpack_from('<i', data, g + 896)[0]
        eg_int, eg_min, eg_max = struct.unpack_from('<3f', data, g + 900)
        if abs(flare_col_off) > 1e-6:
            extra_fields['flareCollisionOffset'] = _r4(flare_col_off)
        if playfield != 0:
            extra_fields['playfield'] = playfield
        if geom_loc != 0:
            extra_fields['geometryLocation'] = geom_loc
        if abs(eg_int - 1.0) > 1e-5 or abs(eg_min - 0.25) > 1e-5 or abs(eg_max - 0.75) > 1e-5:
            extra_fields['edgeGlow'] = [_r4(eg_int), _r4(eg_min), _r4(eg_max)]

        # Flags & post-flags (+936..+1027)
        f1, f2, sf = struct.unpack_from('<3I', data, g + 936)
        interval = struct.unpack_from('<f', data, g + 968)[0]
        costume_ovr, platform_ovr = struct.unpack_from('<2I', data, g + 972)
        view_off = struct.unpack_from('<f', data, g + 980)[0]
        c_start1, c_mid1, c_end1, c_start2, c_mid2, c_end2 = struct.unpack_from('<6I', data, g + 984)
        bmode = struct.unpack_from('<i', data, g + 1008)[0]
        life_scale = struct.unpack_from('<f', data, g + 1012)[0]
        shake_speed, shake_scale = struct.unpack_from('<2f', data, g + 1016)
        shake_type = struct.unpack_from('<i', data, g + 1024)[0]

        if abs(interval) > 1e-6:
            extra_fields['interval'] = _r4(interval)
        if costume_ovr:
            extra_fields['costumeOverride'] = costume_ovr
        if platform_ovr:
            extra_fields['platformOverride'] = platform_ovr
        if abs(view_off) > 1e-6:
            extra_fields['viewOffset'] = _r4(view_off)
        if abs(life_scale) > 1e-6:
            extra_fields['particleLifeScale'] = _r4(life_scale)

        time_to_act = struct.unpack_from('<f', data, g + 1048)[0]
        phantom_col_type = struct.unpack_from('<i', data, g + 1052)[0]
        if abs(time_to_act) > 1e-6:
            extra_fields['timeToAct'] = _r4(time_to_act)
        if phantom_col_type != 3:
            extra_fields['phantomCollisionType'] = phantom_col_type

        shader_name = p['rstt'].get(1064) or None
        lut = p['rstt'].get(1136) or None
        pp_fade_in, pp_fade_out = struct.unpack_from('<2f', data, g + 1144)
        pp_prio = struct.unpack_from('<i', data, g + 1152)[0]
        fade_in_rate, fade_out_rate = struct.unpack_from('<2f', data, g + 1156)
        shader_flags = struct.unpack_from('<I', data, g + 1164)[0]
        if abs(pp_fade_in - 0.5) > 1e-5:
            extra_fields['postProcessFadeIn'] = _r4(pp_fade_in)
        if abs(pp_fade_out - 0.5) > 1e-5:
            extra_fields['postProcessFadeOut'] = _r4(pp_fade_out)
        if pp_prio != 1:
            extra_fields['postProcessPriority'] = pp_prio
        if abs(fade_in_rate) > 1e-6:
            extra_fields['fadeInRate'] = _r4(fade_in_rate)
        if abs(fade_out_rate) > 1e-6:
            extra_fields['fadeOutRate'] = _r4(fade_out_rate)
        if shader_flags:
            extra_fields['shaderFlags'] = f'0x{shader_flags:08x}'

        # Shader textures (+1072..+1112) vs primary _modelOrTextureName (+1168)
        slot_texs = {}
        for slot_idx, off in enumerate((1072, 1080, 1088, 1096, 1104, 1112)):
            val = (p['rstt'].get(off) or '').replace('\\', '/').strip()
            if val and val.lower().endswith(('.tga', '.dds')):
                slot_texs[str(slot_idx)] = val

        primary_ref = (p['rstt'].get(1168) or '').replace('\\', '/').strip()
        model_ref = None
        if primary_ref and primary_ref.lower().endswith(('.igb', '.igz')):
            model_ref = primary_ref
        else:
            for off, s in p['rstt'].items():
                if s.lower().endswith(('.igb', '.igz')):
                    model_ref = s.replace('\\', '/')
                    break

        shader_texs = []
        mask_textures = []
        if shader_name == '*UberShader':
            shader_texs = [slot_texs[k] for k in sorted(slot_texs)]
            if primary_ref.lower().endswith(('.tga', '.dds')) and 'fxt_default_d' not in primary_ref.lower():
                if primary_ref not in shader_texs:
                    shader_texs.append(primary_ref)
        else:
            if primary_ref and primary_ref.lower().endswith(('.tga', '.dds')):
                shader_texs.append(primary_ref)
            mask_textures = [slot_texs[k] for k in sorted(slot_texs)]

        other_texs = [
            s.replace('\\', '/')
            for off, s in p['rstt'].items()
            if off not in (1072, 1080, 1088, 1096, 1104, 1112, 1136, 1168, 1184, 1192, 1200, 1208)
            and s.lower().endswith(('.tga', '.dds'))
        ]

        entity_def = struct.unpack_from('<Q', data, g + 1176)[0]
        if entity_def:
            extra_fields['entityDef'] = f'0x{entity_def:016x}'

        sound_bank = None
        sound_name = None
        if ptype == 21:  # FXPRIM_TYPE_SOUND
            sb = p['rstt'].get(1184)
            sn = p['rstt'].get(1192)
            sn2 = p['rstt'].get(1200)
            sn3 = p['rstt'].get(1208)
            sound_bank = sb.replace('\\', '/') if sb else None
            sound_name = sn.replace('\\', '/') if sn else None
            extra_sounds = [s.replace('\\', '/') for s in (sn2, sn3) if s]
            if extra_sounds:
                extra_fields['soundVariants'] = extra_sounds

        decal_up, decal_down = struct.unpack_from('<2f', data, g + 1224)
        if abs(decal_up - 10.0) > 1e-5 or abs(decal_down - 80.0) > 1e-5:
            extra_fields['decalTraceOffsets'] = [_r4(decal_up), _r4(decal_down)]

        light_style = struct.unpack_from('<i', data, g + 1236)[0]
        ls_off, ls_on, ls_rand = struct.unpack_from('<3f', data, g + 1240)
        if light_style or abs(ls_off) > 1e-6 or abs(ls_on) > 1e-6 or abs(ls_rand) > 1e-6:
            extra_fields['lightStyle'] = {
                'style': light_style,
                'off': _r4(ls_off),
                'on': _r4(ls_on),
                'random': _r4(ls_rand),
            }

        num_segments = struct.unpack_from('<H', data, g + 1252)[0]
        if num_segments:
            extra_fields['numSegments'] = num_segments

        render_flags = {}
        for bname, boff, bdef in RENDER_BOOL_SPECS:
            val = 1 if data[g + boff] else 0
            if val != bdef:
                render_flags[bname] = bool(val)
        if render_flags:
            extra_fields['renderFlags'] = render_flags

        aw, ah, sf0, sf1, sp0, sp1, play_mode, play_dir = struct.unpack_from('<IIffffII', data, g + 1276)
        if data[g + 1254] or aw or ah:
            extra_fields['animatedFrame'] = {
                'enabled': bool(data[g + 1254]),
                'width': aw,
                'height': ah,
                'startFrame': _r4(sf0),
                'startFrameVar': _r4(sf1),
                'speed': _r4(sp0),
                'speedVar': _r4(sp1),
                'playMode': play_mode,
                'playDirection': play_dir,
            }

        # Child effect triggers (+952 _deathFx, +960 _intervalFx)
        child_effects = []
        death_fx = (p['rstt'].get(952) or '').replace('\\', '/').strip() or None
        interval_fx = (p['rstt'].get(960) or '').replace('\\', '/').strip() or None
        for ref in (death_fx, interval_fx):
            if ref and ref not in child_effects:
                child_effects.append(ref)
        if death_fx:
            extra_fields['deathFx'] = death_fx
        if interval_fx:
            extra_fields['intervalFx'] = interval_fx

        anim_db = (p['rstt'].get(1032) or '').replace('\\', '/').strip() or None
        parent_render_off = p['rofs'].get(872, 0)
        anim_data_off = p['rofs'].get(1040, 0)
        rb_off = p['rofs'].get(1120, 0)
        force_off = p['rofs'].get(1128, 0)

        havok = {}
        if rb_off:
            havok['rigidBodyOffset'] = rb_off
            if rb_off in objs and objs[rb_off]['type'] == 'CHavokRigidBodyInfo':
                rb = _decode_rigid_body(data, objs[rb_off])
                if rb:
                    havok['rigidBody'] = rb
        if force_off:
            havok['forceOffset'] = force_off
            if force_off in objs and objs[force_off]['type'] == 'CHavokForceInfo':
                hf = _decode_havok_force(data, objs[force_off])
                if hf:
                    havok['force'] = hf

        tail = {}
        if parent_render_off:
            tail['parentRenderOffset'] = parent_render_off
            if parent_render_off in objs and objs[parent_render_off]['type'] == 'CFxParentRender':
                pr = _decode_parent_render(data, objs[parent_render_off])
                if pr:
                    tail['parentRender'] = pr
        if child_effects:
            tail['childEffects'] = child_effects
        if anim_db:
            tail['animationDatabase'] = anim_db
        if anim_data_off:
            tail['animationDataOffset'] = anim_data_off
            if anim_data_off in objs and objs[anim_data_off]['type'] == 'CFxMeshPrimitiveAnimationDataList':
                anims = _decode_anim_data_list(data, objs, rofs_global, objs[anim_data_off])
                if anims:
                    tail['animations'] = anims
        if slot_texs:
            tail['shaderTextureSlots'] = slot_texs
        if mask_textures:
            tail['maskTextures'] = mask_textures
        if havok:
            tail['havok'] = havok

        for tex in list(slot_texs.values()) + shader_texs + other_texs:
            if tex not in seen_tex:
                seen_tex.add(tex)
                all_textures.append(tex)

        decoded_prims.append({
            'type': ptype,
            'typeName': type_name,
            **rf_vals,
            'scrollVelocity': scroll_vel,
            'flags': {
                'primitive': f'0x{f1:08x}',
                'primitive2': f'0x{f2:08x}',
                'spawn': f'0x{sf:08x}',
            },
            'colors': {
                'start1': f'0x{c_start1:08x}', 'mid1': f'0x{c_mid1:08x}', 'end1': f'0x{c_end1:08x}',
                'start2': f'0x{c_start2:08x}', 'mid2': f'0x{c_mid2:08x}', 'end2': f'0x{c_end2:08x}',
            },
            'rqSize': rq_size,
            'rqAlpha': rq_alpha,
            'rqLength': rq_length,
            'shakeSpeed': _r4(shake_speed),
            'shakeScale': _r4(shake_scale),
            'shakeType': shake_type,
            'shaderName': shader_name,
            'soundBank': sound_bank,
            'soundName': sound_name,
            'blendMode': bmode,
            'lut': lut,
            'shaderTextures': shader_texs,
            'otherTextures': other_texs,
            'modelRef': model_ref,
            'nextPrimitiveOffset': p['rofs'].get(928, 0),
            **extra_fields,
            **tail,
        })

    definition = {
        'templates': decoded_templates,
        'primitives': decoded_prims,
    }

    status = 'decoded' if decoded_templates and decoded_prims else 'partial'
    return definition, status, unsupported, all_textures

def decode_effect_file(path):
    """Convenience helper reading filepath and decoding."""
    with open(path, 'rb') as f:
        return decode_effect_data(f.read(), filepath=path)


def load_effects_catalog(path):
    """Read a catalog, gzipped (the tracked artifact) or plain JSON (curated)."""
    with open(path, 'rb') as f:
        raw = f.read()
    if raw[:2] == b'\x1f\x8b':
        raw = gzip.decompress(raw)
    return json.loads(raw.decode('utf-8'))


def write_effects_catalog(path, catalog):
    """Write the effects catalog compressed, minified, with a fixed mtime so a
    re-export that changed nothing is byte-identical."""
    payload = json.dumps(catalog, separators=(',', ':'), allow_nan=False).encode('utf-8')
    with open(path, 'wb') as raw:
        with gzip.GzipFile(filename='', mode='wb', fileobj=raw, mtime=0) as gz:
            gz.write(payload)
    return len(payload)

if __name__ == '__main__':
    import sys
    target = sys.argv[1] if len(sys.argv) > 1 else '_work/igz_effects/char/spiderman/spiderman_blocking.igz'
    defn, stat, unsup, texs = decode_effect_file(target)
    print(f'File: {target}')
    print(f'Status: {stat}, Unsupported: {unsup}')
    print(f'Textures ({len(texs)}): {texs}')
    if defn and 'templates' in defn:
        print(f'Templates: {len(defn["templates"])}, Primitives: {len(defn["primitives"])}')
