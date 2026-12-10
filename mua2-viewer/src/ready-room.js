import { ReadyRoomCatalogLoader } from './ready-room-loader.js';
import { ACTION_CATEGORY_LIST, RELATIONSHIP_STATUS } from './ready-room-data.js';
import { ActionPlaybackController } from './action-playback.js';
import { AttachmentManager } from './attachments.js';
import { buildCharacterPackage, downloadBlob } from './download.js?v=2';
import { buildAnimationCycles, resolveCycleId, mergeCycleClips } from './animation-cycles.js';

const OVERRIDES_KEY = 'mua2_ready_room_overrides_v1';
const CATEGORY_ICONS = {
  fusion: 'sparkles',
  death: 'skull',
  'hit-reactions': 'zap',
  grapple: 'hand',
  dodge: 'wind',
  defense: 'shield',
  jump: 'arrow-up-from-line',
  locomotion: 'footprints',
  heavy: 'hammer',
  combos: 'list-ordered',
  basic: 'swords',
  powers: 'sparkles',
  interactions: 'message-circle',
  idle: 'person-standing',
  unclassified: 'circle-help',
};

function formatActionName(name) {
  const label = String(name || '').replace(/_/g, ' ').trim();
  return label ? label.charAt(0).toUpperCase() + label.slice(1) : label;
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
}

function formatTime(seconds) {
  const value = Math.max(0, Number(seconds) || 0);
  const minutes = Math.floor(value / 60);
  const remainder = value - minutes * 60;
  return `${String(minutes).padStart(2, '0')}:${remainder.toFixed(3).padStart(6, '0')}`;
}

function statusClass(status) {
  if (status === RELATIONSHIP_STATUS.VERIFIED) return 'decoded';
  if (status === RELATIONSHIP_STATUS.PARTIAL) return 'partial';
  if (status === RELATIONSHIP_STATUS.UNRESOLVED) return 'error';
  return 'metadata-only';
}

function loadOverrides() {
  try {
    const parsed = JSON.parse(localStorage.getItem(OVERRIDES_KEY) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function inspectModel(model, animationData) {
  let bones = 0;
  let skins = 0;
  let skinnedMeshes = 0;
  let materialMaps = 0;
  const boneNames = new Set();
  model?.traverse((object) => {
    if (object.isBone) {
      bones += 1;
      boneNames.add(object.name);
      boneNames.add(object.name.replace(/ /g, '_'));
      boneNames.add(object.name.replace(/_/g, ' '));
    }
    if (object.isSkinnedMesh) {
      skinnedMeshes += 1;
      if (object.skeleton) skins += 1;
    }
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of materials) {
      if (!material) continue;
      for (const key of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap']) {
        if (material[key]) materialMaps += 1;
      }
    }
  });
  let animationTracksUnbound = 0;
  for (const clip of animationData?.clips || []) {
    for (const track of clip.tracks || []) {
      if (!boneNames.has(track.bone)) animationTracksUnbound += 1;
    }
  }
  return { bones, skins, skinnedMeshes, materialMaps, animationTracksUnbound };
}

export class ReadyRoomController {
  constructor(options = {}) {
    Object.assign(this, options);
    this.loader = new ReadyRoomCatalogLoader();
    this.resolver = null;
    this.characters = [];
    this.characterSet = null;
    this.selectedCharacterId = null;
    this.selectedVariantId = null;
    this.selectedVariant = null;
    this.selectedAction = null;
    this.animationData = null;
    this.validation = null;
    this.modelInspection = null;
    this.selectionToken = 0;
    this.active = false;
    this.exporting = false;
    this.showAttachments = false;
    this.showProps = true;
    this.training = false;
    this.integrityFilter = 'all';
    this.expandedCategories = new Set();
    this.attachmentMarkers = [];
    this.overrides = loadOverrides();
    this.attachmentManager = null;
    this.playback = null;
  }

  init() {
    const get = (id) => document.getElementById(id);
    this.catalogPanel = get('ready-catalog');
    this.workspace = get('ready-workspace');
    this.stage = get('stage');
    this.characterSelect = get('ready-character-select');
    this.variantSelect = get('ready-variant-select');
    this.search = get('ready-search');
    this.clearSearch = get('ready-clear-search');
    this.categorySelect = get('ready-category-select');
    this.characterThumb = get('ready-character-thumb');
    this.clearFiltersButton = get('ready-clear-filters');
    this.results = get('ready-results');
    this.loadingStatus = get('ready-loading-status');
    this.movesetList = get('ready-moveset-list');
    this.characterName = get('ready-character-name');
    this.variantName = get('ready-variant-name');
    this.readinessBadge = get('ready-readiness-badge');
    this.actionStatus = get('ready-action-status');
    this.inspector = get('ready-inspector');
    this.inspectorContent = get('ready-inspector-content');
    this.timecode = get('ready-timecode');
    this.playButton = get('ready-play');
    this.pauseButton = get('ready-pause');
    this.replayButton = get('ready-replay');
    this.speedSelect = get('ready-speed');
    this.loopCheckbox = get('ready-loop');
    this.exportMode = get('ready-export-mode');
    this.exportButton = get('ready-export-btn');
    this.exportStatus = get('ready-export-status');
    this.propsToggle = get('ready-props-toggle');
    this.attachmentsToggle = get('ready-attachments-toggle');
    this.trainingToggle = get('ready-training-toggle');
    this.inspectorToggle = get('ready-inspector-toggle');

    this.characterSelect.addEventListener('change', () => this.selectCharacter(this.characterSelect.value));
    this.variantSelect.addEventListener('change', () => this.selectCharacter(this.selectedCharacterId, this.variantSelect.value));
    this.search.addEventListener('input', () => this.renderMoveset());
    this.clearSearch.addEventListener('click', () => {
      this.search.value = '';
      this.renderMoveset();
      this.search.focus();
    });
    this.categorySelect.addEventListener('change', () => this.renderMoveset());
    this.catalogPanel.querySelectorAll('[data-ready-integrity]').forEach((button) => {
      button.addEventListener('click', () => {
        this.integrityFilter = button.dataset.readyIntegrity;
        this.catalogPanel.querySelectorAll('[data-ready-integrity]').forEach((candidate) => {
          const active = candidate === button;
          candidate.classList.toggle('active', active);
          candidate.setAttribute('aria-pressed', String(active));
        });
        this.renderMoveset();
      });
    });
    this.clearFiltersButton.addEventListener('click', () => {
      this.search.value = '';
      this.categorySelect.value = 'all';
      this.integrityFilter = 'all';
      this.catalogPanel.querySelectorAll('[data-ready-integrity]').forEach((button) => {
        const active = button.dataset.readyIntegrity === 'all';
        button.classList.toggle('active', active);
        button.setAttribute('aria-pressed', String(active));
      });
      this.renderMoveset();
      this.search.focus();
    });
    this.movesetList.addEventListener('click', (event) => {
      const categoryToggle = event.target.closest('[data-ready-category]');
      if (categoryToggle) {
        const category = categoryToggle.dataset.readyCategory;
        const panel = document.getElementById(categoryToggle.getAttribute('aria-controls'));
        const expanded = categoryToggle.getAttribute('aria-expanded') !== 'true';
        categoryToggle.setAttribute('aria-expanded', String(expanded));
        if (panel) panel.hidden = !expanded;
        if (expanded) this.expandedCategories.add(category);
        else this.expandedCategories.delete(category);
        return;
      }
      const button = event.target.closest('[data-ready-action]');
      if (!button) return;
      const action = this.characterSet?.actions.find((candidate) => candidate.name === button.dataset.readyAction);
      if (action) this.selectAction(action);
    });

    this.playButton.addEventListener('click', () => this.playback?.play());
    this.pauseButton.addEventListener('click', () => this.playback?.pause());
    this.replayButton.addEventListener('click', () => this.playback?.replay());
    this.speedSelect.addEventListener('change', () => this.playback?.setSpeed(this.speedSelect.value));
    this.loopCheckbox.addEventListener('change', () => this.playback?.setLoop(this.loopCheckbox.checked));

    get('ready-inspector-close').addEventListener('click', () => this.setInspectorOpen(false));
    this.inspectorToggle.addEventListener('click', () => this.setInspectorOpen(!this.workspace.classList.contains('inspector-open')));
    this.propsToggle.addEventListener('click', () => {
      this.showProps = !this.showProps;
      this.propsToggle.classList.toggle('active', this.showProps);
      this.propsToggle.setAttribute('aria-pressed', String(this.showProps));
      if (this.attachmentManager?.root) this.attachmentManager.root.visible = this.showProps;
    });
    this.attachmentsToggle.addEventListener('click', () => {
      this.showAttachments = !this.showAttachments;
      this.attachmentsToggle.classList.toggle('active', this.showAttachments);
      this.attachmentsToggle.setAttribute('aria-pressed', String(this.showAttachments));
      this.refreshAttachmentMarkers();
    });
    this.trainingToggle.addEventListener('click', () => {
      this.training = !this.training;
      this.trainingToggle.classList.toggle('active', this.training);
      this.trainingToggle.setAttribute('aria-pressed', String(this.training));
      this.actionStatus.textContent = this.training
        ? 'Training preview: teclas 1–9 reproduzem ações; combate, dano e colisões não estão implementados.'
        : this._headerSummary();
    });
    this.exportButton.addEventListener('click', () => this.exportPackage());
  }

  isActive() {
    return this.active;
  }

  async activate() {
    if (this.active) return;
    this.active = true;
    this.catalogPanel.hidden = false;
    this.workspace.hidden = false;
    this.stage.classList.add('ready-mode');
    this._setLoadingStatus('carregando', 'carregando');
    try {
      this.resolver = await this.loader.loadBase();
      this.characters = this.resolver.listCharacters();
      this._populateCharacters();
      const count = this.characters.filter((character) => character.hasModel).length;
      document.getElementById('nav-ready-count').textContent = count;
      const stored = this.overrides.readyCharacter;
      const defaultId = this.characters.some((character) => character.id === stored) ? stored : 'ironman';
      await this.selectCharacter(defaultId, this.overrides.readyVariant || null);
      this.onViewOffsetChange?.();
    } catch (error) {
      console.error('[Ready Room] Falha ao carregar catálogos:', error);
      this._setLoadingStatus('erro', 'erro');
      this.actionStatus.textContent = `Falha ao carregar a Ready Room: ${error.message}`;
    }
  }

  deactivate() {
    if (!this.active) return;
    this.active = false;
    this.playback?.stop();
    if (this.attachmentManager?.root) this.attachmentManager.root.visible = false;
    this.clearAttachmentMarkers();
    this.workspace.hidden = true;
    this.catalogPanel.hidden = true;
    this.stage.classList.remove('ready-mode');
    this._setLoadingStatus('inativo', 'inativo');
    this.onViewOffsetChange?.();
  }

  /** Preenche o badge da topbar em segundo plano, sem ativar a aba. */
  async preloadCount() {
    const badge = document.getElementById('nav-ready-count');
    if (!badge || !/—/.test(badge.textContent || '')) return;
    const resolver = await this.loader.loadBase();
    badge.textContent = resolver.listCharacters().filter((character) => character.hasModel).length;
  }

  _setLoadingStatus(text, state) {
    this.loadingStatus.textContent = text;
    this.loadingStatus.className = `ready-status-badge ${state || ''}`.trim();
  }

  _populateCharacters() {
    this.characterSelect.replaceChildren();
    for (const character of this.characters) {
      const option = document.createElement('option');
      option.value = character.id;
      option.textContent = character.hasModel ? character.name : `${character.name} — sem modelo`;
      option.disabled = !character.hasModel;
      this.characterSelect.append(option);
    }
    const current = this.characters.find((character) => character.id === this.selectedCharacterId);
    this.characterSelect.value = current?.id || 'ironman';
    this.characterSelect.disabled = false;
  }

  _populateVariants(characterId, preferredId = null) {
    const info = this.resolver.characterInfo[characterId];
    this.variantSelect.replaceChildren();
    for (const modelId of info?.modelIds || []) {
      const model = this.resolver.modelById.get(modelId);
      if (!model) continue;
      const option = document.createElement('option');
      option.value = model.id;
      option.textContent = `${model.name} · ${model.costume || model.id}`;
      this.variantSelect.append(option);
    }
    const variantId = preferredId && [...this.variantSelect.options].some((option) => option.value === preferredId)
      ? preferredId
      : info?.representativeModel;
    this.variantSelect.value = variantId || '';
    this.variantSelect.disabled = false;
  }

  async selectCharacter(characterId, variantId = null) {
    if (!this.resolver || !characterId) return;
    const token = ++this.selectionToken;
    this.selectedCharacterId = characterId;
    this.characterSelect.value = characterId;
    this.expandedCategories.clear();
    this.selectedAction = null;
    this.characterSet = null;
    this.validation = null;
    this._setLoadingStatus('carregando', 'loading');
    this.actionStatus.textContent = 'Carregando Character Set…';
    this.exportButton.disabled = true;
    this.renderMoveset();
    this.renderInspector();
    this.renderTransport();
    try {
      this.resolver = await this.loader.loadEffects(this.resolver);
      const info = this.resolver.characterInfo[characterId];
      if (!info) throw new Error(`Personagem não encontrado: ${characterId}`);
      this._populateVariants(characterId, variantId || this.selectedVariantId);
      const selectedId = this.variantSelect.value;
      const model = this.resolver.modelById.get(selectedId);
      if (!model) throw new Error('Variante sem modelo GLB disponível');
      this.selectedVariant = model;
      this.selectedVariantId = selectedId;
      if (model.thumb) {
        this.characterThumb.src = model.thumb;
        this.characterThumb.hidden = false;
      } else {
        this.characterThumb.hidden = true;
      }
      this.overrides.readyCharacter = characterId;
      this.overrides.readyVariant = selectedId;
      this._saveOverrides();

      await this.loadModel(model);
      if (token !== this.selectionToken) return;
      const source = await this.loader.loadAnimation(selectedId);
      if (token !== this.selectionToken) return;
      this.animationData = source?.data || null;
      this.characterSet = this.resolver.resolve(characterId, { animationData: this.animationData });
      this.modelInspection = inspectModel(this.getModel(), this.animationData);
      this.validation = this.resolver.validate(this.characterSet, this.modelInspection);

      this.playback?.dispose();
      this.attachmentManager?.dispose();
      this.attachmentManager = new AttachmentManager({
        scene: this.scene,
        model: this.getModel(),
        loader: this.gltfLoader,
        THREE: this.THREE,
      });
      this.attachmentManager.root.visible = this.showProps;
      this.equipment = [...(this.characterSet.props || [])];
      for (const variant of this.characterSet.variants) {
        if (!['attachment', 'prop'].includes(variant.role) || this.equipment.some((item) => item.id === variant.id)) continue;
        this.equipment.push({ ...variant, limitations: [] });
      }
      await Promise.all(this.equipment.map((item) => this.attachmentManager.load(item)));
      if (token !== this.selectionToken) return;
      this.playback = new ActionPlaybackController({
        scene: this.scene,
        camera: this.camera,
        gltfLoader: this.gltfLoader,
        getModel: this.getModel,
        getMixer: this.getMixer,
        getAnimClips: this.getAnimClips,
        attachmentManager: this.attachmentManager,
        textureMap: this.resolver.textureMap,
        modelMap: this.resolver.modelMap,
        soundMap: this.resolver.soundMap,
        nativeEffectFactory: this.nativeEffectFactory,
        THREE: this.THREE,
      });

      this._populateCategories();
      this.search.disabled = false;
      this.categorySelect.disabled = false;
      this.catalogPanel.querySelectorAll('[data-ready-integrity]').forEach((button) => { button.disabled = false; });
      this.characterName.textContent = this.characterSet.name;
      this.variantName.textContent = model.costume || model.id;
      this.variantName.style.display = 'inline-block';
      this._renderReadiness();
      this.actionStatus.textContent = this._headerSummary();
      this._setLoadingStatus('pronto', 'ready');
      this.exportButton.disabled = false;
      this.renderMoveset();
      this.renderInspector();
      this.renderTransport();
      this.refreshAttachmentMarkers();
      if (this.characterSet.actions.length) this.selectAction(this.characterSet.actions[0]);
    } catch (error) {
      if (token !== this.selectionToken) return;
      console.error('[Ready Room] Falha ao montar personagem:', error);
      this._setLoadingStatus('erro', 'erro');
      this.actionStatus.textContent = `Falha ao montar personagem: ${error.message}`;
      this.exportButton.disabled = true;
    }
  }

  _saveOverrides() {
    try {
      localStorage.setItem(OVERRIDES_KEY, JSON.stringify(this.overrides));
    } catch {}
  }

  _headerSummary() {
    if (!this.characterSet) return 'Aguardando seleção';
    return `${this.characterSet.actions.length} ações · ${this.characterSet.effects.length} VFX · ${this.characterSet.unresolved.length} referências pendentes`;
  }

  _renderReadiness() {
    const validation = this.validation;
    const state = validation?.gameReady ? 'ready' : validation?.blockers?.length ? 'blocked' : 'partial';
    this.readinessBadge.className = `ready-readiness-badge ${state}`;
    this.readinessBadge.textContent = validation?.gameReady ? 'Game-ready' : validation?.blockers?.length ? 'Pacote parcial' : 'Validação parcial';
  }

  _populateCategories() {
    const previous = this.categorySelect.value;
    this.categorySelect.replaceChildren(new Option('Todas as categorias', 'all'));
    for (const category of ACTION_CATEGORY_LIST) {
      const count = this.characterSet?.actionCategories?.[category.id] || 0;
      if (!count) continue;
      this.categorySelect.add(new Option(`${category.label} (${count})`, category.id));
    }
    this.categorySelect.value = [...this.categorySelect.options].some((option) => option.value === previous) ? previous : 'all';
  }

  _effectMap() {
    return new Map((this.characterSet?.effects || []).map((effect) => [effect.id, effect]));
  }

  _actionHasIssues(action) {
    const effects = this._effectMap();
    return action.effects.some((item) => {
      const effect = effects.get(item.effectId);
      return !effect || effect.status !== RELATIONSHIP_STATUS.VERIFIED || effect.dependencies?.unresolved?.length;
    });
  }

  renderMoveset() {
    if (!this.movesetList) return;
    const previousScroll = this.movesetList.scrollTop;
    this.movesetList.replaceChildren();
    if (!this.characterSet) {
      this.results.textContent = 'Nenhum personagem selecionado';
      this.clearFiltersButton.hidden = true;
      this.movesetList.innerHTML = '<div class="vfx-empty-filter">Carregue um personagem para explorar seu moveset.</div>';
      return;
    }
    const query = this.search.value.trim().toLowerCase();
    const category = this.categorySelect.value;
    const integrity = this.integrityFilter;
    const hasFilters = Boolean(query || category !== 'all' || integrity !== 'all');
    this.clearSearch.style.display = this.search.value ? 'block' : 'none';
    this.clearFiltersButton.hidden = !hasFilters;
    const actions = this.characterSet.actions.filter((action) => {
      if (category !== 'all' && action.category !== category) return false;
      if (query && !`${action.name} ${action.categoryLabel}`.toLowerCase().includes(query)) return false;
      if (integrity === 'with-vfx' && !action.effects.length) return false;
      if (integrity === 'verified' && this._actionHasIssues(action)) return false;
      if (integrity === 'partial' && !this._actionHasIssues(action)) return false;
      return true;
    });
    this.results.textContent = actions.length === this.characterSet.actions.length
      ? `${actions.length} ações disponíveis`
      : `${actions.length} de ${this.characterSet.actions.length} ações`;
    if (!actions.length) {
      this.movesetList.innerHTML = '<div class="ready-empty-state"><i data-lucide="search-x"></i><strong>Nenhuma ação encontrada</strong><span>Ajuste a busca ou limpe os filtros.</span></div>';
      this.refreshIcons();
      return;
    }
    const groups = new Map();
    for (const action of actions) {
      if (!groups.has(action.category)) groups.set(action.category, []);
      groups.get(action.category).push(action);
    }
    for (const definition of ACTION_CATEGORY_LIST) {
      const groupActions = groups.get(definition.id);
      if (!groupActions?.length) continue;
      const expanded = Boolean(query) || category === definition.id || this.expandedCategories.has(definition.id);
      const section = document.createElement('section');
      section.className = 'ready-moveset-group';
      section.classList.toggle('expanded', expanded);
      const toggleId = `ready-category-${definition.id}`;
      const panelId = `${toggleId}-panel`;
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'ready-moveset-group-toggle';
      toggle.id = toggleId;
      toggle.dataset.readyCategory = definition.id;
      toggle.setAttribute('aria-expanded', String(expanded));
      toggle.setAttribute('aria-controls', panelId);
      toggle.innerHTML = `
        <span class="ready-category-icon"><i data-lucide="${CATEGORY_ICONS[definition.id] || 'circle-help'}"></i></span>
        <span class="ready-category-copy"><strong>${escapeHtml(definition.label)}</strong><small>${groupActions.length} ${groupActions.length === 1 ? 'animação' : 'animações'}</small></span>
        <span class="ready-category-count">${groupActions.length}</span>
        <i data-lucide="chevron-down" class="ready-category-chevron" aria-hidden="true"></i>
      `;
      const list = document.createElement('div');
      list.className = 'ready-action-list';
      list.id = panelId;
      list.setAttribute('role', 'region');
      list.setAttribute('aria-labelledby', toggleId);
      list.hidden = !expanded;
      for (const action of groupActions) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'ready-action-btn';
        button.dataset.readyAction = action.name;
        button.classList.toggle('active', action.name === this.selectedAction?.name);
        const hasIssues = this._actionHasIssues(action);
        button.innerHTML = `
          <span class="vfx-status-dot ${hasIssues ? 'partial' : 'decoded'}" aria-hidden="true"></span>
          <span class="ready-action-copy">
            <span class="ready-action-name">${escapeHtml(formatActionName(action.name))}</span>
            <span class="ready-action-meta">${action.duration.toFixed(2)}s · ${action.trackCount} tracks${action.effects.length ? ` · ${action.effects.length} VFX` : ''}</span>
          </span>
          <i data-lucide="${action.name === this.selectedAction?.name ? 'pause' : 'play'}" class="ready-action-play" aria-hidden="true"></i>
        `;
        list.append(button);
      }
      section.append(toggle, list);
      this.movesetList.append(section);
    }
    this.movesetList.scrollTop = previousScroll;
    this.refreshIcons();
  }

  _actionForPlayback(action) {
    const override = this.overrides[this.characterSet.id]?.[action.name]?.effectTimings || {};
    return {
      ...action,
      effects: action.effects.map((item) => ({
        ...item,
        binding: Object.hasOwn(override, item.effectId)
          ? { ...item.binding, time: override[item.effectId], timingStatus: RELATIONSHIP_STATUS.MANUAL_OVERRIDE }
          : item.binding,
      })),
    };
  }

  selectAction(action, { autoPlay = true } = {}) {
    if (!this.characterSet || !this.playback) return;
    this.selectedAction = action;
    this.expandedCategories.add(action.category);
    const loaded = this.playback.load(this.characterSet, this._actionForPlayback(action));
    this.renderMoveset();
    this.renderTransport();
    this.renderInspector();
    this.refreshAttachmentMarkers();
    if (loaded && autoPlay) this.playback.replay();
    this.actionStatus.textContent = loaded ? `${action.name} · reprodução sincronizada` : `${action.name} · reprodução indisponível`;
  }

  renderInspector() {
    if (!this.inspectorContent) return;
    if (!this.characterSet || !this.selectedAction) {
      this.inspectorContent.innerHTML = '<div class="vfx-empty">Selecione uma ação para inspecionar seus componentes.</div>';
      return;
    }
    const action = this.selectedAction;
    const variant = this.selectedVariant;
    const effectMap = this._effectMap();
    const actionEffects = action.effects.map((item) => ({ ...item, effect: effectMap.get(item.effectId) }));
    const playbackState = this.playback?.getState();
    const tracks = playbackState?.tracks || [];
    const override = this.overrides[this.characterSet.id]?.[action.name]?.effectTimings || {};
    const propInstances = this.attachmentManager?.list?.() || [];
    const sections = [];

    sections.push(`
      <section class="ready-inspector-section" open>
        <summary>Personagem e modelo</summary>
        <h3>${escapeHtml(action.name.replace(/_/g, ' '))}</h3>
        <dl class="ready-kv">
          <dt>Character Set</dt><dd>${escapeHtml(this.characterSet.name)} (${escapeHtml(this.characterSet.id)})</dd>
          <dt>Variante</dt><dd>${escapeHtml(variant?.name || '')} · ${escapeHtml(variant?.id || '')}</dd>
          <dt>Fonte</dt><dd>${escapeHtml(variant?.source || '')}</dd>
          <dt>Rig</dt><dd>${this.modelInspection?.bones || 0} ossos · ${this.modelInspection?.skins || 0} skins</dd>
          <dt>Tracks não ligados</dt><dd>${this.modelInspection?.animationTracksUnbound || 0}</dd>
        </dl>
      </section>
    `);

    sections.push(`
      <section class="ready-inspector-section" open>
        <summary>Animação</summary>
        <dl class="ready-kv">
          <dt>Duração</dt><dd>${action.duration.toFixed(3)}s</dd>
          <dt>Tracks</dt><dd>${action.trackCount}</dd>
          <dt>Categoria</dt><dd>${escapeHtml(action.categoryLabel)}</dd>
          <dt>Classificação</dt><dd>${escapeHtml(action.classification)}</dd>
          <dt>Arquivo</dt><dd>${escapeHtml(action.source?.file || '—')}</dd>
        </dl>
      </section>
    `);

    sections.push(`
      <section class="ready-inspector-section" open>
        <summary>VFX e dependências (${actionEffects.length})</summary>
        <div class="ready-component-list">
          ${actionEffects.map(({ effect, binding }) => {
            const unresolved = effect?.dependencies?.unresolved?.length || 0;
            const timing = Object.hasOwn(override, effect?.id) ? RELATIONSHIP_STATUS.MANUAL_OVERRIDE : binding?.time === null || binding?.time < 0 ? RELATIONSHIP_STATUS.PARTIAL : RELATIONSHIP_STATUS.VERIFIED;
            return `<div class="ready-component-row">
              <div><strong>${escapeHtml(effect?.name || effect?.id || 'Efeito ausente')}</strong><small>${escapeHtml(effect?.id || '')}</small></div>
              <span class="vfx-badge status-${statusClass(effect?.status || RELATIONSHIP_STATUS.UNRESOLVED)}">${escapeHtml(effect?.status || 'Unresolved')}</span>
              <small>trigger ${binding?.time ?? '—'} · ${unresolved} pendências · timing ${escapeHtml(timing)}</small>
            </div>`;
          }).join('') || '<p>Nenhum VFX autêntico vinculado a este clip.</p>'}
        </div>
        ${actionEffects.map(({ effect, binding }) => effect ? `
          <div class="ready-override-row">
            <label for="override-${escapeHtml(effect.id)}">Override manual de tempo — ${escapeHtml(effect.id)}</label>
            <input id="override-${escapeHtml(effect.id)}" class="ready-input" type="number" min="0" step="0.001" value="${Object.hasOwn(override, effect.id) ? override[effect.id] : (binding?.time ?? 0)}" data-override-effect="${escapeHtml(effect.id)}">
            <button class="ready-small-btn" type="button" data-apply-override="${escapeHtml(effect.id)}">Aplicar</button>
            <button class="ready-small-btn" type="button" data-clear-override="${escapeHtml(effect.id)}">Reverter</button>
          </div>` : '').join('')}
      </section>
    `);

    sections.push(`
      <section class="ready-inspector-section">
        <summary>Props e equipamentos (${propInstances.length})</summary>
        <div class="ready-component-list">
          ${propInstances.map((instance) => `<div class="ready-component-row">
            <div><strong>${escapeHtml(instance.prop.name)}</strong><small>${escapeHtml(instance.id)} · ${escapeHtml(instance.status)}</small></div>
            <label><input type="checkbox" data-prop-visible="${escapeHtml(instance.id)}" ${instance.visible ? 'checked' : ''}> visível</label>
          </div>
          <div class="ready-override-row">
            <label>Osso manual — ${escapeHtml(instance.id)}</label>
            <input class="ready-input" type="text" value="${escapeHtml(instance.bone?.name || '')}" placeholder="Bip01 R Hand" data-prop-bone="${escapeHtml(instance.id)}">
            <button class="ready-small-btn" type="button" data-attach-prop="${escapeHtml(instance.id)}">Vincular</button>
            <button class="ready-small-btn" type="button" data-detach-prop="${escapeHtml(instance.id)}">Desvincular</button>
          </div>
          <div class="ready-override-row">
            <label>Posição local X / Y / Z</label>
            <input class="ready-input" type="number" step="0.01" value="${instance.transform?.position?.[0] || 0}" data-prop-position="${escapeHtml(instance.id)}:0">
            <input class="ready-input" type="number" step="0.01" value="${instance.transform?.position?.[1] || 0}" data-prop-position="${escapeHtml(instance.id)}:1">
            <input class="ready-input" type="number" step="0.01" value="${instance.transform?.position?.[2] || 0}" data-prop-position="${escapeHtml(instance.id)}:2">
          </div>`).join('') || '<p>Nenhum prop resolvido para este Character Set.</p>'}
        </div>
      </section>
    `);

    const attachmentTracks = tracks.filter((track) => track.kind === 'attachments');
    sections.push(`
      <section class="ready-inspector-section">
        <summary>Attachments (${attachmentTracks.length})</summary>
        <div class="ready-component-list">
          ${attachmentTracks.map((track) => `<div class="ready-component-row"><div><strong>${escapeHtml(track.label)}</strong><small>${escapeHtml(track.worker?.effect?.id || '')}</small></div><span class="vfx-badge status-${statusClass(track.status)}">${escapeHtml(track.status)}</span></div>`).join('') || '<p>Nenhum attachment resolvido nesta ação.</p>'}
        </div>
      </section>
    `);

    const eventTracks = tracks.filter((track) => ['audio', 'camera-shake', 'gameplay'].includes(track.kind));
    sections.push(`
      <section class="ready-inspector-section">
        <summary>Áudio, shake e eventos (${eventTracks.length})</summary>
        <div class="ready-component-list">
          ${eventTracks.map((track) => `<div class="ready-component-row"><div><strong>${escapeHtml(track.label)}</strong><small>${escapeHtml(track.kind)} · ${track.start.toFixed(3)}s</small></div><span class="vfx-badge status-${statusClass(track.status)}">${escapeHtml(track.status)}</span></div>`).join('') || '<p>Nenhum evento temporal conhecido.</p>'}
        </div>
      </section>
    `);

    sections.push(`
      <section class="ready-inspector-section" id="ready-provenance">
        <summary>Proveniência</summary>
        <pre>${escapeHtml(JSON.stringify(this.characterSet.provenance, null, 2))}</pre>
      </section>
    `);

    sections.push(`
      <section class="ready-inspector-section" open>
        <summary>Validação</summary>
        <dl class="ready-kv">
          <dt>Disponíveis</dt><dd>${this.validation?.counts?.clips || 0} clips · ${this.validation?.counts?.effects || 0} VFX · ${this.validation?.counts?.props || 0} props</dd>
          <dt>Pendentes</dt><dd>${this.validation?.counts?.unresolvedDependencies || 0} dependências · ${this.validation?.counts?.unresolvedActions || 0} ações</dd>
        </dl>
        ${(this.validation?.blockers || []).map((issue) => `<div class="ready-validation-row blocker">● ${escapeHtml(issue.code)}${issue.count ? ` (${issue.count})` : ''}</div>`).join('')}
        ${(this.validation?.warnings || []).map((issue) => `<div class="ready-validation-row warning">● ${escapeHtml(issue.code)}${issue.count ? ` (${issue.count})` : ''}</div>`).join('')}
      </section>
    `);

    this.inspectorContent.innerHTML = sections.join('');
    this.inspectorContent.querySelectorAll('[data-apply-override]').forEach((button) => {
      button.addEventListener('click', () => {
        const id = button.dataset.applyOverride;
        const input = this.inspectorContent.querySelector(`[data-override-effect="${CSS.escape(id)}"]`);
        const value = Number(input.value);
        if (!Number.isFinite(value) || value < 0) return;
        this.overrides[this.characterSet.id] ||= {};
        this.overrides[this.characterSet.id][action.name] ||= {};
        this.overrides[this.characterSet.id][action.name].effectTimings ||= {};
        this.overrides[this.characterSet.id][action.name].effectTimings[id] = value;
        this._saveOverrides();
        this.selectAction(action);
      });
    });
    this.inspectorContent.querySelectorAll('[data-clear-override]').forEach((button) => {
      button.addEventListener('click', () => {
        const id = button.dataset.clearOverride;
        const timings = this.overrides[this.characterSet.id]?.[action.name]?.effectTimings;
        if (timings) delete timings[id];
        this._saveOverrides();
        this.selectAction(action);
      });
    });
    this.inspectorContent.querySelectorAll('[data-prop-visible]').forEach((input) => {
      input.addEventListener('change', () => this.attachmentManager.setVisible(input.dataset.propVisible, input.checked));
    });
    this.inspectorContent.querySelectorAll('[data-attach-prop]').forEach((button) => {
      button.addEventListener('click', () => {
        const id = button.dataset.attachProp;
        const boneInput = this.inspectorContent.querySelector(`[data-prop-bone="${CSS.escape(id)}"]`);
        this.attachmentManager.attach(id, boneInput.value.trim());
        this.renderInspector();
      });
    });
    this.inspectorContent.querySelectorAll('[data-detach-prop]').forEach((button) => {
      button.addEventListener('click', () => {
        this.attachmentManager.detach(button.dataset.detachProp);
        this.renderInspector();
      });
    });
    this.inspectorContent.querySelectorAll('[data-prop-position]').forEach((input) => {
      input.addEventListener('change', () => {
        const [id, axisText] = input.dataset.propPosition.split(':');
        const instance = this.attachmentManager.instances.get(id);
        if (!instance) return;
        const position = [...instance.transform.position];
        position[Number(axisText)] = Number(input.value) || 0;
        this.attachmentManager.setTransform(id, { position });
      });
    });
    this.refreshIcons();
  }

  renderTransport() {
    const state = this.playback?.getState();
    const available = Boolean(state?.actionName);
    this.playButton.disabled = !available;
    this.pauseButton.disabled = !available;
    this.replayButton.disabled = !available;
    this.speedSelect.value = String(state?.speed || 1);
    this.loopCheckbox.checked = state?.loop !== false;
    this.updateTransportFrame(state);
  }

  updateTransportFrame(state = this.playback?.getState()) {
    if (!state) return;
    this.timecode.textContent = `${formatTime(state.time)} / ${formatTime(state.duration)}`;
    this.playButton.classList.remove('active');
    this.pauseButton.classList.toggle('active', state.playing);
  }

  refreshAttachmentMarkers() {
    this.clearAttachmentMarkers();
    if (!this.showAttachments || !this.playback || !this.THREE) return;
    const seen = new Set();
    for (const worker of this.playback.workers) {
      const bone = worker.runtime.attachmentBone;
      if (!bone || seen.has(bone.uuid)) continue;
      seen.add(bone.uuid);
      const geometry = new this.THREE.SphereGeometry(0.035, 10, 8);
      const material = new this.THREE.MeshBasicMaterial({ color: worker.runtime.boneMissing ? 0xf0b429 : 0x57d38c, depthTest: false });
      const marker = new this.THREE.Mesh(geometry, material);
      marker.renderOrder = 10000;
      bone.add(marker);
      this.attachmentMarkers.push(marker);
    }
  }

  clearAttachmentMarkers() {
    for (const marker of this.attachmentMarkers) {
      marker.parent?.remove(marker);
      marker.geometry?.dispose();
      marker.material?.dispose();
    }
    this.attachmentMarkers = [];
  }

  setInspectorOpen(open) {
    this.workspace.classList.toggle('inspector-open', open);
    this.workspace.classList.toggle('inspector-closed', !open);
    this.inspectorToggle.classList.toggle('active', open);
    this.inspectorToggle.setAttribute('aria-pressed', String(open));
  }

  handleKeydown(event) {
    if (/^[1-9]$/.test(event.key)) {
      if (!this.training) return true;
      const action = this.characterSet?.actions[Number(event.key) - 1];
      if (!action) return true;
      event.preventDefault();
      this.selectAction(action);
      return true;
    }
    if (event.key.toLowerCase() === 'p' && this.playback) {
      event.preventDefault();
      if (this.playback.playing) this.playback.pause();
      else this.playback.play();
      return true;
    }
    return false;
  }

  async _verifyGlb(buffer, expectedClips) {
    return new Promise((resolve, reject) => {
      this.gltfLoader.parse(buffer, '', (gltf) => {
        const names = (gltf.animations || []).map((clip) => clip.name);
        const missing = expectedClips.filter((name) => !names.includes(name));
        if (missing.length) {
          reject(new Error(`GLB reimportado sem clips: ${missing.join(', ')}`));
          return;
        }
        resolve({ clips: names.length, skins: (gltf.parser.json.skins || []).length });
      }, reject);
    });
  }

  async exportPackage() {
    if (!this.characterSet || !this.selectedVariant || this.exporting) return;
    const mode = this.exportMode.value;
    if (mode === 'action' && !this.selectedAction) {
      this.exportStatus.textContent = 'Selecione uma ação para exportar este modo.';
      return;
    }
    this.exporting = true;
    this.exportButton.disabled = true;
    this.exportStatus.textContent = `Exportando ${mode}…`;
    try {
      // "Ação selecionada" de um ciclo início→loop→fim exporta as fases
      // fundidas em um único clip (loop uma vez), não só a fase do nome.
      let mergedActionClip = null;
      if (mode === 'action' && this.animationData) {
        const rawByName = new Map((this.animationData.clips || []).map((clip) => [clip.name, clip]));
        const cycleIndex = buildAnimationCycles(rawByName.keys());
        const cycleId = resolveCycleId(cycleIndex, this.selectedAction?.name);
        if (cycleId) mergedActionClip = mergeCycleClips(rawByName, cycleIndex.byId.get(cycleId));
      }
      const zip = await buildCharacterPackage(this.characterSet, {
        mode,
        modelFile: this.selectedVariant.file,
        animationData: this.animationData,
        action: this.selectedAction,
        mergedActionClip,
        validation: this.validation,
        verifyGlb: (buffer, clips) => this._verifyGlb(buffer, clips),
        onProgress: (progress) => {
          this.exportStatus.textContent = `Exportando ${progress.phase}… ${progress.completed}/${progress.total}`;
        },
      });
      downloadBlob(zip, `${this.characterSet.id}_${mode}.zip`);
      this.exportStatus.textContent = `Exportação concluída e GLB reimportado: ${this.characterSet.id}_${mode}.zip`;
    } catch (error) {
      console.error('[Ready Room] Falha na exportação:', error);
      this.exportStatus.textContent = `Falha na exportação: ${error.message}`;
    } finally {
      this.exporting = false;
      this.exportButton.disabled = false;
    }
  }

  update(delta) {
    if (!this.active || !this.playback) return;
    const state = this.playback.update(delta);
    this.updateTransportFrame(state);
  }

  restoreCamera() {
    this.playback?.restoreCamera();
  }
}

export function initReadyRoom(options) {
  const controller = new ReadyRoomController(options);
  controller.init();
  return controller;
}
