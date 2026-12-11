import * as THREE from 'three';
import { correctMirrorScale } from './animation-cycles.js';

/**
 * Authentic Havok animation loader for MUA2 characters.
 *
 * Reads explicit routing from assets/animations/index.json, loads canonical
 * animation files, binds tracks to model bone hierarchies, and builds Three.js
 * AnimationClips. Procedural generators and unsafe name-splitting fallbacks
 * are strictly eliminated.
 */

// Cache for manifest and loaded animation data files
let manifestPromise = null;
const animationSourceCache = new Map();

/**
 * Fetch and cache the canonical animation manifest.
 * @returns {Promise<Record<string, string | null>>}
 */
function getManifest() {
  if (!manifestPromise) {
    manifestPromise = fetch('assets/animations/index.json', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : {}))
      .catch(() => ({}));
  }
  return manifestPromise;
}

/**
 * Build a map of normalized bone names -> bone object in model.
 * The object (not just the name) lets scale tracks be corrected against the
 * GLB bind scale (see correctMirrorScale).
 */
function buildBoneMap(model) {
  const map = new Map();
  model.traverse((o) => {
    if (o.isBone) {
      map.set(o.name, o);
      // Also map space <-> underscore variants
      map.set(o.name.replace(/ /g, '_'), o);
      map.set(o.name.replace(/_/g, ' '), o);
    }
  });
  return map;
}

/**
 * Load the canonical decoded Havok source for a model id.
 *
 * The raw source is shared by the viewer and the Ready Room so clip metadata,
 * provenance and Three.js tracks always come from the same cached file.
 * @param {string} characterId
 * @returns {Promise<{file: string, data: object|null}|null>}
 */
export async function loadAnimationSource(characterId) {
  if (!characterId) return null;
  const cleanId = characterId.toLowerCase().replace(/[^a-z0-9_-]/g, '');
  const manifest = await getManifest();
  const canonicalFile = manifest[cleanId];
  if (!canonicalFile) return null;
  const version = manifest[`${cleanId}_version`];
  const sourceUrl = version
    ? `assets/animations/${canonicalFile}?v=${encodeURIComponent(version)}`
    : `assets/animations/${canonicalFile}`;
  if (animationSourceCache.has(sourceUrl)) return animationSourceCache.get(sourceUrl);
  const canonicalPath = canonicalFile.split('?')[0];

  const pending = (async () => {
    try {
      let response = await fetch(sourceUrl);
      if (!response.ok) return null;
      let data;
      if (canonicalPath.endsWith('.gz') && typeof DecompressionStream !== 'undefined') {
        const stream = response.body.pipeThrough(new DecompressionStream('gzip'));
        data = await new Response(stream).json();
      } else {
        if (canonicalPath.endsWith('.gz')) {
          response = await fetch(`assets/animations/${canonicalPath.slice(0, -3)}`);
          if (!response.ok) return null;
        }
        data = await response.json();
      }
      if (!data || !Array.isArray(data.clips)) return null;
      return { file: sourceUrl, data };
    } catch {
      return null;
    }
  })();
  animationSourceCache.set(sourceUrl, pending);
  return pending;
}

/**
 * Load authentic Havok-decompiled animation clips for a character.
 * @param {string} characterId - e.g. 'spiderman'
 * @param {THREE.Object3D} model - Loaded character model
 * @returns {Promise<Record<string, THREE.AnimationClip>>}
 */
export async function loadGameAnimations(characterId, model) {
  if (!characterId || !model) return {};
  const source = await loadAnimationSource(characterId);
  const animData = source?.data;
  if (!animData || !Array.isArray(animData.clips) || animData.clips.length === 0) return {};

  const boneMap = buildBoneMap(model);
  const result = {};

  for (const rawClip of animData.clips) {
    if (!rawClip.name || typeof rawClip.duration !== 'number') continue;

    const tracks = [];

    for (const track of (rawClip.tracks || [])) {
      const targetBone = boneMap.get(track.bone);
      if (!targetBone) continue;

      const rotTimes = track.rotTimes || track.times || rawClip.times;
      if (rotTimes?.length && track.quaternions && track.quaternions.length === rotTimes.length * 4) {
        tracks.push(
          new THREE.QuaternionKeyframeTrack(
            `${targetBone.name}.quaternion`,
            rotTimes,
            track.quaternions
          )
        );
      }

      const posTimes = track.posTimes || track.times || rawClip.times;
      if (posTimes?.length && track.positions && track.positions.length === posTimes.length * 3) {
        tracks.push(
          new THREE.VectorKeyframeTrack(
            `${targetBone.name}.position`,
            posTimes,
            track.positions
          )
        );
      }

      const sclTimes = track.sclTimes || track.times || rawClip.times;
      if (sclTimes?.length && track.scales && track.scales.length === sclTimes.length * 3) {
        // Havok mirrored binds (-1,1,1) vs GLB bind (1,1,1): flip back or drop
        // the static mirror track instead of mirroring the mesh.
        const correctedScales = correctMirrorScale(
          track.scales,
          [targetBone.scale.x, targetBone.scale.y, targetBone.scale.z],
        );
        if (correctedScales) {
          tracks.push(
            new THREE.VectorKeyframeTrack(
              `${targetBone.name}.scale`,
              sclTimes,
              correctedScales
            )
          );
        }
      }
    }

    if (tracks.length > 0) {
      const clip = new THREE.AnimationClip(rawClip.name, rawClip.duration, tracks);
      result[rawClip.name] = clip;
    }
  }

  return result;
}
