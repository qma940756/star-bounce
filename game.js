"use strict";
/* STAR BOUNCE — original physics slingshot game.
   Hero: Pip, a star-tailed quokka. Targets: Mud Mites in block towers.
   Physics: Matter.js (free, MIT). Rendering: Canvas 2D. */

const { Engine, Bodies, Body, Composite, Events } = Matter;

const W = 960, H = 540;
const GROUND_Y = 500;
const ANCHOR = { x: 150, y: 408 };
const MAX_PULL = 95;
const HERO_R = 22;
const TOTAL_SHOTS = 3;

const canvas = document.getElementById("game");
const ctx = canvas.getContext("2d");
const $ = (id) => document.getElementById(id);

let engine, world;
let state = "home"; // home | ready | aiming | flying | settling | over
let hero = null;
let shotsLeft = TOTAL_SHOTS;
let score = 0;
let starsGot = 0;
let targets = [];
let blocks = [];
let starPickups = [];
let particles = [];
let dragPos = null;
let settleTimer = 0;
let launchedAt = 0;
let audioCtx = null;

const MAT = {
  glass: { hp: 12, color: "#bfeaff", edge: "#5db9e8", density: 0.0012, score: 100 },
  wood:  { hp: 30, color: "#d99a4e", edge: "#9c6420", density: 0.0018, score: 200 },
  stone: { hp: 70, color: "#9aa3b2", edge: "#5f6878", density: 0.0026, score: 300 }
};

function beep(freq, dur, type = "sine", vol = 0.12) {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.type = type; o.frequency.value = freq;
    g.gain.setValueAtTime(vol, audioCtx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + dur);
    o.connect(g).connect(audioCtx.destination);
    o.start(); o.stop(audioCtx.currentTime + dur);
  } catch (e) { /* audio optional */ }
}

function makeBlock(x, y, w, h, mat, angle = 0) {
  const b = Bodies.rectangle(x, y, w, h, {
    angle, density: MAT[mat].density, friction: 0.6, frictionStatic: 0.9, restitution: 0.05,
    label: "block"
  });
  b.plugin.mat = mat; b.plugin.hp = MAT[mat].hp; b.plugin.maxHp = MAT[mat].hp;
  b.plugin.w = w; b.plugin.h = h;
  blocks.push(b); Composite.add(world, b);
  return b;
}

function makeTarget(x, y) {
  const t = Bodies.circle(x, y, 20, {
    density: 0.0016, friction: 0.5, restitution: 0.2, label: "target"
  });
  t.plugin.hp = 22; t.plugin.maxHp = 22; t.plugin.blink = Math.random() * 200;
  targets.push(t); Composite.add(world, t);
  return t;
}

function makeStar(x, y) {
  const s = Bodies.circle(x, y, 15, { isSensor: true, isStatic: true, label: "star" });
  s.plugin.taken = false;
  starPickups.push(s); Composite.add(world, s);
}

function buildLevel() {
  // Tower A (wood + glass) around x=650
  makeBlock(620, GROUND_Y - 35, 16, 70, "wood");
  makeBlock(690, GROUND_Y - 35, 16, 70, "wood");
  makeBlock(655, GROUND_Y - 78, 110, 14, "wood");
  makeBlock(632, GROUND_Y - 112, 14, 54, "glass");
  makeBlock(678, GROUND_Y - 112, 14, 54, "glass");
  makeBlock(655, GROUND_Y - 146, 96, 12, "glass");
  makeTarget(655, GROUND_Y - 20);
  makeTarget(655, GROUND_Y - 172);

  // Tower B (stone base + wood top) around x=830
  makeBlock(795, GROUND_Y - 30, 18, 60, "stone");
  makeBlock(865, GROUND_Y - 30, 18, 60, "stone");
  makeBlock(830, GROUND_Y - 68, 116, 16, "stone");
  makeBlock(808, GROUND_Y - 100, 14, 48, "wood");
  makeBlock(852, GROUND_Y - 100, 14, 48, "wood");
  makeBlock(830, GROUND_Y - 131, 100, 14, "wood");
  makeTarget(830, GROUND_Y - 162);

  // Mid obstacle: glass bridge on stone posts
  makeBlock(470, GROUND_Y - 25, 16, 50, "stone");
  makeBlock(540, GROUND_Y - 25, 16, 50, "stone");
  makeBlock(505, GROUND_Y - 57, 110, 12, "glass");

  // Ramp block
  makeBlock(330, GROUND_Y - 12, 90, 14, "wood", -0.22);

  makeStar(505, GROUND_Y - 95);
  makeStar(655, GROUND_Y - 210);
  makeStar(880, GROUND_Y - 210);
}

function spawnHero() {
  hero = Bodies.circle(ANCHOR.x, ANCHOR.y, HERO_R, {
    density: 0.004, friction: 0.4, frictionAir: 0.008, restitution: 0.35, label: "hero"
  });
  Body.setStatic(hero, true);
  Composite.add(world, hero);
  state = "ready";
  updateHUD();
}

function resetGame() {
  if (engine) { Events.off(engine); Engine.clear(engine); }
  engine = Engine.create();
  engine.gravity.y = 1.05;
  world = engine.world;
  blocks = []; targets = []; starPickups = []; particles = [];
  score = 0; starsGot = 0; shotsLeft = TOTAL_SHOTS; settleTimer = 0; dragPos = null;

  const ground = Bodies.rectangle(W / 2, GROUND_Y + 25, W * 2, 50, { isStatic: true, friction: 0.9, label: "ground" });
  const wallL = Bodies.rectangle(-25, H / 2, 50, H * 2, { isStatic: true, label: "wall" });
  const wallR = Bodies.rectangle(W + 25, H / 2, 50, H * 2, { isStatic: true, label: "wall" });
  Composite.add(world, [ground, wallL, wallR]);

  buildLevel();
  spawnHero();

  Events.on(engine, "collisionStart", (ev) => {
    for (const pair of ev.pairs) {
      const a = pair.bodyA, b = pair.bodyB;
      const relSpeed = Math.hypot(a.velocity.x - b.velocity.x, a.velocity.y - b.velocity.y);
      const invSum = a.inverseMass + b.inverseMass;
      const effMass = invSum > 0 ? 1 / invSum : 0;
      const impact = relSpeed * effMass * 1.6;
      damage(a, impact, b); damage(b, impact, a);
      if ((a.label === "star" || b.label === "star") && (a.label === "hero" || b.label === "hero")) {
        const s = a.label === "star" ? a : b;
        if (!s.plugin.taken) {
          s.plugin.taken = true; starsGot++; score += 500;
          burst(s.position.x, s.position.y, "#ffd94d", 14);
          beep(880, 0.12); setTimeout(() => beep(1320, 0.12), 70);
          Composite.remove(world, s);
          updateHUD();
        }
      }
    }
  });
  updateHUD();
}

function damage(body, impact, other) {
  if (!body.plugin || body.plugin.hp === undefined) return;
  if (body.label === "hero") return;
  let dmg = impact;
  if (other && other.label === "hero") dmg *= 1.5;
  if (!isFinite(dmg) || dmg < 3) return;
  body.plugin.hp -= dmg;
  if (body.plugin.hp <= 0) {
    const p = body.position;
    if (body.label === "target") {
      score += 1000; burst(p.x, p.y, "#8a5a2b", 18); beep(300, 0.15, "square", 0.08);
      targets = targets.filter((t) => t !== body);
    } else {
      score += MAT[body.plugin.mat].score;
      burst(p.x, p.y, MAT[body.plugin.mat].color, 10); beep(500, 0.08, "triangle", 0.07);
      blocks = blocks.filter((t) => t !== body);
    }
    Composite.remove(world, body);
    updateHUD();
    checkWin();
  }
}

function burst(x, y, color, n) {
  for (let i = 0; i < n; i++) {
    particles.push({
      x, y, vx: (Math.random() - 0.5) * 7, vy: -Math.random() * 6 - 1,
      life: 34 + Math.random() * 18, color, r: 2 + Math.random() * 3.5
    });
  }
}

function checkWin() {
  if (targets.length === 0 && state !== "over") endGame(true);
}

function endGame(won) {
  state = "over";
  const rating = won ? Math.max(1, starsGot + (shotsLeft > 0 ? 1 : 0)) : 0;
  const starStr = won ? "★".repeat(Math.min(3, rating)) + "☆".repeat(3 - Math.min(3, rating)) : "☆☆☆";
  $("endTitle").textContent = won ? "You Win!" : "Try Again!";
  $("endStars").textContent = starStr;
  $("endText").textContent = won
    ? `All Mud Mites toppled! Final score: ${score}`
    : `The Mud Mites are still standing. Score: ${score}`;
  $("end").classList.remove("hidden");
  if (won) { beep(660, 0.15); setTimeout(() => beep(880, 0.15), 120); setTimeout(() => beep(1100, 0.25), 240); }
  else beep(220, 0.3, "sawtooth", 0.06);
}

function updateHUD() {
  $("score").textContent = `Score: ${score}`;
  $("stars").textContent = "★".repeat(starsGot) + "☆".repeat(3 - starsGot);
  $("shots").textContent = "Pips: " + "●".repeat(Math.max(0, shotsLeft)) + "○".repeat(TOTAL_SHOTS - Math.max(0, shotsLeft));
}

function canvasPos(evt) {
  const r = canvas.getBoundingClientRect();
  const cx = (evt.touches ? evt.touches[0].clientX : evt.clientX);
  const cy = (evt.touches ? evt.touches[0].clientY : evt.clientY);
  return { x: (cx - r.left) * W / r.width, y: (cy - r.top) * H / r.height };
}

function pullVector() {
  if (!dragPos) return { x: 0, y: 0 };
  let dx = dragPos.x - ANCHOR.x, dy = dragPos.y - ANCHOR.y;
  const len = Math.hypot(dx, dy);
  if (len > MAX_PULL) { dx *= MAX_PULL / len; dy *= MAX_PULL / len; }
  return { x: dx, y: dy };
}

canvas.addEventListener("pointerdown", (e) => {
  if (state !== "ready" || !hero) return;
  const p = canvasPos(e);
  if (Math.hypot(p.x - ANCHOR.x, p.y - ANCHOR.y) < 90) {
    state = "aiming"; dragPos = p;
    canvas.setPointerCapture(e.pointerId);
  }
});
canvas.addEventListener("pointermove", (e) => {
  if (state !== "aiming") return;
  dragPos = canvasPos(e);
});
canvas.addEventListener("pointerup", () => {
  if (state !== "aiming" || !hero) return;
  const pull = pullVector();
  const power = Math.hypot(pull.x, pull.y);
  dragPos = null;
  if (power < 12) { state = "ready"; return; }
  Body.setStatic(hero, false);
  Body.setPosition(hero, { x: ANCHOR.x + pull.x, y: ANCHOR.y + pull.y });
  Body.setVelocity(hero, { x: -pull.x * 0.24, y: -pull.y * 0.24 });
  Body.setAngularVelocity(hero, 0.12);
  shotsLeft--; state = "flying"; settleTimer = 0; launchedAt = performance.now();
  beep(520, 0.1, "triangle", 0.09);
  updateHUD();
});
canvas.addEventListener("pointercancel", () => { if (state === "aiming") { state = "ready"; dragPos = null; } });

function stepLogic(dtMs) {
  if (state === "flying") {
    const bodies = [...blocks, ...targets, hero].filter(Boolean);
    const maxSpeed = Math.max(...bodies.map((b) => b.speed));
    const heroGone = !hero || hero.position.x > W + 60 || hero.position.y > H + 60;
    if ((maxSpeed < 0.45 && performance.now() - launchedAt > 900) || heroGone) {
      settleTimer += dtMs;
      if (settleTimer > 700) {
        if (targets.length === 0) { endGame(true); return; }
        if (shotsLeft > 0) {
          if (hero) Composite.remove(world, hero);
          spawnHero();
        } else {
          endGame(false);
        }
      }
    } else settleTimer = 0;
  }
  // Targets that fall off / roll far get squashed by fall height
  for (const t of [...targets]) {
    if (t.position.y > H + 40) damage(t, 999, null);
  }
}

/* ---------- Drawing ---------- */
function drawBackground() {
  const sky = ctx.createLinearGradient(0, 0, 0, H);
  sky.addColorStop(0, "#7ec8ff"); sky.addColorStop(0.65, "#bfeaff"); sky.addColorStop(1, "#e8fbff");
  ctx.fillStyle = sky; ctx.fillRect(0, 0, W, H);
  // sun + clouds
  ctx.fillStyle = "#ffd94d"; ctx.beginPath(); ctx.arc(860, 70, 34, 0, 7); ctx.fill();
  ctx.fillStyle = "rgba(255,255,255,.9)";
  for (const [x, y, s] of [[140, 70, 1], [420, 50, 0.8], [660, 90, 1.1]]) {
    ctx.beginPath();
    ctx.arc(x, y, 26 * s, 0, 7); ctx.arc(x + 28 * s, y + 4 * s, 20 * s, 0, 7); ctx.arc(x - 28 * s, y + 5 * s, 18 * s, 0, 7);
    ctx.fill();
  }
  // hills
  ctx.fillStyle = "#8ed081";
  ctx.beginPath(); ctx.ellipse(180, GROUND_Y + 30, 320, 90, 0, Math.PI, 0); ctx.fill();
  ctx.beginPath(); ctx.ellipse(760, GROUND_Y + 40, 380, 110, 0, Math.PI, 0); ctx.fill();
  // ground
  ctx.fillStyle = "#57a64b"; ctx.fillRect(0, GROUND_Y, W, H - GROUND_Y);
  ctx.fillStyle = "#3f7d36"; ctx.fillRect(0, GROUND_Y, W, 8);
}

function drawSlingshot() {
  ctx.strokeStyle = "#7a4a1f"; ctx.lineWidth = 9; ctx.lineCap = "round";
  ctx.beginPath(); ctx.moveTo(ANCHOR.x, GROUND_Y); ctx.lineTo(ANCHOR.x, ANCHOR.y + 16); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(ANCHOR.x, ANCHOR.y + 18); ctx.lineTo(ANCHOR.x - 16, ANCHOR.y - 6); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(ANCHOR.x, ANCHOR.y + 18); ctx.lineTo(ANCHOR.x + 16, ANCHOR.y - 6); ctx.stroke();
}

function drawBands() {
  if (!hero || (state !== "ready" && state !== "aiming")) return;
  const p = state === "aiming" ? { x: ANCHOR.x + pullVector().x, y: ANCHOR.y + pullVector().y } : ANCHOR;
  ctx.strokeStyle = "#c0392b"; ctx.lineWidth = 5;
  ctx.beginPath(); ctx.moveTo(ANCHOR.x - 16, ANCHOR.y - 6); ctx.lineTo(p.x, p.y); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(ANCHOR.x + 16, ANCHOR.y - 6); ctx.lineTo(p.x, p.y); ctx.stroke();
}

function drawTrajectory() {
  if (state !== "aiming") return;
  const pull = pullVector();
  let x = ANCHOR.x + pull.x, y = ANCHOR.y + pull.y;
  let vx = -pull.x * 0.24, vy = -pull.y * 0.24;
  ctx.fillStyle = "rgba(255,255,255,.85)";
  for (let i = 0; i < 22; i++) {
    vy += 0.55; x += vx; y += vy;
    if (y > GROUND_Y) break;
    if (i % 2 === 0) { ctx.beginPath(); ctx.arc(x, y, 3.4, 0, 7); ctx.fill(); }
  }
}

function drawPip(x, y, angle) {
  ctx.save(); ctx.translate(x, y); ctx.rotate(angle);
  // star tail
  ctx.fillStyle = "#ffd94d";
  starPath(-HERO_R - 4, 6, 9, 4.2); ctx.fill();
  // ears
  ctx.fillStyle = "#2ea8a0";
  ctx.beginPath(); ctx.ellipse(-12, -16, 8, 12, -0.4, 0, 7); ctx.fill();
  ctx.beginPath(); ctx.ellipse(12, -16, 8, 12, 0.4, 0, 7); ctx.fill();
  ctx.fillStyle = "#ffd9e8";
  ctx.beginPath(); ctx.ellipse(-12, -15, 4, 7, -0.4, 0, 7); ctx.fill();
  ctx.beginPath(); ctx.ellipse(12, -15, 4, 7, 0.4, 0, 7); ctx.fill();
  // body
  const g = ctx.createRadialGradient(-6, -8, 4, 0, 0, HERO_R + 4);
  g.addColorStop(0, "#8ff2e4"); g.addColorStop(1, "#2ea8a0");
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, HERO_R, 0, 7); ctx.fill();
  ctx.strokeStyle = "#1c6f6a"; ctx.lineWidth = 2.5; ctx.stroke();
  // belly
  ctx.fillStyle = "#eafffb"; ctx.beginPath(); ctx.ellipse(0, 9, 11, 8, 0, 0, 7); ctx.fill();
  // star antenna
  ctx.strokeStyle = "#1c6f6a"; ctx.lineWidth = 2.5;
  ctx.beginPath(); ctx.moveTo(0, -HERO_R + 2); ctx.quadraticCurveTo(3, -HERO_R - 8, 7, -HERO_R - 10); ctx.stroke();
  ctx.fillStyle = "#ffd94d"; starPath(8, -HERO_R - 12, 7, 3.2); ctx.fill();
  // face
  ctx.fillStyle = "#14323a";
  ctx.beginPath(); ctx.arc(-7, -3, 2.6, 0, 7); ctx.fill();
  ctx.beginPath(); ctx.arc(7, -3, 2.6, 0, 7); ctx.fill();
  ctx.strokeStyle = "#14323a"; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.arc(0, 2, 6, 0.15 * Math.PI, 0.85 * Math.PI); ctx.stroke();
  ctx.fillStyle = "rgba(255,120,150,.55)";
  ctx.beginPath(); ctx.arc(-13, 3, 3.4, 0, 7); ctx.fill();
  ctx.beginPath(); ctx.arc(13, 3, 3.4, 0, 7); ctx.fill();
  ctx.restore();
}

function starPath(x, y, r, inner) {
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const rad = i % 2 === 0 ? r : inner;
    const a = -Math.PI / 2 + i * Math.PI / 5;
    const px = x + Math.cos(a) * rad, py = y + Math.sin(a) * rad;
    i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py);
  }
  ctx.closePath();
}

function drawTarget(t) {
  const { x, y } = t.position;
  ctx.save(); ctx.translate(x, y); ctx.rotate(t.angle);
  ctx.fillStyle = "#8a5a2b"; ctx.beginPath(); ctx.arc(0, 0, 20, 0, 7); ctx.fill();
  ctx.strokeStyle = "#5e3c17"; ctx.lineWidth = 2.5; ctx.stroke();
  ctx.fillStyle = "#a8743c"; ctx.beginPath(); ctx.arc(-6, -7, 5, 0, 7); ctx.fill();
  ctx.beginPath(); ctx.arc(7, 4, 4, 0, 7); ctx.fill();
  // grumpy eyes
  const blink = (performance.now() / 90 + t.plugin.blink) % 40 < 2;
  ctx.fillStyle = "#fff";
  ctx.beginPath(); ctx.arc(-7, -3, 5, 0, 7); ctx.fill();
  ctx.beginPath(); ctx.arc(7, -3, 5, 0, 7); ctx.fill();
  ctx.fillStyle = "#222";
  if (!blink) { ctx.beginPath(); ctx.arc(-7, -3, 2.2, 0, 7); ctx.fill(); ctx.beginPath(); ctx.arc(7, -3, 2.2, 0, 7); ctx.fill(); }
  ctx.strokeStyle = "#222"; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(-11, -10); ctx.lineTo(-3, -7); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(11, -10); ctx.lineTo(3, -7); ctx.stroke();
  ctx.beginPath(); ctx.arc(0, 10, 6, 1.15 * Math.PI, 1.85 * Math.PI); ctx.stroke();
  ctx.restore();
}

function drawBlock(b) {
  const { x, y } = b.position, m = MAT[b.plugin.mat];
  ctx.save(); ctx.translate(x, y); ctx.rotate(b.angle);
  ctx.fillStyle = m.color; ctx.strokeStyle = m.edge; ctx.lineWidth = 2.5;
  const w = b.plugin.w, h = b.plugin.h;
  ctx.beginPath(); ctx.roundRect(-w / 2, -h / 2, w, h, 3); ctx.fill(); ctx.stroke();
  if (b.plugin.mat === "wood") {
    ctx.strokeStyle = "rgba(120,72,20,.5)"; ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.moveTo(-w / 2 + 4, 0); ctx.lineTo(w / 2 - 4, 0); ctx.stroke();
  }
  if (b.plugin.mat === "glass") {
    ctx.strokeStyle = "rgba(255,255,255,.8)";
    ctx.beginPath(); ctx.moveTo(-w / 2 + 5, h / 2 - 4); ctx.lineTo(-w / 2 + 14, -h / 2 + 4); ctx.stroke();
  }
  // cracks when damaged
  const frac = b.plugin.hp / b.plugin.maxHp;
  if (frac < 0.6) {
    ctx.strokeStyle = "rgba(40,30,20,.65)"; ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(-w / 4, -h / 2 + 2); ctx.lineTo(0, 0); ctx.lineTo(w / 5, h / 2 - 2);
    if (frac < 0.35) { ctx.moveTo(w / 3, -h / 2 + 2); ctx.lineTo(w / 6, 0); }
    ctx.stroke();
  }
  ctx.restore();
}

function draw() {
  drawBackground();
  drawSlingshot();
  drawTrajectory();
  for (const s of starPickups) {
    if (s.plugin.taken) continue;
    const bob = Math.sin(performance.now() / 300 + s.position.x) * 3;
    ctx.fillStyle = "#ffd94d"; ctx.strokeStyle = "#d98a00"; ctx.lineWidth = 2;
    starPath(s.position.x, s.position.y + bob, 15, 6.5); ctx.fill(); ctx.stroke();
  }
  for (const b of blocks) drawBlock(b);
  for (const t of targets) drawTarget(t);
  drawBands();
  if (hero) {
    if (state === "aiming") { const p = pullVector(); drawPip(ANCHOR.x + p.x, ANCHOR.y + p.y, 0); }
    else if (state === "ready") drawPip(ANCHOR.x, ANCHOR.y, 0);
    else drawPip(hero.position.x, hero.position.y, hero.angle);
  }
  for (const p of particles) {
    ctx.globalAlpha = Math.max(0, p.life / 40);
    ctx.fillStyle = p.color; ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 7); ctx.fill();
  }
  ctx.globalAlpha = 1;
  if (state === "ready") {
    ctx.fillStyle = "rgba(16,23,54,.75)";
    ctx.font = "bold 20px Trebuchet MS, sans-serif"; ctx.textAlign = "center";
    ctx.fillText("Drag Pip back and release!", ANCHOR.x + 60, ANCHOR.y - 70);
  }
}

let lastT = performance.now();
function loop(now) {
  const dt = Math.min(33, now - lastT); lastT = now;
  if (engine && state !== "home" && state !== "over") {
    Engine.update(engine, 1000 / 60);
    stepLogic(dt);
  }
  for (const p of particles) { p.x += p.vx; p.y += p.vy; p.vy += 0.25; p.life--; }
  particles = particles.filter((p) => p.life > 0);
  if (engine) draw(); else drawBackground();
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);

/* ---------- UI ---------- */
function startGame() {
  $("home").classList.add("hidden");
  $("end").classList.add("hidden");
  $("hud").classList.remove("hidden");
  resetGame();
}
$("playBtn").addEventListener("click", startGame);
$("againBtn").addEventListener("click", startGame);
$("restartBtn").addEventListener("click", startGame);
$("howBtn").addEventListener("click", () => $("howText").classList.toggle("hidden"));
function goHome() {
  state = "home";
  $("end").classList.add("hidden");
  $("hud").classList.add("hidden");
  $("home").classList.remove("hidden");
}
$("menuBtn").addEventListener("click", goHome);
$("homeBtn").addEventListener("click", goHome);
