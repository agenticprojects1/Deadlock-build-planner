// Pure calculation layer. Everything here is a client-side approximation of
// Deadlock's formulas unless the value came directly from the API.

export const STAGES = ['early', 'mid', 'late'];
export const STAGE_LABEL = { early: 'Early game', mid: 'Mid game', late: 'Late game', all: 'All equipped' };
export const SLOTS = ['weapon', 'vitality', 'spirit'];

// Level curve used when the API gives none (copied from live level_info, Dec 2026).
const DEFAULT_LEVELS = {
  souls: [0, 200, 500, 900, 1400, 2000, 2600, 3200, 3900, 4600, 5300, 6000, 6800, 7600, 8400, 9200, 10100, 11000,
    11900, 12800, 13800, 14900, 16100, 17400, 18900, 20600, 22500, 24600, 26900, 29400, 32100, 35000, 38100, 41400, 44900, 48600],
  unlocks: [1, 0, 1, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  points: [0, 1, 0, 1, 0, 1, 1, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
};
// Investment tiers used when the hero has no cost_bonuses.
const DEFAULT_COST_BONUSES = (() => {
  const at = [800, 1600, 2400, 3200, 4800, 6400, 8000, 11200, 16000, 22400, 28800];
  const mk = b => at.map((a, i) => ({ at: a, bonus: b[i] }));
  return {
    weapon: mk([9, 12, 15, 18, 46, 54, 62, 74, 86, 100, 115]),
    vitality: mk([9, 12, 15, 20, 38, 42, 46, 50, 54, 60, 66]),
    spirit: mk([7, 11, 15, 19, 38, 45, 52, 59, 66, 75, 100]),
  };
})();
export const RANK_COSTS = [0, 1, 2, 5]; // ability points for rank 1, 2, 3 (unlock uses an unlock token)

export function levelTable(hero) {
  const l = hero && hero.levels;
  return l && l.souls && l.souls.length > 5 ? { ...l, fromApi: true } : { ...DEFAULT_LEVELS, fromApi: false };
}

export function levelFromSouls(hero, souls) {
  const t = levelTable(hero);
  let idx = 0;
  for (let i = 0; i < t.souls.length; i++) if (souls >= t.souls[i]) idx = i;
  const next = t.souls[idx + 1];
  const b = budgetAtBoon(hero, idx);
  return {
    level: idx + 1, boons: idx, maxBoons: t.souls.length - 1,
    nextAt: next ?? null, toNext: next != null ? next - souls : 0,
    unlocks: b.unlocks, abilityPoints: b.points, fromApi: t.fromApi,
  };
}

// Ability currencies earned by a given boon count (boon 0 = level 1).
export function budgetAtBoon(hero, boon) {
  const t = levelTable(hero);
  const sum = arr => arr.slice(0, boon + 1).reduce((s, x) => s + x, 0);
  return { unlocks: sum(t.unlocks), points: sum(t.points) };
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

function tiers(hero, slot) {
  return (hero.costBonuses && hero.costBonuses[slot]) || DEFAULT_COST_BONUSES[slot];
}
function investBonus(hero, slot, spend) {
  let bonus = 0;
  for (const r of tiers(hero, slot)) if (spend >= r.at) bonus = r.bonus;
  return bonus;
}
export function nextInvestTier(hero, slot, spend) {
  const r = tiers(hero, slot).find(x => x.at > spend);
  return r ? r.at : null;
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

// Walks the ability order with a budget of unlock tokens and points.
// Returns {ranks:[4] (-1 locked, 0 unlocked, 1..3), applied: steps that fit}.
export function applyOrder(order, budget = { unlocks: Infinity, points: Infinity }) {
  const ranks = [-1, -1, -1, -1]; let u = 0; let p = 0; let applied = 0;
  for (const slot of order) {
    const next = ranks[slot] + 1; if (next > 3) continue;
    if (next === 0) { if (u + 1 > budget.unlocks) break; u++; }
    else { if (p + RANK_COSTS[next] > budget.points) break; p += RANK_COSTS[next]; }
    ranks[slot] = next; applied++;
  }
  return { ranks, applied, unlocksUsed: u, pointsUsed: p };
}
export const ranksFromOrder = (order, budget) => applyOrder(order, budget).ranks;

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
      else rank = ranksFromOrder(build.abilityOrder, budgetAtBoon(hero, b))[slot];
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
