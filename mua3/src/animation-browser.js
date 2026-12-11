/**
 * Navegador de animações do viewer MUA3.
 *
 * Substitui o <select> plano de clipes por uma lista com busca, grupos por
 * bloco de ID, transporte (anterior/play/próxima/loop/velocidade) e timeline.
 * O estado de reprodução continua morando em main.js; este módulo apenas
 * renderiza a interface e encaminha a intenção do usuário pelos callbacks.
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

/**
 * Divide `0019_SPIDY_mot__0000` em parte legível (`mot 0000`) e bloco (0).
 * Sem número no final, o nome inteiro vira o rótulo e o grupo é "Outros".
 */
function splitClipName(name) {
  const match = /^(.*?)(_+)(\d+)$/.exec(name);
  if (!match) return { display: name, block: null, number: '' };
  const stem = match[1];
  const number = match[3];
  const shortStem = stem.split('_').filter(Boolean).pop() || stem;
  const block = Math.floor(parseInt(number, 10) / 10) * 10;
  return { display: `${shortStem} ${number}`, block, number };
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
  const categorySelect = document.getElementById('anim-dock-category');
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

  let orderedNames = [];
  let query = '';
  let categoryFilter = '';
  let open = false;
  let loading = false;
  let scrubbing = false;
  let lastScrubValue = -1;
  let lastTimeText = '';
  let lastTotalText = '';

  const clipDuration = (name) => getClips()?.[name]?.duration || 0;

  // ---------------------------------------------------------------
  // Lista: busca + grupos por bloco de ID
  // ---------------------------------------------------------------
  const CATEGORY_LABELS = {
    idle: 'Idle',
    corrida: 'Corrida',
    salto: 'Salto',
    balanco: 'Balanço',
    ataque: 'Ataque',
    combo: 'Combo',
    dano: 'Dano',
    levantar: 'Levantando',
    pose: 'Pose',
    rastejo: 'Rastejo',
    referencia: 'Referência (bind)',
  };

  function refreshCategoryOptions() {
    if (!categorySelect) return;
    const counts = new Map();
    for (const name of orderedNames) {
      const category = getClips()?.[name]?.category;
      if (category) counts.set(category, (counts.get(category) || 0) + 1);
    }
    if (categoryFilter && !counts.has(categoryFilter)) categoryFilter = '';
    const categories = [...counts.keys()].sort((a, b) => counts.get(b) - counts.get(a));
    categorySelect.innerHTML = '<option value="">Todas as categorias</option>';
    for (const category of categories) {
      const option = document.createElement('option');
      option.value = category;
      option.textContent = `${CATEGORY_LABELS[category] || category} (${counts.get(category)})`;
      categorySelect.appendChild(option);
    }
    categorySelect.value = categoryFilter;
    categorySelect.disabled = categories.length === 0;
  }

  function visibleNames() {
    return orderedNames.filter((name) => {
      const clip = getClips()?.[name];
      if (categoryFilter && clip?.category !== categoryFilter) return false;
      if (!query) return true;
      const { display } = splitClipName(name);
      const label = `${clip?.label || ''} ${clip?.category || ''}`;
      return name.toLowerCase().includes(query)
        || display.toLowerCase().includes(query)
        || label.toLowerCase().includes(query);
    });
  }

  function renderList() {
    if (!listEl) return;
    const names = visibleNames();
    listEl.innerHTML = '';

    if (resultText) {
      resultText.textContent = loading
        ? 'Carregando animações…'
        : (query || categoryFilter)
          ? `${names.length} de ${orderedNames.length} animações`
          : `${orderedNames.length} animações`;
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
    if (!names.length) {
      const detail = query
        ? ` para “${escapeHtml(query)}”`
        : categoryFilter
          ? ` na categoria ${escapeHtml(CATEGORY_LABELS[categoryFilter] || categoryFilter)}`
          : '';
      listEl.innerHTML = `<div class="anim-dock-empty">Nenhum resultado${detail}.</div>`;
      refreshIcons?.();
      return;
    }

    const groups = new Map();
    for (const name of names) {
      const info = splitClipName(name);
      const key = info.block === null ? 'outros' : String(info.block);
      if (!groups.has(key)) groups.set(key, { info, items: [] });
      groups.get(key).items.push({ name, info });
    }

    const selected = getSelected();
    for (const [key, group] of groups) {
      const section = document.createElement('section');
      section.className = 'anim-group';
      section.dataset.block = key;

      const pad = group.info.number.length || 4;
      const label = key === 'outros'
        ? 'Outros clipes'
        : `Bloco ${String(group.info.block).padStart(pad, '0')}–${String(group.info.block + 9).padStart(pad, '0')}`;

      const header = document.createElement('button');
      header.type = 'button';
      header.className = 'anim-group-header';
      header.setAttribute('aria-expanded', 'true');
      header.innerHTML = `
        <i data-lucide="chevron-down" class="anim-group-chevron" aria-hidden="true"></i>
        <span class="anim-group-label">${escapeHtml(label)}</span>
        <span class="anim-group-count">${group.items.length}</span>
      `;
      header.addEventListener('click', () => {
        const collapsed = section.classList.toggle('collapsed');
        header.setAttribute('aria-expanded', String(!collapsed));
      });

      const body = document.createElement('div');
      body.className = 'anim-group-body';
      body.setAttribute('role', 'list');

      for (const { name, info } of group.items) {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'anim-item';
        row.dataset.name = name;
        row.setAttribute('role', 'listitem');
        row.title = name;
        if (name === selected) row.classList.add('active');
        const clipLabel = getClips()?.[name]?.label;
        row.innerHTML = `
          <span class="anim-item-icon" aria-hidden="true"><i data-lucide="${name === selected ? 'volume-2' : 'play'}"></i></span>
          <span class="anim-item-name">${escapeHtml(clipLabel ? `${clipLabel} · ${info.display}` : info.display)}</span>
          <span class="anim-item-duration">${formatDuration(clipDuration(name))}</span>
        `;
        row.addEventListener('click', () => select(name));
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
    listEl?.querySelectorAll('.anim-item').forEach((row) => {
      const active = row.dataset.name === selected;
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
  function select(name) {
    applyAnimation(name);
    setPlaying(true);
    sync();
    scrollActiveIntoView();
  }

  function step(delta) {
    if (!orderedNames.length) return;
    const idx = orderedNames.indexOf(getSelected());
    const next = idx === -1
      ? (delta > 0 ? 0 : orderedNames.length - 1)
      : (idx + delta + orderedNames.length) % orderedNames.length;
    select(orderedNames[next]);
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

    if (nowName) {
      nowName.textContent = selected && selected !== 'none' && clips[selected]
        ? splitClipName(selected).display
        : 'Bind Pose';
    }
    if (nowCount) nowCount.textContent = loading ? 'carregando…' : (count ? `${count} clipes` : 'sem clipes');
    if (dockCount) dockCount.textContent = String(count);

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
    orderedNames = Object.keys(getClips() || {});
    refreshCategoryOptions();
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
      if (window.matchMedia('(min-width: 769px)').matches) searchInput?.focus();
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
  categorySelect?.addEventListener('change', () => {
    categoryFilter = categorySelect.value;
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
