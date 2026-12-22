/* ════════════════════════════════════════════════════════════════════
   ROOTRUN — game core.
   World constants + LEVELS live in js/levels.js (plain globals).
   Performance notes:
   • Every obstacle is registered once in `ent` when a level loads.
   • The 60 fps loop never calls querySelector/querySelectorAll and never
     re-parses style strings — it only writes what changed.
   • Obstacles remain real DOM elements with data-* attributes on purpose:
     that is what the hacking lessons are about.
   ════════════════════════════════════════════════════════════════════ */
(function () {
  "use strict";

  /* ── physics & player constants ──
     Jump was floaty (~43 frames airborne). Gravity + jump power raised
     together so jump height is unchanged but ascent/descent are ~18% faster.
     Run speed nudged 4 -> 4.4 so horizontal air distance is preserved —
     verified level-by-level that no clearable jump changed. */
  const GRAVITY = 0.9;
  const PLAYER_W = 28, PLAYER_H = 42;

  function freshState() {
    const s = {
      speed: 4.4, jumpPower: 18, size: 1, health: 100, coins: 0,
      invincible: false, gravity: 1, fly: false, ghost: false, godDoor: false,
    };
    // gameState.level = 21 jumps straight to that level (1-based).
    Object.defineProperty(s, "level", {
      enumerable: true,
      get() { return currentLevelIndex + 1; },
      set(v) {
        const n = parseInt(v, 10);
        if (isNaN(n)) return;
        jumpToLevel(Math.max(1, Math.min(LEVELS.length, n)));
      },
    });
    return s;
  }
  window.gameState = freshState();

  /* ── saved progress (localStorage) ──
     Keeps cleared levels, unlocked cheats, bought hints, best times,
     achievements, the destroyed "?" target, and the sound setting. */
  const STORAGE_KEY = "rootrun.progress.v1";
  function loadProgress() {
    let p = {};
    try { p = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}") || {}; } catch (_) { p = {}; }
    return {
      cleared: Array.isArray(p.cleared) ? p.cleared : [],
      cheats: Array.isArray(p.cheats) ? p.cheats : [],
      hints: p.hints && typeof p.hints === "object" ? p.hints : {},
      best: p.best && typeof p.best === "object" ? p.best : {},
      achievements: Array.isArray(p.achievements) ? p.achievements : [],
      targetDestroyed: !!p.targetDestroyed,
      sound: p.sound !== false,
    };
  }
  let progress = loadProgress();
  function saveProgress() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(progress)); } catch (_) {}
  }

  const ACHIEVEMENTS = [
    { id: "boot", name: "Boot Sequence", desc: "Complete level 1." },
    { id: "hint", name: "Curious Mind", desc: "Buy a hint." },
    { id: "hacker", name: "Script Kiddie", desc: "Activate any cheat code." },
    { id: "dom", name: "Page Editor", desc: "Edit an obstacle value in the page." },
    { id: "sniper", name: "Target Practice", desc: "Destroy the floating ? target." },
    { id: "commando", name: "Cheat Master", desc: "Use 6 different cheat codes." },
    { id: "speed", name: "Speedrunner", desc: "Clear a level in under 10 seconds." },
    { id: "world3", name: "Gate Crasher", desc: "Reach world 3." },
    { id: "world7", name: "Night Shift", desc: "Reach world 7." },
    { id: "clear", name: "All Clear", desc: "Finish every level." },
  ];
  function hasAchievement(id) { return progress.achievements.indexOf(id) !== -1; }
  function unlockAchievement(id) {
    if (hasAchievement(id)) return;
    const a = ACHIEVEMENTS.find(x => x.id === id);
    if (!a) return;
    progress.achievements.push(id);
    saveProgress();
    showToast("🏆 Achievement unlocked: " + a.name, "ach");
    sfx("achieve");
    renderAchievements();
  }
  function resetProgress() {
    try { localStorage.removeItem(STORAGE_KEY); } catch (_) {}
    progress = loadProgress();
    hintsUnlocked = {};
    activeCheats.clear();
    targetDestroyed = false;
    updateManualBtn();
    if (manualBackdrop) manualBackdrop.classList.remove("show");
    saveProgress();
  }

  /* ── tiny Web Audio sound effects (no files needed) ── */
  let audioCtx = null;
  function ensureAudio() {
    if (!progress.sound) return null;
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      try { audioCtx = new AC(); } catch (_) { return null; }
    }
    if (audioCtx.state === "suspended") audioCtx.resume();
    return audioCtx;
  }
  function tone(freq, start, dur, type, vol) {
    const ctx = audioCtx; if (!ctx) return;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type || "square"; o.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, ctx.currentTime + start);
    g.gain.exponentialRampToValueAtTime(vol || 0.08, ctx.currentTime + start + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + start + dur);
    o.connect(g); g.connect(ctx.destination);
    o.start(ctx.currentTime + start); o.stop(ctx.currentTime + start + dur + 0.03);
  }
  function sfx(kind) {
    if (!progress.sound) return;
    const ctx = ensureAudio(); if (!ctx) return;
    switch (kind) {
      case "coin": tone(988, 0, .07, "square", .06); tone(1319, .06, .12, "square", .06); break;
      case "jump": tone(392, 0, .08, "square", .05); tone(587, .05, .1, "square", .05); break;
      case "hit": tone(220, 0, .08, "square", .07); break;
      case "target": tone(330, 0, .07, "square", .08); tone(440, .06, .07, "square", .08); tone(660, .12, .16, "square", .08); break;
      case "cheat": [523, 659, 784, 1047].forEach((f, i) => tone(f, i * .06, .12, "square", .07)); break;
      case "hint": tone(660, 0, .09, "triangle", .08); tone(880, .07, .14, "triangle", .08); break;
      case "goal": tone(523, 0, .1, "square", .06); tone(784, .08, .16, "square", .06); break;
      case "damage": tone(160, 0, .18, "sawtooth", .08); tone(90, .08, .2, "sawtooth", .08); break;
      case "ui": tone(600, 0, .04, "square", .04); break;
      case "achieve": [784, 988, 1319].forEach((f, i) => tone(f, i * .08, .16, "triangle", .09)); break;
      case "story": [262, 330, 392].forEach((f, i) => tone(f, i * .1, .22, "triangle", .07)); break;
      case "lose": tone(330, 0, .16, "sawtooth", .07); tone(262, .14, .18, "sawtooth", .07); tone(165, .3, .32, "sawtooth", .08); break;
      case "win": [523, 659, 784, 1047, 1319].forEach((f, i) => tone(f, i * .1, .2, "square", .07)); break;
    }
  }

  /* ── live state ── */
  let currentLevelIndex = 0;
  let lvl = null;                       // LEVELS[currentLevelIndex]
  let ent = null;                       // per-level entity cache (rebuilt on load)
  let px = 40, py = GROUND_Y - PLAYER_H, vx = 0, vy = 0, onGround = true;
  let keys = {};
  let collectedThisLevel = [];
  let running = true;
  let hurtCooldown = 0;
  let facing = 1;
  let playerCtx = null;
  let playerEl = null;
  let spriteDrawn = "";                 // last sprite key drawn ("pose|dir")
  let pX = null, pY = null, pS = null;  // last-written player style values
  const MANUAL_LEVEL_INDEX = 2; // Level 3 (W1-3)
  const TARGET = { x: 430, y: 46, w: 46, h: 46, hp: 3 }; // floating "?" target
  let targetEl = null;
  let targetHp = TARGET.hp;
  let targetBroken = false;
  let targetDestroyed = !!progress.targetDestroyed; // unlocked by destroying Level 3 "?" box; resets on death
  let levelStartTime = 0;
  const storySeen = new Set();
  const fallingTimers = new Map();      // entity -> timeout id

  /* ── static UI refs (resolved once) ── */
  const stage = document.getElementById("stage");
  const stageFrame = document.getElementById("stage-frame");
  const hintbar = document.getElementById("hintbar");
  const hintText = document.getElementById("hintText");
  const hintCheat = document.getElementById("hintCheat");
  const hintCost = document.getElementById("hintCost");
  const hintBtn = document.getElementById("hintBtn");
  const levelStrip = document.getElementById("levelStrip");
  const loseOverlay = document.getElementById("loseOverlay");
  const loseReason = document.getElementById("loseReason");
  const winOverlay = document.getElementById("winOverlay");
  const hud = {
    speed: document.getElementById("rSpeed"),
    jump: document.getElementById("rJump"),
    size: document.getElementById("rSize"),
    coins: document.getElementById("rCoins"),
    health: document.getElementById("rHealth"),
    bar: document.getElementById("healthBar"),
  };
  let lastHud = { speed: "", jump: "", size: "", coins: "", health: "" };
  const achList = document.getElementById("achList");
  const achSummary = document.getElementById("achSummary");
  const achBackdrop = document.getElementById("achBackdrop");
  const manualBtn = document.getElementById("openManual");
  const manualBackdrop = document.getElementById("manualBackdrop");
  const soundBtn = document.getElementById("soundBtn");
  const progressBar = document.getElementById("progressBar");
  const progressText = document.getElementById("progressText");

  /* ═══════════ progress + achievements UI ═══════════ */
  function updateProgressUI() {
    const total = LEVELS.length;
    const done = progress.cleared.length;
    const pct = total ? Math.round((done / total) * 100) : 0;
    if (progressBar) progressBar.style.width = pct + "%";
    if (progressText) progressText.textContent = done + " / " + total + " levels";
  }
  function renderAchievements() {
    if (!achList) return;
    achList.innerHTML = "";
    ACHIEVEMENTS.forEach(a => {
      const li = document.createElement("li");
      const unlocked = hasAchievement(a.id);
      li.className = "ach-item" + (unlocked ? " unlocked" : "");
      const name = document.createElement("b");
      name.textContent = (unlocked ? "🏆 " : "🔒 ") + a.name;
      const desc = document.createElement("span");
      desc.textContent = a.desc;
      li.appendChild(name);
      li.appendChild(desc);
      achList.appendChild(li);
    });
    if (achSummary) achSummary.textContent = progress.achievements.length + " / " + ACHIEVEMENTS.length + " unlocked";
  }
  function updateSoundBtn() {
    if (soundBtn) soundBtn.textContent = progress.sound ? "🔊 Sound: ON" : "🔇 Sound: OFF";
  }
  function updateManualBtn(animate) {
    if (!manualBtn) return;
    const unlocked = targetDestroyed;
    manualBtn.disabled = !unlocked;
    manualBtn.setAttribute("aria-disabled", String(!unlocked));
    manualBtn.textContent = unlocked ? "[ ? ] Manual" : "[LOCK] Manual";
    manualBtn.title = unlocked
      ? "Open the Field Manual (stays unlocked until you die)"
      : "Destroy the ? box on Level 3 to unlock";
    if (animate && unlocked) {
      manualBtn.classList.remove("just-unlocked");
      void manualBtn.offsetWidth;
      manualBtn.classList.add("just-unlocked");
      setTimeout(() => manualBtn.classList.remove("just-unlocked"), 600);
    }
  }

  /* ═══════════ hint purchase system ═══════════
     Every bought hint also shows one useful cheat code for the level. */
  function renderHint() {
    const l = LEVELS[currentLevelIndex];
    hintText.textContent = l.hint;
    if (l.cheatTip) {
      hintCheat.hidden = false;
      hintCheat.textContent = "⚡ Cheat: " + l.cheatTip;
    } else {
      hintCheat.hidden = true;
      hintCheat.textContent = "";
    }
    hintCost.textContent = "";
    hintBtn.disabled = true;
    hintBtn.textContent = "Unlocked ✓";
  }

  hintBtn.addEventListener("click", function () {
    if (hintRevealed) return;
    const l = LEVELS[currentLevelIndex];
    const cost = l.hintCost || 20;
    const gs = window.gameState;
    if (gs.coins < cost) return;
    gs.coins -= cost;
    hintRevealed = true;
    hintsUnlocked[currentLevelIndex] = true;
    progress.hints = hintsUnlocked;
    saveProgress();
    renderHint();
    // Small golden fire burst on the player when a hint unlocks.
    spawnPuff(px + (PLAYER_W * gs.size) / 2, py + (PLAYER_H * gs.size) / 2, 14, "coin");
    showToast("💡 Hint unlocked! (-" + cost + " coins)");
    sfx("hint");
    unlockAchievement("hint");
  });

  function showToast(msg, cls) {
    const t = document.createElement("div");
    t.className = "hint-toast" + (cls ? " " + cls : "");
    t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(() => t.remove(), 2500);
  }

  /* Story banner shown once per world. */
  function showWorldStory(story) {
    const old = stageFrame.querySelector(".world-story");
    if (old) old.remove();
    const box = el("world-story", {});
    const h = document.createElement("div");
    h.className = "world-story-title";
    h.textContent = story.title;
    const p = document.createElement("div");
    p.className = "world-story-line";
    p.textContent = story.line;
    box.appendChild(h);
    box.appendChild(p);
    stageFrame.appendChild(box);
    sfx("story");
    setTimeout(() => box.classList.add("out"), 3600);
    setTimeout(() => box.remove(), 4200);
  }

  /* Short text that floats up from a point on the stage. */
  function showStagePop(x, y, text) {
    const p = el("stage-pop", { left: x + "px", top: y + "px" });
    p.textContent = text;
    stageFrame.appendChild(p);
    setTimeout(() => p.remove(), 1600);
  }

  let hintsUnlocked = progress.hints;
  let hintRevealed = false;

  function updateHintBar() {
    const l = LEVELS[currentLevelIndex];
    if (hintsUnlocked[currentLevelIndex]) {
      hintRevealed = true;
      renderHint();
    } else {
      hintRevealed = false;
      const cost = l.hintCost || 20;
      const gs = window.gameState;
      hintText.textContent = "🔒 Hint locked — spend " + cost + " coins to reveal";
      hintCheat.hidden = true;
      hintCheat.textContent = "";
      hintCost.textContent = "Need: " + cost + " | Have: " + gs.coins;
      hintBtn.disabled = gs.coins < cost;
      hintBtn.textContent = "Buy Hint (" + cost + ")";
    }
  }

  function buildLevelStrip() {
    levelStrip.innerHTML = "";
    LEVELS.forEach((l, i) => {
      const d = document.createElement("div");
      d.className = "level-dot";
      if (i === currentLevelIndex) d.classList.add("active");
      else if (i < currentLevelIndex) d.classList.add("done");
      else if (i > currentLevelIndex) d.classList.add("locked");

      const parts = l.name.split(" // ");
      const worldNum = parts[0].split("-")[0];
      const lvlNum = parts[0].split("-")[1];

      const worldSpan = document.createElement("span");
      worldSpan.className = "world-label";
      worldSpan.textContent = worldNum;

      const numSpan = document.createElement("span");
      numSpan.className = "level-num";
      numSpan.textContent = lvlNum;

      d.appendChild(worldSpan);
      d.appendChild(numSpan);
      levelStrip.appendChild(d);

      if (i === currentLevelIndex) {
        setTimeout(() => {
          d.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
        }, 50);
      }
    });
  }

  function el(cls, styleObj) {
    const d = document.createElement("div");
    d.className = cls;
    if (styleObj) Object.assign(d.style, styleObj);
    return d;
  }

  /* ═══════════ pixel-art hero sprite ═══════════ */
  const SPRITE_W = 14, SPRITE_H = 21;
  const SPRITE_PAL = {
    H: "#e52521", S: "#fcbcb0", K: "#16161a", B: "#049cd8",
    Y: "#ffcf3f", C: "#e52521", F: "#8a5320", f: "#5c360f",
  };
  const SPRITE_BODY = [
    "................",
    "...HHHHHHHH...",
    "...HHHHHHHH...",
    "...HHHHHHHH...",
    "..HHHHHHHHHH..",
    "...SSSSSSSS...",
    "...SKKSSKKS...",
    "...SSSSSSSS...",
    "...CCCCCCCC...",
    ".CCCCCCCCCCCC.",
    ".SCCCCCCCCCCS.",
    ".CCCCCCCCCCCC.",
    "..CBBBBBBBBC..",
    "..CBBYBBBYBC..",
    "..CBBBBBBBBC..",
    "..BBBBBBBBBB..",
  ];
  const SPRITES = {
    idle: SPRITE_BODY.concat([
      "...BBBBBBBB...",
      "...BBBBBBBB...",
      "...BBBBBBBB...",
      "..FFFF..FFFF..",
      "..ffff..ffff..",
    ]),
    walkA: SPRITE_BODY.concat([
      "...BBBBBBBB...",
      "....FFFFBBB...",
      "....ffffBBB...",
      "........FFFF..",
      "........ffff..",
    ]),
    walkB: SPRITE_BODY.concat([
      "...BBBBBBBB...",
      "...BBBFFFF...",
      "...BBBffff...",
      "....FFFF......",
      "....ffff......",
    ]),
    jump: SPRITE_BODY.concat([
      "...BBBBBBBB...",
      "..FFFF..FFFF..",
      "..ffff..ffff..",
      "................",
      "................",
    ]),
  };

  function drawPlayerSprite(ctx, rows, flip) {
    if (!ctx) return;
    ctx.clearRect(0, 0, SPRITE_W, SPRITE_H);
    ctx.save();
    if (flip) { ctx.translate(SPRITE_W, 0); ctx.scale(-1, 1); }
    for (let y = 0; y < rows.length; y++) {
      const row = rows[y];
      for (let x = 0; x < row.length; x++) {
        const color = SPRITE_PAL[row[x]];
        if (!color) continue;
        ctx.fillStyle = color;
        ctx.fillRect(x, y, 1, 1);
      }
    }
    ctx.restore();
  }

  /* ═══════════ small FX ═══════════ */
  function spawnPuff(x, y, n, kind) {
    const colors =
      kind === "coin" ? ["#fff6c8", "#ffd23e", "#ff9d1f", "#ffffff"] :
      kind === "fire" ? ["#fff3b0", "#ffd23e", "#ff9d1f", "#ff5722", "#e0241d"] :
      kind === "cheat" ? ["#7cff8a", "#d6ffdd", "#ffd23e", "#ffffff"] :
      kind === "jump" ? ["#f2e3cb", "#d9bc93", "#b68c5c"] :
                         ["#efe4cf", "#cfc0a4", "#a89a80"];
    const reach = kind === "fire" ? 46 : kind === "coin" ? 30 : kind === "dust" ? 16 : 22;
    for (let i = 0; i < n; i++) {
      const p = document.createElement("i");
      p.className = kind === "fire" ? "fxp fire" : "fxp";
      const ang = Math.random() * Math.PI * 2;
      const dist = reach * (0.45 + Math.random() * 0.9);
      const dx = Math.cos(ang) * dist;
      const dy = Math.sin(ang) * dist * 0.6 - (kind === "dust" ? 2 : 8);
      const size = kind === "coin" ? 2 + Math.random() * 3 : 2 + Math.random() * 2;
      p.style.setProperty("--dx", dx.toFixed(1) + "px");
      p.style.setProperty("--dy", dy.toFixed(1) + "px");
      p.style.width = p.style.height = size.toFixed(1) + "px";
      p.style.left = (x - size / 2) + "px";
      p.style.top = (y - size / 2) + "px";
      p.style.background = colors[(Math.random() * colors.length) | 0];
      p.style.animationDuration = (320 + Math.random() * 380).toFixed(0) + "ms";
      stage.appendChild(p);
      setTimeout(() => p.remove(), 1300);
    }
  }

  /* Fire shots that fly out from the player when a cheat turns on. */
  function fireCheatShots(x, y, count) {
    const dir = facing < 0 ? -1 : 1;
    for (let i = 0; i < count; i++) {
      const b = document.createElement("i");
      b.className = "cheat-shot";
      const size = 6 + Math.random() * 5;
      b.style.width = b.style.height = size.toFixed(1) + "px";
      b.style.left = x + "px";
      b.style.top = (y + (Math.random() * 30 - 15)) + "px";
      b.style.setProperty("--sx", (dir * (120 + Math.random() * 200)).toFixed(0) + "px");
      b.style.setProperty("--sy", ((Math.random() - 0.5) * 160).toFixed(0) + "px");
      b.style.animationDuration = (520 + Math.random() * 300).toFixed(0) + "ms";
      stage.appendChild(b);
      setTimeout(() => b.remove(), 950);
    }
  }

  /* Check if a shot path from (x1,y1) to (x2,y2) hits the "?" target. */
  function segmentHitsTarget(x1, y1, x2, y2) {
    if (targetBroken || !targetEl) return null;
    const steps = Math.max(8, Math.ceil(Math.hypot(x2 - x1, y2 - y1) / 8));
    for (let i = 1; i <= steps; i++) {
      const f = i / steps;
      const x = x1 + (x2 - x1) * f;
      const y = y1 + (y2 - y1) * f;
      if (x >= TARGET.x - 6 && x <= TARGET.x + TARGET.w + 6 &&
          y >= TARGET.y - 6 && y <= TARGET.y + TARGET.h + 6) {
        return { x: x, y: y };
      }
    }
    return null;
  }

  function hitTarget(x, y) {
    if (targetBroken || !targetEl) return;
    targetHp -= 1;
    spawnPuff(x, y, 12, "fire");
    targetEl.classList.remove("hit");
    void targetEl.offsetWidth;
    targetEl.classList.add("hit");
    setTimeout(() => { if (targetEl) targetEl.classList.remove("hit"); }, 200);
    if (targetHp <= 0) {
      targetBroken = true;
      targetDestroyed = true;
      progress.targetDestroyed = true;
      saveProgress();
      updateManualBtn(true);
      targetEl.classList.add("broken");
      const mx = TARGET.x + TARGET.w / 2, my = TARGET.y + TARGET.h / 2;
      const gs = window.gameState;
      gs.coins += 50;
      spawnPuff(mx, my, 26, "fire");
      spawnPuff(mx, my, 18, "coin");
      showStagePop(mx, my - 16, "PWNED! +50 coins");
      showToast("Target destroyed! +50 coins. Manual unlocked until you die.", "cheat");
      sfx("target");
      unlockAchievement("sniper");
      setTimeout(() => {
        if (targetEl) targetEl.style.display = "none";
        if (targetDestroyed && manualBackdrop) manualBackdrop.classList.add("show");
      }, 450);
    } else {
      sfx("hit");
      showToast("Hit! " + targetHp + " more to unlock the Manual");
    }
  }

  /* Demo fireball. Visual only. With no target, fires straight ahead
     (F key). With a target point, fires toward it (mouse). */
  function demoFireball(targetX, targetY) {
    if (!running) return;
    const gs = window.gameState;
    const cx = px + (PLAYER_W * gs.size) / 2;
    const cy = py + (PLAYER_H * gs.size) * 0.45;
    const hasTarget = typeof targetX === "number" && typeof targetY === "number";
    let dx = hasTarget ? targetX - cx : (facing < 0 ? -1 : 1);
    let dy = hasTarget ? targetY - cy : 0;
    const len = Math.hypot(dx, dy) || 1;
    dx /= len; dy /= len;
    facing = dx < 0 ? -1 : 1;
    const want = hasTarget ? Math.hypot(targetX - cx, targetY - cy) : 420;
    const dist = Math.max(50, Math.min(want, 520));
    let ex = cx + dx * dist;
    let ey = cy + dy * dist;
    ex = Math.max(6, Math.min(STAGE_W - 6, ex));
    ey = Math.max(6, Math.min(STAGE_H - 6, ey));
    const hitAt = segmentHitsTarget(cx, cy, ex, ey);
    if (hitAt) { ex = hitAt.x; ey = hitAt.y; }
    const sx = ex - cx, sy = ey - cy;
    const size = 12;
    const b = document.createElement("i");
    b.className = "cheat-shot";
    b.style.width = b.style.height = size + "px";
    b.style.left = (cx - size / 2) + "px";
    b.style.top = (cy - size / 2) + "px";
    b.style.setProperty("--sx", sx.toFixed(0) + "px");
    b.style.setProperty("--sy", sy.toFixed(0) + "px");
    const ms = Math.max(180, Math.min(900, Math.hypot(sx, sy) * 1.6));
    b.style.animationDuration = ms.toFixed(0) + "ms";
    stage.appendChild(b);
    setTimeout(() => {
      if (!b.parentNode) return;
      if (hitAt) hitTarget(ex, ey);
      else spawnPuff(ex, ey, 10, "fire");
      b.remove();
    }, ms);
    spawnPuff(cx + dx * 14, cy + dy * 14, 4, "fire");
  }

  /* Big fire burst when a cheat turns on. */
  function cheatBurst() {
    const gs = window.gameState;
    const cx = px + (PLAYER_W * gs.size) / 2;
    const cy = py + (PLAYER_H * gs.size) / 2;
    spawnPuff(cx, cy, 18, "cheat");
    spawnPuff(cx, cy, 16, "fire");
    fireCheatShots(cx, cy, 7);
  }

  /* Player look for some cheats: ghost, monster, fire aura. */
  function syncCheatFx() {
    if (!playerEl) return;
    playerEl.classList.toggle("fx-ghost", activeCheats.has("BHOOT"));
    playerEl.classList.toggle("fx-monster", activeCheats.has("THULO"));
    playerEl.classList.toggle("fx-amar", activeCheats.has("AMAR"));
  }

  function damageFx() {
    if (playerEl) {
      playerEl.classList.add("hurt");
      setTimeout(() => playerEl.classList.remove("hurt"), 160);
    }
    stageFrame.classList.remove("shake");
    void stageFrame.offsetWidth;
    stageFrame.classList.add("shake");
    setTimeout(() => stageFrame.classList.remove("shake"), 330);
  }

  /* ═══════════ background decor ═══════════ */
  function addDecorations(dark) {
    if (dark) {
      const moon = document.createElement("div");
      moon.className = "deco-moon";
      stage.appendChild(moon);
    }
    const hills = [
      { left: 50, w: 160, h: 70, color: dark ? "#1a3a1a" : "#3a8c3a" },
      { left: 300, w: 120, h: 50, color: dark ? "#153015" : "#2d7a2d" },
      { left: 600, w: 180, h: 80, color: dark ? "#1a3a1a" : "#3a8c3a" },
      { left: 800, w: 100, h: 45, color: dark ? "#153015" : "#2d7a2d" },
    ];
    hills.forEach(h => {
      const d = el("deco-hill", {
        left: h.left + "px", width: h.w + "px",
        height: h.h + "px", background: h.color,
      });
      stage.appendChild(d);
    });
    const bushes = [
      { left: 160, w: 70, h: 25 },
      { left: 440, w: 90, h: 30 },
      { left: 720, w: 60, h: 22 },
    ];
    bushes.forEach(b => {
      const d = el("deco-bush", { left: b.left + "px" });
      const inner = document.createElement("div");
      inner.style.width = b.w + "px";
      inner.style.height = b.h + "px";
      d.appendChild(inner);
      stage.appendChild(d);
    });
  }

  /* ═══════════ level loading — builds DOM once and caches entities ═══════════ */
  function loadLevel(i) {
    currentLevelIndex = i;
    lvl = LEVELS[i];
    levelStartTime = performance.now();
    closeObstacleEditor();
    stage.innerHTML = "";
    collectedThisLevel = [];
    for (const t of fallingTimers.values()) clearTimeout(t);
    fallingTimers.clear();

    window.gameState = freshState();
    if (lvl.speedLock) window.gameState.speed = lvl.speedLock;
    if (lvl.healthLock) window.gameState.health = lvl.healthLock;
    resetCheats();

    px = 40;
    py = GROUND_Y - PLAYER_H;
    pX = null; pY = null; pS = null;
    vx = 0; vy = 0;
    onGround = true;
    loseOverlay.classList.remove("show");
    stageFrame.classList.toggle("dark", !!lvl.dark);

    addDecorations(!!lvl.dark);

    // Floating "?" target: appears on Level 3 only until destroyed.
    // Once destroyed, the Manual stays unlocked across all levels until you die.
    targetEl = null;
    targetHp = TARGET.hp;
    targetBroken = targetDestroyed;
    if (i === MANUAL_LEVEL_INDEX && !targetDestroyed) {
      targetEl = el("cheat-target", {
        left: TARGET.x + "px", top: TARGET.y + "px",
        width: TARGET.w + "px", height: TARGET.h + "px",
      });
      const q = document.createElement("span");
      q.textContent = "?";
      targetEl.appendChild(q);
      targetEl.title = "Shoot me 3 times to unlock the Manual";
      stage.appendChild(targetEl);
    }

    ent = {
      platforms: lvl.platforms,
      spikes: [],
      conveyors: lvl.conveyors || [],
      tunnels: [lvl.tunnel, lvl.tunnel2].filter(Boolean),
      movingPlatforms: [],
      fallingBlocks: [],
      invisibles: [],
      movingSpikes: [],
      spikeBalls: [],
      fireBars: [],
      gates: [],
      coins: [],
      goal: lvl.goal,
    };

    // platforms (static — data only)
    lvl.platforms.forEach(p => {
      stage.appendChild(el("platform", {
        left: p.x + "px", top: p.y + "px",
        width: p.w + "px", height: p.h + "px",
      }));
    });

    // moving platforms
    (lvl.movingPlatforms || []).forEach((mp, idx) => {
      const d = el("moving-platform", {
        left: mp.x + "px", top: mp.y + "px",
        width: mp.w + "px", height: mp.h + "px",
      });
      d.dataset.idx = idx;
      d.dataset.baseX = mp.x;
      d.dataset.moveX = mp.moveX;
      d.dataset.speed = mp.speed;
      stage.appendChild(d);
      ent.movingPlatforms.push({
        el: d, baseX: mp.x, moveX: mp.moveX, speed: mp.speed,
        y: mp.y, w: mp.w, h: mp.h,
      });
    });

    // falling blocks (crumble platforms)
    (lvl.fallingBlocks || []).forEach((fb, idx) => {
      const d = el("falling-block", {
        left: fb.x + "px", top: fb.y + "px",
        width: fb.w + "px", height: fb.h + "px",
      });
      d.dataset.idx = idx;
      d.dataset.delay = fb.delay;
      d.dataset.fallen = "false";
      stage.appendChild(d);
      ent.fallingBlocks.push({
        el: d, x: fb.x, y: fb.y, w: fb.w, h: fb.h, delay: fb.delay,
        fallen: false,
      });
    });

    // conveyors
    (lvl.conveyors || []).forEach((c, idx) => {
      const d = el("conveyor" + (c.dir === "left" ? " left" : ""), {
        left: c.x + "px", top: c.y + "px",
        width: c.w + "px", height: c.h + "px",
      });
      d.dataset.idx = idx;
      stage.appendChild(d);
    });

    // invisible platforms
    (lvl.invisiblePlatforms || []).forEach((ip, idx) => {
      const d = el("invisible-platform", {
        left: ip.x + "px", top: ip.y + "px",
        width: ip.w + "px", height: ip.h + "px",
      });
      d.dataset.idx = idx;
      d.dataset.revealed = "false";
      stage.appendChild(d);
      ent.invisibles.push({ el: d, x: ip.x, y: ip.y, w: ip.w, h: ip.h, revealed: false });
    });

    // static spikes
    (lvl.spikes || []).forEach(s => {
      const d = el("spike", {
        left: s.x + "px", top: s.y + "px",
        width: s.w + "px", height: s.h + "px",
      });
      d.dataset.damage = "100";
      d.title = "Click to edit damage (data-damage)";
      stage.appendChild(d);
      ent.spikes.push({ el: d, x: s.x, y: s.y, w: s.w, h: s.h });
    });

    // moving spikes
    (lvl.movingSpikes || []).forEach((s, idx) => {
      const d = el("spike", {
        left: s.baseX + "px", top: s.y + "px",
        width: s.w + "px", height: s.h + "px",
      });
      d.dataset.idx = idx;
      d.dataset.damage = "34";
      d.title = "Click to edit damage (data-damage)";
      stage.appendChild(d);
      ent.movingSpikes.push({
        el: d, baseX: s.baseX, range: s.range, speedMul: s.speedMul,
        y: s.y, w: s.w, h: s.h,
      });
    });

    // spike balls
    (lvl.spikeBalls || []).forEach((sb, idx) => {
      const d = el("spike-ball", { left: sb.baseX + "px", top: sb.y + "px" });
      d.dataset.idx = idx;
      d.dataset.damage = "50";
      d.title = "Click to edit damage (data-damage)";
      stage.appendChild(d);
      ent.spikeBalls.push({
        el: d, baseX: sb.baseX, range: sb.range, speed: sb.speed,
        phase: sb.phase || 0, y: sb.y, w: sb.w, h: sb.h,
      });
    });

    // fire bars
    (lvl.fireBars || []).forEach((fb, idx) => {
      const container = el("fire-bar", {
        left: fb.x + "px", top: fb.y + "px",
        position: "absolute", width: "0", height: "0",
      });
      container.dataset.idx = idx;
      container.dataset.armLen = fb.armLen;
      container.dataset.speed = fb.speed;
      container.dataset.damage = "40";
      container.title = "Click to edit damage (data-damage)";

      const pivot = el("fire-bar-pivot", {});
      container.appendChild(pivot);

      const arm = el("fire-bar-arm", { width: fb.armLen + "px" });
      container.appendChild(arm);
      stage.appendChild(container);

      ent.fireBars.push({
        container: container, arm: arm, x: fb.x, y: fb.y,
        armLen: fb.armLen, speed: fb.speed,
      });
    });

    // coins
    (lvl.coins || []).forEach((c, idx) => {
      const d = el("coin", { left: c.x + "px", top: c.y + "px" });
      d.dataset.idx = idx;
      stage.appendChild(d);
      ent.coins.push({ el: d, x: c.x, y: c.y, collected: false });
    });

    // tunnel(s)
    [lvl.tunnel, lvl.tunnel2].forEach(t => {
      if (!t) return;
      stage.appendChild(el("tunnel-block", {
        left: t.x + "px", width: t.w + "px", height: t.openingTop + "px",
      }));
    });

    // gates
    function addGate(g) {
      if (!g) return;
      const gateEl = el("gate", {
        left: g.x + "px", top: "0px",
        width: g.w + "px", height: GROUND_Y + "px",
      });
      gateEl.dataset.required = g.required;
      gateEl.title = "Click to edit required coins (data-required)";
      const label = el("gate-label", {});
      label.textContent = "requires " + g.required;
      gateEl.appendChild(label);
      stage.appendChild(gateEl);
      ent.gates.push({ el: gateEl, x: g.x, w: g.w, required: g.required });
    }
    addGate(lvl.gate);
    addGate(lvl.gate2);
    addGate(lvl.gate3);

    // goal
    stage.appendChild(el("goal", {
      left: lvl.goal.x + "px", top: "0px", height: GROUND_Y + "px",
    }));

    // player — crisp low-res canvas sprite
    playerEl = el("", { left: px + "px", top: py + "px" });
    playerEl.id = "player";
    const cv = document.createElement("canvas");
    cv.width = SPRITE_W;
    cv.height = SPRITE_H;
    cv.className = "pix";
    playerEl.appendChild(cv);
    playerCtx = cv.getContext("2d");
    playerCtx.imageSmoothingEnabled = false;
    facing = 1;
    spriteDrawn = "";
    drawPlayerSprite(playerCtx, SPRITES.idle, false);
    stage.appendChild(playerEl);

    buildLevelStrip();
    updateHintBar();

    // World story beat (once per world) + world achievements.
    const nameParts = lvl.name.split(" // ")[0].split("-"); // ["W1", "1"]
    const worldKey = nameParts[0];                       // "W1"
    const worldNum = parseInt(worldKey.slice(1), 10) || 1;
    if (worldNum >= 3) unlockAchievement("world3");
    if (worldNum >= 7) unlockAchievement("world7");
    if (nameParts[1] === "1" && WORLD_STORY[worldKey] && !storySeen.has(worldKey)) {
      storySeen.add(worldKey);
      showWorldStory(WORLD_STORY[worldKey]);
    }
  }

  function rectsOverlap(a, b) {
    return a.x < b.x + b.w && a.x + a.w > b.x &&
           a.y < b.y + b.h && a.y + a.h > b.y;
  }

  /* ═══════════ overlays ═══════════ */
  function loseLevel(reason) {
    if (targetDestroyed) {
      targetDestroyed = false;
      progress.targetDestroyed = false;
      saveProgress();
      updateManualBtn();
      if (manualBackdrop) manualBackdrop.classList.remove("show");
      showToast("Manual locked again! Destroy the ? box on Level 3 to re-unlock.", "warn");
    }
    loseReason.textContent = reason;
    loseOverlay.classList.add("show");
    running = false;
    sfx("lose");
  }

  function winGame() {
    winOverlay.classList.add("show");
    running = false;
    sfx("win");
  }

  function jumpToLevel(n) {
    const idx = Math.max(1, Math.min(LEVELS.length, n)) - 1;
    loadLevel(idx);
    running = true;
    showToast("↪ Jumped to level " + (idx + 1) + ": " + LEVELS[idx].name);
  }

  /* ═══════════ GTA-style cheat codes ═══════════
     Type a word during play (no modifiers). Codes change the same
     gameState values the manual teaches students to edit. Easy way
     to demo: "cheats are just client-side state, wrapped in a word".
     No code starts with R, so "R = reset" never fights a cheat. */
  /* `code` = Nepali word, `alias` = old GTA word. Both work when typed. */
  const CHEATS = [
    { code: "DHAN", alias: "HESOYAM", label: "Full Health + 10000 Coins", apply: gs => { gs.health = 999; gs.coins += 10000; } },
    { code: "JYAN", alias: "ASPIRINE", label: "Full Health", apply: gs => { gs.health = 999; } },
    { code: "UDA", alias: "HOPTOIT", label: "Super Jump", apply: gs => { gs.jumpPower = 30; } },
    { code: "XITO", alias: "GOTTAGOFAST", label: "Super Speed", apply: gs => { gs.speed = 15; } },
    { code: "AMAR", alias: "GODMODE", label: "No Damage", apply: gs => { gs.invincible = true; } },
    { code: "SANO", alias: "SHRINKME", label: "Half Size", apply: gs => { gs.size = 0.5; } },
    { code: "AKASH", alias: "MOONWALK", label: "Low Gravity", apply: gs => { gs.gravity = 0.5; } },
    { code: "UDNA", alias: "ROCKETMAN", label: "Fly (hold Space)", apply: gs => { gs.fly = true; } },
    { code: "BHOOT", alias: "GHOSTWALK", label: "Walk Through Walls", apply: gs => { gs.ghost = true; } },
    { code: "THULO", alias: "BIGHEAD", label: "Double Size", apply: gs => { gs.size = 2; } },
    { code: "PAISA", alias: "COINRAIN", label: "Add 500 Coins", apply: gs => { gs.coins += 500; } },
    { code: "SABAI", alias: "SANANDREAS", label: "Activate All Cheats", all: true, apply: null },
  ];
  const activeCheats = new Set();
  let cheatBuffer = "";
  let cheatTimer = 0;
  let nearMissShown = false;

  /* True when two words differ by one letter (add, remove or swap). */
  function editDist1(a, b) {
    if (Math.abs(a.length - b.length) > 1) return false;
    let i = 0, j = 0, diff = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) { i++; j++; continue; }
      diff++;
      if (diff > 1) return false;
      if (a.length === b.length) { i++; j++; }
      else if (a.length > b.length) i++;
      else j++;
    }
    return diff + (a.length - i) + (b.length - j) <= 1;
  }
  /* Find a cheat code that the typed buffer almost matches. */
  function findNearCheat(buffer) {
    for (const c of CHEATS) {
      for (const word of [c.code, c.alias]) {
        for (let len = word.length - 1; len <= word.length + 1; len++) {
          if (len < 2 || len > buffer.length) continue;
          const tail = buffer.slice(-len);
          // Still typing the code from the start: not a mistake yet.
          if (len === word.length - 1 && word.indexOf(tail) === 0) continue;
          if (editDist1(tail, word)) return c;
        }
      }
    }
    return null;
  }
  const cheatLine = document.getElementById("cheatLine");
  const cheatTyping = document.getElementById("cheatTyping");
  const statePanel = document.getElementById("statePanel");
  const stateFields = {};
  ["speed", "jumpPower", "size", "health", "coins", "invincible", "gravity", "fly", "ghost", "level", "godDoor"].forEach(k => {
    stateFields[k] = document.getElementById("sp" + k.charAt(0).toUpperCase() + k.slice(1));
  });
  const lastPanel = {};

  function updateCheatTyping() {
    if (!cheatTyping) return;
    if (!cheatBuffer) {
      cheatTyping.hidden = true;
      cheatTyping.textContent = "";
      return;
    }
    cheatTyping.hidden = false;
    cheatTyping.textContent = "⌨ " + cheatBuffer.slice(-16);
  }

  function cheatFlash() {
    stageFrame.classList.remove("cheat-flash");
    void stageFrame.offsetWidth;
    stageFrame.classList.add("cheat-flash");
    setTimeout(() => stageFrame.classList.remove("cheat-flash"), 500);
  }

  /* Live view of window.gameState. Useful in class: show the values change. */
  function updateStatePanel() {
    if (!statePanel || statePanel.hidden) return;
    const gs = window.gameState;
    const vals = {
      speed: gs.speed.toFixed(1),
      jumpPower: gs.jumpPower.toFixed(1),
      size: gs.size.toFixed(2),
      health: String(Math.max(0, Math.round(gs.health))),
      coins: String(gs.coins),
      invincible: String(!!gs.invincible),
      gravity: String(gs.gravity),
      fly: String(!!gs.fly),
      ghost: String(!!gs.ghost),
      level: String(currentLevelIndex + 1),
      godDoor: String(!!gs.godDoor),
    };
    for (const k in vals) {
      if (lastPanel[k] === vals[k]) continue;
      lastPanel[k] = vals[k];
      const field = stateFields[k];
      if (!field) continue;
      field.textContent = vals[k];
      field.classList.toggle("on", vals[k] === "true");
    }
  }

  function toggleStatePanel() {
    if (!statePanel) return;
    statePanel.hidden = !statePanel.hidden;
    if (!statePanel.hidden) updateStatePanel();
  }

  function updateCheatLine() {
    if (!cheatLine) return;
    if (activeCheats.size === 0) {
      cheatLine.hidden = true;
      cheatLine.textContent = "";
    } else {
      cheatLine.hidden = false;
      cheatLine.textContent = "⌨ CHEATS ACTIVE: " + Array.from(activeCheats).join(" · ");
    }
  }

  function applyCheat(cheat) {
    activeCheats.add(cheat.code);
    if (progress.cheats.indexOf(cheat.code) === -1) {
      progress.cheats.push(cheat.code);
      saveProgress();
      if (progress.cheats.length >= 6) unlockAchievement("commando");
    }
    unlockAchievement("hacker");
    if (cheat.apply) cheat.apply(window.gameState);
  }

  function activateCheat(cheat) {
    cheatFlash();
    sfx("cheat");
    if (cheat.all) {
      CHEATS.forEach(c => { if (!c.all) applyCheat(c); });
      syncCheatFx();
      cheatBurst();
      updateCheatLine();
      showToast("⚡ CHEAT ACTIVATED: " + cheat.code + " — All cheats ON", "cheat");
      return;
    }
    applyCheat(cheat);
    syncCheatFx();
    cheatBurst();
    updateCheatLine();
    showToast("⚡ CHEAT ACTIVATED: " + cheat.code + " (" + cheat.alias + ") — " + cheat.label, "cheat");
  }

  /* Cheats last only for the current level. Every level load clears them. */
  function resetCheats() {
    if (activeCheats.size > 0) showToast("🧹 Cheats reset for the new level");
    activeCheats.clear();
    cheatBuffer = "";
    nearMissShown = false;
    clearTimeout(cheatTimer);
    syncCheatFx();
    updateCheatTyping();
    updateCheatLine();
  }

  /* ═══════════ mouse aiming ═══════════
     Click or hold the mouse on the stage to shoot at the pointer. */
  let mouseDown = false;
  let aimX = 0, aimY = 0;
  function pointerWorld(e) {
    const r = stage.getBoundingClientRect();
    return {
      x: (e.clientX - r.left) * (STAGE_W / r.width),
      y: (e.clientY - r.top) * (STAGE_H / r.height),
    };
  }
  /* ═══════════ obstacle value editor (click a gate or hazard) ═══════════ */
  let obstacleEditor = null;
  function closeObstacleEditor() {
    if (obstacleEditor) { obstacleEditor.remove(); obstacleEditor = null; }
  }
  function openObstacleEditor(targetEl, e) {
    closeObstacleEditor();
    const isGate = targetEl.classList.contains("gate");
    const attr = isGate ? "required" : "damage";
    const labelText = isGate ? "Gate — data-required (coins needed)" : "Hazard — data-damage (HP lost on hit)";
    const cur = targetEl.dataset[attr] != null ? targetEl.dataset[attr] : "";
    const p = pointerWorld(e);
    const box = el("obstacle-editor", {
      left: Math.max(8, Math.min(STAGE_W - 232, p.x + 10)) + "px",
      top: Math.max(8, Math.min(STAGE_H - 120, p.y - 46)) + "px",
    });
    const title = document.createElement("div");
    title.className = "oe-title";
    title.textContent = labelText;
    const row = document.createElement("div");
    row.className = "oe-row";
    const input = document.createElement("input");
    input.type = "number";
    input.min = "0";
    input.value = cur;
    input.className = "oe-input";
    const apply = document.createElement("button");
    apply.className = "oe-apply";
    apply.textContent = "Apply";
    const close = document.createElement("button");
    close.className = "oe-close";
    close.textContent = "×";
    close.title = "Close";
    row.appendChild(input); row.appendChild(apply); row.appendChild(close);
    box.appendChild(title); box.appendChild(row);
    const commit = () => {
      const val = parseInt(input.value, 10);
      if (isNaN(val) || val < 0) { showToast("⚠ Enter a number 0 or higher"); return; }
      targetEl.dataset[attr] = String(val);
      if (isGate) {
        const gl = targetEl.querySelector(".gate-label");
        if (gl) gl.textContent = "requires " + val;
        showToast("✅ Gate now requires " + val + " coins");
      } else {
        showToast("✅ Hazard damage set to " + val);
      }
      spawnPuff(p.x, p.y, 12, "cheat");
      sfx("ui");
      unlockAchievement("dom");
      closeObstacleEditor();
    };
    apply.addEventListener("click", commit);
    input.addEventListener("keydown", ev => {
      ev.stopPropagation();
      if (ev.key === "Enter") commit();
      if (ev.key === "Escape") closeObstacleEditor();
    });
    close.addEventListener("click", closeObstacleEditor);
    box.addEventListener("pointerdown", ev => ev.stopPropagation());
    stageFrame.appendChild(box);
    obstacleEditor = box;
    input.focus();
    input.select();
  }

  stage.addEventListener("pointerdown", e => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    ensureAudio();
    const editable = e.target.closest && e.target.closest(".gate, .spike, .spike-ball, .fire-bar");
    if (editable) {
      e.preventDefault();
      openObstacleEditor(editable, e);
      return;
    }
    e.preventDefault();
    mouseDown = true;
    const p = pointerWorld(e);
    aimX = p.x; aimY = p.y;
    lastShotT = t;
    demoFireball(aimX, aimY);
    if (stage.setPointerCapture) {
      try { stage.setPointerCapture(e.pointerId); } catch (_) {}
    }
  });
  stage.addEventListener("pointermove", e => {
    const p = pointerWorld(e);
    aimX = p.x; aimY = p.y;
  });
  stage.addEventListener("pointerup", () => { mouseDown = false; });
  stage.addEventListener("pointercancel", () => { mouseDown = false; });
  stage.addEventListener("pointerleave", () => { mouseDown = false; });

  /* ═══════════ input ═══════════ */
  let lastShotT = -99;
  document.addEventListener("keydown", e => {
    // Typing in an edit box must not move the player or match cheats.
    if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA")) return;
    ensureAudio();
    keys[e.key.toLowerCase()] = true;
    if (e.key === " ") e.preventDefault();
    if (e.key === "`" && !e.repeat) { e.preventDefault(); toggleStatePanel(); }
    const k = e.key.toLowerCase();

    // F fires a demo fireball. It never goes into the cheat buffer,
    // so cheat typing still works when you press F by mistake.
    if (k === "f" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      if (t - lastShotT >= 8) { lastShotT = t; demoFireball(); }
      return;
    }

    // Feed letter keys into the cheat buffer and match a code suffix.
    if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.repeat && /^[a-z]$/.test(k)) {
      cheatBuffer += k.toUpperCase();
      if (cheatBuffer.length > 32) cheatBuffer = cheatBuffer.slice(-32);
      updateCheatTyping();
      clearTimeout(cheatTimer);
      cheatTimer = setTimeout(() => { cheatBuffer = ""; nearMissShown = false; updateCheatTyping(); }, 3000);
      const matched = CHEATS.find(c => cheatBuffer.endsWith(c.code) || cheatBuffer.endsWith(c.alias));
      if (matched) {
        cheatBuffer = "";
        nearMissShown = false;
        clearTimeout(cheatTimer);
        updateCheatTyping();
        activateCheat(matched);
        return;
      }
      // Near miss: one letter off a real code -> give a hint.
      if (!nearMissShown && cheatBuffer.length >= 2) {
        const suggestion = findNearCheat(cheatBuffer);
        if (suggestion) {
          nearMissShown = true;
          sfx("ui");
          showToast("🤔 Close! Did you mean " + suggestion.code + "? Check the Manual.", "warn");
        }
      }
    }

    if (k === "r" && cheatBuffer === "") {
      loadLevel(currentLevelIndex);
      running = true;
    }
  });
  document.addEventListener("keyup", e => { keys[e.key.toLowerCase()] = false; });

  document.getElementById("retryBtn").addEventListener("click", () => {
    loadLevel(currentLevelIndex); running = true;
  });
  document.getElementById("playAgainBtn").addEventListener("click", () => {
    winOverlay.classList.remove("show"); loadLevel(0); running = true;
  });
  if (manualBtn) manualBtn.addEventListener("click", () => {
    if (!targetDestroyed) return;
    if (manualBackdrop) manualBackdrop.classList.add("show");
    sfx("ui");
  });
  document.getElementById("closeManual").addEventListener("click", () => {
    if (manualBackdrop) manualBackdrop.classList.remove("show");
  });
  if (manualBackdrop) manualBackdrop.addEventListener("click", e => {
    if (e.target.id === "manualBackdrop") e.currentTarget.classList.remove("show");
  });

  /* Sound toggle, achievements modal, reset progress. */
  updateSoundBtn();
  if (soundBtn) soundBtn.addEventListener("click", () => {
    progress.sound = !progress.sound;
    saveProgress();
    updateSoundBtn();
    if (progress.sound) { ensureAudio(); sfx("ui"); }
  });
  const openAchBtn = document.getElementById("openAch");
  if (openAchBtn) openAchBtn.addEventListener("click", () => {
    renderAchievements();
    updateProgressUI();
    if (achBackdrop) achBackdrop.classList.add("show");
    sfx("ui");
  });
  const closeAchBtn = document.getElementById("closeAch");
  if (closeAchBtn) closeAchBtn.addEventListener("click", () => achBackdrop.classList.remove("show"));
  if (achBackdrop) achBackdrop.addEventListener("click", e => {
    if (e.target.id === "achBackdrop") achBackdrop.classList.remove("show");
  });
  const resetBtn = document.getElementById("resetProgressBtn");
  if (resetBtn) resetBtn.addEventListener("click", () => {
    resetProgress();
    updateSoundBtn();
    updateProgressUI();
    renderAchievements();
    loadLevel(0);
    running = true;
    winOverlay.classList.remove("show");
    if (achBackdrop) achBackdrop.classList.remove("show");
    showToast("🧹 All progress cleared");
  });

  /* ═══════════ world.* helpers (try them in the DevTools Console) ═══════════
     world.hack()  — all cheats ON, every gate open, +1000 coins
     world.next()  — go to the next level
     world.prev()  — go back one level
     world.reset() — clear saved progress and start again */
  window.world = {
    hack() {
      const gs = window.gameState;
      CHEATS.forEach(c => { if (!c.all) applyCheat(c); });
      gs.godDoor = true;
      gs.coins += 1000;
      syncCheatFx();
      cheatBurst();
      updateCheatLine();
      cheatFlash();
      sfx("cheat");
      updateHintBar();
      showToast("☠ world.hack() — all cheats ON, gates open, +1000 coins", "cheat");
    },
    next() { jumpToLevel(currentLevelIndex + 2); },
    prev() { jumpToLevel(currentLevelIndex); },
    reset() {
      resetProgress();
      updateSoundBtn();
      updateProgressUI();
      renderAchievements();
      loadLevel(0);
      running = true;
      showToast("🧹 Progress cleared with world.reset()");
    },
  };

  /* ═══════════ main loop ═══════════ */
  let t = 0;
  function tick() {
    requestAnimationFrame(tick);
    if (!running) return;
    t += 1;
    const gs = window.gameState;
    const wasGrounded = onGround;

    // Hold the mouse to keep firing toward the pointer.
    if (mouseDown && t - lastShotT >= 8) {
      lastShotT = t;
      demoFireball(aimX, aimY);
    }

    const w = PLAYER_W * gs.size;
    const h = PLAYER_H * gs.size;

    // ── horizontal movement ──
    vx = 0;
    if (keys["arrowleft"] || keys["a"]) vx = -gs.speed;
    if (keys["arrowright"] || keys["d"]) vx = gs.speed;

    for (let ci = 0; ci < ent.conveyors.length; ci++) {
      const c = ent.conveyors[ci];
      if (px + w > c.x && px < c.x + c.w && py + h > c.y && py < c.y + c.h + 20) {
        vx += c.dir === "right" ? c.force : -c.force;
      }
    }

    // tunnels
    let blockedByTunnel = false;
    for (let ti = 0; ti < ent.tunnels.length; ti++) {
      const tb = ent.tunnels[ti];
      const nextX = px + vx;
      if (nextX + w > tb.x && nextX < tb.x + tb.w && py < tb.openingTop - 2) {
        blockedByTunnel = true;
        break;
      }
    }
    if (!blockedByTunnel || gs.ghost) px += vx;
    px = Math.max(0, Math.min(STAGE_W - w, px));

    // ── jump / fly ──
    const upHeld = keys[" "] || keys["arrowup"] || keys["w"];
    if (gs.fly && upHeld) {
      vy = -6;
      onGround = false;
    } else if (upHeld && onGround) {
      vy = -gs.jumpPower;
      onGround = false;
      spawnPuff(px + w / 2, py + h, 5, "jump");
      sfx("jump");
    }

    vy += GRAVITY * gs.gravity;
    py += vy;
    if (gs.fly && py < 0) { py = 0; vy = 0; }

    // ── platform collisions ──
    onGround = false;
    let onAnyPlatform = false;

    for (let pi = 0; pi < ent.platforms.length; pi++) {
      const p = ent.platforms[pi];
      if (px + w > p.x && px < p.x + p.w &&
          py + h >= p.y && py + h <= p.y + 24 && vy >= 0) {
        py = p.y - h; vy = 0; onGround = true; onAnyPlatform = true;
      }
    }

    for (let mi = 0; mi < ent.movingPlatforms.length; mi++) {
      const mp = ent.movingPlatforms[mi];
      const newX = mp.baseX + Math.sin(t * 0.03 * mp.speed) * (mp.moveX / 2);
      mp.el.style.left = newX + "px";
      if (px + w > newX && px < newX + mp.w &&
          py + h >= mp.y && py + h <= mp.y + mp.h + 12 && vy >= 0) {
        py = mp.y - h; vy = 0; onGround = true; onAnyPlatform = true;
        px += Math.cos(t * 0.03 * mp.speed) * mp.speed * 0.3;
      }
    }

    for (let fi = 0; fi < ent.fallingBlocks.length; fi++) {
      const fb = ent.fallingBlocks[fi];
      if (fb.fallen) continue;
      if (px + w > fb.x && px < fb.x + fb.w &&
          py + h >= fb.y && py + h <= fb.y + fb.h + 12 && vy >= 0) {
        py = fb.y - h; vy = 0; onGround = true; onAnyPlatform = true;
        if (!fallingTimers.has(fb)) {
          fallingTimers.set(fb, setTimeout(() => {
            fb.el.classList.add("crumbled");
            fb.el.dataset.fallen = "true";
            fb.fallen = true;
            fallingTimers.delete(fb);
          }, fb.delay));
        }
      }
    }

    for (let ii = 0; ii < ent.invisibles.length; ii++) {
      const ip = ent.invisibles[ii];
      const dist = Math.abs(px + w / 2 - (ip.x + ip.w / 2)) +
                   Math.abs(py + h / 2 - (ip.y + ip.h / 2));
      if (dist < 80 && !ip.revealed) {
        ip.el.classList.add("revealed");
        ip.el.dataset.revealed = "true";
        ip.revealed = true;
      }
      if (ip.revealed &&
          px + w > ip.x && px < ip.x + ip.w &&
          py + h >= ip.y && py + h <= ip.y + ip.h + 12 && vy >= 0) {
        py = ip.y - h; vy = 0; onGround = true; onAnyPlatform = true;
      }
    }

    // landing dust
    if (!wasGrounded && onGround) {
      spawnPuff(px + w / 2, py + h, 6, "dust");
    }

    if (!onAnyPlatform && py > STAGE_H + 60) {
      loseLevel("You fell into the gap. That distance was not meant to be crossed at default settings.");
      return;
    }

    // ── hazards ──
    // Damage values are read from each element's data-damage every frame,
    // so editing data-damage in the page (or with the click editor) works live.
    for (let si = 0; si < ent.spikes.length; si++) {
      const s = ent.spikes[si];
      if (px + w > s.x && px < s.x + s.w &&
          py + h > s.y && py < s.y + s.h) {
        if (!gs.invincible) {
          const dmg = parseInt(s.el.dataset.damage, 10);
          gs.health -= isNaN(dmg) ? 100 : dmg;
          if (!isNaN(dmg) ? dmg > 0 : true) { damageFx(); sfx("damage"); }
        }
      }
    }

    for (let mi = 0; mi < ent.movingSpikes.length; mi++) {
      const s = ent.movingSpikes[mi];
      const cx = s.baseX + (s.range / 2) * Math.sin(t * 0.02 * s.speedMul);
      s.el.style.left = cx + "px";
      if (px + w > cx && px < cx + s.w &&
          py + h > s.y && py < s.y + s.h) {
        if (hurtCooldown <= 0 && !gs.invincible) {
          const dmg = parseInt(s.el.dataset.damage, 10);
          gs.health -= isNaN(dmg) ? 34 : dmg; hurtCooldown = 40;
          damageFx(); sfx("damage");
        }
      }
    }

    for (let bi = 0; bi < ent.spikeBalls.length; bi++) {
      const sb = ent.spikeBalls[bi];
      const cx = sb.baseX + (sb.range / 2) * Math.sin(t * 0.025 * sb.speed + sb.phase);
      sb.el.style.left = cx + "px";
      if (px + w > cx && px < cx + sb.w &&
          py + h > sb.y && py < sb.y + sb.h) {
        if (hurtCooldown <= 0 && !gs.invincible) {
          const dmg = parseInt(sb.el.dataset.damage, 10);
          gs.health -= isNaN(dmg) ? 50 : dmg; hurtCooldown = 50;
          damageFx(); sfx("damage");
        }
      }
    }

    for (let fi = 0; fi < ent.fireBars.length; fi++) {
      const fb = ent.fireBars[fi];
      const angle = t * 0.03 * fb.speed;
      fb.arm.style.transform = "rotate(" + (angle * (180 / Math.PI)) + "deg)";
      const steps = 5;
      for (let s2 = 1; s2 <= steps; s2++) {
        const frac = s2 / steps;
        const hitX = fb.x + Math.cos(angle) * fb.armLen * frac;
        const hitY = fb.y + Math.sin(angle) * fb.armLen * frac;
        if (px + w > hitX - 6 && px < hitX + 6 &&
            py + h > hitY - 6 && py < hitY + 6) {
          if (hurtCooldown <= 0 && !gs.invincible) {
            const dmg = parseInt(fb.container.dataset.damage, 10);
            gs.health -= isNaN(dmg) ? 40 : dmg; hurtCooldown = 45;
            damageFx(); sfx("damage");
          }
          break;
        }
      }
    }

    if (hurtCooldown > 0) hurtCooldown--;

    if (gs.health <= 0) {
      loseLevel("Health hit zero.");
      return;
    }

    // ── coins ──
    for (let ci = 0; ci < ent.coins.length; ci++) {
      const c = ent.coins[ci];
      if (c.collected) continue;
      if (px + w > c.x && px < c.x + 16 &&
          py + h > c.y && py < c.y + 16) {
        c.collected = true;
        gs.coins += 10;
        c.el.style.display = "none";
        spawnPuff(c.x + 10, c.y + 12, 10, "coin");
        sfx("coin");
        updateHintBar();
      }
    }

    // ── gates (data-required stays live & editable — read each frame) ──
    let blockedByGate = false;
    let firstLocked = null;
    for (let gi = 0; gi < ent.gates.length; gi++) {
      const g = ent.gates[gi];
      const required = parseInt(g.el.dataset.required, 10) || 0;
      const unlocked = gs.godDoor || gs.coins >= required;
      g.el.classList.toggle("unlocked", unlocked);
      if (!unlocked) {
        if (firstLocked === null) firstLocked = g;
        if (px + w > g.x && px < g.x + g.w && vx > 0 && !gs.ghost) blockedByGate = true;
      }
    }
    if (blockedByGate && firstLocked) px = firstLocked.x - w;

    // ── goal ──
    if (px >= ent.goal.x - 10) {
      const idx = currentLevelIndex;
      const elapsed = (performance.now() - levelStartTime) / 1000;
      const prevBest = progress.best[idx];
      if (prevBest == null || elapsed < prevBest) {
        progress.best[idx] = Math.round(elapsed * 100) / 100;
      }
      if (progress.cleared.indexOf(idx) === -1) progress.cleared.push(idx);
      saveProgress();
      updateProgressUI();
      if (elapsed <= 10) unlockAchievement("speed");
      if (idx === 0) unlockAchievement("boot");
      sfx("goal");
      if (idx + 1 < LEVELS.length) {
        loadLevel(idx + 1);
      } else {
        unlockAchievement("clear");
        winGame();
      }
      return;
    }

    // ── render player (write only when values change) ──
    if (px !== pX) { pX = px; playerEl.style.left = px + "px"; }
    if (py !== pY) { pY = py; playerEl.style.top = py + "px"; }
    if (gs.size !== pS) {
      if (pS !== null) py += PLAYER_H * (pS - gs.size); // keep feet in place
      pS = gs.size;
      pY = py; playerEl.style.top = py + "px";
      playerEl.style.transform = "scale(" + gs.size + ")";
      playerEl.style.transformOrigin = "bottom center";
    }

    if (vx < 0) facing = -1; else if (vx > 0) facing = 1;
    let spriteName;
    if (!onGround) spriteName = "jump";
    else if (Math.abs(vx) > 0.05) {
      spriteName = (Math.floor(t / 5) % 2 === 0) ? "walkA" : "walkB";
    } else spriteName = "idle";
    const key = spriteName + (facing < 0 ? "L" : "R");
    if (key !== spriteDrawn) {
      spriteDrawn = key;
      drawPlayerSprite(playerCtx, SPRITES[spriteName], facing < 0);
    }

    // ── HUD (write only on change) ──
    const speedTxt = gs.speed.toFixed(1);
    const jumpTxt = gs.jumpPower.toFixed(1);
    const sizeTxt = gs.size.toFixed(2);
    const coinsTxt = String(gs.coins);
    const hp = Math.max(0, gs.health);
    const hpTxt = String(hp);

    if (speedTxt !== lastHud.speed) { lastHud.speed = speedTxt; hud.speed.textContent = speedTxt; }
    if (jumpTxt !== lastHud.jump) { lastHud.jump = jumpTxt; hud.jump.textContent = jumpTxt; }
    if (sizeTxt !== lastHud.size) { lastHud.size = sizeTxt; hud.size.textContent = sizeTxt; }
    if (coinsTxt !== lastHud.coins) { lastHud.coins = coinsTxt; hud.coins.textContent = coinsTxt; }
    if (hpTxt !== lastHud.health) {
      lastHud.health = hpTxt;
      hud.health.textContent = hpTxt;
      hud.bar.style.width = Math.min(100, hp) + "%";
      hud.bar.style.background =
        hp > 55 ? "linear-gradient(180deg,#7cff8a,#1fc93b)" :
        hp > 25 ? "linear-gradient(180deg,#ffe95c,#e9a400)" :
                  "linear-gradient(180deg,#ff9d7a,#e0241d)";
      hud.bar.classList.toggle("low", hp <= 25);
    }

    updateStatePanel();

    if (coinsTxt !== lastHud.coinsCheck) {
      lastHud.coinsCheck = coinsTxt;
      if (!hintRevealed) updateHintBar();
    }
  }

  updateManualBtn();
  updateProgressUI();
  renderAchievements();
  loadLevel(0);
  requestAnimationFrame(tick);
})();
