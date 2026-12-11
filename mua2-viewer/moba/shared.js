// Helpers puros compartilhados entre o lab (moba.js) e o modo Jogar (play.js).
// Sem estado de UI: apenas URLs, cache de dados de animação e construção de clips.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { correctMirrorScale } from '../src/animation-cycles.js?v=2';

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
}

export function assetUrl(path) {
  if (!path) return '';
  if (/^(?:https?:|data:)/.test(path)) return path;
  return `../${String(path).replace(/^\/+/, '')}`;
}

let manifestPromise = null;
const animationDataCache = new Map();

export async function getManifest() {
  if (!manifestPromise) {
    manifestPromise = fetch('../assets/animations/index.json', { cache: 'no-cache' })
      .then((response) => (response.ok ? response.json() : {}))
      .catch(() => ({}));
  }
  return manifestPromise;
}

export async function getAnimationData(characterId) {
  const cleanId = String(characterId || '').toLowerCase().replace(/[^a-z0-9_-]/g, '');
  const manifest = await getManifest();
  const file = manifest[cleanId];
  if (!file) return null;
  if (animationDataCache.has(file)) return animationDataCache.get(file);
  const pending = fetch(`../assets/animations/${file}`, { cache: 'no-cache' })
    .then((response) => (response.ok ? response.json() : null))
    .catch(() => null);
  animationDataCache.set(file, pending);
  return pending;
}

export function buildBoneMap(model) {
  const map = new Map();
  model.traverse((node) => {
    if (!node.isBone) return;
    map.set(node.name, node);
    map.set(node.name.replace(/ /g, '_'), node);
    map.set(node.name.replace(/_/g, ' '), node);
  });
  return map;
}

export function buildClips(data, model) {
  if (!data || !Array.isArray(data.clips)) return {};
  const boneMap = buildBoneMap(model);
  const clips = {};
  for (const raw of data.clips) {
    if (!raw.name || typeof raw.duration !== 'number') continue;
    const tracks = [];
    for (const track of raw.tracks || []) {
      const bone = boneMap.get(track.bone);
      if (!bone) continue;
      const rotationTimes = track.rotTimes || track.times || raw.times;
      if (rotationTimes && track.quaternions?.length === rotationTimes.length * 4) {
        tracks.push(new THREE.QuaternionKeyframeTrack(`${bone.name}.quaternion`, rotationTimes, track.quaternions));
      }
      const positionTimes = track.posTimes || track.times || raw.times;
      if (positionTimes && track.positions?.length === positionTimes.length * 3) {
        tracks.push(new THREE.VectorKeyframeTrack(`${bone.name}.position`, positionTimes, track.positions));
      }
      const scaleTimes = track.sclTimes || track.times || raw.times;
      if (scaleTimes && track.scales?.length === scaleTimes.length * 3) {
        const correctedScales = correctMirrorScale(
          track.scales,
          [bone.scale.x, bone.scale.y, bone.scale.z],
        );
        if (correctedScales) {
          tracks.push(new THREE.VectorKeyframeTrack(`${bone.name}.scale`, scaleTimes, correctedScales));
        }
      }
    }
    if (tracks.length) clips[raw.name] = new THREE.AnimationClip(raw.name, raw.duration, tracks);
  }
  return clips;
}

const gltfLoader = new GLTFLoader();

// Carrega apenas o modelo (sem clips), para o dummy da arena.
export function loadModel(entry) {
  return new Promise((resolve, reject) => {
    gltfLoader.load(assetUrl(entry.file), (gltf) => resolve(gltf.scene), undefined, reject);
  });
}

// Carrega o modelo + clips de um personagem sem acoplar à UI do lab.
export function loadCharacterAssets(entry) {
  return new Promise((resolve, reject) => {
    gltfLoader.load(
      assetUrl(entry.file),
      async (gltf) => {
        try {
          const data = await getAnimationData(entry.id);
          resolve({ model: gltf.scene, clips: buildClips(data, gltf.scene) });
        } catch (error) {
          reject(error);
        }
      },
      undefined,
      reject,
    );
  });
}

// Encadeia clips em uma única AnimationClip (sequências start→loop→end ou custom).
// Duas passadas: conta keyframes e aloca uma vez, sem realocar por keyframe.
export function combineClips(clips, names) {
  const list = names.map((name) => clips[name]).filter(Boolean);
  const trackNames = [...new Set(list.flatMap((clip) => clip.tracks.map((track) => track.name)))];
  const duration = list.reduce((total, clip) => total + clip.duration, 0);
  const tracks = [];

  for (const name of trackNames) {
    let template = null;
    let count = 0;
    let seen = false;
    for (const clip of list) {
      const source = clip.tracks.find((track) => track.name === name);
      if (source) {
        template = template || source;
        count += source.times.length;
        seen = true;
      } else if (seen) {
        count += 2;
      }
    }
    if (!template || !count) continue;

    const stride = template.getValueSize();
    const times = new Float32Array(count);
    const values = new Float32Array(count * stride);
    let cursor = 0;
    let offset = 0;
    let lastValue = null;
    for (const clip of list) {
      const source = clip.tracks.find((track) => track.name === name);
      if (source) {
        for (let index = 0; index < source.times.length; index += 1) {
          times[cursor] = source.times[index] + offset;
          values.set(source.values.subarray(index * stride, (index + 1) * stride), cursor * stride);
          cursor += 1;
        }
        lastValue = source.values.subarray(source.values.length - stride);
      } else if (lastValue) {
        // Clips esparsos omitem ossos parados: segura a pose anterior no trecho ausente.
        times[cursor] = offset;
        values.set(lastValue, cursor * stride);
        cursor += 1;
        times[cursor] = offset + clip.duration;
        values.set(lastValue, cursor * stride);
        cursor += 1;
      }
      offset += clip.duration;
    }
    tracks.push(new template.constructor(name, times, values));
  }
  return new THREE.AnimationClip(`sequence:${names.join('+')}`, duration, tracks);
}
