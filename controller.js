// ============================================================================
// IRON-VANGUARD v7 — "Pre-Lock Grandmaster" Season 3 Championship Controller
// Draft: ["missile", "missile", "drone", "drone"] (4+4+2+2 = 12 pts)
// Engine-Verified Breakthroughs:
// 1. UNLIMITED-RANGE PRE-LOCKING: lockTicks increments whenever our side sees
//    a target at ANY distance — range (<= 40t) is only checked on fire!
//    We pre-lock approaching enemy drones/missiles at 41-70 tiles so the VERY
//    FIRST TICK they cross 39.4 tiles, we insta-fire with 0 warning!
// 2. UNTOUCHABLE DUAL-DRONE DOCTRINE: Track every known/suspected enemy missile
//    carrier & enemy drone kills. While enemy has drones alive, keep our drones
//    strictly outside 42.5t of enemy missile carriers (never feed free kills!).
//    Once enemy drones are eliminated (enemy blind beyond 18t self-vision),
//    shrink orbit to 27-31t to spot enemy missiles completely unseen!
// 3. LOCK-HOLD & SPLIT-LOCK DISCIPLINE: Never drift out of 40t while locking!
//    Split locks across separate 1-shot targets (drones/scouts) and sync-lock
//    double-volleys onto 2-shot targets (enemy missiles/APCs/engineers).
// 4. OBJECTIVE CHECKMATE: Secure home flank quickly, then anchor wolfpack at
//    the double-weight Centre objective inside our pre-locked 40t kill zone.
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
let homeObjIdx = -1;
let centreObjIdx = -1;

let unitStuck = new Map();
let lastSeen = new Map();           // id -> { id, kind, x, y, hpFrac, tick }
let enemyMissilePos = new Map();    // id -> { x, y, tick, hp }
let confirmedDead = new Set();      // enemy unit ids confirmed killed
let knownEnemyKinds = new Map();    // id -> kind
let missileInFlight = new Map();    // targetId -> [{ impactTick, dmg }]
let prevContactIds = new Set();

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
function hasWallBetween(ax, ay, bx, by) {
  const steps = Math.max(1, Math.min(20, Math.ceil(dist(ax, ay, bx, by) / FP)));
  for (let s = 1; s <= steps; s++) {
    const px = Math.floor((ax + ((bx - ax) * s) / steps) / FP);
    const py = Math.floor((ay + ((by - ay) * s) / steps) / FP);
    if (!isPassTile(px, py)) return true;
  }
  return false;
}

function computeDistField(goalTx, goalTy) {
  const N = W * H;
  const distArr = new Int32Array(N);
  distArr.fill(0x3fffffff);
  let gx = Math.max(0, Math.min(W - 1, goalTx));
  let gy = Math.max(0, Math.min(H - 1, goalTy));
  if (!isPassTile(gx, gy)) {
    outer: for (let r = 1; r <= 12; r++) {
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

  const offsets = [0, 256, -256, 512, -512, 768, -768, 1024, -1024, 1536, -1536];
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
  order.throttle = Math.abs(diff) > 850 ? Math.round(FP * 0.5) : FP;
}

function estMissileDmg(kind) {
  if (kind === "drone") return 70;
  if (kind === "mbt") return 48;
  return 62;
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

    const objs = h.objectives || [];
    objFields = objs.map((o) => computeDistField(Math.floor(o.x / FP), Math.floor(o.y / FP)));
    spawnField = computeDistField(map.spawns[side][0], map.spawns[side][1]);
    centerField = computeDistField(Math.floor(W / 2), Math.floor(H / 2));

    // Identify centre objective & home-side flank objective
    centreObjIdx = -1;
    homeObjIdx = -1;
    let bestHomeD = Infinity;
    for (let i = 0; i < objs.length; i++) {
      const ob = objs[i];
      if (dist(ob.x, ob.y, (W / 2) * FP, (H / 2) * FP) < FP * 14) {
        centreObjIdx = i;
      } else {
        const dm = dist(ob.x, ob.y, mySpawn[0], mySpawn[1]);
        const de = dist(ob.x, ob.y, enemySpawn[0], enemySpawn[1]);
        if (dm < de - FP * 12 && dm < bestHomeD) {
          bestHomeD = dm;
          homeObjIdx = i;
        }
      }
    }

    unitStuck.clear();
    lastSeen.clear();
    enemyMissilePos.clear();
    confirmedDead.clear();
    knownEnemyKinds.clear();
    missileInFlight.clear();
    prevContactIds.clear();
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
      knownEnemyKinds.set(c.id, c.kind);
      confirmedDead.delete(c.id);
      lastSeen.set(c.id, { ...c, tick });
      if (c.kind === "missile") {
        const hp = (rules.units.missile?.hp ?? 90) * (c.hpFrac / FP);
        enemyMissilePos.set(c.id, { x: c.x, y: c.y, tick, hp });
      }
    }

    // Track in-flight missile impacts & confirm kills when target vanishes at impact!
    for (const [id, list] of missileInFlight) {
      const active = [];
      let totalLandedDmg = 0;
      for (const fl of list) {
        if (tick >= fl.impactTick) totalLandedDmg += fl.dmg;
        else active.push(fl);
      }
      if (totalLandedDmg > 0 && !contactById.has(id)) {
        const mem = lastSeen.get(id);
        const baseHp = rules.units[mem?.kind]?.hp ?? 90;
        const prevHp = mem ? baseHp * (mem.hpFrac / FP) : 90;
        if (totalLandedDmg >= prevHp - 5) {
          confirmedDead.add(id);
          enemyMissilePos.delete(id);
          lastSeen.delete(id);
        }
      }
      if (active.length > 0) missileInFlight.set(id, active);
      else missileInFlight.delete(id);
    }

    for (const [id, mem] of lastSeen) {
      if (tick - mem.tick > 450) lastSeen.delete(id);
    }
    for (const [id, mp] of enemyMissilePos) {
      if (tick - mp.tick > 900) enemyMissilePos.delete(id);
    }
    prevContactIds = new Set(contactById.keys());

    // Infer enemy composition!
    let seenNonMissileCost = 0;
    let seenEnemyMissiles = 0;
    let seenEnemyDrones = 0;
    let deadEnemyDrones = 0;
    const costs = rules.draft?.costs || { mbt: 4, scout: 2, artillery: 4, drone: 2, missile: 4, engineer: 2, apc: 3 };
    for (const [id, k] of knownEnemyKinds) {
      if (k === "missile") seenEnemyMissiles++;
      else if (k === "drone") {
        seenEnemyDrones++;
        if (confirmedDead.has(id)) deadEnemyDrones++;
      } else {
        seenNonMissileCost += costs[k] ?? 2;
      }
    }
    const enemyCouldHaveMissiles =
      seenEnemyMissiles > 0 ||
      (seenEnemyDrones > 0 && seenNonMissileCost <= 4) ||
      (seenNonMissileCost === 0 && tick < 320);
    const enemyLikelyHasLiveMissiles =
      enemyMissilePos.size > 0 ||
      (enemyCouldHaveMissiles && seenEnemyMissiles === 0 && tick < 900);
    // If enemy has >= 2 known drones and BOTH are confirmed dead, enemy is blind (>18t)!
    const enemyDronesWiped =
      (seenEnemyDrones >= 2 && deadEnemyDrones >= seenEnemyDrones) ||
      (seenEnemyDrones === 1 && deadEnemyDrones === 1 && seenNonMissileCost >= 6);

    const enemyHasAA = o.contacts.some((c) => c.kind === "scout" || c.kind === "apc");

    // Centroid of our missile carriers
    const loadedMissiles = missiles.filter((m) => m.ammo > 0);
    const anchorSet = loadedMissiles.length > 0 ? loadedMissiles : missiles;
    let ancX = mySpawn[0], ancY = mySpawn[1];
    if (anchorSet.length > 0) {
      ancX = anchorSet.reduce((s, u) => s + u.x, 0) / anchorSet.length;
      ancY = anchorSet.reduce((s, u) => s + u.y, 0) / anchorSet.length;
    }

    function estEffectiveHp(c) {
      const baseHp = rules.units[c.kind]?.hp ?? 90;
      const curHp = baseHp * (c.hpFrac / FP);
      const fls = missileInFlight.get(c.id);
      const inFlightDmg = fls ? fls.reduce((s, f) => s + f.dmg, 0) : 0;
      return curHp - inFlightDmg;
    }

    // Score targets AT ANY DISTANCE (enabling unlimited-range PRE-LOCKING!)
    function targetScore(c, shooter) {
      const spec = rules.units[shooter.kind];
      const d = dist(shooter.x, shooter.y, c.x, c.y);
      if (d < spec.gun.minRange) return -1;
      const remHp = estEffectiveHp(c);
      if (remHp <= 0) return -1;

      const dTiles = d / FP;
      const inFireRange = d <= spec.gun.maxRange - FP * 0.55;
      // Don't bother pre-locking targets > 82 tiles away unless nothing closer exists
      let base =
        c.kind === "missile" ? 280 :
        c.kind === "drone" ? 255 :      // Air superiority wins mirrors!
        c.kind === "scout" ? 230 :      // 1-shot enemy AA!
        c.kind === "apc" ? 215 :
        c.kind === "engineer" ? 200 :
        c.kind === "artillery" ? 195 :
        180;                             // MBT

      // Finish low-HP targets
      const dmg = estMissileDmg(c.kind);
      if (remHp <= dmg) base *= 1.25;
      if (objs.some((ob) => dist(c.x, c.y, ob.x, ob.y) < ob.radius * 1.25)) base *= 1.12;

      if (inFireRange) {
        return base * 1.65;
      }
      // Pre-lock scoring: strongly prefer targets about to enter 40t range (40..56t)
      const excess = Math.max(0, dTiles - 39.5);
      return base / (1 + excess * 0.055);
    }

    // Objective selection: capture safe home flank first (fast & safe), then seize Centre (weight 4)!
    const centreOpen = tick >= 360;
    let wolfObjIdx = -1;
    if (homeObjIdx >= 0 && objs[homeObjIdx] && objs[homeObjIdx].owner !== side && tick < 650) {
      wolfObjIdx = homeObjIdx;
    } else if (centreObjIdx >= 0 && (centreOpen || objs.length === 1)) {
      wolfObjIdx = centreObjIdx;
    } else {
      let bestObjScore = -1;
      for (let i = 0; i < objs.length; i++) {
        const ob = objs[i];
        if (i === centreObjIdx && !centreOpen && objs.length > 1) continue;
        const tx = Math.max(0, Math.min(W - 1, Math.floor(ancX / FP)));
        const ty = Math.max(0, Math.min(H - 1, Math.floor(ancY / FP)));
        const fDist = objFields[i][ty * W + tx] / 100;
        let mult = 1.0;
        if (ob.owner === side && ob.state === "held") mult = 0.25;
        else if (ob.state === "contested") mult = 2.0;
        else if (ob.owner === (1 - side)) mult = 1.9;
        const sc = (ob.weight * mult) / (6 + fDist);
        if (sc > bestObjScore) { bestObjScore = sc; wolfObjIdx = i; }
      }
    }

    const orders = [];
    const lockedDmgThisTick = new Map();
    const firedThisTick = new Map();
    const scoreLead = o.score[side] - o.score[1 - side];
    // Sort: carrier with highest lockTicks (already near fire) first, then highest ammo
    const orderedMissiles = [...missiles].sort((a, b) => {
      const aReady = (a.reload === 0 && a.ammo > 0) ? 1 : 0;
      const bReady = (b.reload === 0 && b.ammo > 0) ? 1 : 0;
      if (bReady !== aReady) return bReady - aReady;
      if (b.lockTicks !== a.lockTicks) return b.lockTicks - a.lockTicks;
      return b.ammo - a.ammo;
    });
    const anyOtherHasAmmo = missiles.some((m) => m.ammo > 0);

    // =========================================================================
    // 1. PRE-LOCKING WOLFPACK MISSILE CARRIERS
    // =========================================================================
    orderedMissiles.forEach((u, mIdx) => {
      const spec = rules.units[u.kind];
      const lockReq = spec.gun.lockTicks ?? 50;
      const fireMaxR = spec.gun.maxRange - FP * 0.55; // 39.45 tiles -> 0 refused range errors!
      const order = { id: u.id };

      let lockId = null;
      if (u.ammo !== 0) {
        const curLock = u.lockTarget && contactById.get(u.lockTarget);
        if (curLock) {
          const curRem = estEffectiveHp(curLock) - (firedThisTick.get(curLock.id) || 0);
          const alreadyAssigned = lockedDmgThisTick.get(curLock.id) || 0;
          const d = dist(u.x, u.y, curLock.x, curLock.y);
          const curInRange = d >= spec.gun.minRange && d <= fireMaxR;
          // Keep existing lock if target isn't already killed/over-assigned
          const overAssigned = alreadyAssigned >= curRem && o.contacts.some((x) => {
            if (x.id === curLock.id) return false;
            return estEffectiveHp(x) - (firedThisTick.get(x.id) || 0) > (lockedDmgThisTick.get(x.id) || 0);
          });
          // Switch away from out-of-range lock ONLY if an enemy missile/drone is INSIDE range right now and we have low lock
          const urgentInRange = !curInRange && u.lockTicks < 28 && o.contacts.some((x) => {
            if (x.id === curLock.id) return false;
            const xd = dist(u.x, u.y, x.x, x.y);
            const xRem = estEffectiveHp(x) - (firedThisTick.get(x.id) || 0);
            return xRem > 0 && xd >= spec.gun.minRange && xd <= fireMaxR && (x.kind === "missile" || x.kind === "drone");
          });
          if (d >= spec.gun.minRange && curRem > 0 && !overAssigned && !urgentInRange) {
            lockId = curLock.id;
          }
        }

        if (!lockId) {
          let bestC = null, bestS = -1;
          for (const c of o.contacts) {
            const rem = estEffectiveHp(c) - (firedThisTick.get(c.id) || 0);
            if (rem <= 0) continue;
            let sc = targetScore(c, u);
            if (sc <= 0) continue;
            const assigned = lockedDmgThisTick.get(c.id) || 0;
            if (assigned >= rem) {
              // Target already has lethal lock assigned (e.g., 1-shot drone!) -> strongly prefer splitting to another target!
              sc *= 0.06;
            } else if (assigned > 0 && rem > estMissileDmg(c.kind)) {
              // 2-shot target (missile/apc/engineer) -> SYNC DOUBLE-VOLLEY!
              sc *= 1.45;
            }
            if (sc > bestS) { bestS = sc; bestC = c; }
          }
          if (bestC) lockId = bestC.id;
        }
      }

      if (lockId) {
        const tgt = contactById.get(lockId);
        const dmgEst = estMissileDmg(tgt.kind);
        lockedDmgThisTick.set(lockId, (lockedDmgThisTick.get(lockId) || 0) + dmgEst);
        order.target = lockId;
        order.aimAt = [tgt.x, tgt.y];

        if (u.lockTarget === lockId && u.lockTicks >= lockReq - 1 && u.reload === 0 && u.ammo > 0) {
          const d = dist(u.x, u.y, tgt.x, tgt.y);
          const remAfterThisTick = estEffectiveHp(tgt) - (firedThisTick.get(lockId) || 0);
          if (d >= spec.gun.minRange && d <= fireMaxR && remAfterThisTick > 0) {
            order.fire = true;
            firedThisTick.set(lockId, (firedThisTick.get(lockId) || 0) + dmgEst);
            const flightTicks = Math.ceil(d / (spec.gun.shellSpeed || FP * 1.5)) + 5;
            const list = missileInFlight.get(lockId) || [];
            list.push({ impactTick: tick + flightTicks, dmg: dmgEst });
            missileInFlight.set(lockId, list);
          }
        }
      }

      if (o.canMove) {
        let dodged = false;
        for (const inc of o.incoming || []) {
          if (dist(u.x, u.y, inc.x, inc.y) < FP * 5.0) {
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

          const wantResupply = u.ammo === 0 && tick < 3900 && (anyOtherHasAmmo || scoreLead > -150);
          const lockTgt = lockId ? contactById.get(lockId) : null;
          const lockDist = lockTgt ? dist(u.x, u.y, lockTgt.x, lockTgt.y) : Infinity;

          if (wantResupply) {
            if (dist(u.x, u.y, mySpawn[0], mySpawn[1]) < FP * 2.2) {
              order.throttle = 0; order.steer = 0;
            } else {
              const [gx, gy] = flowTarget(spawnField, u.x, u.y);
              steerGround(u, spec, gx, gy, alive, order);
            }
          } else if (closestDanger && (
            (closestDanger.kind === "mbt" && closestD < FP * 31.5) ||
            (closestDanger.kind === "scout" && closestD < FP * 20.5) ||
            (closestDanger.kind === "apc" && closestD < FP * 16.5) ||
            (closestD < FP * 9.0)
          )) {
            // Kite outside enemy direct-fire range (MBT maxRange=30t, ours=40t!)
            const [sx, sy] = flowTarget(spawnField, u.x, u.y);
            const away = angleTo(closestDanger.x, closestDanger.y, u.x, u.y);
            const rad = (away / FULL) * TWO_PI;
            const kx = u.x + Math.cos(rad) * FP * 4, ky = u.y + Math.sin(rad) * FP * 4;
            if (!hasWallBetween(u.x, u.y, kx, ky)) {
              steerGround(u, spec, (kx + sx) / 2, (ky + sy) / 2, alive, order);
            } else {
              steerGround(u, spec, sx, sy, alive, order);
            }
          } else if (lockTgt && u.ammo > 0 && u.reload <= 25 && lockDist <= FP * 45.0 && (u.lockTicks >= 12 || lockDist <= FP * 41.0)) {
            // CRITICAL LOCK-HOLD & TRAP RULE:
            // Never drift out of 40t while locking! If target is at 39..45t, close in via passable route!
            if (lockDist > FP * 38.2) {
              if (!hasWallBetween(u.x, u.y, lockTgt.x, lockTgt.y)) {
                steerGround(u, spec, lockTgt.x, lockTgt.y, alive, order);
              } else {
                let bestF = centerField, bestD = Infinity;
                for (let i = 0; i < objs.length; i++) {
                  const od = dist(objs[i].x, objs[i].y, lockTgt.x, lockTgt.y);
                  if (od < bestD) { bestD = od; bestF = objFields[i]; }
                }
                const [gx, gy] = flowTarget(bestF, u.x, u.y);
                steerGround(u, spec, gx, gy, alive, order);
              }
            } else {
              // Hold rock-steady inside firing range until missile launches!
              const diff = angDiff(u.heading, angleTo(u.x, u.y, lockTgt.x, lockTgt.y));
              order.steer = clampInt((diff / spec.turnRate) * FP, -FP, FP);
              order.throttle = 0;
            }
          } else {
            // Wolfpack cohesion + objective dominance
            const ob = wolfObjIdx >= 0 ? objs[wolfObjIdx] : null;
            const field = wolfObjIdx >= 0 ? objFields[wolfObjIdx] : centerField;
            const sibling = missiles.find((m) => m.id !== u.id && m.ammo > 0);
            const mbtOnObj = ob && o.contacts.some((c) => c.kind === "mbt" && dist(c.x, c.y, ob.x, ob.y) < FP * 15);

            if (sibling && dist(u.x, u.y, sibling.x, sibling.y) > FP * 9.0 && mIdx === 1 && !hasWallBetween(u.x, u.y, sibling.x, sibling.y)) {
              steerGround(u, spec, sibling.x, sibling.y, alive, order);
            } else if (ob && dist(u.x, u.y, ob.x, ob.y) < ob.radius * 0.65 && !mbtOnObj) {
              const watch = closestDanger ? [closestDanger.x, closestDanger.y] : enemySpawn;
              const diff = angDiff(u.heading, angleTo(u.x, u.y, watch[0], watch[1]));
              order.steer = clampInt((diff / spec.turnRate) * FP, -FP, FP);
              order.throttle = 0;
            } else if (mbtOnObj && u.ammo > 0 && dist(u.x, u.y, ob.x, ob.y) < FP * 33) {
              order.throttle = 0; order.steer = 0;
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
    // 2. UNTOUCHABLE DUAL-DRONE RECON & AIR-SUPERIORITY SCREEN
    //    - Build missile-danger zones around ALL known/suspected enemy missiles
    //    - While enemy has drones alive -> stay STRICTLY >= 42.5t from enemy missiles!
    //    - Once enemy drones are WIPED -> enemy blind > 18t -> safely orbit at 28t!
    //    - Drone 0 screens 17t ahead of our missiles (giving 53t early pre-lock!)
    //    - Drone 1 guards flank/reserve so we NEVER go blind!
    // =========================================================================
    const threatZones = [];
    for (const c of o.contacts) {
      if (c.kind === "scout") threatZones.push({ x: c.x, y: c.y, r: FP * 21.0, hard: true });
      else if (c.kind === "apc") threatZones.push({ x: c.x, y: c.y, r: FP * 17.0, hard: true });
      else if (c.kind === "artillery") threatZones.push({ x: c.x, y: c.y, r: FP * 12.0, hard: true });
      else if (c.kind === "engineer") threatZones.push({ x: c.x, y: c.y, r: FP * 10.5, hard: true });
    }
    if (enemyLikelyHasLiveMissiles) {
      // If enemy drones are wiped, enemy missiles only have 18t self-vision -> 25.5t is 100% invisible!
      // Otherwise enemy missiles have 40t range -> stay strictly outside 43.0t!
      const missileSafeR = enemyDronesWiped ? FP * 25.5 : FP * 43.2;
      if (enemyMissilePos.size > 0) {
        for (const mp of enemyMissilePos.values()) {
          threatZones.push({ x: mp.x, y: mp.y, r: missileSafeR, hard: true });
        }
      } else {
        // Before first sighting of enemy missiles, assume they could be near enemySpawn or enemy flank!
        threatZones.push({ x: enemySpawn[0], y: enemySpawn[1], r: FP * 42.5, hard: false });
      }
    }

    function clampSafeAirPoint(px, py) {
      let x = px, y = py;
      for (let iter = 0; iter < 3; iter++) {
        for (const z of threatZones) {
          const d = dist(x, y, z.x, z.y);
          if (d < z.r) {
            const ang = d > 1 ? Math.atan2(y - z.y, x - z.x) : Math.atan2(mySpawn[1] - z.y, mySpawn[0] - z.x);
            x = z.x + Math.cos(ang) * (z.r + FP * 1.5);
            y = z.y + Math.sin(ang) * (z.r + FP * 1.5);
          }
        }
        x = Math.max(FP * 4, Math.min((W - 4) * FP, x));
        y = Math.max(FP * 4, Math.min((H - 4) * FP, y));
      }
      return [x, y];
    }

    const toEnemyAng = Math.atan2(enemySpawn[1] - ancY, enemySpawn[0] - ancX);
    const activeTargetId = missiles.find((m) => m.lockTarget && contactById.has(m.lockTarget))?.lockTarget || null;
    const activeTarget = activeTargetId ? contactById.get(activeTargetId) : null;

    drones.forEach((u, dIdx) => {
      const spec = rules.units[u.kind];
      const order = { id: u.id };

      if (o.canMove) {
        // Immediate emergency evasion if currently inside any danger bubble!
        let evX = 0, evY = 0, inDanger = false;
        for (const z of threatZones) {
          const d = dist(u.x, u.y, z.x, z.y);
          if (d < z.r) {
            inDanger = true;
            const push = (z.r - d + FP * 4) * 3.0;
            const ang = d > 1 ? Math.atan2(u.y - z.y, u.x - z.x) : Math.atan2(mySpawn[1] - z.y, mySpawn[0] - z.x);
            evX += Math.cos(ang) * push;
            evY += Math.sin(ang) * push;
          }
        }

        if (inDanger) {
          steerAir(u, spec, u.x + evX, u.y + evY, drones, order);
        } else if (!enemyLikelyHasLiveMissiles || enemyDronesWiped) {
          // AIR SUPERIORITY ACHIEVED (or non-missile opponent): aggressively illuminate & hunt!
          if (dIdx === 0 && activeTarget) {
            const orbitR = enemyHasAA ? FP * 24 : (enemyDronesWiped ? FP * 28 : FP * 16);
            const ang = Math.atan2(ancY - activeTarget.y, ancX - activeTarget.x) + Math.sin(tick * 0.05) * 0.6;
            const [sx, sy] = clampSafeAirPoint(activeTarget.x + Math.cos(ang) * orbitR, activeTarget.y + Math.sin(ang) * orbitR);
            steerAir(u, spec, sx, sy, drones, order);
          } else {
            const groundTgt = o.contacts.find((c) => c.kind === "missile" || c.kind === "artillery" || c.kind === "apc" || c.kind === "engineer" || c.kind === "mbt");
            if (groundTgt) {
              const orbitR = enemyHasAA ? FP * 24 : (enemyDronesWiped ? FP * 28 : FP * 16);
              const ang = Math.atan2(ancY - groundTgt.y, ancX - groundTgt.x) + (dIdx === 0 ? 0.6 : -0.6);
              const [sx, sy] = clampSafeAirPoint(groundTgt.x + Math.cos(ang) * orbitR, groundTgt.y + Math.sin(ang) * orbitR);
              steerAir(u, spec, sx, sy, drones, order);
            } else {
              // Deep sweep over enemy objectives & enemy half to finish blind targets
              const pts = [];
              for (const ob of objs) if (ob.owner !== side) pts.push([ob.x, ob.y]);
              for (const mp of enemyMissilePos.values()) pts.push([mp.x, mp.y]);
              pts.push([(W * 0.5) * FP, (H * 0.5) * FP]);
              pts.push([mySpawn[0] * 0.25 + enemySpawn[0] * 0.75, mySpawn[1] * 0.25 + enemySpawn[1] * 0.75]);
              const pt = pts[(Math.floor(tick / 100) + dIdx) % pts.length];
              const orb = tick * 0.06 + dIdx * Math.PI;
              const [sx, sy] = clampSafeAirPoint(pt[0] + Math.cos(orb) * FP * 12, pt[1] + Math.sin(orb) * FP * 12);
              steerAir(u, spec, sx, sy, drones, order);
            }
          }
        } else {
          // MISSILE+DRONE MIRROR WARFARE:
          // Drone 0 = Forward Screen (18t ahead of our missiles -> 54t pre-lock radar, SAFE outside 43.2t of enemy missiles!)
          // Drone 1 = Flank Guardian (14t flanking our missiles -> spots flanking enemy drones & NEVER dies!)
          if (dIdx === 0) {
            const sway = Math.sin(tick * 0.032) * 0.55;
            const rawX = ancX + Math.cos(toEnemyAng + sway) * FP * 18.5;
            const rawY = ancY + Math.sin(toEnemyAng + sway) * FP * 18.5;
            const [sx, sy] = clampSafeAirPoint(rawX, rawY);
            steerAir(u, spec, sx, sy, drones, order);
          } else {
            const flankSide = ((Math.floor(tick / 260) % 2 === 0) ? 1 : -1) * 1.15;
            const rawX = ancX + Math.cos(toEnemyAng + flankSide) * FP * 14.5;
            const rawY = ancY + Math.sin(toEnemyAng + flankSide) * FP * 14.5;
            const [sx, sy] = clampSafeAirPoint(rawX, rawY);
            steerAir(u, spec, sx, sy, drones, order);
          }
        }
      }
      orders.push(order);
    });

    return { units: orders };
  },
};
