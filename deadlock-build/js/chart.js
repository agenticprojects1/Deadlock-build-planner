// Dependency-free SVG multi-line chart: boon level (x) vs projected ability damage (y).
import { fmt } from './model.js';

export const SERIES_COLORS = ['#c8df52', '#5ec8d8', '#e8955a', '#b48cf0'];
const NS = 'http://www.w3.org/2000/svg';
const el = (tag, attrs = {}) => { const n = document.createElementNS(NS, tag); for (const k in attrs) n.setAttribute(k, attrs[k]); return n; };

function niceMax(v) {
  if (v <= 0) return 100;
  const p = 10 ** Math.floor(Math.log10(v));
  const m = v / p;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * p;
}

export function renderChart(host, tooltip, series, visible, { currentBoon } = {}) {
  host.innerHTML = '';
  const W = Math.max(320, host.clientWidth || 640);
  const H = Math.round(Math.min(300, Math.max(220, W * 0.36)));
  const m = { t: 14, r: 16, b: 34, l: 48 };
  const iw = W - m.l - m.r; const ih = H - m.t - m.b;
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': 'Projected ability damage by boon level' });
  host.appendChild(svg);

  const shown = series.filter(s => visible[s.slot]);
  const maxBoon = series[0] ? series[0].points.length - 1 : 35;
  let maxY = 0;
  shown.forEach(s => s.points.forEach(p => { if (p.dmg) maxY = Math.max(maxY, p.dmg.total); }));
  maxY = niceMax(maxY * 1.08);
  const x = b => m.l + (b / maxBoon) * iw;
  const y = v => m.t + ih - (v / maxY) * ih;

  // grid + axes
  const g = el('g', { class: 'chart-grid' }); svg.appendChild(g);
  for (let i = 0; i <= 4; i++) {
    const v = (maxY / 4) * i; const yy = y(v);
    g.appendChild(el('line', { x1: m.l, x2: W - m.r, y1: yy, y2: yy }));
    const t = el('text', { x: m.l - 8, y: yy + 4, 'text-anchor': 'end', class: 'chart-tick' }); t.textContent = fmt.int(v); svg.appendChild(t);
  }
  const step = maxBoon > 24 ? 5 : maxBoon > 12 ? 2 : 1;
  for (let b = 0; b <= maxBoon; b += step) {
    const t = el('text', { x: x(b), y: H - m.b + 18, 'text-anchor': 'middle', class: 'chart-tick' }); t.textContent = b; svg.appendChild(t);
  }
  const xl = el('text', { x: m.l + iw / 2, y: H - 2, 'text-anchor': 'middle', class: 'chart-axis' }); xl.textContent = 'BOON LEVEL'; svg.appendChild(xl);

  if (currentBoon != null && currentBoon <= maxBoon) {
    svg.appendChild(el('line', { x1: x(currentBoon), x2: x(currentBoon), y1: m.t, y2: m.t + ih, class: 'chart-current' }));
    const lt = el('text', { x: x(currentBoon) + 4, y: m.t + 10, class: 'chart-current-label' }); lt.textContent = 'YOU'; svg.appendChild(lt);
  }

  const anyDmg = shown.some(s => s.points.some(p => p.dmg));
  if (!shown.length || !anyDmg) {
    const t = el('text', { x: m.l + iw / 2, y: m.t + ih / 2, 'text-anchor': 'middle', class: 'chart-empty' });
    t.textContent = !shown.length ? 'Turn on an ability to see its curve'
      : shown.some(s => s.points.some(p => p.rank >= 0)) ? 'These abilities deal no direct damage'
      : 'Set an ability order below, or switch Ranks to Base or Max';
    svg.appendChild(t);
  }

  // lines (gaps where ability is locked or deals no damage)
  shown.forEach(s => {
    let d = ''; let pen = false;
    s.points.forEach(p => {
      if (!p.dmg) { pen = false; return; }
      d += `${pen ? 'L' : 'M'}${x(p.boon).toFixed(1)},${y(p.dmg.total).toFixed(1)}`; pen = true;
    });
    if (d) svg.appendChild(el('path', { d, fill: 'none', stroke: SERIES_COLORS[s.slot], 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
  });

  // hover
  const guide = el('line', { y1: m.t, y2: m.t + ih, class: 'chart-guide', visibility: 'hidden' }); svg.appendChild(guide);
  const dots = shown.map(s => { const c = el('circle', { r: 4, fill: SERIES_COLORS[s.slot], stroke: '#11130f', 'stroke-width': 2, visibility: 'hidden' }); svg.appendChild(c); return c; });
  const overlay = el('rect', { x: m.l, y: m.t, width: iw, height: ih, fill: 'transparent' }); svg.appendChild(overlay);

  const hide = () => { guide.setAttribute('visibility', 'hidden'); dots.forEach(d => d.setAttribute('visibility', 'hidden')); tooltip.hidden = true; };
  const move = evt => {
    const rect = svg.getBoundingClientRect();
    const px = ((evt.clientX - rect.left) / rect.width) * W;
    const b = Math.max(0, Math.min(maxBoon, Math.round(((px - m.l) / iw) * maxBoon)));
    guide.setAttribute('x1', x(b)); guide.setAttribute('x2', x(b)); guide.setAttribute('visibility', 'visible');
    let rows = '';
    shown.forEach((s, i) => {
      const p = s.points[b];
      if (p.dmg) { dots[i].setAttribute('cx', x(b)); dots[i].setAttribute('cy', y(p.dmg.total)); dots[i].setAttribute('visibility', 'visible'); } else dots[i].setAttribute('visibility', 'hidden');
      rows += tooltipRow(s, p);
    });
    tooltip.innerHTML = `<div class="tt-head">Boon ${b} · ${fmt.int(shown[0] ? shown[0].points[b].spirit : 0)} Spirit Power</div>${rows}`;
    tooltip.hidden = false;
    const hostRect = host.getBoundingClientRect();
    const left = evt.clientX - hostRect.left; const ttW = tooltip.offsetWidth;
    tooltip.style.left = `${Math.min(Math.max(8, left + 14), hostRect.width - ttW - 8)}px`;
    tooltip.style.top = `${Math.max(0, evt.clientY - hostRect.top - 20)}px`;
  };
  overlay.addEventListener('pointermove', move);
  overlay.addEventListener('pointerdown', move);
  overlay.addEventListener('pointerleave', hide);
}

function tooltipRow(s, p) {
  const name = s.ability.name;
  const sw = `<i style="background:${SERIES_COLORS[s.slot]}"></i>`;
  if (p.rank < 0) return `<div class="tt-row">${sw}<b>${name}</b><span class="tt-muted">locked at this boon</span></div>`;
  if (!p.dmg) return `<div class="tt-row">${sw}<b>${name}</b><span class="tt-muted">no direct damage</span></div>`;
  const d = p.dmg;
  return `<div class="tt-row">${sw}<b>${name}</b><span class="tt-val">${fmt.int(d.total)}</span></div>
    <div class="tt-sub">base ${fmt.int(d.base)}${d.upgrade ? ` + ${fmt.int(d.upgrade)} rank` : ''} · ×${fmt.dec(d.scale, 2)} spirit scaling<br>
    boon +${fmt.int(d.boonContribution)} · items ${d.itemDelta >= 0 ? '+' : ''}${fmt.int(d.itemDelta)} vs no items · rank ${p.rank}</div>`;
}
