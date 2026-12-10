import assert from 'node:assert/strict';
import * as THREE from '../vendor/three.module.js';
import { ActionPlaybackController } from '../src/action-playback.js';
import { RELATIONSHIP_STATUS } from '../src/ready-room-data.js';

let assertions = 0;
function check(condition, message) {
  assertions += 1;
  assert.ok(condition, message);
}

const scene = new THREE.Scene();
const model = new THREE.Group();
const bone = new THREE.Bone();
bone.name = 'Bip01';
model.add(bone);
scene.add(model);
const mixer = new THREE.AnimationMixer(model);
const clip = new THREE.AnimationClip('power_1', 2, [
  new THREE.QuaternionKeyframeTrack('Bip01.quaternion', [0, 2], [0, 0, 0, 1, 0, 0, 0, 1]),
]);
const clips = { power_1: clip };
const makeEffect = (id, delay = 0) => ({
  id,
  name: id,
  path: id,
  character: 'test',
  modelIds: [],
  textures: [],
  status: RELATIONSHIP_STATUS.VERIFIED,
  catalogStatus: 'decoded',
  definition: {
    templates: [{ loopTime: 1, persistLoop: 0 }],
    primitives: [{ type: 21, typeName: 'FXPRIM_TYPE_SOUND', delay, life: 0.5, soundBank: 'test', soundName: 'test' }],
  },
  dependencies: { sounds: [], unresolved: [] },
});
const first = makeEffect('fx_first', 0.2);
const second = makeEffect('fx_second', 0.6);
const characterSet = {
  id: 'test',
  effects: [first, second],
  props: [],
};
const action = {
  name: 'power_1',
  duration: 2,
  effects: [
    { effectId: first.id, binding: { actor: 'test', clip: 'power_1', time: 0.2, anchor: 'origin', sourcePath: 'powerstyles/test.muc' } },
    { effectId: second.id, binding: { actor: 'test', clip: 'power_1', time: null, anchor: 'origin', sourcePath: 'powerstyles/test.muc' } },
  ],
};

const controller = new ActionPlaybackController({
  scene,
  camera: new THREE.PerspectiveCamera(),
  gltfLoader: null,
  getModel: () => model,
  getMixer: () => mixer,
  getAnimClips: () => clips,
  textureMap: {},
  modelMap: {},
  soundMap: {},
  THREE,
});
controller.load(characterSet, action);
let state = controller.getState();
check(state.duration === 2, 'Shared duration must cover the authentic clip');
check(state.workers.length === 2, 'Multiple simultaneous VFX bindings must get independent runtimes');
check(state.tracks.some((track) => track.kind === 'vfx' && track.start === 0.2), 'Known VFX trigger time must be preserved');
check(state.issues.some((issue) => issue.code === 'timing_unresolved_preview_zero'), 'Unknown timing must be reported, not presented as authentic');

controller.play();
controller.update(0.5);
state = controller.getState();
check(Math.abs(state.time - 0.5) < 1e-9, 'Playback must advance the shared clock');
check(Math.abs(controller.animationAction.time - 0.5) < 1e-9, 'Animation action must follow the shared clock');
check(Math.abs(state.workers[0].runtime.elapsed - 0.3) < 1e-9, 'First VFX must use trigger-relative time');
check(Math.abs(state.workers[1].runtime.elapsed - 0.5) < 1e-9, 'Preview VFX must use the declared zero-time fallback');

controller.pause();
controller.seek(1.5);
state = controller.getState();
check(state.playing === false && Math.abs(state.time - 1.5) < 1e-9, 'Seek must pause at the requested shared time');
check(Math.abs(controller.animationAction.time - 1.5) < 1e-9, 'Seek must update the AnimationMixer pose');

const firstTrack = state.tracks.find((track) => track.kind === 'vfx' && track.start === 0.2);
controller.setTrackMuted(firstTrack.id, true);
check(state.workers[0].runtime.root.visible === false, 'Muted VFX track must hide its runtime root');
controller.setTrackMuted(firstTrack.id, false);
check(state.workers[0].runtime.root.visible === true, 'Unmuted VFX track must restore its runtime root');

controller.seek(1.9);
controller.setLoop(true);
controller.play();
controller.update(0.2);
state = controller.getState();
check(state.time < 0.2 && state.playing === true, 'Shared loop must wrap the complete action');

const roots = state.workers.map((worker) => worker.runtime.root);
controller.dispose();
check(roots.every((root) => root.parent === null), 'Dispose must remove every VFX root from the scene');

console.log(`Ready Room action playback suite passed (${assertions} assertions)`);
