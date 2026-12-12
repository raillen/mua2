// Focused regressions for VFX timeline, child effects, fallbacks and runtime safety.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from '../vendor/three.module.js';
import {
  VfxRuntime,
  filterEffectPrimitives,
  mergeRecreatedEffects,
  normalizeEffect,
  resolveBlendMode,
  createDistortionRefractionMaterial,
  DISTORTION_REFRACTION_STRENGTH,
  distortionSceneState,
  hasVisibleDistortionMeshes,
} from '../src/vfx.js';

const here = dirname(fileURLToPath(import.meta.url));
const viewerRoot = resolve(here, '..');

let assertions = 0;
function check(condition, message) {
  assertions += 1;
  if (!condition) throw new Error(message);
}

function primitive(overrides = {}) {
  return {
    type: 3,
    typeName: 'FXPRIM_TYPE_SPRITE',
    count: 1,
    life: 1,
    delay: 0,
    rqSize: [0, 0, 1, 0, 100],
    rqAlpha: [0, 0, 1, 0, 1],
    rqLength: [0, 0, 1, 0, 100],
    colors: { start1: '0xffffffff', mid1: '0xffffffff', end1: '0xffffffff' },
    blendMode: 1,
    shaderTextures: ['procedural:glow'],
    flags: { primitive: '0x00000000', primitive2: '0x00000000', spawn: '0x00000000' },
    renderFlags: {},
    ...overrides,
  };
}

function effect(primitives, overrides = {}) {
  return {
    id: 'test/effect',
    path: 'test/effect.igz',
    name: 'Test effect',
    category: 'test',
    character: null,
    modelIds: [],
    textures: [],
    status: 'decoded',
    unsupported: [],
    definition: {
      templates: [{ loopTime: 1, randLoopTime: 0, persistLoop: 0, poolID: 0 }],
      primitives,
    },
    ...overrides,
  };
}

function makeRuntime(options = {}) {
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
  const texture = new THREE.Texture();
  texture.image = { width: 256, height: 256 };
  const runtime = new VfxRuntime({
    scene,
    camera,
    getModel: () => actor,
    getAnimClips: () => null,
    THREE,
    ...options,
  });
  runtime.textureLoader = { load: () => texture };
  runtime.textureMap = {};
  runtime.effectsById = new Map();
  return { scene, camera, actor, bone, texture, runtime };
}

// 1. Duration comes from resolved instances, including cloud life scaling.
{
  const { runtime } = makeRuntime();
  runtime.setEffect(effect([primitive({
    type: 2,
    typeName: 'FXPRIM_TYPE_PARTICLE_CLOUD',
    count: 2,
    delay: 0.5,
    life: 1,
    particleSpawnTime: 2,
    particleTravelTime: 1,
    particleLifeScale: 2,
  })]));
  const end = runtime.runners[0].getEndTime();
  check(runtime.duration === end, 'Runtime duration must equal the resolved runner end');
  check(end >= 2.5 && end <= 4.5, `Cloud duration ignored spawn/travel/life scale: ${end}`);
  runtime.stop();
}

// 2. Zero count/life and short template loops keep their authored meaning.
{
  const { runtime } = makeRuntime();
  runtime.setEffect(effect([primitive({ count: 0, life: 0 })], {
    definition: {
      templates: [{ loopTime: 0.1, randLoopTime: 0, persistLoop: 0, poolID: 0 }],
      primitives: [primitive({ count: 0, life: 0 })],
    },
  }));
  check(runtime.loopTime === 0.1, `Short loop was stretched: ${runtime.loopTime}`);
  runtime.update(0.05);
  let visible = 0;
  runtime.root.traverse((obj) => { if (obj.isMesh && obj.visible && obj.geometry.drawRange.count > 0) visible += 1; });
  check(visible === 0, 'count=0 primitive became visible');
  runtime.stop();
}

// 3. fxLevel must not show explicitly masked primitives when none match.
{
  const masked = primitive({ flags: { primitive: '0x01000000', primitive2: '0x00000000', spawn: '0x00000000' } });
  check(filterEffectPrimitives([masked], { fxLevel: 1 }).length === 0, 'All-masked fxLevel fell back to visible');
}

// 3b. Runtime falls back to unfiltered prims when the binding fxLevel matches none
// (flameon: prims only carry the level-6 mask bit, catalog entry is level 1).
{
  const { runtime } = makeRuntime();
  const masked = primitive({ flags: { primitive: '0xdf000000', primitive2: '0x00000000', spawn: '0x00000000' } });
  runtime.setEffect(effect([masked]), {
    binding: { hasAction: true, compatible: true, anchorMode: 'bone', bone: 'Bip01 Spine2', fxLevel: 1, triggerTime: 0 },
  });
  check(runtime.isPlaying && runtime.runners.length === 1, 'fxLevel mismatch must fall back to unfiltered prims instead of invisible effect');
  runtime.stop();
}

// 3c. LIGHT intensity is clamped and decay is legacy-linear (no physical blowout).
{
  const { runtime } = makeRuntime();
  runtime.setEffect(effect([primitive({
    type: 15,
    typeName: 'FXPRIM_TYPE_LIGHT',
    lightIntensity: [0, 0, 100, 0, 100, 0, 0, 0],
    rqAlpha: [0, 0, 1, 0, 1],
  })]));
  const light = runtime.runners[0].mesh;
  check(light.decay === 1, `LIGHT decay must be legacy-linear, got ${light.decay}`);
  runtime.update(0.5);
  check(light.intensity <= 8, `LIGHT intensity must be clamped, got ${light.intensity}`);
  runtime.stop();
}

// 3d. ScreenDistortion alpha cap and HDR/screenflash opacity caps.
{
  const { runtime } = makeRuntime();
  runtime.setEffect(effect([primitive({ shaderName: 'ScreenDistortion', rqAlpha: [0, 0, 1, 0, 1] })]));
  check(runtime.runners[0]._evalAlpha(0.5, 1, 0.5) <= 0.15, 'Distortion alpha must stay subtle (no refraction pass)');
  runtime.stop();

  const hdr = makeRuntime();
  hdr.runtime.setEffect(effect([primitive({
    type: 23, typeName: 'FXPRIM_TYPE_HDR', rqAlpha: [0, 0, 1, 0, 1],
  })]));
  hdr.runtime.update(0.5);
  const flashOpacity = hdr.runtime.runners[0].mesh.material.opacity;
  check(flashOpacity <= 0.35, `HDR flash opacity must be capped, got ${flashOpacity}`);
  hdr.runtime.stop();
}

// 3e. ScreenDistortion refraction (Fase C-1): quad pools with a resolved
// distortion texture use the refraction ShaderMaterial; without one they keep
// the additive fallback and its alpha cap (3d).
{
  check(createDistortionRefractionMaterial(THREE, {}) === null, 'Refraction material must require a distortion texture');
  check(createDistortionRefractionMaterial({}, { distortTexture: new THREE.Texture() }) === null, 'Refraction material must require ShaderMaterial support');
  const distortTex = new THREE.Texture();
  const maskTex = new THREE.Texture();
  const mat = createDistortionRefractionMaterial(THREE, { distortTexture: distortTex, maskTexture: maskTex });
  check(mat instanceof THREE.ShaderMaterial, 'Refraction material must be a ShaderMaterial');
  check(mat.uniforms.tScene === distortionSceneState.sceneUniform, 'Refraction tScene uniform must be the shared scene entry');
  check(mat.uniforms.tDistort.value === distortTex && mat.uniforms.tMask.value === maskTex, 'Refraction uniforms must bind distort/mask textures');
  check(mat.uniforms.uHasMask.value === 1, 'Refraction with mask must set uHasMask=1');
  check(mat.uniforms.uStrength.value === DISTORTION_REFRACTION_STRENGTH, 'Refraction strength must be the catalog constant');
  check(mat.fragmentShader.includes('<tonemapping_fragment>') && mat.fragmentShader.includes('tScene'), 'Refraction shader must convert output only outside render targets');
  const noMask = createDistortionRefractionMaterial(THREE, { distortTexture: distortTex });
  check(noMask.uniforms.uHasMask.value === 0, 'Refraction without mask must set uHasMask=0 (edge feather only)');

  const ctx = makeRuntime();
  ctx.runtime.textureMap = {
    'materials/effects/distortion/fxt_distort_ring01.tga': 'assets/vfx/textures/ring01.png',
    'textures/nextgen/distort_mask1.tga': 'assets/vfx/textures/mask1.png',
  };
  ctx.runtime.setEffect(effect([primitive({
    shaderName: 'ScreenDistortion',
    count: 2,
    rqAlpha: [0, 0, 1, 0, 1],
    scrollVelocity: [0.5, 0.25, 0],
    shaderTextures: ['materials/effects/misc/fxt_default_d.tga'],
    shaderTextureSlots: { '0': 'textures/nextgen/distort_mask1.tga', '1': 'materials/effects/distortion/fxt_distort_ring01.tga' },
  })]));
  const runner = ctx.runtime.runners[0];
  check(Boolean(runner.distortionTexture), 'Runner must resolve the distortion vector texture from slots');
  check(Boolean(runner.maskTexture), 'Runner must resolve the mask texture from slots');
  check(Boolean(runner.refractionMaterial), 'Quad-pool distortion runner must get a refraction material');
  check(runner.refractionMaterial.uniforms.tMask.value === runner.maskTexture, 'Runner refraction must bind the resolved mask');
  check(distortionSceneState.meshes.has(runner.mesh), 'Refraction mesh must register for the scene snapshot');
  check(runner._evalAlpha(0.5, 1, 0.5) > 0.15, 'Refraction alpha must not keep the additive 0.15 blowout cap');
  ctx.runtime.update(0.1);
  check(runner.refractionMaterial.uniforms.uUvOffset.value.x > 0, 'Scroll must sync into refraction UV offset uniform');
  let chain = runner.mesh;
  while (chain) { chain.visible = true; chain = chain.parent; }
  check(hasVisibleDistortionMeshes(), 'Visible refraction mesh must report snapshot need');
  runner.mesh.visible = false;
  check(!hasVisibleDistortionMeshes(), 'Hidden refraction mesh must not need a snapshot');
  const meshRef = runner.mesh;
  ctx.runtime.stop();
  check(!distortionSceneState.meshes.has(meshRef), 'Dispose must unregister the refraction mesh');
}

// 3f. ScreenDistortion refraction Fase C-1b: CYLINDER/LINE/TRAIL quad-mesh
// modes get per-instance refraction materials + vertex color alpha; sprites
// that would fall to single_sprite are forced into the quad pool.
{
  const slots = { '0': 'textures/nextgen/distort_mask1.tga', '1': 'materials/effects/distortion/fxt_distort_ring01.tga' };
  const setup = (prim) => {
    const ctx = makeRuntime();
    ctx.runtime.textureMap = {
      'materials/effects/distortion/fxt_distort_ring01.tga': 'assets/vfx/textures/ring01.png',
      'textures/nextgen/distort_mask1.tga': 'assets/vfx/textures/mask1.png',
    };
    ctx.runtime.setEffect(effect([prim]));
    return { ...ctx, runner: ctx.runtime.runners[0] };
  };

  // CYLINDER: per-instance refraction materials, registered submeshes, scroll
  // synced to every material, vertex-color alpha without the additive cap.
  {
    const { runtime, runner } = setup(primitive({
      typeName: 'FXPRIM_TYPE_CYLINDER', count: 2, shaderName: 'ScreenDistortion',
      shaderTextureSlots: slots, rqAlpha: [0, 0, 1, 0, 1], scrollVelocity: [0.5, 0.25, 0],
    }));
    check(runner.renderMode === 'cylinder', 'C-1b cylinder renderMode changed');
    check(runner.refractionMaterials.length === 2, 'Cylinder must register one refraction material per instance');
    check(runner.subMeshes.every((s) => s.material.isShaderMaterial), 'Cylinder submeshes must use refraction ShaderMaterial');
    check(runner.subMeshes.every((s) => distortionSceneState.meshes.has(s)), 'Cylinder submeshes must register for the snapshot');
    check(runner.subMeshes.every((s) => s.geometry.attributes.color?.itemSize === 4), 'Cylinder geometry must carry vec4 color');
    runtime.update(0.1);
    check(runner.refractionMaterials.every((m) => m.uniforms.uUvOffset.value.x > 0), 'Cylinder scroll must sync to every refraction material');
    check(runner.subMeshes[0].geometry.attributes.color.array[3] > 0.15, 'Cylinder vertex alpha must not keep the additive cap');
    const subs = [...runner.subMeshes];
    runtime.stop();
    check(subs.every((s) => !distortionSceneState.meshes.has(s)), 'Cylinder dispose must unregister submeshes');
  }

  // LINE (ribbon): same refraction wiring on ribbon submeshes.
  {
    const { runtime, runner } = setup(primitive({
      typeName: 'FXPRIM_TYPE_LINE', count: 1, shaderName: 'ScreenDistortion',
      shaderTextureSlots: slots, rqAlpha: [0, 0, 1, 0, 1],
    }));
    check(runner.renderMode === 'ribbon', 'C-1b ribbon renderMode changed');
    check(runner.subMeshes[0].material.isShaderMaterial, 'Ribbon submesh must use refraction ShaderMaterial');
    check(distortionSceneState.meshes.has(runner.subMeshes[0]), 'Ribbon submesh must register for the snapshot');
    runtime.update(0.1);
    check(runner.subMeshes[0].geometry.attributes.color.array[3] > 0.15, 'Ribbon vertex alpha must not keep the additive cap');
    runtime.stop();
  }

  // TRAIL: single refraction mesh with vec4 color written from trail alpha.
  {
    const { runtime, runner, bone } = setup(primitive({
      typeName: 'FXPRIM_TYPE_TRAIL', count: 1, shaderName: 'ScreenDistortion',
      shaderTextureSlots: slots, rqAlpha: [0, 0, 1, 0, 1],
    }));
    check(runner.renderMode === 'trail', 'C-1b trail renderMode changed');
    check(runner.mesh.material.isShaderMaterial, 'Trail mesh must use refraction ShaderMaterial');
    check(runner.mesh.geometry.attributes.color?.itemSize === 4, 'Trail geometry must carry vec4 color');
    check(distortionSceneState.meshes.has(runner.mesh), 'Trail mesh must register for the snapshot');
    runtime.update(0.05);
    bone.position.set(0.4, 1.1, 0); bone.updateMatrixWorld(true);
    runtime.update(0.05);
    bone.position.set(0.8, 1.1, 0); bone.updateMatrixWorld(true);
    runtime.update(0.05);
    check(runner.mesh.geometry.attributes.color.array[3] > 0.15, 'Trail vertex alpha must not keep the additive cap');
    const meshRef = runner.mesh;
    runtime.stop();
    check(!distortionSceneState.meshes.has(meshRef), 'Trail dispose must unregister the mesh');
  }

  // SPRITE count=1 with distortion texture: forced to quad pool (refraction),
  // never single_sprite.
  {
    const { runner } = setup(primitive({
      count: 1, shaderName: 'ScreenDistortion', shaderTextureSlots: slots,
      shaderTextures: ['materials/effects/misc/fxt_default_d.tga'],
    }));
    check(runner.renderMode === 'quad_pool', 'Distortion sprite must use quad pool for refraction');
    check(Boolean(runner.refractionMaterial), 'Forced quad-pool sprite must get a refraction material');
  }

  // Fallback preserved: cylinder distortion without a distortion texture
  // keeps MeshBasicMaterial, the alpha cap and no snapshot registration.
  {
    const { runtime, runner } = setup(primitive({
      typeName: 'FXPRIM_TYPE_CYLINDER', count: 1, shaderName: 'ScreenDistortion', rqAlpha: [0, 0, 1, 0, 1],
    }));
    check(!runner.refractionMaterial, 'Cylinder without distortion texture must not refract');
    check(runner.subMeshes[0].material.isMeshBasicMaterial, 'Cylinder fallback must keep MeshBasicMaterial');
    check(!distortionSceneState.meshes.has(runner.subMeshes[0]), 'Cylinder fallback must not register for the snapshot');
    check(runner._evalAlpha(0.5, 1, 0.5) <= 0.15, 'Cylinder fallback must keep the additive alpha cap');
    runtime.stop();
  }
}

// 4. Child effect IDs normalize and children hide recursively at completion.
{
  const { runtime } = makeRuntime();
  const parent = effect([primitive({
    life: 0.1,
    rvOrigin: [10, 0, 0],
    deathFx: 'CHAR/TEST/CHILD.IGZ',
  })], { id: 'test/parent', path: 'test/parent.igz' });
  const child = effect([primitive({ life: 0.2, rqSize: [0, 0, 0.5, 0, 10] })], {
    id: 'char/test/child',
    path: 'char/test/child.igz',
  });
  runtime.effectsById = new Map([[child.id, child]]);
  runtime.setEffect(parent);
  check(runtime.runners[0].childRunners.length === 1, 'Case/path-normalized deathFx did not resolve');
  runtime.update(0.2);
  check(runtime.runners[0].childRunners[0].runner.mesh.position.x > 0.1, 'Death child did not inherit the emitter endpoint');
  runtime.update(1.1);
  check(!runtime.isPlaying, 'Runtime did not finish after parent and death child');
  check(runtime.runners[0].childRunners[0].runner.mesh.visible === false, 'Child mesh remained visible after completion');
  runtime.stop();
}

// 5. Non-finite delta cannot poison the timeline or geometry.
{
  const { runtime } = makeRuntime();
  runtime.setEffect(effect([primitive({ rvVelocity: [10, 0, 0] })]));
  runtime.update(Number.NaN);
  check(runtime.elapsed === 0, 'NaN delta changed elapsed');
  runtime.update(0.1);
  const positions = runtime.runners[0].mesh.geometry.attributes.position.array;
  check(Array.from(positions).every(Number.isFinite), 'NaN delta contaminated geometry');
  runtime.stop();
}

// 6. A paused authentic animation freezes its VFX instead of free-running.
{
  const action = { time: 0.5, getClip: () => ({ name: 'attack' }) };
  const { runtime } = makeRuntime({
    getCurrentAction: () => action,
    getAnimClips: () => ({ attack: {} }),
    getAnimPlaying: () => false,
  });
  runtime.setEffect(effect([primitive()]), { binding: { compatible: true, clip: 'attack', triggerTime: 0, anchorMode: 'model' } });
  runtime.elapsed = 0.5;
  runtime.update(0.1);
  check(runtime.elapsed === 0.5, `Paused animation advanced VFX to ${runtime.elapsed}`);
  runtime.stop();
}

// 7. Blend modes follow the documented enum contract.
{
  const mock = { AdditiveBlending: 201, MultiplyBlending: 204, SubtractiveBlending: 205, NormalBlending: 200 };
  check(resolveBlendMode(2, mock) === mock.MultiplyBlending, 'Mode 2 must multiply');
  check(resolveBlendMode(4, mock) === mock.AdditiveBlending, 'Mode 4 distortion approximation must be additive');
}

// 8. Full texture paths win over colliding basenames; missing assets get semantic recreations.
{
  const { runtime } = makeRuntime();
  runtime.textureMap = {
    'textures/nextgen/fire4.tga': 'assets/vfx/textures/correct.png',
    'fire4.tga': 'assets/vfx/textures/wrong.png',
  };
  check(runtime.resolveTexturePath(['textures/nextgen/fire4.tga']) === 'assets/vfx/textures/correct.png', 'Basename collision chose the wrong texture');
  check(runtime.resolveTexturePath(['textures/flame2.tga']) === 'procedural:flame', 'Missing flame texture did not use procedural recreation');
  check(runtime.resolveTexturePath(['textures/shckbnd4.tga']) === 'procedural:lightning', 'Missing shock texture did not use procedural recreation');
}

// 9. Screen sprites are parented to the scene, not the world-anchored effect root.
{
  const { scene, runtime } = makeRuntime();
  runtime.setEffect(effect([primitive({ type: 24, typeName: 'FXPRIM_TYPE_SCREEN_SPRITE' })]));
  check(runtime.runners[0].screenSpace === true, 'SCREEN_SPRITE was not marked screen-space');
  check(runtime.runners[0].mesh.parent === scene, 'SCREEN_SPRITE was parented to the effect root');
  runtime.stop();
}

// 10. timeToAct is honored when actOnTime is set.
{
  const { runtime } = makeRuntime();
  runtime.setEffect(effect([primitive({
    type: 12,
    typeName: 'FXPRIM_TYPE_HAVOKMODEL',
    timeToAct: 0.3,
    renderFlags: { actOnTime: true },
  })]));
  check(runtime.runners[0].delay === 0.3, `timeToAct ignored: ${runtime.runners[0].delay}`);
  runtime.stop();
}

// 11. Sound variants are selected and the owned audio stops at primitive death.
{
  const { runtime } = makeRuntime();
  const calls = [];
  let paused = false;
  runtime.playSound = (bank, name) => {
    calls.push({ bank, name });
    return { pause: () => { paused = true; } };
  };
  runtime.setEffect(effect([primitive({
    type: 21,
    typeName: 'FXPRIM_TYPE_SOUND',
    life: 0.1,
    soundBank: 'test_bank',
    soundName: 'base',
    soundVariants: ['variant_a', 'variant_b'],
  })]));
  const runner = runtime.runners[0];
  runner.update(0.05, 0.05);
  check(calls.length === 1 && calls[0].name.startsWith('variant_'), 'Decoded sound variant was not selected');
  runner.update(0.2, 0.1);
  check(paused, 'Sound was not stopped when its primitive ended');
  runtime.stop();
}

// 12. Recreated combat effects only replace empty/missing authentic entries.
{
  const authentic = JSON.parse(gunzipSync(readFileSync(join(viewerRoot, 'assets/vfx/effects.json.gz'))).toString('utf8')).effects.map(normalizeEffect);
  const overlay = JSON.parse(readFileSync(join(viewerRoot, 'assets/vfx/recreated.json'), 'utf8'));
  const merged = mergeRecreatedEffects(authentic, overlay.effects);
  const authenticDecoded = new Set(authentic.filter((entry) => entry.status === 'decoded').map((entry) => entry.id));
  check(overlay.format === 'mua2-vfx-recreated-v1', 'Recreation overlay format mismatch');
  check(overlay.effects.length >= 60, `Expected broad combat recovery, got ${overlay.effects.length}`);
  check(overlay.effects.every((entry) => entry.recreated && entry.definition.primitives.length > 0), 'Recreation lacks provenance or primitives');
  check(overlay.effects.every((entry) => !authenticDecoded.has(entry.id)), 'Recreation attempted to replace a decoded authentic effect');
  check(merged.length === authentic.length + overlay.effects.filter((entry) => !authentic.some((item) => item.id === entry.id)).length, 'Merged catalog count mismatch');

  const recovered = merged.find((entry) => entry.id === 'char/shared/shared_f_dc_charge_loop');
  check(Boolean(recovered?.recreated), 'Shared fusion charge loop was not recovered');
  const { scene, bone, runtime } = makeRuntime();
  runtime.setEffect(recovered);
  runtime.update(0.2);
  check(runtime.isPlaying && runtime.runners.length > 0, 'Recovered fusion charge loop did not start');
  runtime.stop();

  for (const raw of overlay.effects) {
    const recreatedEffect = normalizeEffect(raw);
    runtime.setEffect(recreatedEffect);
    runtime.pause();
    runtime.syncAnimation = false;
    runtime.isPlaying = true;
    let sawVisible = false;
    runtime.elapsed = 0;
    for (let step = 0; step < 24; step += 1) {
      const time = step * 0.1;
      bone.position.set(Math.sin(time * 8) * 0.5, 1.1 + Math.cos(time * 6) * 0.2, Math.sin(time * 5) * 0.3);
      bone.updateMatrixWorld(true);
      runtime.update(0.1);
      scene.traverse((obj) => {
        if (obj.visible && ((obj.isMesh && obj.geometry.drawRange.count > 0) || obj.isSprite || obj.isLight)) sawVisible = true;
      });
    }
    check(sawVisible, `${recreatedEffect.id}: recreation never became visible`);
    runtime.stop();
  }
}

// 13. Missing source models receive semantic procedural meshes instead of 404s.
{
  const { runtime } = makeRuntime();
  let loaded = null;
  runtime.loadVfxModel('models/effects/hawkeye_arrow.igb', (model) => { loaded = model; });
  check(Boolean(loaded) && loaded.children.length >= 2, 'Missing arrow model did not receive a procedural recreation');
  let rubble = null;
  runtime.loadVfxModel('models/chunks/unknown_rubble.igb', (model) => { rubble = model; });
  check(Boolean(rubble) && rubble.children.length === 1, 'Missing chunk model did not receive a procedural recreation');
}

console.log(`VFX runtime regressions passed (${assertions} assertions)`);
