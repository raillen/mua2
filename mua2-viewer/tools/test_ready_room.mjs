import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CharacterSetResolver,
  RELATIONSHIP_STATUS,
  classifyActionClip,
  resolveEffectDependencies,
} from '../src/ready-room-data.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const readJson = (path) => JSON.parse(readFileSync(join(root, path), 'utf8'));
const readGzipJson = (path) => JSON.parse(gunzipSync(readFileSync(join(root, path))).toString('utf8'));

const models = readJson('assets/models/models.json');
const animationIndex = readJson('assets/animations/index.json');
const animationSources = readJson('tools/animation_sources.json');
const actionMap = readJson('assets/vfx/action_map.json');
const effectsCatalog = readGzipJson('assets/vfx/effects.json.gz');
const propsCatalog = readJson('assets/props/props.json');
const rpgIndex = readJson('assets/data/rpg_index.json');
const packages = readJson('assets/data/packages.json');
const textureMap = readJson('assets/vfx/texture_map.json');
const modelMap = readJson('assets/vfx/model_map.json');
const soundMap = readJson('assets/vfx/sound_map.json');

const resolver = new CharacterSetResolver({
  models: models.models,
  animationIndex,
  animationSources,
  actionMap,
  effects: effectsCatalog.effects,
  propsCatalog,
  rpgIndex,
  packages,
  textureMap,
  modelMap,
  soundMap,
});

let assertions = 0;
function check(condition, message) {
  assertions += 1;
  assert.ok(condition, message);
}

const characters = resolver.listCharacters();
check(characters.length === 79, `Expected 79 canonical characters, got ${characters.length}`);
for (const id of ['ironman', 'wolverine', 'captainamerica', 'spiderman', 'gambit']) {
  check(characters.some((character) => character.id === id), `Missing representative character ${id}`);
}

const ironmanAnimation = readJson(`assets/animations/${animationIndex.ironman}`);
const ironman = resolver.resolve('ironman', { animationData: ironmanAnimation });
check(ironman.schema === 'mua2-character-set-v1', 'Character Set manifest schema must be versioned');
check(ironman.id === 'ironman' && ironman.representativeModelId === 'ironman', 'Iron Man representative model must resolve exactly');
check(ironman.variants.length === 3, 'Iron Man must retain all three action-map model ids');
check(ironman.variants.find((variant) => variant.id === 'ironman_pro_1').animation.status !== RELATIONSHIP_STATUS.UNRESOLVED, 'ironman_pro_1 variant must resolve through the ironman family animation route');
check(ironman.rpg?.status === RELATIONSHIP_STATUS.VERIFIED, 'RPG hero must join through the exact actors/1501 skin id');
check(ironman.rpg?.powerstyle === 'ps_ironman', 'RPG powerstyle must be preserved');
check(ironman.actions.length === ironmanAnimation.clips.length, 'Every exported Iron Man clip must be listed once');
const power3 = ironman.actions.find((action) => action.name === 'power_3');
check(Boolean(power3), 'Iron Man power_3 clip must exist');
check(new Set(power3.effects.map((effect) => effect.effectId)).size === 4, 'Iron Man power_3 must retain every authentic VFX effect');
check(power3.effects.filter((effect) => effect.effectId === 'char/ironman/ironman_ability_fly_hand').length === 2, 'Iron Man power_3 must retain both authentic foot bindings');
check(power3.effects.every((effect) => effect.status === RELATIONSHIP_STATUS.VERIFIED), 'Action-map effect bindings must be verified');
check(ironman.effects.length === 52, 'Iron Man package must include cross-character effects referenced by its actions');
check(ironman.unresolvedActions.length > 0, 'Actions without clips must be reported instead of invented');
check(ironman.relationships.every((relationship) => Object.values(RELATIONSHIP_STATUS).includes(relationship.status)), 'Relationships must use the closed status vocabulary');

const captainamericaAnimation = readJson(`assets/animations/${animationIndex.captainamerica}`);
const captainamerica = resolver.resolve('captainamerica', { animationData: captainamericaAnimation });
const shieldIds = new Set(captainamerica.props.map((prop) => prop.id));
check(shieldIds.has('weapons/captainamerica_shield'), 'Captain America must resolve the exact shield prop');
check(shieldIds.has('weapons/captainamerica_alt_shield'), 'Captain America must resolve the alternate shield prop');

const spiderman = resolver.resolve('spiderman');
check(spiderman.variants.some((variant) => variant.id === 'fxt_webbing02'), 'Spider-Man web attachment must remain associated');
check(spiderman.variants.find((variant) => variant.id === 'fxt_webbing02').role === 'attachment', 'Package-backed fxt model must be classified as an attachment, not a costume');

const gambit = resolver.resolve('gambit');
check(gambit.variants.some((variant) => variant.id === 'fxt_playingcardfront'), 'Gambit cards must remain associated');
check(gambit.variants.some((variant) => variant.id === 'gambit_pro_staff'), 'Gambit staff must remain associated');

check(classifyActionClip('power_3').category === 'powers', 'Editorial classifier must group power clips');
check(classifyActionClip('fusion_target_range').category === 'fusion', 'Editorial classifier must group fusion clips');
check(classifyActionClip('unknown_original_clip').category === 'unclassified', 'Unknown clips must not be forced into a semantic category');

const dependencyEffect = ironman.effects[0];
const dependencies = resolveEffectDependencies(dependencyEffect, { textureMap, modelMap, soundMap });
check(Array.isArray(dependencies.textures) && Array.isArray(dependencies.models) && Array.isArray(dependencies.sounds), 'Dependency resolver must return all asset classes');
check(dependencies.unresolved.every((item) => item.status === RELATIONSHIP_STATUS.UNRESOLVED), 'Missing dependencies must stay unresolved');

const validation = resolver.validate(ironman);
check(validation.gameReady === false, 'A package with unresolved essential references must not be called game-ready');
check(validation.blockers.length > 0 && validation.warnings.length > 0, 'Validation must distinguish blockers from warnings');
check(validation.counts.effects === ironman.effects.length, 'Validation counts must come from resolved assets');

console.log(`Ready Room data suite passed (${characters.length} characters, ${assertions} assertions)`);
