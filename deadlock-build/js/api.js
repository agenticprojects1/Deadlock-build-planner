// Data layer: fetch, cache (localStorage + TTL), schema guard, normalize.
// Hero / ability / item definitions come from the Deadlock API assets routes:
//   https://api.deadlock-api.com/v1/assets/heroes
//   https://api.deadlock-api.com/v1/assets/items/by-type/{upgrade|ability|weapon}
// The old host assets.deadlock-api.com is kept only as a secondary source.

const DEFAULTS = {
  sources: [
    { name: 'api.deadlock-api.com', base: 'https://api.deadlock-api.com/v1/assets', heroes: '/heroes', byType: t => `/items/by-type/${t}` },
    { name: 'assets.deadlock-api.com (legacy)', base: 'https://assets.deadlock-api.com/v2', heroes: '/heroes?only_active=true', byType: t => `/items/by-type/${t}` },
  ],
  ttlMs: 6 * 60 * 60 * 1000, // 6 hours
  timeoutMs: 20000,
  fallbackUrl: './data/fallback.json',
};
export const CONFIG = Object.assign({}, DEFAULTS, window.DLB_CONFIG || {});

// Raw responses are several MB (too big for localStorage), so the cache holds
// the normalized dataset instead, which is a few hundred KB.
const CACHE_KEY = 'dlb.cache.v3.dataset';
const SCHEMA_VERSION = 3;

export class ApiError extends Error {
  constructor(kind, message, detail) {
    super(message);
    this.kind = kind; // 'cors' | 'rate' | 'http' | 'schema' | 'timeout'
    this.detail = detail;
  }
}

function readCache() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const entry = JSON.parse(raw);
    if (!entry || entry.v !== SCHEMA_VERSION || typeof entry.t !== 'number' || !entry.data) return null;
    return entry;
  } catch { return null; }
}
function writeCache(data) {
  try { localStorage.setItem(CACHE_KEY, JSON.stringify({ v: SCHEMA_VERSION, t: Date.now(), data })); return true; }
  catch { return false; }
}
export function clearCache() {
  try { Object.keys(localStorage).filter(k => k.startsWith('dlb.cache.')).forEach(k => localStorage.removeItem(k)); } catch { /* storage unavailable */ }
}

async function fetchJson(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), CONFIG.timeoutMs);
  let res;
  try {
    // No custom headers: keeps this a "simple" CORS request (no preflight).
    res = await fetch(url, { signal: ctrl.signal });
  } catch (e) {
    clearTimeout(timer);
    if (e.name === 'AbortError') throw new ApiError('timeout', `Timed out after ${CONFIG.timeoutMs / 1000}s`, url);
    throw new ApiError('cors', 'Network or CORS error (request blocked or host unreachable)', url);
  }
  clearTimeout(timer);
  if (res.status === 429) {
    const retry = res.headers.get('Retry-After');
    throw new ApiError('rate', `Rate limited (HTTP 429)${retry ? `, retry after ${retry}s` : ''}`, url);
  }
  if (!res.ok) throw new ApiError('http', `HTTP ${res.status} ${res.statusText}`, url);
  try { return await res.json(); } catch { throw new ApiError('schema', 'Response was not valid JSON', url); }
}

// ---------- schema guards ----------
function guardArray(data, name, required) {
  if (!Array.isArray(data)) throw new ApiError('schema', `${name}: expected an array, got ${data === null ? 'null' : typeof data}`);
  if (!data.length) throw new ApiError('schema', `${name}: empty array`);
  const sample = data.slice(0, 10);
  for (const field of required) {
    if (!sample.some(o => o && o[field] !== undefined)) throw new ApiError('schema', `${name}: missing required field "${field}"`);
  }
  return data;
}

// ---------- helpers ----------
const num = v => {
  if (v == null) return NaN;
  if (typeof v === 'number') return v;
  if (typeof v === 'object' && 'value' in v) return num(v.value);
  const m = String(v).match(/-?\d+(\.\d+)?/);
  return m ? parseFloat(m[0]) : NaN;
};
const firstNum = (obj, keys, dflt = 0) => {
  if (!obj) return dflt;
  for (const k of keys) { const n = num(obj[k]); if (Number.isFinite(n)) return n; }
  return dflt;
};
function pickImage(obj, keys) {
  if (!obj) return '';
  for (const k of keys) if (typeof obj[k] === 'string' && obj[k]) return obj[k];
  return '';
}
export function prettyName(s) {
  return String(s).replace(/^(citadel_ability_|ability_|upgrade_|fb_)/, '').replace(/_/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2').replace(/\b\w/g, c => c.toUpperCase());
}

// ---------- item stats ----------
// Primary: the property's provided_property_type (stable game modifier names).
// Secondary: property-name aliases (older payloads and the offline sample).
const MODIFIER_RULES = [
  [/^MODIFIER_VALUE_HEALTH_MAX$|^MODIFIER_VALUE_BONUS_HEALTH$/, 'health'],
  [/^MODIFIER_VALUE_TECH_POWER$/, 'spirit'],
  [/^MODIFIER_VALUE_WEAPON_DAMAGE_INCREASE$|^MODIFIER_VALUE_WEAPON_POWER$|^MODIFIER_VALUE_BASE_WEAPON_DAMAGE_INCREASE$/, 'weaponPct'],
  [/FIRE_RATE/, 'fireRate'],
  [/^MODIFIER_VALUE_(MOVEMENT_SPEED_MAX|MOVE_SPEED_MAX|BONUS_MOVE_SPEED)$/, 'moveSpeed'],
  [/SPRINT_SPEED/, 'sprint'],
  [/^MODIFIER_VALUE_BULLET_ARMOR_DAMAGE_RESIST$|^MODIFIER_VALUE_BULLET_RESIST$/, 'bulletResist'],
  [/^MODIFIER_VALUE_TECH_ARMOR_DAMAGE_RESIST$|^MODIFIER_VALUE_TECH_RESIST$/, 'techResist'],
  [/^MODIFIER_VALUE_HEALTH_REGEN_PER_SECOND$/, 'regen'],
  [/^MODIFIER_VALUE_AMMO_CLIP_SIZE_PERCENT$/, 'clipPct'],
  [/^MODIFIER_VALUE_STAMINA$/, 'stamina'],
];
const NAME_ALIASES = {
  health: ['BonusHealth', 'BonusMaxHealth'],
  spirit: ['TechPower', 'BonusSpiritPower', 'BonusTechPower'],
  weaponPct: ['BaseAttackDamagePercent', 'BonusWeaponPower', 'WeaponPower'],
  fireRate: ['BonusFireRate', 'FireRate'],
  moveSpeed: ['BonusMoveSpeed'],
  sprint: ['BonusSprintSpeed'],
  bulletResist: ['BulletResist', 'BonusBulletResist'],
  techResist: ['TechResist', 'BonusTechResist'],
  regen: ['BonusHealthRegen'],
  clipPct: ['BonusClipSizePercent'],
  stamina: ['BonusStamina'],
  abilityDmg: ['BonusAbilityDamage'],
};
const NAME_TO_KEY = Object.fromEntries(Object.entries(NAME_ALIASES).flatMap(([k, names]) => names.map(n => [n, k])));
export const STAT_KEYS = Object.keys(NAME_ALIASES);

function statKeyFor(name, p) {
  const ppt = p && typeof p === 'object' ? p.provided_property_type : null;
  if (ppt) {
    if (/NPC|NON_HERO|SLOW|_ALT_FIRE/.test(ppt)) return null; // situational, not a base stat
    for (const [re, key] of MODIFIER_RULES) if (re.test(ppt)) return key;
    return null;
  }
  return NAME_TO_KEY[name] || null;
}

function normalizeItemProps(props) {
  const stats = {}; const conditional = {};
  if (!props || typeof props !== 'object') return { stats, conditional };
  for (const [name, p] of Object.entries(props)) {
    const key = statKeyFor(name, p);
    if (!key) continue;
    const v = num(p);
    if (!Number.isFinite(v) || v === 0) continue;
    const flags = p && typeof p === 'object' ? [].concat(p.usage_flags || []).join(' ') : '';
    const isCond = typeof p === 'object' && (!!p.conditional || /Conditional/i.test(flags) || p.tooltip_section === 'active');
    const target = isCond ? conditional : stats;
    target[key] = (target[key] || 0) + v;
  }
  return { stats, conditional };
}

// ---------- abilities ----------
function normalizeAbility(raw) {
  const props = raw.properties || {};
  const upgrades = Array.isArray(raw.upgrades) ? raw.upgrades : [];
  const candidates = [];
  for (const [name, p] of Object.entries(props)) {
    if (!p || typeof p !== 'object') continue;
    const sf = p.scale_function || {};
    const spiritScaled = /ETechPower/.test(sf.specific_stat_scale_type || '') || /tech_damage/.test(sf.class_name || '');
    const looksDamage = /damage|dps/i.test(name) && !/reduction|resist|amp|taken|percent|pct|duration|radius|range/i.test(name);
    if (!looksDamage && !(spiritScaled && /damage/.test(p.css_class || ''))) continue;
    const base = num(p);
    if (!Number.isFinite(base)) continue;
    const scale = spiritScaled ? num(sf.stat_scale) : 0;
    const bonuses = [0, 1, 2].map(i => {
      const u = upgrades[i]; if (!u || !Array.isArray(u.property_upgrades)) return 0;
      return u.property_upgrades.filter(pu => pu.name === name).reduce((s, pu) => s + (num(pu.bonus) || 0), 0);
    });
    candidates.push({ name, label: p.label || prettyName(name), base, scale: Number.isFinite(scale) ? scale : 0, bonuses, spiritScaled });
  }
  const weight = c => (c.spiritScaled ? 1e6 : 0) + c.base + c.scale * 60 + c.bonuses.reduce((s, x) => s + x, 0);
  candidates.sort((a, b) => weight(b) - weight(a));
  const dmg = candidates.find(c => c.base > 0 || c.scale > 0 || c.bonuses.some(x => x)) || null;
  const desc = raw.description || {};
  const strip = s => String(s || '').replace(/<[^>]+>/g, '').trim();
  const upgradeText = [0, 1, 2].map(i => {
    const t = strip(desc[`t${i + 1}_desc`]);
    if (t) return t;
    const u = upgrades[i];
    if (u && Array.isArray(u.property_upgrades) && u.property_upgrades.length) {
      return u.property_upgrades.map(pu => `${num(pu.bonus) > 0 ? '+' : ''}${pu.bonus} ${prettyName(pu.name)}`).join(', ');
    }
    return `Tier ${i + 1} upgrade`;
  });
  return {
    className: raw.class_name,
    name: raw.name || prettyName(raw.class_name || 'Ability'),
    image: pickImage(raw, ['image_webp', 'image']),
    isUltimate: raw.ability_type === 'ultimate' || false,
    damage: dmg ? { name: dmg.name, label: dmg.label, base: dmg.base, scale: dmg.scale, bonuses: dmg.bonuses } : null,
    upgradeText,
  };
}

// ---------- heroes ----------
function normalizeLevels(levelInfo) {
  if (!levelInfo || typeof levelInfo !== 'object') return null;
  const rows = Object.entries(levelInfo)
    .map(([k, v]) => ({ level: parseInt(k, 10), v }))
    .filter(r => Number.isFinite(r.level) && r.v && Number.isFinite(Number(r.v.required_gold)))
    .sort((a, b) => a.level - b.level);
  if (rows.length < 5) return null;
  const count = (v, re) => [].concat(v.bonus_currencies || []).filter(c => re.test(c)).length;
  return {
    souls: rows.map(r => Number(r.v.required_gold)),
    unlocks: rows.map(r => count(r.v, /AbilityUnlock/)),
    points: rows.map(r => count(r.v, /AbilityPoint/)),
  };
}

function normalizeCostBonuses(raw) {
  const cb = raw.cost_bonuses || raw.purchase_bonuses;
  if (!cb || typeof cb !== 'object') return null;
  const out = {};
  for (const slot of ['weapon', 'vitality', 'spirit']) {
    const arr = Array.isArray(cb[slot]) ? cb[slot] : [];
    const rows = arr.map(r => ({ at: num(r.gold_threshold ?? r.threshold), bonus: num(r.bonus ?? r.value) }))
      .filter(r => Number.isFinite(r.at) && Number.isFinite(r.bonus)).sort((a, b) => a.at - b.at);
    if (rows.length) out[slot] = rows;
  }
  return Object.keys(out).length ? out : null;
}

function normalizeHero(raw, weaponsByClass) {
  const s = raw.starting_stats || {};
  const sig = raw.items || {};
  const abilityClasses = ['signature1', 'signature2', 'signature3', 'signature4'].map(k => sig[k]).filter(Boolean);
  let weapon = raw.weapon; // inline in the offline sample
  if (!weapon) {
    const wi = (weaponsByClass.get(sig.weapon_primary) || {}).weapon_info || {};
    const cycle = num(wi.cycle_time);
    weapon = {
      bullet_damage: num(wi.bullet_damage),
      rounds_per_second: Number.isFinite(num(wi.shots_per_second)) ? num(wi.shots_per_second) : (cycle > 0 ? 1 / cycle : NaN),
      pellets: num(wi.bullets) || 1,
      clip_size: num(wi.clip_size),
      reload_duration: num(wi.reload_duration),
    };
  }
  const lv = raw.standard_level_up_upgrades || {};
  const imgs = raw.images || {};
  const desc = raw.description || {};
  return {
    id: raw.id,
    className: raw.class_name,
    name: raw.name,
    role: desc.role || desc.playstyle || '',
    color: (raw.colors && raw.colors.style_hex) || '',
    card: pickImage(imgs, ['icon_hero_card_webp', 'icon_hero_card', 'hero_card_gloat_webp', 'hero_card_gloat']),
    background: pickImage(imgs, ['background_image_webp', 'background_image']),
    icon: pickImage(imgs, ['icon_image_small_webp', 'icon_image_small', 'minimap_image_webp', 'minimap_image', 'icon_hero_card_webp']),
    stats: {
      health: firstNum(s, ['max_health'], 600),
      regen: firstNum(s, ['base_health_regen'], 2),
      moveSpeed: firstNum(s, ['max_move_speed'], 6.8),
      sprint: firstNum(s, ['sprint_speed'], 1.5),
      stamina: firstNum(s, ['stamina'], 3),
      bulletResist: firstNum(s, ['bullet_armor_damage_reduction'], 0),
      techResist: firstNum(s, ['tech_armor_damage_reduction'], 0),
    },
    weapon: {
      bulletDamage: num(weapon.bullet_damage) || 5,
      rps: num(weapon.rounds_per_second) || 8,
      pellets: num(weapon.pellets) || 1,
      clip: num(weapon.clip_size) || 30,
      reload: num(weapon.reload_duration) || 2.5,
    },
    perBoon: {
      bulletDamage: firstNum(lv, ['MODIFIER_VALUE_BASE_BULLET_DAMAGE_FROM_LEVEL'], 0.1),
      health: firstNum(lv, ['MODIFIER_VALUE_BASE_HEALTH_FROM_LEVEL'], 30),
      spirit: firstNum(lv, ['MODIFIER_VALUE_TECH_POWER'], 1),
    },
    levels: normalizeLevels(raw.level_info),
    costBonuses: normalizeCostBonuses(raw),
    abilityClasses,
  };
}

function normalizeItem(raw) {
  const { stats, conditional } = normalizeItemProps(raw.properties);
  return {
    className: raw.class_name,
    id: raw.id,
    name: raw.name || prettyName(raw.class_name),
    slot: String(raw.item_slot_type || '').toLowerCase().replace('tech', 'spirit'),
    tier: num(raw.item_tier) || 1,
    cost: num(raw.cost) || 0,
    image: pickImage(raw, ['shop_image_webp', 'shop_image', 'image_webp', 'image']),
    active: !!raw.is_active_item || raw.activation === 'press',
    components: Array.isArray(raw.component_items) ? raw.component_items : [],
    stats, conditional,
  };
}

// Builds the compact, cacheable dataset from raw API arrays.
function buildCompact(heroesRaw, upgradesRaw, abilitiesRaw, weaponsRaw) {
  guardArray(heroesRaw, 'heroes', ['class_name', 'name']);
  guardArray(upgradesRaw, 'items (upgrade)', ['class_name', 'item_slot_type']);
  const weaponsByClass = new Map((weaponsRaw || []).filter(w => w && w.class_name).map(w => [w.class_name, w]));
  const heroes = heroesRaw
    .filter(h => h && h.player_selectable !== false && !h.disabled && !h.in_development)
    .map(h => normalizeHero(h, weaponsByClass))
    .filter(h => h.abilityClasses.length === 4)
    .sort((a, b) => a.name.localeCompare(b.name));
  const needed = new Set(heroes.flatMap(h => h.abilityClasses));
  const abilities = (abilitiesRaw || []).filter(a => a && needed.has(a.class_name)).map(normalizeAbility);
  const items = upgradesRaw
    .filter(i => i && (i.type === undefined || i.type === 'upgrade') && i.shopable !== false && !i.disabled
      && ['weapon', 'vitality', 'spirit', 'tech'].includes(String(i.item_slot_type).toLowerCase())
      && i.name && i.name !== i.class_name)
    .map(normalizeItem)
    .filter(i => i.cost > 0)
    .sort((a, b) => a.tier - b.tier || a.cost - b.cost || a.name.localeCompare(b.name));
  if (!heroes.length) throw new ApiError('schema', 'No selectable heroes after filtering');
  if (!items.length) throw new ApiError('schema', 'No shop items after filtering');
  return { heroes, abilities, items };
}

function hydrate(compact, source, fetchedAt) {
  return {
    heroes: compact.heroes,
    abilities: new Map(compact.abilities.map(a => [a.className, a])),
    items: compact.items,
    itemMap: new Map(compact.items.map(i => [i.className, i])),
    source, fetchedAt,
  };
}

async function fetchFromSource(src) {
  const url = p => src.base + p;
  // Abilities and weapons matter less: a failure there degrades instead of failing the load.
  const [heroes, upgrades, abilities, weapons] = await Promise.all([
    fetchJson(url(src.heroes)),
    fetchJson(url(src.byType('upgrade'))),
    fetchJson(url(src.byType('ability'))).catch(e => ({ __error: e })),
    fetchJson(url(src.byType('weapon'))).catch(e => ({ __error: e })),
  ]);
  const warnings = [abilities, weapons].filter(x => x && x.__error).map(x => x.__error);
  const compact = buildCompact(heroes, upgrades, Array.isArray(abilities) ? abilities : [], Array.isArray(weapons) ? weapons : []);
  return { compact, warnings };
}

/**
 * Load order: fresh cache -> live sources (in order) -> stale cache -> bundled fallback.
 * Returns {dataset, diagnostics:[{level, title, message, detail}]}
 */
export async function loadData({ force = false } = {}) {
  const diagnostics = [];
  const cached = readCache();
  if (!force && cached && Date.now() - cached.t < CONFIG.ttlMs) {
    return { dataset: hydrate(cached.data, 'cache', cached.t), diagnostics };
  }
  const errors = [];
  for (const src of CONFIG.sources) {
    try {
      const { compact, warnings } = await fetchFromSource(src);
      if (!writeCache(compact)) diagnostics.push({ level: 'warn', title: 'Could not cache game data', message: 'Browser storage is full or blocked, so data will be re-downloaded on every visit.' });
      warnings.forEach(w => diagnostics.push(describeError(w, 'Ability or weapon details are missing, so damage and DPS values may be incomplete.')));
      return { dataset: hydrate(compact, 'live', Date.now()), diagnostics };
    } catch (e) {
      errors.push({ src, e });
      if (e instanceof ApiError && e.kind === 'rate') break; // don't hammer the next host
    }
  }
  const main = errors[0] ? errors[0].e : new ApiError('cors', 'No data source configured');
  if (cached) {
    diagnostics.push(describeError(main, `Showing cached game data from ${new Date(cached.t).toLocaleString()}.`));
    return { dataset: hydrate(cached.data, 'stale', cached.t), diagnostics };
  }
  diagnostics.push(describeError(main, 'Loaded the small bundled offline sample instead (3 heroes, illustrative numbers). Press Refresh to try again.'));
  try {
    const fb = await fetchJson(CONFIG.fallbackUrl);
    const compact = buildCompact(fb.heroes, fb.items.filter(i => i.type === 'upgrade'), fb.items.filter(i => i.type === 'ability'), []);
    return { dataset: hydrate(compact, 'fallback', Date.now()), diagnostics };
  } catch (e2) {
    diagnostics.push(describeError(e2, 'The bundled fallback file could not be loaded either (opening index.html from file://? Serve the folder over HTTP).'));
    return { dataset: null, diagnostics };
  }
}

export function describeError(e, suffix = '') {
  const kind = e && e.kind;
  const titles = { cors: 'Live data unreachable', rate: 'Deadlock API rate limit hit', http: 'Deadlock API returned an error', schema: 'Unexpected API response shape', timeout: 'Deadlock API timed out' };
  const hints = {
    cors: 'The browser blocked the request or the host is down. Check your connection or an ad/privacy blocker.',
    rate: 'Too many requests. Wait a minute, then press Refresh in the top bar.',
    http: 'The API answered with an error status.',
    schema: 'The API format may have changed. The schema guard rejected it rather than showing wrong numbers.',
    timeout: 'The API did not answer in time.',
  };
  return {
    level: kind === 'rate' || kind === 'schema' ? 'warn' : 'error',
    title: titles[kind] || 'Data error',
    message: `${e && e.message ? e.message : String(e)}. ${hints[kind] || ''} ${suffix}`.trim(),
    detail: e && e.detail,
  };
}
