# Deadlock Build Planner

An unofficial static build planner for Valve's Deadlock. Plain HTML, CSS and vanilla JavaScript (ES modules). There is no build step and no bundler, and it deploys to GitHub Pages as-is.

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

Hero, ability, weapon and item definitions come from the Deadlock API assets routes (the old `assets.deadlock-api.com` host no longer answers):

| Data | Endpoint |
|---|---|
| Heroes (stats, level curve, investment tiers, portraits) | `https://api.deadlock-api.com/v1/assets/heroes` |
| Shop items with in-game icons | `https://api.deadlock-api.com/v1/assets/items/by-type/upgrade` |
| Abilities (damage, spirit scaling, rank upgrades) | `https://api.deadlock-api.com/v1/assets/items/by-type/ability` |
| Hero weapons (bullet damage, fire rate, magazine) | `https://api.deadlock-api.com/v1/assets/items/by-type/weapon` |

Images are served from `assets-bucket.deadlock-api.com`. The legacy host is still tried second. To change the sources, define a config **before** `app.js` loads:

```html
<script>window.DLB_CONFIG = { ttlMs: 3600000 };</script>
```

### Caching and refresh

- The raw responses total several MB, which is more than `localStorage` holds, so the app caches the **normalized** dataset (`dlb.cache.v3.dataset`, a few hundred KB) for 6 hours (`ttlMs`).
- **Refresh** in the top bar clears the cache and re-fetches.
- Load order: fresh cache → live API → older cached data (warning banner) → `data/fallback.json` (3-hero offline sample, error banner). After one successful visit, an outage shows the full cached roster, not the sample.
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
- **Upgrades** must be a non-empty array, and its first records must have `class_name` and `item_slot_type`.
- Ability and weapon lists are optional. If either fails, a warning banner says damage/DPS may be incomplete.
- After filtering, there must be at least one selectable hero (`player_selectable !== false`, not `disabled` or `in_development`, has `items.signature1..4`) and at least one shop upgrade (`type === "upgrade"`, `shopable !== false`, `item_slot_type` in weapon/vitality/spirit, `cost > 0`).

Normalization is deliberately tolerant:

- Numbers may be raw numbers, numeric strings, or `{ value: ... }` objects.
- **Item stats** are read from each property's `provided_property_type` (for example `MODIFIER_VALUE_TECH_POWER`, `MODIFIER_VALUE_HEALTH_MAX`) through `MODIFIER_RULES` in `js/api.js`. NPC-only and slow effects are skipped. Properties flagged `ConditionallyApplied`, with a `conditional` label, or in an item's active section are listed as conditional. If a patch adds a new modifier name, add it to that table.
- **Hero weapon** comes from the item named by `items.weapon_primary` → `weapon_info` (`bullet_damage`, `shots_per_second`, `bullets`, `clip_size`).
- **Ability damage** uses the largest damage-like property, its `scale_function.stat_scale` (when the scale type is tech/spirit power), and per-rank `upgrades[].property_upgrades[]` bonuses.
- **Levels** come from `level_info[n].required_gold`. Each level's `bonus_currencies` gives an ability unlock (`EAbilityUnlocks`) or an ability point (`EAbilityPoints`).
- **Investment bonuses** use the hero's `cost_bonuses` (`gold_threshold` → `bonus`).

`data/fallback.json` copies the live response shape, so the same code path runs on it.

## Formulas and approximations

These are client-side estimates. The UI labels them in the chart disclaimer and the stat footnotes.

- **Ability damage** = base + sum of rank upgrade bonuses + spirit scaling × Spirit Power.
- **Spirit Power** = per-boon Spirit Power × boons + item Spirit Power + Spirit investment bonus.
- **Weapon DPS** = (bullet damage + per-boon growth × boons) × (1 + weapon % from items and investment) × pellets × fire rate × (1 + fire-rate % from items).
- **Max health** = (base + per-boon health × boons) × (1 + vitality investment %) + flat item health.
- **Resists** stack multiplicatively.
- **Investment tiers** come from the API; a built-in copy is used only for the offline sample.
- **Ability ranks**: unlocking uses an unlock token, and ranks 1 / 2 / 3 cost 1 / 2 / 5 ability points, following the level curve.
- **Components**: when an upgrade's component is already in the build, its cost is credited and its stats are replaced by the upgrade's.
- **Conditional effects** (actives, procs, range bonuses) are listed under *Item effects and conditions* and not added to the totals.

## Saved builds and sharing

- The current draft autosaves to `localStorage` (`dlb.draft.v1`).
- **Save build** writes to **My builds** (`dlb.builds.v1`). Saved builds stay in this browser only.
- **Share build** copies a URL like `#/planner?b=<base64url JSON>` that contains the hero, title, archetype, items per stage, ability order, souls and notes. Opening it loads that build.
- Routes: `#/planner`, `#/heroes`, `#/builds`.

## Disclaimer

Deadlock Build is an unofficial fan tool. It is not affiliated with or endorsed by Valve. Game data is from the community-run Deadlock API.
