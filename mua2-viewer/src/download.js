// Character package export.
//
// The original GLB is parsed and extended append-only. The live Three.js scene
// is never exported because it contains viewport-only transforms and state.
import { correctMirrorScale } from './animation-cycles.js';

const GLB_MAGIC = 0x46546c67;
const JSON_CHUNK = 0x4e4f534a;
const BIN_CHUNK = 0x004e4942;
const FLOAT = 5126;

function align4(value) {
  return Math.ceil(value / 4) * 4;
}

function assertSafePath(path) {
  const value = String(path || '');
  if (!value || value.startsWith('/') || value.includes('\\') || /[\x00-\x1f]/.test(value)) {
    throw new Error(`Caminho de pacote inválido: ${value}`);
  }
  if (value.split('/').some((segment) => segment === '..' || segment === '.' || !segment)) {
    throw new Error(`Caminho de pacote inválido: ${value}`);
  }
  return value;
}

export function parseGlb(buffer) {
  const bytes = buffer instanceof ArrayBuffer ? new Uint8Array(buffer) : new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  if (bytes.byteLength < 20) throw new Error('GLB truncado');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== GLB_MAGIC || view.getUint32(4, true) !== 2) {
    throw new Error('Arquivo não é GLB 2.0');
  }
  if (view.getUint32(8, true) !== bytes.byteLength) throw new Error('Tamanho do header GLB inválido');
  let offset = 12;
  let json = null;
  let bin = null;
  while (offset < bytes.byteLength) {
    if (offset + 8 > bytes.byteLength) throw new Error('Chunk GLB truncado');
    const length = view.getUint32(offset, true);
    const type = view.getUint32(offset + 4, true);
    offset += 8;
    if (offset + length > bytes.byteLength) throw new Error('Chunk GLB fora dos limites');
    const chunk = bytes.subarray(offset, offset + length);
    if (type === JSON_CHUNK) {
      if (json) throw new Error('GLB contém mais de um chunk JSON');
      json = JSON.parse(new TextDecoder().decode(chunk));
    } else if (type === BIN_CHUNK) {
      if (bin) throw new Error('GLB contém mais de um chunk BIN');
      bin = chunk;
    }
    offset += length;
  }
  if (!json || !bin) throw new Error('GLB precisa conter chunks JSON e BIN');
  if (json.asset?.version !== '2.0') throw new Error('asset.version do GLB não é 2.0');
  if (!Array.isArray(json.buffers) || json.buffers.length !== 1 || json.buffers[0].uri) {
    throw new Error('Exportador exige um único buffer embutido');
  }
  if (json.buffers[0].byteLength > bin.byteLength) throw new Error('Buffer GLB excede o chunk BIN');
  return { json, bin, bytes };
}

function buildGlb(json, bin) {
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jsonLength = align4(jsonBytes.length);
  const binLength = align4(bin.length);
  const total = 12 + 8 + jsonLength + 8 + binLength;
  const output = new Uint8Array(total);
  const view = new DataView(output.buffer);
  view.setUint32(0, GLB_MAGIC, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonLength, true);
  view.setUint32(16, JSON_CHUNK, true);
  output.set(jsonBytes, 20);
  output.fill(0x20, 20 + jsonBytes.length, 20 + jsonLength);
  const binHeader = 20 + jsonLength;
  view.setUint32(binHeader, binLength, true);
  view.setUint32(binHeader + 4, BIN_CHUNK, true);
  output.set(bin, binHeader + 8);
  return output;
}

function nodeIndexMap(json) {
  const exact = new Map();
  const normalized = new Map();
  for (const [index, node] of (json.nodes || []).entries()) {
    if (!node.name) continue;
    exact.set(node.name, index);
    const key = node.name.toLowerCase().replace(/[ _]/g, '');
    if (!normalized.has(key)) normalized.set(key, []);
    normalized.get(key).push(index);
  }
  return (name) => {
    if (exact.has(name)) return exact.get(name);
    const key = String(name || '').toLowerCase().replace(/[ _]/g, '');
    const candidates = normalized.get(key) || [];
    return candidates.length === 1 ? candidates[0] : null;
  };
}

function floatTimes(values) {
  const result = Array.from(values, (value) => Math.fround(Number(value)));
  if (result.some((value) => !Number.isFinite(value) || value < 0)) throw new Error('Tempo de animação inválido');
  for (let index = 1; index < result.length; index += 1) {
    if (result[index] <= result[index - 1]) throw new Error('Tempos Float32 não são estritamente crescentes');
  }
  return result;
}

function normalizedQuaternions(values) {
  const output = new Float32Array(values.length);
  for (let index = 0; index < values.length; index += 4) {
    const x = Number(values[index]);
    const y = Number(values[index + 1]);
    const z = Number(values[index + 2]);
    const w = Number(values[index + 3]);
    const length = Math.hypot(x, y, z, w);
    if (!Number.isFinite(length) || length <= 0) throw new Error('Quaternion inválido');
    output[index] = x / length;
    output[index + 1] = y / length;
    output[index + 2] = z / length;
    output[index + 3] = w / length;
  }
  return output;
}

function preserveClipDuration(times, values, itemSize, duration) {
  const outputTimes = [...times];
  const outputValues = [...values];
  if (outputTimes.length === 1 && duration > 0) {
    outputTimes.push(duration);
    outputValues.push(...values.slice(0, itemSize));
  } else if (outputTimes.length && outputTimes[outputTimes.length - 1] < duration) {
    outputTimes.push(duration);
    outputValues.push(...values.slice(-itemSize));
  }
  return { times: floatTimes(outputTimes), values: outputValues };
}

/** Inject decoded Havok JSON into the original GLB without touching old bytes. */
export function injectAnimationsIntoGlb(buffer, animationData, { nodeNames = null } = {}) {
  const parsed = parseGlb(buffer);
  const json = structuredClone(parsed.json);
  const originalBinLength = json.buffers[0].byteLength;
  const parts = [parsed.bin.slice(0, originalBinLength)];
  let binaryLength = originalBinLength;
  const append = (typedArray) => {
    const padding = align4(binaryLength) - binaryLength;
    if (padding) {
      parts.push(new Uint8Array(padding));
      binaryLength += padding;
    }
    const bytes = new Uint8Array(typedArray.buffer, typedArray.byteOffset, typedArray.byteLength);
    parts.push(bytes);
    binaryLength += bytes.byteLength;
    return binaryLength - bytes.byteLength;
  };
  const addAccessor = (typedArray, type, { minMax = false } = {}) => {
    const byteOffset = append(typedArray);
    const componentCount = type === 'SCALAR' ? 1 : type === 'VEC3' ? 3 : 4;
    const count = typedArray.length / componentCount;
    const bufferViewIndex = json.bufferViews.length;
    json.bufferViews.push({ buffer: 0, byteOffset, byteLength: typedArray.byteLength });
    const accessor = { bufferView: bufferViewIndex, componentType: FLOAT, count, type };
    if (minMax) {
      const min = Array(componentCount).fill(Infinity);
      const max = Array(componentCount).fill(-Infinity);
      for (let index = 0; index < typedArray.length; index += 1) {
        const component = index % componentCount;
        min[component] = Math.min(min[component], typedArray[index]);
        max[component] = Math.max(max[component], typedArray[index]);
      }
      accessor.min = min;
      accessor.max = max;
    }
    const accessorIndex = json.accessors.length;
    json.accessors.push(accessor);
    return accessorIndex;
  };

  const resolveNode = nodeNames || nodeIndexMap(json);
  const jointSet = new Set((json.skins || []).flatMap((skin) => skin.joints || []));
  const existingAnimations = new Set((json.animations || []).map((animation) => animation.name));
  const animations = json.animations || [];
  const report = { exportedClips: [], skippedClips: [], droppedTracks: [] };

  for (const clip of animationData?.clips || []) {
    if (existingAnimations.has(clip.name)) {
      report.skippedClips.push({ name: clip.name, reason: 'animation_already_present' });
      continue;
    }
    if (!Number.isFinite(clip.duration) || clip.duration < 0) {
      report.skippedClips.push({ name: clip.name, reason: 'invalid_duration' });
      continue;
    }
    const samplers = [];
    const channels = [];
    for (const track of clip.tracks || []) {
      const node = resolveNode(track.bone);
      if (node === null || node === undefined || (jointSet.size && !jointSet.has(node))) {
        report.droppedTracks.push({ clip: clip.name, bone: track.bone, reason: jointSet.size && !jointSet.has(node) ? 'not_a_skin_joint' : 'node_missing' });
        continue;
      }
      const channelTypes = [
        { key: 'quaternions', timeKey: 'rotTimes', path: 'rotation', type: 'VEC4', items: 4 },
        { key: 'positions', timeKey: 'posTimes', path: 'translation', type: 'VEC3', items: 3 },
        { key: 'scales', timeKey: 'sclTimes', path: 'scale', type: 'VEC3', items: 3 },
      ];
      for (const channelType of channelTypes) {
        const values = track[channelType.key];
        if (!Array.isArray(values) || !values.length) continue;
        const sourceTimes = track[channelType.timeKey] || clip.times || [0];
        if (values.length !== sourceTimes.length * channelType.items) {
          report.droppedTracks.push({ clip: clip.name, bone: track.bone, path: channelType.path, reason: 'length_mismatch' });
          continue;
        }
        try {
          const preserved = preserveClipDuration(sourceTimes, values, channelType.items, clip.duration);
          const times = new Float32Array(preserved.times);
          // Havok mirrored binds vs GLB bind: flip signs back or drop the
          // static mirror channel (the GLB bind already carries the pose).
          let scaleValues = preserved.values;
          if (channelType.path === 'scale') {
            scaleValues = correctMirrorScale(preserved.values, json.nodes[node]?.scale || [1, 1, 1]);
            if (!scaleValues) continue;
          }
          const output = channelType.path === 'rotation'
            ? normalizedQuaternions(preserved.values)
            : new Float32Array(scaleValues);
          const input = addAccessor(times, 'SCALAR', { minMax: true });
          const outputAccessor = addAccessor(output, channelType.type, { minMax: channelType.path !== 'rotation' });
          const sampler = { input, output: outputAccessor, interpolation: 'LINEAR' };
          const samplerIndex = samplers.length;
          samplers.push(sampler);
          channels.push({ sampler: samplerIndex, target: { node, path: channelType.path } });
        } catch (error) {
          report.droppedTracks.push({ clip: clip.name, bone: track.bone, path: channelType.path, reason: error.message });
        }
      }
    }
    if (!channels.length) {
      report.skippedClips.push({ name: clip.name, reason: 'no_compatible_tracks' });
      continue;
    }
    animations.push({ name: clip.name, samplers, channels });
    existingAnimations.add(clip.name);
    report.exportedClips.push({ name: clip.name, duration: clip.duration, channels: channels.length });
  }

  json.animations = animations;
  json.buffers[0].byteLength = binaryLength;
  const output = buildGlb(json, concatBytes(parts, binaryLength));
  parseGlb(output);
  return { buffer: output, json: parseGlb(output).json, report };
}

function concatBytes(parts, length) {
  const output = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.byteLength;
  }
  return output;
}

export function extractGlbTextures(buffer) {
  const { json, bin } = parseGlb(buffer);
  return (json.images || []).map((image, index) => {
    if (!Number.isInteger(image.bufferView)) return null;
    const view = json.bufferViews[image.bufferView];
    if (!view || view.buffer !== 0) return null;
    const start = view.byteOffset || 0;
    const end = start + view.byteLength;
    return {
      name: `embedded_${String(index + 1).padStart(2, '0')}.png`,
      mimeType: image.mimeType || 'image/png',
      data: bin.slice(start, end),
    };
  }).filter(Boolean);
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[index] = value >>> 0;
  }
  return table;
})();

export function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

async function entryBytes(entry) {
  if (typeof entry.data === 'string') return new TextEncoder().encode(entry.data);
  if (entry.data instanceof Uint8Array) return entry.data;
  if (entry.data instanceof ArrayBuffer) return new Uint8Array(entry.data);
  if (typeof Blob !== 'undefined' && entry.data instanceof Blob) return new Uint8Array(await entry.data.arrayBuffer());
  throw new Error('Tipo de arquivo ZIP não suportado');
}

/** Minimal deterministic ZIP32 writer using STORE (no compression dependency). */
export async function createZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  let count = 0;
  const names = new Set();
  for (const entry of entries) {
    const name = assertSafePath(entry.name);
    if (names.has(name)) throw new Error(`Entrada ZIP duplicada: ${name}`);
    names.add(name);
    const nameBytes = new TextEncoder().encode(name);
    const data = await entryBytes(entry);
    const crc = crc32(data);
    if (data.byteLength > 0xffffffff || offset > 0xffffffff || nameBytes.length > 0xffff) throw new Error('Limite ZIP32 excedido');
    const local = new Uint8Array(30 + nameBytes.length);
    const localView = new DataView(local.buffer);
    localView.setUint32(0, 0x04034b50, true);
    localView.setUint16(4, 20, true);
    localView.setUint16(6, 0x0800, true);
    localView.setUint16(8, 0, true);
    localView.setUint16(10, 0, true);
    localView.setUint16(12, 0x21, true);
    localView.setUint32(14, crc, true);
    localView.setUint32(18, data.byteLength, true);
    localView.setUint32(22, data.byteLength, true);
    localView.setUint16(26, nameBytes.length, true);
    localView.setUint16(28, 0, true);
    local.set(nameBytes, 30);
    localParts.push(local, data);

    const central = new Uint8Array(46 + nameBytes.length);
    const centralView = new DataView(central.buffer);
    centralView.setUint32(0, 0x02014b50, true);
    centralView.setUint16(4, 20, true);
    centralView.setUint16(6, 20, true);
    centralView.setUint16(8, 0x0800, true);
    centralView.setUint16(10, 0, true);
    centralView.setUint16(12, 0, true);
    centralView.setUint16(14, 0x21, true);
    centralView.setUint32(16, crc, true);
    centralView.setUint32(20, data.byteLength, true);
    centralView.setUint32(24, data.byteLength, true);
    centralView.setUint16(28, nameBytes.length, true);
    centralView.setUint16(30, 0, true);
    centralView.setUint16(32, 0, true);
    centralView.setUint16(34, 0, true);
    centralView.setUint16(36, 0, true);
    centralView.setUint32(38, 0, true);
    centralView.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    centralParts.push(central);
    offset += local.byteLength + data.byteLength;
    count += 1;
  }
  if (count > 0xffff) throw new Error('Limite de entradas ZIP32 excedido');
  const centralSize = centralParts.reduce((total, part) => total + part.byteLength, 0);
  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  endView.setUint32(0, 0x06054b50, true);
  endView.setUint16(4, 0, true);
  endView.setUint16(6, 0, true);
  endView.setUint16(8, count, true);
  endView.setUint16(10, count, true);
  endView.setUint32(12, centralSize, true);
  endView.setUint32(16, offset, true);
  endView.setUint16(20, 0, true);
  return new Blob([...localParts, ...centralParts, end], { type: 'application/zip' });
}

export async function sha256Hex(data) {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function downloadBlob(blob, filename) {
  if (typeof document === 'undefined') throw new Error('Download disponível apenas no navegador');
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function fetchBinary(url, fetchImpl) {
  const response = await fetchImpl(url);
  if (!response.ok) throw new Error(`HTTP ${response.status} em ${url}`);
  return new Uint8Array(await response.arrayBuffer());
}

async function mapConcurrent(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

function timelineEvents(characterSet) {
  const events = [];
  for (const action of characterSet.actions || []) {
    for (const effect of action.effects || []) {
      const time = effect.binding?.time;
      if (typeof time !== 'number' || !Number.isFinite(time) || time < 0) continue;
      events.push({
        action: action.name,
        effectId: effect.effectId,
        time,
        trigger: effect.binding.trigger || null,
        animEnum: effect.binding.animEnum || null,
        status: RELATIONSHIP_STATUS_FOR_EXPORT,
      });
    }
  }
  return events;
}

const RELATIONSHIP_STATUS_FOR_EXPORT = 'Verified';

function packageReadme(characterSet, mode, validation) {
  return [
    `MUA2 Character Package — ${characterSet.name} (${characterSet.id})`,
    `Schema: ${characterSet.schema}`,
    `Export mode: ${mode}`,
    `Game-ready: ${validation.gameReady ? 'yes' : 'no'}`,
    '',
    'This package contains decoded assets from Marvel: Ultimate Alliance 2.',
    'Assets © Marvel / Activision / Vicarious Visions. Personal/study use only.',
    'Do not redistribute extracted game assets.',
    '',
    'VFX particles, audio, camera shake and gameplay logic are auxiliary data;',
    'they are not automatically transported by glTF 2.0.',
    'Unknown timing, missing bones and unresolved dependencies are listed in',
    'metadata/validation.json and must not be treated as authentic runtime data.',
  ].join('\n');
}

/** Build a documented, partial-safe character package. */
export async function buildCharacterPackage(characterSet, {
  mode = 'complete',
  modelFile,
  animationData = null,
  action = null,
  mergedActionClip = null,
  validation = null,
  fetchImpl = fetch,
  verifyGlb = null,
  onProgress = () => {},
} = {}) {
  if (!characterSet || !modelFile) throw new Error('Character Set e modelo são obrigatórios');
  if (!['model', 'animations', 'action', 'complete'].includes(mode)) throw new Error(`Modo de exportação inválido: ${mode}`);
  const root = assertSafePath(characterSet.id);
  const files = new Map();
  const put = (name, data) => files.set(assertSafePath(name), data);
  const putJson = (name, value) => put(name, JSON.stringify(value, null, 2));
  onProgress({ phase: 'model', completed: 0, total: 1 });
  const originalModel = await fetchBinary(modelFile, fetchImpl);
  let exportedModel = originalModel;
  let animationReport = { exportedClips: [], skippedClips: [], droppedTracks: [] };
  const selectedClips = mode === 'action'
    ? (mergedActionClip ? [mergedActionClip] : (animationData?.clips || []).filter((clip) => clip.name === action?.name))
    : (animationData?.clips || []);
  if (mode !== 'model' && selectedClips.length) {
    const injected = injectAnimationsIntoGlb(originalModel, { ...animationData, clips: selectedClips });
    exportedModel = injected.buffer;
    animationReport = injected.report;
  }
  if (verifyGlb) await verifyGlb(exportedModel.buffer, selectedClips.map((clip) => clip.name));
  put(`${root}/character.glb`, exportedModel);
  putJson(`${root}/manifest.json`, {
    schema: 'mua2-character-package-v1',
    characterSet: characterSet.schema,
    characterId: characterSet.id,
    name: characterSet.name,
    mode,
    model: { file: 'character.glb', sha256: await sha256Hex(exportedModel), animated: mode !== 'model' && animationReport.exportedClips.length > 0 },
    animations: animationReport,
    selectedAction: mode === 'action' ? action?.name : null,
  });
  const report = validation || { gameReady: false, canExportPartial: true, blockers: [{ code: 'validation_not_run' }], warnings: [], counts: {} };
  putJson(`${root}/metadata/validation.json`, report);
  putJson(`${root}/metadata/provenance.json`, characterSet.provenance || {});
  put(`${root}/README.txt`, packageReadme(characterSet, mode, report));

  if (mode !== 'model') {
    putJson(`${root}/animations/clips.json`, { format: animationData?.format || null, clips: selectedClips, provenance: animationData?.provenance || null });
    putJson(`${root}/animations/animation_index.json`, Object.fromEntries(characterSet.variants.map((variant) => [variant.id, variant.animation.file])));
    const textures = extractGlbTextures(originalModel);
    for (const texture of textures) put(`${root}/textures/${texture.name}`, texture.data);
    putJson(`${root}/textures/embedded_index.json`, textures.map((texture, index) => ({ ...texture, data: undefined, index })));
  }

  if (mode === 'complete' || mode === 'action') {
    const equipment = [...(characterSet.props || [])];
    for (const variant of characterSet.variants || []) {
      if (!['attachment', 'prop'].includes(variant.role) || equipment.some((item) => item.id === variant.id)) continue;
      equipment.push(variant);
    }
    for (const prop of equipment) {
      if (!prop.file) continue;
      try {
        const data = await fetchBinary(prop.file, fetchImpl);
        put(`${root}/props/models/${prop.id}.glb`, data);
      } catch (error) {
        report.warnings.push({ code: 'prop_export_failed', severity: 'warning', id: prop.id, message: error.message });
      }
    }
    putJson(`${root}/props/attachments.json`, equipment.map((prop) => ({
      id: prop.id,
      file: `props/models/${prop.id}.glb`,
      status: prop.status,
      animated: false,
      attachment: null,
      reason: 'attachment_bone_unresolved',
    })));

    const selectedEffectIds = new Set((action?.effects || []).map((item) => item.effectId));
    const effects = mode === 'action'
      ? (characterSet.effects || []).filter((effect) => selectedEffectIds.has(effect.id))
      : (characterSet.effects || []);
    const dependencyPaths = new Set();
    for (const effect of effects) {
      putJson(`${root}/vfx/definitions/${effect.id}.json`, effect.definition || { status: effect.catalogStatus || effect.status });
      for (const dependency of effect.dependencies?.resolved || []) {
        for (const path of dependency.paths || []) dependencyPaths.add(path);
      }
    }
    putJson(`${root}/vfx/effect_index.json`, effects.map((effect) => ({
      id: effect.id,
      status: effect.status,
      catalogStatus: effect.catalogStatus,
      bindings: effect.bindings,
      dependencies: effect.dependencies,
    })));
    const assets = [...dependencyPaths].map((path) => {
      const normalized = String(path).replace(/\\/g, '/');
      if (normalized.startsWith('assets/vfx/textures/')) return { url: normalized, output: `${root}/vfx/textures/${normalized.slice('assets/vfx/textures/'.length)}` };
      if (normalized.startsWith('assets/vfx/models/')) return { url: normalized, output: `${root}/vfx/models/${normalized.slice('assets/vfx/models/'.length)}` };
      if (normalized.startsWith('assets/vfx/sounds/')) return { url: normalized, output: `${root}/audio/${normalized.slice('assets/vfx/sounds/'.length)}` };
      return { url: normalized, output: `${root}/vfx/dependencies/${normalized.split('/').pop()}` };
    });
    let completed = 0;
    await mapConcurrent(assets, 4, async (asset) => {
      try {
        put(asset.output, await fetchBinary(asset.url, fetchImpl));
      } catch (error) {
        report.warnings.push({ code: 'vfx_dependency_export_failed', severity: 'warning', path: asset.url, message: error.message });
      }
      completed += 1;
      onProgress({ phase: 'vfx', completed, total: assets.length });
    });
    putJson(`${root}/gameplay/moveset.json`, {
      characterId: characterSet.id,
      actions: (characterSet.actions || []).filter((candidate) => mode !== 'action' || candidate.name === action?.name).map((candidate) => ({ name: candidate.name, duration: candidate.duration, category: candidate.category, classification: candidate.classification, status: candidate.status })),
    });
    putJson(`${root}/gameplay/action_map.json`, Object.fromEntries(effects.map((effect) => [effect.id, effect.bindings])));
    putJson(`${root}/gameplay/timeline_events.json`, timelineEvents(characterSet).filter((event) => mode !== 'action' || event.action === action?.name));
    putJson(`${root}/audio/sound_events.json`, effects.flatMap((effect) => (effect.dependencies?.sounds || []).map((sound) => ({ effectId: effect.id, ...sound }))));
  }

  putJson(`${root}/manifest.json`, {
    schema: 'mua2-character-package-v1',
    characterSet: characterSet.schema,
    characterId: characterSet.id,
    name: characterSet.name,
    mode,
    model: { file: 'character.glb', sha256: await sha256Hex(exportedModel), animated: mode !== 'model' && animationReport.exportedClips.length > 0 },
    animations: animationReport,
    selectedAction: mode === 'action' ? action?.name : null,
    files: [...files.keys()].sort(),
  });
  // Refresh validation after dependency export attempts.
  putJson(`${root}/metadata/validation.json`, report);
  onProgress({ phase: 'zip', completed: 1, total: 1 });
  const entries = [...files].map(([name, data]) => ({ name, data }));
  return createZip(entries);
}
