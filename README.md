# Deadlock Build Planner

An unofficial static build planner for Valve's Deadlock. Plain HTML, CSS and vanilla JavaScript (ES modules). There is no build step and no bundler, and it deploys to GitHub Pages as-is. Obviously made with AI. I used Claude and Gemini.

## Files

```
index.html            page shell (all paths are relative: ./styles.css, ./app.js)
styles.css            theme and layout
app.js                UI controller: rendering, drag and drop, routing
js/api.js             fetch, localStorage cache with TTL, schema guard, normalization
js/model.js           calculations: levels/boons, items, investment, stats, ability damage
js/chart.js           dependency-free SVG chart (boon level vs ability damage)
js/state.js           build model, My builds storage, share-link encoding, hash routing
data/fallback.json    offline sample dataset (illustrative numbers only)
```

## Deploy to GitHub Pages

1. Create a repository, for example `deadlock-build`, and push these files to the root of the `main` branch (keep the `js/` and `data/` folders).
2. On GitHub, open **Settings → Pages**.
3. Under **Build and deployment**, set **Source** to *Deploy from a branch*, choose `main` and `/ (root)`, then press **Save**.
4. After a minute the site will be live at `https://<user>.github.io/<repo>/`. Relative paths mean it works under that project subpath with no changes.

Optional: add an empty `.nojekyll` file at the root so Pages serves every file untouched.

## Run locally

ES modules don't load from `file://`, so serve the folder:

```bash
python3 -m http.server 8000
# open http://localhost:8000/
```

## Data source

Hero, ability and item definitions come from the Deadlock API project's static assets service, which the docs at https://api.deadlock-api.com/docs link to:

| Data | Endpoint |
|---|---|
| Heroes | `https://assets.deadlock-api.com/v2/heroes?only_active=true` |
| Items, abilities, weapons | `https://assets.deadlock-api.com/v2/items` |

`api.deadlock-api.com` itself serves match and analytics data. The planner doesn't need it. To change the hosts, define a config **before** `app.js` loads:

```html
<script>window.DLB_CONFIG = { assetsBase: 'https://assets.deadlock-api.com', ttlMs: 3600000 };</script>
```

### Caching and refresh

- Responses are cached in `localStorage` (`dlb.cache.v2.*`) for 6 hours by default (`ttlMs`).
- **Refresh** in the top bar clears the cache and re-fetches.
- Load order: fresh cache → live API → stale cache (with a warning banner) → `data/fallback.json` (with an error banner).
- The status pill reads *Live game data*, *Cached data* (stale) or *Offline sample data*.

### Error handling and diagnostic banners

| Situation | Detection | What the user sees |
|---|---|---|
| CORS block, offline, DNS failure | `fetch()` rejects with `TypeError` | "Live data unreachable" plus the failing URL |
| Rate limit | HTTP 429 (shows `Retry-After` when the header is exposed) | "Deadlock API rate limit hit" |
| Other HTTP error | non-2xx status | "Deadlock API returned an error" |
| Timeout | 12 s `AbortController` | "Deadlock API timed out" |
| Schema change | schema guard (below) | "Unexpected API response shape". The bad payload is purged from the cache. |
| Share link from an older patch | item class names not in current data | Warning banner. Unknown items are removed so totals stay honest. |

## Schema guard notes

`js/api.js` checks the payloads before anything is rendered:

- **Heroes** must be a non-empty array, and its first records must have `class_name` and `name`.
- **Items** must be a non-empty array, and its first records must have `class_name` and `type`.
- After filtering, there must be at least one selectable hero (`player_selectable !== false`, not `disabled` or `in_development`, has `items.signature1..4`) and at least one shop upgrade (`type === "upgrade"`, `shopable !== false`, `item_slot_type` in weapon/vitality/spirit, `cost > 0`).

Normalization is deliberately tolerant:

- Numbers may be raw numbers, numeric strings, or `{ value: ... }` objects.
- **Item stats** are read through an alias table (`STAT_ALIASES` in `js/api.js`). For example, Spirit Power reads from `TechPower`, `BonusSpiritPower` or `BonusTechPower`. If a patch renames a property, add the new name to that table.
- **Hero weapon** comes from the item named by `items.weapon_primary` → `weapon_info` (`bullet_damage`, `cycle_time` → rounds/s, `bullets`, `clip_size`).
- **Ability damage** uses the largest damage-like property, its `scale_function.stat_scale` (when the scale type is tech/spirit power), and per-rank `upgrades[].property_upgrades[]` bonuses.
- **Levels** come from `level_info[n].required_gold` when present. Ability points are counted from `bonus_currencies` entries that mention `AbilityPoints`.
- **Investment bonuses** use `purchase_bonuses` when present.

`data/fallback.json` copies the live response shape, so the same code path runs on it.

## Formulas and approximations

These are client-side estimates. The UI labels them in the chart disclaimer and the stat footnotes.

- **Ability damage** = base + sum of rank upgrade bonuses + spirit scaling × Spirit Power.
- **Spirit Power** = per-boon Spirit Power × boons + item Spirit Power + Spirit investment bonus.
- **Weapon DPS** = (bullet damage + per-boon growth × boons) × (1 + weapon % from items and investment) × pellets × fire rate × (1 + fire-rate % from items).
- **Max health** = (base + per-boon health × boons) × (1 + vitality investment %) + flat item health.
- **Resists** stack multiplicatively.
- **Investment tiers** fall back to a built-in threshold table (800 … 28,800 souls) when the API omits them.
- **Ability ranks** cost 1 / 1 / 2 / 5 points (unlock, rank 1, rank 2, rank 3). The fallback curve gives one point per level.
- **Components**: when an upgrade's component is already in the build, its cost is credited and its stats are replaced by the upgrade's.
- **Conditional effects** (actives, procs, range bonuses) are listed under *Item effects and conditions* and not added to the totals.

## Saved builds and sharing

- The current draft autosaves to `localStorage` (`dlb.draft.v1`).
- **Save build** writes to **My builds** (`dlb.builds.v1`). Saved builds stay in this browser only.
- **Share build** copies a URL like `#/planner?b=<base64url JSON>` that contains the hero, title, archetype, items per stage, ability order, souls and notes. Opening it loads that build.
- Routes: `#/planner`, `#/heroes`, `#/builds`.

## Disclaimer

Deadlock Build is an unofficial fan tool. It is not affiliated with or endorsed by Valve. Game data is from the community-run Deadlock API.
