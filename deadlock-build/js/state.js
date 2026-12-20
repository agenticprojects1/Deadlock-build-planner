// Build state, localStorage persistence ("My builds") and shareable URL hash.

const BUILDS_KEY = 'dlb.builds.v1';
const DRAFT_KEY = 'dlb.draft.v1';

export function newBuild(heroClass = 'hero_wraith') {
  return {
    id: null,
    hero: heroClass,
    title: 'Untitled build',
    archetype: '',
    items: { early: [], mid: [], late: [] },
    abilityOrder: [],
    souls: 15000,
    notes: '',
    updatedAt: null,
  };
}

export function sanitizeBuild(b) {
  const base = newBuild();
  if (!b || typeof b !== 'object') return base;
  const out = { ...base };
  if (typeof b.id === 'string') out.id = b.id;
  if (typeof b.hero === 'string') out.hero = b.hero;
  if (typeof b.title === 'string') out.title = b.title.slice(0, 80);
  if (typeof b.archetype === 'string') out.archetype = b.archetype.slice(0, 120);
  if (typeof b.notes === 'string') out.notes = b.notes.slice(0, 4000);
  if (Number.isFinite(+b.souls)) out.souls = Math.max(0, Math.min(200000, Math.round(+b.souls)));
  if (Array.isArray(b.abilityOrder)) out.abilityOrder = b.abilityOrder.map(Number).filter(n => n >= 0 && n <= 3).slice(0, 16);
  if (b.items && typeof b.items === 'object') {
    for (const st of ['early', 'mid', 'late']) out.items[st] = Array.isArray(b.items[st]) ? b.items[st].filter(x => typeof x === 'string').slice(0, 20) : [];
  }
  if (b.updatedAt) out.updatedAt = b.updatedAt;
  return out;
}

// ---- My builds ----
export function listBuilds() {
  try { const arr = JSON.parse(localStorage.getItem(BUILDS_KEY) || '[]'); return Array.isArray(arr) ? arr.map(sanitizeBuild) : []; } catch { return []; }
}
function writeBuilds(arr) {
  try { localStorage.setItem(BUILDS_KEY, JSON.stringify(arr)); return true; } catch { return false; }
}
export function saveBuild(build) {
  const arr = listBuilds();
  const b = sanitizeBuild(build);
  if (!b.id) b.id = 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  b.updatedAt = new Date().toISOString();
  const i = arr.findIndex(x => x.id === b.id);
  if (i >= 0) arr[i] = b; else arr.unshift(b);
  return writeBuilds(arr) ? b : null;
}
export function deleteBuild(id) { writeBuilds(listBuilds().filter(b => b.id !== id)); }
export function getBuild(id) { return listBuilds().find(b => b.id === id) || null; }

// ---- draft autosave ----
export function saveDraft(build) { try { localStorage.setItem(DRAFT_KEY, JSON.stringify(build)); } catch { /* ignore */ } }
export function loadDraft() { try { const r = localStorage.getItem(DRAFT_KEY); return r ? sanitizeBuild(JSON.parse(r)) : null; } catch { return null; } }

// ---- share encoding (base64url JSON, compact keys) ----
function b64urlEncode(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = ''; bytes.forEach(b => { bin += String.fromCharCode(b); });
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64urlDecode(s) {
  const pad = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  const bin = atob(pad);
  return new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0)));
}
export function encodeShare(build) {
  const c = { h: build.hero, t: build.title, a: build.archetype, i: [build.items.early, build.items.mid, build.items.late], o: build.abilityOrder.join(''), s: build.souls, n: build.notes };
  return b64urlEncode(JSON.stringify(c));
}
export function decodeShare(str) {
  try {
    const c = JSON.parse(b64urlDecode(str));
    return sanitizeBuild({ hero: c.h, title: c.t, archetype: c.a, items: { early: c.i?.[0], mid: c.i?.[1], late: c.i?.[2] }, abilityOrder: String(c.o || '').split('').map(Number), souls: c.s, notes: c.n });
  } catch { return null; }
}

// ---- routing: #/planner, #/heroes, #/builds, #/planner?b=<share> ----
export function parseHash() {
  const h = location.hash.replace(/^#\/?/, '');
  const [path, query] = h.split('?');
  const params = new URLSearchParams(query || '');
  return { view: ['planner', 'heroes', 'builds'].includes(path) ? path : 'planner', share: params.get('b'), load: params.get('id') };
}
export function shareUrl(build) {
  const u = new URL(location.href);
  u.hash = `#/planner?b=${encodeShare(build)}`;
  return u.toString();
}
