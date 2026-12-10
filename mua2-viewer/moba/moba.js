import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { escapeHtml, assetUrl, getAnimationData, buildClips, combineClips } from './shared.js?v=4';

const $ = (id) => document.getElementById(id);
const viewport = $('viewport');
const loading = $('viewport-loading');
const loadingText = $('loading-text');
const characterGrid = $('character-grid');
const characterSearch = $('character-search');
const characterCount = $('character-count');
const animationList = $('animation-list');
const animationFilter = $('animation-filter');
const animationCount = $('animation-count');
const skillCards = $('skill-cards');
const skillModal = $('skill-modal');
const globalModal = $('global-modal');
const playButton = $('play-animation');
const speedButton = $('animation-speed');

const SKILL_SLOTS = [
  { id: 'passive', key: 'P', label: 'Passiva', color: '#f0b429' },
  { id: 'q', key: 'Q', label: 'Q', color: '#62d7ff' },
  { id: 'w', key: 'W', label: 'W', color: '#57d38c' },
  { id: 'e', key: 'E', label: 'E', color: '#c79cff' },
  { id: 'r', key: 'R', label: 'R', color: '#e62429' },
];

let characters = [];
let skillsData = {};
let globalMechanicsData = {};
let animationBindingsData = {};
let spidermanGroups = null;
let selectedCharacter = null;
let currentModel = null;
let currentEntry = null;
let mixer = null;
let currentAction = null;
let animClips = {};
let selectedAnimation = null;
let animationGroups = [];
let animationsLoading = false;
let animationPlaying = true;
let animationSpeed = 1;
let autoRotate = true;
let loadSerial = 0;

const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(viewport.clientWidth, viewport.clientHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.08;
renderer.outputColorSpace = THREE.SRGBColorSpace;
viewport.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x090c12);
scene.fog = new THREE.Fog(0x090c12, 12, 28);

const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.55;

const keyLight = new THREE.DirectionalLight(0xffffff, 3.1);
keyLight.position.set(3.5, 6.5, 4.5);
keyLight.castShadow = true;
keyLight.shadow.mapSize.set(1024, 1024);
keyLight.shadow.camera.near = 0.1;
keyLight.shadow.camera.far = 20;
keyLight.shadow.camera.left = -4;
keyLight.shadow.camera.right = 4;
keyLight.shadow.camera.top = 5;
keyLight.shadow.camera.bottom = -2;
keyLight.shadow.bias = -0.0008;
keyLight.shadow.normalBias = 0.02;
scene.add(keyLight);

const rimLight = new THREE.DirectionalLight(0x62d7ff, 1.25);
rimLight.position.set(-4, 3.5, -5);
scene.add(rimLight);
scene.add(new THREE.HemisphereLight(0xc8d6ff, 0x1b1e25, 0.85));

const floor = new THREE.Mesh(
  new THREE.CircleGeometry(5.5, 72),
  new THREE.MeshStandardMaterial({ color: 0x0c1018, roughness: 0.96, metalness: 0.05 }),
);
floor.rotation.x = -Math.PI / 2;
floor.position.y = -0.003;
floor.receiveShadow = true;
scene.add(floor);

const grid = new THREE.GridHelper(11, 22, 0x354055, 0x1b2230);
grid.position.y = 0;
grid.material.transparent = true;
grid.material.opacity = 0.55;
scene.add(grid);

const ring = new THREE.Mesh(
  new THREE.RingGeometry(1.25, 1.27, 96),
  new THREE.MeshBasicMaterial({ color: 0xe62429, transparent: true, opacity: 0.32, side: THREE.DoubleSide }),
);
ring.rotation.x = -Math.PI / 2;
ring.position.y = 0.002;
scene.add(ring);

const camera = new THREE.PerspectiveCamera(36, viewport.clientWidth / viewport.clientHeight, 0.05, 100);
camera.position.set(2.4, 2.0, 3.6);

const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(0, 1.0, 0);
controls.enableDamping = true;
controls.dampingFactor = 0.075;
controls.minDistance = 1.0;
controls.maxDistance = 10;
controls.maxPolarAngle = Math.PI * 0.95;
controls.autoRotate = autoRotate;
controls.autoRotateSpeed = 0.7;

const loader = new GLTFLoader();
const modelRoot = new THREE.Group();
scene.add(modelRoot);
const clock = new THREE.Clock();

function refreshIcons() {
  if (window.lucide?.createIcons) window.lucide.createIcons({ attrs: { 'stroke-width': 1.8 }, nameAttr: 'data-lucide' });
}

function setLoading(visible, text = 'Carregando personagem…') {
  loadingText.textContent = text;
  loading.classList.toggle('hidden', !visible);
}

function resize() {
  const width = viewport.clientWidth;
  const height = viewport.clientHeight;
  if (!width || !height) return;
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  renderer.setSize(width, height);
}
new ResizeObserver(resize).observe(viewport);

function disposeObject(object) {
  object.traverse((node) => {
    if (node.geometry) node.geometry.dispose();
    if (node.material) {
      const materials = Array.isArray(node.material) ? node.material : [node.material];
      for (const material of materials) {
        for (const value of Object.values(material)) {
          if (value?.isTexture) value.dispose();
        }
        material.dispose();
      }
    }
  });
}

function clearModel() {
  if (mixer) {
    mixer.stopAllAction();
    if (currentModel) mixer.uncacheRoot(currentModel);
  }
  mixer = null;
  currentAction = null;
  animClips = {};
  selectedAnimation = null;
  delete viewport.dataset.animation;
  delete viewport.dataset.sequence;
  delete viewport.dataset.sequenceDuration;
  while (modelRoot.children.length) {
    const child = modelRoot.children[0];
    modelRoot.remove(child);
    disposeObject(child);
  }
  currentModel = null;
}

function modelBox(model) {
  const box = new THREE.Box3();
  model.updateMatrixWorld(true);
  model.traverse((node) => {
    if (node.isSkinnedMesh) {
      node.computeBoundingBox();
      if (node.boundingBox) box.union(node.boundingBox.clone().applyMatrix4(node.matrixWorld));
    } else if (node.isMesh) {
      node.geometry.computeBoundingBox();
      if (node.geometry.boundingBox) box.union(node.geometry.boundingBox.clone().applyMatrix4(node.matrixWorld));
    }
  });
  return box;
}

function frameModel(model) {
  if (!model) return;
  const box = modelBox(model);
  const size = new THREE.Vector3();
  box.getSize(size);
  if (!Number.isFinite(size.y) || size.y <= 0) return;
  const target = new THREE.Vector3(0, size.y * 0.5, 0);
  const verticalFov = THREE.MathUtils.degToRad(camera.fov);
  const fitHeight = (size.y * 1.22) / (2 * Math.tan(verticalFov / 2));
  const fitWidth = (size.x * 1.22) / (2 * Math.tan(verticalFov / 2) * Math.max(camera.aspect, 0.6));
  const distance = Math.max(fitHeight, fitWidth, 2.4);
  const direction = new THREE.Vector3(0.58, 0.2, 0.92).normalize();
  controls.target.copy(target);
  camera.position.copy(target).addScaledVector(direction, distance);
  camera.updateProjectionMatrix();
  controls.update();
}

function prepareModel(model, entry) {
  model.userData.catalogEntry = entry;
  model.traverse((node) => {
    if (!node.isMesh) return;
    node.castShadow = true;
    node.receiveShadow = true;
    const materials = Array.isArray(node.material) ? node.material : [node.material];
    for (const material of materials) {
      material.envMapIntensity = 0.72;
      if (material.normalMap) material.normalScale.set(0.45, 0.45);
      material.side = THREE.DoubleSide;
      if (material.map) material.map.colorSpace = THREE.SRGBColorSpace;
      material.needsUpdate = true;
    }
  });

  const box = modelBox(model);
  const center = box.getCenter(new THREE.Vector3());
  model.position.x -= center.x;
  model.position.z -= center.z;
  model.position.y -= box.min.y;
  const size = box.getSize(new THREE.Vector3());
  ring.scale.setScalar(Math.max(0.75, size.x * 0.55));
  ring.material.color.set(entry.accent || '#e62429');
  modelRoot.add(model);
}

async function loadCharacter(entry) {
  const serial = ++loadSerial;
  selectedCharacter = entry;
  $('character-name').textContent = entry.name;
  $('character-class').textContent = skillsData[entry.id]?.class || 'Classe não definida';
  $('character-costume').textContent = entry.costume || '';
  $('character-source').textContent = entry.source || entry.id;
  document.querySelectorAll('.character-card').forEach((card) => {
    const active = card.dataset.id === entry.id;
    card.classList.toggle('active', active);
    card.setAttribute('aria-pressed', String(active));
  });
  renderSkills();
  setLoading(true, `Carregando ${entry.name}…`);
  clearModel();

  // Limpa a biblioteca do personagem anterior na hora e baixa o JSON de
  // animações em paralelo com o GLB, em vez de um esperar pelo outro.
  animationsLoading = true;
  animationGroups = [];
  animationSourceData = null;
  animationCount.textContent = '—';
  animationFilter.innerHTML = '<option value="all">Todas</option>';
  drawAnimationList();
  const dataPromise = getAnimationData(entry.id);

  loader.load(
    assetUrl(entry.file),
    async (gltf) => {
      if (serial !== loadSerial) {
        disposeObject(gltf.scene);
        return;
      }
      currentEntry = entry;
      currentModel = gltf.scene;
      prepareModel(currentModel, entry);
      mixer = new THREE.AnimationMixer(currentModel);
      const data = await dataPromise;
      if (serial !== loadSerial) return;
      animationSourceData = data;
      animClips = buildClips(data, currentModel);
      renderAnimations();
      frameModel(currentModel);
      const preferred = animClips.idle ? 'idle' : (animClips.bored_1 ? 'bored_1' : Object.keys(animClips)[0]);
      if (preferred) playAnimation(preferred);
      setLoading(false);
    },
    (event) => {
      if (serial !== loadSerial) return;
      if (event.total) loadingText.textContent = `Carregando ${entry.name}… ${Math.round((event.loaded / event.total) * 100)}%`;
    },
    (error) => {
      if (serial !== loadSerial) return;
      console.error(error);
      animationsLoading = false;
      drawAnimationList();
      loadingText.textContent = `Falha ao carregar ${entry.name}`;
      setLoading(true);
    },
  );
}

function renderCharacters(query = '') {
  const normalized = query.trim().toLowerCase();
  const filtered = characters.filter((entry) => {
    if (!normalized) return true;
    return `${entry.name} ${entry.id} ${entry.costume || ''}`.toLowerCase().includes(normalized);
  });
  characterCount.textContent = `${filtered.length}/${characters.length}`;
  characterGrid.innerHTML = '';
  if (!filtered.length) {
    characterGrid.innerHTML = '<div class="character-empty">Nenhum personagem encontrado.</div>';
    return;
  }
  const fragment = document.createDocumentFragment();
  for (const entry of filtered) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'character-card';
    card.dataset.id = entry.id;
    card.setAttribute('aria-pressed', String(selectedCharacter?.id === entry.id));
    card.classList.toggle('active', selectedCharacter?.id === entry.id);
    const avatar = entry.thumb
      ? `<img src="${escapeHtml(assetUrl(entry.thumb))}" alt="" loading="lazy">`
      : `<span>${escapeHtml(entry.name.charAt(0))}</span>`;
    card.innerHTML = `<div class="character-avatar">${avatar}</div><span>${escapeHtml(entry.name)}</span>`;
    card.addEventListener('click', () => loadCharacter(entry));
    fragment.appendChild(card);
  }
  characterGrid.appendChild(fragment);
}

function skillFor(slot) {
  return skillsData[selectedCharacter?.id]?.[slot] || null;
}

function renderSkills() {
  skillCards.innerHTML = '';
  for (const slot of SKILL_SLOTS) {
    const definition = skillFor(slot.id);
    const defined = definition?.status === 'defined';
    const card = document.createElement('button');
    card.type = 'button';
    card.className = `skill-card${defined ? '' : ' undefined'}`;
    card.style.setProperty('--skill-color', slot.color);
    card.innerHTML = `
      <span class="skill-key">${slot.key}</span>
      <span class="skill-status">${defined ? 'Definida' : 'Pendente'}</span>
      <h3>${escapeHtml(defined ? definition.name : 'Não definidas')}</h3>
      <p>${escapeHtml(defined ? definition.summary : 'Ainda não há uma skill definida para este personagem.')}</p>
    `;
    card.addEventListener('click', () => openSkillModal(slot));
    skillCards.appendChild(card);
  }
}

function bindingPlayable(value) {
  if (!value) return false;
  if (Array.isArray(value.sequence) && value.sequence.length) return value.sequence.every((name) => animClips[name]);
  if (value.clip) return !!animClips[value.clip];
  if (value.group) return animationGroups.some((group) => group.id === value.group);
  return false;
}

function bindingLabel(value) {
  if (Array.isArray(value.sequence) && value.sequence.length) return `Reproduzir sequência · ${value.sequence.length} etapas`;
  if (value.clip) return `Reproduzir ${value.clip.replace(/_/g, ' ')}`;
  const group = animationGroups.find((item) => item.id === value.group);
  return group?.sequence ? `Reproduzir sequência: ${group.label}` : `Reproduzir: ${group?.label || 'animação'}`;
}

function playBinding(value) {
  if (Array.isArray(value.sequence) && value.sequence.length) playSequence(value.sequence);
  else if (value.clip) playAnimation(value.clip);
  else if (value.group) {
    const group = animationGroups.find((item) => item.id === value.group);
    if (group) playGroup(group);
  }
  if (mixer) mixer.timeScale = animationSpeed * (value.speed || 1);
}

// Alternativas podem ser um clip (em animClips) ou um grupo (em animationGroups).
function resolveAlternative(alt) {
  if (animClips[alt]) return { clip: alt };
  if (animationGroups.some((group) => group.id === alt)) return { group: alt };
  return null;
}

function appendBindingPlayer(content, value, isAlternative = false) {
  if (value.rationale) {
    const rationale = document.createElement('p');
    rationale.className = 'binding-rationale';
    rationale.textContent = value.rationale;
    content.appendChild(rationale);
  }
  if (Array.isArray(value.sequence) && value.sequence.length) {
    const steps = document.createElement('p');
    steps.className = 'binding-steps';
    steps.textContent = value.sequence.map((name) => name.replace(/_/g, ' ')).join(' → ');
    content.appendChild(steps);
  }
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `modal-play-button${isAlternative ? ' alternative' : ''}`;
  const label = (isAlternative ? 'Alternativa: ' : '') + bindingLabel(value);
  button.innerHTML = `<i data-lucide="play" aria-hidden="true"></i><span>${escapeHtml(label)}</span>`;
  button.addEventListener('click', () => {
    skillModal.close();
    playBinding(value);
  });
  content.appendChild(button);
}

function openSkillModal(slot) {
  const definition = skillFor(slot.id);
  const defined = definition?.status === 'defined';
  $('skill-modal-key').textContent = slot.key;
  $('skill-modal-key').style.setProperty('--skill-color', slot.color);
  $('skill-modal-status').textContent = defined ? 'FICHA DE DESIGN' : 'PENDENTE DE DESIGN';
  $('skill-modal-title').textContent = defined ? definition.name : 'Não definidas';
  const content = $('skill-modal-content');
  if (!defined) {
    content.innerHTML = `
      <div class="undefined-note">
        <p>Esta skill ainda não foi definida.</p>
      </div>
      <h3>Próxima conversa</h3>
      <p>Definir o papel da ${slot.label}, o tipo de lançamento, como ela usa o cenário e com quais outras skills pode combinar.</p>
    `;
  } else {
    content.innerHTML = `
      <p>${escapeHtml(definition.description)}</p>
      <div class="tag-list">${(definition.tags || []).map((tag) => `<span class="tag">${escapeHtml(tag)}</span>`).join('')}</div>
      <h3>Combinações</h3>
      <p>${escapeHtml(definition.combos || 'Ainda não definidas.')}</p>
    `;
  }
  const binding = animationBindingsData[selectedCharacter?.id]?.skills?.[slot.id];
  if (binding) {
    const entries = binding.modes
      ? Object.entries(binding.modes).map(([mode, value]) => [mode, value])
      : [[slot.label, binding]];
    const modeLabels = { cocoon: 'casulo defensivo', combo: 'combo aéreo' };
    const playable = entries.filter(([, value]) => bindingPlayable(value));
    if (playable.length) {
      const statuses = playable.map(([, value]) => value.status);
      const heading = document.createElement('h3');
      heading.textContent = statuses.includes('preview')
        ? 'Animação candidata · preview para avaliar'
        : statuses.every((status) => status === 'mapped')
          ? 'Animação definida'
          : 'Animação sugerida · mapeamento provisório';
      content.appendChild(heading);
      for (const [mode, value] of playable) {
        if (binding.modes) {
          const note = document.createElement('p');
          note.textContent = `Modo: ${modeLabels[mode] || mode}`;
          note.style.marginTop = '8px';
          content.appendChild(note);
        }
        appendBindingPlayer(content, value);
        for (const alt of value.alternatives || []) {
          const altValue = resolveAlternative(alt);
          if (altValue) appendBindingPlayer(content, altValue, true);
        }
      }
    }
  }
  skillModal.showModal();
  refreshIcons();
}

function categoryForClip(name) {
  const value = name.toLowerCase();
  if (/^(conv|bedidle)/.test(value)) return 'Conversa';
  if (/^fusion/.test(value)) return 'Fusão';
  if (/^power/.test(value)) return 'Poder';
  if (/^(attack|ground_attack|blocking|pain|evade|getup)/.test(value)) return 'Combate';
  if (/^(run|walk|jump|idle|bored)/.test(value)) return 'Locomoção / idle';
  if (/^menu/.test(value)) return 'Menu';
  if (value === 'levelup') return 'Progressão';
  return 'Outros';
}

function groupRawAnimations(data) {
  const groups = new Map();
  for (const clip of data?.clips || []) {
    const category = categoryForClip(clip.name);
    if (!groups.has(category)) groups.set(category, []);
    groups.get(category).push({ name: clip.name, duration: clip.duration, role: /loop|idle|bored|run|walk/.test(clip.name) ? 'loop' : 'play' });
  }
  return [...groups.entries()].map(([label, clips]) => ({
    id: `raw_${label.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`,
    label,
    category: label,
    sequence: false,
    clips,
    presentation: clips.map((clip) => clip.name),
  }));
}

function groupedSpidermanAnimations() {
  if (!spidermanGroups) return [];
  return spidermanGroups.groups.map((group) => {
    if (group.type !== 'start_loop_end') {
      const role = group.type === 'loop' ? 'loop' : 'play';
      return {
        id: group.id,
        label: group.label,
        category: group.category,
        sequence: false,
        clips: (group.clips || []).map((name) => ({ name, duration: group.durations[name], role })),
        presentation: group.presentation || group.clips || [],
        note: group.notes,
      };
    }
    const clips = [];
    for (const [role, key] of [['start', 'start'], ['loop', 'loop'], ['end', 'end'], ['end', 'shared_end'], ['variant', 'variants']]) {
      for (const name of group[key] || []) clips.push({ name, duration: group.durations[name], role });
    }
    return {
      id: group.id,
      label: group.label,
      category: group.category,
      sequence: true,
      clips,
      presentation: group.presentation || clips.map((clip) => clip.name),
      note: group.notes,
    };
  });
}

function renderAnimations() {
  animationsLoading = false;
  animationGroups = selectedCharacter?.id === 'spiderman'
    ? groupedSpidermanAnimations()
    : groupRawAnimations(animationSourceData);
  const categories = [...new Set(animationGroups.map((group) => group.category || group.label))];
  animationFilter.innerHTML = '<option value="all">Todas</option>';
  for (const category of categories) {
    const option = document.createElement('option');
    option.value = category;
    option.textContent = category;
    animationFilter.appendChild(option);
  }
  animationCount.textContent = Object.keys(animClips).length;
  drawAnimationList();
}

let animationSourceData = null;

function actionsForGroup(groupId) {
  const bindings = animationBindingsData[selectedCharacter?.id];
  if (!bindings || !groupId) return [];
  const labels = [];
  const movementLabels = { idle: 'Idle', run: 'Correr', sprint: 'Correr rápido', walk: 'Andar', jump: 'Salto', jump_smash: 'Salto + impacto', return_to_base: 'Voltar à base' };
  const modeLabels = { cocoon: 'casulo', combo: 'combo aéreo' };
  for (const [key, binding] of Object.entries(bindings.movement || {})) {
    if (binding.group === groupId) labels.push(movementLabels[key] || key);
  }
  for (const [slot, binding] of Object.entries(bindings.skills || {})) {
    if (binding.group === groupId) labels.push(slot.toUpperCase());
    for (const [mode, modeBinding] of Object.entries(binding.modes || {})) {
      if (modeBinding.group === groupId) labels.push(`${slot.toUpperCase()} · ${modeLabels[mode] || mode}`);
    }
  }
  return labels;
}

function drawAnimationList() {
  const filter = animationFilter.value;
  animationList.innerHTML = '';
  if (animationsLoading) {
    animationList.innerHTML = '<div class="animation-empty">Carregando animações…</div>';
    return;
  }
  const visibleGroups = animationGroups.filter((group) => filter === 'all' || (group.category || group.label) === filter);
  if (!visibleGroups.length) {
    animationList.innerHTML = '<div class="animation-empty">Nenhuma animação disponível para este personagem.</div>';
  }
  for (const group of visibleGroups) {
    const section = document.createElement('section');
    section.className = 'animation-group';
    const header = document.createElement('div');
    header.className = 'animation-group-header';
    const heading = document.createElement('h3');
    heading.textContent = group.label;
    header.appendChild(heading);
    if (group.sequence && group.presentation?.length > 1) {
      const playAll = document.createElement('button');
      playAll.type = 'button';
      playAll.className = 'animation-play-all';
      playAll.dataset.groupId = group.id;
      playAll.classList.toggle('active', selectedAnimation === `group:${group.id}`);
      playAll.setAttribute('aria-pressed', String(selectedAnimation === `group:${group.id}`));
      playAll.textContent = 'Reproduzir tudo';
      playAll.setAttribute('aria-label', `Reproduzir tudo: ${group.label}`);
      playAll.addEventListener('click', () => playGroup(group));
      header.appendChild(playAll);
    }
    section.appendChild(header);
    const actions = actionsForGroup(group.id);
    if (actions.length) {
      const badges = document.createElement('div');
      badges.className = 'animation-action-badges';
      badges.innerHTML = actions.map((label) => `<span class="animation-action-badge">${escapeHtml(label)}</span>`).join('');
      section.appendChild(badges);
    }
    for (const clip of group.clips) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'animation-row';
      row.dataset.role = clip.role;
      row.dataset.name = clip.name;
      row.classList.toggle('active', selectedAnimation === clip.name);
      row.setAttribute('aria-pressed', String(selectedAnimation === clip.name));
      const roleLabel = { start: 'Início', loop: 'Loop', end: 'Fim', variant: 'Var.', play: 'Play' }[clip.role] || 'Play';
      const friendly = clip.name.replace(/_/g, ' ');
      row.innerHTML = `
        <span class="animation-role">${roleLabel}</span>
        <span class="animation-name"><strong>${escapeHtml(friendly)}</strong><span>${escapeHtml(clip.name)}</span></span>
        <span class="animation-duration">${Number(clip.duration || 0).toFixed(2)}s</span>
      `;
      row.addEventListener('click', () => playAnimation(clip.name));
      section.appendChild(row);
    }
    animationList.appendChild(section);
  }
  const baseSection = document.createElement('section');
  baseSection.className = 'animation-group';
  const returnClip = animationBindingsData[selectedCharacter?.id]?.movement?.return_to_base?.clip;
  if (returnClip && animClips[returnClip]) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'animation-row';
    row.dataset.role = 'play';
    row.dataset.name = returnClip;
    row.innerHTML = `
      <span class="animation-role">Play</span>
      <span class="animation-name"><strong>Retorno à base</strong><span>${escapeHtml(returnClip)}</span></span>
      <span class="animation-duration">${animClips[returnClip].duration.toFixed(2)}s</span>
    `;
    row.addEventListener('click', () => playAnimation(returnClip));
    baseSection.innerHTML = '<h3>Base / respawn</h3>';
    baseSection.appendChild(row);
  } else {
    baseSection.innerHTML = '<h3>Base / respawn</h3><div class="animation-empty">Retorno à base: não definido.</div>';
  }
  animationList.appendChild(baseSection);
}

function updatePlayButton() {
  const icon = animationPlaying ? 'pause' : 'play';
  const label = animationPlaying ? 'Pausar' : 'Reproduzir';
  playButton.innerHTML = `<i data-lucide="${icon}" aria-hidden="true"></i><span>${label}</span>`;
  playButton.setAttribute('aria-label', `${label} animação`);
  refreshIcons();
}

function startSequence(names, selectionKey) {
  if (!mixer || !names?.length) return false;
  const combined = combineClips(animClips, names);
  if (!combined.tracks.length) return false;
  mixer.stopAllAction();
  currentAction = mixer.clipAction(combined);
  currentAction.reset();
  currentAction.play();
  currentAction.paused = false;
  mixer.timeScale = animationSpeed;
  animationPlaying = true;
  selectedAnimation = selectionKey;
  viewport.dataset.animation = selectionKey;
  viewport.dataset.sequence = names.join(' → ');
  viewport.dataset.sequenceDuration = combined.duration.toFixed(3);
  document.querySelectorAll('.animation-row').forEach((row) => {
    row.classList.remove('active');
    row.setAttribute('aria-pressed', 'false');
  });
  document.querySelectorAll('.animation-play-all').forEach((button) => {
    button.classList.remove('active');
    button.setAttribute('aria-pressed', 'false');
  });
  updatePlayButton();
  return true;
}

function playGroup(group) {
  if (!group?.presentation?.length) return;
  if (!startSequence(group.presentation, `group:${group.id}`)) return;
  document.querySelectorAll('.animation-play-all').forEach((button) => {
    const active = button.dataset.groupId === group.id;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });
}

// Sequência customizada (ex.: W e R-combo), fora de uma família start/loop/end.
function playSequence(names) {
  startSequence(names, `sequence:${names.join('+')}`);
}

function playAnimation(name) {
  if (!mixer || !animClips[name]) return;
  mixer.stopAllAction();
  currentAction = mixer.clipAction(animClips[name]);
  currentAction.reset();
  currentAction.play();
  currentAction.paused = false;
  animationPlaying = true;
  selectedAnimation = name;
  viewport.dataset.animation = name;
  delete viewport.dataset.sequence;
  delete viewport.dataset.sequenceDuration;
  document.querySelectorAll('.animation-row').forEach((row) => {
    const active = row.dataset.name === name;
    row.classList.toggle('active', active);
    row.setAttribute('aria-pressed', String(active));
  });
  document.querySelectorAll('.animation-play-all').forEach((button) => {
    button.classList.remove('active');
    button.setAttribute('aria-pressed', 'false');
  });
  updatePlayButton();
}

function toggleAnimation() {
  if (!currentAction) return;
  animationPlaying = !animationPlaying;
  currentAction.paused = !animationPlaying;
  updatePlayButton();
}

function cycleSpeed() {
  const speeds = [0.5, 1, 1.5, 2];
  animationSpeed = speeds[(speeds.indexOf(animationSpeed) + 1) % speeds.length];
  if (mixer) mixer.timeScale = animationSpeed;
  speedButton.textContent = `${animationSpeed.toFixed(1)}×`;
}

function resetCamera() {
  if (currentModel) frameModel(currentModel);
}

characterSearch.addEventListener('input', () => renderCharacters(characterSearch.value));
animationFilter.addEventListener('change', drawAnimationList);
playButton.addEventListener('click', toggleAnimation);
speedButton.addEventListener('click', cycleSpeed);
$('reset-camera').addEventListener('click', resetCamera);
$('toggle-rotate').addEventListener('click', () => {
  autoRotate = !autoRotate;
  controls.autoRotate = autoRotate;
  $('toggle-rotate').classList.toggle('active', autoRotate);
  $('toggle-rotate').setAttribute('aria-pressed', String(autoRotate));
});
$('close-skill-modal').addEventListener('click', () => skillModal.close());
$('close-global-modal').addEventListener('click', () => globalModal.close());
$('open-global-mechanics').addEventListener('click', () => {
  const content = $('global-modal-content');
  content.innerHTML = Object.values(globalMechanicsData).map((mechanic) => `
    <p>${escapeHtml(mechanic.description)}</p>
    <div class="tag-list">${(mechanic.tags || []).map((tag) => `<span class="tag">${escapeHtml(tag)}</span>`).join('')}</div>
    <h3>Ativação</h3>
    <p>${escapeHtml(mechanic.trigger)}</p>
  `).join('<hr style="border:0;border-top:1px solid var(--line);margin:20px 0;">');
  globalModal.showModal();
});
skillModal.addEventListener('click', (event) => {
  if (event.target === skillModal) skillModal.close();
});
globalModal.addEventListener('click', (event) => {
  if (event.target === globalModal) globalModal.close();
});

renderer.setAnimationLoop(() => {
  const delta = Math.min(clock.getDelta(), 0.05);
  if (mixer && animationPlaying) mixer.update(delta);
  controls.update();
  renderer.render(scene, camera);
});

let playModule = null;
$('enter-play').addEventListener('click', async () => {
  if (!playModule) playModule = await import('./play.js?v=4');
  const entry = selectedCharacter || characters.find((c) => c.id === 'spiderman') || characters[0];
  await playModule.enterPlay({ entry, bindings: animationBindingsData, groups: spidermanGroups?.groups || [] });
  refreshIcons();
});
$('exit-play').addEventListener('click', () => playModule?.exitPlay());

async function boot() {
  const [modelsResponse, skillsResponse, globalResponse, bindingsResponse, groupsResponse] = await Promise.all([
    fetch('../assets/models/models.json', { cache: 'no-cache' }),
    fetch('data/skills.json', { cache: 'no-cache' }),
    fetch('data/global-mechanics.json', { cache: 'no-cache' }),
    fetch('data/animation-bindings.json', { cache: 'no-cache' }),
    fetch('../assets/animations/spiderman_groups.json', { cache: 'no-cache' }).catch(() => null),
  ]);
  const modelsData = await modelsResponse.json();
  skillsData = await skillsResponse.json();
  globalMechanicsData = await globalResponse.json();
  animationBindingsData = await bindingsResponse.json();
  if (groupsResponse?.ok) spidermanGroups = await groupsResponse.json();
  characters = (modelsData.models || [])
    .filter((entry) => String(entry.source || '').startsWith('actors/'))
    .sort((a, b) => {
      if (a.id === 'spiderman') return -1;
      if (b.id === 'spiderman') return 1;
      return a.name.localeCompare(b.name, 'pt-BR');
    });
  renderCharacters();
  const initial = characters.find((entry) => entry.id === 'spiderman') || characters[0];
  if (initial) await loadCharacter(initial);
  refreshIcons();
}

boot().catch((error) => {
  console.error(error);
  loadingText.textContent = 'Não foi possível carregar a área de criação.';
  setLoading(true);
});
