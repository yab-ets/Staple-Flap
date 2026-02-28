/**
 * Staple-Flap — A Flappy Bird-style game starring a stapler.
 *
 * Architecture overview:
 *  - State machine: 'start' | 'playing' | 'gameover'
 *  - Main loop via requestAnimationFrame (fixed-timestep physics at 60 fps equivalent)
 *  - Entities: Stapler (player), PaperObstacle (top + bottom sheet pair)
 *  - Collision: AABB with a small inset margin to keep it fair
 *  - Difficulty: scroll speed and gap size ramp up by score milestones
 *  - Audio: procedural beeps via Web Audio API
 *  - Responsive: canvas fills the viewport at a fixed logical 480×640 ratio
 */

// ─── Canvas setup ────────────────────────────────────────────────────────────

const canvas = document.getElementById('gameCanvas');
const ctx    = canvas.getContext('2d');

// Logical (game-world) dimensions — physics always runs at these sizes.
const LOGICAL_W = 480;
const LOGICAL_H = 640;

// Scale canvas to fit the browser window while preserving aspect ratio.
function resizeCanvas() {
  const scaleX = window.innerWidth  / LOGICAL_W;
  const scaleY = window.innerHeight / LOGICAL_H;
  const scale  = Math.min(scaleX, scaleY) * 0.97; // 3% padding

  canvas.width  = LOGICAL_W;
  canvas.height = LOGICAL_H;
  canvas.style.width  = Math.floor(LOGICAL_W * scale) + 'px';
  canvas.style.height = Math.floor(LOGICAL_H * scale) + 'px';
}
resizeCanvas();
window.addEventListener('resize', resizeCanvas);

// ─── Web Audio ───────────────────────────────────────────────────────────────

let audioCtx = null;

function getAudioCtx() {
  if (!audioCtx) {
    try { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); }
    catch (_) { audioCtx = null; }
  }
  return audioCtx;
}

/**
 * Play a simple beep.
 * @param {number} freq   Frequency in Hz
 * @param {number} dur    Duration in seconds
 * @param {string} type   OscillatorNode type
 * @param {number} vol    Volume 0–1
 */
function beep(freq, dur, type = 'square', vol = 0.15) {
  const ac = getAudioCtx();
  if (!ac) return;
  try {
    const osc  = ac.createOscillator();
    const gain = ac.createGain();
    osc.connect(gain);
    gain.connect(ac.destination);
    osc.type      = type;
    osc.frequency.setValueAtTime(freq, ac.currentTime);
    gain.gain.setValueAtTime(vol, ac.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + dur);
    osc.start(ac.currentTime);
    osc.stop(ac.currentTime + dur);
  } catch (_) { /* silently ignore audio errors */ }
}

const SFX = {
  flap:  () => beep(440, 0.08, 'square', 0.12),
  score: () => beep(880, 0.12, 'sine',   0.18),
  die:   () => beep(110, 0.35, 'sawtooth', 0.2),
};

// ─── Constants ───────────────────────────────────────────────────────────────

const GRAVITY      = 1400;  // px/s² (logical units)
const FLAP_IMPULSE = -420;  // px/s — negative = up
const STAPLER_W    = 52;
const STAPLER_H    = 22;
const PAPER_W      = 70;    // width of each paper obstacle column

// Initial / difficulty values
const INIT_SPEED    = 160;  // px/s
const MAX_SPEED     = 340;
const INIT_GAP      = 155;  // gap between top and bottom sheet
const MIN_GAP       = 100;
const OBSTACLE_INTERVAL = 200; // horizontal px between obstacles (spawn trigger)

// Collision AABB inset — makes hitbox slightly smaller than sprite for fairness
const HITBOX_INSET = 6;

// ─── State machine ───────────────────────────────────────────────────────────

// Possible values: 'start', 'playing', 'gameover'
let gameState = 'start';

// ─── Game variables (reset on each new game) ─────────────────────────────────

let stapler;         // Stapler object
let obstacles;       // Array of PaperObstacle objects
let score;
let bestScore;
let scrollSpeed;     // Current horizontal scroll speed px/s
let gapSize;         // Current gap height px
let distanceSinceLastObstacle; // tracks when to spawn next obstacle
let lastTime;        // timestamp of previous frame (ms)
let debugMode = false;
let fpsDisplay = 0;
let fpsAccum = 0;
let fpsFrames = 0;

// ─── Stapler entity ──────────────────────────────────────────────────────────

function createStapler() {
  return {
    x: 100,
    y: LOGICAL_H / 2,
    vy: 0,       // vertical velocity px/s
    dead: false,
    // Rotation in radians — tilts forward when rising, down when falling
    angle: 0,
  };
}

/** Apply flap impulse to the stapler. */
function flapStapler() {
  if (gameState !== 'playing') return;
  stapler.vy = FLAP_IMPULSE;
  SFX.flap();
}

/** Update stapler physics for dt seconds. */
function updateStapler(dt) {
  stapler.vy    += GRAVITY * dt;
  stapler.y     += stapler.vy * dt;

  // Tilt: clamp angle between -25° (up) and +90° (nose-down)
  const targetAngle = Math.max(-0.44, Math.min(1.57, stapler.vy / 600));
  stapler.angle += (targetAngle - stapler.angle) * 0.25;

  // Hit ceiling
  if (stapler.y - STAPLER_H / 2 < 0) {
    stapler.y  = STAPLER_H / 2;
    stapler.vy = 0;
  }

  // Hit floor
  if (stapler.y + STAPLER_H / 2 > LOGICAL_H) {
    stapler.y  = LOGICAL_H - STAPLER_H / 2;
    stapler.vy = 0;
    killStapler();
  }
}

function killStapler() {
  if (stapler.dead) return;
  stapler.dead = true;
  SFX.die();
  gameState = 'gameover';
  if (score > bestScore) bestScore = score;
}

/**
 * Draw the stapler as a canvas shape.
 * The stapler faces right. It has a body (main chassis) + a small jaw.
 */
function drawStapler(x, y, angle) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);

  // Body — dark grey chassis
  const bW = STAPLER_W, bH = STAPLER_H;
  ctx.fillStyle = '#3a3a4a';
  roundRect(ctx, -bW / 2, -bH / 2, bW, bH, 5);
  ctx.fill();

  // Metal top plate highlight
  ctx.fillStyle = '#5a5a6e';
  roundRect(ctx, -bW / 2 + 2, -bH / 2 + 2, bW - 4, bH / 2 - 2, 3);
  ctx.fill();

  // Staple slot line
  ctx.strokeStyle = '#222';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(-bW / 2 + 6, 0);
  ctx.lineTo(bW / 2 - 6, 0);
  ctx.stroke();

  // Jaw (lower flap)
  ctx.fillStyle = '#2a2a38';
  roundRect(ctx, -bW / 2, bH / 4, bW, bH / 4, 3);
  ctx.fill();

  // Button (the top push knob)
  ctx.fillStyle = '#7a7a9a';
  ctx.beginPath();
  ctx.ellipse(bW / 2 - 12, -bH / 4, 8, 6, 0, 0, Math.PI * 2);
  ctx.fill();

  // Metallic sheen on button
  ctx.fillStyle = 'rgba(255,255,255,0.25)';
  ctx.beginPath();
  ctx.ellipse(bW / 2 - 14, -bH / 4 - 1, 4, 3, -0.3, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}

// ─── Paper Obstacle entity ───────────────────────────────────────────────────

/**
 * A pair of paper sheets (top + bottom) with a gap in the middle.
 * @param {number} x       Left edge x position
 * @param {number} gapY    Y center of the gap
 * @param {number} gap     Height of the gap
 */
function createObstacle(x, gapY, gap) {
  return {
    x,
    gapY,
    gap,
    passed: false,  // true once the stapler has cleared this obstacle
  };
}

function updateObstacles(dt) {
  for (const obs of obstacles) {
    obs.x -= scrollSpeed * dt;
  }

  // Remove off-screen obstacles
  while (obstacles.length > 0 && obstacles[0].x + PAPER_W < 0) {
    obstacles.shift();
  }

  // Spawn new obstacle when the last one has moved far enough
  distanceSinceLastObstacle += scrollSpeed * dt;
  if (distanceSinceLastObstacle >= OBSTACLE_INTERVAL + PAPER_W) {
    spawnObstacle();
    distanceSinceLastObstacle = 0;
  }

  // Check scoring: stapler has passed an obstacle
  for (const obs of obstacles) {
    if (!obs.passed && obs.x + PAPER_W < stapler.x - STAPLER_W / 2) {
      obs.passed = true;
      score++;
      SFX.score();
      applyDifficulty();
    }
  }
}

function spawnObstacle() {
  const margin = 80;  // minimum distance from top/bottom edge to gap center
  const gapY   = margin + Math.random() * (LOGICAL_H - margin * 2);
  obstacles.push(createObstacle(LOGICAL_W + 10, gapY, gapSize));
}

/**
 * Draw paper sheets for one obstacle.
 * Papers are drawn as white rectangles with ruled lines.
 */
function drawObstacle(obs) {
  const topH    = obs.gapY - obs.gap / 2;         // height of top sheet
  const botY    = obs.gapY + obs.gap / 2;          // top of bottom sheet
  const botH    = LOGICAL_H - botY;

  // ── Top sheet ──
  drawPaperSheet(obs.x, 0, PAPER_W, topH, true);

  // ── Bottom sheet ──
  drawPaperSheet(obs.x, botY, PAPER_W, botH, false);
}

/**
 * Draw a single paper sheet rectangle with subtle ruled lines.
 * @param {boolean} fromTop  true = sheet hangs from top; false = sheet rises from bottom
 */
function drawPaperSheet(x, y, w, h, fromTop) {
  if (h <= 0) return;

  // Paper body
  ctx.fillStyle = '#f0ece0';
  ctx.fillRect(x, y, w, h);

  // Subtle shadow edge facing the gap
  const grad = ctx.createLinearGradient(
    x, fromTop ? y + h - 20 : y,
    x, fromTop ? y + h      : y + 20
  );
  grad.addColorStop(0, 'rgba(0,0,0,0)');
  grad.addColorStop(1, 'rgba(0,0,0,0.15)');
  ctx.fillStyle = grad;
  ctx.fillRect(x, fromTop ? y + h - 20 : y, w, 20);

  // Ruled lines
  ctx.strokeStyle = 'rgba(100,120,200,0.25)';
  ctx.lineWidth   = 1;
  const lineSpacing = 10;
  const lineInset   = 6;
  const linesStart  = fromTop ? y : y + (lineSpacing - ((y) % lineSpacing));
  const linesEnd    = fromTop ? y + h : y + h;

  for (let ly = linesStart + lineSpacing; ly < linesEnd - 2; ly += lineSpacing) {
    ctx.beginPath();
    ctx.moveTo(x + lineInset, ly);
    ctx.lineTo(x + w - lineInset, ly);
    ctx.stroke();
  }

  // Left red margin line (only on left-facing sheet side)
  ctx.strokeStyle = 'rgba(220,80,80,0.35)';
  ctx.lineWidth   = 1.5;
  ctx.beginPath();
  ctx.moveTo(x + 12, y);
  ctx.lineTo(x + 12, y + h);
  ctx.stroke();

  // Border
  ctx.strokeStyle = '#c8c0a8';
  ctx.lineWidth   = 1;
  ctx.strokeRect(x, y, w, h);
}

// ─── Collision detection ─────────────────────────────────────────────────────

/**
 * AABB collision test between the stapler and a paper obstacle.
 * Uses a hitbox inset to keep it fair.
 */
function checkCollision() {
  const sx = stapler.x - STAPLER_W / 2 + HITBOX_INSET;
  const sy = stapler.y - STAPLER_H / 2 + HITBOX_INSET;
  const sw = STAPLER_W  - HITBOX_INSET * 2;
  const sh = STAPLER_H  - HITBOX_INSET * 2;

  for (const obs of obstacles) {
    const ox = obs.x;
    const ow = PAPER_W;

    // Horizontal overlap?
    if (sx + sw < ox || sx > ox + ow) continue;

    const topH = obs.gapY - obs.gap / 2;  // bottom of top sheet
    const botY = obs.gapY + obs.gap / 2;  // top of bottom sheet

    // Hit top sheet?
    if (sy < topH) { killStapler(); return; }
    // Hit bottom sheet?
    if (sy + sh > botY) { killStapler(); return; }
  }
}

// ─── Difficulty scaling ───────────────────────────────────────────────────────

/**
 * Ramp up speed and shrink gap at score milestones.
 * Called each time the player scores a point.
 */
function applyDifficulty() {
  // Every 5 points, increase speed by 12 px/s and shrink gap by 3 px
  if (score % 5 === 0) {
    scrollSpeed = Math.min(MAX_SPEED, scrollSpeed + 12);
    gapSize     = Math.max(MIN_GAP,   gapSize     -  3);
  }
}

// ─── Background drawing ──────────────────────────────────────────────────────

/** Draw a simple office-desk background with a desk surface and window. */
function drawBackground() {
  // Sky / wall gradient
  const skyGrad = ctx.createLinearGradient(0, 0, 0, LOGICAL_H * 0.65);
  skyGrad.addColorStop(0, '#dce8f5');
  skyGrad.addColorStop(1, '#eef4fb');
  ctx.fillStyle = skyGrad;
  ctx.fillRect(0, 0, LOGICAL_W, LOGICAL_H * 0.65);

  // Window frame
  ctx.fillStyle = '#c8daea';
  roundRect(ctx, 60, 30, 160, 110, 6);
  ctx.fill();
  ctx.strokeStyle = '#a0b8cc';
  ctx.lineWidth = 3;
  roundRect(ctx, 60, 30, 160, 110, 6);
  ctx.stroke();
  // Window panes
  ctx.strokeStyle = '#a0b8cc';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(140, 30); ctx.lineTo(140, 140); // vertical divider
  ctx.moveTo(60, 85);  ctx.lineTo(220, 85);  // horizontal divider
  ctx.stroke();

  // Distant clouds (static — decorative)
  drawCloud(280, 55, 0.9);
  drawCloud(350, 80, 0.6);

  // Desk surface
  const deskY = LOGICAL_H * 0.65;
  const deskGrad = ctx.createLinearGradient(0, deskY, 0, LOGICAL_H);
  deskGrad.addColorStop(0, '#d4a96a');
  deskGrad.addColorStop(1, '#b8895a');
  ctx.fillStyle = deskGrad;
  ctx.fillRect(0, deskY, LOGICAL_W, LOGICAL_H - deskY);

  // Desk edge highlight
  ctx.fillStyle = '#e0b87a';
  ctx.fillRect(0, deskY, LOGICAL_W, 6);

  // Desk grain lines
  ctx.strokeStyle = 'rgba(0,0,0,0.06)';
  ctx.lineWidth = 1;
  for (let lx = 0; lx < LOGICAL_W; lx += 40) {
    ctx.beginPath();
    ctx.moveTo(lx, deskY);
    ctx.lineTo(lx + 20, LOGICAL_H);
    ctx.stroke();
  }
}

function drawCloud(x, y, scale) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ctx.fillStyle = 'rgba(255,255,255,0.75)';
  ctx.beginPath();
  ctx.arc(0,   0,  22, 0, Math.PI * 2);
  ctx.arc(28, -5,  18, 0, Math.PI * 2);
  ctx.arc(-25, 2,  16, 0, Math.PI * 2);
  ctx.arc(50,  2,  14, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

// ─── HUD (score, etc.) ───────────────────────────────────────────────────────

function drawHUD() {
  // Score — top center
  ctx.fillStyle   = 'rgba(0,0,0,0.5)';
  ctx.font        = 'bold 36px Courier New, monospace';
  ctx.textAlign   = 'center';
  ctx.fillText(score, LOGICAL_W / 2, 50);

  ctx.fillStyle   = '#fff';
  ctx.font        = 'bold 34px Courier New, monospace';
  ctx.fillText(score, LOGICAL_W / 2 - 1, 49);
}

// ─── Debug overlay ───────────────────────────────────────────────────────────

function drawDebug() {
  if (!debugMode) return;

  const lines = [
    `FPS: ${fpsDisplay}`,
    `vy:  ${stapler ? stapler.vy.toFixed(1) : 'n/a'}`,
    `gap: ${gapSize}`,
    `spd: ${scrollSpeed.toFixed(1)}`,
    `obs: ${obstacles ? obstacles.length : 0}`,
    `state: ${gameState}`,
  ];

  ctx.save();
  ctx.fillStyle   = 'rgba(0,0,0,0.55)';
  ctx.fillRect(8, 8, 160, lines.length * 18 + 10);
  ctx.fillStyle   = '#0f0';
  ctx.font        = '13px Courier New, monospace';
  ctx.textAlign   = 'left';
  lines.forEach((line, i) => ctx.fillText(line, 14, 22 + i * 18));

  // Draw hitbox
  if (stapler) {
    ctx.strokeStyle = 'rgba(255,0,0,0.7)';
    ctx.lineWidth   = 1;
    ctx.strokeRect(
      stapler.x - STAPLER_W / 2 + HITBOX_INSET,
      stapler.y - STAPLER_H / 2 + HITBOX_INSET,
      STAPLER_W - HITBOX_INSET * 2,
      STAPLER_H - HITBOX_INSET * 2
    );
  }
  ctx.restore();
}

// ─── Screen overlays ─────────────────────────────────────────────────────────

function drawStartScreen() {
  // Semi-transparent overlay
  ctx.fillStyle = 'rgba(0,0,0,0.35)';
  ctx.fillRect(0, 0, LOGICAL_W, LOGICAL_H);

  // Title box
  ctx.fillStyle = 'rgba(255,255,255,0.92)';
  roundRect(ctx, LOGICAL_W / 2 - 145, 140, 290, 80, 12);
  ctx.fill();
  ctx.strokeStyle = '#bbb';
  ctx.lineWidth   = 2;
  roundRect(ctx, LOGICAL_W / 2 - 145, 140, 290, 80, 12);
  ctx.stroke();

  ctx.fillStyle  = '#2a2a3e';
  ctx.font       = 'bold 38px Courier New, monospace';
  ctx.textAlign  = 'center';
  ctx.fillText('STAPLE-FLAP', LOGICAL_W / 2, 188);

  // Subtitle
  ctx.fillStyle = '#555';
  ctx.font      = '14px Courier New, monospace';
  ctx.fillText('The stapler that defies gravity', LOGICAL_W / 2, 210);

  // Instruction card
  ctx.fillStyle = 'rgba(255,255,255,0.88)';
  roundRect(ctx, LOGICAL_W / 2 - 120, 260, 240, 110, 10);
  ctx.fill();

  ctx.fillStyle  = '#333';
  ctx.font       = 'bold 16px Courier New, monospace';
  ctx.fillText('HOW TO PLAY', LOGICAL_W / 2, 285);

  ctx.fillStyle = '#555';
  ctx.font      = '13px Courier New, monospace';
  ctx.fillText('SPACE / Click / Tap  — Flap', LOGICAL_W / 2, 310);
  ctx.fillText('R  — Restart', LOGICAL_W / 2, 330);
  ctx.fillText('D  — Toggle debug overlay', LOGICAL_W / 2, 350);

  // Pulsing "click to start" prompt
  const pulse = 0.7 + 0.3 * Math.sin(Date.now() / 400);
  ctx.fillStyle = `rgba(40,90,200,${pulse})`;
  ctx.font      = 'bold 18px Courier New, monospace';
  ctx.fillText('▶  Click or press SPACE to start', LOGICAL_W / 2, 420);

  // Best score
  if (bestScore > 0) {
    ctx.fillStyle = '#888';
    ctx.font      = '14px Courier New, monospace';
    ctx.fillText(`Best: ${bestScore}`, LOGICAL_W / 2, 460);
  }
}

function drawGameOverScreen() {
  ctx.fillStyle = 'rgba(0,0,0,0.45)';
  ctx.fillRect(0, 0, LOGICAL_W, LOGICAL_H);

  // Card
  ctx.fillStyle = 'rgba(255,255,255,0.93)';
  roundRect(ctx, LOGICAL_W / 2 - 130, 180, 260, 220, 14);
  ctx.fill();
  ctx.strokeStyle = '#ccc';
  ctx.lineWidth   = 2;
  roundRect(ctx, LOGICAL_W / 2 - 130, 180, 260, 220, 14);
  ctx.stroke();

  ctx.fillStyle  = '#c0392b';
  ctx.font       = 'bold 32px Courier New, monospace';
  ctx.textAlign  = 'center';
  ctx.fillText('JAMMED!', LOGICAL_W / 2, 225);

  ctx.fillStyle = '#555';
  ctx.font      = '14px Courier New, monospace';
  ctx.fillText('The stapler hit the paper.', LOGICAL_W / 2, 252);

  ctx.fillStyle = '#2a2a3e';
  ctx.font      = 'bold 48px Courier New, monospace';
  ctx.fillText(score, LOGICAL_W / 2, 310);

  ctx.fillStyle = '#777';
  ctx.font      = '14px Courier New, monospace';
  ctx.fillText('score', LOGICAL_W / 2, 330);

  if (score >= bestScore && score > 0) {
    ctx.fillStyle = '#e67e22';
    ctx.font      = 'bold 14px Courier New, monospace';
    ctx.fillText('✦ NEW BEST ✦', LOGICAL_W / 2, 355);
  } else if (bestScore > 0) {
    ctx.fillStyle = '#999';
    ctx.font      = '13px Courier New, monospace';
    ctx.fillText(`Best: ${bestScore}`, LOGICAL_W / 2, 355);
  }

  // Restart prompt (pulsing)
  const pulse = 0.7 + 0.3 * Math.sin(Date.now() / 400);
  ctx.fillStyle = `rgba(40,90,200,${pulse})`;
  ctx.font      = 'bold 16px Courier New, monospace';
  ctx.fillText('Press R or click to restart', LOGICAL_W / 2, 388);
}

// ─── Helper: rounded rect path ───────────────────────────────────────────────

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y,     x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x,     y + h, x,     y + h - r);
  ctx.lineTo(x,     y + r);
  ctx.quadraticCurveTo(x,     y,     x + r, y);
  ctx.closePath();
}

// ─── Game init / reset ────────────────────────────────────────────────────────

function initGame() {
  stapler     = createStapler();
  obstacles   = [];
  score       = 0;
  scrollSpeed = INIT_SPEED;
  gapSize     = INIT_GAP;
  distanceSinceLastObstacle = OBSTACLE_INTERVAL; // spawn first obstacle soon

  // Pre-spawn first obstacle a bit off-screen to the right
  spawnObstacle();
}

// ─── Input handling ──────────────────────────────────────────────────────────

function handleFlap() {
  if (gameState === 'start') {
    gameState = 'playing';
    // Resume AudioContext if suspended (browser autoplay policy)
    const ac = getAudioCtx();
    if (ac && ac.state === 'suspended') ac.resume();
    return;
  }
  if (gameState === 'playing') {
    flapStapler();
    return;
  }
  if (gameState === 'gameover') {
    restartGame();
  }
}

function restartGame() {
  initGame();
  gameState = 'playing';
}

// Keyboard
document.addEventListener('keydown', (e) => {
  if (e.code === 'Space') {
    e.preventDefault();
    handleFlap();
  }
  if (e.code === 'KeyR') {
    if (gameState === 'gameover' || gameState === 'start') restartGame();
    else restartGame(); // allow mid-game restart
  }
  if (e.code === 'KeyD') {
    debugMode = !debugMode;
  }
});

// Mouse click
canvas.addEventListener('mousedown', (e) => {
  e.preventDefault();
  handleFlap();
});

// Touch (mobile)
canvas.addEventListener('touchstart', (e) => {
  e.preventDefault();
  handleFlap();
}, { passive: false });

// ─── Main loop ────────────────────────────────────────────────────────────────

/**
 * The game loop runs via requestAnimationFrame.
 * dt (delta time in seconds) is capped at 100 ms to avoid spiral-of-death
 * on tab-switch / focus loss.
 */
function loop(timestamp) {
  requestAnimationFrame(loop);

  // Delta time
  if (!lastTime) lastTime = timestamp;
  let dt = (timestamp - lastTime) / 1000;
  lastTime = timestamp;
  dt = Math.min(dt, 0.1); // cap at 100 ms

  // FPS counter
  fpsAccum  += dt;
  fpsFrames += 1;
  if (fpsAccum >= 0.5) {
    fpsDisplay = Math.round(fpsFrames / fpsAccum);
    fpsAccum   = 0;
    fpsFrames  = 0;
  }

  // ── Update ──
  if (gameState === 'playing') {
    updateStapler(dt);
    updateObstacles(dt);
    checkCollision();
  }

  // ── Draw ──
  ctx.clearRect(0, 0, LOGICAL_W, LOGICAL_H);
  drawBackground();

  if (gameState !== 'start') {
    // Draw obstacles
    for (const obs of obstacles) drawObstacle(obs);
    // Draw stapler
    drawStapler(stapler.x, stapler.y, stapler.angle);
    // HUD
    drawHUD();
  }

  // Overlays
  if (gameState === 'start')    drawStartScreen();
  if (gameState === 'gameover') drawGameOverScreen();

  // Debug overlay (always on top)
  drawDebug();
}

// ─── Boot ─────────────────────────────────────────────────────────────────────

bestScore = 0;
initGame();
requestAnimationFrame(loop);
