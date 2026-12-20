// Data layer: fetch, cache (localStorage + TTL), schema guard, normalize.
// Hero/item/ability definitions come from the Deadlock API project's static
// assets service; api.deadlock-api.com (the analytics API) is pinged for status.

const DEFAULTS = {
  assetsBase: 'https://assets.deadlock-api.com',
  apiBase: 'https://api.deadlock-api.com',
  ttlMs: 6 * 60 * 60 * 1000, // 6 hours
  timeoutMs: 12000,
  fallbackUrl: './data/fallback.json',
};
export const CONFIG = Object.assign({}, DEFAULTS, window.DLB_CONFIG || {});

const CACHE_PREFIX = 'dlb.cache.v2.';

export class ApiError extends Error {
  constructor(kind, message, detail) {
    super(message);
    this.kind = kind; // 'cors' | 'rate' | 'http' | 'schema' | 'timeout'
    this.detail = detail;
  }
}

function readCache(key) {
  try {
    const raw = localStorage.getItem(CACHE_PREFIX + key);
    if (!raw) return null;
    const entry = JSON.parse(raw);
    if (!entry || typeof entry.t !== 'number') return null;
    return entry;
  } catch { return null; }
}

function writeCache(key, data) {
  try {
    localStorage.setItem(CACHE_PREFIX + key, JSON.stringify({ t: Date.now(), data }));
  } catch (e) {
    // Quota exceeded: drop our other cache entries and try once more.
    clearCache();
    try { localStorage.setItem(CACHE_PREFIX + key, JSON.stringify({ t: Date.now(), data })); } catch { /* give up silently */ }
  }
}

export function clearCache() {
  try {
    Object.keys(localStorage).filter(k => k.startsWith(CACHE_PREFIX)).forEach(k => localStorage.removeItem(k));
  } catch { /* storage unavailable */ }
}

async function fetchJson(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), CONFIG.timeoutMs);
  let res;
  try {
    res = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
  } catch (e) {
    clearTimeout(timer);
    if (e.name === 'AbortError') throw new ApiError('timeout', `Timed out after ${CONFIG.timeoutMs / 1000}s`, url);
    // fetch() rejects with TypeError for CORS failures, DNS errors and offline.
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
  if (!Array.isArray(data)) throw new ApiError('schema', `${name}: expected an array, got ${typeof data}`);
  if (!data.length) throw new ApiError('schema', `${name}: empty array`);
  const sample = data.slice(0, 5);
  for (const field of required) {
    if (!sample.some(o => o && o[field] !== undefined)) {
      throw new ApiError('schema', `${name}: missing required field "${field}"`);
    }
  }
  return data;
}

// ---------- normalization helpers ----------
const num = v => {
  if (v == null) return NaN;
  if (typeof v === 'number') return v;
  if (typeof v === 'object' && 'value' in v) return num(v.value);
  const n = parseFloat(String(v).replace(/[^0-9.+-eE]/g, ''));
  return Number.isFinite(n) ? n : NaN;
};
const firstNum = (obj, keys, dflt = 0) => {
  if (!obj) return dflt;
  for (const k of keys) { const n = num(obj[k]); if (Number.isFinite(n)) return n; }
  return dflt;
};

// Item property aliases -> internal stat keys. Live API names vary between patches.
const STAT_ALIASES = {
  health: ['BonusHealth', 'BonusMaxHealth', 'MaxHealth'],
  spirit: ['TechPower', 'BonusSpiritPower', 'BonusTechPower', 'SpiritPower'],
  weaponPct: ['BaseAttackDamagePercent', 'BonusWeaponPower', 'WeaponPower', 'WeaponDamagePercent', 'BonusBulletDamagePercent'],
  fireRate: ['BonusFireRate', 'FireRate', 'BonusFireRatePercent'],
  moveSpeed: ['BonusMoveSpeed', 'MoveSpeed', 'BonusMoveSpeedFlat'],
  sprint: ['BonusSprintSpeed', 'SprintSpeed'],
  bulletResist: ['BulletResist', 'BulletArmorDamageReduction', 'BonusBulletResist'],
  techResist: ['TechResist', 'TechArmorDamageReduction', 'BonusTechResist'],
  regen: ['BonusHealthRegen', 'HealthRegen', 'OutOfCombatHealthRegen'],
  clipPct: ['BonusClipSizePercent', 'ClipSizeBonus', 'BonusClipSize'],
  stamina: ['BonusStamina', 'Stamina'],
  abilityDmg: ['BonusAbilityDamage', 'BonusTechDamagePercent'],
};
export const STAT_KEYS = Object.keys(STAT_ALIASES);

function normalizeItemProps(props) {
  const stats = {}; const conditional = {};
  if (!props || typeof props !== 'object') return { stats, conditional };
  for (const [key, aliases] of Object.entries(STAT_ALIASES)) {
    for (const a of aliases) {
      const p = props[a];
      if (p == null) continue;
      const v = num(p);
      if (!Number.isFinite(v) || v === 0) continue;
      const isCond = typeof p === 'object' && (p.conditional === true || /conditional/i.test(p.usage_flags || '') || p.css_class === 'conditional');
      (isCond ? conditional : stats)[key] = v;
      break;
    }
  }
  return { stats, conditional };
}

function pickImage(obj, keys) {
  if (!obj) return '';
  for (const k of keys) if (typeof obj[k] === 'string' && obj[k]) return obj[k];
  return '';
}

function normalizeAbility(raw) {
  const props = raw.properties || {};
  const upgrades = Array.isArray(raw.upgrades) ? raw.upgrades : [];
  // Gather damage-like properties with their spirit scaling.
  const candidates = [];
  for (const [name, p] of Object.entries(props)) {
    if (!/damage|dps/i.test(name) || /reduction|resist|amp|taken|percent/i.test(name)) continue;
    const base = num(p);
    if (!Number.isFinite(base)) continue;
    const sf = p && typeof p === 'object' ? p.scale_function : null;
    const scale = sf && (!sf.specific_stat_scale_type || /tech/i.test(sf.specific_stat_scale_type)) ? num(sf.stat_scale) : 0;
    const bonuses = [0, 1, 2].map(i => {
      const u = upgrades[i]; if (!u || !Array.isArray(u.property_upgrades)) return 0;
      return u.property_upgrades.filter(pu => pu.name === name).reduce((s, pu) => s + (num(pu.bonus) || 0), 0);
    });
    candidates.push({ name, base, scale: Number.isFinite(scale) ? scale : 0, bonuses });
  }
  candidates.sort((a, b) => (b.base + b.scale * 60 + b.bonuses.reduce((s, x) => s + x, 0)) - (a.base + a.scale * 60 + a.bonuses.reduce((s, x) => s + x, 0)));
  const dmg = candidates[0] || null;
  const upgradeText = upgrades.slice(0, 3).map((u, i) => {
    if (u && Array.isArray(u.property_upgrades) && u.property_upgrades.length) {
      return u.property_upgrades.map(pu => `${pu.bonus > 0 ? '+' : ''}${pu.bonus} ${prettyName(pu.name)}`).join(', ');
    }
    return `Tier ${i + 1} upgrade`;
  });
  return {
    className: raw.class_name,
    name: raw.name || prettyName(raw.class_name || 'Ability'),
    image: pickImage(raw, ['image_webp', 'image']),
    isUltimate: raw.ability_type === 'ultimate',
    cooldown: firstNum(props, ['AbilityCooldown'], NaN),
    damage: dmg, // {name, base, scale, bonuses[3]} or null
    upgradeText,
  };
}

export function prettyName(s) {
  return String(s).replace(/^(citadel_ability_|ability_|upgrade_|fb_)/, '').replace(/_/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2').replace(/\b\w/g, c => c.toUpperCase());
}

function normalizeHero(raw, itemsByClass) {
  const s = raw.starting_stats || {};
  const sig = raw.items || {};
  const abilityClasses = ['signature1', 'signature2', 'signature3', 'signature4'].map(k => sig[k]).filter(Boolean);
  // Weapon: inline (fallback) or via weapon item's weapon_info (live).
  let weapon = raw.weapon;
  if (!weapon) {
    const w = itemsByClass.get(sig.weapon_primary);
    const wi = (w && w.weapon_info) || {};
    const cycle = num(wi.cycle_time);
    weapon = {
      bullet_damage: num(wi.bullet_damage),
      rounds_per_second: Number.isFinite(cycle) && cycle > 0 ? 1 / cycle : num(wi.rounds_per_second),
      pellets: num(wi.bullets) || 1,
      clip_size: num(wi.clip_size),
      reload_duration: num(wi.reload_duration),
    };
  }
  const lv = raw.standard_level_up_upgrades || {};
  const imgs = raw.images || {};
  return {
    id: raw.id,
    className: raw.class_name,
    name: raw.name,
    role: (raw.description && (raw.description.role || raw.description.playstyle)) || '',
    portrait: pickImage(imgs, ['background_image_webp', 'background_image', 'hero_card_gloat_webp', 'hero_card_gloat', 'icon_hero_card_webp', 'icon_hero_card', 'selection_image_webp', 'selection_image']),
    icon: pickImage(imgs, ['icon_image_small_webp', 'icon_image_small', 'minimap_image_webp', 'minimap_image', 'icon_hero_card_webp', 'icon_hero_card']),
    stats: {
      health: firstNum(s, ['max_health'], 600),
      regen: firstNum(s, ['base_health_regen'], 2),
      moveSpeed: firstNum(s, ['max_move_speed'], 6.8),
      sprint: firstNum(s, ['sprint_speed'], 1.5),
      stamina: firstNum(s, ['stamina'], 3),
      bulletResist: firstNum(s, ['bullet_armor_damage_reduction'], 0),
      techResist: firstNum(s, ['tech_armor_damage_reduction'], 0),
      spirit: 0,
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
      spirit: firstNum(lv, ['MODIFIER_VALUE_TECH_POWER', 'MODIFIER_VALUE_SPIRIT_POWER'], 1),
    },
    levelInfo: raw.level_info || null,
    purchaseBonuses: raw.purchase_bonuses || null,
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
    components: Array.isArray(raw.component_items) ? raw.component_items : [],
    stats, conditional,
  };
}

function buildDataset(heroesRaw, itemsRaw, source) {
  guardArray(heroesRaw, 'heroes', ['class_name', 'name']);
  guardArray(itemsRaw, 'items', ['class_name', 'type']);
  const itemsByClass = new Map(itemsRaw.map(i => [i.class_name, i]));
  const heroes = heroesRaw
    .filter(h => h && h.player_selectable !== false && !h.disabled && !h.in_development)
    .map(h => normalizeHero(h, itemsByClass))
    .filter(h => h.abilityClasses.length)
    .sort((a, b) => a.name.localeCompare(b.name));
  const abilities = new Map();
  itemsRaw.filter(i => i.type === 'ability').forEach(a => abilities.set(a.class_name, normalizeAbility(a)));
  const items = itemsRaw
    .filter(i => i.type === 'upgrade' && i.shopable !== false && !i.disabled && ['weapon', 'vitality', 'spirit', 'tech'].includes(String(i.item_slot_type).toLowerCase()))
    .map(normalizeItem)
    .filter(i => i.cost > 0)
    .sort((a, b) => a.tier - b.tier || a.cost - b.cost || a.name.localeCompare(b.name));
  if (!heroes.length) throw new ApiError('schema', 'No selectable heroes after filtering');
  if (!items.length) throw new ApiError('schema', 'No shop items after filtering');
  return { heroes, abilities, items, itemMap: new Map(items.map(i => [i.className, i])), source };
}

// Fetch one resource through cache. Returns {data, fromCache, stale}.
async function cachedGet(key, url, force) {
  const cached = readCache(key);
  if (!force && cached && Date.now() - cached.t < CONFIG.ttlMs) return { data: cached.data, fromCache: true, age: Date.now() - cached.t };
  try {
    const data = await fetchJson(url);
    writeCache(key, data);
    return { data, fromCache: false, age: 0 };
  } catch (e) {
    if (cached) return { data: cached.data, fromCache: true, stale: true, age: Date.now() - cached.t, error: e };
    throw e;
  }
}

/**
 * Load the dataset. Order: fresh cache -> live API -> stale cache -> bundled fallback.
 * Returns {dataset, diagnostics:[{level, title, message}]}
 */
export async function loadData({ force = false } = {}) {
  const diagnostics = [];
  const heroesUrl = `${CONFIG.assetsBase}/v2/heroes?only_active=true`;
  const itemsUrl = `${CONFIG.assetsBase}/v2/items`;
  try {
    const [h, i] = await Promise.all([cachedGet('heroes', heroesUrl, force), cachedGet('items', itemsUrl, force)]);
    const dataset = buildDataset(h.data, i.data, h.fromCache && i.fromCache ? 'cache' : 'live');
    dataset.fetchedAt = Date.now() - Math.max(h.age || 0, i.age || 0);
    const staleErr = h.error || i.error;
    if (staleErr) {
      dataset.source = 'stale';
      diagnostics.push(describeError(staleErr, 'Showing cached data from an earlier visit.'));
    }
    return { dataset, diagnostics };
  } catch (e) {
    if (e instanceof ApiError && e.kind === 'schema') clearCache(); // never keep a bad payload
    diagnostics.push(describeError(e, 'Loaded the bundled offline sample instead. Numbers are illustrative only.'));
    try {
      const fb = await fetchJson(CONFIG.fallbackUrl);
      const dataset = buildDataset(fb.heroes, fb.items, 'fallback');
      dataset.fetchedAt = Date.now();
      return { dataset, diagnostics };
    } catch (e2) {
      diagnostics.push(describeError(e2, 'The bundled fallback file could not be loaded either (are you opening index.html from file://? Serve the folder over HTTP).'));
      return { dataset: null, diagnostics };
    }
  }
}

export function describeError(e, suffix = '') {
  const kind = e && e.kind;
  const titles = {
    cors: 'Live data unreachable',
    rate: 'Deadlock API rate limit hit',
    http: 'Deadlock API returned an error',
    schema: 'Unexpected API response shape',
    timeout: 'Deadlock API timed out',
  };
  const hints = {
    cors: 'The browser blocked the request or the host is down. Check your connection, an ad blocker, or the API status.',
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
