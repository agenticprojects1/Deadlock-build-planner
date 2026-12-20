// Deadlock Build Planner — UI controller (vanilla ES modules, no build step).
import { loadData, clearCache, CONFIG } from './js/api.js';
import {
  STAGES, STAGE_LABEL, SLOTS, resolveItems, computeStats, levelFromSouls, damageSeries,
  ranksFromOrder, applyOrder, budgetAtBoon, nextInvestTier, fmt,
} from './js/model.js';
import { renderChart, SERIES_COLORS } from './js/chart.js';
import {
  newBuild, sanitizeBuild, listBuilds, saveBuild, deleteBuild, getBuild,
  saveDraft, loadDraft, decodeShare, encodeShare, parseHash, shareUrl,
} from './js/state.js';
const encodeShareSafe = b => { try { return encodeShare(b); } catch { return ''; } };

// ---------------- state ----------------
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const SLOT_COLOR = { weapon: '#e0a14a', vitality: '#7cc46a', spirit: '#b48cf0' };

let data = null;           // normalized dataset
let build = loadDraft() || newBuild();
let banners = [];
const ui = {
  chart: { visible: [true, true, true, true], mode: 'order', stage: 'all' },
  itemsThrough: 'late',
  catalog: { cat: 'all', tier: 'all', q: '', addTo: 'early' },
};

const hero = () => (data && (data.heroes.find(h => h.className === build.hero) || data.heroes.find(h => /wraith/i.test(h.name)) || data.heroes[0])) || null;
const heroAbilities = h => h.abilityClasses.map(c => data.abilities.get(c) || { className: c, name: c, damage: null, upgradeText: [], image: '' });
const inBuild = cls => STAGES.some(st => build.items[st].includes(cls));

// ---------------- banners / toast / status ----------------
function renderBanners() {
  $('#banners').innerHTML = banners.map((b, i) => `
    <div class="banner banner-${b.level}" role="alert">
      <div><strong>${esc(b.title)}</strong> <span>${esc(b.message)}</span>${b.detail ? `<code>${esc(b.detail)}</code>` : ''}</div>
      <button class="btn-ghost btn-xs" data-dismiss="${i}" aria-label="Dismiss">✕</button>
    </div>`).join('');
}
$('#banners').addEventListener('click', e => {
  const i = e.target.closest('[data-dismiss]')?.dataset.dismiss;
  if (i != null) { banners.splice(+i, 1); renderBanners(); }
});

let toastTimer;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
}

function renderStatus() {
  const st = $('#status'); const src = data ? data.source : 'none';
  const map = {
    live: ['ok', 'Live game data'],
    cache: ['ok', `Live game data · cached ${data ? ageText(data.fetchedAt) : ''}`],
    stale: ['warn', `Cached data · ${data ? ageText(data.fetchedAt) : ''}`],
    fallback: ['bad', 'Offline sample data'],
    none: ['bad', 'No data'],
  };
  const [cls, text] = map[src] || map.none;
  st.dataset.state = cls; st.querySelector('.status-text').textContent = text;
}
function ageText(t) {
  const m = Math.round((Date.now() - t) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m}m ago` : `${Math.round(m / 60)}h ago`;
}

// ---------------- icons ----------------
function iconHtml(src, name, color, cls = 'icon') {
  const mono = esc(String(name).split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase());
  if (src) return `<span class="${cls}" style="--c:${color}"><img src="${esc(src)}" alt="" loading="lazy" onerror="this.replaceWith(Object.assign(document.createElement('b'),{textContent:'${mono}'}))"></span>`;
  return `<span class="${cls}" style="--c:${color}"><b>${mono}</b></span>`;
}

// ---------------- planner rendering ----------------
function renderAll() {
  if (!data) return;
  renderHeroSelect();
  renderBannerCard();
  renderCatalog();
  renderComputed();
}

// Everything derived from build state (called on every change).
function renderComputed() {
  if (!data) return;
  saveDraft(build);
  renderStages();
  renderAbilities();
  renderStats();
  renderEconomy();
  renderCompare();
  renderChartCard();
  renderCatalogMarks();
}

function renderHeroSelect() {
  const sel = $('#heroSelect');
  sel.innerHTML = data.heroes.map(h => `<option value="${esc(h.className)}">${esc(h.name)}</option>`).join('');
  const h = hero(); if (h) { sel.value = h.className; build.hero = h.className; }
}

function renderBannerCard() {
  const h = hero(); if (!h) return;
  $('#buildTitle').value = build.title;
  $('#buildArchetype').value = build.archetype;
  $('#buildArchetype').placeholder = h.role ? `${h.role}` : 'Archetype, e.g. Spirit burst · lane bully';
  $('#buildNotes').value = build.notes;
  $('#soulsEarned').value = build.souls;
  const bg = $('#heroBg');
  const u = x => `url("${String(x).replace(/"/g, '%22')}")`;
  bg.innerHTML = h.card ? `<img class="hero-card-art" src="${esc(h.card)}" alt="" onerror="this.remove()">` : '';
  bg.style.backgroundImage = h.background ? u(h.background) : '';
  bg.classList.toggle('no-img', !h.card && !h.background);
  if (h.color) $('#heroBanner').style.setProperty('--hero', h.color);
  bg.dataset.initial = h.name[0] || '';
}

// --- Item stages ---
function renderStages() {
  const { equipped, spend } = resolveItems(build, data.itemMap, 'late');
  const kept = new Set(equipped.map(e => e.item.className + '|' + e.stage));
  $('#totalSouls').textContent = fmt.souls(spend);
  $('#stages').innerHTML = STAGES.map(st => {
    const list = build.items[st];
    const stageCost = list.reduce((s, c) => s + (data.itemMap.get(c)?.cost || 0), 0);
    return `<div class="stage" data-stage="${st}">
      <div class="stage-head"><span class="stage-name">${STAGE_LABEL[st]}</span><span class="mono muted">${fmt.souls(stageCost)}</span></div>
      <ul class="stage-list" data-drop="${st}">
        ${list.map((cls, i) => {
          const it = data.itemMap.get(cls);
          if (!it) return `<li class="item-row missing" data-stage="${st}" data-index="${i}"><span class="grip">⋮⋮</span><span class="item-name">Unknown item <code>${esc(cls)}</code></span><button class="icon-btn" data-remove="${st}:${i}" title="Remove">✕</button></li>`;
          const consumed = !kept.has(cls + '|' + st);
          return `<li class="item-row${consumed ? ' consumed' : ''}" draggable="true" data-stage="${st}" data-index="${i}" title="${consumed ? 'Upgraded into a later item' : ''}">
            <span class="grip" aria-hidden="true">⋮⋮</span>
            ${iconHtml(it.image, it.name, SLOT_COLOR[it.slot])}
            <span class="item-main"><span class="item-name">${esc(it.name)}</span><span class="item-meta mono">${fmt.souls(it.cost)}${consumed ? ' · component' : ''}</span></span>
            <details class="menu"><summary class="icon-btn" aria-label="Item options">⋯</summary>
              <div class="menu-pop">
                ${STAGES.filter(s => s !== st).map(s => `<button data-move="${st}:${i}:${s}">Move to ${STAGE_LABEL[s]}</button>`).join('')}
                ${i > 0 ? `<button data-shift="${st}:${i}:-1">Move up</button>` : ''}
                ${i < list.length - 1 ? `<button data-shift="${st}:${i}:1">Move down</button>` : ''}
                <button class="danger" data-remove="${st}:${i}">Remove</button>
              </div>
            </details>
          </li>`;
        }).join('')}
        ${list.length ? '' : '<li class="stage-empty">Drop items here</li>'}
      </ul>
      <button class="add-items" data-addstage="${st}" type="button">+ Add items</button>
    </div>`;
  }).join('');
}

function addItem(cls, stage, index) {
  if (inBuild(cls)) { toast('That item is already in this build'); return; }
  const list = build.items[stage];
  if (index == null || index > list.length) list.push(cls); else list.splice(index, 0, cls);
  renderComputed();
}
function removeItemAt(stage, i) { build.items[stage].splice(i, 1); renderComputed(); }
function moveItem(fromStage, fromIdx, toStage, toIdx) {
  const [cls] = build.items[fromStage].splice(fromIdx, 1);
  if (cls == null) return;
  const list = build.items[toStage];
  if (fromStage === toStage && toIdx > fromIdx) toIdx--;
  if (toIdx == null || toIdx > list.length) list.push(cls); else list.splice(toIdx, 0, cls);
  renderComputed();
}

$('#stages').addEventListener('click', e => {
  const t = e.target.closest('button'); if (!t) return;
  if (t.dataset.remove) { const [st, i] = t.dataset.remove.split(':'); removeItemAt(st, +i); }
  else if (t.dataset.move) { const [st, i, to] = t.dataset.move.split(':'); moveItem(st, +i, to, null); }
  else if (t.dataset.shift) { const [st, i, d] = t.dataset.shift.split(':'); const j = +i + +d; const l = build.items[st]; [l[i], l[j]] = [l[j], l[i]]; renderComputed(); }
  else if (t.dataset.addstage) {
    ui.catalog.addTo = t.dataset.addstage; $('#addTo').value = t.dataset.addstage;
    $('#catalogSearch').focus({ preventScroll: true });
    $('#catalog').scrollIntoView({ behavior: 'smooth', block: 'start' });
    toast(`Adding to ${STAGE_LABEL[t.dataset.addstage]}`);
  }
});
document.addEventListener('click', e => { document.querySelectorAll('details.menu[open]').forEach(d => { if (!d.contains(e.target)) d.open = false; }); });

// --- Drag and drop (catalog -> stage, stage <-> stage) ---
let drag = null;
document.addEventListener('dragstart', e => {
  const row = e.target.closest('.item-row[draggable], .cat-row[draggable]'); if (!row) return;
  drag = row.dataset.cls ? { cls: row.dataset.cls } : { stage: row.dataset.stage, index: +row.dataset.index };
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', JSON.stringify(drag));
  row.classList.add('dragging');
});
document.addEventListener('dragend', e => { e.target.closest?.('.dragging')?.classList.remove('dragging'); clearDropMarks(); drag = null; });
function clearDropMarks() { document.querySelectorAll('.drop-before, .drop-target').forEach(n => n.classList.remove('drop-before', 'drop-target')); }
function dropPosition(list, y) {
  const rows = [...list.querySelectorAll('.item-row')];
  for (const r of rows) { const b = r.getBoundingClientRect(); if (y < b.top + b.height / 2) return { index: +r.dataset.index, before: r }; }
  return { index: rows.length, before: null };
}
document.addEventListener('dragover', e => {
  const list = e.target.closest('.stage-list'); if (!list || !drag) return;
  e.preventDefault(); clearDropMarks();
  list.classList.add('drop-target');
  const p = dropPosition(list, e.clientY); if (p.before) p.before.classList.add('drop-before');
});
document.addEventListener('drop', e => {
  const list = e.target.closest('.stage-list'); if (!list || !drag) return;
  e.preventDefault();
  const to = list.dataset.drop; const { index } = dropPosition(list, e.clientY);
  if (drag.cls) addItem(drag.cls, to, index); else moveItem(drag.stage, drag.index, to, index);
  clearDropMarks(); drag = null;
});

// --- Abilities ---
function renderAbilities() {
  const h = hero(); const abs = heroAbilities(h);
  const ranks = ranksFromOrder(build.abilityOrder);
  $('#abilityGrid').innerHTML = abs.map((a, slot) => {
    const r = ranks[slot];
    const badge = r < 0 ? 'Locked' : r === 0 ? 'Unlocked' : `Rank ${r}`;
    return `<button class="ability-card${r < 0 ? ' locked' : ''}${r === 3 ? ' maxed' : ''}" data-slot="${slot}" type="button" style="--c:${SERIES_COLORS[slot]}" ${r >= 3 ? 'aria-disabled="true"' : ''}>
      <div class="ability-top">${iconHtml(a.image, a.name, SERIES_COLORS[slot], 'icon icon-lg')}<span class="badge${r >= 0 ? ' on' : ''}">${badge}</span></div>
      <div class="ability-name">${esc(a.name)}${a.isUltimate || slot === 3 ? ' <span class="ult">ULT</span>' : ''}</div>
      <div class="pips">${[1, 2, 3].map(i => `<i class="${r >= i ? 'on' : ''}"></i>`).join('')}</div>
      <div class="ability-meta mono">${a.damage ? `${fmt.int(a.damage.base)} dmg · ×${fmt.dec(a.damage.scale, 2)} spirit` : 'utility'}</div>
      ${r >= 0 && r < 3 && a.upgradeText[r] ? `<div class="ability-next">Next: ${esc(a.upgradeText[r])}</div>` : ''}
    </button>`;
  }).join('');
  // Sequence strip with the level each step becomes affordable.
  const maxB = levelFromSouls(h, 1e9).boons;
  const readyAt = build.abilityOrder.map((_, i) => {
    const prefix = build.abilityOrder.slice(0, i + 1);
    for (let b = 0; b <= maxB; b++) if (applyOrder(prefix, budgetAtBoon(h, b)).applied === i + 1) return b + 1;
    return null;
  });
  const ranksRun = [-1, -1, -1, -1];
  $('#sequence').innerHTML = build.abilityOrder.length ? build.abilityOrder.map((slot, i) => {
    const next = ranksRun[slot] + 1; ranksRun[slot] = Math.min(3, next);
    const lvl = readyAt[i];
    return `<li style="--c:${SERIES_COLORS[slot]}" title="${esc(abs[slot]?.name)} — ${next === 0 ? 'unlock' : 'rank ' + next}"><button type="button" data-seq="${i}" aria-label="Remove step ${i + 1}">
      <span class="seq-n mono">${i + 1}</span><span class="seq-a">${esc(abs[slot]?.name || '?')}</span><span class="seq-r mono">${next === 0 ? 'U' : 'R' + next}${lvl ? ` · L${lvl}` : ''}</span></button></li>`;
  }).join('') : '<li class="seq-empty">No upgrades yet. Click an ability above.</li>';
}
$('#abilityGrid').addEventListener('click', e => {
  const c = e.target.closest('.ability-card'); if (!c) return;
  const slot = +c.dataset.slot; const r = ranksFromOrder(build.abilityOrder)[slot];
  if (r >= 3) { toast('Already at max rank'); return; }
  if (build.abilityOrder.length >= 16) return;
  build.abilityOrder.push(slot); renderComputed();
});
$('#sequence').addEventListener('click', e => { const b = e.target.closest('[data-seq]'); if (b) { build.abilityOrder.splice(+b.dataset.seq, 1); renderComputed(); } });
$('#undoAbility').addEventListener('click', () => { build.abilityOrder.pop(); renderComputed(); });
$('#clearAbility').addEventListener('click', () => { build.abilityOrder = []; renderComputed(); });

// --- Stats ---
function currentStats(through = ui.itemsThrough) {
  const h = hero(); const lv = levelFromSouls(h, build.souls);
  const { equipped, spend, credit, gross } = resolveItems(build, data.itemMap, through);
  return { h, lv, equipped, spend, credit, gross, base: computeStats(h, lv.boons, []), withB: computeStats(h, lv.boons, equipped) };
}

function renderStats() {
  const { lv, spend, base, withB } = currentStats();
  const over = spend > build.souls;
  $('#levelSummary').innerHTML = `Level <b class="mono">${lv.level}</b> · <b class="mono">${lv.boons}</b> boons · ${lv.nextAt != null ? `<span class="mono">${fmt.souls(lv.toNext)}</span> souls to next level` : 'max level'}${over ? ` · <span class="warn-text">items cost ${fmt.souls(spend - build.souls)} more than souls earned</span>` : ''}${lv.fromApi ? '' : ' <span class="muted">(approx. level curve)</span>'}`;
  const tile = (label, val, b, w, d = 0, unit = '') => `<div class="metric"><span class="label">${label}</span><span class="metric-val mono">${d ? fmt.dec(w, d) : fmt.int(w)}${unit}</span><span class="metric-sub mono">base ${d ? fmt.dec(b, d) : fmt.int(b)}${unit} <em class="${w - b > 0.0001 ? 'up' : w - b < -0.0001 ? 'down' : ''}">${fmt.delta(w - b, d)}</em></span></div>`;
  $('#metrics').innerHTML =
    tile('Max health', 0, base.health, withB.health) +
    tile('Weapon DPS', 0, base.dps, withB.dps, 1) +
    tile('Spirit Power', 0, base.spirit, withB.spirit) +
    tile('Move speed', 0, base.moveSpeed, withB.moveSpeed, 2, ' m/s');
}

// --- Economy ---
function renderEconomy() {
  const { equipped, spend, credit, withB } = currentStats();
  $('#econStrip').innerHTML = `
    <div><span class="label">Purchase spend</span><span class="mono big">${fmt.souls(spend)}</span></div>
    <div><span class="label">Component credit</span><span class="mono big">${credit ? '−' + fmt.souls(credit) : '0'}</span></div>
    <div><span class="label">Items equipped</span><span class="mono big">${equipped.length}</span></div>`;
  const label = { weapon: v => `+${fmt.int(v)}% weapon damage`, vitality: v => `+${fmt.int(v)}% base health`, spirit: v => `+${fmt.int(v)} Spirit Power` };
  $('#econBars').innerHTML = SLOTS.map(slot => {
    const s = withB.spendBySlot[slot]; const next = nextInvestTier(currentStats().h, slot, s);
    const pct = next ? Math.min(100, (s / next) * 100) : 100;
    return `<div class="econ-bar" style="--c:${SLOT_COLOR[slot]}">
      <div class="econ-head"><span class="econ-name">${slot}</span><span class="mono">${fmt.souls(s)} souls</span></div>
      <div class="bar"><span style="width:${pct}%"></span></div>
      <div class="econ-foot mono"><span class="accent-c">${withB.inv[slot] ? label[slot](withB.inv[slot]) : 'No bonus yet'}</span><span class="muted">${next ? `next tier at ${fmt.souls(next)}` : 'max tier'}</span></div>
    </div>`;
  }).join('');
}

// --- Comparison table ---
const openSections = new Set(['Weapon', 'Vitality & movement', 'Spirit']);
function renderCompare() {
  const { base: b, withB: w } = currentStats();
  const row = (name, bv, wv, d = 0, unit = '') => `<tr><td>${name}</td><td class="mono">${d ? fmt.dec(bv, d) : fmt.int(bv)}${unit}</td><td class="mono">${d ? fmt.dec(wv, d) : fmt.int(wv)}${unit}</td><td class="mono ${wv - bv > 0.0001 ? 'up' : wv - bv < -0.0001 ? 'down' : 'muted'}">${fmt.delta(wv - bv, d)}${wv - bv && unit ? unit : ''}</td></tr>`;
  const sections = [
    ['Weapon', [row('Bullet damage', b.bulletDamage, w.bulletDamage, 2), row('Fire rate (shots/s)', b.fireRate, w.fireRate, 2), row('Weapon DPS', b.dps, w.dps, 1), row('Magazine', b.clip, w.clip)]],
    ['Vitality & movement', [row('Max health', b.health, w.health), row('Health regen', b.regen, w.regen, 1, '/s'), row('Bullet resist', b.bulletResist, w.bulletResist, 0, '%'), row('Spirit resist', b.techResist, w.techResist, 0, '%'), row('Move speed', b.moveSpeed, w.moveSpeed, 2, ' m/s'), row('Sprint speed', b.sprint, w.sprint, 2, ' m/s'), row('Stamina', b.stamina, w.stamina)]],
    ['Spirit', [row('Spirit Power', b.spirit, w.spirit), row('From items + investment', 0, w.itemSpirit)]],
  ];
  const names = { health: 'max health', spirit: 'Spirit Power', weaponPct: '% weapon damage', fireRate: '% fire rate', moveSpeed: 'm/s move speed', abilityDmg: 'ability damage', bulletResist: '% bullet resist', techResist: '% spirit resist', regen: 'health regen', clipPct: '% magazine', sprint: 'sprint', stamina: 'stamina' };
  const cond = w.conditional;
  const condHtml = cond.length
    ? `<ul class="cond-list">${cond.map(c => `<li><b>${esc(c.item)}</b><span class="mono">${c.value > 0 ? '+' : ''}${fmt.int(c.value)} ${names[c.key] || c.key}</span><span class="muted">conditional / active</span></li>`).join('')}</ul>`
    : '<p class="muted small">No conditional effects in the equipped items.</p>';
  $('#compare').innerHTML = sections.map(([title, rows]) => `
    <details class="cmp" ${openSections.has(title) ? 'open' : ''} data-sec="${title}"><summary>${title}</summary>
      <table class="cmp-table"><thead><tr><th>Stat</th><th>Base</th><th>With build</th><th>Change</th></tr></thead><tbody>${rows.join('')}</tbody></table>
    </details>`).join('') +
    `<details class="cmp" ${openSections.has('Item effects and conditions') ? 'open' : ''} data-sec="Item effects and conditions"><summary>Item effects and conditions</summary>${condHtml}</details>`;
}
$('#compare').addEventListener('toggle', e => { const d = e.target; if (d.dataset?.sec) d.open ? openSections.add(d.dataset.sec) : openSections.delete(d.dataset.sec); }, true);

// --- Chart ---
function renderChartCard() {
  const h = hero(); const abs = heroAbilities(h);
  $('#chartHero').textContent = h.name;
  $('#chartToggles').innerHTML = abs.map((a, slot) => `<button type="button" class="chip${ui.chart.visible[slot] ? ' on' : ''}" data-toggle="${slot}" aria-pressed="${ui.chart.visible[slot]}" style="--c:${SERIES_COLORS[slot]}"><i></i>${esc(a.name)}${a.damage ? '' : ' <span class="muted">(no dmg)</span>'}</button>`).join('');
  const series = damageSeries(h, abs, build, data.itemMap, ui.chart);
  const lv = levelFromSouls(h, build.souls);
  renderChart($('#chartSvg'), $('#chartTooltip'), series, ui.chart.visible, { currentBoon: lv.boons });
  const notes = ['Damage = base + rank upgrades + spirit scaling × Spirit Power.'];
  notes.push(lv.fromApi ? 'Level curve from the API.' : 'Level curve is an approximation.');
  notes.push('Spirit Power per boon, item Spirit Power and investment bonus tiers are client-side approximations when the API does not return them directly; ability unlocks and points follow the level curve (ranks cost 1 / 2 / 5 points). Conditional item effects are not added.');
  if (data.source === 'fallback') notes.unshift('Offline sample data: values are illustrative only.');
  $('#chartDisclaimer').textContent = notes.join(' ');
}
$('#chartToggles').addEventListener('click', e => { const b = e.target.closest('[data-toggle]'); if (!b) return; const s = +b.dataset.toggle; ui.chart.visible[s] = !ui.chart.visible[s]; renderChartCard(); });
$('#chartMode').addEventListener('change', e => { ui.chart.mode = e.target.value; renderChartCard(); });
$('#chartStage').addEventListener('change', e => { ui.chart.stage = e.target.value; renderChartCard(); });
let resizeRaf; new ResizeObserver(() => { cancelAnimationFrame(resizeRaf); resizeRaf = requestAnimationFrame(() => data && !$('#view-planner').hidden && renderChartCard()); }).observe($('#chartHost'));

// --- Catalog ---
function renderCatalog() {
  const { cat, tier, q } = ui.catalog;
  const ql = q.trim().toLowerCase();
  const items = data.items.filter(it => (cat === 'all' || it.slot === cat) && (tier === 'all' || (tier === '5' ? it.tier >= 5 : it.tier === +tier)) && (!ql || it.name.toLowerCase().includes(ql)));
  $('#catalogCount').textContent = `${items.length} item${items.length === 1 ? '' : 's'}`;
  $('#catalogList').innerHTML = items.length ? items.map(it => `
    <li class="cat-row" draggable="true" data-cls="${esc(it.className)}">
      <span class="grip" aria-hidden="true">⋮⋮</span>
      ${iconHtml(it.image, it.name, SLOT_COLOR[it.slot])}
      <span class="item-main"><span class="item-name">${esc(it.name)}</span><span class="item-meta">T${it.tier} · <span style="color:${SLOT_COLOR[it.slot]}">${it.slot}</span></span></span>
      <span class="mono cost">${fmt.souls(it.cost)}</span>
      <button class="add-btn" type="button" data-add="${esc(it.className)}" aria-label="Add ${esc(it.name)}">+</button>
    </li>`).join('') : '<li class="stage-empty">No items match.</li>';
  renderCatalogMarks();
}
function renderCatalogMarks() {
  document.querySelectorAll('#catalogList .cat-row').forEach(r => {
    const on = inBuild(r.dataset.cls); r.classList.toggle('owned', on);
    const b = r.querySelector('.add-btn'); b.textContent = on ? '✓' : '+'; b.title = on ? 'In build, click to remove' : `Add to ${STAGE_LABEL[ui.catalog.addTo]}`;
  });
}
$('#catalogList').addEventListener('click', e => {
  const b = e.target.closest('[data-add]'); if (!b) return;
  const cls = b.dataset.add;
  if (inBuild(cls)) { STAGES.forEach(st => { build.items[st] = build.items[st].filter(c => c !== cls); }); renderComputed(); }
  else addItem(cls, ui.catalog.addTo);
});
$('#catalogSearch').addEventListener('input', e => { ui.catalog.q = e.target.value; renderCatalog(); });
$('#catalogTabs').addEventListener('click', e => {
  const b = e.target.closest('[data-cat]'); if (!b) return;
  ui.catalog.cat = b.dataset.cat;
  document.querySelectorAll('#catalogTabs button').forEach(x => { x.classList.toggle('active', x === b); x.setAttribute('aria-selected', x === b); });
  renderCatalog();
});
$('#addTo').addEventListener('change', e => { ui.catalog.addTo = e.target.value; renderCatalogMarks(); });
$('#tierFilter').addEventListener('change', e => { ui.catalog.tier = e.target.value; renderCatalog(); });

// --- Banner inputs ---
$('#heroSelect').addEventListener('change', e => {
  build.hero = e.target.value; build.abilityOrder = [];
  renderBannerCard(); renderComputed();
});
$('#buildTitle').addEventListener('input', e => { build.title = e.target.value; saveDraft(build); });
$('#buildArchetype').addEventListener('input', e => { build.archetype = e.target.value; saveDraft(build); });
$('#buildNotes').addEventListener('input', e => { build.notes = e.target.value; saveDraft(build); });
$('#soulsEarned').addEventListener('input', e => { const v = Math.max(0, Math.min(200000, +e.target.value || 0)); build.souls = v; renderComputed(); });
$('#itemsThrough').addEventListener('change', e => { ui.itemsThrough = e.target.value; renderComputed(); });

$('#saveBuild').addEventListener('click', () => {
  const saved = saveBuild(build);
  if (saved) { build.id = saved.id; saveDraft(build); toast('Build saved to My builds'); } else toast('Could not save (browser storage is full or blocked)');
});
$('#shareBuild').addEventListener('click', async () => {
  const url = shareUrl(build);
  history.replaceState(null, '', url);
  lastShare = parseHash().share;
  try { await navigator.clipboard.writeText(url); toast('Share link copied'); }
  catch { prompt('Copy this share link:', url); }
});
$('#newBuild').addEventListener('click', () => {
  if (build.items.early.length + build.items.mid.length + build.items.late.length + build.abilityOrder.length && !confirm('Start a new build? Unsaved changes to this one will be lost.')) return;
  build = newBuild(hero()?.className); renderAll(); toast('New build started');
});

// ---------------- other views ----------------
function renderHeroes() {
  $('#heroGrid').innerHTML = data.heroes.map(h => {
    const s = computeStats(h, 0, []);
    return `<article class="hero-card${h.className === build.hero ? ' current' : ''}">
      <div class="hero-card-img" style="${h.background ? `background-image:url('${esc(h.background)}')` : ''}">${h.card ? `<img src="${esc(h.card)}" alt="" loading="lazy">` : `<b>${esc(h.name[0])}</b>`}</div>
      <div class="hero-card-body">
        <h3>${esc(h.name)}</h3>
        ${h.role ? `<p class="muted small">${esc(h.role)}</p>` : ''}
        <dl class="mono"><div><dt>Health</dt><dd>${fmt.int(s.health)}</dd></div><div><dt>DPS</dt><dd>${fmt.dec(s.dps, 1)}</dd></div><div><dt>Speed</dt><dd>${fmt.dec(s.moveSpeed, 1)}</dd></div></dl>
        <button class="btn btn-sm" data-hero="${esc(h.className)}" type="button">Plan build</button>
      </div></article>`;
  }).join('');
}
$('#heroGrid').addEventListener('click', e => {
  const b = e.target.closest('[data-hero]'); if (!b) return;
  if (b.dataset.hero !== build.hero) { build.hero = b.dataset.hero; build.abilityOrder = []; }
  location.hash = '#/planner';
});

function renderBuilds() {
  const arr = listBuilds();
  $('#buildsList').innerHTML = arr.length ? arr.map(b => {
    const h = data?.heroes.find(x => x.className === b.hero);
    const spend = data ? resolveItems(b, data.itemMap, 'late').spend : 0;
    const count = b.items.early.length + b.items.mid.length + b.items.late.length;
    return `<article class="build-row">
      ${iconHtml(h?.icon, h?.name || '?', '#c8df52', 'icon icon-lg')}
      <div class="build-main"><h3>${esc(b.title || 'Untitled build')}</h3><p class="muted small">${esc(h?.name || b.hero)} · ${count} items · <span class="mono">${fmt.souls(spend)}</span> souls${b.updatedAt ? ` · saved ${new Date(b.updatedAt).toLocaleDateString()}` : ''}</p></div>
      <div class="btn-row"><button class="btn btn-sm" data-open="${b.id}">Open</button><button class="btn-outline btn-sm" data-share="${b.id}">Copy link</button><button class="btn-ghost btn-sm danger" data-del="${b.id}">Delete</button></div>
    </article>`;
  }).join('') : '<div class="card empty"><p>No saved builds yet.</p><a class="btn" href="#/planner">Open the planner</a></div>';
}
$('#buildsList').addEventListener('click', async e => {
  const t = e.target.closest('button'); if (!t) return;
  if (t.dataset.open) { const b = getBuild(t.dataset.open); if (b) { build = b; location.hash = '#/planner'; } }
  if (t.dataset.share) { const b = getBuild(t.dataset.share); const url = shareUrl(b); try { await navigator.clipboard.writeText(url); toast('Share link copied'); } catch { prompt('Copy this share link:', url); } }
  if (t.dataset.del && confirm('Delete this saved build?')) { deleteBuild(t.dataset.del); renderBuilds(); }
});

// ---------------- routing ----------------
let lastShare = null;
function route() {
  const r = parseHash();
  document.querySelectorAll('.view').forEach(v => { v.hidden = v.id !== `view-${r.view}`; });
  document.querySelectorAll('[data-nav]').forEach(a => a.classList.toggle('active', a.dataset.nav === r.view));
  if (!data) return;
  if (r.share && r.share !== lastShare) {
    lastShare = r.share;
    const b = decodeShare(r.share);
    if (b) { if (encodeShareSafe(build) !== r.share) toast('Shared build loaded'); build = b; }
    else { banners.push({ level: 'warn', title: 'Share link could not be read', message: 'The build in this link is damaged or from an incompatible version.' }); renderBanners(); }
  }
  if (r.view === 'planner') {
    // Drop items the current dataset doesn't know so totals stay honest.
    const unknown = STAGES.flatMap(st => build.items[st].filter(c => !data.itemMap.has(c)));
    if (unknown.length) {
      STAGES.forEach(st => { build.items[st] = build.items[st].filter(c => data.itemMap.has(c)); });
      banners.push({ level: 'warn', title: `${unknown.length} item${unknown.length > 1 ? 's' : ''} removed`, message: 'They are not in the current item data (patch change or offline sample).' });
      renderBanners();
    }
    renderAll();
  }
  if (r.view === 'heroes') renderHeroes();
  if (r.view === 'builds') renderBuilds();
}
window.addEventListener('hashchange', route);

// ---------------- boot ----------------
async function boot(force = false) {
  renderStatus();
  const { dataset, diagnostics } = await loadData({ force });
  data = dataset; banners = diagnostics;
  renderBanners(); renderStatus();
  if (!data) { document.querySelectorAll('.view').forEach(v => { v.hidden = true; }); return; }
  build = sanitizeBuild(build);
  route();
}
$('#refreshData').addEventListener('click', async () => {
  const btn = $('#refreshData'); btn.disabled = true; btn.textContent = '…';
  clearCache(); await boot(true);
  btn.disabled = false; btn.textContent = 'Refresh';
  if (data) toast(data.source === 'live' ? 'Fresh data loaded' : 'Refresh failed, see banner');
});

// Expose for debugging in the console.
window.DLB = { get data() { return data; }, get build() { return build; }, CONFIG };
route();
boot();
