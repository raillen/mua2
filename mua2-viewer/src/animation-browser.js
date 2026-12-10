/**
 * Navegador de animações do viewer MUA2.
 *
 * Substitui o <select> plano de clipes por uma lista com busca, grupos por
 * sistema de animação, transporte (anterior/play/próxima/loop/velocidade) e
 * timeline. O estado de reprodução continua morando em main.js; este módulo
 * apenas renderiza a interface e encaminha a intenção do usuário pelos
 * callbacks.
 */

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]));

/** 0:01.13 — tempo de reprodução com centésimos. */
function formatTime(seconds) {
  const total = Math.max(0, Number(seconds) || 0);
  const mins = Math.floor(total / 60);
  const secs = Math.floor(total % 60);
  const cents = Math.floor((total * 100) % 100);
  return `${mins}:${String(secs).padStart(2, '0')}.${String(cents).padStart(2, '0')}`;
}

/** 1.13s — duração curta para badges. */
function formatDuration(seconds) {
  const total = Math.max(0, Number(seconds) || 0);
  return `${total.toFixed(2)}s`;
}

/** `power_3_start` → `power 3 start`. */
function displayClipName(name) {
  return String(name || '').replace(/_+/g, ' ').trim() || String(name || '');
}

/**
 * Os clipes do MUA2 são nomeados por sistema (`power_3_loop`,
 * `fusion_attack_tornado_start`, `attack_light1`). Agrupar pelo prefixo deixa
 * a lista tão escaneável quanto os blocos numéricos do MUA3.
 */
const CLIP_GROUPS = [
  ['Poderes', /^power/i],
  ['Ataques', /^(attack|ground|kick|lunge|spin|knockdown|knockaway|sprawl|death|slidepain)/i],
  ['Agarrões', /^(grapple|grabbed|grab|pushpull|pull|throw)/i],
  ['Fusões', /^fusion/i],
  ['Salto', /^(jump|jumpdouble)/i],
  ['Locomoção', /^(run|walk|sprint|step)/i],
  ['Voo', /^(fly|flying)/i],
  ['Esquivas', /^evade/i],
  ['Defesa', /^(block|pain|guard)/i],
  ['Levantar', /^getup/i],
  ['Idle e menu', /^(idle|bored|menu|bedidle)/i],
  ['Conversas', /^conv/i],
  ['Interação', /^(pickup|use|interact)/i],
  ['Progressão', /^levelup/i],
];
const GROUP_ORDER = [...CLIP_GROUPS.map(([label]) => label), 'Outros clipes'];

function clipGroup(name) {
  for (const [label, pattern] of CLIP_GROUPS) {
    if (pattern.test(name)) return label;
  }
  return 'Outros clipes';
}

export function initAnimationBrowser(adapter) {
  const {
    THREE,
    getClips,
    getMixer,
    getCurrentAction,
    getSelected,
    applyAnimation,
    isPlaying,
    setPlaying,
    isLooping,
    setLooping,
    getSpeed,
    getCycles,
    getCycleInfo,
    refreshIcons,
    onOpenChange,
  } = adapter;

  const dock = document.getElementById('anim-dock');
  const btnList = document.getElementById('btn-anim-list');
  const btnPrev = document.getElementById('btn-anim-prev');
  const btnNext = document.getElementById('btn-anim-next');
  const btnPlayTop = document.getElementById('btn-anim-play');
  const btnSpeedTop = document.getElementById('btn-anim-speed');
  if (!dock || !btnList) return null;

  const nowName = document.getElementById('anim-now-name');
  const nowCount = document.getElementById('anim-now-count');
  const dockCount = document.getElementById('anim-dock-count');
  const dockClose = document.getElementById('anim-dock-close');
  const searchInput = document.getElementById('anim-dock-search');
  const searchClear = document.getElementById('anim-dock-clear');
  const listEl = document.getElementById('anim-dock-list');
  const resultText = document.getElementById('anim-dock-results');
  const scrubber = document.getElementById('anim-scrubber');
  const timeCurrent = document.getElementById('anim-time-current');
  const timeTotal = document.getElementById('anim-time-total');
  const btnPrevDock = document.getElementById('anim-dock-prev');
  const btnPlayDock = document.getElementById('anim-dock-play');
  const btnNextDock = document.getElementById('anim-dock-next');
  const btnLoop = document.getElementById('anim-dock-loop');
  const btnSpeedDock = document.getElementById('anim-dock-speed');

  let orderedNames = []; // IDs das entradas (clip avulso ou ciclo)
  let entries = [];
  let query = '';
  let open = false;
  let loading = false;
  let scrubbing = false;
  let lastScrubValue = -1;
  let lastTimeText = '';
  let lastTotalText = '';

  // ---------------------------------------------------------------
  // Lista: busca + grupos por bloco de ID
  // ---------------------------------------------------------------
  const PHASE_LABELS = { start: 'início', loop: 'loop', end: 'fim' };

  function cyclePhasesLabel(def) {
    return [
      def.start ? PHASE_LABELS.start : null,
      def.loop ? PHASE_LABELS.loop : null,
      def.end ? PHASE_LABELS.end : null,
    ].filter(Boolean).join(' → ');
  }

  /** Entradas da lista: ciclos viram uma linha só; o restante, clips avulsos. */
  function buildEntries() {
    const clips = getClips() || {};
    const index = getCycles?.() || null;
    const consumed = index?.consumed || new Set();
    const list = [];
    for (const name of Object.keys(clips)) {
      if (consumed.has(name)) continue;
      // Clip completo que divide o nome com um ciclo (ex.: power_2): entrada
      // própria que toca só o clip cru, não o ciclo.
      list.push({
        id: name, cycle: null, parts: [name],
        duration: clips[name]?.duration || 0,
        variantOfCycle: Boolean(index?.byId.has(name)),
      });
    }
    if (index) {
      for (const def of index.cycles) {
        list.push({
          id: def.id,
          cycle: def,
          parts: def.parts,
          duration: def.parts.reduce((sum, part) => sum + (clips[part]?.duration || 0), 0),
        });
      }
    }
    return list;
  }

  function visibleEntries() {
    if (!query) return entries;
    return entries.filter((entry) => {
      const haystack = [entry.id, ...entry.parts, displayClipName(entry.id), entry.parts.map(displayClipName).join(' ')]
        .join(' ').toLowerCase();
      return haystack.includes(query);
    });
  }

  function renderList() {
    if (!listEl) return;
    const visible = visibleEntries();
    listEl.innerHTML = '';

    if (resultText) {
      resultText.textContent = loading
        ? 'Carregando animações…'
        : query
          ? `${visible.length} de ${entries.length} animações`
          : `${entries.length} animações`;
    }

    if (loading) {
      listEl.innerHTML = '<div class="anim-dock-empty anim-dock-loading"><span class="anim-spinner" aria-hidden="true"></span>Decodificando animações do jogo…</div>';
      return;
    }
    if (!orderedNames.length) {
      listEl.innerHTML = '<div class="anim-dock-empty">Nenhuma animação carregada para este modelo.</div>';
      refreshIcons?.();
      return;
    }
    if (!visible.length) {
      listEl.innerHTML = `<div class="anim-dock-empty">Nenhum resultado para “${escapeHtml(query)}”.</div>`;
      refreshIcons?.();
      return;
    }

    const groups = new Map();
    for (const entry of visible) {
      const label = clipGroup(entry.id);
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label).push(entry);
    }

    const selected = getSelected();
    const activeCycle = getCycleInfo?.() || null;
    const isActiveEntry = (entry) => (activeCycle
      ? Boolean(entry.cycle) && entry.id === activeCycle.id
      : !entry.cycle && entry.id === selected);
    for (const label of GROUP_ORDER) {
      const items = groups.get(label);
      if (!items?.length) continue;
      const section = document.createElement('section');
      section.className = 'anim-group';
      section.dataset.group = label;

      const header = document.createElement('button');
      header.type = 'button';
      header.className = 'anim-group-header';
      header.setAttribute('aria-expanded', 'true');
      header.innerHTML = `
        <i data-lucide="chevron-down" class="anim-group-chevron" aria-hidden="true"></i>
        <span class="anim-group-label">${escapeHtml(label)}</span>
        <span class="anim-group-count">${items.length}</span>
      `;
      header.addEventListener('click', () => {
        const collapsed = section.classList.toggle('collapsed');
        header.setAttribute('aria-expanded', String(!collapsed));
      });

      const body = document.createElement('div');
      body.className = 'anim-group-body';
      body.setAttribute('role', 'list');

      for (const entry of items) {
        const { id, cycle } = entry;
        const display = displayClipName(id);
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'anim-item';
        row.dataset.name = id;
        row.dataset.kind = cycle ? 'cycle' : 'clip';
        row.setAttribute('role', 'listitem');
        row.title = cycle ? entry.parts.join(' → ') : id;
        const active = isActiveEntry(entry);
        if (active) row.classList.add('active');
        const badge = cycle
          ? cyclePhasesLabel(cycle)
          : entry.variantOfCycle ? 'clip completo' : null;
        row.innerHTML = `
          <span class="anim-item-icon" aria-hidden="true"><i data-lucide="${active ? 'volume-2' : 'play'}"></i></span>
          <span class="anim-item-name">${escapeHtml(display)}${badge ? `<span class="anim-item-cycle">${escapeHtml(badge)}</span>` : ''}</span>
          <span class="anim-item-duration">${formatDuration(entry.duration)}</span>
        `;
        row.addEventListener('click', () => select(entry));
        body.appendChild(row);
      }

      section.appendChild(header);
      section.appendChild(body);
      listEl.appendChild(section);
    }
    refreshIcons?.();
  }

  function markActiveRow() {
    const selected = getSelected();
    const cycleInfo = getCycleInfo?.() || null;
    listEl?.querySelectorAll('.anim-item').forEach((row) => {
      const active = cycleInfo
        ? row.dataset.kind === 'cycle' && row.dataset.name === cycleInfo.id
        : row.dataset.kind === 'clip' && row.dataset.name === selected;
      row.classList.toggle('active', active);
      const icon = row.querySelector('.anim-item-icon');
      if (icon) icon.innerHTML = `<i data-lucide="${active ? 'volume-2' : 'play'}"></i>`;
    });
    refreshIcons?.();
  }

  function scrollActiveIntoView() {
    listEl?.querySelector('.anim-item.active')?.scrollIntoView({ block: 'nearest' });
  }

  // ---------------------------------------------------------------
  // Seleção e transporte
  // ---------------------------------------------------------------
  function select(entryOrId) {
    const entry = typeof entryOrId === 'string'
      ? entries.find((item) => item.id === entryOrId && item.cycle) || entries.find((item) => item.id === entryOrId)
      : entryOrId;
    if (!entry) return;
    applyAnimation(entry.id, undefined, entry.variantOfCycle ? { clipOnly: true } : undefined);
    setPlaying(true);
    sync();
    scrollActiveIntoView();
  }

  function step(delta) {
    if (!entries.length) return;
    const cycleInfo = getCycleInfo?.() || null;
    const selected = getSelected();
    const idx = entries.findIndex((entry) => (cycleInfo
      ? Boolean(entry.cycle) && entry.id === cycleInfo.id
      : !entry.cycle && entry.id === selected));
    const next = idx === -1
      ? (delta > 0 ? 0 : entries.length - 1)
      : (idx + delta + entries.length) % entries.length;
    select(entries[next]);
  }

  function togglePlaying() {
    btnPlayTop?.click();
  }

  // ---------------------------------------------------------------
  // Sincronização com o estado de main.js
  // ---------------------------------------------------------------
  function sync() {
    const clips = getClips() || {};
    const count = Object.keys(clips).length;
    const selected = getSelected();
    const action = getCurrentAction();
    const playing = isPlaying();
    const looping = isLooping();
    const speed = getSpeed();

    const cycleInfo = getCycleInfo?.() || null;
    if (nowName) {
      nowName.textContent = cycleInfo
        ? `${displayClipName(cycleInfo.id)} · ${PHASE_LABELS[cycleInfo.segmentRole] || cycleInfo.segmentRole}`
        : selected && selected !== 'none' && clips[selected]
          ? displayClipName(selected)
          : 'Bind Pose';
    }
    const entryCount = entries.length || count;
    if (nowCount) nowCount.textContent = loading ? 'carregando…' : (entryCount ? `${entryCount} animações` : 'sem clipes');
    if (dockCount) dockCount.textContent = String(entryCount);

    const hasClip = Boolean(action && selected !== 'none');
    for (const btn of [btnPrev, btnNext, btnPrevDock, btnNextDock]) {
      if (btn) btn.disabled = !orderedNames.length;
    }
    if (btnPlayDock) {
      btnPlayDock.disabled = !count;
      btnPlayDock.innerHTML = `<i data-lucide="${playing ? 'pause' : 'play'}"></i><span>${playing ? 'Pause' : 'Play'}</span>`;
      btnPlayDock.setAttribute('aria-pressed', String(playing));
      btnPlayDock.classList.toggle('active', playing);
    }
    if (btnLoop) {
      btnLoop.disabled = !count;
      btnLoop.classList.toggle('active', looping);
      btnLoop.setAttribute('aria-pressed', String(looping));
    }
    if (btnSpeedDock) btnSpeedDock.textContent = `${Number(speed).toFixed(1)}x`;
    if (scrubber) scrubber.disabled = !hasClip;

    const duration = hasClip ? action.getClip().duration : 0;
    const totalText = formatTime(duration);
    if (timeTotal && totalText !== lastTotalText) {
      timeTotal.textContent = totalText;
      lastTotalText = totalText;
    }
    if (!hasClip) {
      if (scrubber) scrubber.value = 0;
      lastScrubValue = 0;
      if (timeCurrent && lastTimeText !== '0:00.00') {
        timeCurrent.textContent = '0:00.00';
        lastTimeText = '0:00.00';
      }
    }
    markActiveRow();
  }

  /** Chamado a cada frame do render loop: move a timeline sem re-render. */
  function update() {
    const action = getCurrentAction();
    if (!action || getSelected() === 'none') return;
    const duration = action.getClip().duration || 0;
    if (!scrubbing && scrubber && duration > 0) {
      const value = Math.min(1000, Math.round((action.time / duration) * 1000));
      if (value !== lastScrubValue) {
        scrubber.value = value;
        lastScrubValue = value;
      }
    }
    const text = formatTime(action.time);
    if (timeCurrent && text !== lastTimeText) {
      timeCurrent.textContent = text;
      lastTimeText = text;
    }
  }

  function refresh() {
    // A ordem do transporte (←/→) acompanha a ordem visual dos grupos.
    entries = buildEntries().sort((a, b) => {
      const byGroup = GROUP_ORDER.indexOf(clipGroup(a.id)) - GROUP_ORDER.indexOf(clipGroup(b.id));
      return byGroup || a.id.localeCompare(b.id, 'en', { numeric: true });
    });
    orderedNames = entries.map((entry) => entry.id);
    renderList();
    sync();
  }

  function setLoading(next) {
    loading = Boolean(next);
    renderList();
    sync();
  }

  // ---------------------------------------------------------------
  // Abrir / fechar
  // ---------------------------------------------------------------
  function setOpen(next) {
    if (open === next) return;
    open = next;
    dock.hidden = !open;
    dock.classList.toggle('open', open);
    btnList.setAttribute('aria-expanded', String(open));
    btnList.classList.toggle('active', open);
    onOpenChange?.(open);
    if (open) {
      renderList();
      sync();
      scrollActiveIntoView();
      // Foca no próximo frame: o keydown que abriu o dock (atalho A) ainda
      // está sendo processado e digitaria "a" no campo de busca.
      if (window.matchMedia('(min-width: 769px)').matches) {
        requestAnimationFrame(() => searchInput?.focus());
      }
    } else {
      btnList.focus();
    }
  }

  // ---------------------------------------------------------------
  // Eventos
  // ---------------------------------------------------------------
  btnList.addEventListener('click', () => setOpen(!open));
  dockClose?.addEventListener('click', () => setOpen(false));
  btnPrev?.addEventListener('click', () => step(-1));
  btnNext?.addEventListener('click', () => step(1));
  btnPrevDock?.addEventListener('click', () => step(-1));
  btnNextDock?.addEventListener('click', () => step(1));
  btnPlayDock?.addEventListener('click', togglePlaying);
  btnSpeedDock?.addEventListener('click', () => btnSpeedTop?.click());
  btnLoop?.addEventListener('click', () => {
    setLooping(!isLooping());
    sync();
  });

  searchInput?.addEventListener('input', () => {
    query = searchInput.value.trim().toLowerCase();
    if (searchClear) searchClear.style.display = query ? '' : 'none';
    renderList();
  });
  searchClear?.addEventListener('click', () => {
    if (searchInput) searchInput.value = '';
    query = '';
    searchClear.style.display = 'none';
    renderList();
    searchInput?.focus();
  });

  if (scrubber) {
    scrubber.addEventListener('pointerdown', () => { scrubbing = true; });
    scrubber.addEventListener('pointerup', () => { scrubbing = false; });
    scrubber.addEventListener('input', () => {
      const action = getCurrentAction();
      const mixer = getMixer();
      if (!action || !mixer) return;
      const duration = action.getClip().duration || 0;
      action.time = (Number(scrubber.value) / 1000) * duration;
      mixer.update(0);
      const text = formatTime(action.time);
      if (timeCurrent) timeCurrent.textContent = text;
      lastTimeText = text;
    });
    scrubber.addEventListener('change', () => { scrubbing = false; });
  }

  // Estado inicial (clipes ainda não carregados no boot).
  refresh();

  return {
    refresh,
    sync,
    update,
    setLoading,
    step,
    select,
    toggleLoop: () => {
      setLooping(!isLooping());
      sync();
    },
    isOpen: () => open,
    open: () => setOpen(true),
    close: () => setOpen(false),
    toggle: () => setOpen(!open),
  };
}
