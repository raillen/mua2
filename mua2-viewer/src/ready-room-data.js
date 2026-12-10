// Ready Room data layer.
//
// This module deliberately has no DOM, Three.js or fetch dependency. It turns
// the existing static catalogs into an explicit, versioned Character Set and
// preserves missing/ambiguous relationships instead of guessing them.

export const CHARACTER_SET_SCHEMA = 'mua2-character-set-v1';

export const RELATIONSHIP_STATUS = Object.freeze({
  VERIFIED: 'Verified',
  PARTIAL: 'Partial',
  UNRESOLVED: 'Unresolved',
  MANUAL_OVERRIDE: 'Manual Override',
});

const ACTION_CATEGORIES = Object.freeze([
  { id: 'fusion', label: 'Fusion attacks', patterns: [/fusion/] },
  { id: 'death', label: 'Knockdown, recovery e death', patterns: [/death|knockdown|getup|recover|revive|knockout/] },
  { id: 'hit-reactions', label: 'Hit reactions', patterns: [/pain|hit|stun|knockback|trip/] },
  { id: 'grapple', label: 'Grapple', patterns: [/grapple|grab|throw|paddle|rodeo|clothesline/] },
  { id: 'dodge', label: 'Dodge e evade', patterns: [/evade|dodge|roll/] },
  { id: 'defense', label: 'Defense e blocking', patterns: [/block|defend|shield/] },
  { id: 'jump', label: 'Jump, fall e landing', patterns: [/jump|fall|land/] },
  { id: 'locomotion', label: 'Locomotion', patterns: [/walk|run|sprint/] },
  { id: 'heavy', label: 'Heavy attacks', patterns: [/heavy/] },
  { id: 'combos', label: 'Combos', patterns: [/combo|sequence/] },
  { id: 'basic', label: 'Basic attacks', patterns: [/attack_light|punch|melee|basic|slash|kick/] },
  { id: 'powers', label: 'Powers e skills', patterns: [/power|skill|ability|special|charge|blast|beam|magic|projectile/] },
  { id: 'interactions', label: 'Interactions', patterns: [/conv|dialog|talk|interact|gesture|emote|menu|bedidle/] },
  { id: 'idle', label: 'Idle e poses', patterns: [/idle|bored|pose|stance/] },
]);

const ACTION_CATEGORY_ORDER = [
  'idle', 'locomotion', 'jump', 'basic', 'heavy', 'combos', 'defense',
  'dodge', 'grapple', 'powers', 'fusion', 'hit-reactions', 'death',
  'interactions', 'unclassified',
];

export const ACTION_CATEGORY_LIST = Object.freeze([
  ...ACTION_CATEGORY_ORDER.map((id) => {
    const category = ACTION_CATEGORIES.find((candidate) => candidate.id === id);
    return Object.freeze({ id, label: category?.label || 'Animações não classificadas' });
  }),
]);

/** Editorial grouping only; never presented as an authentic game taxonomy. */
export function classifyActionClip(name) {
  const normalized = String(name || '').toLowerCase();
  const match = ACTION_CATEGORIES.find((category) => category.patterns.some((pattern) => pattern.test(normalized)));
  return {
    category: match?.id || 'unclassified',
    label: match?.label || 'Animações não classificadas',
    classification: 'Editorial',
  };
}

function unique(values) {
  return [...new Set(values.filter((value) => value !== null && value !== undefined && value !== ''))];
}

function normalizePath(value) {
  return String(value || '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '').split('?')[0].toLowerCase();
}

function basename(value) {
  return normalizePath(value).split('/').pop() || '';
}

function stem(value) {
  return basename(value).replace(/\.[^.]+$/, '');
}

function attributes(node) {
  return Object.fromEntries((node?.attributes || []).map(([key, value]) => [key, value]));
}

function walkXmlb(node, callback) {
  if (!node || typeof node !== 'object') return;
  callback(node);
  for (const child of node.children || []) walkXmlb(child, callback);
}

function modelCode(model) {
  const source = normalizePath(model?.source);
  return source.startsWith('actors/') ? source.slice('actors/'.length) : '';
}

function packageActorCodes(record) {
  const codes = [];
  walkXmlb(record?.tree, (node) => {
    if (node.tag !== 'actorskin') return;
    const filename = normalizePath(attributes(node).filename);
    if (filename.startsWith('actors/')) codes.push(filename.slice('actors/'.length).replace(/\.igz$/, ''));
  });
  return unique(codes);
}

function packageModelSources(record) {
  const sources = [];
  walkXmlb(record?.tree, (node) => {
    if (!['model', 'effect'].includes(node.tag)) return;
    const filename = normalizePath(attributes(node).filename);
    if (filename) sources.push(filename);
  });
  return unique(sources);
}

function createPathAliasIndex(map) {
  const index = new Map();
  const add = (alias, path) => {
    const key = normalizePath(alias);
    if (!key || !path) return;
    if (!index.has(key)) index.set(key, new Set());
    index.get(key).add(path);
  };
  for (const [alias, path] of Object.entries(map || {})) {
    if (typeof path !== 'string') continue;
    add(alias, path);
    add(basename(alias), path);
    add(stem(alias), path);
  }
  return index;
}

function resolvePathReference(reference, index) {
  const keys = unique([normalizePath(reference), basename(reference), stem(reference)]);
  const paths = unique(keys.flatMap((key) => [...(index.get(key) || [])]));
  if (paths.length === 1) {
    return { status: RELATIONSHIP_STATUS.VERIFIED, paths, reason: null };
  }
  if (paths.length > 1) {
    return { status: RELATIONSHIP_STATUS.UNRESOLVED, paths, reason: 'ambiguous_alias' };
  }
  return { status: RELATIONSHIP_STATUS.UNRESOLVED, paths: [], reason: 'missing_alias' };
}

function createSoundBankIndex(soundMap) {
  const index = new Map();
  for (const [bank, samples] of Object.entries(soundMap || {})) {
    if (!samples || typeof samples !== 'object' || Array.isArray(samples)) continue;
    const normalized = normalizePath(bank);
    if (!index.has(normalized)) index.set(normalized, []);
    index.get(normalized).push({ bank, samples });
  }
  return index;
}

function resolveSoundReference(bank, sample, variants, index) {
  const bankKeys = unique([normalizePath(bank), basename(bank), stem(bank), `${stem(bank)}_bank`]);
  const banks = bankKeys.flatMap((key) => index.get(key) || []);
  const sampleNames = unique([sample, ...(variants || [])]);
  const paths = [];
  for (const candidate of banks) {
    for (const sampleName of sampleNames) {
      const sampleKeys = unique([normalizePath(sampleName), basename(sampleName), stem(sampleName), stem(sampleName).replace(/_(0?1)$/, '')]);
      for (const key of sampleKeys) {
        const value = candidate.samples[key] ?? candidate.samples[key.toLowerCase()];
        if (typeof value === 'string') paths.push(value);
      }
      if (typeof candidate.samples.default === 'string' && sampleNames.length === 1) paths.push(candidate.samples.default);
    }
  }
  const resolved = unique(paths);
  if (resolved.length === 1) {
    return { status: RELATIONSHIP_STATUS.VERIFIED, paths: resolved, reason: null };
  }
  if (resolved.length > 1) {
    return { status: RELATIONSHIP_STATUS.UNRESOLVED, paths: resolved, reason: 'ambiguous_sample' };
  }
  return { status: RELATIONSHIP_STATUS.UNRESOLVED, paths: [], reason: 'missing_sample' };
}

/**
 * Resolve only explicit catalog aliases. No deterministic URL guessing is used
 * here: a missing sample/model/texture stays missing.
 */
export function resolveEffectDependencies(effect, { textureMap = {}, modelMap = {}, soundMap = {}, indexes = null } = {}) {
  const textureIndex = indexes?.textures || createPathAliasIndex(textureMap);
  const modelIndex = indexes?.models || createPathAliasIndex(modelMap);
  const soundIndex = indexes?.sounds || createSoundBankIndex(soundMap);
  const textures = [];
  const models = [];
  const sounds = [];
  const primitives = effect?.definition?.primitives || effect?.primitives || [];

  for (const primitive of primitives) {
    const textureRefs = unique([
      ...(primitive.shaderTextures || []),
      ...(primitive.otherTextures || []),
      ...(primitive.maskTextures || []),
    ]);
    for (const reference of textureRefs) {
      textures.push({ kind: 'texture', reference, ...resolvePathReference(reference, textureIndex) });
    }
    if (primitive.modelRef) {
      models.push({ kind: 'model', reference: primitive.modelRef, ...resolvePathReference(primitive.modelRef, modelIndex) });
    }
    if (primitive.soundBank || primitive.soundName) {
      sounds.push({
        kind: 'audio',
        reference: `${primitive.soundBank || ''}/${primitive.soundName || ''}`,
        bank: primitive.soundBank || null,
        sample: primitive.soundName || null,
        ...resolveSoundReference(primitive.soundBank, primitive.soundName, primitive.soundVariants, soundIndex),
      });
    }
  }

  const all = [...textures, ...models, ...sounds];
  return {
    textures,
    models,
    sounds,
    resolved: all.filter((item) => item.status === RELATIONSHIP_STATUS.VERIFIED),
    unresolved: all.filter((item) => item.status === RELATIONSHIP_STATUS.UNRESOLVED),
  };
}

function normalizeEffect(raw) {
  if (!raw || typeof raw !== 'object') return null;
  return {
    id: raw.id,
    path: raw.path || '',
    name: raw.name || raw.id,
    category: raw.category || 'other',
    character: raw.character || null,
    modelIds: Array.isArray(raw.modelIds) ? raw.modelIds : [],
    textures: Array.isArray(raw.textures) ? raw.textures : [],
    thumb: raw.thumb || null,
    definition: raw.definition || null,
    catalogStatus: raw.status || 'metadata-only',
    unsupported: Array.isArray(raw.unsupported) ? raw.unsupported : [],
  };
}

function actionCategoryCounts(actions) {
  const counts = Object.fromEntries(ACTION_CATEGORY_LIST.map((category) => [category.id, 0]));
  for (const action of actions) counts[action.category] += 1;
  return counts;
}

export class CharacterSetResolver {
  constructor(catalogs = {}) {
    this.models = Array.isArray(catalogs.models) ? catalogs.models : [];
    this.animationIndex = catalogs.animationIndex || {};
    this.animationSources = catalogs.animationSources || {};
    this.actionMap = catalogs.actionMap || {};
    this.effects = new Map((catalogs.effects || []).map((effect) => [effect.id, normalizeEffect(effect)]).filter(([, effect]) => effect?.id));
    this.propsCatalog = catalogs.propsCatalog || {};
    this.props = new Map((this.propsCatalog.models || []).map((prop) => [prop.id, prop]));
    this.rpgIndex = catalogs.rpgIndex || {};
    this.packages = Array.isArray(catalogs.packages?.records) ? catalogs.packages.records : [];
    this.textureMap = catalogs.textureMap || {};
    this.modelMap = catalogs.modelMap || {};
    this.soundMap = catalogs.soundMap || {};
    this.indexes = {
      textures: createPathAliasIndex(this.textureMap),
      models: createPathAliasIndex(this.modelMap),
      sounds: createSoundBankIndex(this.soundMap),
    };
    this.modelById = new Map(this.models.map((model) => [model.id, model]));
    this.characterInfo = this.actionMap.characters || {};
  }

  setEffects(effects) {
    this.effects = new Map((effects || []).map((effect) => [effect.id, normalizeEffect(effect)]).filter(([, effect]) => effect?.id));
  }

  listCharacters() {
    return Object.keys(this.characterInfo).sort().map((id) => {
      const info = this.characterInfo[id];
      const representative = info?.representativeModel ? this.modelById.get(info.representativeModel) : null;
      return {
        id,
        name: representative?.name.replace(/\s+(?:anti|alt|pro)\s*\d*[a-z]?\b.*$/i, '').trim()
          || id.replace(/[_-]+/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase()),
        representativeModelId: info?.representativeModel || null,
        modelCount: (info?.modelIds || []).length,
        hasModel: Boolean(representative),
      };
    });
  }

  _variantRole(characterId, model, info, hero, characterPackages) {
    if (model.id === info.representativeModel) {
      return { role: 'character', roleStatus: RELATIONSHIP_STATUS.VERIFIED, evidence: ['action_map.representativeModel'] };
    }
    if (this.props.has(model.id)) {
      return { role: 'prop', roleStatus: RELATIONSHIP_STATUS.VERIFIED, evidence: ['props.id'] };
    }
    const code = modelCode(model);
    const packageBacked = characterPackages.some((record) => packageActorCodes(record).includes(code));
    if (model.id.startsWith('fxt_')) {
      return { role: 'attachment', roleStatus: RELATIONSHIP_STATUS.PARTIAL, evidence: ['model.id', 'package.actorskin'] };
    }
    if (['anti', 'alt', 'pro', 'nanite', 'flame'].includes(String(model.costume || '').toLowerCase())) {
      return { role: 'costume', roleStatus: RELATIONSHIP_STATUS.PARTIAL, evidence: ['models.costume'] };
    }
    if (packageBacked && hero?.status === RELATIONSHIP_STATUS.VERIFIED && code !== hero.skin) {
      return { role: 'attachment', roleStatus: RELATIONSHIP_STATUS.PARTIAL, evidence: ['package.actorskin'] };
    }
    return { role: 'associated-model', roleStatus: RELATIONSHIP_STATUS.UNRESOLVED, evidence: ['action_map.modelIds'] };
  }

  _resolveRpg(characterId, variants, info) {
    const heroes = (this.rpgIndex.heroes || []).filter((hero) => attributes(hero).playable === 'true');
    const representative = variants.find((variant) => variant.id === info.representativeModel);
    const skin = representative ? modelCode(representative) : '';
    const exact = heroes.find((hero) => attributes(hero).skin === skin);
    if (exact) {
      const data = attributes(exact);
      return {
        status: RELATIONSHIP_STATUS.VERIFIED,
        sourcePath: exact.sourcePath,
        offset: exact.offset,
        name: data.charactername || data.name || characterId,
        powerstyle: data.powerstyle || null,
        characterAnims: data.characteranims || null,
        skin: data.skin || null,
        soundDir: data.sounddir || null,
        voiceDir: data.vodir || null,
        attributes: data,
      };
    }
    return {
      status: RELATIONSHIP_STATUS.UNRESOLVED,
      reason: 'no_exact_playable_hero_skin',
    };
  }

  _characterPackages(characterId, variants) {
    const codes = new Set(variants.map((variant) => modelCode(variant)).filter(Boolean));
    return this.packages.filter((record) => packageActorCodes(record).some((code) => codes.has(code)));
  }

  _resolveProps(variants, characterPackages) {
    const associatedIds = new Set(variants.map((variant) => variant.id));
    const packageSources = new Set(characterPackages.flatMap(packageModelSources));
    const props = [];
    for (const prop of this.props.values()) {
      const byModelId = associatedIds.has(prop.id);
      const byPackage = packageSources.has(normalizePath(prop.source));
      if (!byModelId && !byPackage) continue;
      props.push({
        ...prop,
        status: RELATIONSHIP_STATUS.VERIFIED,
        evidence: [byModelId ? 'action_map.modelIds' : null, byPackage ? 'package.model' : null].filter(Boolean),
        animated: false,
        limitations: prop.limitations || [],
      });
    }
    return props.sort((a, b) => a.name.localeCompare(b.name));
  }

  _effectRecord(effectId, entries) {
    const effect = this.effects.get(effectId);
    if (!effect) {
      return {
        id: effectId,
        name: effectId,
        status: RELATIONSHIP_STATUS.UNRESOLVED,
        bindingStatus: RELATIONSHIP_STATUS.UNRESOLVED,
        reason: 'missing_effect_definition',
        bindings: entries,
        dependencies: { textures: [], models: [], sounds: [], resolved: [], unresolved: [] },
      };
    }
    const dependencies = resolveEffectDependencies(effect, {
      textureMap: this.textureMap,
      modelMap: this.modelMap,
      soundMap: this.soundMap,
      indexes: this.indexes,
    });
    return {
      ...effect,
      status: effect.catalogStatus === 'decoded' ? RELATIONSHIP_STATUS.VERIFIED : RELATIONSHIP_STATUS.PARTIAL,
      bindingStatus: RELATIONSHIP_STATUS.VERIFIED,
      bindings: entries,
      dependencies,
    };
  }

  resolve(characterId, { animationData = null } = {}) {
    const info = this.characterInfo[characterId];
    if (!info) return null;
    let variants = (info.modelIds || []).map((id) => this.modelById.get(id)).filter(Boolean).map((model) => {
      const animationFile = this.animationIndex[model.id] || null;
      return {
        ...model,
        animation: {
          file: animationFile,
          status: animationFile ? RELATIONSHIP_STATUS.VERIFIED : RELATIONSHIP_STATUS.UNRESOLVED,
          reason: animationFile ? null : 'missing_animation_route',
        },
      };
    });
    const hero = this._resolveRpg(characterId, variants, info);
    const characterPackages = this._characterPackages(characterId, variants);
    variants = variants.map((variant) => ({ ...variant, ...this._variantRole(characterId, variant, info, hero, characterPackages) }));
    const props = this._resolveProps(variants, characterPackages);
    const entries = Object.entries(this.actionMap.effects || {})
      .filter(([, bindings]) => (bindings || []).some((binding) => binding.actor === characterId))
      .flatMap(([effectId, bindings]) => bindings
        .filter((binding) => binding.actor === characterId)
        .map((binding) => ({ effectId, ...binding })));

    const clips = Array.isArray(animationData?.clips) ? animationData.clips : [];
    const clipsByName = new Map(clips.map((clip) => [clip.name, clip]));
    const actions = clips.map((clip) => {
      const classification = classifyActionClip(clip.name);
      const effectBindings = entries.filter((entry) => entry.clip === clip.name);
      return {
        id: `${characterId}:${clip.name}`,
        name: clip.name,
        duration: clip.duration,
        category: classification.category,
        categoryLabel: classification.label,
        classification: classification.classification,
        status: RELATIONSHIP_STATUS.VERIFIED,
        trackCount: (clip.tracks || []).length,
        effects: effectBindings.map((binding) => ({
          effectId: binding.effectId,
          status: RELATIONSHIP_STATUS.VERIFIED,
          binding,
        })),
        source: {
          file: this.animationIndex[info.representativeModel] || null,
          provenance: animationData?.provenance || null,
        },
      };
    });

    const effectIds = unique(entries.map((entry) => entry.effectId));
    const effects = effectIds.map((effectId) => this._effectRecord(effectId, entries.filter((entry) => entry.effectId === effectId)));
    const unresolvedActions = entries
      .filter((entry) => !entry.clip || !clipsByName.has(entry.clip))
      .map((entry) => ({
        effectId: entry.effectId,
        clip: entry.clip,
        animEnum: entry.animEnum || null,
        status: RELATIONSHIP_STATUS.UNRESOLVED,
        reason: entry.clip ? 'clip_not_exported_for_selected_variant' : 'action_has_no_clip',
        binding: entry,
      }));

    const relationships = [
      ...variants.map((variant) => ({
        id: `variant:${characterId}:${variant.id}`,
        type: 'character-model',
        from: characterId,
        to: variant.id,
        status: RELATIONSHIP_STATUS.VERIFIED,
        evidence: ['action_map.characters.modelIds'],
      })),
      ...variants.filter((variant) => variant.animation.file).map((variant) => ({
        id: `animation:${characterId}:${variant.id}`,
        type: 'model-animation',
        from: variant.id,
        to: variant.animation.file,
        status: RELATIONSHIP_STATUS.VERIFIED,
        evidence: ['animations/index.json'],
      })),
      ...actions.map((action) => ({
        id: `action:${action.id}`,
        type: 'animation-clip',
        from: characterId,
        to: action.name,
        status: action.status,
        evidence: ['mua2-authentic-havok-v1'],
      })),
      ...entries.map((entry) => ({
        id: `effect:${characterId}:${entry.effectId}:${entry.ps || ''}:${entry.trigger || ''}`,
        type: 'action-effect',
        from: entry.clip || entry.animEnum || entry.ps,
        to: entry.effectId,
        status: RELATIONSHIP_STATUS.VERIFIED,
        evidence: [entry.sourcePath, entry.sourceSha256].filter(Boolean),
      })),
      ...props.map((prop) => ({
        id: `prop:${characterId}:${prop.id}`,
        type: 'character-prop',
        from: characterId,
        to: prop.id,
        status: prop.status,
        evidence: prop.evidence,
      })),
    ];

    const unresolved = [
      ...variants.filter((variant) => !variant.animation.file).map((variant) => ({
        type: 'animation',
        id: variant.id,
        status: RELATIONSHIP_STATUS.UNRESOLVED,
        reason: variant.animation.reason,
      })),
      ...unresolvedActions.map((action) => ({ type: 'action', id: action.effectId, status: action.status, reason: action.reason })),
      ...effects.filter((effect) => effect.status !== RELATIONSHIP_STATUS.VERIFIED).map((effect) => ({
        type: 'effect',
        id: effect.id,
        status: effect.status,
        reason: effect.catalogStatus || effect.reason,
      })),
      ...effects.flatMap((effect) => effect.dependencies.unresolved.map((dependency) => ({
        type: dependency.kind,
        id: dependency.reference,
        effectId: effect.id,
        status: dependency.status,
        reason: dependency.reason,
      }))),
    ];
    if (hero.status === RELATIONSHIP_STATUS.UNRESOLVED) {
      unresolved.push({ type: 'rpg', id: characterId, status: hero.status, reason: hero.reason });
    }

    return {
      schema: CHARACTER_SET_SCHEMA,
      id: characterId,
      name: hero.status === RELATIONSHIP_STATUS.VERIFIED ? hero.name : (variants[0]?.name || characterId),
      representativeModelId: info.representativeModel || null,
      variants,
      rpg: hero,
      packages: characterPackages.map((record) => ({
        sourcePath: record.sourcePath,
        sourceSha256: record.sourceSha256,
        bytes: record.bytes,
        actorCodes: packageActorCodes(record),
        modelSources: packageModelSources(record),
      })),
      animation: {
        file: animationData ? (this.animationIndex[info.representativeModel] || null) : null,
        status: animationData ? RELATIONSHIP_STATUS.VERIFIED : RELATIONSHIP_STATUS.UNRESOLVED,
        provenance: animationData?.provenance || null,
        clipCount: clips.length,
      },
      actions,
      actionCategories: actionCategoryCounts(actions),
      effects,
      props,
      relationships,
      unresolvedActions,
      unresolved,
      provenance: {
        actionMap: this.actionMap.provenance || null,
        animation: animationData?.provenance || null,
        rpg: hero.status === RELATIONSHIP_STATUS.VERIFIED ? { sourcePath: hero.sourcePath, offset: hero.offset } : null,
        packages: characterPackages.map((record) => ({ sourcePath: record.sourcePath, sourceSha256: record.sourceSha256 })),
      },
    };
  }

  validate(characterSet, modelInspection = null) {
    if (!characterSet) {
      return { gameReady: false, canExportPartial: false, blockers: [], warnings: [], counts: {} };
    }
    const dependencies = characterSet.effects.flatMap((effect) => [
      ...effect.dependencies.resolved.map((item) => ({ ...item, effectId: effect.id })),
      ...effect.dependencies.unresolved.map((item) => ({ ...item, effectId: effect.id })),
    ]);
    const unresolvedModels = dependencies.filter((item) => item.kind === 'model' && item.status === RELATIONSHIP_STATUS.UNRESOLVED);
    const unresolvedAudio = dependencies.filter((item) => item.kind === 'audio' && item.status === RELATIONSHIP_STATUS.UNRESOLVED);
    const blockers = [];
    const warnings = [];

    if (!characterSet.representativeModelId || !characterSet.variants.some((variant) => variant.id === characterSet.representativeModelId && variant.file)) {
      blockers.push({ code: 'representative_model_missing', severity: 'blocker' });
    }
    if (!characterSet.actions.length) blockers.push({ code: 'no_exported_animation_clips', severity: 'blocker' });
    if (characterSet.unresolvedActions.length) blockers.push({ code: 'actions_without_exported_clip', severity: 'blocker', count: characterSet.unresolvedActions.length });
    if (unresolvedModels.length) blockers.push({ code: 'unresolved_vfx_models', severity: 'blocker', count: unresolvedModels.length });
    if (modelInspection) {
      if (!modelInspection.skins) blockers.push({ code: 'model_has_no_skin', severity: 'blocker' });
      if (!modelInspection.bones) blockers.push({ code: 'model_has_no_bones', severity: 'blocker' });
      if (modelInspection.animationTracksUnbound) warnings.push({ code: 'unbound_animation_tracks', severity: 'warning', count: modelInspection.animationTracksUnbound });
    } else {
      blockers.push({ code: 'rig_not_inspected', severity: 'blocker' });
    }
    if (characterSet.effects.some((effect) => effect.status === RELATIONSHIP_STATUS.PARTIAL)) {
      warnings.push({ code: 'partial_vfx_definitions', severity: 'warning', count: characterSet.effects.filter((effect) => effect.status === RELATIONSHIP_STATUS.PARTIAL).length });
    }
    if (unresolvedAudio.length) warnings.push({ code: 'unresolved_audio_samples', severity: 'warning', count: unresolvedAudio.length });
    if (characterSet.rpg.status === RELATIONSHIP_STATUS.UNRESOLVED) warnings.push({ code: 'rpg_hero_unresolved', severity: 'warning' });
    if (!characterSet.packages.length) warnings.push({ code: 'source_package_unresolved', severity: 'warning' });

    return {
      gameReady: blockers.length === 0,
      canExportPartial: Boolean(characterSet.representativeModelId),
      blockers,
      warnings,
      counts: {
        models: characterSet.variants.length,
        animatedVariants: characterSet.variants.filter((variant) => variant.animation.file).length,
        clips: characterSet.actions.length,
        actions: characterSet.actions.length,
        effects: characterSet.effects.length,
        decodedEffects: characterSet.effects.filter((effect) => effect.catalogStatus === 'decoded').length,
        partialEffects: characterSet.effects.filter((effect) => effect.catalogStatus === 'partial').length,
        props: characterSet.props.length,
        resolvedDependencies: dependencies.filter((item) => item.status === RELATIONSHIP_STATUS.VERIFIED).length,
        unresolvedDependencies: dependencies.filter((item) => item.status === RELATIONSHIP_STATUS.UNRESOLVED).length,
        unresolvedActions: characterSet.unresolvedActions.length,
      },
    };
  }
}
