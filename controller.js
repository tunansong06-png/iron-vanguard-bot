// ============================================================================
// IRON-VANGUARD v5 — Synchronized Wolfpack Drone + Guided-Missile Controller
// Draft: ["missile", "missile", "drone", "drone"] (4+4+2+2 = 12 pts)
// Key Upgrades from v4 vs Rank #1 Sentinel Replay Analysis:
// 1. Ground-Target Priority over Dodging Drones: Ground threats (missile,
//    artillery, apc, scout, engineer, mbt) cannot break a 50-tick lock the way
//    drones can. Priority #1 is deleting enemy missile carriers & AA units!
// 2. Tight 2-Carrier Wolfpack Formation: Both missile carriers advance together
//    (5-8 tiles apart) sharing ONE 40-tile double-volley kill zone so every
//    spotted enemy missile carrier / APC / artillery gets deleted in ONE
//    synchronized 2-missile burst (124+ dmg) instead of trading 1v2!
// 3. Unbreakable Relay Illumination: While any carrier has an active lock
//    (lockTicks >= 8), the designated Illuminator drone NEVER breaks vision on
//    the locked target until the volley fires (or the second drone is within
//    33 tiles to take over cleanly).
// 4. Backline Hunter Drone: Drone 1 flanks wide to expose hidden enemy missile
//    carriers/artillery early while avoiding enemy AA and pulsing lock-break
//    when exposed without holding a live friendly lock.
// ============================================================================

const FP = 65536;
const FULL = 4096;
const TWO_PI = Math.PI * 2;

let rules, map, side, W, H;
let passGrid;
let tileCost;
let objFields = [];
let spawnField = null;
let centerField = null;
let mySpawn = [0, 0];
let enemySpawn = [0, 0];
let unitStuck = new Map();
let lastSeen = new Map();
let missileInFlight = new Map(); // enemyId -> { count, untilTick }
let droneExpose = new Map();     // droneId -> { exposedTicks, evadeUntil }

function dist(ax, ay, bx, by) { return Math.hypot(bx - ax, by - ay); }
function angleTo(ax, ay, bx, by) {
  return Math.round((Math.atan2(by - ay, bx - ax) / TWO_PI) * FULL) & (FULL - 1);
}
function angDiff(a, b) {
  let d = (b - a) & (FULL - 1);
  return d > FULL / 2 ? d - FULL : d;
}
function clampInt(v, lo, hi) {
  return Math.max(lo, Math.min(hi, Math.round(v)));
}
function isPassTile(tx, ty) {
  if (tx < 0 || ty < 0 || tx >= W || ty >= H) return false;
  return passGrid[ty * W + tx] === 1;
}

function computeDistField(goalTx, goalTy) {
  const N = W * H;
  const distArr = new Int32Array(N);
  distArr.fill(0x3fffffff);
  let gx = Math.max(0, Math.min(W - 1, goalTx));
  let gy = Math.max(0, Math.min(H - 1, goalTy));
  if (!isPassTile(gx, gy)) {
    outer: for (let r = 1; r <= 10; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (isPassTile(gx + dx, gy + dy)) { gx += dx; gy += dy; break outer; }
        }
      }
    }
  }
  const startIdx = gy * W + gx;
  distArr[startIdx] = 0;

  const heapIdx = new Int32Array(N * 2);
  const heapVal = new Int32Array(N * 2);
  let hSize = 0;
  function push(idx, val) {
    let i = hSize++;
    heapIdx[i] = idx; heapVal[i] = val;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heapVal[p] <= heapVal[i]) break;
      const ti = heapIdx[p], tv = heapVal[p];
      heapIdx[p] = heapIdx[i]; heapVal[p] = heapVal[i];
      heapIdx[i] = ti; heapVal[i] = tv;
      i = p;
    }
  }
  function pop() {
    const top = heapIdx[0];
    const lastI = heapIdx[--hSize];
    const lastV = heapVal[hSize];
    if (hSize > 0) {
      let i = 0;
      heapIdx[0] = lastI; heapVal[0] = lastV;
      while (true) {
        let l = (i << 1) + 1, r = l + 1, s = i;
        if (l < hSize && heapVal[l] < heapVal[s]) s = l;
        if (r < hSize && heapVal[r] < heapVal[s]) s = r;
        if (s === i) break;
        const ti = heapIdx[s], tv = heapVal[s];
        heapIdx[s] = heapIdx[i]; heapVal[s] = heapVal[i];
        heapIdx[i] = ti; heapVal[i] = tv;
        i = s;
      }
    }
    return top;
  }

  push(startIdx, 0);
  const dirs = [
    [1, 0, 100], [-1, 0, 100], [0, 1, 100], [0, -1, 100],
    [1, 1, 141], [1, -1, 141], [-1, 1, 141], [-1, -1, 141],
  ];
  while (hSize > 0) {
    const cur = pop();
    const curD = distArr[cur];
    const cx = cur % W;
    const cy = (cur - cx) / W;
    for (let k = 0; k < 8; k++) {
      const dx = dirs[k][0], dy = dirs[k][1];
      const nx = cx + dx, ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const nIdx = ny * W + nx;
      if (passGrid[nIdx] === 0) continue;
      if (k >= 4 && (passGrid[cy * W + nx] === 0 || passGrid[ny * W + cx] === 0)) continue;
      const nd = curD + Math.round(dirs[k][2] * tileCost[nIdx]);
      if (nd < distArr[nIdx]) { distArr[nIdx] = nd; push(nIdx, nd); }
    }
  }
  return distArr;
}

function flowTarget(field, ux, uy) {
  const tx = Math.max(0, Math.min(W - 1, Math.floor(ux / FP)));
  const ty = Math.max(0, Math.min(H - 1, Math.floor(uy / FP)));
  let cx = tx, cy = ty;
  for (let step = 0; step < 3; step++) {
    let bestD = field[cy * W + cx];
    let bx = cx, by = cy;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nx = cx + dx, ny = cy + dy;
        if (!isPassTile(nx, ny)) continue;
        if (dx !== 0 && dy !== 0 && (!isPassTile(cx + dx, cy) || !isPassTile(cx, cy + dy))) continue;
        const d = field[ny * W + nx];
        if (d < bestD) { bestD = d; bx = nx; by = ny; }
      }
    }
    if (bx === cx && by === cy) break;
    cx = bx; cy = by;
  }
  return [cx * FP + FP / 2, cy * FP + FP / 2];
}

function steerGround(u, spec, gx, gy, aliveUnits, order) {
  let want = angleTo(u.x, u.y, gx, gy);

  // Soft separation from friendly ground units (keep ~3.2 tiles apart to avoid jamming & splash)
  let sepX = 0, sepY = 0;
  for (const f of aliveUnits) {
    if (!f.alive || f.id === u.id || f.kind === "drone") continue;
    const d = dist(u.x, u.y, f.x, f.y);
    if (d > 1 && d < FP * 2.8) {
      sepX += ((u.x - f.x) / d) * (FP * 2.8 - d);
      sepY += ((u.y - f.y) / d) * (FP * 2.8 - d);
    }
  }
  if (Math.hypot(sepX, sepY) > FP * 0.35) {
    const dx = gx - u.x, dy = gy - u.y;
    const dl = Math.hypot(dx, dy) || 1;
    want = angleTo(0, 0, (dx / dl) * FP + sepX * 0.75, (dy / dl) * FP + sepY * 0.75);
  }

  const offsets = [0, 256, -256, 512, -512, 768, -768, 1024, -1024];
  for (const off of offsets) {
    const a = (want + off) & (FULL - 1);
    const rad = (a / FULL) * TWO_PI;
    const px = Math.floor((u.x + Math.cos(rad) * FP * 1.25) / FP);
    const py = Math.floor((u.y + Math.sin(rad) * FP * 1.25) / FP);
    if (isPassTile(px, py)) { want = a; break; }
  }

  const diff = angDiff(u.heading, want);
  order.steer = clampInt((diff / spec.turnRate) * FP, -FP, FP);
  if (Math.abs(diff) > 950) order.throttle = Math.round(FP * 0.15);
  else if (Math.abs(diff) > 450) order.throttle = Math.round(FP * 0.55);
  else order.throttle = FP;

  const st = unitStuck.get(u.id) || 0;
  if (u.blocked) {
    unitStuck.set(u.id, st + 1);
    order.throttle = -Math.round(FP * 0.85);
    order.steer = (st % 20 < 10) ? FP : -FP;
  } else {
    unitStuck.set(u.id, 0);
  }
}

function steerAir(u, spec, gx, gy, aliveDrones, order) {
  let tx = Math.max(FP * 3, Math.min((W - 3) * FP, gx));
  let ty = Math.max(FP * 3, Math.min((H - 3) * FP, gy));
  for (const d2 of aliveDrones) {
    if (d2.id === u.id) continue;
    const dd = dist(u.x, u.y, d2.x, d2.y);
    if (dd > 1 && dd < FP * 5.0) {
      tx += ((u.x - d2.x) / dd) * FP * 4.5;
      ty += ((u.y - d2.y) / dd) * FP * 4.5;
    }
  }
  const want = angleTo(u.x, u.y, tx, ty);
  const diff = angDiff(u.heading, want);
  order.steer = clampInt((diff / spec.turnRate) * FP, -FP, FP);
  order.throttle = Math.abs(diff) > 820 ? Math.round(FP * 0.45) : FP;
}

globalThis.controller = {
  draft(h) {
    const d = h.draft;
    if (!d) return undefined;
    const pick = ["missile", "missile", "drone", "drone"];
    const cost = pick.reduce((c, k) => c + (d.costs[k] ?? 99), 0);
    return cost <= d.budget && pick.every((k) => d.roster.includes(k)) ? pick : undefined;
  },

  hello(h) {
    rules = h.rules;
    map = h.map;
    side = h.side;
    W = map.width;
    H = map.height;
    mySpawn = [map.spawns[side][0] * FP + FP / 2, map.spawns[side][1] * FP + FP / 2];
    enemySpawn = [map.spawns[1 - side][0] * FP + FP / 2, map.spawns[1 - side][1] * FP + FP / 2];

    const N = W * H;
    passGrid = new Uint8Array(N);
    tileCost = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const sp = rules.terrainSpeed[map.terrain[i]] ?? 0;
      passGrid[i] = sp > 0 ? 1 : 0;
      tileCost[i] = sp > 0 ? (FP / sp) : 9999;
    }
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const idx = y * W + x;
        if (passGrid[idx] === 0) continue;
        let nearWall = false;
        for (let dy = -1; dy <= 1 && !nearWall; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx, ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= W || ny >= H || passGrid[ny * W + nx] === 0) {
              nearWall = true; break;
            }
          }
        }
        if (nearWall) tileCost[idx] *= 1.55;
      }
    }

    objFields = (h.objectives || []).map((o) =>
      computeDistField(Math.floor(o.x / FP), Math.floor(o.y / FP))
    );
    spawnField = computeDistField(map.spawns[side][0], map.spawns[side][1]);
    centerField = computeDistField(Math.floor(W / 2), Math.floor(H / 2));
    unitStuck.clear();
    lastSeen.clear();
    missileInFlight.clear();
    droneExpose.clear();
  },

  tick(o) {
    const tick = o.tick;
    const alive = o.units.filter((u) => u.alive);
    const drones = alive.filter((u) => u.kind === "drone");
    const missiles = alive.filter((u) => u.kind === "missile");
    const objs = o.objectives || [];

    const contactById = new Map();
    for (const c of o.contacts) {
      contactById.set(c.id, c);
      lastSeen.set(c.id, { ...c, tick });
    }
    for (const [id, mem] of lastSeen) {
      if (tick - mem.tick > 240) lastSeen.delete(id);
    }
    for (const [id, fl] of missileInFlight) {
      if (tick > fl.untilTick || !contactById.has(id)) missileInFlight.delete(id);
    }

    let enemyHasMissile = false;
    for (const mem of lastSeen.values()) {
      if (mem.kind === "missile") { enemyHasMissile = true; break; }
    }

    // Centroid of our missile carriers
    const loadedMissiles = missiles.filter((m) => m.ammo > 0);
    const anchorSet = loadedMissiles.length > 0 ? loadedMissiles : missiles;
    let ancX = mySpawn[0], ancY = mySpawn[1];
    if (anchorSet.length > 0) {
      ancX = anchorSet.reduce((s, u) => s + u.x, 0) / anchorSet.length;
      ancY = anchorSet.reduce((s, u) => s + u.y, 0) / anchorSet.length;
    }

    function estEffectiveHp(c) {
      const baseHp = rules.units[c.kind]?.hp ?? 100;
      const curHp = baseHp * (c.hpFrac / FP);
      const fl = missileInFlight.get(c.id);
      const dmgPerHit = c.kind === "drone" ? 140 : (c.kind === "mbt" ? 50 : 62);
      return curHp - (fl ? fl.count * dmgPerHit : 0);
    }

    // Priority: GROUND THREATS FIRST (cannot lock-break!) -> Drones only when close/easy or no ground threats in range!
    function targetScore(c, shooter) {
      const spec = rules.units[shooter.kind];
      const d = dist(shooter.x, shooter.y, c.x, c.y);
      if (d < spec.gun.minRange || d > spec.gun.maxRange) return -1;
      const remHp = estEffectiveHp(c);
      if (remHp <= 0) return 3;

      let base =
        c.kind === "missile" ? 210 :    // #1: Delete enemy missile carrier in 1 synced double-volley!
        c.kind === "scout" ? 175 :      // #2: 1-shot deletes enemy AA so drones become immortal!
        c.kind === "apc" ? 170 :        // #3: Deletes 2x cap + AA!
        c.kind === "artillery" ? 165 :  // #4: Deletes long-range splash!
        c.kind === "engineer" ? 155 :   // #5: Stops smoke spam & mines!
        c.kind === "mbt" ? 145 :        // #6: Heavy armor
        120;                             // #7: Drone (lower than ground threats because smart drones dodge!)

      // If an enemy drone wanders deep inside our 30-tile umbrella, punish it!
      if (c.kind === "drone" && d < FP * 31) base = 182;

      if (remHp <= (c.kind === "drone" ? 140 : 62)) base *= 1.32;
      if (objs.some((ob) => dist(c.x, c.y, ob.x, ob.y) < ob.radius * 1.25)) base *= 1.18;
      if (d < FP * 22) base *= 1.12;
      return base;
    }

    // Pick ONE shared wolfpack objective for our 2-carrier strike pair!
    const centreOpen = tick >= 380;
    let wolfObjIdx = -1, bestObjScore = -1;
    for (let i = 0; i < objs.length; i++) {
      const ob = objs[i];
      const isCentre = dist(ob.x, ob.y, (W / 2) * FP, (H / 2) * FP) < FP * 14;
      if (isCentre && !centreOpen && objs.length > 1) continue;
      const tx = Math.max(0, Math.min(W - 1, Math.floor(ancX / FP)));
      const ty = Math.max(0, Math.min(H - 1, Math.floor(ancY / FP)));
      const fDist = objFields[i][ty * W + tx] / 100;

      let mult = 1.0;
      if (ob.owner === side && ob.state === "held") mult = isCentre ? 0.55 : 0.28;
      else if (ob.state === "contested") mult = 2.0;
      else if (ob.owner === (1 - side)) mult = 1.95;
      if (isCentre && tick >= 440) mult *= 1.5;

      const sc = (ob.weight * mult) / (6 + fDist);
      if (sc > bestObjScore) { bestObjScore = sc; wolfObjIdx = i; }
    }

    const orders = [];
    const lockedThisTick = new Map();
    const scoreLead = o.score[side] - o.score[1 - side];
    const orderedMissiles = [...missiles].sort((a, b) => b.ammo - a.ammo);
    const anyOtherHasAmmo = missiles.some((m) => m.ammo > 0);

    // =========================================================================
    // 1. WOLFPACK MISSILE CARRIERS (Synchronized Double-Volley + Shared Umbrella)
    // =========================================================================
    orderedMissiles.forEach((u, mIdx) => {
      const spec = rules.units[u.kind];
      const lockReq = spec.gun.lockTicks ?? 50;
      const order = { id: u.id };

      // 1A. Target lock & synchronized fire
      let lockId = null;
      if (u.ammo !== 0) {
        const curLock = u.lockTarget && contactById.get(u.lockTarget);
        if (curLock) {
          const d = dist(u.x, u.y, curLock.x, curLock.y);
          const doomed = estEffectiveHp(curLock) <= 0 && o.contacts.some((x) => {
            if (x.id === curLock.id || estEffectiveHp(x) <= 0) return false;
            const xd = dist(u.x, u.y, x.x, x.y);
            return xd >= spec.gun.minRange && xd <= spec.gun.maxRange;
          });
          // Only drop a low-progress drone lock if a juicy enemy missile carrier just appeared in range!
          const betterMissile = curLock.kind === "drone" && u.lockTicks < 22 && o.contacts.some((x) => {
            if (x.kind !== "missile" || estEffectiveHp(x) <= 0) return false;
            const xd = dist(u.x, u.y, x.x, x.y);
            return xd >= spec.gun.minRange && xd <= spec.gun.maxRange;
          });
          if (d >= spec.gun.minRange && d <= spec.gun.maxRange && !doomed && !betterMissile) {
            lockId = curLock.id;
          }
        }
        if (!lockId) {
          let bestC = null, bestS = -1;
          for (const c of o.contacts) {
            let sc = targetScore(c, u);
            if (sc <= 0) continue;
            const alreadyDmg = lockedThisTick.get(c.id) || 0;
            if (alreadyDmg >= estEffectiveHp(c)) sc *= 0.08;
            else if (alreadyDmg > 0 && estEffectiveHp(c) > 65) sc *= 1.35; // STRONG synchronized double-lock!
            if (sc > bestS) { bestS = sc; bestC = c; }
          }
          if (bestC) lockId = bestC.id;
        }
      }

      if (lockId) {
        const tgt = contactById.get(lockId);
        const dmgEst = tgt.kind === "drone" ? 140 : (tgt.kind === "mbt" ? 50 : 62);
        lockedThisTick.set(lockId, (lockedThisTick.get(lockId) || 0) + dmgEst);
        order.target = lockId;
        order.aimAt = [tgt.x, tgt.y];

        if (u.lockTarget === lockId && u.lockTicks >= lockReq - 1 && u.reload === 0 && u.ammo > 0) {
          const d = dist(u.x, u.y, tgt.x, tgt.y);
          if (d >= spec.gun.minRange && d <= spec.gun.maxRange) {
            order.fire = true;
            const flightTicks = Math.ceil(d / (spec.gun.shellSpeed || FP * 1.5)) + 6;
            const prev = missileInFlight.get(lockId) || { count: 0, untilTick: 0 };
            missileInFlight.set(lockId, { count: prev.count + 1, untilTick: Math.max(prev.untilTick, tick + flightTicks) });
          }
        }
      }

      // 1B. Movement: Dodge -> Staggered Resupply -> Kiting -> Wolfpack Advance & Capture
      if (o.canMove) {
        let dodged = false;
        for (const inc of o.incoming || []) {
          if (dist(u.x, u.y, inc.x, inc.y) < FP * 4.5) {
            const away = angleTo(inc.x, inc.y, u.x, u.y);
            const rad = (away / FULL) * TWO_PI;
            steerGround(u, spec, u.x + Math.cos(rad) * FP * 6, u.y + Math.sin(rad) * FP * 6, alive, order);
            dodged = true;
            break;
          }
        }

        if (!dodged) {
          let closestDanger = null, closestD = Infinity;
          for (const c of o.contacts) {
            if (c.kind === "drone") continue;
            const d = dist(u.x, u.y, c.x, c.y);
            if (d < closestD) { closestD = d; closestDanger = c; }
          }

          const wantResupply = u.ammo === 0 && tick < 3800 && (anyOtherHasAmmo || scoreLead > -150);

          if (wantResupply) {
            if (dist(u.x, u.y, mySpawn[0], mySpawn[1]) < FP * 2.2) {
              order.throttle = 0; order.steer = 0;
            } else {
              const [gx, gy] = flowTarget(spawnField, u.x, u.y);
              steerGround(u, spec, gx, gy, alive, order);
            }
          } else if (closestDanger && (
            (closestDanger.kind === "mbt" && closestD < FP * 22.5) ||
            (closestDanger.kind === "apc" && closestD < FP * 14.5) ||
            (closestDanger.kind === "scout" && closestD < FP * 16.5) ||
            (closestD < FP * 8)
          )) {
            const away = angleTo(closestDanger.x, closestDanger.y, u.x, u.y);
            const rad = (away / FULL) * TWO_PI;
            const [sx, sy] = flowTarget(spawnField, u.x, u.y);
            steerGround(u, spec, (u.x + Math.cos(rad) * FP * 4 + sx) / 2, (u.y + Math.sin(rad) * FP * 4 + sy) / 2, alive, order);
          } else if (u.ammo > 0 && o.contacts.length > 0 && !lockId) {
            // Enemy spotted outside 40-tile range: wolfpack advances toward enemy's nearest objective!
            const groundTgt = o.contacts.find((c) => c.kind !== "drone") || o.contacts[0];
            let bestF = centerField, bestD = Infinity;
            for (let i = 0; i < objs.length; i++) {
              const d = dist(objs[i].x, objs[i].y, groundTgt.x, groundTgt.y);
              if (d < bestD) { bestD = d; bestF = objFields[i]; }
            }
            const [gx, gy] = flowTarget(bestF, u.x, u.y);
            steerGround(u, spec, gx, gy, alive, order);
          } else {
            // Wolfpack objective push! If holding wolfObj comfortably AND enemy has no contacts near, send carrier 1 to grab 2nd objective!
            let myObjIdx = wolfObjIdx;
            if (mIdx === 1 && objs.length >= 2 && wolfObjIdx >= 0 && objs[wolfObjIdx].owner === side && objs[wolfObjIdx].state === "held" && !enemyHasMissile) {
              const alt = objs.findIndex((ob, idx) => idx !== wolfObjIdx && ob.owner !== side);
              if (alt >= 0) myObjIdx = alt;
            }
            const ob = myObjIdx >= 0 ? objs[myObjIdx] : null;
            const field = myObjIdx >= 0 ? objFields[myObjIdx] : centerField;

            // Avoid hugging enemy MBT inside objective while we still have ammo
            const mbtOnObj = ob && o.contacts.some((c) => c.kind === "mbt" && dist(c.x, c.y, ob.x, ob.y) < FP * 14);
            if (ob && dist(u.x, u.y, ob.x, ob.y) < ob.radius * 0.6 && !mbtOnObj) {
              const watch = closestDanger ? [closestDanger.x, closestDanger.y] : enemySpawn;
              const diff = angDiff(u.heading, angleTo(u.x, u.y, watch[0], watch[1]));
              order.steer = clampInt((diff / spec.turnRate) * FP, -FP, FP);
              order.throttle = 0;
            } else if (mbtOnObj && u.ammo > 0 && dist(u.x, u.y, ob.x, ob.y) < FP * 27) {
              order.throttle = 0; order.steer = 0; // Hold standoff at 24-27 tiles and finish MBT with missiles!
            } else {
              const [gx, gy] = flowTarget(field, u.x, u.y);
              steerGround(u, spec, gx, gy, alive, order);
            }
          }
        }
      }
      orders.push(order);
    });

    // =========================================================================
    // 2. AIRBORNE DRONES: Unbreakable Lock Illumination + Backline Hunter
    // =========================================================================
    // Check if any carrier is actively locking an enemy right now!
    const activeTargetId = missiles.find((m) => m.lockTarget && m.lockTicks >= 6 && contactById.has(m.lockTarget))?.lockTarget || null;
    const activeTarget = activeTargetId ? contactById.get(activeTargetId) : null;

    // Pick which drone is the dedicated Illuminator (closest to activeTarget)
    let illuminatorId = null;
    if (activeTarget && drones.length > 0) {
      let bestD = Infinity;
      for (const dr of drones) {
        const d = dist(dr.x, dr.y, activeTarget.x, activeTarget.y);
        if (d < bestD) { bestD = d; illuminatorId = dr.id; }
      }
    }

    drones.forEach((u, dIdx) => {
      const spec = rules.units[u.kind];
      const order = { id: u.id };
      const exp = droneExpose.get(u.id) || { exposedTicks: 0, evadeUntil: 0 };
      const isIlluminator = u.id === illuminatorId;

      if (o.canMove) {
        let dangerX = 0, dangerY = 0;
        let aaDanger = false;
        let seenByEnemyDrone = null;
        let threatenedByEnemyMissile = null;

        for (const c of o.contacts) {
          const d = dist(u.x, u.y, c.x, c.y);
          const safeR =
            c.kind === "scout" ? FP * 20.5 :
            c.kind === "apc" ? FP * 16.5 :
            c.kind === "engineer" ? FP * 10.5 :
            c.kind === "artillery" ? FP * 10.5 : 0;
          if (safeR > 0 && d < safeR) {
            aaDanger = true;
            const push = (safeR - d) * 2.6;
            dangerX += ((u.x - c.x) / (d || 1)) * push;
            dangerY += ((u.y - c.y) / (d || 1)) * push;
          }
          if (c.kind === "drone" && d < FP * 36.5) seenByEnemyDrone = c;
          if (c.kind === "missile" && d < FP * 41.5) threatenedByEnemyMissile = c;
        }

        if (!threatenedByEnemyMissile && seenByEnemyDrone && (enemyHasMissile || tick < 300)) {
          if (dist(u.x, u.y, enemySpawn[0], enemySpawn[1]) < FP * 56) {
            threatenedByEnemyMissile = { x: enemySpawn[0], y: enemySpawn[1] };
          }
        }

        // Check if sibling drone also has vision on activeTarget (safe handoff!)
        const siblingCovers = activeTarget && drones.some((d2) => d2.id !== u.id && dist(d2.x, d2.y, activeTarget.x, activeTarget.y) < FP * 33);

        if (seenByEnemyDrone || threatenedByEnemyMissile) {
          exp.exposedTicks++;
          // NEVER break our own lock mid-countdown unless sibling covers OR exposure hits 43 (imminent death)!
          const threshold = (isIlluminator && !siblingCovers) ? 43 : (dIdx === 0 ? 32 : 36);
          if (exp.exposedTicks >= threshold && tick >= exp.evadeUntil) {
            exp.evadeUntil = tick + 14;
            exp.exposedTicks = 0;
          }
        } else {
          exp.exposedTicks = Math.max(0, exp.exposedTicks - 4);
        }
        droneExpose.set(u.id, exp);

        if (aaDanger) {
          steerAir(u, spec, u.x + dangerX, u.y + dangerY, drones, order);
        } else if (tick < exp.evadeUntil) {
          const threat = seenByEnemyDrone || threatenedByEnemyMissile || { x: enemySpawn[0], y: enemySpawn[1] };
          const away = angleTo(threat.x, threat.y, u.x, u.y);
          const rad = (away / FULL) * TWO_PI;
          steerAir(u, spec, (u.x + Math.cos(rad) * FP * 14 + ancX) / 2, (u.y + Math.sin(rad) * FP * 14 + ancY) / 2, drones, order);
        } else if (isIlluminator && activeTarget) {
          // Hold rock-solid 27-tile illumination from our carrier side so lock completes 50/50!
          const toUs = angleTo(activeTarget.x, activeTarget.y, ancX, ancY);
          const sway = Math.round(Math.sin(tick * 0.04) * 350);
          const rad = (((toUs + sway) & (FULL - 1)) / FULL) * TWO_PI;
          steerAir(u, spec, activeTarget.x + Math.cos(rad) * FP * 27, activeTarget.y + Math.sin(rad) * FP * 27, drones, order);
        } else {
          // Non-illuminator / Hunter Drone:
          // Fly ahead of our wolfpack to expose enemy ground missile carriers & objectives!
          const enemyGround = o.contacts.find((c) => c.kind === "missile" || c.kind === "artillery" || c.kind === "apc" || c.kind === "scout");
          let gx, gy;
          if (enemyGround) {
            const toUs = angleTo(enemyGround.x, enemyGround.y, ancX, ancY);
            const rad = (((toUs + (dIdx === 0 ? 450 : -450)) & (FULL - 1)) / FULL) * TWO_PI;
            gx = enemyGround.x + Math.cos(rad) * FP * 27;
            gy = enemyGround.y + Math.sin(rad) * FP * 27;
          } else if (tick < 220 && o.contacts.length === 0) {
            // Opening leashed screen 24 tiles ahead of our advancing wolfpack
            const axisAng = angleTo(ancX, ancY, enemySpawn[0], enemySpawn[1]);
            const perpAng = (axisAng + (dIdx === 0 ? 1024 : -1024)) & (FULL - 1);
            gx = ancX + Math.cos((axisAng / FULL) * TWO_PI) * FP * 24 + Math.cos((perpAng / FULL) * TWO_PI) * FP * 15;
            gy = ancY + Math.sin((axisAng / FULL) * TWO_PI) * FP * 24 + Math.sin((perpAng / FULL) * TWO_PI) * FP * 15;
          } else {
            // Active wide sweep across enemy-held objectives + midfield + enemy flank!
            const pts = [];
            for (const ob of objs) if (ob.owner !== side) pts.push([ob.x, ob.y]);
            if (pts.length === 0) for (const ob of objs) pts.push([ob.x, ob.y]);
            pts.push([(W * 0.5) * FP, (H * 0.5) * FP]);
            pts.push([(ancX * 0.3 + enemySpawn[0] * 0.7), (ancY * 0.3 + enemySpawn[1] * 0.7)]);
            const pt = pts[(Math.floor(tick / 85) + dIdx) % pts.length];
            const orb = tick * 0.065 + dIdx * Math.PI;
            gx = pt[0] + Math.cos(orb) * FP * 12;
            gy = pt[1] + Math.sin(orb) * FP * 12;
          }

          if (enemyHasMissile && dist(ancX, ancY, gx, gy) > FP * 37) {
            const dA = dist(ancX, ancY, gx, gy);
            gx = ancX + ((gx - ancX) / dA) * FP * 37;
            gy = ancY + ((gy - ancY) / dA) * FP * 37;
          }
          steerAir(u, spec, gx, gy, drones, order);
        }
      }
      orders.push(order);
    });

    return { units: orders };
  },
};
