/**
 * Ciclos início → loop → fim das animações do MUA2.
 *
 * Os clipes Havok exportados são fases separadas de uma mesma ação do jogo
 * (`power_1_start`, `power_1_loop`, `power_1_end`). Este módulo agrupa essas
 * fases por nome, sem inventar relações:
 *
 * - sufixos explícitos `_start` / `_loop` / `_end` definem as fases;
 * - sem `_start` explícito, o clip base (`power_3`) é a fase inicial quando
 *   existem `_loop` e/ou `_end` da mesma base (confirmado no catálogo do
 *   Spider-Man em tools/categorize_spiderman_animations.py);
 * - `_loop_fly`, `_loop_special`, `_loop_idle` etc. são loops variantes de
 *   estado e continuam clips avulsos, selecionáveis separadamente;
 * - `bored_loop_1` (take numerado de loop) é um loop avulso, não uma fase;
 * - `jump_land` é o fim do ciclo `jump` (nenhum personagem tem `jump_end`);
 * - é preciso haver ao menos duas fases para formar um ciclo; fases únicas
 *   (`power_8_start` sozinho) continuam clips avulsos.
 *
 * Módulo puro: sem imports, sem DOM. Usado pelo navegador de animações
 * (sequenciador em main.js) e pelo export da Ready Room (merge em um clip).
 */

const LOOP_TAKE_RE = /^(.+)_loop_\d+$/;
const LOOP_RE = /^(.+?)_loop(?:_([a-z]+))?$/;
const START_RE = /^(.+?)_start$/;
const END_RE = /^(.+?)_end$/;
const LAND_RE = /^(.+?)_land$/;

/**
 * Classifica um clip pelo papel no ciclo.
 * @returns {{base: string, role: 'base'|'start'|'loop'|'end'|'land', variant: string|null, standalone: boolean}}
 */
export function parseClipCycleRole(name) {
  const clipName = String(name || '');
  if (LOOP_TAKE_RE.test(clipName)) {
    return { base: clipName, role: 'loop', variant: null, standalone: true };
  }
  let match = LOOP_RE.exec(clipName);
  if (match) {
    return { base: match[1], role: 'loop', variant: match[2] || null, standalone: false };
  }
  match = START_RE.exec(clipName);
  if (match) return { base: match[1], role: 'start', variant: null, standalone: false };
  match = END_RE.exec(clipName);
  if (match) return { base: match[1], role: 'end', variant: null, standalone: false };
  match = LAND_RE.exec(clipName);
  if (match) return { base: match[1], role: 'land', variant: null, standalone: false };
  return { base: clipName, role: 'base', variant: null, standalone: false };
}

/** Rótulos das fases, na ordem de reprodução. */
export const CYCLE_PHASES = [
  ['start', 'início'],
  ['loop', 'loop'],
  ['end', 'fim'],
];

/**
 * Agrupa nomes de clips em ciclos.
 * @param {Iterable<string>} clipNames
 * @returns {{
 *   cycles: Array<{id: string, start: string|null, loop: string|null, end: string|null,
 *                   loopVariants: string[], parts: string[]}>,
 *   byId: Map<string, object>,
 *   partToCycle: Map<string, string>,
 *   consumed: Set<string>,
 * }}
 */
export function buildAnimationCycles(clipNames) {
  const groups = new Map();
  for (const name of clipNames) {
    if (!name) continue;
    const parsed = parseClipCycleRole(name);
    if (parsed.standalone) continue;
    if (!groups.has(parsed.base)) {
      groups.set(parsed.base, { base: null, start: null, loops: [], end: null, land: null });
    }
    const group = groups.get(parsed.base);
    if (parsed.role === 'base') group.base = name;
    else if (parsed.role === 'start') group.start = name;
    else if (parsed.role === 'loop') group.loops.push({ name, variant: parsed.variant });
    else if (parsed.role === 'end') group.end = name;
    else if (parsed.role === 'land' && !group.land) group.land = name;
  }

  const cycles = [];
  const byId = new Map();
  const partToCycle = new Map();
  const consumed = new Set();

  for (const [base, group] of groups) {
    const plainLoop = group.loops.find((entry) => entry.variant === null)?.name || null;
    const variantLoops = group.loops.filter((entry) => entry.variant !== null).map((entry) => entry.name);
    const primaryLoop = plainLoop || variantLoops[0] || null;
    const extraVariants = plainLoop ? variantLoops : variantLoops.slice(1);
    // `jump_land` só vira fim quando o grupo já tem início ou loop e não há `_end`.
    const end = group.end || (group.land && (group.start || primaryLoop) ? group.land : null);

    let start = group.start;
    if (!start && group.base && (primaryLoop || end)) start = group.base;

    const parts = [start, primaryLoop, end].filter(Boolean);
    if (parts.length < 2) continue;

    const cycle = {
      id: base,
      start,
      loop: primaryLoop,
      end,
      loopVariants: extraVariants,
      parts,
    };
    cycles.push(cycle);
    byId.set(base, cycle);
    for (const part of parts) {
      partToCycle.set(part, base);
      consumed.add(part);
    }
  }

  cycles.sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
  return { cycles, byId, partToCycle, consumed };
}

/**
 * Corrige escala espelhada entre o rig Havok e o bind do GLB.
 *
 * Ossos espelhados do Havok (garras do Wolverine, attach bones) têm bind
 * (-1,1,1) no Havok, mas o GLB exportado normaliza o bind para (1,1,1).
 * Aplicar a track crua espelha a malha (faces invertidas = some/"transparente").
 * Se o primeiro key inverte o sinal do bind com magnitude igual à do bind,
 * o componente inteiro volta ao espaço do GLB; track estática que vira igual
 * ao bind é desnecessária e retorna null (descartar).
 *
 * @param {number[]} values escala achatada (múltiplos de 3)
 * @param {number[]} bindScale escala bind do osso no GLB [x,y,z]
 * @returns {number[]|null} valores corrigidos, os originais ou null para descartar
 */
export function correctMirrorScale(values, bindScale) {
  if (!Array.isArray(values) || values.length === 0 || values.length % 3 !== 0) return values;
  const flipped = [false, false, false];
  for (let c = 0; c < 3; c++) {
    const bind = bindScale?.[c] ?? 1;
    const first = values[c];
    if (bind && first !== 0 && Math.sign(first) !== Math.sign(bind)
      && Math.abs(Math.abs(first) - Math.abs(bind)) < 0.01) {
      flipped[c] = true;
    }
  }
  if (!flipped.some(Boolean)) return values;
  const corrected = values.map((value, index) => (flipped[index % 3] ? -value : value));
  const isBind = corrected.every((value, index) => Math.abs(value - (bindScale[index % 3] ?? 1)) < 0.01);
  if (values.length === 3 && isBind) return null;
  return corrected;
}

/** Resolve um nome qualquer (clip base, fase ou variante) para o ciclo, se houver. */
export function resolveCycleId(cycleIndex, name) {
  if (!cycleIndex || !name) return null;
  if (cycleIndex.byId.has(name)) return name;
  return cycleIndex.partToCycle.get(name) || null;
}

function channelKeys(track, clip, channel) {
  // Formato cru exportado: cada canal tem sua própria lista de tempos,
  // com fallback para `track.times` e `clip.times` (mesmo contrato de animations.js).
  const times = channel.timesKey ? (track[channel.timesKey] || track.times || clip.times) : null;
  const values = track[channel.valuesKey];
  if (!Array.isArray(times) || !Array.isArray(values) || times.length === 0) return null;
  if (values.length !== times.length * channel.items) return null;
  const keys = [];
  for (let i = 0; i < times.length; i++) {
    if (!Number.isFinite(times[i])) return null;
    keys.push({ time: times[i], value: values.slice(i * channel.items, (i + 1) * channel.items) });
  }
  return keys;
}

const CHANNELS = [
  { role: 'quaternion', timesKey: 'rotTimes', valuesKey: 'quaternions', items: 4 },
  { role: 'position', timesKey: 'posTimes', valuesKey: 'positions', items: 3 },
  { role: 'scale', timesKey: 'sclTimes', valuesKey: 'scales', items: 3 },
];

/**
 * Funde as fases de um ciclo em um único clip no formato cru de exportação
 * (início → loop uma vez → fim), com os tempos deslocados por segmento.
 * Ossos presentes em apenas algumas fases mantêm seus keys apenas nelas;
 * no limite entre fases, o key da fase seguinte prevalece.
 *
 * @param {Map<string, object>|Record<string, object>} clipsByName clips crus por nome
 * @param {{id: string, parts: string[]}} cycle
 * @returns {object|null} clip cru mesclado ou null se alguma fase estiver ausente/inválida
 */
export function mergeCycleClips(clipsByName, cycle) {
  if (!cycle?.parts?.length) return null;
  const get = (name) => (typeof clipsByName?.get === 'function' ? clipsByName.get(name) : clipsByName?.[name]);
  const segments = [];
  let offset = 0;
  for (const partName of cycle.parts) {
    const clip = get(partName);
    if (!clip || !Number.isFinite(clip.duration) || clip.duration < 0) return null;
    segments.push({ clip, offset });
    offset += clip.duration;
  }

  const bones = new Map(); // bone -> Map(channel role -> keys[])
  for (const { clip, offset: segmentOffset } of segments) {
    for (const track of clip.tracks || []) {
      if (!track?.bone) continue;
      if (!bones.has(track.bone)) bones.set(track.bone, new Map());
      const channels = bones.get(track.bone);
      for (const channel of CHANNELS) {
        const keys = channelKeys(track, clip, channel);
        if (!keys) continue;
        if (!channels.has(channel.role)) channels.set(channel.role, []);
        const target = channels.get(channel.role);
        for (const key of keys) {
          const time = segmentOffset + key.time;
          const last = target[target.length - 1];
          if (last && Math.abs(last.time - time) < 1e-9) {
            target[target.length - 1] = { time, value: key.value }; // fronteira: prevalece a fase seguinte
          } else {
            target.push({ time, value: key.value });
          }
        }
      }
    }
  }

  const tracks = [];
  for (const [bone, channels] of bones) {
    const track = { bone };
    for (const channel of CHANNELS) {
      const keys = channels.get(channel.role);
      if (!keys?.length) continue;
      keys.sort((a, b) => a.time - b.time);
      track[channel.timesKey] = keys.map((key) => key.time);
      track[channel.valuesKey] = keys.flatMap((key) => key.value);
    }
    if (track.rotTimes || track.posTimes || track.sclTimes) tracks.push(track);
  }
  if (!tracks.length) return null;
  return { name: cycle.id, duration: offset, tracks };
}
