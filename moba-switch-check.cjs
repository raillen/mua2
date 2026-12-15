// Verifica o MOBA Lab: carregamento, "Reproduzir tudo" (combineClips),
// troca de personagem com estado de loading e corrida de cliques rápidos.
const { chromium } = require('playwright');

const BASE = 'http://127.0.0.1:8088/moba/';

(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(`PAGEERROR: ${e.message}`));

  const state = () => page.evaluate(() => ({
    hidden: document.getElementById('viewport-loading')?.classList.contains('hidden'),
    name: document.getElementById('character-name')?.textContent,
    count: document.getElementById('animation-count')?.textContent,
    rows: document.querySelectorAll('#animation-list .animation-row').length,
    listText: document.getElementById('animation-list')?.textContent.slice(0, 80),
    hasFlyIdle: !!document.querySelector('#animation-list .animation-row[data-name="fly_idle"]'),
    animation: document.getElementById('viewport')?.dataset.animation || null,
    sequence: document.getElementById('viewport')?.dataset.sequence || null,
    sequenceDuration: document.getElementById('viewport')?.dataset.sequenceDuration || null,
  }));

  async function waitFor(predicate, label, capMs = 150000) {
    const t0 = Date.now();
    for (;;) {
      const st = await state();
      if (predicate(st)) { console.log(`OK ${label} after ${Date.now() - t0}ms`, JSON.stringify(st)); return st; }
      if (Date.now() - t0 > capMs) { console.log(`FAIL ${label} timeout`, JSON.stringify(st)); process.exitCode = 1; return st; }
      await page.waitForTimeout(500);
    }
  }

  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await waitFor((s) => s.hidden && s.name === 'Spider-Man', 'spiderman load');

  // 1) "Reproduzir tudo" no grupo com mais clips (basic_attacks, 12 clips).
  const playAll = await page.evaluateHandle(() => {
    let best = null; let bestN = -1;
    for (const section of document.querySelectorAll('#animation-list .animation-group')) {
      const button = section.querySelector('.animation-play-all');
      if (!button) continue;
      const n = section.querySelectorAll('.animation-row').length;
      if (n > bestN) { bestN = n; best = button; }
    }
    return best;
  });
  const playAllEl = playAll.asElement();
  if (playAllEl) {
    const t0 = Date.now();
    await playAllEl.click();
    const combineMs = Date.now() - t0;
    await page.waitForTimeout(800);
    const st = await state();
    console.log(`combineClips click+build ~${combineMs}ms`, JSON.stringify({ sequence: st.sequence, duration: st.sequenceDuration }));
    if (!st.sequence || !(Number(st.sequenceDuration) > 0)) { console.log('FAIL sequence not playing'); process.exitCode = 1; }
  } else {
    console.log('FAIL no play-all button found'); process.exitCode = 1;
  }

  // 2) Troca para Iron Man: estado de loading imediato na biblioteca.
  await page.click('#character-grid .character-card[data-id="ironman"]');
  const immediate = await state();
  console.log('immediately after switch:', JSON.stringify(immediate));
  if (!/Carregando animações/.test(immediate.listText || '') || immediate.count !== '—') {
    console.log('FAIL stale animation list not cleared on switch'); process.exitCode = 1;
  }
  await waitFor((s) => s.hidden && s.name === 'Iron Man' && s.hasFlyIdle && s.count === '113', 'ironman load', 120000);

  // 3) Corrida: clica Spider-Man e Iron Man com 200ms de diferença.
  await page.click('#character-grid .character-card[data-id="spiderman"]');
  await page.waitForTimeout(200);
  await page.click('#character-grid .character-card[data-id="ironman"]');
  const final = await waitFor((s) => s.hidden && s.name === 'Iron Man' && s.hasFlyIdle && s.count === '113', 'race -> ironman', 120000);
  if (final.count === '97' || !final.hasFlyIdle) { console.log('FAIL race mixed character data'); process.exitCode = 1; }

  await page.screenshot({ path: '/tmp/mua2-moba-switch.png' });
  console.log('errors:', errors.slice(0, 10));
  if (errors.length) process.exitCode = 1;
  await browser.close();
})();
