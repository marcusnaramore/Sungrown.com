// Sungrown brand asset portal: grid, faceted filters, search and a photo / video / PDF previewer.
(() => {
  const API = '/api/brand-assets/';
  // Optional overrides for offline previews (a static copy of the portal). Not used on sungrown.com.
  const CFG = window.BA_CONFIG || {};
  const GROUPS = [
    { key: 'brand', label: 'Brand' },
    { key: 'line', label: 'Product line' },
    { key: 'use', label: 'Intended use' },
    { key: 'format', label: 'Format' },
  ];
  const $ = id => document.getElementById(id);
  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else n.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid != null) n.append(kid);
    return n;
  };
  const svg = (paths, size = 22, stroke = 'currentColor') => {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('width', size); s.setAttribute('height', size); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('fill', 'none');
    s.setAttribute('stroke', stroke); s.setAttribute('stroke-width', '2'); s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round'); s.setAttribute('aria-hidden', 'true');
    s.innerHTML = paths; return s;
  };

  const ICON_DL = '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>';
  const ICON_SHARE = '<path d="M12 3v12M7 8l5-5 5 5"/><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7"/>';

  let toastTimer;
  function toast(msg) {
    let t = document.querySelector('.ba-toast');
    if (!t) { t = el('div', { class: 'ba-toast', role: 'status' }); document.body.append(t); }
    t.textContent = msg; t.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
  }
  const assetLink = a => `${location.origin}/brand-assets/?asset=${encodeURIComponent(a.id)}`;
  // Opens the phone's or computer's own share sheet (Messages, Mail, Slack, AirDrop…). Where a browser has none, copies the link.
  async function shareAsset(a) {
    const url = assetLink(a);
    if (navigator.share) {
      try { await navigator.share({ title: a.title, text: `${a.title} · Sungrown brand assets`, url }); } catch (e) { /* closed the sheet */ }
      return;
    }
    try { await navigator.clipboard.writeText(url); toast('Link copied'); } catch { prompt('Copy this link:', url); }
  }
  function downloadAsset(a) {
    if (demo) { toast('This is a sample tile, so there is no file to download yet.'); return; }
    const link = el('a', { href: fileUrl(a, true), download: a.name || '' }); document.body.append(link); link.click(); link.remove();
  }

  let assets = [];
  let demo = false;
  let view = [];
  let current = -1;
  const state = { q: '', sort: 'new', f: Object.fromEntries(GROUPS.map(g => [g.key, new Set()])) };

  // ---------- data ----------
  const fileUrl = (a, download) => CFG.fileUrl ? CFG.fileUrl(a, download) : demo ? null : `${API}file/${a.id}${download ? `?download&name=${encodeURIComponent(a.name || a.title)}` : ''}`;
  const thumbUrl = a => CFG.thumbUrl ? CFG.thumbUrl(a) : demo ? a.demoThumb : a.hasThumb ? `${API}thumb/${a.id}` : (a.format === 'Image' ? fileUrl(a) : null);
  const size = b => !b ? '' : b > 1e9 ? (b / 1e9).toFixed(1) + ' GB' : b > 1e6 ? (b / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1e3)) + ' KB';
  const dur = s => s == null ? '' : Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');

  function demoAssets() {
    const palette = { 'Full Spec': ['#2B3438', '#F0962E'], Drops: ['#7A2E4D', '#F4B8C8'], Thrills: ['#3B2A6B', '#B9A6F2'], Sungrown: ['#364247', '#E8B04A'] };
    const rows = [
      ['Full Spec', 'Elite Cartridge', 'Product photography', 'Image', 'Elite Cartridge – hero render'],
      ['Full Spec', 'Cadet Cartridge', 'Product photography', 'Image', 'Cadet Cartridge – lineup'],
      ['Full Spec', 'Equilibrium Edibles', 'Education & training', 'PDF', 'Equilibrium EDU Booklet – Digital'],
      ['Full Spec', 'Elite All-In-One', 'Video', 'Video', 'Elite All-In-One – launch film', 42],
      ['Full Spec', 'Quantum Badder', 'Digital & social', 'Image', 'Quantum Badder – story frame'],
      ['Drops', 'Classic Rosin Gummies', 'Product photography', 'Image', 'Classic Rosin Gummies – pack shot'],
      ['Drops', 'CBD Rosin Gummies', 'Digital & social', 'Image', 'CBD Rosin Gummies – social square'],
      ['Drops', 'Classic Rosin Gummies', 'Video', 'Video', 'Drops – 15s menu loop', 15],
      ['Thrills', 'Flavor Tank', 'Print', 'PDF', 'Flavor Tank 6ft stand'],
      ['Thrills', 'Flavor Tank', 'Print', 'PDF', 'Flavor Tank table tent 5×7'],
      ['Thrills', 'Flavor Tank', 'Print', 'PDF', 'Thrills banner 33×81'],
      ['Sungrown', 'Sungrown', 'Logos & brand', 'Image', 'Sungrown logo pack'],
    ];
    return rows.map(([brand, line, use, format, title, d], i) => {
      const [bg, fg] = palette[brand];
      const art = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 400 300'><defs><radialGradient id='g' cx='70%' cy='30%' r='90%'><stop offset='0' stop-color='${fg}' stop-opacity='.55'/><stop offset='1' stop-color='${bg}'/></radialGradient></defs><rect width='400' height='300' fill='url(#g)'/><rect x='150' y='${format === 'PDF' ? 60 : 80}' width='100' height='${format === 'PDF' ? 180 : 140}' rx='${format === 'PDF' ? 4 : 18}' fill='${fg}' opacity='.9'/><text x='24' y='276' font-family='Arial' font-size='18' font-weight='700' fill='#FBFAF6'>${line.replace(/&/g, '&amp;')}</text></svg>`;
      return { id: 'demo' + i, featured: [3, 5, 0, 8].includes(i), brand, line, use, format, title, description: 'A sample tile showing how assets will look.', ext: format === 'Image' ? 'jpg' : format === 'PDF' ? 'pdf' : 'mp4', size: [2.4e6, 1.8e6, 4.1e6, 86e6, 1.2e6][i % 5], modified: new Date(Date.now() - i * 864e5).toISOString(), duration: d || null, width: format === 'Video' ? 1920 : 3000, height: format === 'Video' ? 1080 : 2250, demoThumb: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(art) };
    });
  }

  async function load() {
    const s = CFG.session || await fetch(API + 'session').then(r => r.json()).catch(() => ({}));
    if (s.gate) $('signout').hidden = false;
    if (s.role === 'admin') $('admin-link').hidden = false;
    const r = await fetch(CFG.manifestUrl || API + 'manifest');
    if (r.status === 401) { location.href = '/brand-assets/login/?next=' + encodeURIComponent(location.pathname + location.search); return; }
    const body = await r.json().catch(() => ({}));
    if (r.ok && body.assets?.length) {
      assets = body.assets;
      if (body.syncedAt) $('h').title = 'Last synced ' + new Date(body.syncedAt).toLocaleString();
    } else {
      demo = true;
      assets = demoAssets();
      $('banner').hidden = false;
      $('banner').firstElementChild.textContent = r.ok
        ? 'No assets are published yet. Showing sample tiles.'
        : 'Showing sample tiles while the real library is being connected.';
    }
    readUrl();
    render();
    const open = new URLSearchParams(location.search).get('asset');
    if (open) { const i = view.findIndex(a => a.id === open); if (i >= 0) openViewer(i); }
  }

  // ---------- state <-> URL ----------
  function readUrl() {
    const p = new URLSearchParams(location.search);
    state.q = p.get('q') || '';
    state.sort = p.get('sort') || 'new';
    for (const g of GROUPS) state.f[g.key] = new Set(p.getAll(g.key));
    $('q').value = state.q; $('sort').value = state.sort;
  }
  function writeUrl(extra = {}) {
    const p = new URLSearchParams();
    if (state.q) p.set('q', state.q);
    if (state.sort !== 'new') p.set('sort', state.sort);
    for (const g of GROUPS) for (const v of state.f[g.key]) p.append(g.key, v);
    for (const [k, v] of Object.entries(extra)) if (v) p.set(k, v);
    try { history.replaceState(null, '', location.pathname + (p.toString() ? '?' + p : '')); } catch { /* sandboxed previews */ }
  }

  // ---------- filtering ----------
  const matchesQuery = a => {
    if (!state.q) return true;
    const hay = [a.title, a.name, a.brand, a.line, a.use, a.format, a.description].join(' ').toLowerCase();
    return state.q.toLowerCase().split(/\s+/).every(w => hay.includes(w));
  };
  const matches = (a, skip) => matchesQuery(a) && GROUPS.every(g => g.key === skip || !state.f[g.key].size || state.f[g.key].has(a[g.key] || 'Untagged'));
  const sorters = {
    new: (a, b) => String(b.modified).localeCompare(String(a.modified)),
    az: (a, b) => a.title.localeCompare(b.title),
    brand: (a, b) => (a.brand || '~').localeCompare(b.brand || '~') || a.title.localeCompare(b.title),
  };

  function render() {
    view = assets.filter(a => matches(a)).sort(sorters[state.sort] || sorters.new);
    renderFilters(); renderChips(); renderFeatured(); renderGrid();
    $('count').textContent = `${view.length} ${view.length === 1 ? 'asset' : 'assets'}`;
  }

  const expanded = new Set();
  function renderFilters() {
    const box = $('filters');
    box.replaceChildren();
    for (const g of GROUPS) {
      const counts = new Map();
      for (const a of assets) { const v = a[g.key] || 'Untagged'; if (!counts.has(v)) counts.set(v, 0); if (matches(a, g.key)) counts.set(v, counts.get(v) + 1); }
      const values = [...counts.keys()].sort((x, y) => (x === 'Untagged') - (y === 'Untagged') || x.localeCompare(y));
      if (values.length < 2 && !state.f[g.key].size) continue;
      const limit = expanded.has(g.key) ? Infinity : 7;
      const group = el('div', { class: 'ba-group', role: 'group', 'aria-labelledby': 'g-' + g.key }, el('h2', { id: 'g-' + g.key, text: g.label }));
      values.slice(0, limit).forEach(v => {
        const n = counts.get(v);
        const input = el('input', { type: 'checkbox', checked: state.f[g.key].has(v), onchange: e => { e.target.checked ? state.f[g.key].add(v) : state.f[g.key].delete(v); writeUrl(); render(); } });
        group.append(el('label', { class: 'ba-opt' + (n ? '' : ' zero') }, input, el('span', { text: v }), el('span', { class: 'n', text: String(n) })));
      });
      if (values.length > limit) group.append(el('button', { class: 'ba-more', type: 'button', text: `Show ${values.length - limit} more`, onclick: () => { expanded.add(g.key); renderFilters(); } }));
      box.append(group);
    }
    const n = assets.filter(a => matches(a)).length;
    box.append(el('button', { class: 'ba-done', type: 'button', text: `Show ${n} ${n === 1 ? 'asset' : 'assets'}`, onclick: () => toggleSide(false) }));
  }

  function renderChips() {
    const box = $('chips'); box.replaceChildren();
    let any = false;
    for (const g of GROUPS) for (const v of state.f[g.key]) {
      any = true;
      box.append(el('button', { class: 'ba-chip', type: 'button', 'aria-label': `Remove filter ${v}`, onclick: () => { state.f[g.key].delete(v); writeUrl(); render(); } }, v, svg('<path d="M6 6l12 12M18 6L6 18"/>', 14)));
    }
    if (any || state.q) box.append(el('button', { class: 'ba-clear', type: 'button', text: 'Clear all', onclick: () => { state.q = ''; $('q').value = ''; GROUPS.forEach(g => state.f[g.key].clear()); writeUrl(); render(); } }));
  }

  // Featured: up to 4 assets marked Featured in the tag sheet, topped up with the newest. Shown only on the unfiltered, newest-first view.
  let featuredIds = new Set();
  function renderFeatured() {
    const box = $('featured');
    const untouched = !state.q && state.sort === 'new' && GROUPS.every(g => !state.f[g.key].size);
    box.hidden = !untouched || assets.length < 5;
    featuredIds = new Set();
    if (box.hidden) return;
    const newest = [...assets].sort(sorters.new);
    const picks = [...newest.filter(a => a.featured), ...newest.filter(a => !a.featured)].slice(0, 4);
    featuredIds = new Set(picks.map(a => a.id));
    const row = $('featured-row'); row.replaceChildren(...picks.map(a => makeItem(a, view.indexOf(a))));
  }

  function renderGrid() {
    const grid = $('grid'); grid.replaceChildren();
    if (!view.length) { grid.append(el('div', { class: 'ba-empty', style: 'grid-column:1/-1' }, el('b', { text: 'No assets match.' }), 'Try removing a filter or searching for something else.')); return; }
    const frag = document.createDocumentFragment();
    view.forEach((a, i) => { if (!featuredIds.has(a.id)) frag.append(makeItem(a, i)); });
    grid.append(frag);
  }

  function makeItem(a, i) {
      const t = thumbUrl(a);
      const ratio = a.width && a.height ? a.width / a.height : (a.format === 'PDF' ? 0.77 : 1.33);
      const thumb = el('div', { class: 'ba-thumb' + (ratio < 1.2 || ratio > 2.1 ? ' fit' : '') },
        t ? el('img', { src: t, alt: '', loading: 'lazy', decoding: 'async' }) : el('div', { style: 'display:flex;align-items:center;justify-content:center;height:100%;color:#5B665F;font-weight:600', text: (a.ext || a.format).toUpperCase() }),
        el('span', { class: 'ba-badge', text: a.format === 'Image' && a.ext ? a.ext.toUpperCase() : a.format }));
      if (a.format === 'Video') {
        thumb.append(el('span', { class: 'ba-play' }, el('span', {}, svg('<path d="M8 5l11 7-11 7z" fill="#2B3438" stroke="none"/>', 20))));
        if (a.duration) thumb.append(el('span', { class: 'ba-dur', text: dur(a.duration) }));
      }
      const card = el('button', { class: 'ba-card', type: 'button', 'aria-label': `Preview ${a.title}`, onclick: () => openViewer(i) },
        thumb, el('span', { class: 'ba-title', text: a.title }), el('span', { class: 'ba-meta', text: [a.brand, a.line && a.line !== a.brand ? a.line : ''].filter(Boolean).join(' · ') || ' ' }));
      const actions = el('div', { class: 'ba-actions' },
        el('button', { class: 'ba-act', type: 'button', title: 'Download', 'aria-label': `Download ${a.title}`, onclick: () => downloadAsset(a) }, svg(ICON_DL, 20)),
        el('button', { class: 'ba-act', type: 'button', title: 'Share', 'aria-label': `Share ${a.title}`, onclick: () => shareAsset(a) }, svg(ICON_SHARE, 20)));
      const item = el('div', { class: 'ba-item' }, card, actions);
      if (a.format === 'Video' && !demo && matchMedia('(hover: hover)').matches) hoverPreview(card, thumb, a);
      return item;
  }

  function hoverPreview(card, thumb, a) {
    let v, timer;
    card.addEventListener('mouseenter', () => {
      timer = setTimeout(() => {
        v = el('video', { src: fileUrl(a), muted: true, playsinline: true, loop: true, preload: 'metadata', style: 'position:absolute;inset:0' });
        v.muted = true;
        thumb.append(v); v.play().then(() => card.classList.add('playing')).catch(() => {});
      }, 350);
    });
    card.addEventListener('mouseleave', () => { clearTimeout(timer); if (v) { v.pause(); v.remove(); v = null; } card.classList.remove('playing'); });
  }

  // ---------- viewer ----------
  const dialog = $('viewer');
  function openViewer(i) {
    current = i; showCurrent();
    if (!dialog.open) dialog.showModal();
  }
  function closeViewer() {
    dialog.querySelectorAll('video').forEach(v => v.pause());
    if (dialog.open) dialog.close();
    writeUrl();
  }
  function step(d) { if (!view.length) return; current = (current + d + view.length) % view.length; showCurrent(); }

  function showCurrent() {
    const a = view[current];
    writeUrl({ asset: a.id });
    const media = $('media'); media.replaceChildren();
    let node;
    if (demo) {
      node = el('div', { style: 'display:flex;flex-direction:column;align-items:center;gap:16px;max-width:100%;max-height:100%' },
        el('img', { src: a.demoThumb, alt: a.title, style: 'max-height:70vh;cursor:default' }),
        el('p', { class: 'ba-nopreview', text: a.format === 'Video' ? 'Sample tile. Real videos play right here.' : a.format === 'PDF' ? 'Sample tile. Real PDFs open right here.' : 'Sample tile. Real photos open here at full size.' }));
    } else if (a.format === 'Image') {
      node = el('img', { src: fileUrl(a), alt: a.title });
      node.addEventListener('click', e => {
        const r = node.getBoundingClientRect();
        node.style.transformOrigin = `${((e.clientX - r.left) / r.width) * 100}% ${((e.clientY - r.top) / r.height) * 100}%`;
        node.classList.toggle('zoomed');
      });
    } else if (a.format === 'Video') {
      node = el('video', { src: fileUrl(a), controls: true, autoplay: true, playsinline: true, preload: 'metadata', poster: a.hasThumb ? thumbUrl(a) : null });
    } else if (a.format === 'PDF') {
      node = el('iframe', { src: fileUrl(a) + '#view=FitH', title: a.title });
    } else {
      node = el('div', { class: 'ba-nopreview' }, el('p', { text: 'No preview for this file type. Download it to open.' }));
    }
    media.append(node);

    const facts = [['Format', a.format + (a.ext ? ` (.${a.ext})` : '')], ['Size', size(a.size)], ['Dimensions', a.width && a.height ? `${a.width} × ${a.height}` : ''], ['Length', a.duration ? dur(a.duration) : ''], ['Updated', a.modified ? new Date(a.modified).toLocaleDateString() : '']].filter(f => f[1]);
    const info = $('info'); info.replaceChildren(...[
      el('h2', { text: a.title }),
      a.description ? el('p', { text: a.description }) : null,
      el('div', { class: 'ba-tags' }, [a.brand, a.line, a.use].filter((v, i, arr) => v && arr.indexOf(v) === i).map(v => el('span', { text: v }))),
      el('dl', { class: 'ba-facts' }, facts.flatMap(([k, v]) => [el('dt', { text: k }), el('dd', { text: v })])),
      el('button', { class: 'ba-dl', type: 'button', onclick: () => downloadAsset(a) }, svg(ICON_DL, 18), 'Download'),
      el('button', { class: 'ba-copy', type: 'button', onclick: () => shareAsset(a) }, svg(ICON_SHARE, 18), 'Share'),
      el('span', { class: 'ba-pos', text: `${current + 1} of ${view.length} · Use ← → to browse` })].filter(Boolean));
    $('prev').hidden = $('next').hidden = view.length < 2;
  }

  $('close').addEventListener('click', closeViewer);
  $('prev').addEventListener('click', () => step(-1));
  $('next').addEventListener('click', () => step(1));
  dialog.addEventListener('cancel', e => { e.preventDefault(); closeViewer(); });
  dialog.addEventListener('click', e => { if (e.target.id === 'stage') closeViewer(); });
  document.addEventListener('keydown', e => {
    if (!dialog.open || e.target.closest?.('input,textarea')) return;
    if (e.key === 'ArrowRight') step(1);
    if (e.key === 'ArrowLeft') step(-1);
  });
  let touchX = null;
  $('stage').addEventListener('touchstart', e => { touchX = e.touches[0].clientX; }, { passive: true });
  $('stage').addEventListener('touchend', e => { if (touchX == null) return; const dx = e.changedTouches[0].clientX - touchX; if (Math.abs(dx) > 60) step(dx < 0 ? 1 : -1); touchX = null; });

  // ---------- controls ----------
  let qt;
  $('q').addEventListener('input', e => { clearTimeout(qt); qt = setTimeout(() => { state.q = e.target.value.trim(); writeUrl(); render(); }, 150); });
  $('sort').addEventListener('change', e => { state.sort = e.target.value; writeUrl(); render(); });
  const side = $('side'), scrim = $('scrim');
  function toggleSide(open) { return _toggle(open); }
  const _toggle = open => { side.classList.toggle('open', open); scrim.classList.toggle('open', open); $('filterbtn').setAttribute('aria-expanded', String(open)); };
  $('filterbtn').addEventListener('click', () => toggleSide(!side.classList.contains('open')));
  scrim.addEventListener('click', () => toggleSide(false));
  $('signout').addEventListener('click', async () => { await fetch(API + 'logout', { method: 'POST' }); location.href = '/brand-assets/login/'; });

  load();
})();
