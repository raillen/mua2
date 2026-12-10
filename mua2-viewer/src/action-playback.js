import { VfxRuntime } from './vfx.js';
import { RELATIONSHIP_STATUS } from './ready-room-data.js';
import { buildAnimationCycles, resolveCycleId } from './animation-cycles.js';

/**
 * Funde clips THREE de um ciclo (início → loop → fim) em um único clip, com os
 * tempos deslocados por fase. Na fronteira entre fases prevalece o key da
 * fase seguinte (mesma regra do merge de exportação em animation-cycles.js).
 */
function mergeThreeClips(THREE, clips) {
  const byTrack = new Map();
  let offset = 0;
  for (const clip of clips) {
    for (const track of clip.tracks || []) {
      const times = Array.from(track.times || []);
      const values = Array.from(track.values || []);
      if (!times.length) continue;
      const stride = values.length / times.length;
      if (!Number.isInteger(stride) || stride <= 0) continue;
      if (!byTrack.has(track.name)) {
        byTrack.set(track.name, { ctor: track.constructor, times: [], values: [], stride });
      }
      const entry = byTrack.get(track.name);
      for (let i = 0; i < times.length; i++) {
        const time = offset + times[i];
        const value = values.slice(i * stride, (i + 1) * stride);
        const last = entry.times.length - 1;
        if (last >= 0 && Math.abs(entry.times[last] - time) < 1e-9) {
          entry.values.splice(last * stride, stride, ...value);
        } else {
          entry.times.push(time);
          entry.values.push(...value);
        }
      }
    }
    offset += clip.duration || 0;
  }
  const tracks = [...byTrack.entries()].map(([name, entry]) => new entry.ctor(name, entry.times, entry.values));
  return tracks.length ? new THREE.AnimationClip(clips[0].name, offset, tracks) : null;
}

function finiteTime(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function runtimeBinding(entry) {
  const hasKnownTime = finiteTime(entry.time);
  const persistent = entry.time < 0 || Boolean(entry.persistent);
  return {
    hasAction: true,
    compatible: true,
    actor: entry.actor || null,
    clip: entry.clip || null,
    // A null/negative source time has no authenticated runtime timestamp. Zero
    // is used only as a visible preview fallback and reported as Partial.
    triggerTime: hasKnownTime ? entry.time : 0,
    persistent,
    anchorMode: entry.anchor === 'origin' ? 'origin' : entry.anchor === 'model' ? 'model' : entry.anchor === 'bone' ? 'bone' : null,
    bone: entry.bone || null,
    boneCandidates: entry.boneCandidates || [],
    bolt: entry.bolt || null,
    fxLevel: entry.fxLevel ?? null,
    timingStatus: hasKnownTime ? RELATIONSHIP_STATUS.VERIFIED : RELATIONSHIP_STATUS.PARTIAL,
  };
}

function effectTrackKind(entry) {
  if (entry.recipient === 'projectile' || /projectile/i.test(entry.kind || '')) return 'projectiles';
  return 'vfx';
}

function primitiveEvents(effect, binding, triggerTime) {
  const events = [];
  for (const primitive of effect.definition?.primitives || []) {
    const start = triggerTime + (Number(primitive.delay) || 0);
    if (primitive.soundBank || primitive.soundName) {
      events.push({
        id: `audio:${effect.id}:${start}:${primitive.soundName || primitive.soundBank}`,
        kind: 'audio',
        label: primitive.soundName || primitive.soundBank,
        start,
        end: null,
        status: RELATIONSHIP_STATUS.PARTIAL,
        effectId: effect.id,
      });
    }
    if (Number(primitive.shakeScale) > 0) {
      events.push({
        id: `shake:${effect.id}:${start}`,
        kind: 'camera-shake',
        label: `Camera shake ${primitive.shakeScale}`,
        start,
        end: null,
        status: RELATIONSHIP_STATUS.VERIFIED,
        effectId: effect.id,
      });
    }
  }
  return events;
}

/** One shared clock for the character clip, VFX workers, props and events. */
export class ActionPlaybackController {
  constructor({
    scene = null,
    camera = null,
    gltfLoader = null,
    getModel = () => null,
    getMixer = () => null,
    getAnimClips = () => ({}),
    attachmentManager = null,
    textureMap = {},
    modelMap = {},
    soundMap = {},
    textureCache = null,
    modelCache = null,
    nativeEffectFactory = null,
    THREE = null,
    onState = () => {},
  } = {}) {
    this.scene = scene;
    this.camera = camera;
    this.gltfLoader = gltfLoader;
    this.getModel = getModel;
    this.getMixer = getMixer;
    this.getAnimClips = getAnimClips;
    this.attachmentManager = attachmentManager;
    this.resources = { textureMap, modelMap, soundMap, textureCache, modelCache, nativeEffectFactory };
    this.THREE = THREE;
    this.onState = onState;
    this.runtimePool = [];
    this.workers = [];
    this.tracks = [];
    this.issues = [];
    this.animationAction = null;
    this.characterSet = null;
    this.action = null;
    this.time = 0;
    this.duration = 0;
    this.playing = false;
    this.loop = true;
    this.loopStart = 0;
    this.loopEnd = 0;
    this.speed = 1;
    this.audioEnabled = true;
    this.mutedTracks = new Set();
    this.soloTracks = new Set();
  }

  _emit() {
    this.onState(this.getState());
  }

  _acquireRuntime() {
    let runtime = this.runtimePool.find((candidate) => !candidate.activeEffect);
    if (!runtime) {
      runtime = new VfxRuntime({
        scene: this.scene,
        camera: this.camera,
        gltfLoader: this.gltfLoader,
        getModel: this.getModel,
        getAnimClips: this.getAnimClips,
        ...this.resources,
        THREE: this.THREE,
      });
      this.runtimePool.push(runtime);
    }
    runtime.syncAnimation = false;
    runtime.setSpeed(1);
    runtime.setReversed(false);
    runtime.root.visible = true;
    return runtime;
  }

  load(characterSet, action) {
    this.stop();
    this.characterSet = characterSet;
    this.action = action;
    this.issues = [];
    this.tracks = [];
    this.workers = [];
    this.time = 0;
    this.loop = true;
    this.speed = 1;
    this.cycleDef = null;
    this._mergedClip = null;

    // Ação de um ciclo início→loop→fim: prévia usa o clip fundido e o
    // loop (loopStart/loopEnd abaixo) no segmento de loop — como no jogo,
    // segurar repete o loop; desligar atravessa o ciclo inteiro uma vez.
    const clipsMap = this.getAnimClips() || {};
    let playbackClip = action ? clipsMap[action.name] || null : null;
    let playbackDuration = Number(action?.duration) || 0;
    if (action && this.THREE) {
      const cycleIndex = buildAnimationCycles(Object.keys(clipsMap));
      const cycleId = resolveCycleId(cycleIndex, action.name);
      const def = cycleId ? cycleIndex.byId.get(cycleId) : null;
      const parts = def ? def.parts.map((part) => clipsMap[part]).filter(Boolean) : [];
      if (def && parts.length === def.parts.length) {
        const merged = mergeThreeClips(this.THREE, parts);
        if (merged) {
          merged.name = def.id;
          this.cycleDef = def;
          this._mergedClip = merged;
          playbackClip = merged;
          playbackDuration = merged.duration;
        }
      }
    }
    this.duration = playbackDuration;

    if (!action || !this.getMixer?.() || !playbackClip) {
      this.issues.push({ code: 'animation_clip_unavailable', severity: 'blocker', clip: action?.name || null });
      this._emit();
      return false;
    }

    const mixer = this.getMixer();
    mixer.stopAllAction();
    this.animationAction = mixer.clipAction(playbackClip);
    this.animationAction.reset().play();
    this.animationAction.enabled = true;
    this.tracks.push({
      id: 'character-animation',
      kind: 'character-animation',
      label: 'Character Animation',
      start: 0,
      end: playbackDuration,
      status: RELATIONSHIP_STATUS.VERIFIED,
    });

    const effectsById = new Map((characterSet.effects || []).map((effect) => [effect.id, effect]));
    for (const actionEffect of action.effects || []) {
      const effect = effectsById.get(actionEffect.effectId);
      const entry = actionEffect.binding || {};
      const binding = runtimeBinding(entry);
      if (!effect?.definition || !binding.anchorMode) {
        this.issues.push({
          code: effect ? 'effect_anchor_unresolved' : 'effect_definition_missing',
          severity: effect ? 'warning' : 'blocker',
          effectId: actionEffect.effectId,
        });
        continue;
      }
      if (binding.timingStatus !== RELATIONSHIP_STATUS.VERIFIED) {
        this.issues.push({
          code: 'timing_unresolved_preview_zero',
          severity: 'warning',
          effectId: effect.id,
          sourceTime: entry.time ?? null,
        });
      }
      const runtime = this._acquireRuntime();
      runtime.setEffect(effect, { binding });
      runtime.syncAnimation = false;
      runtime.isLooping = false;
      runtime.pause();
      runtime.audioEnabled = this.audioEnabled;
      const triggerTime = binding.triggerTime;
      const worker = {
        id: `vfx:${effect.id}:${this.workers.length}`,
        runtime,
        effect,
        binding,
        triggerTime,
        duration: runtime.playDuration,
        trackKind: effectTrackKind(entry),
      };
      this.workers.push(worker);
      this.duration = Math.max(this.duration, triggerTime + worker.duration);
      this.tracks.push({
        id: worker.id,
        kind: worker.trackKind,
        label: effect.name || effect.id,
        start: triggerTime,
        end: triggerTime + worker.duration,
        status: binding.timingStatus === RELATIONSHIP_STATUS.VERIFIED && effect.status === RELATIONSHIP_STATUS.VERIFIED
          ? RELATIONSHIP_STATUS.VERIFIED
          : RELATIONSHIP_STATUS.PARTIAL,
        effectId: effect.id,
        worker,
      });
      this.tracks.push(...primitiveEvents(effect, binding, triggerTime));
      if (binding.anchorMode === 'bone') {
        this.tracks.push({
          id: `attachment:${worker.id}`,
          kind: 'attachments',
          label: binding.bone || 'Attachment',
          start: triggerTime,
          end: triggerTime + worker.duration,
          status: runtime.attachmentBone ? RELATIONSHIP_STATUS.VERIFIED : RELATIONSHIP_STATUS.UNRESOLVED,
          worker,
        });
      }
      if (finiteTime(entry.time) && entry.trigger) {
        this.tracks.push({
          id: `gameplay:${worker.id}:${entry.trigger}`,
          kind: 'gameplay',
          label: entry.trigger,
          start: triggerTime,
          end: null,
          status: RELATIONSHIP_STATUS.VERIFIED,
          effectId: effect.id,
        });
      }
    }

    const props = this.attachmentManager?.list?.() || [];
    if (props.length) {
      this.tracks.push({
        id: 'props',
        kind: 'props',
        label: 'Props & Equipment',
        start: 0,
        end: this.duration,
        status: props.some((prop) => prop.status === RELATIONSHIP_STATUS.VERIFIED)
          ? RELATIONSHIP_STATUS.PARTIAL
          : RELATIONSHIP_STATUS.UNRESOLVED,
      });
    }

    this.loopStart = 0;
    this.loopEnd = this.duration;
    if (this.cycleDef?.loop) {
      const clipsNow = this.getAnimClips() || {};
      let segmentStart = 0;
      for (const part of this.cycleDef.parts) {
        if (part === this.cycleDef.loop) break;
        segmentStart += clipsNow[part]?.duration || 0;
      }
      const segmentEnd = segmentStart + (clipsNow[this.cycleDef.loop]?.duration || 0);
      if (segmentEnd > segmentStart && segmentEnd <= this.duration) {
        this.loopStart = segmentStart;
        this.loopEnd = segmentEnd;
      }
    }
    this._applyTrackStates();
    this.seek(0, { reset: true, emit: false });
    this._emit();
    return true;
  }

  _isTrackActive(trackId) {
    if (this.soloTracks.size) return this.soloTracks.has(trackId);
    return !this.mutedTracks.has(trackId);
  }

  _applyTrackStates() {
    if (this.animationAction) this.animationAction.enabled = this._isTrackActive('character-animation');
    for (const worker of this.workers) {
      const track = this.tracks.find((candidate) => candidate.worker === worker);
      const active = track ? this._isTrackActive(track.id) : true;
      worker.runtime.root.visible = active;
      const audioTrack = this.tracks.find((candidate) => candidate.kind === 'audio' && candidate.effectId === worker.effect.id);
      const cameraTrack = this.tracks.find((candidate) => candidate.kind === 'camera-shake' && candidate.effectId === worker.effect.id);
      worker.runtime.audioEnabled = this.audioEnabled && (!audioTrack || this._isTrackActive(audioTrack.id));
      worker.runtime.camera = cameraTrack && !this._isTrackActive(cameraTrack.id) ? null : this.camera;
    }
    const propsTrack = this.tracks.find((track) => track.kind === 'props');
    if (propsTrack && this.attachmentManager) {
      const active = this._isTrackActive(propsTrack.id);
      for (const prop of this.attachmentManager.list()) {
        prop.visible = active && prop.userVisible !== false;
        if (prop.object) prop.object.visible = prop.visible;
      }
    }
  }

  play() {
    if (!this.action || this.duration <= 0) return;
    if (this.time >= this.duration) this.time = 0;
    this.playing = true;
    if (this.animationAction) {
      this.animationAction.paused = false;
      this.animationAction.play();
    }
    this._applyTrackStates();
    this._emit();
  }

  pause() {
    this.playing = false;
    if (this.animationAction) this.animationAction.paused = true;
    for (const worker of this.workers) worker.runtime.pause();
    this._emit();
  }

  replay() {
    this.time = 0;
    this.seek(0, { reset: true, emit: false });
    this.play();
  }

  seek(time, { reset = true, emit = true } = {}) {
    if (!this.action) return;
    this.time = Math.max(0, Math.min(this.duration, Number(time) || 0));
    if (this.animationAction) {
      this.animationAction.time = this.time;
      this.getMixer()?.update(0);
    }
    for (const worker of this.workers) {
      worker.runtime.renderAt(this.time - worker.triggerTime, { reset, delta: 0 });
    }
    if (emit) this._emit();
  }

  update(delta) {
    if (!this.action || !Number.isFinite(delta) || delta < 0) return this.getState();
    if (this.playing) {
      this.time += delta * this.speed;
      const loopEnd = this.loop && this.loopEnd > this.loopStart ? this.loopEnd : this.duration;
      if (this.time >= loopEnd) {
        if (this.loop) {
          const loopDuration = Math.max(0.001, loopEnd - this.loopStart);
          this.time = this.loopStart + ((this.time - this.loopStart) % loopDuration);
          for (const worker of this.workers) worker.runtime.renderAt(this.time - worker.triggerTime, { reset: true, delta: 0 });
        } else {
          this.time = this.duration;
          this.playing = false;
          if (this.animationAction) this.animationAction.paused = true;
        }
      }
    }
    if (this.animationAction) {
      this.animationAction.time = this.time;
      this.getMixer()?.update(0);
    }
    for (const worker of this.workers) {
      worker.runtime.renderAt(this.time - worker.triggerTime, { reset: false, delta: this.playing ? delta * this.speed : 0 });
    }
    return this.getState();
  }

  setLoop(enabled) {
    this.loop = Boolean(enabled);
    this._emit();
  }

  setLoopRange(start, end) {
    const nextStart = Math.max(0, Math.min(this.duration, Number(start) || 0));
    const nextEnd = Math.max(nextStart + 0.001, Math.min(this.duration, Number(end) || this.duration));
    this.loopStart = nextStart;
    this.loopEnd = Math.min(this.duration, nextEnd);
    this._emit();
  }

  setSpeed(speed) {
    this.speed = Math.max(0.1, Math.min(3, Number(speed) || 1));
    this._emit();
  }

  setAudioEnabled(enabled) {
    this.audioEnabled = Boolean(enabled);
    this._applyTrackStates();
    this._emit();
  }

  setTrackMuted(trackId, muted) {
    if (muted) this.mutedTracks.add(trackId);
    else this.mutedTracks.delete(trackId);
    this._applyTrackStates();
    this._emit();
  }

  setTrackSolo(trackId, solo) {
    if (solo) this.soloTracks.add(trackId);
    else this.soloTracks.delete(trackId);
    this._applyTrackStates();
    this._emit();
  }

  getState() {
    return {
      characterId: this.characterSet?.id || null,
      actionName: this.action?.name || null,
      time: this.time,
      duration: this.duration,
      playing: this.playing,
      loop: this.loop,
      loopStart: this.loopStart,
      loopEnd: this.loopEnd,
      cycle: this.cycleDef
        ? { id: this.cycleDef.id, start: this.cycleDef.start, loop: this.cycleDef.loop, end: this.cycleDef.end }
        : null,
      speed: this.speed,
      audioEnabled: this.audioEnabled,
      tracks: this.tracks,
      workers: this.workers,
      issues: this.issues,
    };
  }

  restoreCamera() {
    for (const worker of this.workers) worker.runtime.restoreCamera();
  }

  stop() {
    this.playing = false;
    this.animationAction?.stop();
    this.animationAction = null;
    if (this._mergedClip) {
      this.getMixer()?.uncacheClip?.(this._mergedClip);
      this._mergedClip = null;
    }
    this.cycleDef = null;
    for (const worker of this.workers) worker.runtime.stop();
    for (const runtime of this.runtimePool) runtime.restoreCamera();
  }

  clear() {
    this.stop();
    this.workers = [];
    this.tracks = [];
    this.issues = [];
    this.characterSet = null;
    this.action = null;
    this.time = 0;
    this.duration = 0;
    this.loopStart = 0;
    this.loopEnd = 0;
    this._emit();
  }

  dispose() {
    this.stop();
    for (const runtime of this.runtimePool) runtime.dispose();
    this.runtimePool = [];
    this.workers = [];
    this.tracks = [];
    this.characterSet = null;
    this.action = null;
  }
}
