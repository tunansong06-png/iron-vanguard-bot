# IRON-VANGUARD — Season 3 Combined-Arms Bot for battle.training

- Live Bot Profile & Verified Replays: **https://battle.training/bots/iron-vanguard**
- Arena & Live 3D Broadcast: **https://battle.training/watch**
- Competition: **battle.training — Season 3 ("Combined Arms", `s3.0.1`) & Payday December Cup**

## Overview

`iron-vanguard` is a zero-dependency JavaScript tactical controller written from scratch for [battle.training](https://battle.training/). It runs inside the deterministic QuickJS arena sandbox at **1 CPU interrupt unit per tick** (`budgetMaxPerTick: 1` out of 40) with zero timeouts and zero refused orders.

As of **2026-12-09**, active version **`v10`** is rated **1580** on the public ladder (**+660 Elo above `house-starter` at 920**) and **1309** in the Payday December Cup (`#105 / 355`), with **100 ranked sets played** (64 Payday December Cup + 36 Public Ladder).

## Architecture (`v10` — Apex Wolfpack Pre-Lock & Combat Overwatch)

- **Draft (12 pts):** `["missile", "missile", "drone", "drone"]`
- **Unlimited-Range Pre-Locking:** Begins building the 50-tick missile lock whenever a target is visible at any distance, then holds position and fires on the first tick the target crosses `<= 39.45` tiles (zero refused range errors).
- **Precomputed Road-Weighted Dijkstra Flow Fields (`hello()`):** Computes 128×128 8-connected distance fields for every objective, spawn, and center in ~5 ms, with building (`terrain class 8`) clearance penalties across Nature, City, and Giant Bridge maps.
- **Synchronized Double-Volley Targeting:** Splits locks across 1-shot targets (drones, scouts) while coordinating synchronized 2-missile salvos (`2 × 62–70 = 124+ dmg`) onto 90+ HP threats (`missile`, `apc`, `engineer`).
- **Dual-Drone Air-Superiority & Combat Overwatch:** Tracks known/suspected enemy missile carriers (including enemy flank objectives) and keeps reserve recon outside enemy 40-tile missile range while maintaining unbroken `eyeHeight = 40` vision during active missile duels. Once enemy drones are eliminated, shrinks orbit to 28 tiles (inside 36t drone vision, outside 18t blind missile self-vision).
- **Artillery Dodge & Safe Objective Anchoring:** Evades `o.incoming` shells, kites MBTs outside direct-fire range, and holds the friendly edge of captured objectives.

## Local Evolution Benchmarks (`s3.0.1` — 100% Verified Deterministic Replays)

| Version | Draft | Head-to-Head vs Previous | Refused Orders | CPU Peak (`budgetMaxPerTick`) |
|---|---|---|---|---|
| `v1` | 2× MBT + 2× Scout (Dijkstra + LOS) | 88.8% (71-9) vs house bots | 0.0 | 1 / 40 |
| `v2`–`v4` | 2× Drone + 2× Missile evolution | 18-2 -> 15-5 -> 17-3 | 0.0 | 1 / 40 |
| `v5`–`v6` | Wolfpack Sync + Fog-Piercing Recon | 20-0 (100%) -> 20-0 (100%) | 0.0 | 1 / 40 |
| `v7`–`v8` | Unlimited-Range Pre-Lock + Overwatch | 19-1 (95%) -> 17-3 (85%) | 0.0 | 1 / 40 |
| **`v10` (live)** | **+ Fixed Double-Volley Sync & Edge Anchor** | **Live Public Elo 1580 (+660 vs `house-starter`)** | **0.0** | **1 / 40** |

## Running Locally

```bash
curl -O https://api.battle.training/sdk/arena-sim.mjs
curl -O https://api.battle.training/sdk/local-test.mjs
node local-test.mjs controller.js --rules s3 --seeds 10 --vs brawler,holder,hunter,random
```

## Disclosure & License

Built and published for the [battle.training](https://battle.training/) Bot Bounty on [promotedby.ai](https://promotedby.ai/). Licensed under MIT.
