import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { loadGameAnimations } from './animations.js';
import { initVfxCatalog } from './vfx.js';

// Lucide icon refresh helper
function refreshIcons() {
  if (window.lucide && typeof window.lucide.createIcons === 'function') {
    window.lucide.createIcons({
      attrs: {
        'stroke-width': 1.8,
      },
      nameAttr: 'data-lucide',
    });
  }
}

// Thumbnails were regenerated with the correct vertical orientation; the
// version query busts the old browser/GitHub Pages cache.
const THUMB_VERSION = 2;
const thumbUrl = (value) => {
  const src = typeof value === 'string' ? value : value?.thumb;
  return src ? `${src}${src.includes('?') ? '&' : '?'}v=${THUMB_VERSION}` : '';
};
const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]);
function modelPreview(entry, className) {
  const src = thumbUrl(entry);
  return src
    ? `<img src="${escapeHtml(src)}" class="${className}" alt="${escapeHtml(entry?.name || '')}" loading="lazy">`
    : `<span class="${className}" style="display:flex;align-items:center;justify-content:center;color:var(--muted);opacity:0.6;font-size:16px;" aria-hidden="true">—</span>`;
}
function deriveDisplayName(id = '', rawName = '') {
  const trimmed = typeof rawName === 'string' ? rawName.trim() : '';
  const fromRawName = Boolean(trimmed && !trimmed.includes('/'));
  const target = fromRawName ? trimmed : (String(id).split('/').pop() || String(id));
  const clean = (fromRawName ? target : target.replace(/\.[^.]+$/, ''))
    .replace(/^(?:wpn|prop|obj|scen|item)[_-]+/i, '');
  if (fromRawName) return clean;
  const tokens = clean.split(/[_\-\s]+/).filter(Boolean);
  if (!tokens.length) return id || 'Prop';
  return tokens.map((tok) => {
    if (/^[A-Z0-9]+$/.test(tok) && tok.length <= 4) return tok;
    return tok.charAt(0).toUpperCase() + tok.slice(1).toLowerCase();
  }).join(' ');
}

// ========================================================
// PERSISTENT SETTINGS (Requirement 5)
// ========================================================
const SETTINGS_KEY = 'mua2_viewer_settings';
const SETTINGS_VERSION = 2;
const DEFAULT_SETTINGS = {
  _v: SETTINGS_VERSION,
  rotate: true,
  wire: false,
  tex: true,
  grid: true,
  rig: false,
  bloom: true,
  anim: 'none',
  animPlaying: false,
  animSpeed: 1.0,
  sidebarWidth: 320,
  sidebarView: 'cards', // 'cards' | 'list'
};

function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ...DEFAULT_SETTINGS };
    const result = { ...DEFAULT_SETTINGS };
    for (const key of ['rotate', 'wire', 'tex', 'grid', 'rig', 'animPlaying', 'bloom']) {
      if (typeof parsed[key] === 'boolean') result[key] = parsed[key];
    }
    if (['cards', 'list'].includes(parsed.sidebarView)) result.sidebarView = parsed.sidebarView;
    if (Number.isFinite(parsed.sidebarWidth)) result.sidebarWidth = parsed.sidebarWidth;
    if ([0.5, 1, 1.5, 2].includes(parsed.animSpeed)) result.animSpeed = parsed.animSpeed;
    // Older settings defaulted to idle; migrate them to a static bind pose.
    if (parsed._v === SETTINGS_VERSION && ['none', 'idle', 'combat', 'walk', 'attack', 'heroic'].includes(parsed.anim)) {
      result.anim = parsed.anim;
    } else {
      result.animPlaying = false;
    }
    return result;
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

const settings = loadSettings();

function saveSetting(key, val) {
  settings[key] = val;
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {}
}

// ========================================================
// DOM REFERENCES
// ========================================================
const appEl = document.getElementById('app');
const viewport = document.getElementById('viewport');
const loading = document.getElementById('loading');
const loadingText = document.getElementById('loading-text');
const statusEl = document.getElementById('status');

// Header info actions (support / changelog / roadmap)
const btnSupport = document.getElementById('btn-support');
const supportModal = document.getElementById('support-modal');
const supportClose = document.getElementById('support-close');
const btnCopyPix = document.getElementById('btn-copy-pix');
const btnChangelog = document.getElementById('btn-changelog');
const btnRoadmap = document.getElementById('btn-roadmap');
const changelogModal = document.getElementById('changelog-modal');
const changelogClose = document.getElementById('changelog-close');
const roadmapModal = document.getElementById('roadmap-modal');
const roadmapClose = document.getElementById('roadmap-close');

// Sidebar DOM
const sidebarEl = document.getElementById('sidebar');
const sidebarResizer = document.getElementById('sidebar-resizer');
const sidebarOverlay = document.getElementById('sidebar-overlay');
const btnSidebarToggle = document.getElementById('btn-sidebar-toggle');
const listEl = document.getElementById('model-list');
const searchEl = document.getElementById('model-search');
const btnClearSearch = document.getElementById('btn-clear-search');
const filterCountText = document.getElementById('filter-count-text');
const btnCollapseAll = document.getElementById('btn-collapse-all');
const btnViewCards = document.getElementById('btn-view-cards');
const btnViewList = document.getElementById('btn-view-list');
const btnOpenGallery = document.getElementById('btn-open-gallery');
const galleryLaunchCount = document.getElementById('gallery-launch-count');

// Stage Caption DOM (Requirement 6 - Top-Left)
const nameEl = document.getElementById('model-name');
const costumeTagEl = document.getElementById('model-costume-tag');
const metaEl = document.getElementById('model-meta');

// Animation controls
const animSelect = document.getElementById('anim-select');
const btnAnimPlay = document.getElementById('btn-anim-play');
const btnAnimSpeed = document.getElementById('btn-anim-speed');

// Bottom Toolbar DOM (Requirement 4)
const btnRotate = document.getElementById('btn-rotate');
const btnWire = document.getElementById('btn-wire');
const btnTex = document.getElementById('btn-tex');
const btnGrid = document.getElementById('btn-grid');
const btnReset = document.getElementById('btn-reset');
const btnRig = document.getElementById('btn-rig');
const btnVfx = document.getElementById('btn-vfx');
const btnBloom = document.getElementById('btn-bloom');

// Topbar Navigation (Requirement 7)
const navBtnChars = document.getElementById('nav-btn-chars');
const navBtnProps = document.getElementById('nav-btn-props');
const navBtnScenery = document.getElementById('nav-btn-scenery');
const navBtnVfx = document.getElementById('nav-btn-vfx');
const navCharsCount = document.getElementById('nav-chars-count');
const navPropsCount = document.getElementById('nav-props-count');
const navSceneryCount = document.getElementById('nav-scenery-count');
const navVfxCount = document.getElementById('nav-vfx-count');

// Gallery Modal DOM (Requirement 2)
const galleryModal = document.getElementById('gallery-modal');
const galleryClose = document.getElementById('gallery-close');
const galleryGrid = document.getElementById('gallery-grid');
const gallerySearch = document.getElementById('gallery-search');
const galleryCategorySelect = document.getElementById('gallery-category-select');
const galleryStatsText = document.getElementById('gallery-stats-text');
const gallerySubtitle = document.getElementById('gallery-subtitle');
const modelPages = document.getElementById('model-pages');

// VFX Modal DOM
const vfxModal = document.getElementById('vfx-modal');
const modelsCatalog = document.getElementById('models-catalog');
const vfxCatalogPanel = document.getElementById('vfx-catalog');

// ========================================================
// THREE.JS RENDERER & SCENE SETUP
// ========================================================
const renderer = new THREE.WebGLRenderer({
  antialias: true,
  alpha: false,
  preserveDrawingBuffer: true,
});
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(viewport.clientWidth, viewport.clientHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.outputColorSpace = THREE.SRGBColorSpace;
viewport.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x090a0d);
scene.fog = new THREE.Fog(0x090a0d, 10, 24);

// Environment & Lighting
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.55;

const keyLight = new THREE.DirectionalLight(0xffffff, 3.2);
keyLight.position.set(3.5, 6.5, 4.5);
keyLight.castShadow = true;
keyLight.shadow.mapSize.set(2048, 2048);
keyLight.shadow.camera.near = 0.1;
keyLight.shadow.camera.far = 20;
keyLight.shadow.camera.left = -4;
keyLight.shadow.camera.right = 4;
keyLight.shadow.camera.top = 5;
keyLight.shadow.camera.bottom = -2;
keyLight.shadow.bias = -0.0008;
keyLight.shadow.normalBias = 0.02;
scene.add(keyLight);

const rimLight = new THREE.DirectionalLight(0xff6b5a, 1.15);
rimLight.position.set(-4, 3.5, -5);
scene.add(rimLight);

const fillLight = new THREE.DirectionalLight(0xffffff, 0.75);
fillLight.position.set(-4, 2, 4);
scene.add(fillLight);

scene.add(new THREE.HemisphereLight(0xc8d6ff, 0x1b1e25, 0.8));

// Stage Floor & Grid
const floor = new THREE.Mesh(
  new THREE.CircleGeometry(6, 64),
  new THREE.MeshStandardMaterial({
    color: 0x0b0d12,
    roughness: 1.0,
    metalness: 0,
    envMapIntensity: 0.2,
    transparent: true,
    opacity: 0.95,
  })
);
floor.rotation.x = -Math.PI / 2;
floor.position.y = -0.002;
floor.receiveShadow = true;
scene.add(floor);

const grid = new THREE.GridHelper(12, 24, 0x2b303c, 0x181a22);
grid.position.y = 0;
grid.material.transparent = true;
grid.material.opacity = 0.55;
scene.add(grid);

const ring = new THREE.Mesh(
  new THREE.RingGeometry(1.55, 1.57, 96),
  new THREE.MeshBasicMaterial({
    color: 0xe62429,
    transparent: true,
    opacity: 0.25,
    side: THREE.DoubleSide,
  })
);
ring.rotation.x = -Math.PI / 2;
ring.position.y = 0.001;
scene.add(ring);

// Camera & Controls
const camera = new THREE.PerspectiveCamera(38, viewport.clientWidth / viewport.clientHeight, 0.05, 100);
camera.position.set(2.4, 2.0, 3.6);

const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(0, 1.0, 0);
controls.enableDamping = true;
controls.dampingFactor = 0.075;
controls.minDistance = 1.0;
controls.maxDistance = 10;
controls.maxPolarAngle = Math.PI * 0.95;
controls.autoRotate = settings.rotate;
controls.autoRotateSpeed = 0.85;

// ========================================================
// POST-PROCESSING (Bloom)
// ========================================================
// Additive VFX (repulsors, lightning, webs) saturate flat without bloom; the
// composer adds the missing glow. Threshold is high so only emissive material
// blooms, not the lit character.
const composer = new EffectComposer(renderer);
composer.setPixelRatio(renderer.getPixelRatio());
composer.setSize(viewport.clientWidth, viewport.clientHeight);
composer.addPass(new RenderPass(scene, camera));
const bloomPass = new UnrealBloomPass(
  new THREE.Vector2(viewport.clientWidth, viewport.clientHeight),
  0.9,  // strength
  0.5,  // radius
  0.55, // threshold
);
composer.addPass(bloomPass);
composer.addPass(new OutputPass());
let bloomOn = settings.bloom;
btnBloom.classList.toggle('active', bloomOn);
btnBloom.setAttribute('aria-pressed', String(bloomOn));

// ========================================================
// STATE & MODEL STORAGE
// ========================================================
const loader = new GLTFLoader();
const models = []; // Shared with VFX; never replace this array.
const characterModels = [];
const propModels = [];
const sceneryModels = [];
let modelCatalog = 'characters';
let propsLoading = false;
let propsError = '';
let propsRequest = null;
let sceneryLoading = false;
let sceneryError = '';
let sceneryRequest = null;
const SCENERY_PAGE_SIZE = 120;
let sceneryVisibleCount = SCENERY_PAGE_SIZE;
let sceneryGalleryVisibleCount = SCENERY_PAGE_SIZE;
const catalogModels = () => ({
  characters: characterModels,
  props: propModels,
  scenery: sceneryModels,
}[modelCatalog]);
let characterGroups = new Map(); // name -> { name, items: [], accent, thumb }
let current = null;
let currentEntry = null;

// Display flags (initialized from persistent settings)
let spin = settings.rotate;
let wireframe = settings.wire;
let texturesOn = settings.tex;
let showRig = settings.rig;
let skeletonHelper = null;
let vfxCatalog = null;

// Animation state
const clock = new THREE.Clock();
let mixer = null;
let currentAction = null;
let animClips = {};
let selectedAnim = settings.anim;
let animPlaying = settings.animPlaying;
let animSpeed = settings.animSpeed;

window.THREE = THREE;
window.__viewer = { renderer, scene, camera, controls };
const modelRoot = new THREE.Group();
scene.add(modelRoot);

// ========================================================
// SIDEBAR RESIZING IMPLEMENTATION (Requirement 1)
// ========================================================
function applySidebarWidth(w) {
  const clamped = Math.max(260, Math.min(580, w));
  appEl.style.setProperty('--sidebar-width', `${clamped}px`);
  sidebarResizer.setAttribute('aria-valuenow', clamped);
  saveSetting('sidebarWidth', clamped);
}

if (settings.sidebarWidth) {
  applySidebarWidth(settings.sidebarWidth);
}

let isResizing = false;
sidebarResizer.addEventListener('pointerdown', (e) => {
  isResizing = true;
  sidebarResizer.classList.add('dragging');
  document.body.style.cursor = 'col-resize';
  document.body.style.userSelect = 'none';
  e.preventDefault();
});

window.addEventListener('pointermove', (e) => {
  if (!isResizing) return;
  applySidebarWidth(e.clientX);
  onWindowResize();
});

window.addEventListener('pointerup', () => {
  if (isResizing) {
    isResizing = false;
    sidebarResizer.classList.remove('dragging');
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
  }
});

sidebarResizer.addEventListener('dblclick', () => {
  applySidebarWidth(320);
  onWindowResize();
});

// Keyboard accessibility for resizer
sidebarResizer.addEventListener('keydown', (e) => {
  const currentW = parseInt(getComputedStyle(appEl).getPropertyValue('--sidebar-width')) || 320;
  if (e.key === 'ArrowLeft') {
    applySidebarWidth(currentW - 20);
    onWindowResize();
  } else if (e.key === 'ArrowRight') {
    applySidebarWidth(currentW + 20);
    onWindowResize();
  }
});

// Mobile Sidebar Drawer Toggle (Requirement 8)
function setSidebarOpen(open) {
  sidebarEl.classList.toggle('mobile-open', open);
  sidebarOverlay.classList.toggle('active', open);
  btnSidebarToggle.setAttribute('aria-expanded', String(open));
}
btnSidebarToggle.addEventListener('click', () => {
  setSidebarOpen(!sidebarEl.classList.contains('mobile-open'));
});
sidebarOverlay.addEventListener('click', () => setSidebarOpen(false));

// ========================================================
// 3D MODEL PREPARATION & BOUNDING BOX
// ========================================================
function setLoading(on, text = 'Carregando modelo…') {
  loadingText.textContent = text;
  loading.classList.toggle('hidden', !on);
}

function clearModel() {
  if (vfxCatalog) vfxCatalog.onModelChange(null);
  if (mixer) {
    mixer.stopAllAction();
    if (current) mixer.uncacheRoot(current);
    mixer = null;
  }
  currentAction = null;
  animClips = {};

  if (skeletonHelper) {
    scene.remove(skeletonHelper);
    skeletonHelper.geometry.dispose();
    skeletonHelper = null;
  }
  while (modelRoot.children.length) {
    const obj = modelRoot.children.pop();
    obj.traverse?.((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) {
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        mats.forEach((m) => {
          for (const k of ['map', 'normalMap', 'roughnessMap', 'metalnessMap']) {
            if (m[k]) m[k].dispose();
          }
          m.dispose();
        });
      }
    });
  }
}

function modelBox(root) {
  const box = new THREE.Box3();
  root.updateMatrixWorld(true);
  root.traverse((o) => {
    if (o.isSkinnedMesh) {
      o.computeBoundingBox();
      box.union(o.boundingBox.clone().applyMatrix4(o.matrixWorld));
    } else if (o.isMesh) {
      o.geometry.computeBoundingBox();
      box.union(o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld));
    }
  });
  return box;
}

function countTris(root) {
  let t = 0;
  root.traverse((o) => {
    if (o.isMesh && o.geometry) {
      if (o.geometry.index != null) t += o.geometry.index.count / 3;
      else t += o.geometry.attributes.position.count / 3;
    }
  });
  return Math.round(t);
}

// Fit the whole character (head to feet) inside the viewport with a safe
// margin. Uses the vertical FOV so the framing stays correct on tall screens.
function frameModel(model) {
  if (!model) return;
  const box = modelBox(model);
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);
  if (!Number.isFinite(size.y) || size.y <= 0) return;

  const target = new THREE.Vector3(0, size.y * 0.5, 0);
  const vFov = THREE.MathUtils.degToRad(camera.fov);
  const fitHeight = (size.y * 1.24) / (2 * Math.tan(vFov / 2));
  const fitWidth = (size.x * 1.24) / (2 * Math.tan(vFov / 2) * Math.max(camera.aspect, 0.6));
  const dist = Math.max(fitHeight, fitWidth, 2.4);

  // Slightly above eye level, three-quarter view.
  const dir = new THREE.Vector3(0.58, 0.22, 0.92).normalize();
  controls.target.copy(target);
  camera.position.copy(target).addScaledVector(dir, dist);
  camera.updateProjectionMatrix();
  controls.update();
}

function prepare(model, entry) {
  model.userData.catalogEntry = entry;
  const sceneryEntry = entry.kind === 'map' || modelCatalog === 'scenery';
  bloomPass.strength = sceneryEntry ? 0.12 : 0.9;
  bloomPass.threshold = sceneryEntry ? 1.1 : 0.55;
  bloomOn = sceneryEntry ? false : settings.bloom;
  btnBloom.classList.toggle('active', bloomOn);
  btnBloom.setAttribute('aria-pressed', String(bloomOn));
  model.traverse((o) => {
    if (o.isMesh) {
      o.castShadow = true;
      o.receiveShadow = true;
      o.frustumCulled = true;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      mats.forEach((m) => {
        m.envMapIntensity = 0.75;
        if (m.normalMap) m.normalScale.set(0.45, 0.45);
        m.side = THREE.DoubleSide;
        m.wireframe = wireframe;
        if (m.map) m.map.colorSpace = THREE.SRGBColorSpace;
        // Textures toggle state
        if (!m.userData) m.userData = {};
        m.userData.origMap = m.map;
        m.userData.origNormal = m.normalMap;
        m.userData.origRough = m.metalnessMap;
        if (!texturesOn) {
          m.map = null;
          m.normalMap = null;
          m.metalnessMap = null;
        }
        m.needsUpdate = true;
      });
    }
  });

  // Center horizontally, feet on floor
  const box = modelBox(model);
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);
  model.position.x -= center.x;
  model.position.z -= center.z;
  model.position.y -= box.min.y;
  ring.scale.setScalar(Math.max(0.9, size.x * 0.6));

  modelRoot.add(model);

  // Rig overlay
  if (skeletonHelper) {
    scene.remove(skeletonHelper);
    skeletonHelper.geometry.dispose();
    skeletonHelper = null;
  }
  const skinned = [];
  model.traverse((o) => { if (o.isSkinnedMesh) skinned.push(o); });
  if (skinned.length) {
    skeletonHelper = new THREE.SkeletonHelper(model);
    skeletonHelper.material.color.set(0x57d38c);
    skeletonHelper.material.depthTest = false;
    skeletonHelper.material.transparent = true;
    skeletonHelper.material.opacity = 0.85;
    skeletonHelper.visible = showRig;
    scene.add(skeletonHelper);

    // Record bone rest transforms
    model.traverse((o) => {
      if (o.isBone && !o.userData.restQuat) {
        o.userData.restQuat = o.quaternion.clone();
        o.userData.restPos = o.position.clone();
      }
    });

    // Animation mixer + authentic game clips
    mixer = new THREE.AnimationMixer(model);
    window.__viewer.mixer = mixer;
    loadGameAnimations(entry.id, model).then((clips) => {
      // A slow animation fetch for a previous model must not overwrite the
      // clips of the model that is loaded now.
      if (current !== model) return;
      animClips = clips || {};
      window.__viewer.animClips = animClips;
      updateAnimDropdown(animClips);
      applyAnimation(selectedAnim, 0.0);
      if (vfxCatalog) vfxCatalog.onAnimationsChange(animClips);
    }).catch((err) => {
      console.warn('Authentic animation load error:', err);
      if (current !== model) return;
      animClips = {};
      updateAnimDropdown({});
      if (vfxCatalog) vfxCatalog.onAnimationsChange({});
    });
  } else {
    mixer = null;
    animClips = {};
    updateAnimDropdown({});
    if (vfxCatalog) vfxCatalog.onAnimationsChange({});
  }

  // Camera framing
  frameModel(model);

  // Caption update (Requirement 6 - Top-Left)
  nameEl.textContent = entry.name;
  if (entry.costume) {
    costumeTagEl.textContent = entry.costume;
    costumeTagEl.style.display = 'inline-block';
  } else {
    costumeTagEl.style.display = 'none';
  }
  const tris = countTris(model);
  const nb = skinned.length ? skinned[0].skeleton.bones.length : 0;
  const sourceLabel = entry.source || entry.id;
  const texCount = entry.textures ?? 0;
  metaEl.textContent = `${sourceLabel}  ·  ${tris.toLocaleString('pt-BR')} tris  ·  ${texCount} texturas`
    + (nb ? `  ·  ${nb} ossos` : '') + '  ·  IGZ v6';

  statusEl.textContent = 'pronto';
}

function loadEntry(entry) {
  if (!entry) return Promise.resolve(null);
  currentEntry = entry;
  setLoading(true, `Carregando ${entry.name}…`);
  statusEl.textContent = 'carregando…';

  // Highlight active button in sidebar and modal
  updateActiveButtons(entry.id);

  return new Promise((resolve, reject) => {
    loader.load(entry.file, (gltf) => {
      clearModel();
      current = gltf.scene;
      prepare(current, entry);
      if (vfxCatalog) vfxCatalog.onModelChange(current);
      setLoading(false);
      resolve(gltf);
    }, (ev) => {
      if (ev.total) {
        const pct = Math.round((ev.loaded / ev.total) * 100);
        loadingText.textContent = `Carregando ${entry.name}… ${pct}%`;
      }
    }, (err) => {
      console.error(err);
      loadingText.textContent = `Falha ao carregar ${entry.name}`;
      reject(err);
    });
  });
}

function updateActiveButtons(activeId) {
  // Update sidebar buttons
  listEl.querySelectorAll('.model-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.id === activeId);
  });
  // Update parent accordion groups
  listEl.querySelectorAll('.accordion-group').forEach((group) => {
    const hasActiveChild = !!group.querySelector(`.model-btn[data-id="${activeId}"]`);
    group.classList.toggle('has-active', hasActiveChild);
    if (hasActiveChild) {
      group.classList.add('expanded');
      const header = group.querySelector('.accordion-header');
      if (header) header.setAttribute('aria-expanded', 'true');
    }
  });
  // Update gallery modal cards if open
  galleryGrid.querySelectorAll('.gallery-card').forEach((c) => {
    c.classList.toggle('active', c.dataset.id === activeId);
  });
}

// ========================================================
// CHARACTER GROUPING & ACCORDION (Requirement 1 & 3)
// ========================================================
const CATEGORY_ORDER = ['main', 'other', 'npc'];
const CATEGORY_META = {
  main: { label: 'Heróis & Vilões', icon: 'users' },
  other: { label: 'Outras', icon: 'user-round' },
  npc: { label: 'NPC Genérico', icon: 'shield' },
};

// Generic enemies, civilians and army-builder variants. These reuse the same
// character models across many costumes, so they get their own section instead
// of competing with the named roster.
const NPC_KEYWORDS = [
  'shield', 'latverian', 'polícia', 'policia', 'police_officer', 'policeman',
  'wakandaroyalguard', 'nanite_inmate', 'senator', 'ped_', 'pedf',
  'capekiller', 'whitestar', 'mercenary', 'intmerc', 'shocktrooper',
  'cyborgblade', 'detento', 'prisioneiro', 'wdb_', 'superhumaninmate',
  'escapedprisoner',
];

function categoryForGroup(group) {
  const hay = `${group.name} ${group.items.map((item) => item.id).join(' ')}`.toLowerCase();
  if (NPC_KEYWORDS.some((keyword) => hay.includes(keyword))) return 'npc';
  // Named characters with multiple costumes stay in the main roster. A single
  // variation (or an unlabelled/unknown id) goes to "Outras".
  return group.items.length > 1 ? 'main' : 'other';
}

function categoryForModel(m) {
  if (modelCatalog !== 'characters') return m.category;
  const group = characterGroups.get(m.name);
  return group ? group.category : 'other';
}

function groupModels(list) {
  const groups = new Map();
  for (const m of list) {
    const key = modelCatalog === 'characters' ? m.name : m.id;
    if (!groups.has(key)) {
      groups.set(key, {
        name: m.name,
        accent: m.accent || '#e62429',
        thumb: m.thumb,
        items: [],
      });
    }
    groups.get(key).items.push(m);
  }
  groups.forEach((group) => {
    group.category = modelCatalog === 'characters' ? categoryForGroup(group) : group.items[0].category;
  });
  return groups;
}

function catalogCategories() {
  if (modelCatalog === 'characters') return CATEGORY_ORDER.map((id) => ({ id, ...CATEGORY_META[id] }));
  const entries = catalogModels();
  return [...new Set(entries.map((m) => m.category))].map((id) => {
    const entry = entries.find((m) => m.category === id);
    const label = entry?.costume || (id.charAt(0).toUpperCase() + id.slice(1).replace(/[_-]+/g, ' '));
    return {
      id,
      label,
      icon: modelCatalog === 'scenery' ? 'map' : 'box',
    };
  });
}

function catalogEmptyMessage() {
  if (modelCatalog === 'props') {
    return propsLoading ? 'Carregando catálogo de props…' : (propsError || 'Nenhum prop encontrado.');
  }
  if (modelCatalog === 'scenery') {
    return sceneryLoading ? 'Carregando catálogo de cenários…' : (sceneryError || 'Nenhum cenário encontrado.');
  }
  return 'Nenhum personagem encontrado.';
}

function buildList(filter = '') {
  listEl.innerHTML = '';
  modelPages.hidden = true;
  modelPages.innerHTML = '';
  const q = filter.trim().toLowerCase();
  const isCards = settings.sidebarView === 'cards';
  listEl.className = `model-list ${isCards ? 'view-cards' : 'view-list'}`;

  const matchingGroups = [];
  let matchingItemsCount = 0;
  for (const group of characterGroups.values()) {
    const groupMatches = q ? group.name.toLowerCase().includes(q) : true;
    const matchingItems = group.items.filter((item) => {
      if (!q) return true;
      const hay = `${item.name} ${item.costume || ''} ${item.source || ''} ${item.id}`.toLowerCase();
      return hay.includes(q);
    });
    if (q && !groupMatches && matchingItems.length === 0) continue;
    matchingGroups.push({ group, matchingItems, groupMatches });
    matchingItemsCount += q && !groupMatches ? matchingItems.length : group.items.length;
  }

  const visibleGroups = modelCatalog === 'scenery'
    ? matchingGroups.slice(0, sceneryVisibleCount)
    : matchingGroups;

  catalogCategories().forEach((meta) => {
    const groupsInCategory = visibleGroups.filter(({ group }) => group.category === meta.id);
    if (!groupsInCategory.length) return;

    const section = document.createElement('section');
    section.className = 'category-section';
    section.dataset.category = meta.id;

    const header = document.createElement('button');
    header.type = 'button';
    header.className = 'category-header';
    header.setAttribute('aria-expanded', 'true');
    header.innerHTML = `
      <span class="category-chevron" aria-hidden="true"><i data-lucide="chevron-down"></i></span>
      <span class="category-icon" aria-hidden="true"><i data-lucide="${meta.icon}"></i></span>
      <span class="category-name">${meta.label}</span>
      <span class="category-count">${groupsInCategory.length}</span>
    `;
    header.addEventListener('click', () => {
      const collapsed = section.classList.toggle('collapsed');
      header.setAttribute('aria-expanded', String(!collapsed));
    });

    const body = document.createElement('div');
    body.className = 'category-body';

    groupsInCategory.forEach(({ group, matchingItems, groupMatches }) => {
      const itemsToRender = q && !groupMatches ? matchingItems : group.items;
      appendGroup(group, itemsToRender, body, isCards, q);
    });

    section.appendChild(header);
    section.appendChild(body);
    listEl.appendChild(section);
  });

  if (q) {
    filterCountText.textContent = `${matchingItemsCount} modelo(s) encontrados`;
  } else if (modelCatalog === 'characters') {
    filterCountText.textContent = `${characterGroups.size} personagens · ${catalogModels().length} variações`;
  } else {
    const label = modelCatalog === 'props' ? 'prop(s)' : 'cenário(s)';
    filterCountText.textContent = `${catalogModels().length} ${label}`;
  }

  if (matchingGroups.length === 0) {
    listEl.innerHTML = `<div class="vfx-empty" style="text-align:center; padding:24px 8px;">${catalogEmptyMessage()}</div>`;
  }

  if (modelCatalog === 'scenery' && visibleGroups.length < matchingGroups.length) {
    modelPages.hidden = false;
    const loadMore = document.createElement('button');
    loadMore.type = 'button';
    loadMore.className = 'vfx-load-more-btn';
    loadMore.textContent = `Mostrar mais (${visibleGroups.length} de ${matchingGroups.length})`;
    loadMore.addEventListener('click', () => {
      sceneryVisibleCount += SCENERY_PAGE_SIZE;
      buildList(searchEl.value);
    });
    modelPages.appendChild(loadMore);
  }

  refreshIcons();
}

function appendGroup(group, itemsToRender, container, isCards, q) {
  // Single item character (no accordion needed)
  if (group.items.length === 1) {
    const m = group.items[0];
    container.appendChild(createModelButton(m, isCards));
    return;
  }

  // Multiple variations -> Accordion Group (Requirement 1)
  const accGroup = document.createElement('div');
  accGroup.className = 'accordion-group';
  if (q) accGroup.classList.add('expanded'); // Auto-expand when searching

  const isCurrentActive = group.items.some((item) => currentEntry && item.id === currentEntry.id);
  if (isCurrentActive) {
    accGroup.classList.add('has-active', 'expanded');
  }

  // Header
  const accHeader = document.createElement('button');
  accHeader.className = 'accordion-header';
  accHeader.setAttribute('aria-expanded', accGroup.classList.contains('expanded'));
  accHeader.innerHTML = `
    <span class="accordion-chevron" aria-hidden="true"><i data-lucide="chevron-right"></i></span>
    ${isCards ? `
      <div class="card-thumb-wrap" style="width:36px; height:36px;">
        ${modelPreview(group, 'card-thumb')}
      </div>
    ` : `
      <span class="accordion-dot" style="--dot:${group.accent}"></span>
    `}
    <div class="accordion-title-wrap">
      <span class="accordion-name">${group.name}</span>
      <span class="accordion-badge">${group.items.length} variações</span>
    </div>
  `;

  accHeader.addEventListener('click', (e) => {
    e.stopPropagation();
    const willExpand = !accGroup.classList.contains('expanded');
    accGroup.classList.toggle('expanded', willExpand);
    accHeader.setAttribute('aria-expanded', willExpand);
    // If expanding and not active, optionally load first costume
    if (willExpand && (!currentEntry || !group.items.some((i) => i.id === currentEntry.id))) {
      loadEntry(group.items[0]);
    }
  });

  // Body
  const accBody = document.createElement('div');
  accBody.className = 'accordion-body';

  itemsToRender.forEach((m) => {
    const b = createModelButton(m, isCards, true);
    accBody.appendChild(b);
  });

  accGroup.appendChild(accHeader);
  accGroup.appendChild(accBody);
  container.appendChild(accGroup);
}

function createModelButton(m, isCards, isVariation = false) {
  const b = document.createElement('button');
  b.className = 'model-btn';
  b.dataset.id = m.id;
  if (currentEntry && m.id === currentEntry.id) b.classList.add('active');

  if (isCards) {
    // Card Mode Layout (Requirement 3):
    // [ MINIATURA ] NOME DO PERSONAGEM [tag]
    //               actor/0000 IGZ vX
    b.innerHTML = `
      <div class="card-thumb-wrap">
        ${modelPreview(m, 'card-thumb')}
      </div>
      <div class="card-info">
        <div class="card-title-row">
          <span class="card-name">${escapeHtml(m.name)}</span>
          ${m.costume ? `<span class="costume-tag">${escapeHtml(m.costume)}</span>` : ''}
        </div>
        <div class="card-sub-row">
          <span class="card-actor">${escapeHtml(m.source || m.id)}</span>
          <span class="card-format">IGZ v6</span>
          <span class="btn-meta">${m.tris ? m.tris.toLocaleString('pt-BR') + 't' : ''}</span>
        </div>
      </div>
    `;
  } else {
    // Compact List Mode
    b.innerHTML = `
      <span class="accordion-dot" style="--dot:${m.accent || '#e62429'}"></span>
      <span class="card-name" style="flex:1 1 auto;">${escapeHtml(m.name)}</span>
      ${m.costume ? `<span class="costume-tag">${escapeHtml(m.costume)}</span>` : ''}
      <span class="btn-meta">${escapeHtml(m.source || m.id)}</span>
    `;
  }

  b.addEventListener('click', (e) => {
    e.stopPropagation();
    loadEntry(m);
    // Close mobile drawer if open
    if (sidebarEl.classList.contains('mobile-open')) {
      setSidebarOpen(false);
      btnSidebarToggle.focus();
    }
  });

  return b;
}

// View toggle handlers
btnViewCards.addEventListener('click', () => {
  btnViewCards.classList.add('active');
  btnViewCards.setAttribute('aria-pressed', 'true');
  btnViewList.classList.remove('active');
  btnViewList.setAttribute('aria-pressed', 'false');
  saveSetting('sidebarView', 'cards');
  buildList(searchEl.value);
});

btnViewList.addEventListener('click', () => {
  btnViewList.classList.add('active');
  btnViewList.setAttribute('aria-pressed', 'true');
  btnViewCards.classList.remove('active');
  btnViewCards.setAttribute('aria-pressed', 'false');
  saveSetting('sidebarView', 'list');
  buildList(searchEl.value);
});

// Search input
searchEl.addEventListener('input', () => {
  const val = searchEl.value;
  sceneryVisibleCount = SCENERY_PAGE_SIZE;
  btnClearSearch.style.display = val ? 'block' : 'none';
  buildList(val);
});
btnClearSearch.addEventListener('click', () => {
  searchEl.value = '';
  sceneryVisibleCount = SCENERY_PAGE_SIZE;
  btnClearSearch.style.display = 'none';
  buildList('');
  searchEl.focus();
});

// Collapse / Expand All
let allExpanded = false;
btnCollapseAll.addEventListener('click', () => {
  allExpanded = !allExpanded;
  btnCollapseAll.textContent = allExpanded ? 'Expandir todos' : 'Recolher todos';
  listEl.querySelectorAll('.accordion-group').forEach((g) => {
    const expanded = !allExpanded;
    g.classList.toggle('expanded', expanded);
    const header = g.querySelector('.accordion-header');
    if (header) header.setAttribute('aria-expanded', String(expanded));
  });
  listEl.querySelectorAll('.category-section').forEach((section) => {
    section.classList.toggle('collapsed', allExpanded);
    const header = section.querySelector('.category-header');
    if (header) header.setAttribute('aria-expanded', String(!allExpanded));
  });
});

// ========================================================
// MODAL MANAGEMENT & ACCESSIBILITY
// ========================================================
let lastFocusedElement = null;

const mainLayoutElements = [
  document.querySelector('.topbar'),
  sidebarEl,
  sidebarResizer,
  document.getElementById('stage'),
].filter(Boolean);

function setBackgroundInert(inert) {
  mainLayoutElements.forEach((el) => {
    if (inert) el.setAttribute('inert', '');
    else el.removeAttribute('inert');
  });
}

function getOpenModal() {
  const modals = [galleryModal, vfxModal, supportModal, changelogModal, roadmapModal];
  return modals.find((m) => m && m.classList.contains('open'));
}

function openModal(modal, focusTarget) {
  lastFocusedElement = document.activeElement;
  setBackgroundInert(true);
  modal.classList.add('open');
  if (focusTarget) {
    focusTarget.focus();
  } else {
    const focusable = modal.querySelector('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])');
    if (focusable) focusable.focus();
  }
}

function closeModal(modal) {
  if (!modal) return;
  modal.classList.remove('open');
  if (!getOpenModal()) {
    setBackgroundInert(false);
  }
  if (lastFocusedElement && typeof lastFocusedElement.focus === 'function') {
    lastFocusedElement.focus();
    lastFocusedElement = null;
  }
}

function closeAnyOpenModal() {
  const open = getOpenModal();
  if (open) {
    closeModal(open);
    return true;
  }
  return false;
}

// ========================================================
// MODO GALERIA MODAL (Requirement 2)
// ========================================================
function syncGalleryCategories() {
  galleryCategorySelect.innerHTML = '<option value="all">Todas as Categorias</option>';
  catalogCategories().forEach(({ id, label }) => {
    const opt = document.createElement('option');
    opt.value = id;
    opt.textContent = label;
    galleryCategorySelect.appendChild(opt);
  });
  if (modelCatalog === 'characters') {
    const opt = document.createElement('option');
    opt.value = 'props';
    opt.textContent = 'Props & Acessórios';
    galleryCategorySelect.appendChild(opt);
  }
}

function openGalleryModal() {
  const title = document.getElementById('gallery-title');
  const copy = {
    characters: ['Galeria de Modelos 3D', 'Explore todos os personagens, uniformes e variantes extraídos de MUA2.'],
    props: ['Galeria de Props & Armas', 'Explore armas, acessórios, coletáveis e objetos comuns extraídos de MUA2.'],
    scenery: ['Galeria de Cenários', 'Explore mapas, arenas, chunks e assets de mundo extraídos de MUA2.'],
  }[modelCatalog];
  if (title) title.textContent = copy[0];
  if (gallerySubtitle) gallerySubtitle.textContent = copy[1];
  syncGalleryCategories();
  buildGalleryGrid();
  openModal(galleryModal, gallerySearch);
}

function closeGalleryModal() {
  closeModal(galleryModal);
}

function buildGalleryGrid() {
  galleryGrid.innerHTML = '';
  const q = gallerySearch.value.trim().toLowerCase();
  const cat = galleryCategorySelect.value;

  const entries = catalogModels();
  const filtered = entries.filter((m) => {
    if (q) {
      const hay = `${m.name} ${m.costume || ''} ${m.source || ''} ${m.id}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (modelCatalog === 'characters' && cat === 'props') {
      return ['baton', 'bola', 'staff', 'chain', 'waldos', 'webmace', 'tongue'].some((k) => m.id.toLowerCase().includes(k));
    }
    if (cat !== 'all') {
      return categoryForModel(m) === cat;
    }
    return true;
  });

  const visible = modelCatalog === 'scenery'
    ? filtered.slice(0, sceneryGalleryVisibleCount)
    : filtered;
  galleryStatsText.textContent = modelCatalog === 'scenery' && visible.length < filtered.length
    ? `Exibindo ${visible.length} de ${filtered.length} filtrados · ${entries.length} no total`
    : `Exibindo ${filtered.length} de ${entries.length} modelos`;

  visible.forEach((m) => {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'gallery-card';
    card.dataset.id = m.id;
    if (currentEntry && m.id === currentEntry.id) card.classList.add('active');

    card.innerHTML = `
      ${modelPreview(m, 'gallery-card-thumb')}
      <div class="gallery-card-body">
        <div class="gallery-card-title-row">
          <span class="gallery-card-name" title="${escapeHtml(m.name)}">${escapeHtml(m.name)}</span>
          ${m.costume ? `<span class="costume-tag">${escapeHtml(m.costume)}</span>` : ''}
        </div>
        <div class="gallery-card-meta">
          <span>${escapeHtml(m.source || m.id)}</span>
          <span>${m.tris ? m.tris.toLocaleString('pt-BR') + ' tris' : ''}</span>
        </div>
      </div>
    `;

    card.addEventListener('click', () => {
      loadEntry(m);
      closeGalleryModal();
    });

    galleryGrid.appendChild(card);
  });

  if (modelCatalog === 'scenery' && visible.length < filtered.length) {
    const loadMore = document.createElement('button');
    loadMore.type = 'button';
    loadMore.className = 'vfx-load-more-btn gallery-load-more';
    loadMore.textContent = `Carregar mais (${visible.length} de ${filtered.length})`;
    loadMore.addEventListener('click', () => {
      sceneryGalleryVisibleCount += SCENERY_PAGE_SIZE;
      buildGalleryGrid();
    });
    galleryGrid.appendChild(loadMore);
  }

  if (filtered.length === 0) {
    const message = entries.length === 0
      ? catalogEmptyMessage()
      : 'Nenhum modelo corresponde aos filtros aplicados.';
    galleryGrid.innerHTML = `<div class="vfx-empty" style="grid-column:1/-1; text-align:center; padding:40px;">${message}</div>`;
  }
  refreshIcons();
}

btnOpenGallery.addEventListener('click', openGalleryModal);
galleryClose.addEventListener('click', closeGalleryModal);
gallerySearch.addEventListener('input', () => {
  sceneryGalleryVisibleCount = SCENERY_PAGE_SIZE;
  buildGalleryGrid();
});
galleryCategorySelect.addEventListener('change', () => {
  sceneryGalleryVisibleCount = SCENERY_PAGE_SIZE;
  buildGalleryGrid();
});
galleryModal.addEventListener('click', (e) => {
  if (e.target === galleryModal) closeGalleryModal();
});

// ========================================================
// CHANGELOG & ROADMAP MODALS
// ========================================================
function openInfoModal(modal) {
  openModal(modal);
}
function closeInfoModal(modal) {
  closeModal(modal);
}

btnSupport.addEventListener('click', () => openInfoModal(supportModal));
supportClose.addEventListener('click', () => closeInfoModal(supportModal));
supportModal.addEventListener('click', (e) => {
  if (e.target === supportModal) closeInfoModal(supportModal);
});
btnCopyPix.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(document.getElementById('pix-key').textContent.trim());
    btnCopyPix.textContent = 'Copied';
  } catch {
    btnCopyPix.textContent = 'Select and copy';
  }
  setTimeout(() => { btnCopyPix.textContent = 'Copy'; }, 1800);
});

btnChangelog.addEventListener('click', () => openInfoModal(changelogModal));
btnRoadmap.addEventListener('click', () => openInfoModal(roadmapModal));
changelogClose.addEventListener('click', () => closeInfoModal(changelogModal));
roadmapClose.addEventListener('click', () => closeInfoModal(roadmapModal));
changelogModal.addEventListener('click', (e) => {
  if (e.target === changelogModal) closeInfoModal(changelogModal);
});
roadmapModal.addEventListener('click', (e) => {
  if (e.target === roadmapModal) closeInfoModal(roadmapModal);
});

// ========================================================
// TOPBAR NAVIGATION TABS & SIDEBAR CATALOG SWITCHING
// ========================================================
function switchSidebarTab(tab) {
  if (tab === 'vfx') {
    navBtnChars.classList.remove('active');
    navBtnProps.classList.remove('active');
    navBtnScenery.classList.remove('active');
    navBtnVfx.classList.add('active');
    navBtnChars.setAttribute('aria-pressed', 'false');
    navBtnProps.setAttribute('aria-pressed', 'false');
    navBtnScenery.setAttribute('aria-pressed', 'false');
    navBtnVfx.setAttribute('aria-pressed', 'true');
    if (modelsCatalog) modelsCatalog.hidden = true;
    if (vfxCatalogPanel) {
      vfxCatalogPanel.hidden = false;
      if (vfxCatalog) vfxCatalog.activate();
    }
  } else {
    modelCatalog = ['props', 'scenery'].includes(tab) ? tab : 'characters';
    navBtnChars.classList.toggle('active', modelCatalog === 'characters');
    navBtnProps.classList.toggle('active', modelCatalog === 'props');
    navBtnScenery.classList.toggle('active', modelCatalog === 'scenery');
    navBtnVfx.classList.remove('active');
    navBtnChars.setAttribute('aria-pressed', String(modelCatalog === 'characters'));
    navBtnProps.setAttribute('aria-pressed', String(modelCatalog === 'props'));
    navBtnScenery.setAttribute('aria-pressed', String(modelCatalog === 'scenery'));
    navBtnVfx.setAttribute('aria-pressed', 'false');
    if (modelsCatalog) modelsCatalog.hidden = false;
    if (vfxCatalogPanel) vfxCatalogPanel.hidden = true;
    const labels = {
      characters: 'MODELOS 3D',
      props: 'PROPS / ARMAS',
      scenery: 'CENÁRIOS / ARENAS',
    };
    const placeholders = {
      characters: 'Filtrar por nome, traje ou ID…',
      props: 'Filtrar por nome, categoria ou ID…',
      scenery: 'Filtrar por mapa, arena, chunk ou ID…',
    };
    const sidebarLabel = document.getElementById('catalog-sidebar-label');
    if (sidebarLabel) sidebarLabel.textContent = labels[modelCatalog];
    searchEl.placeholder = placeholders[modelCatalog];
    gallerySearch.placeholder = searchEl.placeholder;
    searchEl.value = '';
    gallerySearch.value = '';
    sceneryVisibleCount = SCENERY_PAGE_SIZE;
    sceneryGalleryVisibleCount = SCENERY_PAGE_SIZE;
    btnClearSearch.style.display = 'none';
    characterGroups = groupModels(catalogModels());
    galleryLaunchCount.textContent = catalogModels().length;
    syncGalleryCategories();
    buildList();
    if (galleryModal.classList.contains('open')) {
      buildGalleryGrid();
    }
    if (modelCatalog === 'props') loadPropsCatalog();
    if (modelCatalog === 'scenery') loadSceneryCatalog();
  }
}

navBtnChars.addEventListener('click', () => switchSidebarTab('characters'));
navBtnProps.addEventListener('click', () => switchSidebarTab('props'));
navBtnScenery.addEventListener('click', () => switchSidebarTab('scenery'));

navBtnVfx.addEventListener('click', () => {
  switchSidebarTab('vfx');
});

// ========================================================
// BOTTOM TOOLBAR CONTROLS & PERSISTENCE (Requirement 4 & 5)
// ========================================================

// 1. Auto-rotation Orbit
btnRotate.addEventListener('click', (e) => {
  spin = !spin;
  controls.autoRotate = spin;
  btnRotate.classList.toggle('active', spin);
  btnRotate.setAttribute('aria-pressed', spin);
  saveSetting('rotate', spin);
});

// 2. Wireframe
btnWire.addEventListener('click', (e) => {
  wireframe = !wireframe;
  modelRoot.traverse((o) => {
    if (o.isMesh) {
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      mats.forEach((m) => { m.wireframe = wireframe; });
    }
  });
  btnWire.classList.toggle('active', wireframe);
  btnWire.setAttribute('aria-pressed', wireframe);
  saveSetting('wire', wireframe);
});

// 3. Textures
btnTex.addEventListener('click', (e) => {
  texturesOn = !texturesOn;
  modelRoot.traverse((o) => {
    if (o.isMesh) {
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      mats.forEach((m) => {
        if (!m.userData) m.userData = {};
        if (!('origMap' in m.userData)) {
          m.userData.origMap = m.map;
          m.userData.origNormal = m.normalMap;
          m.userData.origRough = m.metalnessMap;
        }
        m.map = texturesOn ? m.userData.origMap : null;
        m.normalMap = texturesOn ? m.userData.origNormal : null;
        m.metalnessMap = texturesOn ? m.userData.origRough : null;
        m.needsUpdate = true;
      });
    }
  });
  btnTex.classList.toggle('active', texturesOn);
  btnTex.setAttribute('aria-pressed', texturesOn);
  saveSetting('tex', texturesOn);
});

// 4. Ground Grid
btnBloom.addEventListener('click', () => {
  bloomOn = !bloomOn;
  btnBloom.classList.toggle('active', bloomOn);
  btnBloom.setAttribute('aria-pressed', String(bloomOn));
  saveSetting('bloom', bloomOn);
});

btnGrid.addEventListener('click', (e) => {
  const isVisible = !grid.visible;
  grid.visible = isVisible;
  ring.visible = isVisible;
  btnGrid.classList.toggle('active', isVisible);
  btnGrid.setAttribute('aria-pressed', isVisible);
  saveSetting('grid', isVisible);
});

// 5. Skeleton Rig Helper
btnRig.addEventListener('click', (e) => {
  showRig = !showRig;
  if (skeletonHelper) skeletonHelper.visible = showRig;
  btnRig.classList.toggle('active', showRig);
  btnRig.setAttribute('aria-pressed', showRig);
  saveSetting('rig', showRig);
});

// 6. Camera Reset
btnReset.addEventListener('click', () => {
  if (!current) return;
  frameModel(current);
});

// 7. Open VFX Gallery from Toolbar
btnVfx.addEventListener('click', () => {
  if (vfxCatalog) vfxCatalog.openGalleryModal();
});

// Apply initial UI button active states from settings
btnRotate.classList.toggle('active', settings.rotate);
btnRotate.setAttribute('aria-pressed', settings.rotate);
btnWire.classList.toggle('active', settings.wire);
btnWire.setAttribute('aria-pressed', settings.wire);
btnTex.classList.toggle('active', settings.tex);
btnTex.setAttribute('aria-pressed', settings.tex);
btnGrid.classList.toggle('active', settings.grid);
btnGrid.setAttribute('aria-pressed', settings.grid);
btnRig.classList.toggle('active', settings.rig);
btnRig.setAttribute('aria-pressed', settings.rig);
grid.visible = settings.grid;
ring.visible = settings.grid;

// View toggle buttons active states
btnViewCards.classList.toggle('active', settings.sidebarView === 'cards');
btnViewCards.setAttribute('aria-pressed', settings.sidebarView === 'cards');
btnViewList.classList.toggle('active', settings.sidebarView === 'list');
btnViewList.setAttribute('aria-pressed', settings.sidebarView === 'list');

// ========================================================
// AUTHENTIC GAME ANIMATION PLAYBACK
// ========================================================
function updateAnimDropdown(clips) {
  if (!animSelect) return;
  const currentVal = selectedAnim;
  animSelect.innerHTML = '<option value="none">Bind Pose (Estático)</option>';
  const names = Object.keys(clips || {});
  for (const name of names) {
    const opt = document.createElement('option');
    opt.value = name;
    opt.textContent = name;
    animSelect.appendChild(opt);
  }
  if (clips && clips[currentVal]) {
    animSelect.value = currentVal;
  } else {
    animSelect.value = 'none';
    selectedAnim = 'none';
  }
}

function applyAnimation(name, fadeDuration = 0.35) {
  selectedAnim = name;
  saveSetting('anim', name);
  if (animSelect) animSelect.value = name;
  if (!mixer) return false;

  if (name === 'none') {
    if (currentAction) {
      currentAction.fadeOut(fadeDuration);
      currentAction = null;
    }
    if (current) {
      current.traverse((o) => {
        if (o.isBone && o.userData.restQuat) {
          o.quaternion.copy(o.userData.restQuat);
          o.position.copy(o.userData.restPos);
        }
      });
    }
    return true;
  }

  const clip = animClips[name];
  if (!clip) return false;

  const nextAction = mixer.clipAction(clip);
  if (currentAction === nextAction) return true;

  if (currentAction) {
    currentAction.fadeOut(fadeDuration);
  }
  nextAction.reset().fadeIn(fadeDuration).play();
  currentAction = nextAction;
  return true;
}

if (animSelect) {
  animSelect.value = settings.anim;
  animSelect.addEventListener('change', (e) => {
    if (e.target.value !== 'none') {
      animPlaying = true;
      saveSetting('animPlaying', true);
      updateAnimPlayButton();
    }
    applyAnimation(e.target.value);
  });
}

function updateAnimPlayButton() {
  if (!btnAnimPlay) return;
  btnAnimPlay.innerHTML = `<i data-lucide="${animPlaying ? 'pause' : 'play'}" class="chip-icon"></i>`;
  btnAnimPlay.classList.toggle('active', animPlaying);
  btnAnimPlay.setAttribute('aria-pressed', String(animPlaying));
  refreshIcons();
}

if (btnAnimPlay) {
  animPlaying = settings.animPlaying;
  updateAnimPlayButton();
  btnAnimPlay.addEventListener('click', () => {
    animPlaying = !animPlaying;
    saveSetting('animPlaying', animPlaying);
    updateAnimPlayButton();
  });
}

const speeds = [0.5, 1.0, 1.5, 2.0];
if (btnAnimSpeed) {
  animSpeed = settings.animSpeed || 1.0;
  btnAnimSpeed.textContent = `${animSpeed.toFixed(1)}x`;
  btnAnimSpeed.setAttribute('aria-label', `Velocidade da animação ${animSpeed.toFixed(1)}x`);
  btnAnimSpeed.addEventListener('click', () => {
    const next = speeds[(speeds.indexOf(animSpeed) + 1) % speeds.length];
    animSpeed = next;
    saveSetting('animSpeed', next);
    btnAnimSpeed.textContent = `${next.toFixed(1)}x`;
    btnAnimSpeed.setAttribute('aria-label', `Velocidade da animação ${next.toFixed(1)}x`);
  });
}

// ========================================================
// KEYBOARD SHORTCUTS & FOCUS TRAP
// ========================================================
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (closeAnyOpenModal()) {
      e.preventDefault();
      return;
    }
    if (sidebarEl.classList.contains('mobile-open')) {
      e.preventDefault();
      setSidebarOpen(false);
      btnSidebarToggle.focus();
      return;
    }
    if (e.target === searchEl) {
      if (searchEl.value) {
        searchEl.value = '';
        btnClearSearch.style.display = 'none';
        buildList('');
      } else {
        searchEl.blur();
      }
      return;
    }
    return;
  }

  const openDialog = getOpenModal();
  if (openDialog) {
    if (e.key === 'Tab') {
      const focusables = Array.from(openDialog.querySelectorAll('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'))
        .filter((el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden');
      if (focusables.length > 0) {
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    }
    return;
  }

  if (['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName)) return;
  if (e.target.isContentEditable) return;

  const isInteractive = e.target.closest('button, [role="button"], a');
  if (e.code === 'Space') {
    if (isInteractive) return; // allow native button/link activation
    e.preventDefault();
    btnRotate.click();
    return;
  }

  const n = Number(e.key);
  const activeEntries = catalogModels();
  if (n >= 1 && n <= 9 && activeEntries[n - 1]) {
    loadEntry(activeEntries[n - 1]);
  } else if (e.key.toLowerCase() === 'r') {
    btnReset.click();
  } else if (e.key.toLowerCase() === 'w') {
    btnWire.click();
  } else if (e.key.toLowerCase() === 'b') {
    btnRig.click();
  } else if (e.key.toLowerCase() === 't') {
    btnTex.click();
  } else if (e.key.toLowerCase() === 'g') {
    openGalleryModal();
  } else if (e.key.toLowerCase() === 'p') {
    if (btnAnimPlay) btnAnimPlay.click();
  }
});

// Window resize
function onWindowResize() {
  camera.aspect = viewport.clientWidth / viewport.clientHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(viewport.clientWidth, viewport.clientHeight);
  composer.setSize(viewport.clientWidth, viewport.clientHeight);
}
window.addEventListener('resize', onWindowResize);

// Convert every data-lucide placeholder in the static markup into an SVG icon.
refreshIcons();

// ========================================================
// ANIMATION LOOP
// ========================================================
renderer.setAnimationLoop(() => {
  const delta = clock.getDelta();
  if (mixer && animPlaying) {
    mixer.update(delta * animSpeed);
  }
  controls.update();
  if (vfxCatalog) {
    vfxCatalog.update(delta);
  }
  if (bloomOn) composer.render(delta);
  else renderer.render(scene, camera);
  vfxCatalog?.restoreCamera();
});

// VFX gallery uses the same focus trap and Escape handling as other dialogs.
vfxModal.addEventListener('click', (e) => {
  if (e.target === vfxModal) closeModal(vfxModal);
});

vfxCatalog = initVfxCatalog({
  models,
  loadModel: loadEntry,
  openModal,
  closeModal,
  refreshIcons,
  scene,
  camera,
  renderer,
  controls,
  gltfLoader: loader,
  getMixer: () => mixer,
  getCurrentAction: () => currentAction,
  getAnimPlaying: () => animPlaying,
  setAnimPlaying: (playing) => {
    animPlaying = Boolean(playing);
    saveSetting('animPlaying', animPlaying);
    updateAnimPlayButton();
  },
  getAnimClips: () => animClips,
  applyAnimation,
  getModel: () => current,
  THREE,
});
window.__vfxCatalog = vfxCatalog;

function loadPropsCatalog() {
  if (propsRequest) return propsRequest;
  propsLoading = true;
  propsRequest = fetch('assets/props/props.json?v=' + Date.now())
    .then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    })
    .then((data) => {
      propsLoading = false;
      const items = Array.isArray(data?.models) ? data.models : [];
      propModels.length = 0;
      propModels.push(...items.map((m) => {
        const category = m.category || (m.id && m.id.includes('/') ? m.id.split('/')[0] : 'props');
        const stem = (m.id && m.id.includes('/')) ? m.id.split('/').pop() : (m.id || 'prop');
        return {
          ...m,
          name: deriveDisplayName(m.id, m.name),
          category,
          file: m.file || `assets/props/${category}/${stem}.glb`,
          costume: m.costume || (category.charAt(0).toUpperCase() + category.slice(1).replace(/[_-]+/g, ' ')),
        };
      }));
      for (const p of propModels) {
        if (!models.some((existing) => existing.id === p.id)) {
          models.push(p);
        }
      }
      propsError = '';
      if (navPropsCount) navPropsCount.textContent = propModels.length;
      if (modelCatalog === 'props') {
        characterGroups = groupModels(propModels);
        galleryLaunchCount.textContent = propModels.length;
        syncGalleryCategories();
        buildList(searchEl.value);
        if (galleryModal.classList.contains('open')) {
          buildGalleryGrid();
        }
      }
      return propModels;
    })
    .catch(() => {
      propsLoading = false;
      propsError = 'Catálogo de props não encontrado ou ainda em exportação.';
      if (navPropsCount) navPropsCount.textContent = '0';
      if (modelCatalog === 'props') {
        characterGroups = groupModels([]);
        galleryLaunchCount.textContent = 0;
        syncGalleryCategories();
        buildList(searchEl.value);
        if (galleryModal.classList.contains('open')) {
          buildGalleryGrid();
        }
      }
      return [];
    });
  return propsRequest;
}

function loadSceneryCatalog() {
  if (sceneryRequest) return sceneryRequest;
  sceneryLoading = true;
  if (modelCatalog === 'scenery') buildList(searchEl.value);
  sceneryRequest = fetch('assets/scenery/scenery.json?v=' + Date.now())
    .then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    })
    .then((data) => {
      sceneryLoading = false;
      const items = Array.isArray(data?.models)
        ? [...data.models].sort((a, b) => {
          const kindOrder = Number(b.kind === 'map') - Number(a.kind === 'map');
          return kindOrder || String(a.name || a.id).localeCompare(String(b.name || b.id), 'pt-BR');
        })
        : [];
      sceneryModels.length = 0;
      sceneryModels.push(...items.map((m) => {
        const category = m.category || (m.id && m.id.includes('/') ? m.id.split('/')[0] : 'scenery');
        return {
          ...m,
          name: deriveDisplayName(m.id, m.name),
          category,
          file: m.file || `assets/scenery/${m.id}.glb`,
          costume: m.costume || (category.charAt(0).toUpperCase() + category.slice(1).replace(/[_-]+/g, ' ')),
        };
      }));
      for (const entry of sceneryModels) {
        if (!models.some((existing) => existing.id === entry.id)) models.push(entry);
      }
      sceneryError = '';
      if (navSceneryCount) navSceneryCount.textContent = sceneryModels.length;
      if (modelCatalog === 'scenery') {
        characterGroups = groupModels(sceneryModels);
        galleryLaunchCount.textContent = sceneryModels.length;
        syncGalleryCategories();
        buildList(searchEl.value);
        if (galleryModal.classList.contains('open')) buildGalleryGrid();
      }
      return sceneryModels;
    })
    .catch(() => {
      sceneryLoading = false;
      sceneryError = 'Catálogo de cenários não encontrado ou ainda em exportação.';
      if (navSceneryCount) navSceneryCount.textContent = '0';
      if (modelCatalog === 'scenery') {
        characterGroups = groupModels([]);
        galleryLaunchCount.textContent = 0;
        syncGalleryCategories();
        buildList(searchEl.value);
        if (galleryModal.classList.contains('open')) buildGalleryGrid();
      }
      return [];
    });
  return sceneryRequest;
}

// ========================================================
// BOOT
// ========================================================
async function boot() {
  const res = await fetch('assets/models/models.json?v=' + Date.now());
  const data = await res.json();
  const list = Array.isArray(data?.models) ? data.models : [];
  characterModels.push(...list);
  models.push(...characterModels);

  // Group characters by base name (Requirement 1)
  characterGroups = groupModels(characterModels);

  // Update counts
  if (navCharsCount) navCharsCount.textContent = characterModels.length;
  if (galleryLaunchCount) galleryLaunchCount.textContent = characterModels.length;

  buildList();
  if (characterModels.length > 0) {
    loadEntry(characterModels[0]);
  }
  loadPropsCatalog();
}

boot().catch((err) => {
  console.error(err);
  loadingText.textContent = 'Não foi possível carregar a lista de modelos.';
});
