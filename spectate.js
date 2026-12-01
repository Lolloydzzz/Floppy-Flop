// spectate.js - watch your friends play, live.
// Load AFTER anticheat.js (it needs extras.js, social2.js and game.js). Needs the "liveInfo", "live" and "watching" rules.
//
// How it works:
//  - While you play, a tiny "I'm playing" note (your score) goes to the database every 4 seconds. Friends see a red WATCH button.
//  - When a friend taps WATCH, they tell the database "I'm watching". Only THEN does your game start sending its picture
//    (about 5 times a second). Nobody watching = nothing is sent, so it costs no mobile data.
//  - The viewer redraws your game with the same graphics, and smooths the movement in between.
//  - Only your friends can watch you.

(function () {
  const nowMs = () => (typeof prNow === "function" ? prNow() : Date.now());
  const R1 = n => Math.round(n * 10) / 10;
  const R2 = n => Math.round(n * 100) / 100;
  const LIVE_FRESH = 12000;                 // a friend counts as "playing" if their note is newer than 12s
  const AB = { r: "ready", a: "active", c: "cooldown" };

  // ---------- how a trap travels through the database ----------
  const TK = ["type", "x", "y", "vx", "vy", "r", "w", "h", "warn", "fire", "stage", "fuse", "boom", "br", "ty", "sx",
              "ax", "len", "th", "om", "ph", "base", "amp", "freq", "phase", "age", "ang", "immune"];
  function packTrap(t) {
    const a = TK.map(k => {
      const v = t[k];
      if (v === undefined || v === null) return null;
      return typeof v === "number" ? R2(v) : typeof v === "boolean" ? (v ? 1 : 0) : v;
    });
    while (a.length && a[a.length - 1] === null) a.pop();
    return a;
  }
  function unpackTrap(a) {
    const o = { dead: false, smashed: false, passed: true, val: 0, nearDone: true, immune: false, warn: 0, ang: 0, age: 0 };
    TK.forEach((k, i) => { const v = a[i]; if (v !== null && v !== undefined) o[k] = k === "immune" ? !!v : v; });
    o.warnMax = o.warn;
    return o;
  }

  // ---------- 1. YOU are playing: tell friends, and send the picture when someone watches ----------
  const ST = { viewers: 0, busy: false };
  const playing = () => state === "playing" || state === "ready" || state === "over";

  function snapshot() {
    return {
      st: state[0], sc: score, cb: combo, cs: comboMilestone, sh: shield, sl: R1(slowT), mu: mult, iv: R1(invuln || 0),
      sk: selected.id, gp: R2(gapNow || 1), ab: [ab.state[0], R1(ab.t), ab.charges],
      b: birds.map(b => [R1(b.x), R1(b.y), R1(b.vy), b.clone ? 1 : 0]),
      t: traps.filter(t => !t.dead).slice(0, 16).map(packTrap),
      p: pickups.map(p => [PICKUP_TYPES.indexOf(p.type), R1(p.x), R1(p.y0), R1(p.age)]),
      bu: bullets.slice(0, 12).map(q => [R1(q.x), R1(q.y), R2(q.vx), R2(q.vy)]),
      bo: boss ? [boss.phase, R1(boss.x), R1(boss.y), R1(boss.t), boss.hp, boss.maxHp, R1(boss.shootT || 0), R1(boss.fleeT || 0),
                  boss.popped ? 1 : 0, R2(boss.kick || 0), R2(boss.flash || 0)] : 0,
      m: msg ? [msg.text, R1(msg.t)] : 0,
    };
  }

  setInterval(async () => {                                   // "I'm playing" note for the friends list
    if (!Social.user || document.hidden || state !== "playing") return;
    try { await rdb(`liveInfo/${meId()}`, "PUT", { t: SV, sc: score, sk: selected.id }); } catch {}
  }, 4000);

  setInterval(async () => {                                   // is anyone watching me?
    if (!Social.user || document.hidden) return;
    if (!playing()) { ST.viewers = 0; showViewers(); return; }
    try {
      const w = (await rdb(`watching/${meId()}`)) || {}, now = nowMs();
      ST.viewers = Object.values(w).filter(t => typeof t === "number" && now - t < 12000).length;
    } catch {}
    showViewers();
  }, 2000);

  setInterval(async () => {                                   // the picture itself, only while someone watches
    if (ST.busy || ST.viewers < 1 || !Social.user || !playing()) return;
    ST.busy = true;
    try { await rdb(`live/${meId()}`, "PUT", { t: SV, s: JSON.stringify(snapshot()) }); } catch {}
    ST.busy = false;
  }, 200);

  // ---------- small screens ----------
  const css = document.createElement("style");
  css.textContent = `
#viewersPill, #watchBar { position: absolute; z-index: 6; display: none; align-items: center; gap: 8px; color: #fff; font: 700 13px system-ui, sans-serif; }
#viewersPill { left: 2.4%; bottom: 10.6%; padding: 4px 11px; border-radius: 14px; background: rgba(8,16,26,0.6); pointer-events: none; }
#viewersPill.show { display: inline-flex; }
#watchBar { left: 2.4%; right: 2.4%; bottom: 10.6%; padding: 6px 8px 6px 12px; border-radius: 16px; background: rgba(8,16,26,0.72); }
#watchBar.show { display: flex; }
#watchBar .wl { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
#watchBar .wl b { color: #ff6b6b; }
#watchBar button { flex: none; padding: 6px 12px; border: 0; border-radius: 10px; background: #e53935; color: #fff; font: 800 13px system-ui, sans-serif; cursor: pointer; }
#liveBar { margin: 0 0 10px; }
#liveBar button { width: 100%; margin: 0 0 6px; padding: 9px 10px; border: 0; border-radius: 12px; background: linear-gradient(180deg, #ef5350, #c62828); color: #fff; font: 800 13px system-ui, sans-serif; cursor: pointer; }
.ov button.mini.live { background: #e53935; color: #fff; }
`;
  document.head.appendChild(css);

  const stage = document.getElementById("stage");
  const viewersPill = document.createElement("div"); viewersPill.id = "viewersPill"; stage.appendChild(viewersPill);
  const watchBar = document.createElement("div");
  watchBar.id = "watchBar";
  watchBar.innerHTML = '<span class="wl"></span><button>Leave</button>';
  stage.appendChild(watchBar);
  const wl = watchBar.querySelector(".wl");
  const liveBar = document.createElement("div"); liveBar.id = "liveBar"; liveBar.hidden = true;
  const anchor = document.getElementById("socbar") || document.getElementById("acct");
  if (anchor) anchor.after(liveBar);

  function showViewers() {
    const on = ST.viewers > 0 && playing();
    viewersPill.classList.toggle("show", on);
    if (on) viewersPill.textContent = "\uD83D\uDC40 " + ST.viewers + " watching";
  }

  // ---------- 2. YOUR FRIENDS: who is playing right now? ----------
  let LIVEF = {};                                              // uid -> { sc, sk }
  async function pollLive() {
    if (!Social.user || document.hidden || menu.hidden || W.on) return;
    const ids = Object.keys(Soc2.friends || {});
    const res = await Promise.all(ids.map(id => rdb(`liveInfo/${id}`).catch(() => null)));
    const now = nowMs(), next = {};
    ids.forEach((id, i) => { const r = res[i]; if (r && typeof r.t === "number" && now - r.t < LIVE_FRESH) next[id] = { sc: r.sc, sk: r.sk }; });
    const oldKeys = Object.keys(LIVEF).sort().join(), newKeys = Object.keys(next).sort().join();
    LIVEF = next;
    drawLiveBar();
    if (oldKeys !== newKeys && !$("soc").hidden && Soc2.tab !== "search") renderTab();
  }
  async function drawLiveBar() {
    const ids = Object.keys(LIVEF);
    if (!ids.length) { liveBar.hidden = true; return; }
    const profs = await Promise.all(ids.map(getProfile));
    liveBar.replaceChildren(...ids.map((id, i) => {
      const b = el("button", { textContent: "\u25CF " + profs[i].name + " is playing (" + LIVEF[id].sc + ")  -  WATCH" });
      b.onclick = () => startWatch(id);
      return b;
    }));
    liveBar.hidden = false;
  }
  setInterval(pollLive, 6000);
  setTimeout(pollLive, 2500);

  { // a red WATCH button on every friend that is playing
    const _row = userRow;
    userRow = function (uid, p, sub, extra, onclick) {
      const r = _row(uid, p, sub, extra, onclick);
      const adminDot = extra && extra.classList && extra.classList.contains("dot");
      if (Soc2.friends[uid] && LIVEF[uid] && !adminDot) {
        const b = el("button", { className: "mini live", textContent: "\u25CF Watch" });
        b.onclick = e => { e.stopPropagation(); startWatch(uid); };
        r.append(b);
      }
      return r;
    };
  }

  // ---------- 3. WATCHING a friend ----------
  const W = { on: false, uid: null, name: "", beat: null, lastT: 0, lastChange: 0, got: false, birds: [], slow: 0, saved: null, s: null };

  function resetView() {
    birds = []; traps = []; pickups = []; bullets = []; boss = null; particles = [];
    score = 0; combo = 0; comboMilestone = 0; shield = 0; slowT = 0; timeScale = 1; mult = 1; invuln = 0; msg = null; flash = null;
    gapNow = gapTarget = 1;
    ab = { state: "ready", t: 0, charges: 0 };
    W.birds = []; W.slow = 0; W.got = false; W.s = null;
  }
  function say(html) { wl.innerHTML = html; }
  const who = () => (W.name || "your friend");
  const esc = s => String(s).replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));

  async function startWatch(uid) {
    if (W.on || !Social.user || !uid) return;
    W.on = true; W.uid = uid; W.name = ""; W.lastT = 0; W.lastChange = performance.now();
    W.saved = { selected, face: pfpSrc(Social.user.pfp) };
    try { closeAll(); } catch {}
    menu.hidden = true;
    state = "watch";
    resetView();
    watchBar.classList.add("show");
    say("Connecting...");
    getProfile(uid).then(p => {
      if (W.uid !== uid) return;
      W.name = p.name;
      try { setFace(pfpSrc(p.pfp)); } catch {}              // their face on the bird
      if (!W.got) say("Connecting to " + esc(p.name) + "...");
    });
    const heart = () => rdb(`watching/${uid}/${meId()}`, "PUT", SV).catch(() => {});
    heart();
    W.beat = setInterval(heart, 5000);
    frames(uid);
  }

  async function frames(uid) {
    while (W.on && W.uid === uid) {
      const t0 = performance.now();
      if (!document.hidden) {
        try { const node = await rdb(`live/${uid}`); if (W.on && W.uid === uid) onNode(node); }
        catch { if (W.on) say("Connection problem..."); }
      }
      await new Promise(r => setTimeout(r, Math.max(30, 200 - (performance.now() - t0))));
    }
  }

  function onNode(node) {
    if (!node || typeof node.s !== "string") {
      say(W.got ? esc(who()) + " stopped playing" : "Waiting for " + esc(who()) + " to play...");
      return;
    }
    if (node.t !== W.lastT) { W.lastT = node.t; W.lastChange = performance.now(); }
    let s;
    try { s = JSON.parse(node.s); } catch { return; }
    apply(s);
    if (performance.now() - W.lastChange > 5000) say(esc(who()) + " isn't playing right now");
    else if (s.st === "o") say(esc(who()) + " crashed - score " + s.sc);
    else say("<b>\u25CF LIVE</b> " + esc(who()) + " - score " + s.sc);
  }

  // put the picture we received into the game's own variables, so the normal drawing code shows it
  function apply(s) {
    W.got = true; W.s = s;
    selected = SKINS.find(k => k.id === s.sk) || selected;
    score = s.sc; combo = s.cb; comboMilestone = s.cs; shield = s.sh; slowT = s.sl; mult = s.mu; invuln = s.iv;
    gapNow = gapTarget = s.gp;
    ab = { state: AB[s.ab[0]] || "ready", t: s.ab[1], charges: s.ab[2] };
    W.slow = s.sl;
    while (W.birds.length < s.b.length) W.birds.push({ x: FRONT_X, y: PLAY_H / 2, vy: 0, ty: PLAY_H / 2, tvy: 0, clone: false, trail: [], init: false });
    W.birds.length = s.b.length;
    s.b.forEach((a, i) => {
      const b = W.birds[i];
      b.x = a[0]; b.ty = a[1]; b.tvy = a[2]; b.clone = !!a[3];
      if (!b.init) { b.y = a[1]; b.init = true; }
    });
    birds = W.birds;
    traps = s.t.map(unpackTrap);
    pickups = s.p.map(a => ({ type: PICKUP_TYPES[a[0]] || PICKUP_TYPES[0], x: a[1], y0: a[2], y: a[2], age: a[3], taken: false }));
    bullets = s.bu.map(a => ({ x: a[0], y: a[1], vx: a[2], vy: a[3] }));
    if (s.bo) {
      const a = s.bo;
      boss = { phase: a[0], x: a[1], y: a[2], t: a[3], hp: a[4], maxHp: a[5], hpShown: a[4], shootT: a[6], fleeT: a[7], popped: !!a[8], kick: a[9], flash: a[10], interval: 1 };
    } else boss = null;
    if (s.m && (!msg || msg.text !== s.m[0])) msg = { text: s.m[0], t: s.m[1] };
  }

  // between two pictures (5 per second) everything keeps moving by the same rules as the real game
  function watchTick() {
    const slow = (W.slow || 0) > 0;
    timeScale += ((slow ? SLOW_SCALE : 1) - timeScale) * 0.1;
    const realDt = dt, k = slow ? SLOW_SCALE : 1;
    dt = realDt * k;
    const sec = dt / 60;
    tick++;

    for (const b of W.birds) {
      b.tvy = (b.tvy || 0) + GRAVITY * dt;
      b.ty = clamp(b.ty + b.tvy * dt, BIRD_R, PLAY_H - BIRD_R);
      b.y += (b.ty - b.y) * Math.min(1, 0.3 * realDt);
      b.vy = b.tvy;
      b.trail.push({ x: b.x, y: b.y });
      if (b.trail.length > 16) b.trail.shift();
      for (const p of b.trail) p.x -= 2.6 * dt;
    }
    for (const t of traps) updateTrap(t, sec);
    traps = traps.filter(t => !t.dead && !(t.type !== "laser" && t.warn <= 0 && ((t.type === "pendulum" ? t.ax : t.x) < -80 || t.y > PLAY_H + 60)));
    for (const p of pickups) { p.age += sec; p.x -= 2.3 * dt; p.y = p.y0 + Math.sin(p.age * 3) * 9; }
    for (const q of bullets) { q.x += q.vx * dt; q.y += q.vy * dt; }
    if (boss) {
      boss.t += sec;
      boss.shootT -= sec;
      boss.flash = Math.max(0, (boss.flash || 0) - sec);
      boss.kick = (boss.kick || 0) * Math.pow(0.85, dt);
      if (boss.phase === "fleeing") { boss.fleeT += sec; boss.x += (2 + boss.fleeT * 9) * dt; }
      else if (boss.phase === "enter") boss.x = Math.max(canvas.width - BOSS_R - 10, boss.x - 2.2 * dt);
      if (boss.phase !== "dying") boss.y = PLAY_H / 2 + Math.sin(boss.t * 1.4) * 120;
    }
    dt = realDt;
  }

  { // the game's own update() keeps scrolling the background and the particles; we add the movement of the watched game
    const _update = update;
    update = function () { _update(); if (state === "watch" && W.on) watchTick(); };
  }

  function stopWatch() {
    if (!W.on) return;
    const uid = W.uid;
    W.on = false; W.uid = null;
    clearInterval(W.beat);
    if (Social.user) rdb(`watching/${uid}/${meId()}`, "DELETE").catch(() => {});
    if (W.saved) { selected = W.saved.selected; try { setFace(W.saved.face); } catch {} }
    resetView();
    watchBar.classList.remove("show");
    state = "menu";
    menu.hidden = false;
    slowT = 0; timeScale = 1;
    try { renderBoard(); } catch {}
    pollLive();
  }
  watchBar.querySelector("button").onclick = stopWatch;
  document.addEventListener("keydown", e => { if (e.key === "Escape" && W.on) stopWatch(); });
  window.addEventListener("pagehide", () => {
    try {
      if (W.on && Social.user && Social.user.idToken)
        fetch(`${DB_URL}/watching/${W.uid}/${Social.user.uid}.json?auth=${Social.user.idToken}`, { method: "DELETE", keepalive: true });
    } catch {}
  });

  { // logging out stops everything
    const prev = $("outBtn").onclick;
    $("outBtn").onclick = () => { stopWatch(); LIVEF = {}; liveBar.hidden = true; ST.viewers = 0; showViewers(); prev(); };
  }

  window.FFSpectate = { startWatch, stopWatch, snapshot, state: W };
})();