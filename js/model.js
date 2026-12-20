// Pure calculation layer. Everything here is a client-side approximation of
// Deadlock's formulas unless the value came directly from the API.

export const STAGES = ['early', 'mid', 'late'];
export const STAGE_LABEL = { early: 'Early game', mid: 'Mid game', late: 'Late game', all: 'All equipped' };
export const SLOTS = ['weapon', 'vitality', 'spirit'];

// Approximate cumulative souls needed for each level (index = level - 1).
const FALLBACK_LEVELS = [0, 400, 800, 1200, 1500, 2200, 3000, 3700, 4500, 5200, 6000, 7500, 9000, 10500, 12000,
  13500, 15000, 17000, 19000, 21000, 23000, 25500, 28000, 30500, 33000, 36000, 39000, 42000, 45000, 48000,
  51000, 54000, 57000, 60000, 63000, 66000];

// Approximate investment bonus tiers (category spend -> bonus).
const INVEST_THRESHOLDS = [800, 1600, 2400, 3200, 4800, 7200, 9600, 16000, 22400, 28800];
const INVEST_FALLBACK = {
  weapon: [7, 9, 13, 20, 49, 60, 80, 95, 115, 135],   // % weapon damage
  vitality: [8, 10, 13, 17, 22, 27, 32, 36, 40, 44],  // % base health
  spirit: [7, 9, 13, 18, 25, 30, 35, 40, 45, 50],     // flat Spirit Power
};
export const RANK_COSTS = [1, 1, 2, 5]; // unlock, rank 1, rank 2, rank 3 (ability points)

export function levelTable(hero) {
  const li = hero && hero.levelInfo;
  if (li && typeof li === 'object') {
    const rows = Object.entries(li)
      .map(([k, v]) => ({ level: parseInt(k, 10), souls: Number(v && v.required_gold), raw: v }))
      .filter(r => Number.isFinite(r.level) && Number.isFinite(r.souls))
      .sort((a, b) => a.level - b.level);
    if (rows.length > 5) {
      return { souls: rows.map(r => r.souls), points: rows.map(r => countPoints(r.raw)), fromApi: true };
    }
  }
  return { souls: FALLBACK_LEVELS, points: FALLBACK_LEVELS.map((_, i) => (i === 0 ? 1 : 1)), fromApi: false };
}

function countPoints(raw) {
  if (!raw) return 1;
  const s = JSON.stringify(raw.bonus_currencies || raw);
  const m = s.match(/AbilityPoints/g);
  return m ? m.length : 1;
}

export function levelFromSouls(hero, souls) {
  const t = levelTable(hero);
  let idx = 0;
  for (let i = 0; i < t.souls.length; i++) if (souls >= t.souls[i]) idx = i;
  const next = t.souls[idx + 1];
  const points = t.points.slice(0, idx + 1).reduce((s, x) => s + x, 0);
  return {
    level: idx + 1, boons: idx, maxBoons: t.souls.length - 1,
    nextAt: next ?? null, toNext: next != null ? next - souls : 0,
    abilityPoints: points, fromApi: t.fromApi,
  };
}

export function pointsAtBoon(hero, boon) {
  const t = levelTable(hero);
  return t.points.slice(0, boon + 1).reduce((s, x) => s + x, 0);
}

// Items equipped through a stage, with component consumption.
export function resolveItems(build, itemMap, through = 'late') {
  const stages = through === 'all' ? STAGES : STAGES.slice(0, STAGES.indexOf(through) + 1);
  const ordered = [];
  stages.forEach(st => (build.items[st] || []).forEach(cls => { const it = itemMap.get(cls); if (it) ordered.push({ item: it, stage: st }); }));
  const equipped = []; let credit = 0; let gross = 0;
  for (const entry of ordered) {
    gross += entry.item.cost;
    for (const comp of entry.item.components) {
      const idx = equipped.findIndex(e => e.item.className === comp);
      if (idx >= 0) { credit += equipped[idx].item.cost; equipped.splice(idx, 1); }
    }
    equipped.push(entry);
  }
  return { equipped, gross, credit, spend: gross - credit };
}

function investBonus(hero, slot, spend) {
  let tier = -1;
  INVEST_THRESHOLDS.forEach((t, i) => { if (spend >= t) tier = i; });
  if (tier < 0) return 0;
  const pb = hero.purchaseBonuses && hero.purchaseBonuses[slot];
  if (Array.isArray(pb) && pb.length) {
    const row = pb.find(r => Number(r.tier) === tier + 1) || pb[Math.min(tier, pb.length - 1)];
    const v = parseFloat(row && row.value);
    if (Number.isFinite(v)) return v;
  }
  return INVEST_FALLBACK[slot][tier];
}

export function nextInvestTier(spend) {
  return INVEST_THRESHOLDS.find(t => t > spend) ?? null;
}

export function sumStats(equipped) {
  const s = {}; const cond = [];
  for (const { item } of equipped) {
    for (const [k, v] of Object.entries(item.stats)) s[k] = (s[k] || 0) + v;
    for (const [k, v] of Object.entries(item.conditional)) cond.push({ item: item.name, key: k, value: v });
  }
  return { s, cond };
}

const combineResist = (a, b) => 100 * (1 - (1 - a / 100) * (1 - b / 100));

// Full stat block for a hero + boons + equipped items.
export function computeStats(hero, boons, equipped) {
  const spendBySlot = { weapon: 0, vitality: 0, spirit: 0 };
  equipped.forEach(({ item }) => { if (spendBySlot[item.slot] != null) spendBySlot[item.slot] += item.cost; });
  const inv = {
    weapon: investBonus(hero, 'weapon', spendBySlot.weapon),
    vitality: investBonus(hero, 'vitality', spendBySlot.vitality),
    spirit: investBonus(hero, 'spirit', spendBySlot.spirit),
  };
  const { s, cond } = sumStats(equipped);
  const g = k => s[k] || 0;
  const bullet = hero.weapon.bulletDamage + hero.perBoon.bulletDamage * boons;
  const rps = hero.weapon.rps * (1 + g('fireRate') / 100);
  const weaponMult = 1 + (g('weaponPct') + inv.weapon) / 100;
  const baseHealth = hero.stats.health + hero.perBoon.health * boons;
  let resistB = hero.stats.bulletResist; if (g('bulletResist')) resistB = combineResist(resistB, g('bulletResist'));
  let resistT = hero.stats.techResist; if (g('techResist')) resistT = combineResist(resistT, g('techResist'));
  return {
    spendBySlot, inv, conditional: cond,
    bulletDamage: bullet * weaponMult,
    fireRate: rps,
    dps: bullet * weaponMult * hero.weapon.pellets * rps,
    clip: Math.round(hero.weapon.clip * (1 + g('clipPct') / 100)),
    health: baseHealth * (1 + inv.vitality / 100) + g('health'),
    regen: hero.stats.regen + g('regen'),
    moveSpeed: hero.stats.moveSpeed + g('moveSpeed'),
    sprint: hero.stats.sprint + g('sprint'),
    stamina: hero.stats.stamina + g('stamina'),
    bulletResist: resistB,
    techResist: resistT,
    spirit: hero.perBoon.spirit * boons + g('spirit') + inv.spirit,
    itemSpirit: g('spirit') + inv.spirit,
  };
}

// Ranks per ability slot after walking the ability order with `points` available.
// Returns array of 4 ranks: -1 locked, 0 unlocked, 1..3 upgraded.
export function ranksFromOrder(order, points = Infinity) {
  const ranks = [-1, -1, -1, -1]; let spent = 0;
  for (const slot of order) {
    const next = ranks[slot] + 1; if (next > 3) continue;
    const cost = RANK_COSTS[next];
    if (spent + cost > points) break;
    spent += cost; ranks[slot] = next;
  }
  return ranks;
}

export function stepsAffordable(order, points) {
  let spent = 0; let n = 0; const ranks = [-1, -1, -1, -1];
  for (const slot of order) { const next = ranks[slot] + 1; const c = RANK_COSTS[next]; if (spent + c > points) break; spent += c; ranks[slot] = next; n++; }
  return n;
}

// Projected damage of one ability.
export function abilityDamage(ability, rank, spirit, itemSpirit) {
  if (!ability || !ability.damage || rank < 0) return null;
  const d = ability.damage;
  const upg = d.bonuses.slice(0, Math.max(0, rank)).reduce((s, x) => s + x, 0);
  const base = d.base + upg;
  const total = base + d.scale * spirit;
  return {
    total: Math.max(0, total), base: d.base, upgrade: upg, scale: d.scale,
    spiritContribution: d.scale * spirit,
    boonContribution: d.scale * (spirit - itemSpirit),
    itemDelta: d.scale * itemSpirit,
  };
}

// Series for the boon-vs-damage chart.
export function damageSeries(hero, abilities, build, itemMap, { mode, stage }) {
  const { equipped } = resolveItems(build, itemMap, stage);
  const maxBoons = levelTable(hero).souls.length - 1;
  return abilities.map((ab, slot) => {
    const points = [];
    for (let b = 0; b <= maxBoons; b++) {
      const st = computeStats(hero, b, equipped);
      let rank;
      if (mode === 'base') rank = 0;
      else if (mode === 'max') rank = 3;
      else rank = ranksFromOrder(build.abilityOrder, pointsAtBoon(hero, b))[slot];
      const dmg = abilityDamage(ab, rank, st.spirit, st.itemSpirit);
      points.push({ boon: b, rank, spirit: st.spirit, dmg });
    }
    return { slot, ability: ab, points };
  });
}

export const fmt = {
  int: n => Math.round(n).toLocaleString('en-US'),
  souls: n => Math.round(n).toLocaleString('en-US'),
  dec: (n, d = 1) => (Math.round(n * 10 ** d) / 10 ** d).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }),
  delta: (n, d = 0) => { const r = d ? Math.round(n * 10 ** d) / 10 ** d : Math.round(n); return r === 0 ? '—' : `${r > 0 ? '+' : ''}${r.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })}`; },
};
