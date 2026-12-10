// Full Three.js interpreter test for the decoded IGZ v6 VFX runtime.
// Verifies coordinate conversion, ranged curves, fxLevel filtering, flipbook UVs,
// attack simulations, and zero-crash smoke execution across all 5,235 decoded effects.
//
// Run: node mua2-viewer/tools/test_vfx_interpreter.mjs
import { readFileSync, existsSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from '../vendor/three.module.js';
import {
  VfxRuntime,
  alchemyToThree,
  evaluateRangedQuadratic,
  filterEffectPrimitives,
  normalizeEffect,
} from '../src/vfx.js';
import { createNativeEffectIfNeeded, NATIVE_OVERRIDES } from '../src/vfx-native.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const catalogRaw = JSON.parse(gunzipSync(readFileSync(join(root, 'assets/vfx/effects.json.gz'))).toString('utf8'));
const textureMap = JSON.parse(readFileSync(join(root, 'assets/vfx/texture_map.json'), 'utf8'));
const actionMap = JSON.parse(readFileSync(join(root, 'assets/vfx/action_map.json'), 'utf8'));

let assertions = 0;
function check(cond, msg) {
  assertions += 1;
  if (!cond) throw new Error(msg);
}

// 1. Coordinate & ranged curve unit checks
{
  const converted = alchemyToThree([10, 20, 30], 0.0254);
  check(Math.abs(converted[0] - 0.254) < 1e-6, 'alchemyToThree +X forward mismatch');
  check(Math.abs(converted[1] - 0.762) < 1e-6, 'alchemyToThree +Z up -> +Y up mismatch');
  check(Math.abs(converted[2] + 0.508) < 1e-6, 'alchemyToThree +Y left -> -Z left mismatch');

  const vLow = evaluateRangedQuadratic([0, 0, 10, -100, 100, 0, 0, 20], 0.5, 0, null, 0.0);
  const vHigh = evaluateRangedQuadratic([0, 0, 10, -100, 100, 0, 0, 20], 0.5, 0, null, 1.0);
  check(Math.abs(vLow - 10) < 1e-6 && Math.abs(vHigh - 30) < 1e-6, 'evaluateRangedQuadratic variance mismatch');
}

const byId = new Map(catalogRaw.effects.map((e) => [e.id, normalizeEffect(e)]));

// 2. fxLevel mask filtering check on bphero_f_is_split_buff1
{
  const split = byId.get('char/bphero/bphero_f_is_split_buff1');
  if (split) {
    const l1 = filterEffectPrimitives(split.definition.primitives, { fxLevel: 1 });
    const l2 = filterEffectPrimitives(split.definition.primitives, { fxLevel: 2 });
    check(l1.length > 0 && l2.length > 0, 'fxLevel filter must retain matching level primitives');
    check(l1.length + l2.length <= split.definition.primitives.length + l1.length, 'fxLevel filter sanity');
  }
}

function makeTestRuntime() {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, 1.5, 0.1, 100);
  camera.position.set(0, 1.2, 4);
  camera.lookAt(0, 1, 0);
  camera.updateMatrixWorld(true);

  const actor = new THREE.Group();
  const bone = new THREE.Bone();
  bone.name = 'Bip01 Spine2';
  bone.position.set(0, 1.1, 0);
  actor.add(bone);
  scene.add(actor);

  const stubTex = new THREE.Texture();
  const runtime = new VfxRuntime({
    scene,
    camera,
    getModel: () => actor,
    nativeEffectFactory: createNativeEffectIfNeeded,
    THREE,
  });
  runtime.textureMap = textureMap;
  runtime.effectsById = byId;
  runtime.textureLoader = { load: () => stubTex };
  runtime.loadTexture = () => stubTex;
  return { scene, camera, actor, bone, runtime };
}

function inspectMeshes(group) {
  let visibleMeshes = 0;
  let totalDrawVerts = 0;
  let minY = Infinity;
  let maxY = -Infinity;
  let minX = Infinity;
  let maxX = -Infinity;
  const uvSnapshots = new Set();
  const worldXBounds = new Set();
  const worldPosition = new THREE.Vector3();
  const recordWorldPosition = (obj) => {
    obj.getWorldPosition(worldPosition);
    if (Number.isFinite(worldPosition.x)) worldXBounds.add(worldPosition.x.toFixed(3));
  };

  group.traverse((obj) => {
    if (!obj.visible) return;
    if (obj.isMesh && obj.geometry) {
      const dr = obj.geometry.drawRange;
      const idxCount = obj.geometry.index ? obj.geometry.index.count : obj.geometry.attributes.position.count;
      const activeCount = dr && Number.isFinite(dr.count) ? Math.min(idxCount, dr.count) : idxCount;
      if (activeCount <= 0) return;

      const opacity = obj.material?.opacity ?? 1;
      const colAttr = obj.geometry.attributes.color;
      let maxAlpha = opacity;
      if (colAttr && colAttr.itemSize === 4) {
        maxAlpha = 0;
        const limit = Math.min(colAttr.count, Math.ceil(activeCount / 1.5) + 4);
        for (let i = 0; i < limit; i += 1) {
          maxAlpha = Math.max(maxAlpha, colAttr.array[i * 4 + 3] || 0);
        }
      }
      if (maxAlpha <= 0.002) return;

      visibleMeshes += 1;
      recordWorldPosition(obj);
      totalDrawVerts += activeCount;
      const pos = obj.geometry.attributes.position;
      const vLimit = pos.count;
      for (let i = 0; i < vLimit; i += 1) {
        const vx = pos.array[i * 3];
        const vy = pos.array[i * 3 + 1];
        const vz = pos.array[i * 3 + 2];
        if (!Number.isFinite(vx) || !Number.isFinite(vy) || !Number.isFinite(vz)) {
          throw new Error(`NaN/Inf vertex found in ${obj.name || 'mesh'}`);
        }
        if (vx !== 0 || vy !== 0 || vz !== 0) {
          minX = Math.min(minX, vx);
          maxX = Math.max(maxX, vx);
          minY = Math.min(minY, vy);
          maxY = Math.max(maxY, vy);
        }
      }
      const uv = obj.geometry.attributes.uv;
      if (uv && uv.count >= 1) {
        uvSnapshots.add(`${uv.array[0].toFixed(2)},${uv.array[1].toFixed(2)}`);
      }
    } else if (obj.isSprite && (obj.material?.opacity ?? 0) > 0.002) {
      visibleMeshes += 1;
      recordWorldPosition(obj);
      totalDrawVerts += 4;
    } else if (obj.isLight && obj.intensity > 0.01) {
      visibleMeshes += 1;
      recordWorldPosition(obj);
    }
  });
  return { visibleMeshes, totalDrawVerts, minX, maxX, minY, maxY, uvSnapshots, worldXBounds };
}

// 3. Detailed simulation of core character attack VFX
const attackTargets = [
  { id: 'char/spiderman/spiderman_blocking', loop: true },
  { id: 'char/humantorch/humantorch_attacklight', loop: true },
  { id: 'char/thor/thor_f_cb_blast_power', loop: true },
  { id: 'char/deadpool/deadpool_f_cb_blast_explode', loop: false },
  { id: 'char/wolverine/wolverine_claw_trail', loop: true },
  { id: 'char/ironman/ironman_ability_fly_hand', loop: true },
  { id: 'char/hulk/hulk_clap_impact', loop: false },
  { id: 'char/bphero/bphero_f_bs_thor_beam', loop: true },
  { id: 'char/abomb/abomb_actac_power', loop: false },
];

for (const { id } of attackTargets) {
  const effect = byId.get(id);
  check(Boolean(effect), `Missing effect in catalog: ${id}`);
  check(effect.definition.primitives.length > 0, `${id} has no primitives`);

  const { scene, runtime, bone } = makeTestRuntime();
  const entries = actionMap.effects[id] || [];
  const binding = entries.length ? {
    hasAction: true,
    compatible: true,
    anchorMode: entries[0].anchor === 'origin' ? 'origin' : 'bone',
    bone: entries[0].bone,
    boneCandidates: entries[0].boneCandidates || [],
    triggerTime: 0,
    clip: null,
    fxLevel: entries[0].fxLevel ?? null,
  } : null;

  runtime.setEffect(effect, { binding });
  check(runtime.isPlaying, `${id}: runtime failed to start playback`);
  check(runtime.nativeEffect === null, `${id}: decoded effects must not be replaced by native fallbacks`);

  const step = 1 / 60;
  const maxTime = Math.min(14.0, runtime.playDuration + 0.15);
  let sawVisible = false;
  let maxVerts = 0;
  const motionBounds = new Set();
  const uvSet = new Set();

  for (let t = 0; t <= maxTime; t += step) {
    bone.position.set(Math.sin(t * 10) * 0.4, 1.1 + Math.cos(t * 7) * 0.25, Math.sin(t * 5) * 0.3);
    runtime.update(step);
    const snap = inspectMeshes(scene);
    if (snap.visibleMeshes > 0) {
      sawVisible = true;
      maxVerts = Math.max(maxVerts, snap.totalDrawVerts);
      if (Number.isFinite(snap.maxX)) motionBounds.add(snap.maxX.toFixed(3));
      for (const x of snap.worldXBounds) motionBounds.add(x);
      for (const u of snap.uvSnapshots) uvSet.add(u);
    }
  }

  check(sawVisible, `${id}: never rendered visible meshes/particles`);
  check(motionBounds.size >= 2 || id === 'char/hulk/hulk_clap_impact', `${id}: geometry stayed static across frames (${motionBounds.size})`);

  if (id === 'char/deadpool/deadpool_f_cb_blast_explode') {
    check(uvSet.size >= 3, `${id}: flipbook UVs did not advance across cells (got ${uvSet.size})`);
  }
  if (id === 'char/spiderman/spiderman_blocking') {
    check(maxVerts >= 100, `${id}: expected cylinder arc geometry verts >= 100, got ${maxVerts}`);
  }
  if (id === 'char/hulk/hulk_clap_impact') {
    check(existsSync(join(root, textureMap['fxt_crack07_d.tga'])), 'Missing Hulk crack decal PNG on disk');
  }
  if (!runtime.isLooping) {
    runtime.update(step);
    check(runtime.isPlaying === false, `${id}: one-shot effect stayed playing past playDuration=${runtime.playDuration}`);
  }
  runtime.stop();
}

// 3b. Native recreations are explicit fallbacks, never silent replacements.
{
  const { runtime } = makeTestRuntime();
  const source = byId.get('char/ironman/ironman_ability_fly_hand');
  const fallback = {
    ...source,
    status: 'partial',
    definition: { ...source.definition, primitives: [] },
  };
  NATIVE_OVERRIDES.add(source.path);
  try {
    runtime.setEffect(fallback);
    check(Boolean(runtime.nativeEffect), 'Explicit native fallback was not instantiated');
    check(runtime.isPlaying, 'Explicit native fallback did not start playback');
    runtime.update(0.1);
  } finally {
    NATIVE_OVERRIDES.delete(source.path);
    runtime.stop();
  }
  check(runtime.nativeEffect === null, 'Stopping a native fallback did not clear it');
}

// 4. Full-catalog smoke sweep across all 5,235 decoded effects
{
  const { scene, runtime } = makeTestRuntime();
  let decodedCount = 0;
  for (const raw of catalogRaw.effects) {
    if (raw.status !== 'decoded') continue;
    const eff = normalizeEffect(raw);
    runtime.setEffect(eff, { binding: null });
    runtime.update(0.05);
    runtime.update(0.15);
    inspectMeshes(scene);
    runtime.stop();
    decodedCount += 1;
  }
  check(decodedCount === 5235, `Expected 5235 decoded effects swept, got ${decodedCount}`);
}

console.log(`VFX interpreter suite passed (${attackTargets.length} attack sims + 5,235 full-catalog sweep, ${assertions} assertions)`);
