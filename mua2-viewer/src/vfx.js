const PAGE_SIZE = 100;
const PLAYBACK_NOTICE = 'Reprodução indisponível: emissor ainda não decodificado';
const STATUS_LABELS = { decoded: 'Decodificado', partial: 'Parcial', 'metadata-only': 'Metadados', error: 'Erro' };
// World units are inches. The ribbon keeps half a second of anchor history,
// resampled at 30 Hz so the trail length is frame-rate independent.
const TRAIL_HISTORY_SECONDS = 0.5;
const TRAIL_SAMPLE_INTERVAL = 1 / 30;

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}

export function textureUrl(value) {
  if (typeof value !== 'string') return null;
  const path = value.trim();
  // Catalog images stay within the shipped texture directory, never remote URLs.
  return /^assets\/vfx\/[\w./-]+$/.test(path) && !path.split('/').includes('..') ? path : null;
}

export function normalizeEffect(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const path = typeof raw.path === 'string' ? raw.path.replace(/\\/g, '/') : '';
  const id = typeof raw.id === 'string' && raw.id ? raw.id : path || raw.name;
  if (typeof id !== 'string' || !id.trim()) return null;
  const name = typeof raw.name === 'string' && raw.name ? raw.name : path.split('/').pop() || id;
  const character = typeof raw.character === 'string' && raw.character.trim()
    ? raw.character.trim() : path.startsWith('char/') ? path.split('/')[1] : null;
  return {
    id,
    path,
    name,
    category: typeof raw.category === 'string' && raw.category.trim() ? raw.category.trim() : path.split('/')[0] || 'other',
    character,
    // No path/name guessing for model associations, including curated fallback entries.
    modelIds: Array.isArray(raw.modelIds) ? raw.modelIds.filter((item) => typeof item === 'string' && item) : [],
    textures: Array.isArray(raw.textures) ? raw.textures.filter((item) => typeof item === 'string') : [],
    thumb: textureUrl(raw.thumb) || textureUrl(typeof raw.preview === 'string' ? `assets/vfx/thumbs/${raw.preview}` : null),
    definition: raw.definition && typeof raw.definition === 'object' ? raw.definition : null,
    status: Object.hasOwn(STATUS_LABELS, raw.status) ? raw.status : 'metadata-only',
    unsupported: raw.unsupported ?? [],
    recreated: Boolean(raw.recreated),
    recreationTemplate: typeof raw.recreationTemplate === 'string' ? raw.recreationTemplate : null,
  };
}

export function mergeRecreatedEffects(effects, recreatedEffects) {
  const byId = new Map(effects.map((effect) => [effect.id, effect]));
  for (const raw of Array.isArray(recreatedEffects) ? recreatedEffects : []) {
    const recreated = normalizeEffect(raw);
    if (!recreated?.recreated) continue;
    const existing = byId.get(recreated.id);
    if (existing?.status === 'decoded') continue;
    byId.set(recreated.id, { ...existing, ...recreated });
  }
  return [...byId.values()];
}

function normalizeRefForRuntime(value) {
  return String(value || '').replace(/\\/g, '/').toLowerCase().replace(/^\/+/, '');
}

export function normalizeEffectId(value) {
  if (typeof value !== 'string') return '';
  let clean = value.trim().replace(/\\/g, '/').toLowerCase();
  while (clean.startsWith('./')) clean = clean.slice(2);
  clean = clean.replace(/^\/+/, '').replace(/^effects_igx\//, '').replace(/\.igz$/, '');
  return clean;
}

export function matches(effect, query, category, character) {
  return (category === 'all' || effect.category === category)
    && (character === 'all' || effect.character === character)
    && (!query || `${effect.id} ${effect.name} ${effect.path} ${effect.character || ''} ${effect.category} ${effect.textures.join(' ')}`.toLowerCase().includes(query));
}

export function badge(effect) {
  const recreated = effect.recreated
    ? '<span class="vfx-badge status-decoded" title="Recriação autoral em Three.js para efeito vazio ou ausente">Recriado</span>'
    : '';
  return `<span class="vfx-badge status-${effect.status}">${STATUS_LABELS[effect.status]}</span>${recreated}`;
}

const CATEGORY_LABELS = {
  char: 'Personagens',
  base: 'Efeitos base',
  common: 'Efeitos comuns',
  flares: 'Flares',
  map: 'Cenários',
  menu: 'Menu',
  renderfx: 'Render FX',
  test: 'Testes',
  other: 'Outros efeitos',
};

export function effectDisplayName(effect) {
  const raw = String(effect?.name || effect?.id || 'Efeito').replace(/_/g, ' ').trim();
  const character = String(effect?.character || '').replace(/_/g, ' ').trim();
  if (character && raw.toLowerCase().startsWith(`${character.toLowerCase()} `)) {
    return raw.slice(character.length).trim() || raw;
  }
  return raw;
}

export function effectDurationLabel(effect) {
  const templateDuration = Number(effect?.definition?.templates?.[0]?.loopTime);
  if (Number.isFinite(templateDuration) && templateDuration > 0) return `${templateDuration.toFixed(1)}s`;
  const primitiveDuration = (effect?.definition?.primitives || []).reduce((max, primitive) => {
    const end = (Number(primitive?.delay) || 0) + (Number(primitive?.life) || 1);
    return Math.max(max, end);
  }, 0);
  return primitiveDuration > 0 ? `${primitiveDuration.toFixed(1)}s` : '';
}

// ========================================================
// ALCHEMY COORDINATE, CURVE, COLOR RAMPS & BLEND MODES
// ========================================================

export function alchemyToThree(vec, scale = 1, out = null) {
  const ax = Number(vec?.[0]) || 0;
  const ay = Number(vec?.[1]) || 0;
  const az = Number(vec?.[2]) || 0;
  // Alchemy Z-up (+X forward, +Y left, +Z up) -> Three.js Y-up (+X forward, +Y up, -Z left)
  const x = ax * scale;
  const y = az * scale;
  const z = -ay * scale;
  if (out) {
    out[0] = x;
    out[1] = y;
    out[2] = z;
    return out;
  }
  return [x, y, z];
}

export function sampleRangedFloat(base = 0, variance = 0, rng = Math.random) {
  const u = typeof rng === 'function' ? rng() : Number(rng) || 0;
  return (Number(base) || 0) + u * (Number(variance) || 0);
}

export function sampleRangedVec(rv, rng = Math.random) {
  if (!Array.isArray(rv) || rv.length < 3) return [0, 0, 0];
  const next = typeof rng === 'function' ? rng : () => (Number(rng) || 0);
  return [
    (Number(rv[0]) || 0) + next() * (Number(rv[3]) || 0),
    (Number(rv[1]) || 0) + next() * (Number(rv[4]) || 0),
    (Number(rv[2]) || 0) + next() * (Number(rv[5]) || 0),
  ];
}

export function parseHexColor(hex) {
  if (!hex || typeof hex !== 'string') return { r: 1, g: 1, b: 1, a: 1 };
  const val = parseInt(hex.replace(/^0x/i, ''), 16) || 0;
  const aRaw = (val >>> 24) & 0xff;
  const r = ((val >>> 16) & 0xff) / 255;
  const g = ((val >>> 8) & 0xff) / 255;
  const b = (val & 0xff) / 255;
  const a = aRaw > 0 ? aRaw / 255 : 1.0;
  return { r, g, b, a };
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function evaluateColorRamp(colors, t) {
  const start = parseHexColor(colors?.start1);
  const mid = parseHexColor(colors?.mid1 || colors?.start1);
  const end = parseHexColor(colors?.end1 || colors?.mid1 || colors?.start1);
  const clamped = Math.max(0, Math.min(1, t));
  let r;
  let g;
  let b;
  let a;
  if (clamped <= 0.5) {
    const u = clamped / 0.5;
    r = lerp(start.r, mid.r, u);
    g = lerp(start.g, mid.g, u);
    b = lerp(start.b, mid.b, u);
    a = lerp(start.a, mid.a, u);
  } else {
    const u = (clamped - 0.5) / 0.5;
    r = lerp(mid.r, end.r, u);
    g = lerp(mid.g, end.g, u);
    b = lerp(mid.b, end.b, u);
    a = lerp(mid.a, end.a, u);
  }
  return { r, g, b, a: Math.min(1.0, Math.max(0.0, a)) };
}

export function evaluateDualColorRamp(colors, t, mix2 = 0) {
  const c1 = evaluateColorRamp(colors, t);
  if (!mix2 || !colors?.start2) return c1;
  const c2 = evaluateColorRamp({
    start1: colors.start2,
    mid1: colors.mid2 || colors.start2,
    end1: colors.end2 || colors.mid2 || colors.start2,
  }, t);
  const m = Math.max(0, Math.min(1, mix2));
  return {
    r: lerp(c1.r, c2.r, m),
    g: lerp(c1.g, c2.g, m),
    b: lerp(c1.b, c2.b, m),
    a: lerp(c1.a, c2.a, m),
  };
}

export function evaluateQuadratic(curve, t, fallback = 0) {
  if (!Array.isArray(curve) || curve.length !== 5 || !curve.every(Number.isFinite)) return fallback;
  const [a, b, c, min, max] = curve;
  if (min > max) return fallback;
  if (a === 0 && b === 0 && c === 0) return fallback;
  return Math.max(min, Math.min(max, (a * t + b) * t + c));
}

export function evaluateRangedQuadratic(curve, t, fallback = 0, varVec = null, u = 0.5) {
  if (!Array.isArray(curve) || (curve.length !== 5 && curve.length !== 8)) return fallback;
  const a = Number(curve[0]) || 0;
  const b = Number(curve[1]) || 0;
  const c = Number(curve[2]) || 0;
  const min = Number(curve[3]);
  const max = Number(curve[4]);
  if (!Number.isFinite(min) || !Number.isFinite(max) || min > max) return fallback;
  const va = curve.length === 8 ? (Number(curve[5]) || 0) : (Number(varVec?.[0]) || 0);
  const vb = curve.length === 8 ? (Number(curve[6]) || 0) : (Number(varVec?.[1]) || 0);
  const vc = curve.length === 8 ? (Number(curve[7]) || 0) : (Number(varVec?.[2]) || 0);
  if (a === 0 && b === 0 && c === 0 && va === 0 && vb === 0 && vc === 0) return fallback;
  const ca = a + u * va;
  const cb = b + u * vb;
  const cc = c + u * vc;
  return Math.max(min, Math.min(max, (ca * t + cb) * t + cc));
}

export function resolveBlendMode(mode, THREE, shaderName = null) {
  if (!THREE) return 0;
  if (shaderName === 'ScreenDistortion') {
    return THREE.AdditiveBlending;
  }
  switch (mode) {
    case 1: // Additive
    case 3: // Screen / Additive
      return THREE.AdditiveBlending;
    case 2: // Multiply
      return THREE.MultiplyBlending;
    case 4: // Distort (approximated as additive until a refraction pass exists)
    case 5: // Distort / subtractive variant
      return THREE.AdditiveBlending;
    case 0: // Opaque / Normal
    default:
      return THREE.NormalBlending;
  }
}

// ========================================================
// SCREEN DISTORTION REFRACTION (Fase C-1, VFX_REWRITE_ANALYSIS §5/6)
// ========================================================
// Primitivos ScreenDistortion renderizavam como aditivo (ver resolveBlendMode):
// o quad de distorção adicionava brilho em vez de refratar o fundo. Aqui o
// material amostra um snapshot linear da cena (preparado por main.js a cada
// frame em distortionSceneState) e desloca a UV de tela pelo vetor da textura
// de distorção (R/G centrados em 0,5 — medido no catálogo: desvio ±0,04–0,46
// conforme a textura), modulado pela máscara (slot *mask*: forma no alpha) e
// pelo alpha da curva rqAlpha (vertex color). Sem textura de distorção
// resolvida, o runner mantém o fallback aditivo anterior.
//
// Escopos: C-1 = primitivos de quad pool (SPRITE/ORIENTED_SPRITE/FLARE/
// SCREEN_SPRITE/HAVOK_SPRITE/SPARK/CLOUD/WEATHERFX = 1.773); C-1b = CYLINDER/
// LINE/BEZIER/LIGHTNING/TRAIL (962), com atributo color vec4 adicionado às
// geometrias desses modos e uma malha registrada por instância/submalha no
// snapshot. MODEL/SCREENFLASH ScreenDistortion seguem no fallback aditivo
// até a C-2.
export const DISTORTION_REFRACTION_STRENGTH = 0.04;

export const distortionSceneState = {
  // Uniform entry compartilhado por todos os materiais de refração: main.js
  // aponta .value para a textura do snapshot da cena a cada frame.
  sceneUniform: { value: null },
  // Meshes de quad pool com material de refração (para ocultar no snapshot).
  meshes: new Set(),
};

export function hasVisibleDistortionMeshes() {
  for (const mesh of distortionSceneState.meshes) {
    let obj = mesh;
    let visible = true;
    while (obj) {
      if (!obj.visible) { visible = false; break; }
      obj = obj.parent;
    }
    if (visible) return true;
  }
  return false;
}

const DISTORTION_VERTEX_SHADER = /* glsl */`
varying vec2 vUv;
varying vec4 vColor;
varying vec2 vScreenUv;
void main() {
  vUv = uv;
  #ifdef USE_COLOR_ALPHA
    vColor = color;
  #elif defined( USE_COLOR )
    vColor = vec4( color, 1.0 );
  #else
    vColor = vec4( 1.0 );
  #endif
  vec4 clipPosition = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
  vScreenUv = clipPosition.xy / clipPosition.w * 0.5 + 0.5;
  gl_Position = clipPosition;
}`;

const DISTORTION_FRAGMENT_SHADER = /* glsl */`
uniform sampler2D tScene;
uniform sampler2D tDistort;
uniform sampler2D tMask;
uniform float uStrength;
uniform float uHasMask;
uniform vec2 uUvOffset;
uniform float uUvScale;
varying vec2 vUv;
varying vec4 vColor;
varying vec2 vScreenUv;
void main() {
  vec2 duv = vUv * uUvScale + uUvOffset;
  vec2 offset = ( texture2D( tDistort, duv ).rg - 0.5 ) * 2.0 * uStrength;
  float mask = uHasMask > 0.5 ? texture2D( tMask, duv ).a : 1.0;
  // Feather na borda do quad: sem máscara dedicada (598 primitivos no
  // catálogo), o B da textura de distorção é ~constante (medido) e não serve
  // como forma — a borda macia evita a costura do retângulo.
  float edge = smoothstep( 0.0, 0.15, vUv.x ) * smoothstep( 1.0, 0.85, vUv.x )
             * smoothstep( 0.0, 0.15, vUv.y ) * smoothstep( 1.0, 0.85, vUv.y );
  float strength = clamp( mask * edge, 0.0, 1.0 ) * clamp( vColor.a, 0.0, 1.0 );
  vec2 sceneUv = clamp( vScreenUv + offset * strength, 0.0, 1.0 );
  gl_FragColor = vec4( texture2D( tScene, sceneUv ).rgb, strength );
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export function createDistortionRefractionMaterial(THREE, { distortTexture, maskTexture = null, depthTest = true } = {}) {
  if (!THREE?.ShaderMaterial || !distortTexture) return null;
  return new THREE.ShaderMaterial({
    uniforms: {
      tScene: distortionSceneState.sceneUniform,
      tDistort: { value: distortTexture },
      tMask: { value: maskTexture || distortTexture },
      uStrength: { value: DISTORTION_REFRACTION_STRENGTH },
      uHasMask: { value: maskTexture ? 1 : 0 },
      uUvOffset: { value: THREE.Vector2 ? new THREE.Vector2(0, 0) : { x: 0, y: 0 } },
      uUvScale: { value: 1 },
    },
    vertexShader: DISTORTION_VERTEX_SHADER,
    fragmentShader: DISTORTION_FRAGMENT_SHADER,
    vertexColors: true,
    transparent: true,
    blending: THREE.NormalBlending,
    depthTest: depthTest !== false,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}

// ========================================================
// BONE ATTACHMENT RESOLUTION
// ========================================================

export function resolveAttachmentTarget(effectId, textures = []) {
  const text = (String(effectId || '') + ' ' + (textures || []).join(' ')).toLowerCase();

  // Specific left hand keywords
  if (/lhand|left_hand|l_hand|lefthand|clawl|l_arm|l_wrist|l_finger/.test(text)) {
    return { boneName: 'Bip01 L Hand', slot: 'Mão Esquerda', priority: 10 };
  }
  // Specific right hand / weapon / projectile keywords
  if (/rhand|right_hand|r_hand|righthand|clawr|r_arm|r_wrist|r_finger|handblast|webyank|webzip|hammer|sword|shieldthrow/.test(text)) {
    return { boneName: 'Bip01 R Hand', slot: 'Mão Direita', priority: 10 };
  }
  // Unibeam / chest power
  if (/uniblast|chest|torso|bodyflame|body_fx|heart|core/.test(text)) {
    return { boneName: 'Bip01 Spine2', slot: 'Peito / Tórax', priority: 8 };
  }
  // Generic hand / punch / slash / fist
  if (/hand|fist|punch|slash|claw|grab|cast/.test(text)) {
    return { boneName: 'Bip01 R Hand', slot: 'Mão Direita', priority: 7 };
  }
  // Head / eyes / vision / breath / face
  if (/head|eye|mouth|face|mask|breath|jaw|gaze|vision|helmet/.test(text)) {
    return { boneName: 'Bip01 Head', slot: 'Cabeça', priority: 8 };
  }
  // Left foot
  if (/lfoot|left_foot|l_foot|l_leg/.test(text)) {
    return { boneName: 'Bip01 L Foot', slot: 'Pé Esquerdo', priority: 9 };
  }
  // Right foot / kick / stomp
  if (/rfoot|right_foot|r_foot|r_leg|kick/.test(text)) {
    return { boneName: 'Bip01 R Foot', slot: 'Pé Direito', priority: 9 };
  }
  // Ground / impact / floor / crater / shockwave
  if (/ground|floor|crater|shockwave|puddle|stomp|quake|earthquake/.test(text)) {
    return { boneName: null, slot: 'Chão / Impacto', isGround: true, priority: 6 };
  }
  // Default to chest / spine for full body aura / character power
  return { boneName: 'Bip01 Spine', slot: 'Centro do Personagem', priority: 1 };
}

export function findBoneInModel(model, boneName) {
  if (!model || !boneName) return null;
  const target = boneName.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!target) return null;
  let exact = null;
  let partial = null;
  model.traverse((obj) => {
    if (exact || !obj.isBone) return;
    const name = (obj.name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!name) return;
    if (name === target) {
      exact = obj;
      return;
    }
    // Attach bones share a prefix with their parent ("Bip01 R Hand" vs
    // "Bip01 R HandAttach"); only accept a prefix match when no exact bone
    // exists in the rig.
    if (!partial && name.includes(target)) partial = obj;
  });
  return exact || partial;
}

// ========================================================
// AUTHENTIC ACTION BINDING (powerstyles/*.muc -> data.bin)
// ========================================================

// The Alchemy rqSize curves are authored in the rig's local units, and the
// decoded GLBs usually bake the unit conversion into a scaled root node
// (spiderman 0.0283, hulk 0.0195, ...). The runtime therefore measures that
// world scale and multiplies every curve by it; 0.0254 m/in is only the
// fallback used for scenery or a rig without a measurable scale.
export const WORLD_UNIT_METERS = 0.0254;
export const METERS_TO_INCHES = 1 / WORLD_UNIT_METERS;
export const DEFAULT_PRIMITIVE_SIZE_IN = 12;
export const SCENERY_CATEGORIES = new Set(['map', 'common', 'flares', 'menu', 'renderfx']);

// EBOLT_* -> ordered bone candidates. Mirrors vfx_actions.py, which resolves
// the enums from the .muc files; kept in JS so runtime fallbacks are explicit.
export const BOLT_CANDIDATES = {
  EBOLT_LHAND: ['Bip01 L Hand'],
  EBOLT_RHAND: ['Bip01 R Hand'],
  EBOLT_LHANDATTACH: ['Bip01 L HandAttach', 'Bip01 L Hand'],
  EBOLT_RHANDATTACH: ['Bip01 R HandAttach', 'Bip01 R Hand'],
  EBOLT_TORSO: ['Bip01 Spine2', 'Bip01 Spine1', 'Bip01 Spine'],
  EBOLT_LOWER_TORSO: ['Bip01 Spine', 'Bip01 Spine1', 'Bip01 Pelvis'],
  EBOLT_PELVIS: ['Bip01 Pelvis'],
  EBOLT_ROOT: ['Bip01'],
  EBOLT_HEAD: ['Bip01 Head'],
  EBOLT_NECK: ['Bip01 Neck'],
  EBOLT_LFOOT: ['Bip01 L Foot'],
  EBOLT_RFOOT: ['Bip01 R Foot'],
  EBOLT_LFOOTATTACH01: ['Bip01 L FootAttach01', 'Bip01 L Foot'],
  EBOLT_RFOOTATTACH01: ['Bip01 R FootAttach01', 'Bip01 R Foot'],
  EBOLT_LFOREARM: ['Bip01 L Forearm'],
  EBOLT_RFOREARM: ['Bip01 R Forearm'],
  EBOLT_LFOREARMATTACH01: ['Bip01 L ForearmAttach01', 'Bip01 L Forearm'],
  EBOLT_LFOREARMATTACH02: ['Bip01 L ForearmAttach02', 'Bip01 L ForearmAttach01', 'Bip01 L Forearm'],
  EBOLT_RFOREARMATTACH: ['Bip01 R ForearmAttach', 'Bip01 R Forearm'],
  EBOLT_RFOREARMATTACH01: ['Bip01 R ForearmAttach01', 'Bip01 R Forearm'],
  EBOLT_LUPPERARM: ['Bip01 L UpperArm'],
  EBOLT_RUPPERARM: ['Bip01 R UpperArm'],
  EBOLT_LCLAVICLE: ['Bip01 L Clavicle'],
  EBOLT_RCLAVICLE: ['Bip01 R Clavicle'],
  EBOLT_LTHIGH: ['Bip01 L Thigh'],
  EBOLT_RTHIGH: ['Bip01 R Thigh'],
  EBOLT_LCALF: ['Bip01 L Calf'],
  EBOLT_RCALF: ['Bip01 R Calf'],
  EBOLT_LANKLE: ['Bip01 L Foot', 'Bip01 L Calf'],
  EBOLT_RANKLE: ['Bip01 R Foot', 'Bip01 R Calf'],
  EBOLT_LHIPATTACH: ['Bip01 L HipAttach', 'Bip01 Pelvis'],
  EBOLT_RHIPATTACH: ['Bip01 R HipAttach', 'Bip01 Pelvis'],
  EBOLT_LSHOULDERATTACH: ['Bip01 L ShoulderAttach', 'Bip01 L UpperArm'],
  EBOLT_RSHOULDERATTACH: ['Bip01 R ShoulderAttach', 'Bip01 R UpperArm'],
  EBOLT_CARRYATTACH: ['Bip01 CarryAttach', 'Bip01 R Hand'],
  EBOLT_OBJECT_TRANSFORM: [],
  EBOLT_ORIGIN: [],
  EBOLT_NONE: [],
  EBOLT_BOLTBASE: [],
  EBOLT_BOLTEND: [],
  EBOLT_SPECIAL1: ['Bip01 Spine2', 'Bip01 Spine'],
  EBOLTON_WEAPON: ['Bip01 R HandAttach', 'Bip01 R Hand'],
  EBOLTON_ALT_WEAPON: ['Bip01 R HandAttach', 'Bip01 R Hand'],
  EBOLTON_ALT_WEAPON2: ['Bip01 R HandAttach', 'Bip01 R Hand'],
  EBOLTON_ALT_WEAPON3: ['Bip01 R HandAttach', 'Bip01 R Hand'],
  EBOLTON_ALT_WEAPON4: ['Bip01 R HandAttach', 'Bip01 R Hand'],
  EBOLTON_ALT_WEAPON5: ['Bip01 R HandAttach', 'Bip01 R Hand'],
  EBOLTON_CLAW_LEFT: ['Bip01 L HandAttach', 'Bip01 L Hand'],
  EBOLTON_CLAW_RIGHT: ['Bip01 R HandAttach', 'Bip01 R Hand'],
  EBOLTON_CAPE: ['Bip01 Spine2', 'Bip01 Spine'],
  EBOLTON_HAIR: ['Bip01 Head'],
  EBOLTON_TAIL: ['Bip01 Pelvis'],
  EBOLTON_WINGS: ['Bip01 Spine2', 'Bip01 Spine'],
  EBOLTON_NONE: [],
  EBOLTON_MAX: [],
};
for (let index = 1; index <= 7; index += 1) {
  BOLT_CANDIDATES[`EBOLT_FX${String(index).padStart(2, '0')}`] = [`fx${String(index).padStart(2, '0')}`, 'Bip01 Spine2', 'Bip01 Spine'];
}
for (let index = 1; index <= 5; index += 1) {
  BOLT_CANDIDATES[`EBOLT_BOLT${String(index).padStart(2, '0')}`] = [`Bolt_${String(index).padStart(2, '0')}`, 'Bip01 Spine2', 'Bip01 Spine'];
}
export function resolveBoltCandidates(label) {
  if (typeof label !== 'string' || !label.trim()) return [];
  const raw = label.trim();
  const upper = raw.toUpperCase();
  if (Object.hasOwn(BOLT_CANDIDATES, upper)) return [...BOLT_CANDIDATES[upper]];
  if (upper.startsWith('EBOLT_FX')) {
    const index = Number(upper.split('FX').pop()) || 1;
    return [`fx${String(index).padStart(2, '0')}`, 'Bip01 Spine2', 'Bip01 Spine'];
  }
  if (upper.startsWith('EBOLT_BOLT')) {
    const index = Number(upper.split('BOLT').pop()) || 1;
    return [`Bolt_${String(index).padStart(2, '0')}`, 'Bip01 Spine2', 'Bip01 Spine'];
  }
  if (upper.startsWith('EBOLT_FLOAT')) return ['Bip01 Spine2', 'Bip01 Spine'];
  if (upper.startsWith('EBOLT_')) return ['Bip01 Spine2', 'Bip01 Spine', 'Bip01 Pelvis'];
  if (raw.toLowerCase() === 'bip01') return ['Bip01'];
  if (raw.toLowerCase() === 'motion') return ['Motion', 'Bip01'];
  if (/^fx0?\d+$/i.test(raw)) {
    const index = Number(raw.replace(/\D/g, '')) || 1;
    return [`fx${String(index).padStart(2, '0')}`, 'Bip01 Spine2', 'Bip01 Spine'];
  }
  return [raw];
}

/**
 * Plan how an effect may be anchored/played for the currently loaded model.
 *
 * Sources of truth (in order):
 *  1. assets/vfx/action_map.json (powerstyles/*.muc) -> actor, clip, trigger, bone.
 *  2. effects.json `character`/`modelIds` -> ownership.
 *  3. The effect category -> scenery effects never anchor on a character.
 *
 * Returns a serialisable plan; `suspended` means the effect belongs to another
 * character and no representative model exists to load, so it must not render.
 */
export function planEffectBinding(effect, {
  actionMap = null,
  loadedModel = null,
  models = [],
  isProp = () => false,
  modelCharacter = null,
} = {}) {
  const base = {
    effectId: effect?.id || null,
    effectCharacter: effect?.character || null,
    actors: [],
    actor: null,
    entry: null,
    clip: null,
    animEnum: null,
    time: null,
    triggerTime: 0,
    persistent: false,
    kind: null,
    bolt: null,
    bone: null,
    boneCandidates: [],
    anchor: null,
    loadedCharacter: null,
    targetCharacter: null,
    targetModel: null,
    targetModelId: null,
    compatible: false,
    ownerModelMatch: false,
    requiresModelLoad: false,
    suspended: false,
    anchorMode: 'origin',
    hasAction: false,
    scenery: false,
    clipAvailable: null,
    recipient: 'caster',
    fxLevel: null,
  };
  if (!effect) return base;

  const characters = actionMap?.characters || {};
  const entries = Array.isArray(actionMap?.effects?.[effect.id]) ? actionMap.effects[effect.id] : [];
  const actors = Array.isArray(actionMap?.actors?.[effect.id]) ? actionMap.actors[effect.id].slice() : [];
  const effectModels = Array.isArray(effect.modelIds) ? effect.modelIds : [];
  const loadedId = loadedModel?.id || null;

  const characterFor = (model) => {
    if (!model) return null;
    if (typeof modelCharacter === 'function') {
      const resolved = modelCharacter(model);
      if (resolved) return resolved;
    }
    const id = model.id;
    for (const [name, info] of Object.entries(characters)) {
      if (info?.representativeModel === id || (info?.modelIds || []).includes(id)) return name;
    }
    return null;
  };

  const loadedCharacter = characterFor(loadedModel);
  const propMatch = Boolean(loadedId && loadedModel && isProp(loadedModel) && effectModels.includes(loadedId));
  const explicitOwner = Boolean(effect.character) || effectModels.length > 0;
  const scenery = !propMatch && SCENERY_CATEGORIES.has(effect.category);

  let actor = null;
  if (loadedCharacter && actors.includes(loadedCharacter)) actor = loadedCharacter;
  else if (effect.character && actors.includes(effect.character)) actor = effect.character;
  else if (actors.length) actor = actors[0];
  else if (effect.character) actor = effect.character;

  const score = (entry) => {
    let value = 0;
    if (entry?.kind === 'fx_core') value += 4;
    if (entry?.anchor === 'bone' && entry?.bone) value += 3;
    else if (entry?.anchor === 'bone') value += 1;
    if (entry?.clip) value += 2;
    if (Number.isFinite(entry?.time) && entry.time >= 0) value += 1;
    if (entry?.boltResolved) value += 0.5;
    return value;
  };
  const actorEntries = entries.filter((entry) => entry.actor === actor);
  const pool = actorEntries.length ? actorEntries : entries;
  const entry = pool.slice().sort((a, b) => score(b) - score(a))[0] || null;

  let targetCharacter = null;
  if (!scenery && explicitOwner) targetCharacter = effect.character || actor || null;

  // Candidate models for the owning character. `action_map.characters` is the
  // primary source; `effects.json modelIds` is the fallback when the powerstyle
  // map has no entry (or failed to load).
  let targetModel = null;
  if (!scenery && explicitOwner) {
    const info = characters[targetCharacter];
    const candidateIds = [];
    if (info?.representativeModel) candidateIds.push(info.representativeModel);
    if (!targetCharacter || effect.character === targetCharacter) {
      for (const id of effectModels) if (!candidateIds.includes(id)) candidateIds.push(id);
    }
    for (const id of (info?.modelIds || [])) if (!candidateIds.includes(id)) candidateIds.push(id);
    for (const id of candidateIds) {
      const found = models.find((model) => model.id === id);
      if (found) {
        targetModel = found;
        break;
      }
    }
  }

  const ownerMatch = Boolean(loadedCharacter && targetCharacter && loadedCharacter === targetCharacter);
  const actorMatch = Boolean(loadedCharacter && actors.includes(loadedCharacter));
  const ownerModelMatch = Boolean(loadedId && effectModels.includes(loadedId));
  const compatible = Boolean(loadedModel) && !scenery && (propMatch || ownerModelMatch || ownerMatch || actorMatch);

  const requiresModelLoad = !scenery && explicitOwner && !compatible && Boolean(targetModel);
  const suspended = !scenery && explicitOwner && !compatible && !targetModel;

  const recipient = entry?.recipient || 'caster';
  const isNonCaster = recipient !== 'caster';

  let anchorMode = 'origin';
  if (compatible && !isNonCaster) {
    anchorMode = entry?.anchor === 'bone' && (entry?.bone || entry?.boneCandidates?.length)
      ? 'bone'
      : (entry?.anchor === 'origin' ? 'origin' : 'model');
  }

  const bolt = !isNonCaster ? (entry?.bolt || null) : null;
  const bone = !isNonCaster ? (entry?.bone || null) : null;
  const boneCandidates = !isNonCaster && Array.isArray(entry?.boneCandidates) && entry.boneCandidates.length
    ? entry.boneCandidates.slice()
    : (!isNonCaster ? resolveBoltCandidates(bolt || bone) : []);

  return {
    ...base,
    actors,
    actor,
    entry,
    clip: entry?.clip || null,
    animEnum: entry?.animEnum || null,
    time: Number.isFinite(entry?.time) ? entry.time : null,
    triggerTime: Number.isFinite(entry?.time) && entry.time > 0 ? entry.time : 0,
    persistent: Boolean(entry?.persistent) || (Number.isFinite(entry?.time) && entry.time < 0),
    kind: entry?.kind || null,
    bolt,
    bone,
    boneCandidates,
    anchor: isNonCaster ? 'origin' : (entry?.anchor || null),
    recipient,
    loadedCharacter,
    targetCharacter,
    targetModel,
    targetModelId: targetModel?.id || null,
    compatible,
    ownerModelMatch,
    requiresModelLoad,
    suspended,
    anchorMode,
    hasAction: Boolean(entry),
    scenery,
    clipAvailable: null,
    fxLevel: entry?.fxLevel ?? null,
  };
}


function createFallbackGlowTexture(THREE) {
  if (typeof document === 'undefined' || !THREE) return null;
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const grad = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255, 255, 255, 1)');
  grad.addColorStop(0.2, 'rgba(255, 255, 255, 0.8)');
  grad.addColorStop(0.6, 'rgba(255, 255, 255, 0.25)');
  grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

function proceduralTextureKind(value) {
  if (typeof value !== 'string') return null;
  const name = value.toLowerCase();
  if (/lightning|electric|shckbnd|spark/.test(name)) return 'lightning';
  if (/flame|fire|burn|scorch|candle/.test(name)) return 'flame';
  if (/ice|frost|snow/.test(name)) return 'ice';
  if (/bubble/.test(name)) return 'bubble';
  if (/crack|debris/.test(name)) return 'crack';
  if (/ripple|wave|puddle/.test(name)) return 'ripple';
  if (/rain|water|spray|splash/.test(name)) return 'droplet';
  if (/feather|fur|hair/.test(name)) return 'streak';
  if (/halo|flare|spots|glow/.test(name)) return 'glow';
  return null;
}

function createProceduralTexture(kind, THREE) {
  if (kind === 'glow') return createFallbackGlowTexture(THREE);
  if (typeof document === 'undefined' || !THREE) return null;
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.clearRect(0, 0, 128, 128);
  ctx.lineCap = 'round';
  if (kind === 'lightning') {
    ctx.strokeStyle = 'rgba(255,255,255,0.95)';
    ctx.shadowColor = '#66aaff';
    ctx.shadowBlur = 12;
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(20, 4);
    for (let i = 1; i <= 8; i += 1) ctx.lineTo(20 + i * 11 + (i % 2 ? -18 : 18), i * 15);
    ctx.stroke();
  } else if (kind === 'flame') {
    const gradient = ctx.createRadialGradient(64, 82, 4, 64, 70, 58);
    gradient.addColorStop(0, 'rgba(255,255,210,1)');
    gradient.addColorStop(0.35, 'rgba(255,170,40,0.9)');
    gradient.addColorStop(1, 'rgba(255,40,0,0)');
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.moveTo(64, 8);
    ctx.bezierCurveTo(105, 55, 112, 92, 64, 122);
    ctx.bezierCurveTo(16, 92, 24, 48, 64, 8);
    ctx.fill();
  } else if (kind === 'ice') {
    ctx.fillStyle = 'rgba(190,235,255,0.9)';
    ctx.shadowColor = '#70cfff';
    ctx.shadowBlur = 8;
    for (let i = 0; i < 7; i += 1) {
      const x = 18 + i * 15;
      ctx.beginPath();
      ctx.moveTo(x, 120 - (i % 3) * 18);
      ctx.lineTo(x + 12, 12 + (i % 2) * 20);
      ctx.lineTo(x + 24, 120 - (i % 3) * 18);
      ctx.closePath();
      ctx.fill();
    }
  } else if (kind === 'bubble') {
    ctx.strokeStyle = 'rgba(210,245,255,0.9)';
    ctx.lineWidth = 5;
    ctx.shadowColor = '#66cfff';
    ctx.shadowBlur = 10;
    ctx.beginPath();
    ctx.arc(64, 64, 48, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    ctx.beginPath();
    ctx.arc(48, 46, 12, 0, Math.PI * 2);
    ctx.fill();
  } else if (kind === 'crack') {
    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.lineWidth = 4;
    ctx.shadowColor = '#ffffff';
    ctx.shadowBlur = 5;
    for (let i = 0; i < 6; i += 1) {
      ctx.beginPath();
      ctx.moveTo(64, 64);
      ctx.lineTo(8 + i * 21, 8 + (i % 2) * 100);
      ctx.stroke();
    }
  } else if (kind === 'ripple') {
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = 5;
    for (let r = 12; r <= 58; r += 14) {
      ctx.beginPath();
      ctx.arc(64, 64, r, 0, Math.PI * 2);
      ctx.stroke();
    }
  } else if (kind === 'droplet') {
    ctx.fillStyle = 'rgba(210,240,255,0.85)';
    for (let i = 0; i < 12; i += 1) {
      const x = 12 + ((i * 37) % 110);
      const y = 10 + ((i * 53) % 105);
      ctx.beginPath();
      ctx.ellipse(x, y, 3, 9, 0.3, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (kind === 'streak') {
    ctx.strokeStyle = 'rgba(255,255,255,0.75)';
    ctx.lineWidth = 3;
    for (let i = 0; i < 16; i += 1) {
      const x = 8 + i * 8;
      ctx.beginPath();
      ctx.moveTo(x, 12);
      ctx.quadraticCurveTo(x + 18, 64, x - 4, 118);
      ctx.stroke();
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  return texture;
}

// ========================================================
// PRIMITIVE RUNNER (WebGL Alchemy Interpreter)
// ========================================================

export function filterEffectPrimitives(prims, binding = null) {
  if (!Array.isArray(prims) || !prims.length) return [];
  const visible = prims.filter((p) => p && p.renderFlags?.show !== false);
  const fxLevel = Number(binding?.fxLevel);
  if (Number.isInteger(fxLevel) && fxLevel >= 1 && fxLevel <= 8) {
    const bit = 1 << (fxLevel - 1);
    const matching = visible.filter((p) => {
      const f1 = parseInt(p?.flags?.primitive || '0', 16) >>> 0;
      const mask = (f1 >>> 24) & 0xff;
      return mask === 0 || (mask & bit) === 0;
    });
    if (matching.length > 0 || visible.some((p) => {
      const f1 = parseInt(p?.flags?.primitive || '0', 16) >>> 0;
      return ((f1 >>> 24) & 0xff) !== 0;
    })) return matching;
  }
  return visible;
}

function makeRng(seed) {
  let s = (Math.floor(seed * 2147483647) || 1234567) >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function computeKinematicPosition(inst, age, endpoint2, outPos, outVel = null) {
  const ox = endpoint2 ? inst.ox2 : inst.ox;
  const oy = endpoint2 ? inst.oy2 : inst.oy;
  const oz = endpoint2 ? inst.oz2 : inst.oz;
  const vx = endpoint2 ? inst.vx2 : inst.vx;
  const vy = endpoint2 ? inst.vy2 : inst.vy;
  const vz = endpoint2 ? inst.vz2 : inst.vz;
  const ax = endpoint2 ? inst.ax2 : inst.ax;
  const ay = endpoint2 ? inst.ay2 : inst.ay;
  const az = endpoint2 ? inst.az2 : inst.az;
  const d = Math.max(0, endpoint2 ? inst.drag2 : inst.drag);
  const t = Math.max(0, age);

  if (d > 1e-4) {
    const expD = Math.exp(-d * t);
    const k1 = (1 - expD) / d;
    const invD = 1 / d;
    outPos.set(
      ox + (vx - ax * invD) * k1 + ax * invD * t,
      oy + (vy - ay * invD) * k1 + ay * invD * t,
      oz + (vz - az * invD) * k1 + az * invD * t,
    );
    if (outVel) {
      outVel.set(
        vx * expD + ax * k1,
        vy * expD + ay * k1,
        vz * expD + az * k1,
      );
    }
  } else {
    const halfT2 = 0.5 * t * t;
    outPos.set(
      ox + vx * t + ax * halfT2,
      oy + vy * t + ay * halfT2,
      oz + vz * t + az * halfT2,
    );
    if (outVel) {
      outVel.set(vx + ax * t, vy + ay * t, vz + az * t);
    }
  }
}

class VfxPrimitiveRunner {
  constructor(primitive, runtime, effectThumb, depth = 0) {
    this.primitive = primitive;
    this.runtime = runtime;
    this.THREE = runtime.THREE;
    this.depth = depth;
    this.delay = Math.max(0, Number(primitive.delay) || 0);
    if (primitive.renderFlags?.actOnTime && Number(primitive.timeToAct) > 0) {
      this.delay += Number(primitive.timeToAct);
    }
    this.delayVar = Number(primitive.delayVar) || 0;
    const authoredLife = Number(primitive.life);
    this.life = Number.isFinite(authoredLife) ? Math.max(0, authoredLife) : runtime.loopTime;
    this.lifeVar = Number(primitive.lifeVar) || 0;
    this.particleSpawnTime = Math.max(0, Number(primitive.particleSpawnTime) || 0);
    this.particleTravelTime = Math.max(0, Number(primitive.particleTravelTime) || 0);
    this.particleLifeScale = Number(primitive.particleLifeScale) > 0 ? Number(primitive.particleLifeScale) : 1.0;

    this.mesh = null;
    this.particles = null;
    this.instances = [];
    this.subMeshes = [];
    this.modelMixers = [];
    this.renderMode = 'none';
    this.maxInstances = 1;
    this.soundPlayed = false;
    this.soundAudio = null;
    this.shakeTriggered = false;
    this.ownedTexture = null;
    this.disposed = false;
    this.ownedGeometries = [];
    this.ownedMaterials = [];
    this.trail = null;
    this.childRunners = [];
    this.childDeathSpawned = false;
    this.childIntervalTimer = 0;
    this.isScreenFlash = false;
    this.screenSpace = false;

    if (!this.THREE) return;

    this.isDistortion = primitive.shaderName === 'ScreenDistortion';
    const shaderTexs = Array.isArray(primitive.shaderTextures) ? primitive.shaderTextures : [];
    const masks = Array.isArray(primitive.maskTextures) ? primitive.maskTextures : [];
    let texCandidates = shaderTexs;
    if (
      this.isDistortion &&
      masks.length > 0 &&
      (!shaderTexs.length || String(shaderTexs[0]).toLowerCase().includes('fxt_default_d'))
    ) {
      texCandidates = [...masks].reverse().concat(shaderTexs);
    }

    const texPath = runtime.resolveTexturePath(texCandidates, effectThumb);
    this.texture = runtime.loadTexture(texPath);
    const scroll = primitive.scrollVelocity || [0, 0, 0];
    if (this.texture && !primitive.animatedFrame?.enabled && (scroll[0] !== 0 || scroll[1] !== 0 || primitive.rqUVScroll || primitive.rqUVScale)) {
      this.texture = typeof this.texture.clone === 'function' ? this.texture.clone() : this.texture;
      if (this.texture) {
        this.texture.needsUpdate = true;
        this.ownedTexture = this.texture;
      }
    }
    this.blendMode = resolveBlendMode(primitive.blendMode, this.THREE, primitive.shaderName);

    // Refração (Fase C-1): resolve a textura vetorial (*distort*, R/G) e a
    // máscara (*mask*, forma no alpha) pelos slots do primitivo. Sem thumb de
    // fallback aqui — nome não resolvido no mapa não vira textura errada.
    this.distortionTexture = null;
    this.maskTexture = null;
    this.refractionMaterial = null;
    this.refractionMaterials = [];
    this._refractionOffset = { x: 0, y: 0 };
    this._refractionScale = 1;
    if (this.isDistortion && typeof runtime.resolveTexturePath === 'function' && typeof runtime.loadTexture === 'function') {
      const slotValues = primitive.shaderTextureSlots && typeof primitive.shaderTextureSlots === 'object'
        ? Object.entries(primitive.shaderTextureSlots).sort(([a], [b]) => Number(a) - Number(b)).map(([, v]) => v)
        : [];
      const candidates = [...slotValues, ...(Array.isArray(primitive.maskTextures) ? primitive.maskTextures : []), ...shaderTexs];
      const pick = (test) => {
        const name = candidates.find((c) => typeof c === 'string' && test(c.toLowerCase()));
        if (!name) return null;
        const path = runtime.resolveTexturePath([name]);
        return path && !path.startsWith('procedural:') ? runtime.loadTexture(path) : null;
      };
      this.distortionTexture = pick((n) => n.includes('distort') && !n.includes('mask'));
      this.maskTexture = pick((n) => n.includes('mask'));
    }

    this._createMesh();
    this._setupChildren();
  }

  _setupChildren() {
    if (this.depth >= 1 || !this.runtime.effectsById || !this.primitive) return;
    const childIds = [this.primitive.deathFx, this.primitive.intervalFx].filter(Boolean);
    for (const cid of childIds) {
      const target = this.runtime.resolveEffect(cid);
      if (!target?.definition?.primitives?.length) continue;
      const childFiltered = filterEffectPrimitives(target.definition.primitives, this.runtime.binding);
      const childPrims = childFiltered.length ? childFiltered : target.definition.primitives;
      for (const cp of childPrims) {
        const cr = new VfxPrimitiveRunner(cp, this.runtime, target.thumb, this.depth + 1);
        this.childRunners.push({
          trigger: cid === this.primitive.deathFx ? 'death' : 'interval',
          runner: cr,
          activeSince: -Infinity,
        });
      }
    }
  }

  _buildInstanceList(count, isCloud = false) {
    const p = this.primitive;
    const scale = this.runtime.worldScale || WORLD_UNIT_METERS;
    const rng = makeRng((p.type || 1) * 131 + (p.life || 1) * 97 + count * 17);
    const list = [];
    const cloudSpawnTime = Math.max(0, sampleRangedFloat(
      this.particleSpawnTime,
      p.particleSpawnTimeVar,
      rng,
    ));
    const span = isCloud
      ? cloudSpawnTime
      : (count > 1 ? this.delayVar : 0);

    for (let i = 0; i < count; i += 1) {
      const frac = count > 1 ? i / count : 0;
      const o1 = alchemyToThree(sampleRangedVec(p.rvOrigin, rng), scale);
      const v1 = alchemyToThree(sampleRangedVec(p.rvVelocity, rng), scale);
      const a1 = alchemyToThree(sampleRangedVec(p.rvAcceleration, rng), scale);
      const g1 = sampleRangedFloat(p.gravity, p.gravityVar, rng) * scale;
      a1[1] += g1;

      const hasOrigin2 = Boolean(p.rvOrigin2 || p.rvVelocity2 || p.rvAcceleration2 || p.gravity2);
      const o2 = hasOrigin2 ? alchemyToThree(sampleRangedVec(p.rvOrigin2, rng), scale) : [...o1];
      const v2 = hasOrigin2 ? alchemyToThree(sampleRangedVec(p.rvVelocity2, rng), scale) : [0, 0, 0];
      const a2 = hasOrigin2 ? alchemyToThree(sampleRangedVec(p.rvAcceleration2, rng), scale) : [0, 0, 0];
      const g2 = sampleRangedFloat(p.gravity2, p.gravity2Var, rng) * scale;
      a2[1] += g2;

      // Fall back to small outward sphere scatter only for clouds that have no motion vectors.
      if (isCloud && !p.rvVelocity && !p.rvAcceleration && !g1 && !p.rvOrigin) {
        const theta = rng() * Math.PI * 2;
        const phi = Math.acos(2 * rng() - 1);
        const radiusIn = Number(p.radius) > 0 ? Number(p.radius) * METERS_TO_INCHES : 12;
        const speed = (0.4 + rng() * 0.8) * Math.max(0.3, radiusIn * 0.5) * scale;
        v1[0] = Math.sin(phi) * Math.cos(theta) * speed;
        v1[1] = Math.cos(phi) * speed + 0.1 * scale;
        v1[2] = Math.sin(phi) * Math.sin(theta) * speed;
      }

      const startVec = alchemyToThree(sampleRangedVec(p.rvStartVec, rng), scale);
      const endVec = alchemyToThree(sampleRangedVec(p.rvEndVec, rng), scale);
      const orientAxis = alchemyToThree(sampleRangedVec(p.rvOrientAxis, rng), 1);
      const rotAxis = alchemyToThree(sampleRangedVec(p.rvRotationAxis, rng), 1);
      const tfRot = alchemyToThree(sampleRangedVec(p.rvTransformRotation, rng), 1);
      const angVel = alchemyToThree(sampleRangedVec(p.havokAngularVelocity, rng), 1);

      let instSpawnOffset = 0;
      if (span > 0) {
        instSpawnOffset = isCloud
          ? (frac + rng() * (1 / Math.max(1, count))) * span
          : (count > 1 ? frac * span + rng() * (span / count) * 0.35 : 0);
      }

      const rawBaseLife = isCloud && this.particleTravelTime > 0
        ? Math.max(0.05, sampleRangedFloat(
          this.particleTravelTime,
          p.particleTravelTimeVar,
          rng,
        ))
        : this.life;
      const instLife = Math.max(0.05, sampleRangedFloat(rawBaseLife, this.lifeVar, rng) * (isCloud ? this.particleLifeScale : 1));

      list.push({
        spawnOffset: Math.min(span || 0, Math.max(0, instSpawnOffset)),
        life: instLife,
        drag: Math.max(0, sampleRangedFloat(p.drag, p.dragVar, rng)),
        drag2: Math.max(0, sampleRangedFloat(p.drag2, p.drag2Var, rng)),
        ox: o1[0], oy: o1[1], oz: o1[2],
        vx: v1[0], vy: v1[1], vz: v1[2],
        ax: a1[0], ay: a1[1], az: a1[2],
        ox2: o2[0], oy2: o2[1], oz2: o2[2],
        vx2: v2[0], vy2: v2[1], vz2: v2[2],
        ax2: a2[0], ay2: a2[1], az2: a2[2],
        startVec,
        endVec,
        orientAxis,
        rotAxis,
        tfRot,
        angVel,
        uSize: rng(),
        uAlpha: rng(),
        uRot: rng(),
        uColor2: p.colors?.start2 && p.colors.start2 !== p.colors.start1 ? rng() : 0,
        uFrameStart: rng(),
        uFrameSpeed: rng(),
        jitterSeed: rng() * 1000,
        lastJitterBucket: -1,
        jitterPoints: null,
      });
    }
    return list;
  }

  getEndTime() {
    const ownEnd = this.instances?.length
      ? this.instances.reduce((max, inst) => Math.max(max, inst.spawnOffset + inst.life), 0)
      : this.life;
    const deathTail = (this.childRunners || [])
      .filter((child) => child.trigger === 'death')
      .reduce((max, child) => Math.max(max, ownEnd + child.runner.getEndTime()), ownEnd);
    return this.delay + Math.max(ownEnd, deathTail);
  }

  _initQuadPool(count, isOriented = false) {
    const THREE = this.THREE;
    const p = this.primitive;
    const verts = count * 4;
    const geom = new THREE.BufferGeometry();
    const positions = new Float32Array(verts * 3);
    const uvs = new Float32Array(verts * 2);
    const colors = new Float32Array(verts * 4);
    const indices = [];
    for (let i = 0; i < count; i += 1) {
      const b = i * 4;
      indices.push(b, b + 1, b + 2, b, b + 2, b + 3);
      uvs[i * 8 + 0] = 0; uvs[i * 8 + 1] = 0;
      uvs[i * 8 + 2] = 1; uvs[i * 8 + 3] = 0;
      uvs[i * 8 + 4] = 1; uvs[i * 8 + 5] = 1;
      uvs[i * 8 + 6] = 0; uvs[i * 8 + 7] = 1;
    }
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geom.setAttribute('color', new THREE.BufferAttribute(colors, 4));
    geom.setIndex(indices);
    geom.setDrawRange(0, 0);

    const depthTest = p.renderFlags?.depthTest !== false;
    let mat = null;
    if (this.isDistortion && this.distortionTexture) {
      mat = createDistortionRefractionMaterial(THREE, {
        distortTexture: this.distortionTexture,
        maskTexture: this.maskTexture,
        depthTest,
      });
    }
    if (!mat) {
      mat = new THREE.MeshBasicMaterial({
        map: this.texture,
        vertexColors: true,
        transparent: true,
        blending: this.blendMode,
        depthTest,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
    }
    this.ownedGeometries.push(geom);
    this.ownedMaterials.push(mat);
    this.mesh = new THREE.Mesh(geom, mat);
    if (mat?.isShaderMaterial) this._registerRefractionMaterial(mat, this.mesh);
    this.mesh.frustumCulled = false;
    this.renderMode = isOriented ? 'oriented_pool' : 'quad_pool';
  }

  _createMesh() {
    const THREE = this.THREE;
    const p = this.primitive;
    const baseSize = this._fallbackSize();
    const canBufferMesh = Boolean(THREE.BufferGeometry && THREE.BufferAttribute && THREE.MeshBasicMaterial && THREE.Mesh);
    const countRng = makeRng((p.type || 1) * 313 + (p.life || 0) * 197 + (p.count || 0) * 17);
    const rawCount = Math.max(0, Math.round(sampleRangedFloat(p.count, p.countVar, countRng)));

    switch (p.typeName) {
      case 'FXPRIM_TYPE_PARTICLE_CLOUD':
      case 'FXPRIM_TYPE_WEATHERFX':
      case 'FXPRIM_TYPE_SPARK': {
        const isCloud = p.typeName !== 'FXPRIM_TYPE_SPARK';
        const segs = Number(p.numSegments) || 0;
        const poolCount = rawCount <= 0 ? 0 : (isCloud
          ? (segs > 0 ? Math.min(160, Math.max(4, segs)) : Math.min(120, Math.max(12, rawCount * 12)))
          : Math.min(64, Math.max(4, segs > 0 ? segs : rawCount)));
        this.maxInstances = poolCount;
        this.instances = this._buildInstanceList(poolCount, isCloud);

        if (canBufferMesh) {
          this._initQuadPool(poolCount, false);
          this.particles = this.instances;
        } else if (THREE.PointsMaterial && THREE.Points) {
          const geom = new THREE.BufferGeometry();
          geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(poolCount * 3), 3));
          geom.setAttribute('color', new THREE.BufferAttribute(new Float32Array(poolCount * 3), 3));
          const mat = new THREE.PointsMaterial({
            size: Math.max(this.runtime.worldScale * 0.3, baseSize * 0.18),
            map: this.texture,
            vertexColors: true,
            transparent: true,
            blending: this.blendMode,
            depthWrite: false,
          });
          this.ownedGeometries.push(geom);
          this.ownedMaterials.push(mat);
          this.mesh = new THREE.Points(geom, mat);
          this.renderMode = 'legacy_points';
          this.particles = this.instances;
        }
        break;
      }

      case 'FXPRIM_TYPE_SPRITE':
      case 'FXPRIM_TYPE_FLARE':
      case 'FXPRIM_TYPE_SCREEN_SPRITE':
      case 'FXPRIM_TYPE_HAVOK_SPRITE': {
        const count = Math.min(32, rawCount);
        this.maxInstances = count;
        this.instances = this._buildInstanceList(count, false);
        if (p.typeName === 'FXPRIM_TYPE_SCREEN_SPRITE') this.screenSpace = true;
        const needsQuadPool = canBufferMesh && (
          count !== 1 ||
          Boolean(p.animatedFrame?.enabled) ||
          Boolean(p.renderFlags?.useSize2) ||
          Boolean(p.rqRotation) ||
          Boolean(p.rqSizeVar) ||
          Boolean(p.rqAlphaVar) ||
          Boolean(p.rqLengthVar) ||
          Boolean(p.rqOffset) ||
          Boolean(p.colors?.start2) ||
          Boolean(p.lifeVar) ||
          Boolean(p.scrollVelocity?.[2]) ||
          Boolean(p.rvVelocity) ||
          Boolean(p.rvOrigin) ||
          Boolean(p.rvAcceleration) ||
          Boolean(p.gravity) ||
          // C-1b: sprite de distorção com textura vetorial sempre vai para o
          // quad pool (onde está a refração); SpriteMaterial não tem shader.
          Boolean(this.isDistortion && this.distortionTexture && THREE.ShaderMaterial) ||
          p.typeName !== 'FXPRIM_TYPE_SPRITE'
        );
        if (needsQuadPool) {
          this._initQuadPool(count, false);
        } else if (THREE.SpriteMaterial && THREE.Sprite) {
          const mat = new THREE.SpriteMaterial({
            map: this.texture,
            transparent: true,
            blending: this.blendMode,
            depthTest: p.renderFlags?.depthTest !== false,
            depthWrite: false,
          });
          this.ownedMaterials.push(mat);
          this.mesh = new THREE.Sprite(mat);
          this.mesh.scale.set(baseSize, baseSize, 1);
          this.renderMode = 'single_sprite';
        }
        break;
      }

      case 'FXPRIM_TYPE_ORIENTED_SPRITE': {
        const count = Math.min(32, rawCount);
        this.maxInstances = count;
        this.instances = this._buildInstanceList(count, false);
        if (canBufferMesh) {
          this._initQuadPool(count, true);
        } else if (THREE.PlaneGeometry && THREE.MeshBasicMaterial) {
          const geom = new THREE.PlaneGeometry(1, 1);
          const mat = new THREE.MeshBasicMaterial({
            map: this.texture,
            transparent: true,
            blending: this.blendMode,
            depthTest: p.renderFlags?.depthTest !== false,
            depthWrite: false,
            side: THREE.DoubleSide,
          });
          this.ownedGeometries.push(geom);
          this.ownedMaterials.push(mat);
          this.mesh = new THREE.Mesh(geom, mat);
          this.renderMode = 'legacy_oriented';
        }
        break;
      }

      case 'FXPRIM_TYPE_CYLINDER': {
        const count = Math.min(16, rawCount);
        const segs = Math.min(48, Math.max(6, Number(p.numSegments) || 24));
        this.maxInstances = count;
        this.cylSegs = segs;
        this.instances = this._buildInstanceList(count, false);
        const group = new THREE.Group();
        this.mesh = group;
        this.renderMode = 'cylinder';
        this.subMeshes = [];

        if (canBufferMesh) {
          const verts = (segs + 1) * 2;
          const indices = [];
          for (let s = 0; s < segs; s += 1) {
            const a = s * 2;
            indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
          }
          for (let i = 0; i < count; i += 1) {
            const geom = new THREE.BufferGeometry();
            geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(verts * 3), 3));
            const uvs = new Float32Array(verts * 2);
            for (let s = 0; s <= segs; s += 1) {
              const u = s / segs;
              uvs[s * 4 + 0] = u; uvs[s * 4 + 1] = 0;
              uvs[s * 4 + 2] = u; uvs[s * 4 + 3] = 1;
            }
            geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
            if (this.isDistortion && this.distortionTexture) {
              geom.setAttribute('color', new THREE.BufferAttribute(new Float32Array(verts * 4), 4));
            }
            geom.setIndex(indices);
            const refr = this.isDistortion && this.distortionTexture
              ? createDistortionRefractionMaterial(THREE, {
                distortTexture: this.distortionTexture,
                maskTexture: this.maskTexture,
                depthTest: p.renderFlags?.depthTest !== false,
              })
              : null;
            const mat = refr || new THREE.MeshBasicMaterial({
              map: this.texture,
              transparent: true,
              blending: this.blendMode,
              depthTest: p.renderFlags?.depthTest !== false,
              depthWrite: false,
              side: THREE.DoubleSide,
            });
            this.ownedGeometries.push(geom);
            this.ownedMaterials.push(mat);
            const sub = new THREE.Mesh(geom, mat);
            if (refr) this._registerRefractionMaterial(refr, sub);
            sub.frustumCulled = false;
            sub.visible = false;
            group.add(sub);
            this.subMeshes.push(sub);
          }
        }
        break;
      }

      case 'FXPRIM_TYPE_LINE':
      case 'FXPRIM_TYPE_LIGHTNING':
      case 'FXPRIM_TYPE_BEZIER': {
        const count = Math.min(24, rawCount);
        const segs = Math.min(48, Math.max(4, Number(p.numSegments) || (p.typeName === 'FXPRIM_TYPE_LIGHTNING' ? 16 : 12)));
        this.maxInstances = count;
        this.ribbonSegs = segs;
        this.instances = this._buildInstanceList(count, false);
        const group = new THREE.Group();
        this.mesh = group;
        this.renderMode = 'ribbon';
        this.subMeshes = [];

        if (canBufferMesh) {
          const verts = (segs + 1) * 2;
          const indices = [];
          for (let s = 0; s < segs; s += 1) {
            const a = s * 2;
            indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
          }
          for (let i = 0; i < count; i += 1) {
            const geom = new THREE.BufferGeometry();
            geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(verts * 3), 3));
            const uvs = new Float32Array(verts * 2);
            for (let s = 0; s <= segs; s += 1) {
              const v = s / segs;
              uvs[s * 4 + 0] = 0; uvs[s * 4 + 1] = v;
              uvs[s * 4 + 2] = 1; uvs[s * 4 + 3] = v;
            }
            geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
            if (this.isDistortion && this.distortionTexture) {
              geom.setAttribute('color', new THREE.BufferAttribute(new Float32Array(verts * 4), 4));
            }
            geom.setIndex(indices);
            const refr = this.isDistortion && this.distortionTexture
              ? createDistortionRefractionMaterial(THREE, {
                distortTexture: this.distortionTexture,
                maskTexture: this.maskTexture,
                depthTest: p.renderFlags?.depthTest !== false,
              })
              : null;
            const mat = refr || new THREE.MeshBasicMaterial({
              map: this.texture,
              transparent: true,
              blending: this.blendMode,
              depthTest: p.renderFlags?.depthTest !== false,
              depthWrite: false,
              side: THREE.DoubleSide,
            });
            this.ownedGeometries.push(geom);
            this.ownedMaterials.push(mat);
            const sub = new THREE.Mesh(geom, mat);
            if (refr) this._registerRefractionMaterial(refr, sub);
            sub.frustumCulled = false;
            sub.visible = false;
            group.add(sub);
            this.subMeshes.push(sub);
          }
        }
        break;
      }

      case 'FXPRIM_TYPE_TRAIL': {
        if (rawCount <= 0) break;
        const count = 64;
        this.instances = this._buildInstanceList(1, false);
        const geom = new THREE.BufferGeometry();
        const positions = new Float32Array(count * 2 * 3);
        const uvs = new Float32Array(count * 2 * 2);
        const indices = [];
        for (let i = 0; i < count; i += 1) {
          const v = i / (count - 1);
          uvs[i * 4] = 0;
          uvs[i * 4 + 1] = v;
          uvs[i * 4 + 2] = 1;
          uvs[i * 4 + 3] = v;
          if (i < count - 1) {
            const a = i * 2;
            indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
          }
        }
        geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
        if (this.isDistortion && this.distortionTexture) {
          geom.setAttribute('color', new THREE.BufferAttribute(new Float32Array(count * 2 * 4), 4));
        }
        geom.setIndex(indices);
        const refr = this.isDistortion && this.distortionTexture
          ? createDistortionRefractionMaterial(THREE, {
            distortTexture: this.distortionTexture,
            maskTexture: this.maskTexture,
            depthTest: p.renderFlags?.depthTest !== false,
          })
          : null;
        const mat = refr || new THREE.MeshBasicMaterial({
          map: this.texture,
          transparent: true,
          blending: this.blendMode,
          depthWrite: false,
          side: THREE.DoubleSide,
          fog: false,
        });
        this.ownedGeometries.push(geom);
        this.ownedMaterials.push(mat);
        this.mesh = new THREE.Mesh(geom, mat);
        if (refr) this._registerRefractionMaterial(refr, this.mesh);
        this.mesh.frustumCulled = false;
        this.mesh.renderOrder = 10;
        this.screenSpace = true;
        this.renderMode = 'trail';
        this.trail = {
          points: [],
          maxPoints: count,
          width: baseSize,
          history: Math.max(0.15, Math.min(1.2, Number(p.life) || TRAIL_HISTORY_SECONDS)),
          clock: 0,
          anchor: new THREE.Vector3(),
          offset: new THREE.Vector3(),
          tangent: new THREE.Vector3(),
          side: new THREE.Vector3(),
          toCamera: new THREE.Vector3(),
        };
        break;
      }

      case 'FXPRIM_TYPE_SCREENFLASH':
      case 'FXPRIM_TYPE_HDR':
      case 'FXPRIM_TYPE_POST_PROCESS': {
        const geom = new THREE.PlaneGeometry(1, 1);
        const mat = new THREE.MeshBasicMaterial({
          map: this.texture,
          transparent: true,
          blending: THREE.AdditiveBlending,
          depthTest: false,
          depthWrite: false,
          side: THREE.DoubleSide,
          fog: false,
          toneMapped: false,
        });
        this.ownedGeometries.push(geom);
        this.ownedMaterials.push(mat);
        this.mesh = new THREE.Mesh(geom, mat);
        this.mesh.frustumCulled = false;
        this.mesh.renderOrder = 9999;
        this.screenSpace = true;
        this.isScreenFlash = true;
        this.renderMode = 'screenflash';
        break;
      }

      case 'FXPRIM_TYPE_LIGHT': {
        if (rawCount <= 0) break;
        this.instances = this._buildInstanceList(1, false);
        const color = parseHexColor(p.colors?.start1);
        const light = new THREE.PointLight(
          new THREE.Color(color.r, color.g, color.b),
          1.5,
          Math.max(this.runtime.worldScale * 24, baseSize * 5),
          1, // decay linear (não físico): curvas de intensidade foram autoradas para o falloff legado do motor
        );
        const inst = this.instances[0];
        if (inst) light.position.set(inst.ox, inst.oy, inst.oz);
        this.mesh = light;
        this.renderMode = 'light';
        break;
      }

      case 'FXPRIM_TYPE_HAVOKMODEL':
      case 'FXPRIM_TYPE_MODEL': {
        const count = Math.min(16, rawCount);
        this.maxInstances = count;
        this.instances = this._buildInstanceList(count, false);
        const group = new THREE.Group();
        this.mesh = group;
        this.subMeshes = [];
        this.renderMode = 'model';

        if (p.modelRef && typeof this.runtime.loadVfxModel === 'function') {
          this.runtime.loadVfxModel(p.modelRef, (clonedScene) => {
            if (this.disposed || !this.mesh) return;
            for (let i = 0; i < count; i += 1) {
              const instScene = i === 0 ? clonedScene : clonedScene.clone(true);
              instScene.traverse((obj) => {
                if (obj.isMesh && obj.material) {
                  const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
                  const cloned = mats.map((m) => {
                    const cm = m.clone();
                    this.ownedMaterials.push(cm);
                    cm.transparent = true;
                    cm.depthWrite = false;
                    if (this.blendMode !== THREE.NormalBlending) {
                      cm.blending = this.blendMode;
                    }
                    return cm;
                  });
                  obj.material = Array.isArray(obj.material) ? cloned : cloned[0];
                }
              });
              group.add(instScene);
              this.subMeshes.push(instScene);
              if (Array.isArray(p.animations) && instScene.animations?.length) {
                const mixer = new THREE.AnimationMixer(instScene);
                const actions = [];
                for (const animation of p.animations) {
                  const clip = instScene.animations.find((candidate) => candidate.name === animation.name);
                  if (!clip) continue;
                  const action = mixer.clipAction(clip);
                  action.time = Number(animation.startTime) || (Number(animation.startPercent) || 0) * clip.duration;
                  action.setLoop(animation.loopByTime ? THREE.LoopRepeat : THREE.LoopOnce, Math.max(1, animation.numLoops || 1));
                  action.play();
                  actions.push(action);
                }
                this.modelMixers.push({ mixer, actions, sub: instScene });
              }
            }
          });
        }
        break;
      }

      case 'FXPRIM_TYPE_ENTITY':
      case 'FXPRIM_TYPE_HAVOKFORCE':
      case 'FXPRIM_TYPE_PARENT_RENDER':
      case 'FXPRIM_TYPE_CAMERA_SHAKE':
      case 'FXPRIM_TYPE_SOUND':
      default:
        break;
    }

    if (this.mesh) {
      this.mesh.visible = false;
      const parent = this.screenSpace && this.runtime.scene ? this.runtime.scene : this.runtime.root;
      if (parent && typeof parent.add === 'function') parent.add(this.mesh);
    }
  }

  _fallbackSize() {
    const radius = Number(this.primitive.radius) || 0;
    const local = radius > 0 ? radius * METERS_TO_INCHES : DEFAULT_PRIMITIVE_SIZE_IN;
    return local * this.runtime.worldScale;
  }

  _curveSize(progress, u = 0.5) {
    const p = this.primitive;
    const curve = p.rqSizeVar && p.rqSize?.length === 5
      ? evaluateRangedQuadratic(p.rqSize, progress, null, p.rqSizeVar, u)
      : evaluateQuadratic(p.rqSize, progress, null);
    return curve === null ? null : Math.abs(curve) * this.runtime.worldScale;
  }

  _curveSize2(progress, u = 0.5) {
    const val = evaluateRangedQuadratic(this.primitive.rqSize2, progress, null, null, u);
    return val === null ? null : Math.abs(val) * this.runtime.worldScale;
  }

  _lengthFactor(progress, u = 0.5) {
    const p = this.primitive;
    const curve = p.rqLengthVar && p.rqLength?.length === 5
      ? evaluateRangedQuadratic(p.rqLength, progress, null, p.rqLengthVar, u)
      : evaluateQuadratic(p.rqLength, progress, null);
    return curve !== null && curve > 0 ? curve : 1;
  }

  _evalAlpha(progress, fallbackAlpha, u = 0.5) {
    const p = this.primitive;
    const raw = p.rqAlphaVar && p.rqAlpha?.length === 5
      ? evaluateRangedQuadratic(p.rqAlpha, progress, fallbackAlpha, p.rqAlphaVar, u)
      : evaluateQuadratic(p.rqAlpha, progress, fallbackAlpha);
    // Com refração real (C-1) o alpha é força de deslocamento/mistura, não
    // brilho aditivo: o teto de 0,15 anti-blowout vale só para o fallback.
    return this.isDistortion
      ? Math.max(0, Math.min(raw, this.refractionMaterial ? 1 : 0.15))
      : Math.max(0, Math.min(1, raw));
  }

  // O scroll/rqUVScroll/rqUVScale do runner atualizam o ownedTexture (clone);
  // o material de refração amosta as texturas compartilhadas do cache, então
  // o offset/escala são espelhados nos uniforms a cada update/reset. Quando
  // não há ownedTexture (textura principal não resolvida), o estado local
  // _refractionOffset/_refractionScale acumula o mesmo scroll no update().
  // Registra um material de refração (C-1/C-1b): o primeiro vira
  // this.refractionMaterial (cap de alpha, guards de update); todos entram na
  // lista de sync de UV e têm sua malha registrada para o snapshot da cena.
  _registerRefractionMaterial(mat, mesh) {
    if (!mat) return;
    if (!Array.isArray(this.refractionMaterials)) this.refractionMaterials = [];
    this.refractionMaterials.push(mat);
    if (!this.refractionMaterial) this.refractionMaterial = mat;
    if (mesh) distortionSceneState.meshes.add(mesh);
  }

  _syncRefractionUv() {
    const mats = this.refractionMaterials?.length ? this.refractionMaterials : (this.refractionMaterial ? [this.refractionMaterial] : []);
    const ownedOffset = this.ownedTexture?.offset;
    for (const mat of mats) {
      const uniforms = mat?.uniforms;
      if (!uniforms?.uUvOffset?.value) continue;
      uniforms.uUvOffset.value.x = ownedOffset ? (ownedOffset.x || 0) : (this._refractionOffset?.x || 0);
      uniforms.uUvOffset.value.y = ownedOffset ? (ownedOffset.y || 0) : (this._refractionOffset?.y || 0);
      if (uniforms.uUvScale) uniforms.uUvScale.value = this.ownedTexture?.repeat?.x || this._refractionScale || 1;
    }
  }

  _resetRefractionUv() {
    this._refractionOffset = { x: 0, y: 0 };
    this._refractionScale = 1;
    this._syncRefractionUv();
  }

  _resolveFlipbookUV(age, inst) {
    const af = this.primitive.animatedFrame;
    if (!af?.enabled) return [0, 0, 1, 1];
    const image = this.texture?.image;
    const cols = Math.max(1, Number(af.cols) || (image?.width && af.width ? Math.floor(image.width / af.width) : 1));
    const rows = Math.max(1, Number(af.rows) || (image?.height && af.height ? Math.floor(image.height / af.height) : 1));
    const total = cols * rows;
    if (total <= 1) return [0, 0, 1, 1];

    const start = sampleRangedFloat(af.startFrame, af.startFrameVar, () => inst.uFrameStart);
    const speed = sampleRangedFloat(af.speed, af.speedVar, () => inst.uFrameSpeed);
    const signedSpeed = af.playDirection === 1 ? -speed : speed;
    const raw = start + age * signedSpeed;
    let frameIdx;
    if (af.playMode === 2) {
      frameIdx = Math.max(0, Math.min(total - 1, Math.floor(raw)));
    } else if (af.playMode === 1 && total > 1) {
      const span = (total - 1) * 2;
      const m = ((Math.floor(raw) % span) + span) % span;
      frameIdx = m < total ? m : span - m;
    } else {
      frameIdx = ((Math.floor(raw) % total) + total) % total;
    }
    const col = frameIdx % cols;
    const row = Math.floor(frameIdx / cols);
    const u0 = col / cols;
    const u1 = (col + 1) / cols;
    const v0 = 1 - (row + 1) / rows;
    const v1 = 1 - row / rows;
    return [u0, v0, u1, v1];
  }

  _computeLocalCameraAxes() {
    const THREE = this.THREE;
    const cam = this.runtime.camera;
    const parent = this.mesh?.parent;
    const right = this._camRight || (this._camRight = new THREE.Vector3(1, 0, 0));
    const up = this._camUp || (this._camUp = new THREE.Vector3(0, 1, 0));
    const view = this._camView || (this._camView = new THREE.Vector3(0, 0, 1));
    right.set(1, 0, 0);
    up.set(0, 1, 0);
    view.set(0, 0, 1);

    if (cam?.quaternion && typeof right.applyQuaternion === 'function') {
      right.applyQuaternion(cam.quaternion);
      up.applyQuaternion(cam.quaternion);
      view.applyQuaternion(cam.quaternion);
    }
    if (parent && THREE.Quaternion) {
      const inv = this._invParentQ || (this._invParentQ = new THREE.Quaternion());
      if (typeof parent.getWorldQuaternion === 'function') {
        parent.getWorldQuaternion(inv);
      } else if (parent.quaternion) {
        inv.copy(parent.quaternion);
      } else {
        inv.identity();
      }
      inv.invert();
      if (typeof right.applyQuaternion === 'function') {
        right.applyQuaternion(inv);
        up.applyQuaternion(inv);
        view.applyQuaternion(inv);
      }
    }
    right.normalize();
    up.normalize();
    view.normalize();
    return { right, up, view };
  }

  _updateChildren(cycleTime, delta, emitterEnded) {
    if (!this.childRunners?.length) return;
    for (const ch of this.childRunners) {
      if (ch.trigger === 'death' && emitterEnded) {
        if (!Number.isFinite(ch.activeSince)) {
          ch.activeSince = cycleTime;
          const inst = this.instances?.[0];
          if (inst && ch.runner.mesh && !['light', 'trail'].includes(ch.runner.renderMode)) {
            const offset = this._childOffset || (this._childOffset = new this.THREE.Vector3());
            const end = this.instances.reduce((max, item) => Math.max(max, item.spawnOffset + item.life), 0);
            computeKinematicPosition(inst, end, false, offset);
            ch.runner.mesh.position.copy(offset);
          }
        }
        ch.runner.update(cycleTime - ch.activeSince, delta);
      } else if (ch.trigger === 'interval' && !emitterEnded && cycleTime >= this.delay) {
        const iv = Math.max(0.001, Number(this.primitive.interval) || 0.25);
        const mod = (cycleTime - this.delay) % iv;
        if (mod < delta * 1.5 && ch.activeSince !== Math.floor((cycleTime - this.delay) / iv)) {
          ch.activeSince = Math.floor((cycleTime - this.delay) / iv);
          ch.runner.reset();
        }
        ch.runner.update(mod, delta);
      } else {
        ch.runner.update(-1, delta);
      }
    }
  }

  update(cycleTime, delta) {
    const p = this.primitive;
    const maxInstLife = this.instances?.length
      ? this.instances.reduce((m, inst) => Math.max(m, inst.spawnOffset + inst.life), this.life)
      : this.life;
    const totalWindow = Math.max(this.life, maxInstLife);
    const localTime = cycleTime - this.delay;

    if (localTime < 0 || localTime >= totalWindow) {
      if (this.soundAudio) {
        try { this.soundAudio.pause(); } catch {}
        this.soundAudio = null;
      }
      if (this.mesh) this.mesh.visible = false;
      this._updateChildren(cycleTime, delta, localTime >= totalWindow);
      return;
    }

    if (!this.soundPlayed && (p.soundBank || p.soundName)) {
      this.soundPlayed = true;
      const variants = Array.isArray(p.soundVariants) ? p.soundVariants.filter(Boolean) : [];
      const variant = variants.length
        ? variants[Math.min(variants.length - 1, Math.floor((this.instances?.[0]?.uFrameStart || 0) * variants.length))]
        : p.soundName;
      this.soundAudio = this.runtime.playSound(p.soundBank, variant);
    }
    if (!this.shakeTriggered && p.shakeScale > 0) {
      this.shakeTriggered = true;
      this.runtime.triggerCameraShake(p.shakeSpeed, p.shakeScale, p.shakeType);
    }

    this._updateChildren(cycleTime, delta, false);
    if (!this.mesh) return;
    this.mesh.visible = true;

    const progress = Math.max(0, Math.min(1, localTime / this.life));
    const color = evaluateColorRamp(p.colors, progress);
    const scroll = p.scrollVelocity || [0, 0, 0];
    const curAlpha = this._evalAlpha(progress, color.a, 0.5);
    if (this.soundAudio && p.renderFlags?.soundShouldFade) {
      this.soundAudio.volume = Math.max(0, this.runtime.soundVolume * (1 - progress));
    }

    if (this.ownedTexture?.offset) {
      if (scroll[0] !== 0 || scroll[1] !== 0) {
        this.ownedTexture.offset.x = (this.ownedTexture.offset.x + scroll[0] * delta) % 1.0;
        this.ownedTexture.offset.y = (this.ownedTexture.offset.y + scroll[1] * delta) % 1.0;
      } else if (p.rqUVScroll) {
        const sVal = evaluateRangedQuadratic(p.rqUVScroll, progress, 0);
        this.ownedTexture.offset.x = sVal % 1.0;
      }
      if (p.rqUVScale && this.ownedTexture.repeat?.set) {
        const rep = evaluateRangedQuadratic(p.rqUVScale, progress, 1);
        const r = Math.abs(rep) > 1e-3 ? rep : 1;
        this.ownedTexture.repeat.set(r, r);
      }
    }
    if (this.refractionMaterial && !this.ownedTexture?.offset) {
      const local = this._refractionOffset || (this._refractionOffset = { x: 0, y: 0 });
      if (scroll[0] !== 0 || scroll[1] !== 0) {
        local.x = (local.x + scroll[0] * delta) % 1.0;
        local.y = (local.y + scroll[1] * delta) % 1.0;
      } else if (p.rqUVScroll) {
        local.x = evaluateRangedQuadratic(p.rqUVScroll, progress, 0) % 1.0;
      }
      if (p.rqUVScale) {
        const rep = evaluateRangedQuadratic(p.rqUVScale, progress, 1);
        this._refractionScale = Math.abs(rep) > 1e-3 ? rep : 1;
      }
    }
    this._syncRefractionUv();

    const baseSize = this._fallbackSize();
    const sizeCurve = this._curveSize(progress, 0.5);
    const size = sizeCurve !== null ? Math.max(0.001, sizeCurve) : baseSize;
    const lengthFactor = this._lengthFactor(progress, 0.5);
    const height = Math.max(0.001, size * lengthFactor);

    // Lightweight fallback path when update() is exercised on bare mocks (selfCheckVfxCatalog).
    if (!this.instances || !this.instances.length) {
      if (p.typeName === 'FXPRIM_TYPE_SCREENFLASH' || p.typeName === 'FXPRIM_TYPE_HDR' || p.typeName === 'FXPRIM_TYPE_POST_PROCESS') {
        this._updateScreenFlash(curAlpha, color);
      } else if (p.typeName === 'FXPRIM_TYPE_HAVOKMODEL' || p.typeName === 'FXPRIM_TYPE_MODEL') {
        const rawSize = evaluateQuadratic(p.rqSize, progress, null);
        const curScale = rawSize !== null && Math.abs(rawSize) > 1e-6 ? Math.abs(rawSize) : 1.0;
        this.mesh.scale?.set(curScale, curScale, curScale);
        if (typeof this.mesh.traverse === 'function') {
          this.mesh.traverse((obj) => {
            if (obj.isMesh && obj.material) {
              const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
              for (const mat of mats) {
                if (mat.color) mat.color.setRGB(color.r, color.g, color.b);
                mat.opacity = curAlpha;
              }
            }
          });
        }
      }
      return;
    }

    switch (this.renderMode) {
      case 'quad_pool':
        this._updateQuadPool(localTime, delta, size, baseSize);
        break;
      case 'oriented_pool':
        this._updateOrientedPool(localTime, baseSize);
        break;
      case 'single_sprite':
        this.mesh.scale.set(size, size, 1);
        this.mesh.material.color.setRGB(color.r, color.g, color.b);
        this.mesh.material.opacity = curAlpha;
        break;
      case 'legacy_oriented':
        this.mesh.scale.set(size, height, 1);
        this.mesh.material.color.setRGB(color.r, color.g, color.b);
        this.mesh.material.opacity = curAlpha;
        if (scroll[2]) this.mesh.rotation.z += scroll[2] * delta;
        break;
      case 'cylinder':
        this._updateCylinders(localTime, baseSize);
        break;
      case 'ribbon':
        this._updateRibbons(localTime, baseSize);
        break;
      case 'trail':
        this._updateTrail(size, curAlpha, color, delta, progress);
        break;
      case 'screenflash':
        this._updateScreenFlash(curAlpha, color);
        break;
      case 'light':
        this._updateLight(localTime, progress, color, curAlpha, size);
        break;
      case 'model':
        this._updateModels(localTime, progress, color, curAlpha, delta);
        break;
      default:
        break;
    }
  }

  _updateQuadPool(localTime, delta, fallbackSize, baseSize) {
    const THREE = this.THREE;
    const p = this.primitive;
    const scale = this.runtime.worldScale || WORLD_UNIT_METERS;
    const isSpark = p.typeName === 'FXPRIM_TYPE_SPARK';
    const hasSize2 = Boolean(p.renderFlags?.useSize2 && p.rqSize2);
    const { right, up, view } = this._computeLocalCameraAxes();

    const posAttr = this.mesh.geometry.attributes.position;
    const uvAttr = this.mesh.geometry.attributes.uv;
    const colAttr = this.mesh.geometry.attributes.color;
    const positions = posAttr.array;
    const uvs = uvAttr.array;
    const colors = colAttr.array;

    const tmpPos = this._tmpPos || (this._tmpPos = new THREE.Vector3());
    const tmpVel = this._tmpVel || (this._tmpVel = new THREE.Vector3());
    const axX = this._tmpAx || (this._tmpAx = new THREE.Vector3());
    const axY = this._tmpAy || (this._tmpAy = new THREE.Vector3());
    const sparkDir = this._tmpSDir || (this._tmpSDir = new THREE.Vector3());

    let written = 0;
    for (let i = 0; i < this.instances.length; i += 1) {
      const inst = this.instances[i];
      const age = localTime - inst.spawnOffset;
      if (age < 0 || age >= inst.life) continue;

      const t = Math.max(0, Math.min(1, age / inst.life));
      const c = evaluateDualColorRamp(p.colors, t, inst.uColor2);
      const alpha = this._evalAlpha(t, c.a, inst.uAlpha);
      if (alpha <= 0.002) continue;

      const s1 = this._curveSize(t, inst.uSize);
      const width = s1 !== null ? Math.max(0.001, s1) : fallbackSize;
      const s2 = hasSize2 ? this._curveSize2(t, inst.uSize) : null;
      const lFac = this._lengthFactor(t, inst.uSize);
      const quadH = s2 !== null ? Math.max(0.001, s2) : Math.max(0.001, width * lFac);

      computeKinematicPosition(inst, age, false, tmpPos, isSpark ? tmpVel : null);
      if (p.rqOffset) {
        const off = evaluateRangedQuadratic(p.rqOffset, t, 0, null, inst.uSize) * scale;
        tmpPos.y += off;
      }

      const rot = evaluateRangedQuadratic(p.rqRotation, t, 0, null, inst.uRot)
        + (p.scrollVelocity?.[2] || 0) * age;
      const cr = Math.cos(rot);
      const sr = Math.sin(rot);

      let halfW = width * 0.5;
      let halfH = quadH * 0.5;

      if (isSpark) {
        sparkDir.copy(tmpVel);
        const dotView = sparkDir.dot(view);
        sparkDir.addScaledVector(view, -dotView);
        const speedLen = tmpVel.length();
        if (sparkDir.lengthSq() > 1e-8) {
          axY.copy(sparkDir).normalize();
          axX.crossVectors(axY, view);
          if (axX.lengthSq() < 1e-8) axX.copy(right);
          axX.normalize();
          halfH = Math.max(halfW, speedLen * 0.09 * Math.max(0.5, lFac));
        } else {
          axX.set(right.x * cr + up.x * sr, right.y * cr + up.y * sr, right.z * cr + up.z * sr);
          axY.set(up.x * cr - right.x * sr, up.y * cr - right.y * sr, up.z * cr - right.z * sr);
        }
      } else {
        axX.set(right.x * cr + up.x * sr, right.y * cr + up.y * sr, right.z * cr + up.z * sr);
        axY.set(up.x * cr - right.x * sr, up.y * cr - right.y * sr, up.z * cr - right.z * sr);
      }

      const vBase = written * 12;
      positions[vBase + 0] = tmpPos.x - axX.x * halfW - axY.x * halfH;
      positions[vBase + 1] = tmpPos.y - axX.y * halfW - axY.y * halfH;
      positions[vBase + 2] = tmpPos.z - axX.z * halfW - axY.z * halfH;

      positions[vBase + 3] = tmpPos.x + axX.x * halfW - axY.x * halfH;
      positions[vBase + 4] = tmpPos.y + axX.y * halfW - axY.y * halfH;
      positions[vBase + 5] = tmpPos.z + axX.z * halfW - axY.z * halfH;

      positions[vBase + 6] = tmpPos.x + axX.x * halfW + axY.x * halfH;
      positions[vBase + 7] = tmpPos.y + axX.y * halfW + axY.y * halfH;
      positions[vBase + 8] = tmpPos.z + axX.z * halfW + axY.z * halfH;

      positions[vBase + 9] = tmpPos.x - axX.x * halfW + axY.x * halfH;
      positions[vBase + 10] = tmpPos.y - axX.y * halfW + axY.y * halfH;
      positions[vBase + 11] = tmpPos.z - axX.z * halfW + axY.z * halfH;

      const [u0, v0, u1, v1] = this._resolveFlipbookUV(age, inst);
      const uvBase = written * 8;
      uvs[uvBase + 0] = u0; uvs[uvBase + 1] = v0;
      uvs[uvBase + 2] = u1; uvs[uvBase + 3] = v0;
      uvs[uvBase + 4] = u1; uvs[uvBase + 5] = v1;
      uvs[uvBase + 6] = u0; uvs[uvBase + 7] = v1;

      const cBase = written * 16;
      for (let k = 0; k < 4; k += 1) {
        colors[cBase + k * 4 + 0] = c.r;
        colors[cBase + k * 4 + 1] = c.g;
        colors[cBase + k * 4 + 2] = c.b;
        colors[cBase + k * 4 + 3] = alpha;
      }
      written += 1;
    }

    posAttr.needsUpdate = true;
    uvAttr.needsUpdate = true;
    colAttr.needsUpdate = true;
    this.mesh.geometry.setDrawRange(0, written * 6);
    this.mesh.visible = written > 0;
    void baseSize;
    void delta;
  }

  _updateOrientedPool(localTime, baseSize) {
    const THREE = this.THREE;
    const p = this.primitive;
    const hasSize2 = Boolean(p.renderFlags?.useSize2 && p.rqSize2);
    const posAttr = this.mesh.geometry.attributes.position;
    const uvAttr = this.mesh.geometry.attributes.uv;
    const colAttr = this.mesh.geometry.attributes.color;
    const positions = posAttr.array;
    const uvs = uvAttr.array;
    const colors = colAttr.array;

    const tmpPos = this._tmpPos || (this._tmpPos = new THREE.Vector3());
    const nrm = this._tmpNrm || (this._tmpNrm = new THREE.Vector3());
    const u0 = this._tmpU0 || (this._tmpU0 = new THREE.Vector3());
    const v0 = this._tmpV0 || (this._tmpV0 = new THREE.Vector3());
    const axX = this._tmpAx || (this._tmpAx = new THREE.Vector3());
    const axY = this._tmpAy || (this._tmpAy = new THREE.Vector3());

    let written = 0;
    for (let i = 0; i < this.instances.length; i += 1) {
      const inst = this.instances[i];
      const age = localTime - inst.spawnOffset;
      if (age < 0 || age >= inst.life) continue;

      const t = Math.max(0, Math.min(1, age / inst.life));
      const c = evaluateDualColorRamp(p.colors, t, inst.uColor2);
      const alpha = this._evalAlpha(t, c.a, inst.uAlpha);
      if (alpha <= 0.002) continue;

      const s1 = this._curveSize(t, inst.uSize);
      const w = s1 !== null ? Math.max(0.001, s1) : baseSize;
      const s2 = hasSize2 ? this._curveSize2(t, inst.uSize) : null;
      const lFac = this._lengthFactor(t, inst.uSize);
      const h = s2 !== null ? Math.max(0.001, s2) : Math.max(0.001, w * lFac);

      computeKinematicPosition(inst, age, false, tmpPos);
      nrm.set(inst.orientAxis[0], inst.orientAxis[1], inst.orientAxis[2]);
      if (nrm.lengthSq() < 1e-6) nrm.set(0, 1, 0);
      nrm.normalize();

      if (Math.abs(nrm.y) > 0.9) u0.set(1, 0, 0);
      else u0.set(0, 1, 0);
      v0.crossVectors(nrm, u0).normalize();
      u0.crossVectors(v0, nrm).normalize();

      const rot = evaluateRangedQuadratic(p.rqRotation, t, 0, null, inst.uRot)
        + (p.scrollVelocity?.[2] || 0) * age;
      const cr = Math.cos(rot);
      const sr = Math.sin(rot);
      axX.set(u0.x * cr + v0.x * sr, u0.y * cr + v0.y * sr, u0.z * cr + v0.z * sr);
      axY.set(v0.x * cr - u0.x * sr, v0.y * cr - u0.y * sr, v0.z * cr - u0.z * sr);

      const halfW = w * 0.5;
      const halfH = h * 0.5;
      const vBase = written * 12;
      positions[vBase + 0] = tmpPos.x - axX.x * halfW - axY.x * halfH;
      positions[vBase + 1] = tmpPos.y - axX.y * halfW - axY.y * halfH;
      positions[vBase + 2] = tmpPos.z - axX.z * halfW - axY.z * halfH;

      positions[vBase + 3] = tmpPos.x + axX.x * halfW - axY.x * halfH;
      positions[vBase + 4] = tmpPos.y + axX.y * halfW - axY.y * halfH;
      positions[vBase + 5] = tmpPos.z + axX.z * halfW - axY.z * halfH;

      positions[vBase + 6] = tmpPos.x + axX.x * halfW + axY.x * halfH;
      positions[vBase + 7] = tmpPos.y + axX.y * halfW + axY.y * halfH;
      positions[vBase + 8] = tmpPos.z + axX.z * halfW + axY.z * halfH;

      positions[vBase + 9] = tmpPos.x - axX.x * halfW + axY.x * halfH;
      positions[vBase + 10] = tmpPos.y - axX.y * halfW + axY.y * halfH;
      positions[vBase + 11] = tmpPos.z - axX.z * halfW + axY.z * halfH;

      const [fu0, fv0, fu1, fv1] = this._resolveFlipbookUV(age, inst);
      const uvBase = written * 8;
      uvs[uvBase + 0] = fu0; uvs[uvBase + 1] = fv0;
      uvs[uvBase + 2] = fu1; uvs[uvBase + 3] = fv0;
      uvs[uvBase + 4] = fu1; uvs[uvBase + 5] = fv1;
      uvs[uvBase + 6] = fu0; uvs[uvBase + 7] = fv1;

      const cBase = written * 16;
      for (let k = 0; k < 4; k += 1) {
        colors[cBase + k * 4 + 0] = c.r;
        colors[cBase + k * 4 + 1] = c.g;
        colors[cBase + k * 4 + 2] = c.b;
        colors[cBase + k * 4 + 3] = alpha;
      }
      written += 1;
    }

    posAttr.needsUpdate = true;
    uvAttr.needsUpdate = true;
    colAttr.needsUpdate = true;
    this.mesh.geometry.setDrawRange(0, written * 6);
    this.mesh.visible = written > 0;
  }

  _updateCylinders(localTime, baseSize) {
    const THREE = this.THREE;
    const p = this.primitive;
    const scale = this.runtime.worldScale || WORLD_UNIT_METERS;
    const segs = this.cylSegs || 24;
    const p1 = this._tmpPos || (this._tmpPos = new THREE.Vector3());
    const p2 = this._tmpP2 || (this._tmpP2 = new THREE.Vector3());
    const axis = this._tmpAx || (this._tmpAx = new THREE.Vector3());
    const uAxis = this._tmpU0 || (this._tmpU0 = new THREE.Vector3());
    const vAxis = this._tmpV0 || (this._tmpV0 = new THREE.Vector3());
    const hasArcSpec = Boolean(p.rqStartArc || p.rqEndArc);
    let anyVisible = false;

    for (let i = 0; i < this.subMeshes.length; i += 1) {
      const sub = this.subMeshes[i];
      const inst = this.instances[i];
      const age = localTime - inst.spawnOffset;
      if (age < 0 || age >= inst.life) {
        sub.visible = false;
        continue;
      }

      const t = Math.max(0, Math.min(1, age / inst.life));
      const c = evaluateDualColorRamp(p.colors, t, inst.uColor2);
      const alpha = this._evalAlpha(t, c.a, inst.uAlpha);
      if (alpha <= 0.002) {
        sub.visible = false;
        continue;
      }

      computeKinematicPosition(inst, age, false, p1);
      computeKinematicPosition(inst, age, true, p2);
      axis.copy(p2).sub(p1);
      if (axis.lengthSq() < 1e-8) {
        const hVal = Math.max(0.02, (Math.abs(Number(p.height)) || baseSize / scale) * scale);
        p2.set(p1.x, p1.y + hVal, p1.z);
        axis.set(0, hVal, 0);
      }
      axis.normalize();

      if (Math.abs(axis.y) > 0.9) uAxis.set(1, 0, 0);
      else uAxis.set(0, 1, 0);
      vAxis.crossVectors(axis, uAxis).normalize();
      uAxis.crossVectors(vAxis, axis).normalize();

      const s1 = this._curveSize(t, inst.uSize);
      const s2 = p.rqSize2 ? this._curveSize2(t, inst.uSize) : null;
      const r1 = s1 !== null ? Math.max(0, s1) : (s2 !== null ? 0 : baseSize);
      const r2 = s2 !== null ? Math.max(0, s2) : (s1 !== null ? r1 : baseSize);

      const rot = evaluateRangedQuadratic(p.rqRotation, t, 0, null, inst.uRot);
      const sa = evaluateRangedQuadratic(p.rqStartArc, t, 0, null, inst.uRot);
      const eaRaw = evaluateRangedQuadratic(p.rqEndArc, t, hasArcSpec ? 0 : Math.PI * 2, null, inst.uRot);
      let a0 = rot + sa;
      let a1 = rot + eaRaw;
      if (Math.abs(a1 - a0) < 1e-4) a1 = a0 + Math.PI * 2;

      const posAttr = sub.geometry.attributes.position;
      const positions = posAttr.array;
      for (let s = 0; s <= segs; s += 1) {
        const frac = s / segs;
        const ang = a0 + (a1 - a0) * frac;
        const ca = Math.cos(ang);
        const saSin = Math.sin(ang);
        const nx = uAxis.x * ca + vAxis.x * saSin;
        const ny = uAxis.y * ca + vAxis.y * saSin;
        const nz = uAxis.z * ca + vAxis.z * saSin;

        const base = s * 6;
        positions[base + 0] = p1.x + nx * r1;
        positions[base + 1] = p1.y + ny * r1;
        positions[base + 2] = p1.z + nz * r1;
        positions[base + 3] = p2.x + nx * r2;
        positions[base + 4] = p2.y + ny * r2;
        positions[base + 5] = p2.z + nz * r2;
      }
      posAttr.needsUpdate = true;

      const colAttr = sub.geometry.attributes.color;
      if (this.refractionMaterial && colAttr) {
        const colors = colAttr.array;
        for (let v = 0; v < colors.length; v += 4) {
          colors[v] = c.r; colors[v + 1] = c.g; colors[v + 2] = c.b; colors[v + 3] = alpha;
        }
        colAttr.needsUpdate = true;
      } else {
        sub.material.color.setRGB(c.r, c.g, c.b);
        sub.material.opacity = alpha;
      }
      sub.visible = true;
      anyVisible = true;
    }
    this.mesh.visible = anyVisible;
  }

  _updateRibbons(localTime, baseSize) {
    const THREE = this.THREE;
    const p = this.primitive;
    const scale = this.runtime.worldScale || WORLD_UNIT_METERS;
    const segs = this.ribbonSegs || 16;
    const isLightning = p.typeName === 'FXPRIM_TYPE_LIGHTNING';
    const isBezier = p.typeName === 'FXPRIM_TYPE_BEZIER';
    const { right, up, view } = this._computeLocalCameraAxes();

    const p1 = this._tmpPos || (this._tmpPos = new THREE.Vector3());
    const p2 = this._tmpP2 || (this._tmpP2 = new THREE.Vector3());
    const pt = this._tmpPt || (this._tmpPt = new THREE.Vector3());
    const prevPt = this._tmpPrev || (this._tmpPrev = new THREE.Vector3());
    const tangent = this._tmpTan || (this._tmpTan = new THREE.Vector3());
    const side = this._tmpSide || (this._tmpSide = new THREE.Vector3());
    let anyVisible = false;

    for (let i = 0; i < this.subMeshes.length; i += 1) {
      const sub = this.subMeshes[i];
      const inst = this.instances[i];
      const age = localTime - inst.spawnOffset;
      if (age < 0 || age >= inst.life) {
        sub.visible = false;
        continue;
      }

      const t = Math.max(0, Math.min(1, age / inst.life));
      const c = evaluateDualColorRamp(p.colors, t, inst.uColor2);
      const alpha = this._evalAlpha(t, c.a, inst.uAlpha);
      if (alpha <= 0.002) {
        sub.visible = false;
        continue;
      }

      computeKinematicPosition(inst, age, false, p1);
      computeKinematicPosition(inst, age, true, p2);
      const sVec = inst.startVec;
      const eVec = inst.endVec;
      if (p1.distanceToSquared(p2) < 1e-7) {
        if (Math.hypot(eVec[0], eVec[1], eVec[2]) > 1e-5) {
          if (Math.hypot(sVec[0], sVec[1], sVec[2]) > 1e-5 && isLightning) {
            p1.x += sVec[0] * 0.15;
            p1.y += sVec[1] * 0.15;
            p1.z += sVec[2] * 0.15;
          }
          p2.set(p1.x + eVec[0], p1.y + eVec[1], p1.z + eVec[2]);
        } else {
          const fallbackLen = Math.max(baseSize * 2, (this._lengthFactor(t, inst.uSize) || 1) * baseSize * 2);
          p2.set(p1.x + fallbackLen, p1.y, p1.z);
        }
      }

      const s1 = this._curveSize(t, inst.uSize);
      const w1 = s1 !== null ? Math.max(0.004, s1 * 0.3) : baseSize * 0.3;
      const s2 = p.rqSize2 ? this._curveSize2(t, inst.uSize) : null;
      const w2 = s2 !== null ? Math.max(0.004, s2 * 0.3) : w1;
      const chaos = evaluateRangedQuadratic(p.rqChaos, t, isLightning ? 0.5 : 0, null, inst.uRot);

      if (isLightning) {
        const bucket = Math.floor(age / 0.045);
        if (!inst.jitterPoints || inst.lastJitterBucket !== bucket) {
          inst.lastJitterBucket = bucket;
          const jRng = makeRng(inst.jitterSeed + bucket * 31);
          inst.jitterPoints = Array.from({ length: segs + 1 }, () => [jRng() - 0.5, jRng() - 0.5]);
        }
      }

      const posAttr = sub.geometry.attributes.position;
      const positions = posAttr.array;

      const c1x = p1.x + sVec[0] * 0.5;
      const c1y = p1.y + sVec[1] * 0.5;
      const c1z = p1.z + sVec[2] * 0.5;
      const c2x = p2.x + eVec[0] * 0.5;
      const c2y = p2.y + eVec[1] * 0.5;
      const c2z = p2.z + eVec[2] * 0.5;

      for (let s = 0; s <= segs; s += 1) {
        const f = s / segs;
        if (isBezier) {
          const mf = 1 - f;
          const b0 = mf * mf * mf;
          const b1 = 3 * mf * mf * f;
          const b2 = 3 * mf * f * f;
          const b3 = f * f * f;
          pt.set(
            b0 * p1.x + b1 * c1x + b2 * c2x + b3 * p2.x,
            b0 * p1.y + b1 * c1y + b2 * c2y + b3 * p2.y,
            b0 * p1.z + b1 * c1z + b2 * c2z + b3 * p2.z,
          );
        } else {
          pt.lerpVectors(p1, p2, f);
          if (isLightning && inst.jitterPoints && s > 0 && s < segs) {
            const amp = Math.max(w1, w2, 8 * scale) * Math.max(0.2, chaos) * Math.sin(f * Math.PI);
            const [jx, jy] = inst.jitterPoints[s];
            pt.addScaledVector(right, jx * amp * 1.4);
            pt.addScaledVector(up, jy * amp * 1.4);
          }
        }

        if (s === 0) {
          tangent.copy(p2).sub(p1);
        } else {
          tangent.copy(pt).sub(prevPt);
        }
        prevPt.copy(pt);
        if (tangent.lengthSq() < 1e-8) tangent.set(1, 0, 0);
        side.crossVectors(tangent, view);
        if (side.lengthSq() < 1e-8) side.copy(right);
        side.normalize();

        const halfW = 0.5 * lerp(w1, w2, f);
        const base = s * 6;
        positions[base + 0] = pt.x - side.x * halfW;
        positions[base + 1] = pt.y - side.y * halfW;
        positions[base + 2] = pt.z - side.z * halfW;
        positions[base + 3] = pt.x + side.x * halfW;
        positions[base + 4] = pt.y + side.y * halfW;
        positions[base + 5] = pt.z + side.z * halfW;
      }
      posAttr.needsUpdate = true;

      const colAttr = sub.geometry.attributes.color;
      if (this.refractionMaterial && colAttr) {
        const colors = colAttr.array;
        for (let v = 0; v < colors.length; v += 4) {
          colors[v] = c.r; colors[v + 1] = c.g; colors[v + 2] = c.b; colors[v + 3] = alpha;
        }
        colAttr.needsUpdate = true;
      } else {
        sub.material.color.setRGB(c.r, c.g, c.b);
        sub.material.opacity = alpha;
      }
      sub.visible = true;
      anyVisible = true;
    }
    this.mesh.visible = anyVisible;
  }

  _updateLight(localTime, progress, color, curAlpha, size) {
    const p = this.primitive;
    const inst = this.instances[0];
    const scale = this.runtime.worldScale || WORLD_UNIT_METERS;
    const tmpPos = this._tmpPos || (this._tmpPos = new this.THREE.Vector3());
    if (inst) {
      computeKinematicPosition(inst, localTime, false, tmpPos);
      this.mesh.position.copy(tmpPos);
    }
    let intensity = p.lightIntensity
      ? evaluateRangedQuadratic(p.lightIntensity, progress, curAlpha * 2.0, null, inst?.uAlpha ?? 0.5)
      : curAlpha * 2.0;
    const ls = p.lightStyle;
    if (ls && (ls.on > 0 || ls.off > 0)) {
      const period = Math.max(0.02, (ls.on || 0.05) + (ls.off || 0.02));
      if ((localTime % period) > (ls.on || period)) intensity *= 0.1;
    }
    const atten = p.rqAttenuation
      ? Math.abs(evaluateRangedQuadratic(p.rqAttenuation, progress, 0)) * scale
      : 0;
    this.mesh.color.setRGB(color.r, color.g, color.b);
    // Clamp: picos de curva chegam a 100 no catálogo (p90=10); sem teto a luz
    // estoura para branco no corpo do personagem.
    this.mesh.intensity = Math.min(8, Math.max(0, intensity));
    this.mesh.distance = atten > 0.05 ? atten : Math.max(scale * 24, size * 5);
  }

  _updateModels(localTime, progress, color, curAlpha, delta) {
    const THREE = this.THREE;
    const p = this.primitive;
    const rawSize = evaluateQuadratic(p.rqSize, progress, null);
    const curScale = rawSize !== null && Math.abs(rawSize) > 1e-6 ? Math.abs(rawSize) : 1.0;

    if (!this.subMeshes.length) {
      this.mesh.scale.set(curScale, curScale, curScale);
      this.mesh.traverse((obj) => {
        if (obj.isMesh && obj.material) {
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const mat of mats) {
            if (mat.color) mat.color.setRGB(color.r, color.g, color.b);
            mat.opacity = curAlpha;
          }
        }
      });
      return;
    }

    const tmpPos = this._tmpPos || (this._tmpPos = new THREE.Vector3());
    const collisionWorld = this._collisionWorld || (this._collisionWorld = new THREE.Vector3());
    const rotationAxis = this._modelRotationAxis || (this._modelRotationAxis = new THREE.Vector3());
    const rotationQuat = this._modelRotationQuat || (this._modelRotationQuat = new THREE.Quaternion());
    const rotationEuler = this._modelRotationEuler || (this._modelRotationEuler = new THREE.Euler());
    let anyVisible = false;
    for (let i = 0; i < this.subMeshes.length; i += 1) {
      const sub = this.subMeshes[i];
      const inst = this.instances[i];
      const age = localTime - inst.spawnOffset;
      if (age < 0 || age >= inst.life) {
        sub.visible = false;
        continue;
      }
      const t = Math.max(0, Math.min(1, age / inst.life));
      const rs = evaluateRangedQuadratic(p.rqSize, t, null, p.rqSizeVar, inst.uSize);
      const s = rs !== null && Math.abs(rs) > 1e-6 ? Math.abs(rs) : 1.0;
      const c = evaluateDualColorRamp(p.colors, t, inst.uColor2);
      const a = this._evalAlpha(t, c.a, inst.uAlpha);

      computeKinematicPosition(inst, age, false, tmpPos);
      if (p.renderFlags?.actOnCollision && this.runtime.root?.localToWorld) {
        collisionWorld.copy(tmpPos);
        this.runtime.root.localToWorld(collisionWorld);
        if (collisionWorld.y < 0) {
          if (p.renderFlags?.removeOnCollision) {
            sub.visible = false;
            continue;
          }
          collisionWorld.y = 0;
          this.runtime.root.worldToLocal(collisionWorld);
          tmpPos.copy(collisionWorld);
        }
      }
      sub.position.copy(tmpPos);
      sub.scale.set(s, s, s);
      const rot = evaluateRangedQuadratic(p.rqRotation, t, 0, null, inst.uRot);
      rotationAxis.set(inst.rotAxis[0], inst.rotAxis[1], inst.rotAxis[2]);
      const hasRotationAxis = rotationAxis.lengthSq() > 1e-8;
      rotationEuler.set(
        inst.tfRot[0] + (hasRotationAxis ? 0 : inst.angVel[0] * age),
        inst.tfRot[1] + rot + (hasRotationAxis ? 0 : inst.angVel[1] * age),
        inst.tfRot[2] + (hasRotationAxis ? 0 : inst.angVel[2] * age),
      );
      sub.quaternion.setFromEuler(rotationEuler);
      if (hasRotationAxis) {
        rotationAxis.normalize();
        const angularSpeed = inst.angVel[0] * rotationAxis.x
          + inst.angVel[1] * rotationAxis.y
          + inst.angVel[2] * rotationAxis.z;
        rotationQuat.setFromAxisAngle(rotationAxis, angularSpeed * age);
        sub.quaternion.multiply(rotationQuat);
      }
      sub.traverse((obj) => {
        if (obj.isMesh && obj.material) {
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const mat of mats) {
            if (mat.color) mat.color.setRGB(c.r, c.g, c.b);
            mat.opacity = a;
          }
        }
      });
      sub.visible = a > 0.002;
      if (sub.visible) {
        anyVisible = true;
        const animation = this.modelMixers.find((entry) => entry.sub === sub);
        if (animation && Number.isFinite(delta)) animation.mixer.update(delta);
      }
    }
    this.mesh.visible = anyVisible;
  }

  _updateTrail(size, alpha, color, delta, progress = 0) {
    const trail = this.trail;
    if (!trail || !this.mesh) return;
    trail.clock += delta;

    const root = this.runtime.root;
    if (root && typeof root.getWorldPosition === 'function') {
      root.getWorldPosition(trail.anchor);
    } else {
      trail.anchor.set(0, 0, 0);
    }

    const inst = this.instances?.[0];
    const p = this.primitive;
    const scale = this.runtime.worldScale || WORLD_UNIT_METERS;
    if (inst) {
      trail.offset.set(inst.ox, inst.oy, inst.oz);
      if (p.rqRotationRadius && p.rqRotation) {
        const orbitR = evaluateRangedQuadratic(p.rqRotationRadius, progress, 0, null, inst.uSize) * scale;
        const ang = evaluateRangedQuadratic(p.rqRotation, progress, 0, null, inst.uRot);
        trail.offset.x += Math.cos(ang) * orbitR;
        trail.offset.z += Math.sin(ang) * orbitR;
      }
      if (root?.quaternion && typeof trail.offset.applyQuaternion === 'function') {
        trail.offset.applyQuaternion(root.quaternion);
      }
      trail.anchor.add(trail.offset);
    }

    const points = trail.points;
    const last = points[points.length - 1];
    const due = !last || trail.clock - last.t >= TRAIL_SAMPLE_INTERVAL;
    const moved = !last || last.pos.distanceToSquared(trail.anchor) > 1e-4;
    if (due && moved) {
      points.push({ pos: trail.anchor.clone(), t: trail.clock });
    }
    const history = Number(trail.history) > 0 ? trail.history : TRAIL_HISTORY_SECONDS;
    while (points.length && trail.clock - points[0].t > history) {
      points.shift();
    }
    while (points.length > trail.maxPoints) points.shift();

    const count = points.length;
    const geom = this.mesh.geometry;
    if (count < 2) {
      this.mesh.visible = false;
      if (typeof geom.setDrawRange === 'function') geom.setDrawRange(0, 0);
      return;
    }

    const posAttr = geom.attributes.position;
    const uvAttr = geom.attributes.uv;
    const positions = posAttr.array;
    const uvs = uvAttr?.array || null;
    const camera = this.runtime.camera;
    const side = trail.side;
    const tangent = trail.tangent;
    const toCamera = trail.toCamera;
    const halfWidth = Math.max(this.runtime.worldScale * 0.5, size * 0.5);

    for (let i = 0; i < count; i += 1) {
      const point = points[i].pos;
      const prev = points[Math.max(0, i - 1)].pos;
      const next = points[Math.min(count - 1, i + 1)].pos;
      tangent.copy(next).sub(prev);
      if (tangent.lengthSq() < 1e-8) tangent.set(0, 1, 0);
      if (camera?.position) toCamera.copy(camera.position).sub(point);
      else toCamera.set(0, 0, 1);
      side.copy(tangent).cross(toCamera);
      if (side.lengthSq() < 1e-8) side.set(0, 0, 1).cross(tangent);
      side.normalize();

      const taper = 0.15 + 0.85 * (i / (count - 1));
      const w = halfWidth * taper;
      const base = i * 6;
      positions[base] = point.x + side.x * w;
      positions[base + 1] = point.y + side.y * w;
      positions[base + 2] = point.z + side.z * w;
      positions[base + 3] = point.x - side.x * w;
      positions[base + 4] = point.y - side.y * w;
      positions[base + 5] = point.z - side.z * w;

      if (uvs) {
        const v = i / (count - 1);
        uvs[i * 4] = 0;
        uvs[i * 4 + 1] = v;
        uvs[i * 4 + 2] = 1;
        uvs[i * 4 + 3] = v;
      }
    }

    posAttr.needsUpdate = true;
    if (uvAttr) uvAttr.needsUpdate = true;
    if (typeof geom.setDrawRange === 'function') geom.setDrawRange(0, (count - 1) * 6);
    const trailColAttr = geom.attributes.color;
    if (this.refractionMaterial && trailColAttr) {
      const colors = trailColAttr.array;
      for (let i = 0; i < count; i += 1) {
        const base = i * 8;
        colors[base] = color.r; colors[base + 1] = color.g; colors[base + 2] = color.b; colors[base + 3] = alpha;
        colors[base + 4] = color.r; colors[base + 5] = color.g; colors[base + 6] = color.b; colors[base + 7] = alpha;
      }
      trailColAttr.needsUpdate = true;
    } else {
      this.mesh.material.color.setRGB(color.r, color.g, color.b);
      this.mesh.material.opacity = alpha;
    }
    this.mesh.visible = alpha > 0.001;
  }

  _updateScreenFlash(alpha, color) {
    if (!this.mesh) return;
    this.mesh.material.color.setRGB(color.r, color.g, color.b);
    // Quad de tela cheia aditivo: sem teto vira whiteout (ex.: HDR de 10s do
    // bishop_fusion_puzzle_power). SCREENFLASH aceita mais que HDR/post.
    const cap = this.primitive?.typeName === 'FXPRIM_TYPE_SCREENFLASH' ? 0.6 : 0.35;
    this.mesh.material.opacity = Math.max(0, Math.min(1, alpha)) * cap;
    const camera = this.runtime.camera;
    if (!camera?.position) {
      this.mesh.position.set(0, 0, 0);
      this.mesh.quaternion.identity();
      this.mesh.scale.set(100, 100, 1);
      return;
    }

    const THREE = this.THREE;
    const direction = this._flashDirection || (this._flashDirection = new THREE.Vector3());
    if (typeof camera.getWorldDirection === 'function') camera.getWorldDirection(direction);
    else direction.set(0, 0, -1);

    const distance = 10;
    this.mesh.position.copy(camera.position).addScaledVector(direction, distance);
    this.mesh.quaternion.copy(camera.quaternion);
    const fov = Number.isFinite(camera.fov) ? camera.fov : 50;
    const height = 2 * Math.tan((fov * Math.PI) / 360) * distance;
    const aspect = Number.isFinite(camera.aspect) && camera.aspect > 0 ? camera.aspect : 1;
    this.mesh.scale.set(height * aspect * 1.08, height * 1.08, 1);
    this.mesh.visible = alpha > 0.001;
  }

  hide() {
    if (this.mesh) this.mesh.visible = false;
    for (const child of this.childRunners || []) child.runner.hide();
    if (this.trail) {
      this.trail.points.length = 0;
      this.trail.clock = 0;
      this.mesh?.geometry?.setDrawRange?.(0, 0);
    }
  }

  reset() {
    if (this.soundAudio) {
      try { this.soundAudio.pause(); } catch {}
      this.soundAudio = null;
    }
    this.soundPlayed = false;
    this.shakeTriggered = false;
    this.childDeathSpawned = false;
    this.childIntervalTimer = 0;
    for (const ch of this.childRunners) {
      ch.activeSince = -Infinity;
      ch.runner.reset();
      if (ch.runner.mesh) ch.runner.mesh.position.set(0, 0, 0);
    }
    if (this.ownedTexture?.offset) {
      this.ownedTexture.offset.set(0, 0);
    }
    this._resetRefractionUv();
    if (this.trail) {
      this.trail.points.length = 0;
      this.trail.clock = 0;
      if (this.mesh?.geometry && typeof this.mesh.geometry.setDrawRange === 'function') {
        this.mesh.geometry.setDrawRange(0, 0);
      }
      if (this.mesh) this.mesh.visible = false;
    }
    if (this.mesh && (this.renderMode === 'quad_pool' || this.renderMode === 'oriented_pool')) {
      this.mesh.geometry?.setDrawRange?.(0, 0);
      this.mesh.visible = false;
    }
    for (const sub of this.subMeshes) {
      if (sub) sub.visible = false;
    }
    for (const entry of this.modelMixers) {
      for (const action of entry.actions) action.reset().play();
    }
  }

  resetCycle() {
    if (this.soundAudio) {
      try { this.soundAudio.pause(); } catch {}
      this.soundAudio = null;
    }
    if (!this.trail) {
      this.reset();
      return;
    }
    this.soundPlayed = false;
    this.shakeTriggered = false;
    if (this.ownedTexture?.offset) {
      this.ownedTexture.offset.set(0, 0);
    }
    this._resetRefractionUv();
  }

  dispose() {
    this.disposed = true;
    if (this.soundAudio) {
      try { this.soundAudio.pause(); } catch {}
      this.soundAudio = null;
    }
    for (const ch of this.childRunners) {
      ch.runner.dispose();
    }
    this.childRunners = [];
    if (this.mesh) distortionSceneState.meshes.delete(this.mesh);
    for (const sub of this.subMeshes || []) distortionSceneState.meshes.delete(sub);
    if (this.mesh && this.mesh.parent) {
      this.mesh.parent.remove(this.mesh);
    }
    for (const geom of this.ownedGeometries) {
      geom.dispose();
    }
    this.ownedGeometries = [];
    for (const entry of this.modelMixers) {
      for (const action of entry.actions) action.stop();
      entry.mixer.uncacheRoot(entry.sub);
    }
    this.modelMixers = [];
    for (const mat of this.ownedMaterials) {
      mat.dispose();
    }
    this.ownedMaterials = [];
    if (this.ownedTexture) {
      this.ownedTexture.dispose();
      this.ownedTexture = null;
    }
    this.mesh = null;
    this.particles = null;
    this.instances = [];
    this.subMeshes = [];
    this.trail = null;
  }
}

// ========================================================
// VFX WEBGL RUNTIME ENGINE
// ========================================================

export class VfxRuntime {
  constructor({
    scene = null,
    camera = null,
    renderer = null,
    controls = null,
    gltfLoader = null,
    getMixer = () => null,
    getCurrentAction = () => null,
    getAnimPlaying = () => false,
    getAnimClips = () => null,
    applyAnimation = () => {},
    getModel = () => null,
    nativeEffectFactory = null,
    textureMap = null,
    modelMap = null,
    soundMap = null,
    textureCache = null,
    modelCache = null,
    THREE = null,
  } = {}) {
    this.scene = scene;
    this.camera = camera;
    this.renderer = renderer;
    this.controls = controls;
    this.gltfLoader = gltfLoader;
    this.getMixer = getMixer;
    this.getCurrentAction = getCurrentAction;
    this.getAnimPlaying = getAnimPlaying;
    this.getAnimClips = getAnimClips;
    this.applyAnimation = applyAnimation;
    this.getModel = getModel;
    this.nativeEffectFactory = nativeEffectFactory;
    this.THREE = THREE || (typeof window !== 'undefined' && window.THREE ? window.THREE : null);

    this.root = null;
    if (this.scene && this.THREE) {
      this.root = new this.THREE.Group();
      this.root.name = 'VfxRuntimeRoot';
      this.scene.add(this.root);
    }

    this.activeEffect = null;
    this.primitives = [];
    this.runners = [];
    this.effectsById = null;
    this.nativeEffect = null;
    this.isPlaying = false;
    this.isLooping = true;
    this.isReversed = false;
    this.speed = 1.0;
    this.elapsed = 0.0;
    this.loopTime = 1.0;
    // Longest primitive end (delay + life). A template's loopTime is often
    // much shorter than its own primitives (a ram attack triggers a rigid
    // body 1 s in and keeps it for 16 s), so the timeline must not truncate
    // at loopTime or that primitive never renders.
    this.duration = 0.0;

    // Animation sync
    this.syncAnimation = true;
    this.lastSyncTime = null;

    // Camera shake
    this.shakeDuration = 0.0;
    this.shakeTotalDuration = 0.0;
    this.shakeSpeed = 0.0;
    this.shakeScale = 0.0;
    this.shakeType = 0;
    this.shakeOffset = this.THREE ? new this.THREE.Vector3() : null;
    this.shakeApplied = false;

    // Audio playback (FMOD extracted samples)
    this.audioEnabled = true;
    this.soundMap = soundMap;
    this.soundVolume = 0.7;
    this.activeAudio = [];

    // Mesh models (.igb -> .glb)
    this.modelMap = modelMap;
    this.modelCache = modelCache || new Map();

    this.attachmentSlot = 'Origem';
    this.attachmentBoneName = null;
    // Alchemy effect sizes are authored in rig-local units. The decoded GLBs
    // bake the unit conversion into a scaled root node, so the runtime
    // measures that world scale per model and feeds it to every primitive.
    this.worldScale = WORLD_UNIT_METERS;
    this.worldScaleSource = null;
    this.isGroundTarget = false;
    this.attachmentBone = null;
    this.attachmentBoneCandidates = [];
    this.anchorMode = 'bone';
    this.boneMissing = null;
    this.binding = null;
    this.triggerTime = 0;
    this.persistent = false;
    this.waitingForTrigger = false;
    this.waitingForClip = false;
    this.lastSyncLocal = null;
    this.suspensionReason = null;

    this.textureLoader = (this.THREE && typeof this.THREE.TextureLoader === 'function') ? new this.THREE.TextureLoader() : null;
    this.ownsTextureCache = !textureCache;
    this.ownsModelCache = !modelCache;
    this.textureCache = textureCache || new Map();
    this.textureMap = textureMap;
    this.fallbackTexture = null;

    this._tempPos = (this.THREE && typeof this.THREE.Vector3 === 'function') ? new this.THREE.Vector3() : null;
    this._tempQuat = (this.THREE && typeof this.THREE.Quaternion === 'function') ? new this.THREE.Quaternion() : null;
    this._tempScale = (this.THREE && typeof this.THREE.Vector3 === 'function') ? new this.THREE.Vector3() : null;

    if (!textureMap) this._loadTextureMap();
    if (!modelMap) this._loadModelMap();
    if (!soundMap) this._loadSoundMap();
  }

  async _loadTextureMap() {
    try {
      const res = await fetch('assets/vfx/texture_map.json');
      if (res.ok) {
        this.textureMap = await res.json();
      }
    } catch {
      this.textureMap = {};
    }
  }

  async _loadModelMap() {
    try {
      const res = await fetch('assets/vfx/model_map.json');
      if (res.ok) {
        this.modelMap = await res.json();
      }
    } catch {
      this.modelMap = {};
    }
  }

  async _loadSoundMap() {
    try {
      const res = await fetch('assets/vfx/sound_map.json');
      if (res.ok) {
        this.soundMap = await res.json();
      }
    } catch {
      this.soundMap = {};
    }
  }

  resolveEffect(effectId) {
    if (!this.effectsById || !effectId) return null;
    const direct = this.effectsById.get(effectId);
    if (direct) return direct;
    const normalized = normalizeEffectId(effectId);
    for (const effect of this.effectsById.values()) {
      if (normalizeEffectId(effect.id) === normalized) return effect;
    }
    return null;
  }

  resolveModelPath(modelRef) {
    if (!modelRef || typeof modelRef !== 'string') return null;
    const clean = modelRef.replace(/\\/g, '/').replace(/^\/+/, '');
    if (clean.startsWith('assets/')) return clean;
    if (this.modelMap) {
      if (this.modelMap[clean]) return this.modelMap[clean];
      const lower = clean.toLowerCase();
      if (this.modelMap[lower]) return this.modelMap[lower];
      const base = lower.split('/').pop();
      if (this.modelMap[base]) return this.modelMap[base];
      const noExt = base.replace(/\.[^.]+$/, '');
      if (this.modelMap[noExt]) return this.modelMap[noExt];
    }
    // Only the exported GLBs in model_map exist on disk; the game's source
    // .igb paths (982 of 1184 refs) were never decoded, so guessing a path
    // here would only produce a 404 per missing model.
    return null;
  }

  createProceduralModel(modelRef) {
    if (!this.THREE) return null;
    const key = `procedural:${normalizeRefForRuntime(modelRef)}`;
    if (this.modelCache.has(key)) return this.modelCache.get(key).clone(true);
    const name = String(modelRef).toLowerCase();
    const THREE = this.THREE;
    const group = new THREE.Group();
    group.name = `ProceduralVfxModel:${modelRef}`;
    let geometry;
    let color = 0x9fc7ff;
    if (/arrow|bullet|dart/.test(name)) {
      const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 1.2, 8), new THREE.MeshStandardMaterial({ color: 0xd8c39a }));
      shaft.rotation.z = Math.PI / 2;
      const tip = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.25, 8), new THREE.MeshStandardMaterial({ color: 0xe8f4ff }));
      tip.rotation.z = -Math.PI / 2;
      tip.position.x = 0.72;
      group.add(shaft, tip);
      this.modelCache.set(key, group);
      return group.clone(true);
    }
    if (/ice|frost|snow/.test(name)) {
      geometry = new THREE.OctahedronGeometry(0.6, 0);
      color = 0x9fe6ff;
    } else if (/rubble|chunk|debris|rock|wood/.test(name)) {
      geometry = new THREE.DodecahedronGeometry(0.55, 0);
      color = /wood/.test(name) ? 0x9a6b43 : 0x8d949e;
    } else if (/shield|hammer|weapon|blade|knife/.test(name)) {
      geometry = new THREE.BoxGeometry(0.18, 0.9, 0.12);
      color = /shield/.test(name) ? 0x4b78c8 : 0xc8d2df;
    } else {
      geometry = new THREE.SphereGeometry(0.45, 12, 8);
    }
    const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color, roughness: 0.65, metalness: 0.15 }));
    group.add(mesh);
    this.modelCache.set(key, group);
    return group.clone(true);
  }

  loadVfxModel(modelRef, onLoad) {
    const path = this.resolveModelPath(modelRef);
    if (!path) {
      const procedural = this.createProceduralModel(modelRef);
      if (procedural) onLoad(procedural);
      return;
    }
    if (!this.gltfLoader) return;
    if (this.modelCache.has(path)) {
      const cached = this.modelCache.get(path);
      onLoad(cached.clone(true));
      return;
    }
    this.gltfLoader.load(
      path,
      (gltf) => {
        this.modelCache.set(path, gltf.scene);
        onLoad(gltf.scene.clone(true));
      },
      undefined,
      () => {
        // Fallback or missing model handled silently
      }
    );
  }

  playProceduralSound(soundBank, soundName) {
    const AudioContextClass = typeof window !== 'undefined'
      ? (window.AudioContext || window.webkitAudioContext)
      : null;
    if (!AudioContextClass) return null;
    const text = `${soundBank || ''} ${soundName || ''}`.toLowerCase();
    const duration = /loop|beam|flame|fire|wind|tornado/.test(text) ? 0.9 : 0.28;
    const context = new AudioContextClass();
    const master = context.createGain();
    master.gain.setValueAtTime(this.soundVolume, context.currentTime);
    master.gain.exponentialRampToValueAtTime(0.001, context.currentTime + duration);
    master.connect(context.destination);
    const nodes = [];
    if (/explo|impact|hit|gun|blast|crash|punch|clap/.test(text)) {
      const buffer = context.createBuffer(1, Math.floor(context.sampleRate * duration), context.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < data.length; i += 1) data[i] = (Math.random() * 2 - 1) * (1 - i / data.length);
      const source = context.createBufferSource();
      source.buffer = buffer;
      const filter = context.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = /gun/.test(text) ? 2400 : 900;
      source.connect(filter).connect(master);
      source.start();
      nodes.push(source);
    } else {
      const oscillator = context.createOscillator();
      oscillator.type = /electric|lightning|laser|beam/.test(text) ? 'sawtooth' : 'sine';
      const startFrequency = /electric|lightning/.test(text) ? 180 : /fire|flame/.test(text) ? 90 : 220;
      oscillator.frequency.setValueAtTime(startFrequency, context.currentTime);
      oscillator.frequency.exponentialRampToValueAtTime(Math.max(30, startFrequency * 0.35), context.currentTime + duration);
      oscillator.connect(master);
      oscillator.start();
      oscillator.stop(context.currentTime + duration);
      nodes.push(oscillator);
    }
    if (context.state === 'suspended') context.resume().catch(() => {});
    let stopped = false;
    return {
      get volume() { return master.gain.value; },
      set volume(value) { master.gain.value = Math.max(0, Math.min(1, Number(value) || 0)); },
      pause() {
        if (stopped) return;
        stopped = true;
        for (const node of nodes) {
          try { node.stop(); } catch {}
          try { node.disconnect(); } catch {}
        }
        try { master.disconnect(); } catch {}
        context.close().catch(() => {});
      },
    };
  }

  playSound(soundBank, soundName) {
    if (!this.audioEnabled || typeof window === 'undefined') return null;
    if (!soundBank || /^(?:textures|materials|models|luts)\/|lut_blank|\.(?:tga|png|dds|igb|igz)$/i.test(soundBank)) return null;
    let url = null;
    if (this.soundMap && soundBank) {
      const bankKey = soundBank.toLowerCase().replace(/\\/g, '/').split('/').pop().replace(/\.(?:mp3|wav)$/i, '');
      const bankData = this.soundMap[bankKey] || this.soundMap[`${bankKey}_bank`];
      if (bankData && typeof bankData === 'object') {
        const sKey = (soundName || '').toLowerCase().trim().replace(/\.(?:mp3|wav)$/i, '');
        url = bankData[sKey] || bankData[sKey.replace(/_(0?1)$/, '')] || bankData.default;
      }
    }
    if (!url) return this.playProceduralSound(soundBank, soundName);

    try {
      const audio = new Audio(url);
      audio.volume = this.soundVolume;
      const removeAudio = () => {
        const idx = this.activeAudio.indexOf(audio);
        if (idx !== -1) this.activeAudio.splice(idx, 1);
      };
      audio.onended = removeAudio;
      audio.onerror = removeAudio;
      const p = audio.play();
      if (p && typeof p.catch === 'function') {
        p.catch(() => {
          removeAudio();
        });
      }
      this.activeAudio.push(audio);
      return audio;
    } catch {
      // Audio autoplay policy or init error
      return null;
    }
  }

  setAudioEnabled(enabled) {
    this.audioEnabled = Boolean(enabled);
    if (!this.audioEnabled) {
      for (const audio of this.activeAudio) {
        try { audio.pause(); } catch {}
      }
      this.activeAudio = [];
    }
  }

  triggerCameraShake(speed, scale, type = 0) {
    if (!this.camera || scale <= 0) return;
    this.shakeSpeed = speed > 0 ? speed : 15.0;
    this.shakeScale = scale;
    this.shakeType = type;
    this.shakeDuration = 0.35;
    this.shakeTotalDuration = 0.35;
  }

  restoreCamera() {
    if (this.camera && this.shakeOffset && this.shakeApplied) {
      this.camera.position.sub(this.shakeOffset);
      this.shakeApplied = false;
    }
  }

  resolveTexturePath(shaderTextures, thumb) {
    if (this.textureMap && Array.isArray(shaderTextures)) {
      for (const st of shaderTextures) {
        if (!st || typeof st !== 'string') continue;
        const normalized = st.replace(/\\/g, '/').toLowerCase();
        const base = normalized.split('/').pop();
        if (!base) continue;
        if (this.textureMap[normalized]) return this.textureMap[normalized];
        const normalizedNoExt = normalized.replace(/\.[^.]+$/, '');
        if (this.textureMap[normalizedNoExt]) return this.textureMap[normalizedNoExt];
        if (this.textureMap[base]) return this.textureMap[base];
        const noExt = base.replace(/\.[^.]+$/, '');
        if (this.textureMap[noExt]) return this.textureMap[noExt];
      }
    }
    if (Array.isArray(shaderTextures)) {
      for (const st of shaderTextures) {
        const kind = proceduralTextureKind(st);
        if (kind) return `procedural:${kind}`;
      }
    }
    if (thumb && typeof thumb === 'string') return thumb;
    return null;
  }

  loadTexture(path) {
    if (!this.THREE || !this.textureLoader) return null;
    if (typeof path === 'string' && path.startsWith('procedural:')) {
      if (this.textureCache.has(path)) return this.textureCache.get(path);
      const kind = path.slice('procedural:'.length);
      const texture = createProceduralTexture(kind, this.THREE) || createFallbackGlowTexture(this.THREE);
      if (texture) this.textureCache.set(path, texture);
      return texture;
    }
    if (!path) {
      if (!this.fallbackTexture) {
        this.fallbackTexture = createFallbackGlowTexture(this.THREE);
      }
      return this.fallbackTexture;
    }
    if (this.textureCache.has(path)) {
      return this.textureCache.get(path);
    }
    const tex = this.textureLoader.load(path);
    tex.wrapS = this.THREE.RepeatWrapping;
    tex.wrapT = this.THREE.RepeatWrapping;
    this.textureCache.set(path, tex);
    return tex;
  }

  // Timeline length actually played: the template cycle, extended to cover
  // primitives that outlive it (80.6% of the catalog) so nothing is cut off.
  get playDuration() {
    return Math.max(this.loopTime, this.duration);
  }

  setEffect(effect, { binding = null } = {}) {
    this.stop();
    this.activeEffect = effect;
    this.binding = binding || null;
    this.suspensionReason = binding?.suspended ? (binding.suspensionReason || 'modelo incompatível') : null;
    if (!effect || !effect.definition) {
      this.primitives = [];
      this.duration = 0.0;
      return;
    }

    const tmpl = effect.definition.templates?.[0];
    const rawPrims = Array.isArray(effect.definition.primitives) ? effect.definition.primitives : [];
    // O binding do catálogo pode vir de um gatilho cujo fxLevel não corresponde
    // a nenhum primitivo (ex.: flameon — prims só com máscara do nível 6,
    // binding de entrada nível 1). Nesse caso a prévia mostra o efeito inteiro
    // em vez de nada; a semântica do filtro em si não muda.
    const filteredPrims = filterEffectPrimitives(rawPrims, binding);
    const prims = filteredPrims.length || !rawPrims.length ? filteredPrims : rawPrims;
    this.primitives = prims;

    let loopTime = tmpl && typeof tmpl.loopTime === 'number' && tmpl.loopTime > 0 ? tmpl.loopTime : 0;
    if (loopTime <= 0) {
      loopTime = prims.reduce((max, p) => Math.max(max, (p.delay || 0) + (p.life || 0)), 0);
    }
    this.loopTime = Math.max(0.001, loopTime);
    this.duration = 0;
    this.isLooping = tmpl ? tmpl.persistLoop !== 0 : true;
    // Authentic bindings win over the name/texture heuristic. The heuristic is
    // only consulted for effects with no powerstyle entry at all.
    const target = resolveAttachmentTarget(effect.id, effect.textures);
    this.attachmentSlot = binding?.hasAction
      ? (binding.anchorMode === 'bone' ? 'Osso da ação' : binding.anchorMode === 'model' ? 'Modelo' : 'Origem')
      : target.slot;
    this.attachmentBoneName = binding?.hasAction ? binding.bone : (binding?.bone || target.boneName);
    this.attachmentBoneCandidates = binding?.hasAction
      ? (binding.boneCandidates || []).slice()
      : (target.candidates || []);
    this.isGroundTarget = binding ? binding.anchorMode === 'origin' : !!target.isGround;
    this.anchorMode = binding?.anchorMode || (this.isGroundTarget ? 'origin' : 'bone');
    this.triggerTime = Math.max(0, Number(binding?.triggerTime) || 0);
    this.persistent = Boolean(binding?.persistent);
    this.waitingForTrigger = false;
    this.waitingForClip = false;
    this.lastSyncLocal = null;
    this.rebindAttachment();

    this.nativeEffect = typeof this.nativeEffectFactory === 'function'
      ? this.nativeEffectFactory(effect, this)
      : null;
    if (this.root && this.THREE) {
      if (this.nativeEffect) {
        this.runners.push(this.nativeEffect);
      } else {
        for (const p of prims) {
          const runner = new VfxPrimitiveRunner(p, this, effect.thumb);
          this.runners.push(runner);
        }
      }
    }

    if (this.nativeEffect) {
      this.duration = Math.max(this.duration, this.nativeEffect.duration);
      this.isLooping = this.nativeEffect.loop;
    } else {
      const primitiveDuration = prims.reduce((max, primitive) => Math.max(
        max,
        (Number(primitive.delay) || 0) + (Number(primitive.life) || 0),
      ), 0);
      this.duration = this.runners.reduce((max, runner) => {
        const end = typeof runner.getEndTime === 'function' ? runner.getEndTime() : 0;
        return Math.max(max, end);
      }, primitiveDuration);
    }

    this.elapsed = 0.0;
    this.isPlaying = Boolean(this.nativeEffect) || (prims.length > 0 && this.runners.length > 0);
  }

  measureWorldScale() {
    // The rig's root node carries the unit conversion, e.g. spiderman_root
    // 0.0283, hulk_root 0.0195. Sampling a skinned mesh (rather than the GLTF
    // scene) captures that scale without depending on the node's name.
    const model = this.getModel();
    const THREE = this.THREE;
    const reset = () => {
      this.worldScale = WORLD_UNIT_METERS;
      this.worldScaleSource = null;
      return this.worldScale;
    };
    if (!model || !THREE || typeof model.traverse !== 'function') return reset();
    if (typeof model.updateWorldMatrix === 'function') model.updateWorldMatrix(true, true);

    let skinned = null;
    let bone = null;
    model.traverse((node) => {
      if (!skinned && node.isSkinnedMesh) skinned = node;
      if (!bone && node.isBone) bone = node;
    });
    const sample = skinned || bone;
    if (!sample || typeof sample.getWorldScale !== 'function' || !this._tempScale) return reset();

    const scale = sample.getWorldScale(this._tempScale);
    const magnitude = Math.max(Math.abs(scale.x), Math.abs(scale.y), Math.abs(scale.z));
    if (!Number.isFinite(magnitude) || magnitude <= 0) return reset();

    this.worldScale = magnitude;
    this.worldScaleSource = sample.name || sample.type || null;
    return this.worldScale;
  }

  rebindAttachment() {
    this.measureWorldScale();
    this.attachmentBone = null;
    this.boneMissing = null;
    const model = this.getModel();
    if (!model) return;

    const mode = this.anchorMode || (this.isGroundTarget ? 'origin' : 'bone');
    if (mode === 'origin' || mode === 'model') return;

    const names = [];
    if (this.attachmentBoneName) names.push(this.attachmentBoneName);
    for (const name of this.attachmentBoneCandidates || []) {
      if (name && !names.includes(name)) names.push(name);
    }
    for (const name of names) {
      const bone = findBoneInModel(model, name);
      if (bone) {
        this.attachmentBone = bone;
        this.attachmentBoneName = name;
        return;
      }
    }

    // The bone is absent from this rig (e.g. HipAttach on the Spider-Man GLB).
    // Fall back to the nearest authentic spine bone and report the miss.
    this.boneMissing = names[0] || this.attachmentBoneName || null;
    for (const fallback of ['Bip01 Spine2', 'Bip01 Spine', 'Bip01 Pelvis', 'Bip01']) {
      const bone = findBoneInModel(model, fallback);
      if (bone) {
        this.attachmentBone = bone;
        this.attachmentBoneName = fallback;
        return;
      }
    }
  }

  _hideRunners() {
    for (const runner of this.runners) {
      if (typeof runner.hide === 'function') {
        runner.hide();
        continue;
      }
      if (runner.mesh) runner.mesh.visible = false;
      if (runner.trail) {
        runner.trail.points.length = 0;
        runner.trail.clock = 0;
        if (typeof runner.mesh?.geometry?.setDrawRange === 'function') {
          runner.mesh.geometry.setDrawRange(0, 0);
        }
      }
    }
  }

  _finishOneShot() {
    this.elapsed = this.playDuration;
    this.isPlaying = false;
    this.waitingForTrigger = false;
    this.lastSyncTime = null;
    this.lastSyncLocal = null;
    this.restoreCamera();
    this.shakeDuration = 0;
    if (this.shakeOffset) this.shakeOffset.set(0, 0, 0);
    for (const audio of this.activeAudio) {
      try { audio.pause(); } catch {}
    }
    this.activeAudio = [];
    this._hideRunners();
  }

  onModelChange(newModel) {
    if (!this.activeEffect) {
      this.rebindAttachment();
      return;
    }
    const elapsed = this.elapsed;
    const wasPlaying = this.isPlaying;
    const wasLooping = this.isLooping;
    this.setEffect(this.activeEffect, { binding: this.binding });
    this.elapsed = Math.min(elapsed, this.playDuration);
    this.isPlaying = wasPlaying;
    this.isLooping = wasLooping;
  }

  update(delta, { advance = true } = {}) {
    if (!Number.isFinite(delta) || delta < 0) return;
    if (!this.isPlaying || !this.root || !this.THREE) return;

    // Update root anchor transform
    const model = this.getModel();
    if (model && typeof model.updateWorldMatrix === 'function') {
      model.updateWorldMatrix(true, true);
    }
    const useBoneQuat = Boolean(
      this.attachmentBone &&
      this.runners.length > 0
      && this.runners.every((r) => r.primitive?.renderFlags?.overrideOrientation),
    );
    if (this.attachmentBone) {
      this.attachmentBone.getWorldPosition(this._tempPos);
      this.root.position.copy(this._tempPos);
      if (useBoneQuat && typeof this.attachmentBone.getWorldQuaternion === 'function') {
        this.attachmentBone.getWorldQuaternion(this._tempQuat);
        this.root.quaternion.copy(this._tempQuat);
      } else if (model && typeof model.getWorldQuaternion === 'function') {
        model.getWorldQuaternion(this._tempQuat);
        this.root.quaternion.copy(this._tempQuat);
      } else {
        this.root.quaternion.identity();
      }
    } else if (this.anchorMode === 'origin' || !model) {
      // Scenery/base effects with no authentic link stay at the world origin.
      this.root.position.set(0, this.isGroundTarget ? 0.02 : 0, 0);
      this.root.quaternion.identity();
    } else {
      // Model roots already sit at the character's feet (world unit = inch).
      model.getWorldPosition(this._tempPos);
      this.root.position.copy(this._tempPos);
      if (typeof model.getWorldQuaternion === 'function') {
        model.getWorldQuaternion(this._tempQuat);
        this.root.quaternion.copy(this._tempQuat);
      } else {
        this.root.quaternion.identity();
      }
    }

    // Step cycle: authentic clip + trigger time (_time from the powerstyle).
    // A binding is authoritative only for the authentic actor/owner; effects
    // without one keep the legacy "sync to the current clip" behaviour, and
    // effects whose clip is absent from this rig free-run instead of hiding.
    let action = null;
    // Reverse is a review control for the effect timeline. Following the model
    // clip here would immediately overwrite the reversed time on the next frame.
    if (advance && this.syncAnimation && !this.isReversed && typeof this.getCurrentAction === 'function') {
      action = this.getCurrentAction();
    }
    const clip = action && typeof action.getClip === 'function' ? action.getClip() : null;
    const hasBinding = Boolean(this.binding);
    const authenticClip = hasBinding && this.binding.compatible ? (this.binding.clip || null) : null;
    const clips = typeof this.getAnimClips === 'function' ? this.getAnimClips() : null;
    const clipsKnown = clips !== null && clips !== undefined;
    const clipAvailable = !authenticClip || !clipsKnown || Object.hasOwn(clips, authenticClip);
    const expectedClip = clipAvailable ? authenticClip : null;
    const clipMatches = !expectedClip || Boolean(clip && clip.name === expectedClip);
    const animPlaying = typeof this.getAnimPlaying === 'function' ? this.getAnimPlaying() : true;

    this.waitingForClip = Boolean(advance && !this.isReversed && this.syncAnimation && expectedClip && !clipMatches);
    if (this.waitingForClip) {
      this.restoreCamera();
      this._hideRunners();
      return;
    }

    // Authentic effects sync to their own clip and trigger; legacy effects
    // (no powerstyle binding) sync to whatever action is currently playing.
    const syncedToClip = Boolean(expectedClip && clipMatches);
    const legacySync = this.syncAnimation && !hasBinding;
    const isAnimActive = Boolean(action && clip && animPlaying && (syncedToClip || legacySync));
    const triggerTime = expectedClip ? this.triggerTime : 0;

    if (expectedClip && clipMatches && action && !animPlaying) {
      this.restoreCamera();
      return;
    }

    if (isAnimActive) {
      const actTime = action.time >= 0 ? action.time : 0.0;
      const local = actTime - triggerTime;
      if (local < 0) {
        // The animation has not reached the authentic trigger yet.
        this.waitingForTrigger = true;
        this.elapsed = 0.0;
        this.lastSyncLocal = local;
        this.lastSyncTime = actTime;
        this.restoreCamera();
        this._hideRunners();
        return;
      }
      if (this.waitingForTrigger) {
        this.waitingForTrigger = false;
        for (const runner of this.runners) runner.reset();
      }
      // An action restart can be detected either from the trigger-relative
      // clock or from the absolute mixer clock; keep both because a caller may
      // seek the action between frames.
      const loopedBack = (this.lastSyncLocal !== null && local < this.lastSyncLocal)
        || (this.lastSyncTime !== null && actTime < this.lastSyncTime);
      if (this.isLooping) {
        const nextElapsed = local % this.playDuration;
        if (loopedBack || nextElapsed < this.elapsed) {
          for (const runner of this.runners) {
            runner.resetCycle();
          }
        }
        this.lastSyncLocal = local;
        this.lastSyncTime = actTime;
        this.elapsed = nextElapsed;
      } else {
        if (local >= this.playDuration || loopedBack) {
          this._finishOneShot();
          return;
        }
        this.lastSyncLocal = local;
        this.lastSyncTime = actTime;
        this.elapsed = local;
      }
    } else {
      this.lastSyncTime = null;
      this.lastSyncLocal = null;
      if (advance) {
        this.elapsed += delta * this.speed * (this.isReversed ? -1 : 1);
        if (this.elapsed >= this.playDuration) {
          if (this.isLooping) {
            this.elapsed %= this.playDuration;
            for (const runner of this.runners) {
              runner.resetCycle();
            }
          } else {
            this._finishOneShot();
            return;
          }
        } else if (this.elapsed < 0) {
          if (this.isLooping) {
            this.elapsed = this.playDuration - ((-this.elapsed) % this.playDuration);
            for (const runner of this.runners) {
              runner.resetCycle();
            }
          } else {
            this._finishOneShot();
            return;
          }
        }
      }
    }

    // Apply camera shake if active
    if (this.camera && this.shakeOffset) {
      if (this.shakeApplied) {
        this.camera.position.sub(this.shakeOffset);
        this.shakeApplied = false;
      }
      if (this.shakeDuration > 0) {
        this.shakeDuration = Math.max(0, this.shakeDuration - delta);
        if (this.shakeDuration > 0) {
          const decay = this.shakeDuration / this.shakeTotalDuration;
          const time = (this.shakeTotalDuration - this.shakeDuration) * this.shakeSpeed;
          const amp = this.shakeScale * decay * 0.04;
          this.shakeOffset.set(
            Math.sin(time * 1.3) * amp,
            Math.cos(time * 1.7) * amp,
            Math.sin(time * 2.1) * (amp * 0.5)
          );
          this.camera.position.add(this.shakeOffset);
          this.shakeApplied = true;
        } else {
          this.shakeOffset.set(0, 0, 0);
        }
      }
    }

    // Update all runners
    for (const runner of this.runners) {
      runner.update(this.elapsed, delta * this.speed);
    }
  }

  /** Render an externally owned timeline without advancing this runtime. */
  renderAt(time, { reset = false, delta = 0 } = {}) {
    if (!this.root || !this.THREE || !Number.isFinite(time)) return;
    const wasPlaying = this.isPlaying;
    this.isPlaying = this.runners.length > 0;
    this.elapsed = time;
    if (reset) {
      for (const runner of this.runners) runner.reset();
    }
    this.update(delta, { advance: false });
    this.isPlaying = wasPlaying;
  }

  play() {
    if (this.runners.length > 0) {
      this.isPlaying = true;
      if (this.isReversed && this.elapsed <= 0) {
        this.elapsed = this.playDuration;
        for (const runner of this.runners) runner.reset();
      } else if (!this.isReversed && this.elapsed >= this.playDuration) {
        this.elapsed = 0.0;
        for (const runner of this.runners) runner.reset();
      }
    }
  }

  pause() {
    this.isPlaying = false;
    this.restoreCamera();
    this.shakeDuration = 0;
    if (this.shakeOffset) this.shakeOffset.set(0, 0, 0);
    for (const audio of this.activeAudio) {
      try { audio.pause(); } catch {}
    }
    this.activeAudio = [];
  }

  togglePlay() {
    if (this.isPlaying) this.pause();
    else this.play();
    return this.isPlaying;
  }

  replay() {
    this.restoreCamera();
    this.shakeDuration = 0;
    if (this.shakeOffset) this.shakeOffset.set(0, 0, 0);
    for (const audio of this.activeAudio) {
      try { audio.pause(); } catch {}
    }
    this.activeAudio = [];
    this.elapsed = this.isReversed ? this.playDuration : 0.0;
    this.lastSyncTime = null;
    this.lastSyncLocal = null;
    this.waitingForTrigger = false;
    this.isPlaying = this.runners.length > 0;
    for (const runner of this.runners) {
      runner.reset();
    }
  }

  stop() {
    this.isPlaying = false;
    this.elapsed = 0.0;
    this.nativeEffect = null;
    this.lastSyncTime = null;
    this.lastSyncLocal = null;
    this.waitingForTrigger = false;
    this.restoreCamera();
    if (this.shakeOffset) this.shakeOffset.set(0, 0, 0);
    this.shakeDuration = 0;
    for (const audio of this.activeAudio) {
      try { audio.pause(); } catch {}
    }
    this.activeAudio = [];
    for (const runner of this.runners) {
      runner.dispose();
    }
    this.runners = [];
    if (this.root) {
      while (this.root.children.length > 0) {
        this.root.remove(this.root.children[0]);
      }
    }
  }

  dispose() {
    this.stop();
    if (this.root?.parent) this.root.parent.remove(this.root);
    this.root = null;
    this.fallbackTexture?.dispose();
    this.fallbackTexture = null;
    if (this.ownsTextureCache) {
      for (const texture of this.textureCache.values()) texture.dispose();
      this.textureCache.clear();
    }
    if (this.ownsModelCache) {
      for (const model of this.modelCache.values()) {
        model.traverse((object) => {
          object.geometry?.dispose();
          const materials = Array.isArray(object.material) ? object.material : [object.material];
          for (const material of materials) {
            if (!material) continue;
            for (const value of Object.values(material)) {
              if (value?.isTexture) value.dispose();
            }
            material.dispose();
          }
        });
      }
      this.modelCache.clear();
    }
  }

  setSpeed(speed) {
    this.speed = Math.max(0.1, Math.min(3.0, Number(speed) || 1.0));
  }

  setLoop(loop) {
    this.isLooping = Boolean(loop);
    // A one-shot has already hidden its meshes by the time the user turns the
    // loop on, so restart it instead of leaving the toggle showing a dark
    // scene until the user also presses replay.
    if (this.isLooping && !this.isPlaying && this.elapsed >= this.playDuration) {
      this.replay();
    }
  }

  setReversed(reversed) {
    this.isReversed = Boolean(reversed);
    this.lastSyncTime = null;
    this.lastSyncLocal = null;
    this.waitingForTrigger = false;
    this.waitingForClip = false;
    // Start from the useful end of the timeline when direction changes at a
    // boundary; otherwise preserve the current frame.
    if (this.isReversed && this.elapsed <= 0) this.elapsed = this.playDuration;
    if (!this.isReversed && this.elapsed >= this.playDuration) this.elapsed = 0.0;
  }
}

// ========================================================
// CATALOG CONTROLLER (Sidebar & Modal UI)
// ========================================================

export class VfxCatalogController {
  constructor({
    models = [],
    loadModel = () => {},
    openModal = () => {},
    closeModal = () => {},
    refreshIcons = () => {},
    scene = null,
    camera = null,
    renderer = null,
    controls = null,
    gltfLoader = null,
    getMixer = () => null,
    getCurrentAction = () => null,
    getAnimPlaying = () => false,
    setAnimPlaying = () => {},
    getAnimClips = () => ({}),
    applyAnimation = () => {},
    getModel = () => null,
    nativeEffectFactory = null,
    THREE = null,
  } = {}) {
    Object.assign(this, { models, loadModel, openModal, closeModal, refreshIcons });
    this.effects = [];
    this.selectedEffect = null;
    this.expandedCharacters = new Set();
    this.playbackStateSignature = '';
    this.hasLoaded = false;
    this.loading = null;
    this.surfaces = {};
    this.loadedModel = null;
    this.loadingModel = false;
    this.getAnimClips = getAnimClips;
    this.setAnimPlaying = setAnimPlaying;
    this.applyAnimation = applyAnimation;
    this.getCurrentAction = getCurrentAction;
    this.getAnimPlaying = getAnimPlaying;

    // Authentic effect -> action/clip/trigger/bone map (powerstyles/*.muc)
    this.actionMap = null;
    this.actionMapLoading = null;
    this.modelToCharacter = new Map();
    this.binding = null;
    this.pendingBinding = null;
    this.animClips = {};
    this.animationsReady = false;
    this.lastLoadedModelKey = null;
    this.activeClip = null;
    this.selectionToken = 0;

    this.runtime = new VfxRuntime({
      scene,
      camera,
      renderer,
      controls,
      gltfLoader,
      getMixer,
      getCurrentAction,
      getAnimPlaying,
      // `null` means "animations still loading"; the runtime then waits for
      // the authentic clip instead of prematurely free-running the effect.
      getAnimClips: () => (this.animationsReady ? (this.getAnimClips?.() || this.animClips || {}) : null),
      applyAnimation,
      getModel,
      nativeEffectFactory,
      THREE,
    });
  }

  init() {
    const get = (id) => document.getElementById(id);
    this.modal = get('vfx-modal');
    this.surfaces = {
      sidebar: { search: get('vfx-search'), clear: get('btn-clear-vfx-search'), category: get('vfx-category-select'), character: get('vfx-character-select'), list: get('vfx-sidebar-list'), pages: get('vfx-sidebar-pages'), count: get('vfx-results'), detail: get('vfx-sidebar-detail'), playback: get('vfx-sidebar-playback'), page: 0 },
      modal: { search: get('vfx-modal-search'), clear: get('btn-clear-vfx-modal-search'), category: get('vfx-modal-category-select'), character: get('vfx-modal-character-select'), list: get('vfx-grid'), pages: get('vfx-modal-pages'), count: get('vfx-modal-stats'), detail: get('vfx-detail'), playback: get('vfx-modal-playback'), page: 0 },
    };
    for (const [name, surface] of Object.entries(this.surfaces)) {
      surface.model = get(name === 'sidebar' ? 'vfx-model-select' : 'vfx-modal-model-select');
      surface.navigation = get(`vfx-${name}-navigation`);
      surface.playback?.querySelectorAll('[data-vfx-action]').forEach((button) => {
        button.addEventListener('click', () => {
          const action = button.dataset.vfxAction;
          if (action === 'play') this.runtime.play();
          if (action === 'pause') this.runtime.pause();
          if (action === 'reverse') this.runtime.setReversed(!this.runtime.isReversed);
          if (action === 'loop') this.runtime.setLoop(!this.runtime.isLooping);
          this.syncPlaybackControls();
        });
      });
      surface.history = [];
      surface.showDetail = false;
      surface.scroller = name === 'sidebar' ? surface.list.parentElement : surface.list;
      surface.state = this.captureState(name);
      for (const control of [surface.search, surface.category, surface.character, surface.model]) {
        control.addEventListener(control === surface.search ? 'input' : 'change', () => {
          // One history entry per search edit, not per keystroke.
          if (control !== surface.search || !surface.editingSearch) surface.history.push(surface.state);
          surface.editingSearch = control === surface.search;
          surface.page = 0;
          surface.showDetail = false;
          this.render(name);
          this.renderDetails();
        });
      }
      surface.search.addEventListener('blur', () => { surface.editingSearch = false; });
      surface.clear.addEventListener('click', () => {
        this.remember(name);
        surface.search.value = '';
        surface.page = 0;
        surface.showDetail = false;
        this.render(name);
        this.renderDetails();
        surface.search.focus();
      });
    }
    get('vfx-reload-btn').addEventListener('click', () => this.loadCatalog());
    get('vfx-open-gallery').addEventListener('click', () => this.openGalleryModal());
    get('vfx-close').addEventListener('click', () => this.closeModal(this.modal));
    this.loadActionMap();
    this.loadCatalog();
  }

  loadActionMap() {
    if (this.actionMap) return Promise.resolve(this.actionMap);
    if (this.actionMapLoading) return this.actionMapLoading;
    this.actionMapLoading = fetch(`assets/vfx/action_map.json?v=${Date.now()}`)
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (!data || data.format !== 'mua2_vfx_action_map_v1') return null;
        this.actionMap = data;
        this.buildCharacterIndex();
        if (this.hasLoaded) {
          this.render('sidebar');
          this.render('modal');
        }
        return data;
      })
      .catch((error) => {
        console.warn('[VFX] Mapa autêntico de ações indisponível:', error);
        return null;
      })
      .finally(() => { this.actionMapLoading = null; });
    return this.actionMapLoading;
  }

  buildCharacterIndex() {
    this.modelToCharacter = new Map();
    if (!this.actionMap) return;
    const characters = Object.entries(this.actionMap.characters || {});
    // Representatives win over secondary modelIds so a model that belongs to
    // two characters still resolves to the one it represents.
    for (const [character, info] of characters) {
      if (info?.representativeModel) this.modelToCharacter.set(info.representativeModel, character);
    }
    for (const [character, info] of characters) {
      for (const id of (info?.modelIds || [])) {
        if (id && !this.modelToCharacter.has(id)) this.modelToCharacter.set(id, character);
      }
    }
  }

  characterForModel(model) {
    if (!model) return null;
    const id = model.id || model.userData?.id;
    return (id && this.modelToCharacter.get(id)) || model.userData?.character || null;
  }

  planFor(effect) {
    return planEffectBinding(effect, {
      actionMap: this.actionMap,
      loadedModel: this.loadedModel,
      models: this.models,
      isProp: (model) => this.isProp(model),
      modelCharacter: (model) => this.characterForModel(model),
    });
  }

  decoratePlan(plan) {
    if (!plan) return plan;
    if (!plan.clip) {
      plan.clipAvailable = true;
      return plan;
    }
    const clips = this.getAnimClips?.() || this.animClips || {};
    plan.clipAvailable = this.animationsReady ? Boolean(clips[plan.clip]) : null;
    return plan;
  }

  captureState(name) {
    const surface = this.surfaces[name];
    return {
      search: surface.search.value, category: surface.category.value, character: surface.character.value,
      model: surface.model.value, page: surface.page, showDetail: surface.showDetail,
      selectedId: this.selectedEffect?.id, scroll: surface.scroller.scrollTop,
    };
  }

  remember(name) {
    const surface = this.surfaces[name];
    surface.history.push(this.captureState(name));
    surface.editingSearch = false;
  }

  goBack(name) {
    const surface = this.surfaces[name];
    const state = surface.history.pop();
    if (!state) return;
    for (const field of ['search', 'category', 'character', 'model']) surface[field].value = state[field];
    surface.page = state.page;
    surface.showDetail = state.showDetail;
    surface.editingSearch = false;
    // Returning to the catalog keeps the current effect and its loaded model.
    const effect = this.effects.find((candidate) => candidate.id === state.selectedId);
    if (state.showDetail && effect && effect.id !== this.selectedEffect?.id) {
      this.selectEffect(effect);
    }
    this.render('sidebar');
    this.render('modal');
    this.renderDetails();
    surface.scroller.scrollTop = state.scroll;
    this.focusSurface(name);
  }

  focusSurface(name) {
    const surface = this.surfaces[name];
    const target = surface.showDetail ? surface.detail.querySelector('.vfx-selection-title')
      : [...surface.list.querySelectorAll('button[data-id]')].find((button) => button.dataset.id === this.selectedEffect?.id) || surface.search;
    target?.focus();
  }

  isProp(model) {
    return model?.category === 'props' || /(?:baton|bola|staff|chain|waldos|webmace|tongue|gambit_cards)/i.test(model?.source || '');
  }

  linkedModels(effect) {
    return this.models.filter((model) => effect.modelIds.includes(model.id));
  }

  matchesModel(effect, filter) {
    if (filter === 'all') return true;
    if (filter === 'loaded') return Boolean(this.loadedModel && effect.modelIds.includes(this.loadedModel.id));
    if (filter === 'with-model') return this.linkedModels(effect).length > 0;
    if (filter === 'with-prop') return this.linkedModels(effect).some((model) => this.isProp(model));
    return effect.modelIds.includes(filter);
  }

  populateModelFilters() {
    const linkedIds = new Set(this.effects.flatMap((effect) => effect.modelIds));
    const createOption = (label, val) => (typeof Option !== 'undefined' ? new Option(label, val) : { text: label, value: val, textContent: label });
    for (const surface of Object.values(this.surfaces)) {
      if (!surface?.model) continue;
      const previous = surface.model.value;
      const options = [
        createOption('Todos os vínculos', 'all'),
        createOption('Com modelo 3D', 'with-model'),
        createOption('Com props / armas', 'with-prop'),
        createOption(this.loadedModel ? `Carregado: ${this.loadedModel.name} (${this.loadedModel.id})` : 'Modelo carregado (nenhum)', 'loaded'),
      ];
      options[3].disabled = !this.loadedModel;
      for (const model of this.models.filter((entry) => linkedIds.has(entry.id)).sort((a, b) => a.name.localeCompare(b.name))) {
        options.push(createOption(`${this.isProp(model) ? 'Prop' : 'Modelo'}: ${model.name} · ${model.id}`, model.id));
      }
      surface.model.replaceChildren?.(...options);
      surface.model.value = options.some((option) => option.value === previous) ? previous : 'all';
    }
  }

  characterLabel(character) {
    const info = this.actionMap?.characters?.[character];
    const modelId = info?.representativeModel || info?.modelIds?.[0];
    const model = modelId && this.models.find((entry) => entry.id === modelId);
    if (model?.name) {
      return model.name.replace(/\s+(?:anti|alt|pro)\s*\d*[a-z]?\b.*$/i, '').trim() || model.name;
    }
    return String(character || '')
      .replace(/[_-]+/g, ' ')
      .replace(/\b\w/g, (letter) => letter.toUpperCase());
  }

  effectGroupKey(effect) {
    return effect?.character ? `character:${effect.character}` : `category:${effect?.category || 'other'}`;
  }

  effectGroupLabel(effect) {
    return effect?.character
      ? this.characterLabel(effect.character)
      : (CATEGORY_LABELS[effect?.category] || CATEGORY_LABELS.other);
  }

  groupEffects(effects) {
    const groups = new Map();
    for (const effect of effects) {
      const key = this.effectGroupKey(effect);
      if (!groups.has(key)) {
        groups.set(key, {
          key,
          character: effect.character || null,
          label: this.effectGroupLabel(effect),
          effects: [],
        });
      }
      groups.get(key).effects.push(effect);
    }
    return [...groups.values()]
      .map((group) => ({ ...group, effects: group.effects.sort((a, b) => a.name.localeCompare(b.name)) }))
      .sort((a, b) => Number(!a.character) - Number(!b.character) || a.label.localeCompare(b.label, 'pt-BR'));
  }

  renderNavigation(name) {
    const surface = this.surfaces[name];
    if (!surface?.navigation) return;
    surface.navigation.replaceChildren();

    const back = document.createElement('button');
    back.type = 'button';
    back.className = 'vfx-nav-back-btn';
    back.innerHTML = '<i data-lucide="arrow-left"></i><span>Voltar</span>';
    back.disabled = !surface.history.length;
    back.setAttribute('aria-label', 'Voltar à visualização anterior do catálogo VFX');
    back.addEventListener('click', () => this.goBack(name));
    surface.navigation.append(back);

    const crumbs = document.createElement('ol');
    crumbs.className = 'vfx-breadcrumbs';
    const addCrumb = (label, action) => {
      const item = document.createElement('li');
      item.className = 'vfx-breadcrumb-item';
      const control = document.createElement(action ? 'button' : 'span');
      control.textContent = label;
      if (action) {
        control.type = 'button';
        control.className = 'vfx-breadcrumb-btn';
        control.addEventListener('click', action);
      } else {
        control.className = 'vfx-breadcrumb-current';
        control.setAttribute('aria-current', 'page');
      }
      item.append(control);
      crumbs.append(item);
    };

    const navigate = (field) => {
      this.remember(name);
      if (!field) {
        surface.search.value = '';
        for (const key of ['category', 'character', 'model']) surface[key].value = 'all';
        surface.page = 0;
      } else {
        const fields = ['category', 'character', 'model'];
        for (const key of fields.slice(fields.indexOf(field) + 1)) surface[key].value = 'all';
        surface.search.value = '';
        surface.page = 0;
      }
      surface.showDetail = false;
      this.render(name);
      this.renderDetails();
      this.focusSurface(name);
    };

    addCrumb('Catálogo VFX', () => navigate(null));
    for (const field of ['category', 'character', 'model']) {
      if (surface[field].value !== 'all') {
        const label = surface[field].selectedOptions?.[0]?.textContent || surface[field].value;
        addCrumb(label, () => navigate(field));
      }
    }
    if (surface.showDetail && this.selectedEffect) {
      addCrumb(this.selectedEffect.name.replace(/_/g, ' '));
    } else {
      addCrumb('Resultados');
    }
    surface.navigation.append(crumbs);
  }

  loadCatalog() {
    if (this.loading) return this.loading;
    for (const surface of Object.values(this.surfaces)) {
      surface.list.textContent = 'Carregando catálogo de VFX…';
      surface.count.textContent = 'Carregando…';
      surface.pages.replaceChildren();
      surface.pages.hidden = true;
      surface.list.setAttribute('aria-busy', 'true');
    }
    this.loading = this._loadCatalog().finally(() => {
      this.loading = null;
      for (const surface of Object.values(this.surfaces)) surface.list.removeAttribute('aria-busy');
    });
    return this.loading;
  }

  async _loadCatalog() {
    for (const source of ['effects.json.gz', 'effects_curated.json']) {
      try {
        const response = await fetch(`assets/vfx/${source}?v=${Date.now()}`);
        if (!response.ok) continue;
        let data = null;
        if (source.endsWith('.gz')) {
          // ~56 MB of JSON; tracked compressed (~2 MB) to stay under GitHub's
          // 50 MB file guidance. A server that sets Content-Encoding has already
          // inflated the body, so sniff the magic bytes instead of assuming.
          const bytes = new Uint8Array(await response.arrayBuffer());
          const gzipped = bytes[0] === 0x1f && bytes[1] === 0x8b;
          const json = gzipped
            ? await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text()
            : new TextDecoder().decode(bytes);
          data = JSON.parse(json);
        } else {
          data = await response.json();
        }
        if (!data || !Array.isArray(data.effects)) continue;
        const effects = data.effects.map(normalizeEffect).filter(Boolean);
        if (data.effects.length && !effects.length) continue;
        let mergedEffects = effects;
        try {
          const recreatedResponse = await fetch(`assets/vfx/recreated.json?v=${Date.now()}`);
          if (recreatedResponse.ok) {
            const recreatedData = await recreatedResponse.json();
            if (recreatedData?.format === 'mua2-vfx-recreated-v1') {
              mergedEffects = mergeRecreatedEffects(effects, recreatedData.effects);
            }
          }
        } catch {
          // The authentic catalog remains fully usable without the overlay.
        }
        this.effects = mergedEffects;
        if (this.runtime) {
          this.runtime.effectsById = new Map(effects.map((effect) => [effect.id, effect]));
        }
        this.loadedSource = source;
        this.hasLoaded = true;
        this.selectedEffect = effects.find((effect) => effect.id === this.selectedEffect?.id) || null;
        for (const surface of Object.values(this.surfaces)) {
          for (const field of ['category', 'character']) {
            const select = surface[field];
            const previous = select.value;
            select.replaceChildren(new Option(field === 'category' ? 'Todas as categorias' : 'Todos os personagens', 'all'));
            const counts = new Map();
            for (const effect of effects) {
              if (effect[field]) counts.set(effect[field], (counts.get(effect[field]) || 0) + 1);
            }
            for (const [value, count] of [...counts].sort(([a], [b]) => a.localeCompare(b))) {
              select.add(new Option(`${value} (${count})`, value));
            }
            select.value = counts.has(previous) ? previous : 'all';
          }
        }
        this.populateModelFilters();
        for (const id of ['vfx-catalog-count', 'nav-vfx-count']) {
          document.getElementById(id).textContent = effects.length.toLocaleString('pt-BR');
        }
        this.render('sidebar');
        this.render('modal');
        this.renderDetails();
        if (this.selectedEffect) {
          const token = ++this.selectionToken;
          this.resolveSelection(this.selectedEffect, { token, autoLoad: false });
        }
        return;
      } catch (error) {
        console.warn(`[VFX] Catálogo ${source} indisponível:`, error);
      }
    }
    this.hasLoaded = false;
    for (const surface of Object.values(this.surfaces)) {
      surface.list.textContent = 'Não foi possível carregar o catálogo. Use Recarregar para tentar novamente.';
      surface.count.textContent = 'Erro ao carregar';
    }
  }

  render(name) {
    const surface = this.surfaces[name];
    const query = surface.search.value.trim().toLowerCase();
    const filtered = this.effects.filter((effect) =>
      matches(effect, name === 'sidebar' ? '' : query, surface.category.value, surface.character.value)
      && this.matchesModel(effect, surface.model.value),
    );
    surface.clear.style.display = surface.search.value ? 'block' : 'none';
    if (name === 'sidebar') {
      this.renderCharacterGroups(surface, filtered, query);
      return;
    }

    const lastPage = Math.max(0, Math.ceil(filtered.length / PAGE_SIZE) - 1);
    surface.page = Math.min(surface.page, lastPage);
    const start = surface.page * PAGE_SIZE;
    const batch = filtered.slice(start, start + PAGE_SIZE);
    surface.list.className = 'vfx-grid';
    surface.count.textContent = `${batch.length ? start + 1 : 0}–${start + batch.length} de ${filtered.length.toLocaleString('pt-BR')} efeitos`;
    surface.list.replaceChildren();
    const fragment = document.createDocumentFragment();
    for (const effect of batch) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'vfx-card';
      button.dataset.id = effect.id;
      button.classList.toggle('active', this.selectedEffect?.id === effect.id);
      button.setAttribute('aria-pressed', String(this.selectedEffect?.id === effect.id));
      const title = escapeHtml(effectDisplayName(effect));
      const preview = effect.thumb
        ? `<img src="${escapeHtml(effect.thumb)}" alt="Textura estática de ${title}" class="vfx-card-thumb" loading="lazy"><span class="vfx-tex-badge">Textura</span>`
        : '<span class="vfx-thumb-placeholder" aria-hidden="true">—</span>';

      const linked = this.linkedModels(effect);
      const isLoaded = Boolean(this.loadedModel && effect.modelIds.includes(this.loadedModel.id));
      let modelTag = '';
      if (isLoaded) {
        modelTag = '<span class="vfx-meta-tag vfx-loaded-tag" title="Vinculado ao modelo ativo"><i data-lucide="check"></i> Ativo</span>';
      } else if (linked.some((m) => this.isProp(m))) {
        modelTag = '<span class="vfx-meta-tag vfx-prop-tag" title="Vinculado a prop/arma"><i data-lucide="crosshair"></i> Prop</span>';
      } else if (linked.length > 0) {
        modelTag = '<span class="vfx-meta-tag vfx-model-tag" title="Vinculado a modelo 3D"><i data-lucide="box"></i> 3D</span>';
      }

      button.innerHTML = `<div class="vfx-card-thumb-wrap">${preview}</div><div class="vfx-card-info vfx-card-body"><span class="vfx-card-name">${title}</span><span class="vfx-card-sub">${escapeHtml(effect.path)}</span><span class="vfx-card-meta">${badge(effect)}${modelTag}<span class="vfx-meta-tag">${effect.textures.length} texturas</span></span></div>`;
      button.addEventListener('click', () => this.selectEffect(effect, name, { autoPlay: true, showDetail: true }));
      fragment.append(button);
    }
    surface.list.append(fragment);
    if (!batch.length) {
      surface.list.innerHTML = '<div class="vfx-empty-filter" style="text-align:center; padding:24px 8px; color:var(--muted);">Nenhum efeito corresponde aos filtros selecionados.</div>';
    }
    surface.pages.replaceChildren();
    surface.pages.hidden = lastPage === 0;
    for (const [label, delta] of [['Anterior', -1], ['Próximos 100', 1]]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'vfx-load-more-btn';
      button.textContent = label;
      button.disabled = delta < 0 ? surface.page === 0 : surface.page === lastPage;
      button.addEventListener('click', () => {
        this.remember(name);
        surface.page += delta;
        this.render(name);
        surface.list.scrollTop = 0;
        surface.list.querySelector('button')?.focus();
      });
      surface.pages.append(button);
    }
    this.renderNavigation(name);
    surface.state = this.captureState(name);
    this.refreshIcons();
  }

  renderCharacterGroups(surface, effects, query) {
    const groups = this.groupEffects(effects)
      .map((group) => {
        const groupText = `${group.label} ${group.character || ''} ${group.key}`.toLowerCase();
        const visibleEffects = !query || groupText.includes(query)
          ? group.effects
          : group.effects.filter((effect) => matches(effect, query, 'all', 'all'));
        return { ...group, effects: visibleEffects };
      })
      .filter((group) => group.effects.length > 0);

    const lastPage = Math.max(0, Math.ceil(groups.length / PAGE_SIZE) - 1);
    surface.page = Math.min(surface.page, lastPage);
    const start = surface.page * PAGE_SIZE;
    const batch = groups.slice(start, start + PAGE_SIZE);
    const animationCount = groups.reduce((total, group) => total + group.effects.length, 0);
    const characterCount = groups.filter((group) => group.character).length;
    surface.list.className = 'vfx-character-list';
    surface.count.textContent = groups.length
      ? `${characterCount.toLocaleString('pt-BR')} ${characterCount === 1 ? 'personagem' : 'personagens'} · ${animationCount.toLocaleString('pt-BR')} ${animationCount === 1 ? 'animação' : 'animações'}`
      : 'Nenhum personagem encontrado';
    surface.list.replaceChildren();

    if (!batch.length) {
      surface.list.innerHTML = '<div class="vfx-empty-filter">Nenhum personagem ou animação corresponde aos filtros selecionados.</div>';
    }

    const fragment = document.createDocumentFragment();
    for (const [index, group] of batch.entries()) {
      const expanded = this.expandedCharacters.has(group.key)
        || Boolean(query)
        || (Boolean(group.character) && surface.character.value === group.character)
        || this.effectGroupKey(this.selectedEffect) === group.key;
      const section = document.createElement('section');
      section.className = 'vfx-character-group';
      section.dataset.group = group.key;
      const hasActiveEffect = group.effects.some((effect) => effect.id === this.selectedEffect?.id);
      section.classList.toggle('has-active', hasActiveEffect);

      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'vfx-character-toggle';
      toggle.id = `vfx-${surface === this.surfaces.sidebar ? 'sidebar' : 'modal'}-character-${start + index}`;
      toggle.setAttribute('aria-expanded', String(expanded));
      toggle.setAttribute('aria-controls', `${toggle.id}-panel`);
      const words = group.label.split(/[\s-]+/).filter(Boolean);
      const initials = words.slice(0, 2).map((word) => word[0]).join('').toUpperCase() || 'VFX';
      toggle.innerHTML = `
        <span class="vfx-character-avatar" aria-hidden="true">${escapeHtml(initials)}</span>
        <span class="vfx-character-copy">
          <span class="vfx-character-name">${escapeHtml(group.label)}</span>
          <span class="vfx-character-meta">${group.effects.length} ${group.effects.length === 1 ? 'animação' : 'animações'}</span>
        </span>
        <i data-lucide="chevron-down" class="vfx-character-chevron" aria-hidden="true"></i>
      `;

      const panel = document.createElement('div');
      panel.className = 'vfx-animation-panel';
      panel.id = `${toggle.id}-panel`;
      panel.setAttribute('role', 'region');
      panel.setAttribute('aria-labelledby', toggle.id);
      panel.hidden = !expanded;
      if (expanded) this.populateAnimationPanel(panel, group.effects, surface === this.surfaces.sidebar ? 'sidebar' : 'modal');

      toggle.addEventListener('click', () => {
        const opening = toggle.getAttribute('aria-expanded') !== 'true';
        toggle.setAttribute('aria-expanded', String(opening));
        panel.hidden = !opening;
        if (opening) {
          this.expandedCharacters.add(group.key);
          this.populateAnimationPanel(panel, group.effects, surface === this.surfaces.sidebar ? 'sidebar' : 'modal');
          this.refreshIcons();
        } else {
          this.expandedCharacters.delete(group.key);
        }
      });

      section.append(toggle, panel);
      fragment.append(section);
    }
    surface.list.append(fragment);

    surface.pages.replaceChildren();
    surface.pages.hidden = lastPage === 0;
    for (const [label, delta] of [['Anterior', -1], ['Próxima página', 1]]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'vfx-load-more-btn';
      button.textContent = label;
      button.disabled = delta < 0 ? surface.page === 0 : surface.page === lastPage;
      button.addEventListener('click', () => {
        this.remember('sidebar');
        surface.page += delta;
        this.render('sidebar');
        surface.list.parentElement.scrollTop = 0;
        surface.list.querySelector('.vfx-character-toggle')?.focus();
      });
      surface.pages.append(button);
    }
    this.renderNavigation('sidebar');
    surface.state = this.captureState('sidebar');
    this.refreshIcons();
  }

  populateAnimationPanel(panel, effects, name) {
    if (panel.dataset.loaded === 'true') return;
    panel.replaceChildren();
    panel.dataset.loaded = 'true';
    for (const effect of effects) {
      const row = document.createElement('div');
      row.className = 'vfx-animation-row';
      row.classList.toggle('active', effect.id === this.selectedEffect?.id);

      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'vfx-animation-item';
      button.dataset.id = effect.id;
      button.classList.toggle('active', effect.id === this.selectedEffect?.id);
      button.setAttribute('aria-pressed', String(effect.id === this.selectedEffect?.id));
      const title = effectDisplayName(effect);
      const duration = effectDurationLabel(effect);
      const rowPlayable = effect.status !== 'metadata-only' && effect.status !== 'error';
      const rowAction = rowPlayable ? `Reproduzir ${title} em loop` : `Inspecionar ${title} (metadados, sem reprodução)`;
      button.title = rowAction;
      button.setAttribute('aria-label', rowAction);
      button.innerHTML = `
        <span class="vfx-status-dot ${effect.status}" aria-hidden="true"></span>
        <span class="vfx-animation-copy">
          <span class="vfx-animation-name">${escapeHtml(title)}</span>
          ${duration ? `<span class="vfx-animation-duration">${escapeHtml(duration)}</span>` : ''}
        </span>
        <i data-lucide="${rowPlayable ? 'play' : 'file-search'}" class="vfx-animation-active-icon" aria-hidden="true"></i>
      `;
      button.addEventListener('click', () => this.selectEffect(effect, name, { autoPlay: true, showDetail: false }));

      const detailsButton = document.createElement('button');
      detailsButton.type = 'button';
      detailsButton.className = 'vfx-animation-details';
      detailsButton.dataset.detailId = effect.id;
      detailsButton.title = `Ver detalhes de ${title}`;
      detailsButton.setAttribute('aria-label', `Ver detalhes de ${title}`);
      detailsButton.innerHTML = '<i data-lucide="info"></i>';
      detailsButton.addEventListener('click', () => this.selectEffect(effect, name, { autoPlay: false, showDetail: true }));

      row.append(button, detailsButton);
      panel.append(row);
    }
  }

  selectEffect(effect, name = null, { autoPlay = false, showDetail = Boolean(name) } = {}) {
    const groupKey = this.effectGroupKey(effect);
    const wasExpanded = this.expandedCharacters.has(groupKey);
    this.expandedCharacters.add(groupKey);
    if (name) {
      if (showDetail) this.remember(name);
      this.surfaces[name].showDetail = showDetail;
      if (!showDetail) this.surfaces[name].detail.hidden = true;
      this.surfaces[name].list.closest?.('.vfx-catalog')?.classList.toggle('showing-detail', showDetail);
    }
    this.selectedEffect = effect;
    if (name !== 'sidebar' || !wasExpanded) this.render('sidebar');
    this.applySelectionHighlight(effect);
    this.syncPlaybackControls();
    const token = ++this.selectionToken;
    this.resolveSelection(effect, { token, autoLoad: true }).then(() => {
      if (token !== this.selectionToken) return;
      if (autoPlay && this.selectedEffect?.id === effect?.id) {
        this.runtime.setLoop(true);
        this.runtime.replay();
      }
      this.syncPlaybackControls();
      if (name && showDetail) {
        this.renderNavigation(name);
        this.focusSurface(name);
      }
    });
  }

  applySelectionHighlight(effect) {
    for (const surface of Object.values(this.surfaces)) {
      for (const button of surface.list.querySelectorAll('button[data-id]')) {
        const active = button.dataset.id === effect?.id;
        button.classList.toggle('active', active);
        button.setAttribute('aria-pressed', String(active));
        button.closest('.vfx-animation-row')?.classList.toggle('active', active);
      }
      for (const group of surface.list.querySelectorAll('.vfx-character-group')) {
        group.classList.toggle('has-active', Boolean(group.querySelector('.vfx-animation-item.active')));
      }
    }
  }

  async resolveSelection(effect, { token = this.selectionToken, autoLoad = false } = {}) {
    if (!effect) {
      this.binding = null;
      this.pendingBinding = null;
      this.runtime.setEffect(null);
      this.renderDetails();
      return;
    }

    await this.loadActionMap();
    if (token !== this.selectionToken) return;

    let plan = this.decoratePlan(this.planFor(effect));
    if (autoLoad && plan.requiresModelLoad && plan.targetModel) {
      this.loadingModel = true;
      try {
        await this.loadModel(plan.targetModel);
      } catch (error) {
        console.error('[VFX] Falha ao carregar o personagem vinculado ao efeito:', error);
      } finally {
        this.loadingModel = false;
      }
      if (token !== this.selectionToken) return;
      if (!this.loadedModel) this.loadedModel = plan.targetModel;
      plan = this.decoratePlan(this.planFor(effect));
    }

    this.binding = plan;
    this.pendingBinding = { effect, plan };
    // A plan that still needs its owning model is not rendered on the wrong
    // character, even if the automatic load failed.
    const playable = Boolean(effect.definition?.primitives?.length)
      && !plan.suspended
      && !plan.requiresModelLoad;
    this.runtime.setEffect(playable ? effect : null, { binding: plan });
    if (plan.suspended) this.runtime.suspensionReason = this.suspensionText(plan);
    if (playable && plan.compatible && plan.clip) this.applyBindingAnimation(plan);
    this.renderDetails();
  }

  suspensionText(plan) {
    const owner = plan.effectCharacter || plan.actor || 'outro personagem';
    return `Efeito pertence a ${owner} e não há modelo representativo disponível para carregá-lo.`;
  }

  applyBindingAnimation(plan) {
    if (!plan?.compatible || !plan.clip) return false;
    const clips = this.getAnimClips?.() || this.animClips || {};
    if (!clips[plan.clip]) return false;
    if (typeof this.getAnimPlaying === 'function' && !this.getAnimPlaying()) {
      this.setAnimPlaying?.(true);
    }
    const applied = this.applyAnimation(plan.clip);
    if (!applied) return false;
    const action = this.getCurrentAction?.();
    if (action) {
      // Seek just before the authentic trigger so the effect is reviewable
      // immediately while the clip still supplies the correct wind-up.
      const lead = plan.triggerTime > 0 ? Math.min(0.25, plan.triggerTime) : 0;
      const target = Math.max(0, plan.triggerTime - lead);
      try {
        action.time = Math.min(target, Math.max(0, action.getClip().duration - 0.01));
        action.paused = false;
      } catch {
        // Mock/partial actions in self-check have no writable time.
      }
    }
    if (this.runtime) {
      this.runtime.lastSyncLocal = null;
      this.runtime.lastSyncTime = null;
      this.runtime.waitingForTrigger = plan.triggerTime > 0;
    }
    this.activeClip = plan.clip;
    return true;
  }

  onAnimationsChange(clips) {
    this.animClips = clips || {};
    this.animationsReady = true;
    const pending = this.pendingBinding;
    if (!pending || pending.effect?.id !== this.selectedEffect?.id) {
      this.renderDetails();
      return;
    }
    const plan = this.decoratePlan(pending.plan);
    if (!plan.suspended && !plan.requiresModelLoad && plan.compatible && plan.clip && plan.clipAvailable) {
      this.applyBindingAnimation(plan);
    }
    this.renderDetails();
  }

  renderBindingMarkup(effect) {
    const plan = this.binding;
    if (!plan || plan.effectId !== effect.id) return '';
    if (!effect.definition?.primitives?.length) return '';
    const rows = [];
    if (plan.clip) {
      rows.push(`<div class="vfx-action-row"><span class="vfx-action-label">Animação</span><strong class="vfx-action-value">${escapeHtml(plan.clip)}</strong>${plan.animEnum ? `<span class="vfx-action-enum">${escapeHtml(plan.animEnum)}</span>` : ''}</div>`);
    }
    if (plan.time !== null) {
      rows.push(`<div class="vfx-action-row"><span class="vfx-action-label">Gatilho</span><strong class="vfx-action-value">${plan.time < 0 ? 'contínuo (persistente)' : `${plan.time.toFixed(3)}s`}</strong></div>`);
    }
    if (plan.actor) {
      const actorLoaded = plan.loadedCharacter && plan.loadedCharacter === plan.actor
        ? '<span class="vfx-linked-status-badge">✓ Ator carregado</span>' : '';
      rows.push(`<div class="vfx-action-row"><span class="vfx-action-label">Ator</span><strong class="vfx-action-value">${escapeHtml(plan.actor)}</strong>${actorLoaded}</div>`);
    }
    if (plan.targetCharacter && plan.targetCharacter !== plan.actor) {
      const ownerLoaded = plan.compatible && plan.loadedCharacter === plan.targetCharacter
        ? '<span class="vfx-linked-status-badge">✓ Carregado</span>' : '';
      rows.push(`<div class="vfx-action-row"><span class="vfx-action-label">Personagem</span><strong class="vfx-action-value">${escapeHtml(plan.targetCharacter)}</strong>${ownerLoaded}</div>`);
    }
    if (plan.anchorMode === 'bone') {
      const bone = this.runtime?.attachmentBoneName || plan.bone || '';
      rows.push(`<div class="vfx-action-row"><span class="vfx-action-label">Osso</span><strong class="vfx-action-value">${escapeHtml(bone)}</strong>${plan.bolt ? `<span class="vfx-action-enum">${escapeHtml(plan.bolt)}</span>` : ''}</div>`);
    } else if (plan.anchorMode === 'origin') {
      const originLabel = plan.recipient === 'projectile'
        ? 'Projétil (origem)'
        : plan.recipient === 'target'
          ? 'Alvo (origem)'
          : plan.recipient === 'world'
            ? 'Cenário (origem)'
            : 'Origem do cenário';
      rows.push(`<div class="vfx-action-row"><span class="vfx-action-label">Ancoragem</span><strong class="vfx-action-value">${originLabel}</strong></div>`);
    } else if (plan.anchorMode === 'model') {
      rows.push('<div class="vfx-action-row"><span class="vfx-action-label">Ancoragem</span><strong class="vfx-action-value">Raiz do modelo</strong></div>');
    }

    const notes = [];
    if (this.runtime?.boneMissing) {
      notes.push(`O osso ${this.runtime.boneMissing} não existe neste rig; usando ${this.runtime.attachmentBoneName}.`);
    }
    if (plan.suspended) notes.push(this.suspensionText(plan));
    else if (plan.requiresModelLoad && plan.targetCharacter) {
      notes.push(`Efeito vinculado a ${plan.targetCharacter}; carregue o modelo correspondente para reproduzi-lo.`);
    } else if (plan.hasAction && plan.actor && plan.targetCharacter && plan.actor !== plan.targetCharacter) {
      notes.push(`Executado por ${plan.actor}, um dos atores autênticos deste efeito.`);
    } else if (!plan.hasAction && plan.anchorMode === 'origin') {
      notes.push('Efeito sem vínculo autêntico com o modelo carregado; exibido na origem.');
    } else if (!plan.compatible && plan.hasAction && plan.anchorMode === 'origin' && !plan.scenery && plan.recipient === 'caster') {
      notes.push('O modelo carregado não executa esta ação; efeito exibido na origem.');
    }
    if (!plan.suspended && plan.hasAction) {
      if (!plan.clip) notes.push('A ação autêntica não possui clipe de animação disponível.');
      else if (plan.clipAvailable === false) {
        notes.push(`O clipe ${plan.clip} não existe neste modelo; o efeito é reproduzido em linha do tempo própria.`);
      }
    }
    if (!rows.length && !notes.length) return '';

    return `
      <div class="vfx-char-action-box vfx-action-box">
        <h4 class="vfx-char-action-title"><i data-lucide="clapperboard"></i><span>Ação Autêntica</span></h4>
        ${rows.join('')}
        ${notes.map((note) => `<p class="vfx-char-note">${escapeHtml(note)}</p>`).join('')}
      </div>
    `;
  }

  closeDetail(name) {
    this.remember(name);
    const surface = this.surfaces[name];
    surface.showDetail = false;
    this.render(name);
    this.renderDetails();
    this.focusSurface(name);
  }

  syncPlaybackControls() {
    const selected = this.selectedEffect;
    const playable = Boolean(selected && this.runtime.activeEffect?.id === selected.id && this.runtime.runners.length > 0);
    const signature = [
      selected?.id || '',
      this.runtime.activeEffect?.id || '',
      this.runtime.runners.length,
      this.runtime.isPlaying,
      this.runtime.isLooping,
      this.runtime.isReversed,
      this.loadingModel,
    ].join('|');
    if (signature === this.playbackStateSignature) return;
    this.playbackStateSignature = signature;

    const status = this.loadingModel
      ? 'Carregando personagem…'
      : selected
        ? playable
          ? `${effectDisplayName(selected)} · ${this.runtime.isPlaying ? 'reproduzindo' : 'pausado'}${this.runtime.isReversed ? ' · reverso' : ''}`
          : `${effectDisplayName(selected)} · ${selected.status === 'metadata-only' ? 'metadados apenas, sem reprodução' : 'reprodução suspensa'}`
        : 'Selecione uma animação';

    for (const surface of Object.values(this.surfaces)) {
      const bar = surface.playback;
      if (!bar) continue;
      const nowPlaying = bar.querySelector('[data-vfx-now-playing]');
      if (nowPlaying) {
        nowPlaying.textContent = status;
        nowPlaying.title = status;
      }
      bar.classList.toggle('is-playing', this.runtime.isPlaying);
      bar.classList.toggle('is-reversed', this.runtime.isReversed);
      for (const button of bar.querySelectorAll('[data-vfx-action]')) {
        const action = button.dataset.vfxAction;
        if (action === 'play') {
          button.disabled = !playable;
          button.classList.remove('active');
          button.removeAttribute('aria-pressed');
        } else if (action === 'pause') {
          button.disabled = !this.runtime.isPlaying;
          button.classList.toggle('active', this.runtime.isPlaying);
          button.removeAttribute('aria-pressed');
        } else if (action === 'reverse') {
          button.disabled = !playable;
          button.classList.toggle('active', this.runtime.isReversed);
          button.setAttribute('aria-pressed', String(this.runtime.isReversed));
        } else if (action === 'loop') {
          button.disabled = !playable;
          button.classList.toggle('active', this.runtime.isLooping);
          button.setAttribute('aria-pressed', String(this.runtime.isLooping));
        }
      }
    }
  }

  renderDetails() {
    const effect = this.selectedEffect;
    for (const [name, surface] of Object.entries(this.surfaces)) {
      surface.detail.hidden = name === 'sidebar' && (!effect || !surface.showDetail);
      if (name === 'sidebar') {
        surface.list.closest?.('.vfx-catalog')?.classList.toggle('showing-detail', !surface.detail.hidden);
      }
      if (!effect) {
        surface.detail.innerHTML = '<div class="vfx-empty">Selecione um efeito para ver os detalhes.</div>';
        continue;
      }
      const title = escapeHtml(effect.name.replace(/_/g, ' '));
      const prims = effect.definition?.primitives || [];
      const hasPrimitives = prims.length > 0;
      const tmpl = effect.definition?.templates?.[0];
      const dur = this.runtime.playDuration || tmpl?.loopTime || 1.0;

      let statusMarkup = '';
      if (hasPrimitives) {
        statusMarkup = `
          <div class="vfx-player-box">
            <div class="vfx-decoded-banner">
              <i data-lucide="sparkles"></i>
              <span><strong>Emissor WebGL Ativo</strong> · ${prims.length} primitivas · ${dur.toFixed(1)}s</span>
            </div>
            <div class="vfx-player-toolbar">
              <button type="button" class="vfx-player-btn vfx-btn-replay" title="Reiniciar do início" aria-label="Reiniciar reprodução">
                <i data-lucide="rotate-ccw"></i>
                <span>Reiniciar</span>
              </button>
              <button type="button" class="vfx-player-btn vfx-btn-sync ${this.runtime.syncAnimation ? 'active' : ''}" title="Sincronizar com animação do modelo" aria-pressed="${String(this.runtime.syncAnimation)}">
                <i data-lucide="clapperboard"></i>
                <span>Sync Anim</span>
              </button>
              <button type="button" class="vfx-player-btn vfx-btn-audio ${this.runtime.audioEnabled ? 'active' : ''}" title="Alternar áudio FMOD" aria-pressed="${String(this.runtime.audioEnabled)}">
                <i data-lucide="${this.runtime.audioEnabled ? 'volume-2' : 'volume-x'}"></i>
                <span>Áudio</span>
              </button>
              <select class="vfx-player-speed" title="Velocidade de reprodução" aria-label="Velocidade de reprodução">
                <option value="1" ${this.runtime.speed === 1.0 ? 'selected' : ''}>1.0x</option>
                <option value="0.5" ${this.runtime.speed === 0.5 ? 'selected' : ''}>0.5x</option>
                <option value="0.25" ${this.runtime.speed === 0.25 ? 'selected' : ''}>0.25x</option>
              </select>
            </div>
            <div class="vfx-attachment-info">
              <i data-lucide="crosshair"></i>
              <span>Ancoragem: <strong>${escapeHtml(this.runtime.attachmentSlot)}</strong> ${this.runtime.attachmentBoneName ? `(${escapeHtml(this.runtime.attachmentBoneName)})` : ''}</span>
            </div>
          </div>
        `;
      } else {
        statusMarkup = `<p class="vfx-unavail-banner"><i data-lucide="alert-circle"></i> ${PLAYBACK_NOTICE}</p>`;
      }

      surface.detail.innerHTML = `
        <div class="vfx-detail-header-row">
          <button type="button" class="vfx-back-btn" title="Voltar para a lista de efeitos" aria-label="Voltar para a lista">
            <i data-lucide="arrow-left"></i><span>Voltar para lista</span>
          </button>
        </div>
        <h3 class="vfx-selection-title" tabindex="-1">${title}</h3>
        <div class="effect-path">${escapeHtml(effect.path)}</div>
        <div class="vfx-selection-meta-row">
          ${badge(effect)}
          <span class="vfx-meta-tag">${escapeHtml(effect.category)}</span>
          ${hasPrimitives ? `<span class="vfx-meta-tag">${prims.length} prims</span>` : ''}
        </div>
        ${statusMarkup}
        ${this.renderBindingMarkup(effect)}
      `;

      // Back button listener in detail view
      const backBtn = surface.detail.querySelector('.vfx-back-btn');
      backBtn?.addEventListener('click', () => {
        if (surface.history.length) this.goBack(name);
        else this.closeDetail(name);
      });

      // Secondary playback controls; the primary transport lives below the filters.
      if (hasPrimitives) {
        const replayBtn = surface.detail.querySelector('.vfx-btn-replay');
        const syncBtn = surface.detail.querySelector('.vfx-btn-sync');
        const audioBtn = surface.detail.querySelector('.vfx-btn-audio');
        const speedSel = surface.detail.querySelector('.vfx-player-speed');

        replayBtn?.addEventListener('click', () => {
          this.runtime.replay();
          this.syncPlaybackControls();
          this.refreshIcons();
        });

        syncBtn?.addEventListener('click', () => {
          this.runtime.syncAnimation = !this.runtime.syncAnimation;
          syncBtn.classList.toggle('active', this.runtime.syncAnimation);
          syncBtn.setAttribute('aria-pressed', String(this.runtime.syncAnimation));
        });

        audioBtn?.addEventListener('click', () => {
          this.runtime.audioEnabled = !this.runtime.audioEnabled;
          audioBtn.classList.toggle('active', this.runtime.audioEnabled);
          audioBtn.setAttribute('aria-pressed', String(this.runtime.audioEnabled));
          audioBtn.innerHTML = `<i data-lucide="${this.runtime.audioEnabled ? 'volume-2' : 'volume-x'}"></i><span>Áudio</span>`;
          this.refreshIcons();
        });

        speedSel?.addEventListener('change', (e) => {
          this.runtime.setSpeed(e.target.value);
        });
      }

      // Models and Props Association section
      const linked = this.linkedModels(effect);
      const assocBox = document.createElement('div');
      assocBox.className = 'vfx-char-action-box';

      const assocTitle = document.createElement('h4');
      assocTitle.className = 'vfx-char-action-title';
      assocTitle.innerHTML = `<i data-lucide="layers"></i><span>Vínculos de Modelo & Props (${linked.length})</span>`;
      assocBox.append(assocTitle);

      if (effect.character) {
        const charNote = document.createElement('p');
        charNote.className = 'vfx-char-note';
        charNote.textContent = `Personagem: ${effect.character}`;
        assocBox.append(charNote);
      }

      if (linked.length > 0) {
        const modelList = document.createElement('div');
        modelList.className = 'vfx-linked-models-list';

        for (const model of linked) {
          const isProp = this.isProp(model);
          const isCurrent = this.loadedModel?.id === model.id;
          const row = document.createElement('div');
          row.className = `vfx-linked-model-row ${isCurrent ? 'is-loaded' : ''}`;

          const info = document.createElement('div');
          info.className = 'vfx-linked-model-info';
          info.innerHTML = `
            <span class="vfx-linked-model-name">${escapeHtml(model.name)}</span>
            <span class="vfx-linked-model-sub">${isProp ? 'Prop / Arma' : 'Personagem'} · ${escapeHtml(model.id)}</span>
            ${isCurrent ? '<span class="vfx-linked-status-badge">✓ Carregado no visualizador</span>' : ''}
          `;
          row.append(info);

          const actions = document.createElement('div');
          actions.className = 'vfx-linked-model-actions';

          const loadBtn = document.createElement('button');
          loadBtn.type = 'button';
          loadBtn.className = `vfx-char-btn ${isCurrent ? 'loaded' : ''}`;
          loadBtn.innerHTML = isCurrent
            ? '<i data-lucide="check"></i><span>Modelo ativo</span>'
            : `<i data-lucide="download"></i><span>Carregar ${escapeHtml(model.name)}</span>`;
          loadBtn.disabled = isCurrent || this.loadingModel;
          loadBtn.addEventListener('click', async () => {
            if (this.loadingModel || isCurrent) return;
            this.loadingModel = true;
            loadBtn.disabled = true;
            loadBtn.textContent = `Carregando ${model.name}…`;
            try {
              await this.loadModel(model);
              this.loadedModel = model;
              const token = ++this.selectionToken;
              await this.resolveSelection(effect, { token, autoLoad: false });
              this.populateModelFilters();
              this.render('sidebar');
              this.render('modal');
            } catch (err) {
              console.error('[VFX] Falha ao carregar modelo:', err);
              loadBtn.classList.add('error');
              loadBtn.textContent = 'Falha ao carregar. Tentar novamente';
              loadBtn.disabled = false;
            } finally {
              this.loadingModel = false;
            }
          });
          actions.append(loadBtn);

          const filterBtn = document.createElement('button');
          filterBtn.type = 'button';
          filterBtn.className = 'vfx-filter-link-btn';
          filterBtn.title = 'Filtrar catálogo pelos efeitos deste modelo';
          filterBtn.setAttribute('aria-label', `Filtrar efeitos por ${model.name}`);
          filterBtn.innerHTML = '<i data-lucide="filter"></i><span>Filtrar</span>';
          filterBtn.addEventListener('click', () => {
            this.remember(name);
            surface.model.value = model.id;
            surface.page = 0;
            this.render(name);
            this.renderDetails();
          });
          actions.append(filterBtn);

          row.append(actions);
          modelList.append(row);
        }
        assocBox.append(modelList);
      } else {
        const emptyNote = document.createElement('p');
        emptyNote.className = 'vfx-char-unavail-note';
        emptyNote.innerHTML = '<i data-lucide="info"></i><span>Nenhum modelo 3D correspondente vinculado a este efeito.</span>';
        assocBox.append(emptyNote);
      }
      surface.detail.append(assocBox);

      // Authentic static texture preview
      if (effect.thumb) {
        const preview = document.createElement('figure');
        preview.className = 'vfx-preview';
        preview.innerHTML = `<img src="${escapeHtml(effect.thumb)}" alt="Textura estática de ${title}"><figcaption>Textura autêntica de VFX (${effect.textures.length} no arquivo)</figcaption>`;
        surface.detail.append(preview);
      }

      // Textures list
      if (effect.textures.length > 0) {
        const texHeader = document.createElement('h4');
        texHeader.className = 'vfx-section-header';
        texHeader.textContent = `Texturas do Efeito (${effect.textures.length})`;
        const textures = document.createElement('ul');
        textures.className = 'vfx-tex-list';
        for (const texture of effect.textures) {
          const item = document.createElement('li');
          item.textContent = texture;
          textures.append(item);
        }
        surface.detail.append(texHeader, textures);
      }

      // Raw decompiled definition inspector
      for (const [label, value] of [['Definição Descompilada', effect.definition], ['Não suportado', effect.unsupported]]) {
        if (!value || (Array.isArray(value) && !value.length)) continue;
        const details = document.createElement('details');
        const summary = document.createElement('summary');
        summary.textContent = label;
        const pre = document.createElement('pre');
        pre.textContent = JSON.stringify(value, null, 2);
        details.append(summary, pre);
        surface.detail.append(details);
      }

      // Close button in sidebar
      if (name === 'sidebar') {
        const close = document.createElement('button');
        close.type = 'button';
        close.className = 'vfx-load-more-btn';
        close.textContent = 'Voltar para lista';
        close.addEventListener('click', () => {
          if (surface.history.length) this.goBack(name);
          else this.closeDetail(name);
        });
        surface.detail.append(close);
      }
    }
    this.syncPlaybackControls();
    this.refreshIcons();
  }

  async openGalleryModal() {
    this.openModal(this.modal, this.surfaces.modal.search);
    if (this.loading) await this.loading;
    else if (!this.hasLoaded) await this.loadCatalog();
    if (!this.hasLoaded) return;
    this.render('modal');
    this.renderDetails();
  }

  activate() {
    if (!this.hasLoaded) this.loadCatalog();
    this.surfaces.sidebar.search.focus();
  }

  /**
   * Carrega o catálogo em segundo plano (sem focar nem trocar de aba) para o
   * contador da navegação mostrar o total antes do primeiro clique.
   */
  preload() {
    if (!this.hasLoaded) this.loadCatalog().then(() => this.refreshIcons()).catch(() => {});
  }

  update(delta) {
    this.runtime.update(delta);
    this.syncPlaybackControls();
  }

  restoreCamera() {
    this.runtime.restoreCamera();
  }

  onModelChange(model) {
    const modelKey = model?.uuid || null;
    if (modelKey !== this.lastLoadedModelKey) {
      // A new GLTF is loading: its animation set is not available yet, so the
      // runtime must wait for the authentic clip instead of free-running. A
      // rig without a mixer has no clips at all, which is also a known state.
      this.lastLoadedModelKey = modelKey;
      this.animationsReady = model ? !this.getMixer?.() : false;
      this.animClips = {};
    }
    this.runtime.onModelChange(model);
    const entry = model?.userData?.catalogEntry || model?.userData?.entry
      || this.models.find((m) => m.id === model?.userData?.id || m.id === model?.name);
    this.loadedModel = entry || null;
    this.populateModelFilters();
    for (const surface of Object.values(this.surfaces)) {
      if (surface?.model?.value === 'loaded') {
        surface.page = 0;
        this.render('sidebar');
        this.render('modal');
      }
    }
    // Auto-loads triggered by resolveSelection must not re-enter; the awaiting
    // call recomputes the plan with the freshly loaded model.
    if (this.selectedEffect && !this.loadingModel) {
      const token = ++this.selectionToken;
      this.resolveSelection(this.selectedEffect, { token, autoLoad: false });
    } else {
      this.renderDetails();
    }
  }
}

export function initVfxCatalog(options) {
  const controller = new VfxCatalogController(options);
  controller.init();
  return controller;
}

// Run: node --input-type=module -e "import('./src/vfx.js').then(m => m.selfCheckVfxCatalog())"
export function selfCheckVfxCatalog() {
  const check = (condition, message) => { if (!condition) throw new Error(message); };

  // 1. Normalization & safety
  const fallback = normalizeEffect({ path: 'char/spiderman/web.igz', modelId: 'spiderman', textures: ['web.tga'], definition: {} });
  check(fallback.modelIds.length === 0, 'Must not infer modelIds from character, path or modelId');
  check(fallback.status === 'metadata-only', 'Definition alone must not imply decoded status');
  const explicit = normalizeEffect({ id: 'web', character: 'spiderman', category: 'char', modelIds: ['spiderman', null], status: 'decoded', unsupported: [] });
  check(explicit.modelIds.length === 1 && explicit.status === 'decoded', 'Explicit contract fields must survive normalization');
  check(!normalizeEffect(null) && !normalizeEffect({}), 'Malformed entries must be ignored');
  check(!textureUrl('javascript:alert(1)') && !textureUrl('assets/vfx/../secret.png') && !textureUrl('//example.com/a.png'), 'Unsafe previews must be rejected');
  check(textureUrl('assets/vfx/thumbs/web.png') !== null, 'Local previews must work');
  check(matches(fallback, 'web.tga', 'char', 'spiderman') && !matches(fallback, '', 'other', 'all'), 'Search and filters must combine');
  const effects = Array.from({ length: 5333 }, (_, id) => id);
  check(effects.slice(0, PAGE_SIZE).length === 100 && effects.slice(5300, 5400).length === 33, 'Pages must stay bounded');
  check(escapeHtml('<img onerror="x">').includes('&lt;'), 'Metadata must be escaped');

  // 2. Color parsing and interpolation
  const colWhite = parseHexColor('0x00ffffff');
  check(colWhite.r === 1 && colWhite.g === 1 && colWhite.b === 1 && colWhite.a === 1, 'White 0x00ffffff must parse to 1,1,1,1');
  const colRed = parseHexColor('0x00ff0000');
  check(colRed.r === 1 && colRed.g === 0 && colRed.b === 0, 'Red must parse correctly');
  const colAlpha = parseHexColor('0x7f00ff00');
  check(Math.abs(colAlpha.a - 0.5) < 0.05, 'Alpha channel 0x7f must parse to ~0.5');

  const rampMid = evaluateColorRamp({ start1: '0x00ff0000', mid1: '0x0000ff00', end1: '0x000000ff' }, 0.5);
  check(rampMid.r < 0.1 && rampMid.g > 0.9 && rampMid.a > 0.9, 'Color ramp midpoint must evaluate to mid color');
  const rampEnd = evaluateColorRamp({ start1: '0x00ffffff', mid1: '0x00ffffff', end1: '0x00ffffff' }, 1.0);
  check(rampEnd.a > 0.99, 'Colour ramp must not fade the authored alpha at the end of life');
  check(resolveBoltCandidates('EBOLT_RHANDATTACH')[0] === 'Bip01 R HandAttach', 'EBOLT_RHANDATTACH must prefer the attach bone');
  check(resolveBoltCandidates('EBOLT_ORIGIN').length === 0, 'EBOLT_ORIGIN must resolve to no bone');

  // 3. Bone attachment resolution
  const leftHandTarget = resolveAttachmentTarget('char/bphero/bphero_melee_lhand', ['clawl']);
  check(leftHandTarget.boneName === 'Bip01 L Hand', 'Left hand effect must resolve to Bip01 L Hand');
  const rightHandTarget = resolveAttachmentTarget('char/spiderman/spiderman_webzip_impact');
  check(rightHandTarget.boneName === 'Bip01 R Hand', 'Webzip effect must resolve to Bip01 R Hand');
  const chestTarget = resolveAttachmentTarget('char/ironman/ironman_uniblast_shoot');
  check(chestTarget.boneName === 'Bip01 Spine2', 'Uniblast effect must resolve to Bip01 Spine2');
  const groundTarget = resolveAttachmentTarget('char/hulk/hulk_ground_smash');
  check(groundTarget.isGround === true && groundTarget.boneName === null, 'Ground smash effect must resolve to ground');

  // 4. Runtime instantiation
  const runtime = new VfxRuntime();
  check(runtime.speed === 1.0 && runtime.isPlaying === false, 'Runtime must initialize stopped at speed 1.0');
  runtime.setEffect({
    id: 'test_fx',
    definition: {
      templates: [{ loopTime: 2.0, persistLoop: 1 }],
      primitives: [{ type: 3, typeName: 'FXPRIM_TYPE_SPRITE', delay: 0.0, life: 1.5, radius: 0.5 }],
    },
  });
  check(runtime.loopTime === 2.0 && runtime.isLooping === true, 'Runtime loopTime must be 2.0 and loop true');
  check(runtime.playDuration === 2.0, 'playDuration must equal loopTime when primitives are shorter');

  // 4a. The template cycle must never truncate a primitive that outlives it
  // (the common case: a rigid body triggered 1 s into a 1 s ram attack that
  // stays for 16 s). 80.6% of the catalog is in this shape.
  const longRuntime = new VfxRuntime();
  longRuntime.setEffect({
    id: 'test_long_fx',
    definition: {
      templates: [{ loopTime: 1.0, persistLoop: 0 }],
      primitives: [
        { type: 3, typeName: 'FXPRIM_TYPE_SPRITE', delay: 0.0, life: 0.5 },
        { type: 12, typeName: 'FXPRIM_TYPE_MODEL', delay: 1.008, life: 16 },
      ],
    },
  });
  check(longRuntime.loopTime === 1.0, 'Template loopTime must be preserved');
  check(Math.abs(longRuntime.duration - 17.008) < 1e-9, 'duration must use the longest primitive delay + life');
  check(Math.abs(longRuntime.playDuration - 17.008) < 1e-9, 'playDuration must extend past loopTime');
  longRuntime.setEffect(null);
  check(longRuntime.duration === 0 && longRuntime.playDuration === longRuntime.loopTime, 'Clearing the effect must clear duration');

  // 4b. World-scale normalization: rqSize is authored in rig-local units, so
  // it must be multiplied by the GLB's measured scale instead of being used
  // as metres directly.
  check(runtime.worldScale === WORLD_UNIT_METERS, 'Runtime must default to the inch->metre scale without a model');
  const scaleModel = {
    traverse(cb) {
      cb({ isSkinnedMesh: true, name: 'rig_mesh', getWorldScale(v) { return v.set(0.0283, 0.0283, 0.0283); } });
    },
  };
  const scaleThree = { Vector3: class { constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; } set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } } };
  const scaleRuntime = new VfxRuntime({ THREE: scaleThree, getModel: () => scaleModel });
  check(Math.abs(scaleRuntime.measureWorldScale() - 0.0283) < 1e-9, 'Runtime must measure the rig world scale');
  const scaleProbe = Object.create(VfxPrimitiveRunner.prototype);
  scaleProbe.runtime = scaleRuntime;
  scaleProbe.primitive = { rqSize: [0, 0, 40, -10000, 10000] };
  check(Math.abs(scaleProbe._curveSize(0.5) - 40 * 0.0283) < 1e-9, 'rqSize must be scaled by the measured rig scale');
  scaleProbe.primitive = {};
  check(Math.abs(scaleProbe._fallbackSize() - DEFAULT_PRIMITIVE_SIZE_IN * 0.0283) < 1e-9, 'Fallback size must be scaled by the measured rig scale');

  // A MODEL's rqSize is a dimensionless multiplier of the exported GLB size,
  // not a rig-local measurement, so it must not be multiplied by worldScale.
  const modelProbe = Object.create(VfxPrimitiveRunner.prototype);
  modelProbe.runtime = scaleRuntime;
  modelProbe.primitive = {
    typeName: 'FXPRIM_TYPE_MODEL',
    rqSize: [0, 0, 1, -1000, 1000],
    rqAlpha: [0, 0, 1, -10000, 10000],
    colors: {},
  };
  modelProbe.delay = 0;
  modelProbe.life = 1;
  modelProbe.mesh = {
    scale: { set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
    traverse() {},
  };
  modelProbe.update(0.5, 0.016);
  check(Math.abs(modelProbe.mesh.scale.x - 1) < 1e-9, 'MODEL rqSize must stay a dimensionless multiplier');
  check(Math.abs(new VfxRuntime({ THREE: scaleThree }).measureWorldScale() - WORLD_UNIT_METERS) < 1e-12, 'Missing model must restore the default scale');
  let loopResets = 0;
  const loopRuntime = new VfxRuntime({ THREE: scaleThree });
  loopRuntime.runners = [{ reset() { loopResets += 1; } }];
  loopRuntime.loopTime = 1;
  loopRuntime.elapsed = 1;
  loopRuntime.isPlaying = false;
  loopRuntime.setLoop(true);
  check(loopRuntime.isPlaying === true && loopRuntime.elapsed === 0 && loopResets === 1, 'Enabling loop on a finished one-shot must restart it');
  loopRuntime.setLoop(false);
  check(loopRuntime.isLooping === false, 'Loop must be disableable');

  // 4c. Loop wraps must not wipe a trail's ribbon: its 1 s life outlives the
  // 0.3 s loopTime, so resetting the points each cycle keeps it invisible.
  const trailCycle = { trail: { points: [1, 2, 3] }, calls: 0, reset() { this.calls += 1; } };
  VfxPrimitiveRunner.prototype.resetCycle.call(trailCycle);
  check(trailCycle.calls === 0 && trailCycle.trail.points.length === 3, 'resetCycle() must preserve trail points');
  const plainCycle = { trail: null, calls: 0, reset() { this.calls += 1; } };
  VfxPrimitiveRunner.prototype.resetCycle.call(plainCycle);
  check(plainCycle.calls === 1, 'resetCycle() must reset non-trail primitives');

  // Quadratic curve evaluation checks
  check(evaluateQuadratic([0, 0, 0, 0, 1], 0.5, 99) === 99, 'Zero-coefficient curve must return fallback');
  check(evaluateQuadratic([2, 1, 0, 0, 10], 0.5, 0) === 1.0, '(2*0.25 + 1*0.5 + 0) = 1.0');
  check(evaluateQuadratic([0, 0, 20, 0, 5], 0.5, 0) === 5, 'Quadratic value must clamp to max');
  check(evaluateQuadratic([0, 0, -10, 0, 5], 0.5, 0) === 0, 'Quadratic value must clamp to min');
  check(evaluateQuadratic([0, 0, 5, 10, 2], 0.5, -1) === -1, 'Inverted min/max must return fallback');

  // Blend mode resolution
  const mockThree = { AdditiveBlending: 201, MultiplyBlending: 204, SubtractiveBlending: 205, NormalBlending: 200 };
  check(resolveBlendMode(3, mockThree) === mockThree.AdditiveBlending, 'Mode 3 must resolve to AdditiveBlending');
  check(resolveBlendMode(0, mockThree, 'ScreenDistortion') === mockThree.AdditiveBlending, 'ScreenDistortion must resolve to AdditiveBlending');
  check(resolveBlendMode(2, mockThree) === mockThree.MultiplyBlending, 'Mode 2 must resolve to MultiplyBlending');
  check(resolveBlendMode(4, mockThree) === mockThree.AdditiveBlending, 'Mode 4 distortion must use the documented additive approximation');

  // Engine extensions: Camera shake
  const mockCam = { position: { x: 0, y: 1, z: 5, add(v) { this.x += v.x; this.y += v.y; this.z += v.z; }, sub(v) { this.x -= v.x; this.y -= v.y; this.z -= v.z; } } };
  const mockThreeRuntime = {
    Vector3: class { constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; } set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } },
    Group: class { constructor() { this.children = []; this.position = { set() {}, copy() {} }; this.quaternion = { identity() {}, copy() {} }; } add(c) { this.children.push(c); } remove(c) { const i = this.children.indexOf(c); if (i !== -1) this.children.splice(i, 1); } },
  };
  const shakeRuntime = new VfxRuntime({ scene: new mockThreeRuntime.Group(), camera: mockCam, THREE: mockThreeRuntime });
  shakeRuntime.triggerCameraShake(10.0, 5.0, 1);
  check(shakeRuntime.shakeDuration === 0.35 && shakeRuntime.shakeScale === 5.0, 'Camera shake must be triggered');
  shakeRuntime.isPlaying = true;
  shakeRuntime.update(0.1);
  check(shakeRuntime.shakeApplied === true, 'Camera shake offset must be marked applied');
  check(shakeRuntime.shakeOffset.x !== 0 || shakeRuntime.shakeOffset.y !== 0, 'Camera shake must apply offset to camera position');
  shakeRuntime.restoreCamera();
  check(shakeRuntime.shakeApplied === false, 'restoreCamera must clear shakeApplied');
  check(mockCam.position.x === 0 && mockCam.position.y === 1 && mockCam.position.z === 5, 'restoreCamera must restore baseline camera position');
  shakeRuntime.stop();
  check(mockCam.position.x === 0 && mockCam.position.y === 1 && mockCam.position.z === 5, 'Camera position must be cleanly restored on stop');

  // Non-mesh primitives (SOUND and CAMERA_SHAKE) trigger verification
  let playedBank = null;
  let playedSound = null;
  shakeRuntime.playSound = (b, s) => { playedBank = b; playedSound = s; };
  const soundPrim = { type: 21, typeName: 'FXPRIM_TYPE_SOUND', delay: 0.0, life: 1.0, soundBank: 'test_bank', soundName: 'test_snd' };
  const soundRunner = new VfxPrimitiveRunner(soundPrim, shakeRuntime, null);
  check(soundRunner.mesh === null, 'Sound primitive must have null mesh');
  soundRunner.update(0.1, 0.016);
  check(playedBank === 'test_bank' && playedSound === 'test_snd', 'Sound primitive must trigger playSound on update');
  check(soundRunner.soundPlayed === true, 'Sound primitive must set soundPlayed to true');

  const shakePrim = { type: 17, typeName: 'FXPRIM_TYPE_CAMERA_SHAKE', delay: 0.0, life: 1.0, shakeSpeed: 12.0, shakeScale: 3.5, shakeType: 2 };
  const shakePrimRunner = new VfxPrimitiveRunner(shakePrim, shakeRuntime, null);
  check(shakePrimRunner.mesh === null, 'Camera shake primitive must have null mesh');
  shakePrimRunner.update(0.05, 0.016);
  check(shakePrimRunner.shakeTriggered === true, 'Camera shake primitive must trigger shake on update');
  check(shakeRuntime.shakeScale === 3.5 && shakeRuntime.shakeSpeed === 12.0, 'Camera shake parameters must propagate to runtime');

  // Multi-material cloned model handling
  const mockMultiMatObj = {
    isMesh: true,
    material: [
      { color: { r: 1, g: 1, b: 1, setRGB(r, g, b) { this.r = r; this.g = g; this.b = b; } }, opacity: 1.0, clone() { return { ...this, color: { ...this.color } }; } },
      { color: { r: 0, g: 0, b: 0, setRGB(r, g, b) { this.r = r; this.g = g; this.b = b; } }, opacity: 1.0, clone() { return { ...this, color: { ...this.color } }; } },
    ],
  };
  const modelPrim = { type: 11, typeName: 'FXPRIM_TYPE_MODEL', delay: 0.0, life: 1.0, colors: { start1: '0xffffffff', end1: '0x00000000' } };
  const modelRunner = new VfxPrimitiveRunner(modelPrim, shakeRuntime, null);
  modelRunner.mesh = {
    visible: true,
    scale: { set() {} },
    traverse(cb) { cb(mockMultiMatObj); },
  };
  modelRunner.update(0.2, 0.016);
  check(
    Math.abs(mockMultiMatObj.material[0].opacity - 1.0) < 0.01 &&
    Math.abs(mockMultiMatObj.material[1].opacity - 1.0) < 0.01,
    'Multi-material meshes must use the authored alpha without a synthetic envelope'
  );
  modelRunner.update(1.0, 0.016);
  check(modelRunner.mesh.visible === false, 'Primitive must hide mesh when localTime reaches or exceeds life');

  // Engine extensions: Animation sync
  let actionTime = 0.75;
  const syncRuntime = new VfxRuntime({
    scene: new mockThreeRuntime.Group(),
    getCurrentAction: () => ({ time: actionTime, getClip: () => ({ duration: 2.0 }) }),
    getAnimPlaying: () => true,
    THREE: mockThreeRuntime,
  });
  syncRuntime.loopTime = 1.5;
  syncRuntime.isPlaying = true;
  syncRuntime.update(0.016);
  check(Math.abs(syncRuntime.elapsed - 0.75) < 0.001, 'Animation sync must synchronize elapsed time to action time');
  syncRuntime.syncAnimation = false;
  syncRuntime.update(0.1);
  check(Math.abs(syncRuntime.elapsed - 0.85) < 0.001, 'Disabling animation sync must step elapsed by delta');

  // Animation sync loop wrap check
  syncRuntime.syncAnimation = true;
  actionTime = 1.6;
  syncRuntime.update(0.016);
  check(Math.abs(syncRuntime.elapsed - 0.1) < 0.001, 'Animation sync must wrap elapsed time via loopTime modulo');
  actionTime = 0.05; // Action looped back
  syncRuntime.update(0.016);
  check(Math.abs(syncRuntime.elapsed - 0.05) < 0.001, 'Animation sync must detect action loop wrap');

  // One-shot animation sync completion
  syncRuntime.isLooping = false;
  syncRuntime.isPlaying = true;
  syncRuntime.elapsed = 0.0;
  syncRuntime.lastSyncTime = null;
  const syncRunnerMesh = { visible: true };
  syncRuntime.runners = [{ mesh: syncRunnerMesh, update() {}, reset() {} }];
  actionTime = 0.5;
  syncRuntime.update(0.016);
  check(syncRuntime.isPlaying === true && Math.abs(syncRuntime.elapsed - 0.5) < 0.001, 'One-shot sync must advance without loop modulo');
  actionTime = 1.5;
  syncRuntime.update(0.016);
  check(syncRuntime.isPlaying === false && syncRuntime.elapsed === 1.5, 'One-shot sync must terminate when actTime >= loopTime');
  check(syncRunnerMesh.visible === false, 'One-shot sync completion must hide runner meshes');

  // One-shot animation sync loop back detection
  syncRuntime.isPlaying = true;
  syncRuntime.elapsed = 0.8;
  syncRuntime.lastSyncTime = 0.8;
  syncRunnerMesh.visible = true;
  actionTime = 0.1;
  syncRuntime.update(0.016);
  check(syncRuntime.isPlaying === false && syncRuntime.elapsed === 1.5, 'One-shot sync must terminate when action loops back');
  check(syncRunnerMesh.visible === false, 'One-shot sync loop back must hide runner meshes');

  // Authentic action binding: wait for the owning clip, then sync from _time
  let authenticClipName = 'idle';
  let authenticActionTime = 0.2;
  const authenticClips = { power_1: {} };
  const authenticRuntime = new VfxRuntime({
    scene: new mockThreeRuntime.Group(),
    getCurrentAction: () => ({ time: authenticActionTime, getClip: () => ({ name: authenticClipName, duration: 2.0 }) }),
    getAnimPlaying: () => true,
    getAnimClips: () => authenticClips,
    THREE: mockThreeRuntime,
  });
  authenticRuntime.loopTime = 1.5;
  authenticRuntime.isPlaying = true;
  const authenticMesh = { visible: true };
  authenticRuntime.runners = [{ mesh: authenticMesh, update() { authenticMesh.visible = true; }, reset() {} }];
  authenticRuntime.binding = { compatible: true, clip: 'power_1' };
  authenticRuntime.triggerTime = 0.5;
  authenticRuntime.update(0.016);
  check(authenticRuntime.waitingForClip === true && authenticMesh.visible === false, 'Authentic binding must hide until its own clip is playing');
  authenticClipName = 'power_1';
  authenticActionTime = 0.2;
  authenticRuntime.update(0.016);
  check(authenticRuntime.waitingForClip === false && authenticRuntime.waitingForTrigger === true, 'Authentic binding must wait for the powerstyle trigger time');
  authenticActionTime = 0.9;
  authenticRuntime.update(0.016);
  check(authenticRuntime.waitingForTrigger === false && Math.abs(authenticRuntime.elapsed - 0.4) < 0.001, 'Authentic binding must sync elapsed to action time minus trigger');
  check(authenticMesh.visible === true, 'Authentic binding must show runners after the trigger');
  authenticRuntime.binding = { compatible: true, clip: 'missing_clip' };
  authenticRuntime.elapsed = 0.0;
  authenticActionTime = 1.0;
  authenticRuntime.update(0.1);
  check(authenticRuntime.waitingForClip === false && Math.abs(authenticRuntime.elapsed - 0.1) < 0.001, 'Missing authentic clip must free-run instead of hiding the effect');
  authenticRuntime.binding = { compatible: false, clip: 'power_1' };
  authenticRuntime.elapsed = 0.0;
  authenticRuntime.update(0.1);
  check(Math.abs(authenticRuntime.elapsed - 0.1) < 0.001, 'Incompatible binding must never sync to the loaded model animation');

  // Non-sync one-shot lifecycle and cleanup
  const oneShotCam = { position: { x: 0, y: 1, z: 5, add(v) { this.x += v.x; this.y += v.y; this.z += v.z; }, sub(v) { this.x -= v.x; this.y -= v.y; this.z -= v.z; } } };
  const oneShotRuntime = new VfxRuntime({ scene: new mockThreeRuntime.Group(), camera: oneShotCam, THREE: mockThreeRuntime });
  oneShotRuntime.isLooping = false;
  oneShotRuntime.loopTime = 1.0;
  oneShotRuntime.isPlaying = true;
  oneShotRuntime.triggerCameraShake(10.0, 4.0, 0);
  let audioPaused = false;
  oneShotRuntime.activeAudio.push({ pause() { audioPaused = true; } });
  const oneShotMesh = { visible: true };
  oneShotRuntime.runners = [{ mesh: oneShotMesh, update() {}, reset() {} }];
  oneShotRuntime.update(0.1);
  check(oneShotRuntime.isPlaying === true && oneShotMesh.visible === true, 'One-shot midway must remain playing and visible');
  check(oneShotRuntime.shakeApplied === true, 'One-shot midway must apply shake');
  oneShotRuntime.update(0.95);
  check(oneShotRuntime.isPlaying === false && oneShotRuntime.elapsed === 1.0, 'One-shot must stop at loopTime');
  check(oneShotCam.position.x === 0 && oneShotCam.position.y === 1 && oneShotCam.position.z === 5, 'One-shot completion must restore camera');
  check(oneShotRuntime.shakeDuration === 0 && oneShotRuntime.shakeApplied === false, 'One-shot completion must clear shake');
  check(audioPaused === true && oneShotRuntime.activeAudio.length === 0, 'One-shot completion must pause and empty active audio');
  check(oneShotMesh.visible === false, 'One-shot completion must hide runner meshes');

  // pause() and replay() camera and audio reset
  oneShotRuntime.elapsed = 0.0;
  oneShotRuntime.triggerCameraShake(10.0, 3.0, 0);
  oneShotRuntime.isPlaying = true;
  oneShotRuntime.update(0.1);
  check(oneShotRuntime.shakeApplied === true, 'Shake applied before pause');
  let pauseAudioStopped = false;
  oneShotRuntime.activeAudio = [{ pause() { pauseAudioStopped = true; } }];
  oneShotRuntime.pause();
  check(oneShotRuntime.isPlaying === false, 'pause must set isPlaying to false');
  check(oneShotRuntime.shakeApplied === false && oneShotCam.position.x === 0, 'pause must restore camera');
  check(pauseAudioStopped === true && oneShotRuntime.activeAudio.length === 0, 'pause must stop and empty audio');

  oneShotRuntime.triggerCameraShake(10.0, 3.0, 0);
  oneShotRuntime.isPlaying = true;
  oneShotRuntime.update(0.1);
  check(oneShotRuntime.shakeApplied === true, 'Shake applied before replay');
  let replayAudioStopped = false;
  oneShotRuntime.activeAudio = [{ pause() { replayAudioStopped = true; } }];
  oneShotRuntime.replay();
  check(oneShotRuntime.isPlaying === true && oneShotRuntime.elapsed === 0.0, 'replay must reset elapsed and set isPlaying');
  check(oneShotRuntime.shakeApplied === false && oneShotCam.position.x === 0, 'replay must restore camera');
  check(replayAudioStopped === true && oneShotRuntime.activeAudio.length === 0, 'replay must stop and empty audio');

  oneShotRuntime.setReversed(true);
  check(oneShotRuntime.isReversed === true && oneShotRuntime.elapsed === 1.0, 'Reverse must start at the end of the timeline');
  oneShotRuntime.update(0.1);
  check(Math.abs(oneShotRuntime.elapsed - 0.9) < 0.001, 'Reverse must step elapsed time backwards');
  oneShotRuntime.setReversed(false);
  check(oneShotRuntime.isReversed === false && Math.abs(oneShotRuntime.elapsed - 0.9) < 0.001, 'Forward playback must preserve the current frame');
  oneShotRuntime.elapsed = 1.0;
  oneShotRuntime.setReversed(true);
  oneShotRuntime.setReversed(false);
  check(oneShotRuntime.elapsed === 0.0, 'Forward playback must reset from the end boundary');

  // UV offset ownership & scrolling
  const sharedTex = { offset: { x: 0, y: 0, set(x, y) { this.x = x; this.y = y; } } };
  sharedTex.clone = () => ({ offset: { x: 0, y: 0, set(x, y) { this.x = x; this.y = y; } }, needsUpdate: false });
  const uvMockThree = {
    ...mockThreeRuntime,
    RepeatWrapping: 1000,
    SpriteMaterial: class { constructor(opts) { Object.assign(this, opts); this.color = { setRGB() {} }; } },
    Sprite: class { constructor(mat) { this.material = mat; this.visible = false; this.scale = { set() {} }; } },
  };
  const uvRuntime = new VfxRuntime({ scene: new uvMockThree.Group(), THREE: uvMockThree });
  uvRuntime.loadTexture = () => sharedTex;
  const scrollingPrim = { type: 3, typeName: 'FXPRIM_TYPE_SPRITE', delay: 0.0, life: 1.0, scrollVelocity: [0.5, 0.25, 0] };
  const uvRunner = new VfxPrimitiveRunner(scrollingPrim, uvRuntime, null);
  check(uvRunner.ownedTexture !== null && uvRunner.ownedTexture !== sharedTex, 'Scrolling primitive must own a cloned texture');
  uvRunner.update(0.2, 0.1);
  check(Math.abs(uvRunner.ownedTexture.offset.x - 0.05) < 0.001, 'Owned texture must scroll UV offset');
  check(sharedTex.offset.x === 0 && sharedTex.offset.y === 0, 'Shared texture must NOT scroll or be modified');
  uvRunner.reset();
  check(uvRunner.ownedTexture.offset.x === 0 && uvRunner.ownedTexture.offset.y === 0, 'Reset must restore owned texture UV offset to 0,0');
  check(sharedTex.offset.x === 0 && sharedTex.offset.y === 0, 'Reset must never touch unowned shared texture');

  // Cached GLB sharing
  let gltfLoadCount = 0;
  const mockScene = { clone(recursive) { return { isClone: true, recursive }; } };
  const glbRuntime = new VfxRuntime({
    scene: new mockThreeRuntime.Group(),
    THREE: mockThreeRuntime,
    gltfLoader: {
      load(path, onLoad) {
        gltfLoadCount++;
        onLoad({ scene: mockScene });
      },
    },
  });
  let scene1 = null;
  let scene2 = null;
  glbRuntime.modelMap = { 'test_model.glb': 'assets/vfx/models/test_model.glb' };
  glbRuntime.loadVfxModel('test_model.glb', (s) => { scene1 = s; });
  check(gltfLoadCount === 1 && scene1?.isClone === true, 'First load must query gltfLoader');
  glbRuntime.loadVfxModel('test_model.glb', (s) => { scene2 = s; });
  check(gltfLoadCount === 1 && scene2?.isClone === true && scene1 !== scene2, 'Second load must use cached model and return new clone');

  // Engine extensions: Model resolution
  runtime.modelMap = { 'models/effects/shield.igb': 'assets/vfx/models/effects/shield.glb' };
  check(runtime.resolveModelPath('models/effects/shield.igb') === 'assets/vfx/models/effects/shield.glb', 'resolveModelPath must resolve mapped model');
  check(runtime.resolveModelPath('effects/bubble.igb') === null, 'resolveModelPath must not invent a path for an unexported model');

  // Authentic effect -> action binding (powerstyles/*.muc contract)
  const actionMap = {
    format: 'mua2_vfx_action_map_v1',
    characters: {
      spiderman: { representativeModel: 'spiderman', modelIds: ['spiderman', 'spiderman_alt'], clipCount: 103 },
      abomb: { representativeModel: 'a_bomb_anti_1', modelIds: ['a_bomb_anti_1'], clipCount: 21 },
      juggernaut: { representativeModel: 'juggernaut_alt_2', modelIds: ['juggernaut_alt_2'], clipCount: 98 },
      minion: { representativeModel: null, modelIds: [], clipCount: 0 },
    },
    actors: {
      'char/spiderman/spiderman_blocking': ['spiderman'],
      'char/juggernaut/juggernaut_trail': ['abomb', 'juggernaut'],
      'char/minion/minion_shot': ['minion'],
      'base/misc/trail_default': ['spiderman', 'captainamerica'],
    },
    effects: {
      'char/spiderman/spiderman_blocking': [{ actor: 'spiderman', clip: 'blocking', animEnum: 'EA_BLOCKING', time: 0.0, kind: 'fx_core', bolt: 'Bip01 Spine2', bone: 'Bip01 Spine2', boneCandidates: ['Bip01 Spine2'], anchor: 'bone', boltResolved: true }],
      'char/juggernaut/juggernaut_trail': [{ actor: 'juggernaut', clip: 'power_1', animEnum: 'EA_POWER1', time: 0.5283664, kind: 'fx_core', bolt: 'Bip01 L Hand', bone: 'Bip01 L Hand', boneCandidates: ['Bip01 L Hand'], anchor: 'bone', boltResolved: true }],
      'char/minion/minion_shot': [{ actor: 'minion', clip: null, animEnum: 'EA_ATTACK', time: 0, kind: 'effect', bolt: 'Bip01 R Hand', bone: 'Bip01 R Hand', boneCandidates: ['Bip01 R Hand'], anchor: 'bone', boltResolved: true }],
      'base/misc/trail_default': [{ actor: 'spiderman', clip: 'run', animEnum: 'EA_RUN', time: 0.0, kind: 'fx_core', bolt: 'Bip01 Pelvis', bone: 'Bip01 Pelvis', boneCandidates: ['Bip01 Pelvis'], anchor: 'bone', boltResolved: true }],
      'map/newyork/fire': [{ actor: null, clip: null, time: null, kind: 'effect', bolt: null, bone: null, boneCandidates: [], anchor: 'origin', boltResolved: true }],
    },
  };
  const bindingModels = [
    { id: 'spiderman', name: 'Spider-Man', category: 'characters', source: 'actors/spiderman' },
    { id: 'spiderman_alt', name: 'Spider-Man Alt', category: 'characters', source: 'actors/spiderman' },
    { id: 'a_bomb_anti_1', name: 'A-Bomb', category: 'characters', source: 'actors/abomb' },
    { id: 'juggernaut_alt_2', name: 'Juggernaut', category: 'characters', source: 'actors/juggernaut' },
  ];
  const planFor = (id, loadedId) => {
    const segments = id.split('/');
    const modelIds = id.startsWith('char/spiderman') ? ['spiderman']
      : id.startsWith('char/juggernaut') ? ['juggernaut_alt_2'] : [];
    return planEffectBinding(
      { id, category: segments[0], character: segments[0] === 'char' ? segments[1] : null, modelIds },
      {
        actionMap,
        loadedModel: bindingModels.find((model) => model.id === loadedId) || null,
        models: bindingModels,
        isProp: () => false,
      },
    );
  };

  const blockingPlan = planFor('char/spiderman/spiderman_blocking', 'spiderman');
  check(blockingPlan.compatible && blockingPlan.anchorMode === 'bone' && blockingPlan.bone === 'Bip01 Spine2', 'Spider-Man blocking must bind to the authentic spine bone');
  check(blockingPlan.clip === 'blocking' && blockingPlan.animEnum === 'EA_BLOCKING', 'Blocking binding must expose clip and enum');

  const crossPlan = planFor('char/juggernaut/juggernaut_trail', 'a_bomb_anti_1');
  check(crossPlan.compatible && crossPlan.actor === 'abomb', 'A-Bomb must keep the Juggernaut trail when it is an authentic actor');
  check(Math.abs(crossPlan.triggerTime - 0.5283664) < 1e-6, 'Trigger time must come from the powerstyle entry');

  const wrongModelPlan = planFor('char/juggernaut/juggernaut_trail', 'spiderman');
  check(wrongModelPlan.requiresModelLoad && wrongModelPlan.targetModelId === 'juggernaut_alt_2', 'Incompatible model must request the authentic owner model');
  check(!wrongModelPlan.compatible, 'Incompatible model must not anchor the effect');

  const minionPlan = planFor('char/minion/minion_shot', 'spiderman');
  check(minionPlan.suspended && !minionPlan.compatible, 'Effect without representative model must be suspended instead of anchored arbitrarily');

  const basePlan = planFor('base/misc/trail_default', 'spiderman');
  check(basePlan.compatible && basePlan.anchorMode === 'bone', 'Shared base effect must use the loaded actor when it references it');
  const baseWrongPlan = planFor('base/misc/trail_default', 'juggernaut_alt_2');
  check(!baseWrongPlan.compatible && baseWrongPlan.anchorMode === 'origin', 'Shared base effect must stay at the origin for a non-referencing actor');

  const sceneryPlan = planFor('map/newyork/fire', 'spiderman');
  check(sceneryPlan.scenery && sceneryPlan.anchorMode === 'origin', 'Scenery effects must anchor at the origin, never on the character');

  const nonCasterPlan = planEffectBinding(
    { id: 'char/spiderman/spiderman_web_impact', category: 'char', character: 'spiderman', modelIds: ['spiderman'] },
    {
      actionMap: {
        characters: actionMap.characters,
        effects: {
          'char/spiderman/spiderman_web_impact': [{
            actor: 'spiderman',
            clip: 'attack1',
            recipient: 'target',
            anchor: 'bone',
            bone: 'Bip01 Head',
          }],
        },
        actors: { 'char/spiderman/spiderman_web_impact': ['spiderman'] },
      },
      loadedModel: bindingModels.find((model) => model.id === 'spiderman'),
      models: bindingModels,
      isProp: () => false,
    },
  );
  check(nonCasterPlan.compatible && nonCasterPlan.anchorMode === 'origin' && nonCasterPlan.bone === null, 'Target/projectile recipients must stay at origin rather than attaching to caster bone');

  // effects.json ownership fallback when the powerstyle map is unavailable
  const fallbackEffect = { id: 'char/spiderman/fallback_fx', category: 'char', character: 'spiderman', modelIds: ['spiderman'] };
  const noMapPlan = planEffectBinding(fallbackEffect, {
    actionMap: null,
    loadedModel: bindingModels[0],
    models: bindingModels,
    isProp: () => false,
  });
  check(noMapPlan.compatible && noMapPlan.ownerModelMatch && noMapPlan.anchorMode === 'model', 'effects.json modelIds must keep the owning model compatible without the action map');
  const noMapWrongPlan = planEffectBinding(fallbackEffect, {
    actionMap: null,
    loadedModel: bindingModels[3],
    models: bindingModels,
    isProp: () => false,
  });
  check(noMapWrongPlan.requiresModelLoad && noMapWrongPlan.targetModelId === 'spiderman', 'effects.json modelIds must still load the authentic owner for the wrong model');

  // Exact bone names must win over shared prefixes (Hand vs HandAttach)
  const rig = {
    traverse(cb) {
      for (const name of ['Bip01 Spine', 'Bip01 Spine2', 'Bip01 R Hand', 'Bip01 R HandAttach']) {
        cb({ isBone: true, name });
      }
    },
  };
  check(findBoneInModel(rig, 'Bip01 Spine')?.name === 'Bip01 Spine', 'Bone lookup must prefer the exact spine name over Spine2');
  check(findBoneInModel(rig, 'Bip01 R Hand')?.name === 'Bip01 R Hand', 'Bone lookup must prefer Hand over HandAttach');
  check(findBoneInModel(rig, 'R HandAttach')?.name === 'Bip01 R HandAttach', 'Bone lookup must accept a unique attach-bone match');
  check(findBoneInModel(rig, 'Bip01 Tail') === null, 'Bone lookup must return null when no bone matches');

  // 5. Controller model linking, props classification and filtering
  const testModels = [
    { id: 'spiderman', name: 'Homem-Aranha', category: 'characters', source: 'actors/spiderman' },
    { id: 'daredevil_anti_1', name: 'Demolidor Bola', category: 'characters', source: 'actors/daredevil_bola' },
    { id: 'fxt_playingcardfront', name: 'Gambit Cards', category: 'props', source: 'actors/gambit_cards' },
    { id: 'lukecage_2', name: 'Luke Cage Chain', category: 'characters', source: 'actors/lukecage_chain' },
    { id: 'ironman', name: 'Homem de Ferro', category: 'characters', source: 'actors/ironman' },
  ];
  const controller = new VfxCatalogController({ models: testModels });

  // Prop classification checks
  check(controller.isProp(testModels[0]) === false, 'Spider-Man must not be classified as prop');
  check(controller.isProp(testModels[1]) === true, 'Daredevil bola must be classified as prop via source');
  check(controller.isProp(testModels[2]) === true, 'Gambit cards must be classified as prop via category');
  check(controller.isProp(testModels[3]) === true, 'Luke Cage chain must be classified as prop via source');

  // Effect model linking
  const effectWithProp = { id: 'dd_fx', name: 'dd_bola', modelIds: ['daredevil_anti_1'] };
  const effectWithChar = { id: 'sm_fx', name: 'sm_web', modelIds: ['spiderman'] };
  const effectMulti = { id: 'combo_fx', name: 'combo', modelIds: ['spiderman', 'fxt_playingcardfront'] };
  const effectUnlinked = { id: 'generic_fx', name: 'spark', modelIds: [] };

  check(controller.linkedModels(effectWithProp).length === 1 && controller.linkedModels(effectWithProp)[0].id === 'daredevil_anti_1', 'Must link daredevil_anti_1');
  check(controller.linkedModels(effectMulti).length === 2, 'Multi-linked effect must return both models');
  check(controller.linkedModels(effectUnlinked).length === 0, 'Unlinked effect must return empty array');

  // matchesModel filters
  check(controller.matchesModel(effectWithProp, 'all') === true, 'all filter must match all');
  check(controller.matchesModel(effectUnlinked, 'all') === true, 'all filter must match unlinked');

  check(controller.matchesModel(effectWithProp, 'with-model') === true, 'with-model must match effect with linked model');
  check(controller.matchesModel(effectUnlinked, 'with-model') === false, 'with-model must reject unlinked effect');

  check(controller.matchesModel(effectWithProp, 'with-prop') === true, 'with-prop must match effect linked to prop');
  check(controller.matchesModel(effectWithChar, 'with-prop') === false, 'with-prop must reject effect linked only to character');
  check(controller.matchesModel(effectMulti, 'with-prop') === true, 'with-prop must match multi effect with prop');
  check(controller.matchesModel(effectUnlinked, 'with-prop') === false, 'with-prop must reject unlinked effect');

  // loaded model filter
  controller.loadedModel = testModels[0]; // spiderman
  check(controller.matchesModel(effectWithChar, 'loaded') === true, 'loaded filter must match active model effect');
  check(controller.matchesModel(effectWithProp, 'loaded') === false, 'loaded filter must reject different model effect');
  controller.loadedModel = null;
  check(controller.matchesModel(effectWithChar, 'loaded') === false, 'loaded filter must reject when no model loaded');

  // specific model filter
  check(controller.matchesModel(effectWithProp, 'daredevil_anti_1') === true, 'specific filter must match matching id');
  check(controller.matchesModel(effectWithProp, 'spiderman') === false, 'specific filter must reject mismatching id');

  // 6. Navigation and history state management
  controller.effects = [effectWithProp, effectWithChar, effectMulti, effectUnlinked];
  controller.selectedEffect = effectWithChar;
  controller.surfaces = {
    sidebar: {
      search: { value: 'web' },
      category: { value: 'char' },
      character: { value: 'spiderman' },
      model: { value: 'all' },
      page: 2,
      showDetail: true,
      scroller: { scrollTop: 150 },
      history: [],
      list: { querySelectorAll: () => [], replaceChildren: () => {} },
      pages: { replaceChildren: () => {}, hidden: false },
      count: { textContent: '' },
      detail: { querySelector: () => null, replaceChildren: () => {}, innerHTML: '', hidden: false },
    },
    modal: {
      search: { value: '' },
      category: { value: 'all' },
      character: { value: 'all' },
      model: { value: 'all' },
      page: 0,
      showDetail: false,
      scroller: { scrollTop: 0 },
      history: [],
      list: { querySelectorAll: () => [], replaceChildren: () => {} },
      pages: { replaceChildren: () => {}, hidden: false },
      count: { textContent: '' },
      detail: { querySelector: () => null, replaceChildren: () => {}, innerHTML: '', hidden: false },
    },
  };

  const captured = controller.captureState('sidebar');
  check(captured.search === 'web' && captured.page === 2 && captured.selectedId === 'sm_fx' && captured.scroll === 150, 'State capture must preserve all fields');

  controller.remember('sidebar');
  check(controller.surfaces.sidebar.history.length === 1, 'remember() must push state to history');

  // Change state
  controller.surfaces.sidebar.search.value = 'another';
  controller.surfaces.sidebar.page = 0;
  controller.surfaces.sidebar.showDetail = false;

  // Restore via goBack
  let navigationRendered = false;
  controller.render = () => {};
  controller.renderDetails = () => {};
  controller.renderNavigation = () => { navigationRendered = true; };
  controller.focusSurface = () => {};

  controller.goBack('sidebar');
  check(controller.surfaces.sidebar.search.value === 'web', 'goBack() must restore search value');
  check(controller.surfaces.sidebar.page === 2, 'goBack() must restore page');
  check(controller.surfaces.sidebar.showDetail === true, 'goBack() must restore showDetail');
  check(controller.surfaces.sidebar.scroller.scrollTop === 150, 'goBack() must restore scroll position');
  check(controller.selectedEffect.id === 'sm_fx', 'goBack() must preserve selected effect');

  // closeDetail must not stop runtime or nullify selected effect
  let runtimeStopped = false;
  controller.runtime.stop = () => { runtimeStopped = true; };
  controller.closeDetail('sidebar');
  check(controller.surfaces.sidebar.showDetail === false, 'closeDetail() must close detail view');
  check(controller.selectedEffect.id === 'sm_fx', 'closeDetail() must preserve selected effect');
  check(runtimeStopped === false, 'closeDetail() must not stop runtime');

  // onModelChange association
  const mockModel = { name: 'spiderman', userData: { catalogEntry: testModels[0] } };
  controller.onModelChange(mockModel);
  check(controller.loadedModel?.id === 'spiderman', 'onModelChange() must associate catalogEntry from userData');

  return 'VFX catalog self-check passed';
}
