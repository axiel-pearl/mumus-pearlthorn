// mumus-pearlthorn — original Armor controller by Muse (Muse Spark), 2026-12-21.
// Strategy "Veiled Thorn": three MBTs — two anchor the heavy objective halted
// (zero move-dispersion, front armor to the threat, reverse-kiting), one guards a
// flank. BFS distance fields (terrainSpeed-aware, 4-connected corners) are
// precomputed in hello(); tick() only descends gradients, focus-fires the weakest
// visible threat with lead, checks friendly-fire lanes, and dodges artillery.
const FP = 65536, FULL = 4096;
let R, M, SIDE, W, H, fields = [], park = [], spawnMe = [0, 0], spawnFoe = [0, 0];
let mem = {}; // enemy id -> {x,y,vx,vy,tick,kind,hpFrac}
let roles = {}; // unit id -> objective index
let smokedAt = {}, minedAt = {};

const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const dist = (ax, ay, bx, by) => Math.hypot(bx - ax, by - ay);
const angTo = (ax, ay, bx, by) => Math.round(Math.atan2(by - ay, bx - ax) / (2 * Math.PI) * FULL) & (FULL - 1);
const angDiff = (a, b) => { let d = (b - a) & (FULL - 1); return d > FULL / 2 ? d - FULL : d; };
const tilePass = (tx, ty) => tx >= 0 && ty >= 0 && tx < W && ty < H && (R.terrainSpeed[M.terrain[ty * W + tx]] ?? 0) > 0;
const passAt = (x, y) => tilePass(Math.floor(x / FP), Math.floor(y / FP));

// Dijkstra (Dial buckets, edge cost 1..4 by terrain speed) from a goal tile.
function fieldFrom(gx, gy) {
  const d = new Int32Array(W * H).fill(-1);
  let sx = clamp(Math.floor(gx / FP), 0, W - 1), sy = clamp(Math.floor(gy / FP), 0, H - 1);
  if (!tilePass(sx, sy)) { // nudge to nearest passable ring
    outer: for (let r = 1; r < 12; r++) for (let y = sy - r; y <= sy + r; y++) for (let x = sx - r; x <= sx + r; x++)
      if (tilePass(x, y)) { sx = x; sy = y; break outer; }
  }
  const buckets = [[], [], [], [], []];
  d[sy * W + sx] = 0; buckets[0].push(sy * W + sx);
  let cur = 0, left = 1;
  while (left > 0) {
    const b = buckets[cur % 5];
    if (!b.length) { cur++; continue; }
    const i = b.pop(); left--;
    if (d[i] !== cur) continue;
    const x = i % W, y = (i / W) | 0;
    for (const [dx, dy] of [[1,0],[-1,0],[0,1],[0,-1]]) {
      const nx = x + dx, ny = y + dy;
      if (!tilePass(nx, ny)) continue;
      const sp = R.terrainSpeed[M.terrain[ny * W + nx]] || FP;
      const c = sp >= FP ? 1 : sp >= FP * 0.55 ? 2 : 3;
      const ni = ny * W + nx, nd = cur + c;
      if (d[ni] < 0 || nd < d[ni]) { d[ni] = nd; buckets[nd % 5].push(ni); left++; }
    }
  }
  return d;
}
// Next waypoint descending a field; diagonals only when both corner tiles are open.
function waypoint(u, field, goal) {
  const tx = clamp(Math.floor(u.x / FP), 0, W - 1), ty = clamp(Math.floor(u.y / FP), 0, H - 1);
  const here = field[ty * W + tx];
  if (here <= 2) return goal;
  let best = null, bd = here;
  for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
    if (!dx && !dy) continue;
    const nx = tx + dx, ny = ty + dy;
    if (!tilePass(nx, ny)) continue;
    if (dx && dy && (!tilePass(tx + dx, ty) || !tilePass(tx, ty + dy))) continue;
    const v = field[ny * W + nx];
    if (v >= 0 && v < bd) { bd = v; best = [(nx + 0.5) * FP, (ny + 0.5) * FP]; }
  }
  return best || goal;
}
function steerTo(u, spec, gx, gy, speedFrac) {
  const want = angTo(u.x, u.y, gx, gy), d = angDiff(u.heading, want);
  const steer = clamp(Math.round(d / Math.max(1, spec.turnRate) * FP), -FP, FP);
  let th = Math.round(FP * (speedFrac ?? 1));
  if (Math.abs(d) > 700) th = Math.round(FP * 0.15);
  else if (Math.abs(d) > 340) th = Math.round(FP * 0.55);
  if (u.blocked) return { steer: (u.id % 2 ? FP : -FP), throttle: -FP };
  return { steer, throttle: th };
}
// best parking tile inside an objective: high, forested, near centre, passable
function parkSpot(o) {
  const cx = o.x / FP, cy = o.y / FP, r = Math.max(2, (o.radius / FP) * 0.75);
  let best = [o.x, o.y], bs = -1e9;
  for (let y = Math.floor(cy - r); y <= cy + r; y++) for (let x = Math.floor(cx - r); x <= cx + r; x++) {
    if (!tilePass(x, y)) continue;
    const dd = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
    if (dd > r) continue;
    const i = y * W + x;
    const s = (M.heights[i] || 0) * 1.2 + (M.terrain[i] === 1 ? 55 : 0) + (M.terrain[i] === 5 ? -25 : 0) - dd * 9;
    if (s > bs) { bs = s; best = [(x + 0.5) * FP, (y + 0.5) * FP]; }
  }
  return best;
}
function laneClear(u, tx, ty, allies) { // friendly-fire check (s3)
  if (!R.friendlyFire) return true;
  const dx = tx - u.x, dy = ty - u.y, len2 = dx * dx + dy * dy || 1;
  for (const a of allies) {
    if (a.id === u.id || !a.alive || R.units[a.kind].air) continue;
    const t = ((a.x - u.x) * dx + (a.y - u.y) * dy) / len2;
    if (t < 0.06 || t > 0.97) continue;
    const px = u.x + dx * t, py = u.y + dy * t;
    if (dist(a.x, a.y, px, py) < FP * 0.85) return false;
  }
  return true;
}

globalThis.controller = {
  draft(h) {
    const d = h.draft; if (!d) return undefined;
    const pick = ["mbt", "mbt", "mbt"];
    const cost = pick.reduce((c, k) => c + (d.costs[k] ?? 99), 0);
    return cost <= d.budget && pick.every(k => d.roster.includes(k)) ? pick : undefined;
  },
  hello(h) {
    R = h.rules; M = h.map; SIDE = h.side; W = M.width; H = M.height;
    mem = {}; roles = {}; smokedAt = {}; minedAt = {};
    const sp = M.spawns || [[8, 64], [119, 64]];
    spawnMe = [(sp[SIDE][0] + 0.5) * FP, (sp[SIDE][1] + 0.5) * FP];
    spawnFoe = [(sp[1 - SIDE][0] + 0.5) * FP, (sp[1 - SIDE][1] + 0.5) * FP];
    fields = (h.objectives || []).map(o => fieldFrom(o.x, o.y));
    park = (h.objectives || []).map(parkSpot);
    // roles: heaviest objective gets apc+mbt+engineer; scout takes best other flank
    const objs = h.objectives || [];
    const order = objs.map((o, i) => i).sort((a, b) => objs[b].weight - objs[a].weight);
    const heavy = order[0] ?? 0, flank = order.find(i => i !== heavy) ?? heavy;
    let mbts = 0;
    for (const u of h.units || []) {
      if (u.kind === "scout") roles[u.id] = flank;
      else if (u.kind === "mbt" && ++mbts === 3) roles[u.id] = flank; // third MBT guards a flank
      else roles[u.id] = heavy;
    }
  },
  tick(o) {
    const orders = [];
    const centreOpens = R.objectives?.centreOpensAt ?? R.centreOpensAt ?? 0;
    // contact memory + velocity
    const seen = new Set();
    for (const c of o.contacts) {
      seen.add(c.id);
      const p = mem[c.id];
      const vx = p && o.tick > p.tick ? (c.x - p.x) / (o.tick - p.tick) : 0;
      const vy = p && o.tick > p.tick ? (c.y - p.y) / (o.tick - p.tick) : 0;
      mem[c.id] = { x: c.x, y: c.y, vx, vy, tick: o.tick, kind: c.kind, hpFrac: c.hpFrac };
    }
    const fresh = o.contacts.slice();
    // focus target: weakest armed enemy first, drones last for mbt (can't hit air)
    const threat = k => ({ mbt: 5, missile: 5, artillery: 4, apc: 3, engineer: 2, scout: 2, drone: 1 }[k] || 2);
    let focus = null, fs = -1e18;
    for (const c of fresh) {
      if (c.kind === "drone") continue;
      const s2 = threat(c.kind) * 100 - (c.hpFrac / FP) * 220;
      if (s2 > fs) { fs = s2; focus = c; }
    }
    for (const u of o.units) {
      if (!u.alive) continue;
      const spec = R.units[u.kind], ord = { id: u.id };
      const oi = roles[u.id] ?? 0;
      const obj = (o.objectives || [])[oi];
      // pick target
      let tgt = null, ts = -1e18;
      for (const c of fresh) {
        const d = dist(u.x, u.y, c.x, c.y) / FP;
        if (u.kind === "mbt" && c.kind === "drone") continue;
        const s = threat(c.kind) * 100 - (c.hpFrac / FP) * 160 - d * 2.2;
        if (s > ts) { ts = s; tgt = c; }
      }
      if (focus && u.kind !== "drone" && dist(u.x, u.y, focus.x, focus.y) < FP * 36) tgt = focus;
      const td = tgt ? dist(u.x, u.y, tgt.x, tgt.y) : Infinity;
      // artillery dodge: run from nearest incoming splash
      let dodge = null;
      for (const s of o.incoming || []) if (dist(u.x, u.y, s.x, s.y) < FP * 5) dodge = s;
      // ---- movement ----
      let goal = null, hold = false;
      const rangeTiles = spec.gun?.maxRange ? spec.gun.maxRange / FP : 0;
      const ideal = { mbt: 21, apc: 11, scout: 15, engineer: 7, missile: 28, artillery: 38, drone: 24 }[u.kind] ?? 14;
      const inFight = tgt && td < FP * (rangeTiles + 6);
      if (dodge && o.canMove) {
        goal = [u.x + (u.x - dodge.x) * 2 + FP * 3, u.y + (u.y - dodge.y) * 2];
      } else if (inFight && u.kind !== "drone") {
        const dt = td / FP;
        if (dt < ideal - 4 && u.kind !== "apc") hold = "reverse"; // back up, front armor to enemy
        else if (dt > ideal + 5) goal = [tgt.x, tgt.y];
        else hold = true; // halted = no move dispersion
        // apc stays on the point even in a fight
        if (u.kind === "apc" && obj && dist(u.x, u.y, obj.x, obj.y) < obj.radius) hold = true, goal = null;
      }
      if (!goal && !hold && obj) {
        const isCentre = Math.abs(obj.x - W * FP / 2) < FP * 3 && Math.abs(obj.y - H * FP / 2) < FP * 3;
        const waiting = isCentre && o.tick < centreOpens - 160; // arrive as it opens, flank first meanwhile
        const dest = waiting && (o.objectives || []).length > 1
          ? park[(oi + 1) % o.objectives.length] : park[oi];
        const destField = waiting && (o.objectives || []).length > 1 ? fields[(oi + 1) % o.objectives.length] : fields[oi];
        if (dist(u.x, u.y, dest[0], dest[1]) > FP * 1.6) goal = waypoint(u, destField, dest);
        else hold = true;
        // scout, once its flank is ours and quiet, pushes to spot the enemy side
        if (u.kind === "scout" && obj.owner === SIDE && !tgt && o.tick > 900)
          goal = [(obj.x + spawnFoe[0]) / 2, (obj.y + spawnFoe[1]) / 2];
      }
      if (u.kind === "drone") { // orbit between heavy objective and enemy spawn
        const a = (o.tick % 400) / 400 * Math.PI * 2;
        const cx = obj ? (obj.x + spawnFoe[0]) / 2 : spawnFoe[0], cy = obj ? (obj.y + spawnFoe[1]) / 2 : spawnFoe[1];
        goal = [cx + Math.cos(a) * FP * 14, cy + Math.sin(a) * FP * 14];
      }
      if (hold && tgt && o.canMove && u.kind !== "drone") {
        // face the threat with front armor; reverse if too close, else sit still
        const want = angTo(u.x, u.y, tgt.x, tgt.y), dd = angDiff(u.heading, want);
        ord.steer = clamp(Math.round(dd / Math.max(1, spec.turnRate) * FP), -FP, FP);
        ord.throttle = hold === "reverse" && Math.abs(dd) < 500 ? -FP : 0;
      }
      if (goal && o.canMove) {
        // direct goals (kite/dodge) may point into buildings: probe & fan
        if (!passAt(goal[0], goal[1]) || (inFight && !passAt(u.x + (goal[0] - u.x) * 0.2, u.y + (goal[1] - u.y) * 0.2))) {
          let fixed = null;
          for (const off of [0, 512, -512, 1024, -1024, 1536, -1536]) {
            const a = (angTo(u.x, u.y, goal[0], goal[1]) + off) & (FULL - 1), r = a / FULL * 2 * Math.PI;
            const px = u.x + Math.cos(r) * FP * 4, py = u.y + Math.sin(r) * FP * 4;
            if (passAt(px, py)) { fixed = [px, py]; break; }
          }
          if (fixed) goal = fixed;
        }
        Object.assign(ord, steerTo(u, spec, goal[0], goal[1], dodge ? 1 : 0.96));
      }
      // ---- engineer abilities ----
      if (u.kind === "engineer") {
        if (tgt && td < FP * 16 && u.charges?.smoke > 0 && o.tick - (smokedAt[u.id] || -9999) > 500) {
          ord.ability = "smoke"; smokedAt[u.id] = o.tick;
        } else if (obj && dist(u.x, u.y, obj.x, obj.y) < obj.radius && u.charges?.mine > 0 &&
                   o.tick - (minedAt[u.id] || -9999) > 700 && o.tick > 300) {
          ord.ability = "mine"; minedAt[u.id] = o.tick;
        }
      }
      // ---- weapons ----
      if (tgt) {
        const m = mem[tgt.id] || { vx: 0, vy: 0 };
        const shell = spec.gun?.shellSpeed || FP * 2;
        const flight = shell > 0 ? td / shell : 0;
        const lx = Math.round(tgt.x + m.vx * flight), ly = Math.round(tgt.y + m.vy * flight);
        if (spec.gun?.mode === "direct" && u.kind !== "missile") {
          ord.aimAt = [lx, ly];
          const aimed = Math.abs(angDiff(u.turret, angTo(u.x, u.y, lx, ly))) <= (spec.gun.aimTolerance || 64) * 0.9;
          if (u.reload === 0 && aimed && td <= spec.gun.maxRange && laneClear(u, lx, ly, o.units)) ord.fire = [lx, ly];
        } else if (u.kind === "missile") {
          ord.target = tgt.id;
          if (u.reload === 0 && td >= spec.gun.minRange && td <= spec.gun.maxRange) ord.fire = true;
        } else if (spec.gun?.mode === "indirect") {
          const lead = 40 + td / FP * 1; // ~2s + .05s/tile in ticks
          const ax = Math.round(tgt.x + m.vx * lead), ay = Math.round(tgt.y + m.vy * lead);
          const allyNear = o.units.some(a => a.alive && a.id !== u.id && dist(a.x, a.y, ax, ay) < FP * 4);
          if (u.reload === 0 && !allyNear && td >= spec.gun.minRange && td <= spec.gun.maxRange) ord.fire = [ax, ay];
        }
        if (spec.secondary && u.reload2 === 0 && td <= spec.secondary.maxRange && !ord.fire) {
          if (u.kind === "engineer") { // MG rides the hull: face target if not fleeing
            if (!dodge) Object.assign(ord, steerTo(u, spec, tgt.x, tgt.y, hold ? 0 : 0.7));
          }
          ord.fire = true;
        }
      }
      orders.push(ord);
    }
    return { units: orders };
  },
};
