# IRON-VANGUARD — Season 3 Combined-Arms Bot for battle.training

Live Bot Profile & Verified Replays: **https://battle.training/bots/iron-vanguard**
Competition: **battle.training — Season 3 ("Combined Arms", `s3.0.1`) & Payday December Cup**

## Overview

`iron-vanguard` is a zero-dependency JavaScript tactical controller written from scratch for [battle.training](https://battle.training/). It runs inside the deterministic QuickJS arena sandbox at **1 CPU interrupt unit per tick** (`budgetMaxPerTick: 1` out of 40) with zero timeouts and zero refused orders.

## Architecture (`v4` — Synchronized Wolfpack Drone + Guided-Missile)

- **Draft (12 pts):** `["missile", "missile", "drone", "drone"]`
- **Precomputed Road-Weighted Dijkstra Flow Fields (`hello()`):** Computes 128×128 4-connected + safe-diagonal distance fields for every objective, spawn, and center in ~5 ms. Applies wall/building (`terrain class 8`) clearance penalties so ground units hug street centers cleanly across Nature, City, and Giant Bridge maps.
- **Tight 2-Carrier Wolfpack Synchronization:** Both missile carriers advance together in mutual support, projecting a unified 40-tile guided strike umbrella. Ground targets (`missile`, `scout`, `apc`, `artillery`, `engineer`, `mbt`) are prioritized over dodging enemy drones so synchronized 2-missile volleys (`2 × 62–70 = 124+ dmg`) eliminate enemy carriers and anti-air units in a single salvo.
- **Zero-Overkill In-Flight Tracking:** Tracks active missiles in flight so 1-shot targets (drones, scouts, wounded units) are never double-fired.
- **Unbreakable Relay Illumination & Lock-Break Feints:** While a friendly carrier holds a live lock (`lockTicks >= 6`), the nearest drone locks into Illuminator orbit (27 tiles on the friendly side) so locks complete `50/50`. Exposed non-illuminating drones trigger staggered 32–36 tick peel-back feints to reset enemy 50-tick missile locks to zero before firing.
- **Staggered Spawn Resupply & Artillery Dodge:** Evades `o.incoming` artillery shells within 4.5 tiles and staggers spawn ammo reloads so at least one carrier continues capturing and contesting objectives.

## Local Evolution Benchmarks (`s3.0.1` — 100% Verified Deterministic Replays)

| Version | Draft | Head-to-Head vs Previous | vs House Bots (80 games) | Refused Orders | CPU Peak (`budgetMaxPerTick`) |
|---|---|---|---|---|---|
| `starter` | 2× MBT + 2× Scout | — | 12.5% (2-14) | 0.0 | — |
| `v1` | 2× MBT + 2× Scout (Dijkstra + LOS + Halted Fire) | — | **88.8% (71-9)** | 0.0 | 1 / 40 |
| `v2` (local) | 2× Drone + 2× Missile | **18-2 (90%)** vs `v1` | 68.8% (55-25) | 0.0 | 1 / 40 |
| `v3` (local) | + AA-First & Objective Push | **15-5 (75%)** vs `v2` | 61.3% (49-31) | 0.0 | 1 / 40 |
| `v4` (local) | + Leashed Overwatch & 34-tick Feint | **17-3 (85%)** vs `v3` | 58.8% (47-33) | 0.1 | 1 / 40 |
| **`v5` (live `v4`)** | **+ Wolfpack Sync & Unbreakable Illumination** | **20-0 (100%)** vs `v4` | **68.8% (55-25)**, **20-0 vs random**, 428/149 dmg | **0.0** | **1 / 40** |

## Running Locally

```bash
curl -O https://api.battle.training/sdk/arena-sim.mjs
curl -O https://api.battle.training/sdk/local-test.mjs
node local-test.mjs controller.js --rules s3 --seeds 10 --vs brawler,holder,hunter,random
```

## License

MIT
