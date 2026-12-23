/* ════════════════════════════════════════════════════════════════════
   ROOTRUN — Game Core (Fixed-timestep, Non-Tech-Friendly UX)
   • World constants + LEVELS live in js/levels.js (plain globals).
   • Fixed 60 Hz simulation accumulator keeps speed identical on 60/120/144 Hz.
   • Coyote time, jump buffering, variable jump height, exact moving-platform carry.
   • Obstacles remain real DOM elements with live data-* attributes on purpose.
   ════════════════════════════════════════════════════════════════════ */
(function () {
  "use strict";

  /* ── physics & player constants ── */
  const GRAVITY = 0.9;
  const PLAYER_W = 28, PLAYER_H = 42;
  const FIXED_DT = 1000 / 60;
  const COYOTE_TICKS = 7;       // ~115ms grace period after leaving an edge
  const JUMP_BUFFER_TICKS = 8;  // ~133ms pre-landing jump buffer
  const MANUAL_LEVEL_INDEX = 2; // Level 3 (W1-3)
  const DEFAULT_SPEED = 4.4;
  const DEFAULT_JUMP = 18;
  const DEFAULT_SIZE = 1;

  function freshState() {
    const s = {
      speed: DEFAULT_SPEED,
      jumpPower: DEFAULT_JUMP,
      size: DEFAULT_SIZE,
      health: 100,
      coins: 0,
      invincible: false,
      gravity: 1,
      fly: false,
      ghost: false,
      godDoor: false,
    };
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

  /* ── saved progress (localStorage) ── */
  const STORAGE_KEY = "rootrun.progress.v1";
  function loadProgress() {
    let p = {};
    try { p = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}") || {}; } catch (_) { p = {}; }
    const cleared = Array.isArray(p.cleared) ? p.cleared : [];
    const maxFromCleared = cleared.length ? Math.min(LEVELS.length - 1, Math.max.apply(null, cleared) + 1) : 0;
    return {
      cleared: cleared,
      cheats: Array.isArray(p.cheats) ? p.cheats : [],
      hints: p.hints && typeof p.hints === "object" ? p.hints : {},
      best: p.best && typeof p.best === "object" ? p.best : {},
      clearMode: p.clearMode && typeof p.clearMode === "object" ? p.clearMode : {},
      edits: typeof p.edits === "number" ? p.edits : 0,
      hasEditedObstacle: !!p.hasEditedObstacle,
      achievements: Array.isArray(p.achievements) ? p.achievements : [],
      targetDestroyed: !!p.targetDestroyed,
      sound: p.sound !== false,
      music: !!p.music,
      casual: !!p.casual,
      maxReached: typeof p.maxReached === "number" ? Math.max(p.maxReached, maxFromCleared) : maxFromCleared,
      seenWelcome: !!p.seenWelcome,
    };
  }
  let progress = loadProgress();
  function saveProgress() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(progress)); } catch (_) {}
  }

  /* ── achievements ── */
  const ACHIEVEMENTS = [
    { id: "boot", name: "Boot Sequence", desc: "Complete Level 1." },
    { id: "hint", name: "Curious Mind", desc: "Buy your first hint." },
    { id: "hacker", name: "Code Breaker", desc: "Activate any secret code." },
    { id: "dom", name: "Rule Editor", desc: "Click and edit an obstacle on the stage." },
    { id: "sniper", name: "Target Practice", desc: "Destroy the Level 3 ? box." },
    { id: "commando", name: "Code Master", desc: "Use 6 different secret codes." },
    { id: "speed", name: "Speedrunner", desc: "Clear a level in under 10 seconds." },
    { id: "world3", name: "Gate Crasher", desc: "Reach World 3." },
    { id: "world7", name: "Night Shift", desc: "Reach World 7." },
    { id: "clear", name: "All Clear", desc: "Finish every level." },
  ];
  function hasAchievement(id) { return progress.achievements.indexOf(id) !== -1; }
  function unlockAchievement(id) {
    if (hasAchievement(id)) return;
    const a = ACHIEVEMENTS.find(x => x.id === id);
    if (!a) return;
    progress.achievements.push(id);
    saveProgress();
    showToast("Award unlocked: " + a.name, "ach");
    sfx("achieve");
    renderAchievements();
  }
  function resetProgress() {
    try { localStorage.removeItem(STORAGE_KEY); } catch (_) {}
    progress = loadProgress();
    hintsUnlocked = progress.hints;
    activeCheats.clear();
    targetDestroyed = false;
    storySeen.clear();
    updateManualBtn(false);
    if (manualBackdrop) manualBackdrop.classList.remove("show");
    saveProgress();
  }

  /* ── gentle Web Audio sound effects ── */
  let audioCtx = null;
  function ensureAudio(force) {
    if (!progress.sound && !force) return null;
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      try { audioCtx = new AC(); } catch (_) { return null; }
    }
    if (audioCtx.state === "suspended") audioCtx.resume();
    return audioCtx;
  }
  function tone(freq, start, dur, type, vol) {
    const ctx = audioCtx;
    if (!ctx) return;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type || "square";
    o.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, ctx.currentTime + start);
    g.gain.exponentialRampToValueAtTime(vol || 0.06, ctx.currentTime + start + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + start + dur);
    o.connect(g);
    g.connect(ctx.destination);
    o.start(ctx.currentTime + start);
    o.stop(ctx.currentTime + start + dur + 0.03);
  }
  function sfx(kind) {
    if (!progress.sound) return;
    const ctx = ensureAudio();
    if (!ctx) return;
    switch (kind) {
      case "coin": tone(988, 0, 0.06, "triangle", 0.08); tone(1319, 0.05, 0.1, "triangle", 0.07); break;
      case "jump": tone(370, 0, 0.07, "triangle", 0.06); tone(560, 0.04, 0.09, "triangle", 0.05); break;
      case "spring": tone(280, 0, 0.05, "triangle", 0.07); tone(520, 0.04, 0.08, "triangle", 0.07); tone(820, 0.09, 0.12, "triangle", 0.06); break;
      case "fire": tone(540, 0, 0.06, "triangle", 0.045); tone(260, 0.025, 0.075, "sawtooth", 0.03); break;
      case "hit": tone(220, 0, 0.07, "square", 0.05); break;
      case "target": tone(330, 0, 0.07, "triangle", 0.09); tone(440, 0.06, 0.07, "triangle", 0.09); tone(660, 0.12, 0.16, "triangle", 0.09); break;
      case "cheat": [523, 659, 784, 1047].forEach((f, i) => tone(f, i * 0.055, 0.12, "triangle", 0.08)); break;
      case "hint": tone(660, 0, 0.08, "triangle", 0.08); tone(880, 0.06, 0.14, "triangle", 0.08); break;
      case "goal": tone(523, 0, 0.09, "triangle", 0.08); tone(784, 0.07, 0.16, "triangle", 0.08); break;
      case "damage": tone(170, 0, 0.14, "sawtooth", 0.06); tone(100, 0.06, 0.18, "sawtooth", 0.06); break;
      case "ui": tone(620, 0, 0.035, "triangle", 0.04); break;
      case "achieve": [784, 988, 1319].forEach((f, i) => tone(f, i * 0.07, 0.15, "triangle", 0.08)); break;
      case "story": [262, 330, 392].forEach((f, i) => tone(f, i * 0.09, 0.2, "triangle", 0.06)); break;
      case "lose": tone(310, 0, 0.14, "sawtooth", 0.05); tone(240, 0.12, 0.16, "sawtooth", 0.05); tone(160, 0.26, 0.26, "sawtooth", 0.06); break;
      case "win": [523, 659, 784, 1047, 1319].forEach((f, i) => tone(f, i * 0.09, 0.2, "triangle", 0.08)); break;
    }
  }

  /* ── live simulation state ── */
  let currentLevelIndex = 0;
  let lvl = null;
  let ent = null;
  let px = 40, py = GROUND_Y - PLAYER_H, vx = 0, vy = 0, onGround = true;
  let coyoteTimer = 0;
  let jumpBufferTimer = 0;
  let jumpWasHeld = false;
  let keys = {};
  let running = true;
  let paused = false;
  let welcomeActive = true;
  let hurtCooldown = 0;
  let facing = 1;
  let playerCtx = null;
  let playerEl = null;
  let spriteDrawn = "";
  let pX = null, pY = null, pS = null;
  let simTick = 0;
  let lastShotT = -99;

  const TARGET = { x: 430, y: 54, w: 46, h: 46, hp: 3 };
  let targetEl = null;
  let targetPips = [];
  let targetTagEl = null;
  let targetHp = TARGET.hp;
  let targetBroken = false;
  let targetDestroyed = !!progress.targetDestroyed;
  let levelStartTime = 0;
  let manualLostThisDeath = false;
  const storySeen = new Set();
  const fallingTimers = new Map();
  let projectiles = [];
  let resetConfirmTimer = 0;
  let resetArmed = false;

  /* ── static UI refs ── */
  const stage = document.getElementById("stage");
  const stageFrame = document.getElementById("stage-frame");
  const stageFade = document.getElementById("stageFade");
  const stageBadgeCode = document.getElementById("stageBadgeCode");
  const stageBadgeName = document.getElementById("stageBadgeName");
  const levelChip = document.getElementById("levelChip");
  const targetHintChip = document.getElementById("targetHintChip");
  const hintText = document.getElementById("hintText");
  const hintCheatRow = document.getElementById("hintCheatRow");
  const hintCheat = document.getElementById("hintCheat");
  const hintUseBtn = document.getElementById("hintUseBtn");
  const hintCost = document.getElementById("hintCost");
  const hintBtn = document.getElementById("hintBtn");
  const levelStrip = document.getElementById("levelStrip");
  const welcomeOverlay = document.getElementById("welcomeOverlay");
  const pauseOverlay = document.getElementById("pauseOverlay");
  const pauseLevelName = document.getElementById("pauseLevelName");
  const loseOverlay = document.getElementById("loseOverlay");
  const loseReason = document.getElementById("loseReason");
  const loseManualNote = document.getElementById("loseManualNote");
  const goLevel3Btn = document.getElementById("goLevel3Btn");
  const winOverlay = document.getElementById("winOverlay");
  const musicBtn = document.getElementById("musicBtn");
  const musicLabel = document.getElementById("musicLabel");
  const casualCheck = document.getElementById("casualCheck");
  const aimReticle = document.getElementById("aimReticle");
  const sumTime = document.getElementById("sumTime");
  const sumLegit = document.getElementById("sumLegit");
  const sumAwards = document.getElementById("sumAwards");
  const sumEdits = document.getElementById("sumEdits");
  const copySummaryBtn = document.getElementById("copySummaryBtn");
  const pauseBtn = document.getElementById("pauseBtn");
  const resetTopBtn = document.getElementById("resetBtn");
  const soundBtn = document.getElementById("soundBtn");
  const soundLabel = document.getElementById("soundLabel");
  const stateToggleBtn = document.getElementById("stateToggleBtn");
  const manualBtn = document.getElementById("openManual");
  const manualTag = document.getElementById("manualTag");
  const manualBackdrop = document.getElementById("manualBackdrop");
  const manualCheatGrid = document.getElementById("manualCheatGrid");
  const achBackdrop = document.getElementById("achBackdrop");
  const achList = document.getElementById("achList");
  const achSummary = document.getElementById("achSummary");
  const achBadge = document.getElementById("achBadge");
  const progressBar = document.getElementById("progressBar");
  const progressText = document.getElementById("progressText");
  const toastStack = document.getElementById("toastStack");
  const cheatLine = document.getElementById("cheatLine");
  const cheatTyping = document.getElementById("cheatTyping");
  const statePanel = document.getElementById("statePanel");
  const resetProgressBtn = document.getElementById("resetProgressBtn");
  const resetConfirmNote = document.getElementById("resetConfirmNote");

  const hud = {
    speed: document.getElementById("rSpeed"),
    jump: document.getElementById("rJump"),
    size: document.getElementById("rSize"),
    coins: document.getElementById("rCoins"),
    tries: document.getElementById("rTries"),
    health: document.getElementById("rHealth"),
    bar: document.getElementById("healthBar"),
    barOuter: document.getElementById("healthBarOuter"),
  };
  let lastHud = { speed: "", jump: "", size: "", coins: "", health: "", coinsCheck: "" };
  let lastTriesLevel = -1;
  let levelTries = 1;
  let editedThisLevel = false;
  let cheatedThisLevel = false;
  let musicTimer = null;
  let musicStep = 0;

  /* ── optional gentle retro background chiptune loop (OFF by default) ── */
  const WORLD_MELODIES = [
    [262, 330, 392, 523, 392, 330, 294, 392], // W1 bright meadow
    [247, 294, 370, 494, 370, 294, 220, 330], // W2 pipeworks
    [220, 262, 330, 392, 440, 392, 330, 262], // W3 vault
    [196, 233, 294, 392, 294, 233, 175, 262], // W4 foundry
    [294, 370, 440, 587, 440, 370, 330, 440], // W5 sky mirage
    [175, 208, 262, 349, 262, 208, 165, 247], // W6 fortress
    [165, 196, 247, 330, 392, 330, 247, 196], // W7 core
  ];
  function stopMusic() {
    if (musicTimer) { clearInterval(musicTimer); musicTimer = null; }
  }
  function startMusic() {
    stopMusic();
    if (!progress.music) return;
    musicTimer = setInterval(() => {
      if (!progress.music || paused || !running || welcomeActive) return;
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!audioCtx) {
        try { audioCtx = new AC(); } catch (_) { return; }
      }
      if (audioCtx.state === "suspended") return;
      const wIdx = Math.min(WORLD_MELODIES.length - 1, Math.floor(currentLevelIndex / 3));
      const seq = WORLD_MELODIES[wIdx];
      const f = seq[musicStep % seq.length];
      tone(f, 0, 0.14, "triangle", 0.028);
      if (musicStep % 2 === 0) tone(f / 2, 0, 0.24, "sine", 0.024);
      musicStep += 1;
    }, 260);
  }
  function updateMusicBtn() {
    if (!musicBtn) return;
    musicBtn.setAttribute("aria-pressed", String(progress.music));
    if (musicLabel) musicLabel.textContent = progress.music ? "On" : "Music";
    musicBtn.title = progress.music ? "Turn off background music" : "Turn on gentle background music";
  }
  // Music has its own toggle, so resume audio on the first user gesture even when SFX are off.
  function resumeAudioForMusic() {
    if (progress.music) ensureAudio(true);
  }
  window.addEventListener("pointerdown", resumeAudioForMusic);
  window.addEventListener("keydown", resumeAudioForMusic);

  const stateFields = {};
  ["speed", "jumpPower", "size", "health", "coins", "invincible", "gravity", "fly", "ghost", "level", "godDoor"].forEach(k => {
    stateFields[k] = document.getElementById("sp" + k.charAt(0).toUpperCase() + k.slice(1));
  });
  const lastPanel = {};

  /* ── helpers ── */
  function el(cls, styleObj) {
    const d = document.createElement("div");
    if (cls) d.className = cls;
    if (styleObj) Object.assign(d.style, styleObj);
    return d;
  }

  function formatLevelName(raw) {
    const parts = raw.split(" // ");
    const code = parts[0] || "";
    const title = (parts[1] || "").toLowerCase().replace(/\b\w/g, m => m.toUpperCase());
    return { code: code, title: title };
  }

  function showToast(msg, cls) {
    if (!toastStack) return;
    // Keep at most 3 simultaneous toasts so they never pile up.
    while (toastStack.children.length >= 3) toastStack.firstChild.remove();
    const t = document.createElement("div");
    t.className = "hint-toast" + (cls ? " " + cls : "");
    t.textContent = msg;
    toastStack.appendChild(t);
    setTimeout(() => t.remove(), 2450);
  }

  function flashStageTransition() {
    if (!stageFade) return;
    stageFade.classList.add("on");
    requestAnimationFrame(() => {
      setTimeout(() => stageFade.classList.remove("on"), 40);
    });
  }

  /* ── cheats catalog (Nepali primary + English alias) ── */
  const CHEATS = [
    { code: "DHAN", alias: "HESOYAM", label: "Full Health + 10,000 Coins", apply: gs => { gs.health = 999; gs.coins += 10000; } },
    { code: "JYAN", alias: "ASPIRINE", label: "Full Health (999 HP)", apply: gs => { gs.health = 999; } },
    { code: "UDA", alias: "HOPTOIT", label: "Super Jump", apply: gs => { gs.jumpPower = 30; } },
    { code: "XITO", alias: "GOTTAGOFAST", label: "Super Speed", apply: gs => { gs.speed = 15; } },
    { code: "AMAR", alias: "GODMODE", label: "Take No Damage", apply: gs => { gs.invincible = true; } },
    { code: "SANO", alias: "SHRINKME", label: "Half Size (fit under pipes)", apply: gs => { gs.size = 0.5; } },
    { code: "AKASH", alias: "MOONWALK", label: "Low Gravity (floaty jumps)", apply: gs => { gs.gravity = 0.5; } },
    { code: "UDNA", alias: "ROCKETMAN", label: "Fly while holding Space", apply: gs => { gs.fly = true; } },
    { code: "BHOOT", alias: "GHOSTWALK", label: "Walk through gates & pipes", apply: gs => { gs.ghost = true; } },
    { code: "THULO", alias: "BIGHEAD", label: "Double Size", apply: gs => { gs.size = 2; } },
    { code: "PAISA", alias: "COINRAIN", label: "Add 500 Coins", apply: gs => { gs.coins += 500; } },
    { code: "SABAI", alias: "SANANDREAS", label: "Activate All Codes at once", all: true, apply: null },
  ];
  const activeCheats = new Set();
  let cheatBuffer = "";
  let cheatTimer = 0;
  let nearMissShown = false;

  function findSuggestedCheatFromTip(tip) {
    if (!tip) return null;
    const upper = tip.toUpperCase();
    return CHEATS.find(c => new RegExp("\\b" + c.code + "\\b").test(upper)) || null;
  }

  function findPrefixCheat(buffer) {
    if (!buffer || buffer.length < 2) return null;
    return CHEATS.find(c =>
      c.code.startsWith(buffer) || c.alias.startsWith(buffer)
    ) || null;
  }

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

  function findNearCheat(buffer) {
    for (const c of CHEATS) {
      for (const word of [c.code, c.alias]) {
        for (let len = word.length - 1; len <= word.length + 1; len++) {
          if (len < 2 || len > buffer.length) continue;
          const tail = buffer.slice(-len);
          if (len === word.length - 1 && word.indexOf(tail) === 0) continue;
          if (editDist1(tail, word)) return c;
        }
      }
    }
    return null;
  }

  function buildManualCheatGrid() {
    if (!manualCheatGrid) return;
    manualCheatGrid.innerHTML = "";
    CHEATS.forEach(c => {
      const row = document.createElement("div");
      row.className = "cheat-row";
      const info = document.createElement("div");
      info.className = "cheat-row-info";

      const words = document.createElement("div");
      words.className = "cheat-words";
      const prim = document.createElement("span");
      prim.className = "cheat-primary";
      prim.textContent = c.code;
      const alias = document.createElement("span");
      alias.className = "cheat-alias";
      alias.textContent = "or " + c.alias;
      words.appendChild(prim);
      words.appendChild(alias);

      const desc = document.createElement("span");
      desc.className = "cheat-desc";
      desc.textContent = c.label;
      info.appendChild(words);
      info.appendChild(desc);

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "cheat-run-btn";
      btn.textContent = "Use";
      btn.title = "Activate " + c.code + " on the current level";
      btn.addEventListener("click", () => {
        dismissWelcome();
        activateCheat(c);
        closeModal(manualBackdrop);
        if (paused) setPaused(false);
      });

      row.appendChild(info);
      row.appendChild(btn);
      manualCheatGrid.appendChild(row);
    });
  }

  /* ── progress, awards, sound, manual UI ── */
  function updateProgressUI() {
    const total = LEVELS.length;
    const done = progress.cleared.length;
    const pct = total ? Math.round((done / total) * 100) : 0;
    if (progressBar) progressBar.style.width = pct + "%";
    if (progressText) progressText.textContent = done + " / " + total;
    if (achBadge) achBadge.textContent = String(progress.achievements.length);
  }

  function renderAchievements() {
    if (!achList) return;
    achList.innerHTML = "";
    ACHIEVEMENTS.forEach(a => {
      const li = document.createElement("li");
      const unlocked = hasAchievement(a.id);
      li.className = "ach-item" + (unlocked ? " unlocked" : "");
      const dot = document.createElement("span");
      dot.className = "ach-dot";
      dot.setAttribute("aria-hidden", "true");
      const body = document.createElement("div");
      body.className = "ach-body";
      const name = document.createElement("b");
      name.textContent = a.name;
      const desc = document.createElement("span");
      desc.textContent = a.desc;
      body.appendChild(name);
      body.appendChild(desc);
      li.appendChild(dot);
      li.appendChild(body);
      achList.appendChild(li);
    });
    if (achSummary) achSummary.textContent = progress.achievements.length + " / " + ACHIEVEMENTS.length + " unlocked";
    if (achBadge) achBadge.textContent = String(progress.achievements.length);
  }

  function updateSoundBtn() {
    if (!soundBtn) return;
    soundBtn.setAttribute("aria-pressed", String(progress.sound));
    soundBtn.title = progress.sound ? "Mute sound effects" : "Unmute sound effects";
    if (soundLabel) soundLabel.textContent = progress.sound ? "On" : "Off";
  }

  function updateManualBtn(animate) {
    if (!manualBtn) return;
    const unlocked = targetDestroyed;
    manualBtn.disabled = !unlocked;
    manualBtn.setAttribute("aria-disabled", String(!unlocked));
    if (manualTag) {
      manualTag.textContent = unlocked ? "Open" : "Lv 3";
    }
    manualBtn.title = unlocked
      ? "Open Field Manual (stays unlocked until you die)"
      : "Destroy the ? box on Level 3 to unlock";
    if (animate && unlocked) {
      manualBtn.classList.remove("just-unlocked");
      void manualBtn.offsetWidth;
      manualBtn.classList.add("just-unlocked");
      setTimeout(() => manualBtn.classList.remove("just-unlocked"), 600);
    }
  }

  function updateTargetChip() {
    if (!targetHintChip) return;
    const show = currentLevelIndex === MANUAL_LEVEL_INDEX && !targetDestroyed && !targetBroken;
    targetHintChip.hidden = !show;
  }

  /* ── modal & pause helpers ── */
  function openModal(backdrop) {
    if (!backdrop) return;
    backdrop.classList.add("show");
    const closeBtn = backdrop.querySelector(".modal-close");
    if (closeBtn) closeBtn.focus();
  }
  function closeModal(backdrop) {
    if (!backdrop) return;
    backdrop.classList.remove("show");
  }
  function anyModalOpen() {
    return (manualBackdrop && manualBackdrop.classList.contains("show")) ||
           (achBackdrop && achBackdrop.classList.contains("show"));
  }

  function dismissWelcome() {
    if (!welcomeActive) return;
    welcomeActive = false;
    progress.seenWelcome = true;
    saveProgress();
    if (welcomeOverlay) welcomeOverlay.classList.remove("show");
  }

  function setPaused(next) {
    if (welcomeActive || !running) return;
    paused = !!next;
    if (pauseOverlay) pauseOverlay.classList.toggle("show", paused);
    if (pauseBtn) pauseBtn.setAttribute("aria-pressed", String(paused));
    if (pauseLevelName && lvl) {
      const f = formatLevelName(lvl.name);
      pauseLevelName.textContent = f.code + " — " + f.title;
    }
    if (paused) keys = {};
  }

  /* ── hint purchase system ── */
  let hintsUnlocked = progress.hints;
  let hintRevealed = false;
  let currentHintCheat = null;

  function renderHint() {
    const l = LEVELS[currentLevelIndex];
    hintText.textContent = l.hint;
    if (l.cheatTip) {
      hintCheatRow.hidden = false;
      hintCheat.textContent = "Code tip: " + l.cheatTip;
      currentHintCheat = findSuggestedCheatFromTip(l.cheatTip);
      if (hintUseBtn) {
        hintUseBtn.hidden = !currentHintCheat;
        if (currentHintCheat) hintUseBtn.textContent = "Apply " + currentHintCheat.code;
      }
    } else {
      hintCheatRow.hidden = true;
      hintCheat.textContent = "";
      currentHintCheat = null;
      if (hintUseBtn) hintUseBtn.hidden = true;
    }
    hintCost.textContent = "";
    hintBtn.disabled = true;
    hintBtn.textContent = "Unlocked";
  }

  if (hintUseBtn) {
    hintUseBtn.addEventListener("click", () => {
      if (!currentHintCheat) return;
      dismissWelcome();
      if (paused) setPaused(false);
      activateCheat(currentHintCheat);
    });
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
    spawnPuff(px + (PLAYER_W * gs.size) / 2, py + (PLAYER_H * gs.size) / 2, 12, "coin");
    showToast("Hint unlocked (-" + cost + " coins)");
    sfx("hint");
    unlockAchievement("hint");
  });

  function updateHintBar() {
    const l = LEVELS[currentLevelIndex];
    if (hintsUnlocked[currentLevelIndex]) {
      hintRevealed = true;
      renderHint();
    } else {
      hintRevealed = false;
      currentHintCheat = null;
      const cost = l.hintCost || 20;
      const gs = window.gameState;
      hintText.textContent = "Stuck? Collect coins to reveal a plain-English hint for this level.";
      hintCheatRow.hidden = true;
      hintCheat.textContent = "";
      if (hintUseBtn) hintUseBtn.hidden = true;
      hintCost.textContent = gs.coins + " / " + cost + " coins";
      hintBtn.disabled = gs.coins < cost;
      hintBtn.textContent = "Buy Hint (" + cost + ")";
    }
  }

  /* ── clickable level selector rail ── */
  function buildLevelStrip() {
    if (!levelStrip) return;
    levelStrip.innerHTML = "";
    LEVELS.forEach((l, i) => {
      const f = formatLevelName(l.name);
      const isCleared = progress.cleared.indexOf(i) !== -1;
      const isUnlocked = i <= Math.max(progress.maxReached, currentLevelIndex) || isCleared;

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "level-dot";
      if (i === currentLevelIndex) btn.classList.add("active");
      else if (isCleared) btn.classList.add("done");
      else if (!isUnlocked) btn.classList.add("locked");
      if (i === MANUAL_LEVEL_INDEX && !targetDestroyed) btn.classList.add("has-manual");
      if (progress.clearMode && progress.clearMode[i] === "legit") btn.classList.add("legit");

      btn.disabled = !isUnlocked;
      const parts = f.code.split("-");
      const worldSpan = document.createElement("span");
      worldSpan.className = "world-label";
      worldSpan.textContent = parts[0] || "";
      const numSpan = document.createElement("span");
      numSpan.className = "level-num";
      numSpan.textContent = parts[1] || String(i + 1);
      btn.appendChild(worldSpan);
      btn.appendChild(numSpan);

      let tip = f.code + " — " + f.title;
      if (progress.best[i] != null) tip += " · Best " + progress.best[i].toFixed(1) + "s";
      if (progress.clearMode && progress.clearMode[i]) tip += " (" + progress.clearMode[i] + ")";
      if (i === MANUAL_LEVEL_INDEX) tip += " [Manual ? box]";
      if (!isUnlocked) tip += " (locked)";
      btn.title = tip;
      btn.setAttribute("aria-label", tip);
      if (i === currentLevelIndex) btn.setAttribute("aria-current", "step");

      btn.addEventListener("click", () => {
        if (!isUnlocked || i === currentLevelIndex) return;
        dismissWelcome();
        setPaused(false);
        flashStageTransition();
        loadLevel(i);
        running = true;
        sfx("ui");
      });

      levelStrip.appendChild(btn);
      if (i === currentLevelIndex) {
        setTimeout(() => {
          btn.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
        }, 40);
      }
    });
  }

  /* ── pixel-art hero sprite ── */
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

  /* ── FX helpers ── */
  function spawnPuff(x, y, n, kind) {
    const colors =
      kind === "coin" ? ["#fff6c8", "#ffd23e", "#ff9d1f", "#ffffff"] :
      kind === "fire" ? ["#fff8c4", "#ffd23e", "#ff7a18", "#e0241d"] :
      kind === "ghost" ? ["#f2ffff", "#86f6ff", "#1ea2ff", "#6e68ff"] :
      kind === "cheat" ? ["#76ee9e", "#d6ffdd", "#f5b93b", "#ffffff"] :
      kind === "jump" ? ["#f2e3cb", "#d9bc93", "#b68c5c"] :
                        ["#efe4cf", "#cfc0a4", "#a89a80"];
    const reach = kind === "fire" ? 48 : kind === "ghost" ? 38 : kind === "coin" ? 28 : kind === "dust" ? 15 : 22;
    for (let i = 0; i < n; i++) {
      const p = document.createElement("i");
      p.className = kind === "fire" ? "fxp fire" : kind === "ghost" ? "fxp ghost" : "fxp";
      const ang = Math.random() * Math.PI * 2;
      const dist = reach * (0.45 + Math.random() * 0.9);
      const dx = Math.cos(ang) * dist;
      const dy = Math.sin(ang) * dist * 0.6 - (kind === "dust" ? 2 : kind === "ghost" ? 14 : 8);
      const size = (kind === "fire" || kind === "ghost") ? 3.5 + Math.random() * 3.5 :
                   kind === "coin" ? 2.5 + Math.random() * 2.5 : 2 + Math.random() * 2;
      p.style.setProperty("--dx", dx.toFixed(1) + "px");
      p.style.setProperty("--dy", dy.toFixed(1) + "px");
      p.style.width = p.style.height = size.toFixed(1) + "px";
      p.style.left = (x - size / 2) + "px";
      p.style.top = (y - size / 2) + "px";
      p.style.background = colors[(Math.random() * colors.length) | 0];
      p.style.animationDuration = (300 + Math.random() * 340).toFixed(0) + "ms";
      stage.appendChild(p);
      setTimeout(() => p.remove(), 800);
    }
  }

  function spawnRing(x, y, size, isGhost, isImpact) {
    const r = document.createElement("i");
    r.className = "fx-ring" + (isGhost ? " ghost" : "") + (isImpact ? " impact" : "");
    r.style.left = x + "px";
    r.style.top = y + "px";
    r.style.width = r.style.height = size + "px";
    stage.appendChild(r);
    setTimeout(() => r.remove(), 400);
  }

  function spawnTrailDot(x, y, isGhost) {
    const p = document.createElement("i");
    p.className = "fxp trail " + (isGhost ? "ghost" : "fire");
    const size = 4 + Math.random() * 4;
    const dx = (Math.random() - 0.5) * 14;
    const dy = (isGhost ? -10 : -8) + (Math.random() - 0.5) * 10;
    p.style.setProperty("--dx", dx.toFixed(1) + "px");
    p.style.setProperty("--dy", dy.toFixed(1) + "px");
    p.style.width = p.style.height = size.toFixed(1) + "px";
    p.style.left = (x - size / 2) + "px";
    p.style.top = (y - size / 2) + "px";
    p.style.background = isGhost
      ? (Math.random() > 0.4 ? "#86f6ff" : "#1ea2ff")
      : (Math.random() > 0.4 ? "#ffd844" : "#ff6a14");
    p.style.animationDuration = (200 + Math.random() * 140).toFixed(0) + "ms";
    stage.appendChild(p);
    setTimeout(() => p.remove(), 420);
  }

  function spawnGhostEcho(w, h) {
    const e = document.createElement("div");
    e.className = "ghost-echo";
    e.style.left = px + "px";
    e.style.top = py + "px";
    e.style.width = w + "px";
    e.style.height = h + "px";
    stage.appendChild(e);
    setTimeout(() => e.remove(), 460);
  }

  function clearProjectiles() {
    for (let i = 0; i < projectiles.length; i++) {
      if (projectiles[i].el && projectiles[i].el.parentNode) projectiles[i].el.remove();
    }
    projectiles = [];
  }

  function updateProjectiles() {
    for (let i = projectiles.length - 1; i >= 0; i--) {
      const p = projectiles[i];
      const prevX = p.x, prevY = p.y;
      p.x += p.vx;
      p.y += p.vy;
      p.life += 1;

      const hitAt = segmentHitsTarget(prevX, prevY, p.x, p.y);
      const outOfBounds = p.x < -20 || p.x > STAGE_W + 20 || p.y < -20 || p.y > STAGE_H + 20;
      const done = !!hitAt || outOfBounds || p.life >= p.maxLife;

      if (done) {
        const ix = hitAt ? hitAt.x : p.x;
        const iy = hitAt ? hitAt.y : p.y;
        spawnRing(ix, iy, p.ghost ? 34 : 36, p.ghost, true);
        if (hitAt) {
          hitTarget(ix, iy);
        } else {
          spawnPuff(ix, iy, 10, p.ghost ? "ghost" : "fire");
        }
        p.el.remove();
        projectiles.splice(i, 1);
        continue;
      }

      const wobble = Math.sin(p.life * 0.65) * 0.08 + 1;
      p.el.style.transform =
        "translate3d(" + (p.x - 9) + "px," + (p.y - 9) + "px,0) rotate(" +
        p.angleDeg + "deg) scale(" + wobble.toFixed(2) + ")";

      if (p.life % 4 === 0) {
        spawnTrailDot(p.x - p.dx * 12, p.y - p.dy * 12, p.ghost);
      }
    }
  }

  function fireCheatShots(x, y, count) {
    const dir = facing < 0 ? -1 : 1;
    for (let i = 0; i < count; i++) {
      const b = document.createElement("i");
      b.className = "cheat-shot";
      const size = 9 + Math.random() * 5;
      b.style.width = b.style.height = size.toFixed(1) + "px";
      b.style.left = (x - size / 2) + "px";
      b.style.top = (y + (Math.random() * 28 - 14)) + "px";
      b.style.setProperty("--sx", (dir * (120 + Math.random() * 190)).toFixed(0) + "px");
      b.style.setProperty("--sy", ((Math.random() - 0.5) * 140).toFixed(0) + "px");
      b.style.animationDuration = (460 + Math.random() * 240).toFixed(0) + "ms";
      stage.appendChild(b);
      setTimeout(() => b.remove(), 820);
    }
  }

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
    setTimeout(() => box.classList.add("out"), 3200);
    setTimeout(() => box.remove(), 3650);
  }

  function showStagePop(x, y, text) {
    const p = el("stage-pop", { left: x + "px", top: y + "px" });
    p.textContent = text;
    stageFrame.appendChild(p);
    setTimeout(() => p.remove(), 1450);
  }

  function syncTargetPips() {
    targetPips.forEach((pip, idx) => {
      pip.classList.toggle("spent", idx >= targetHp);
    });
    if (targetTagEl) {
      targetTagEl.textContent = targetHp === TARGET.hp ? "SHOOT 3x" : (targetHp + " LEFT");
    }
  }

  function segmentHitsTarget(x1, y1, x2, y2) {
    if (targetBroken || !targetEl) return null;
    const steps = Math.max(8, Math.ceil(Math.hypot(x2 - x1, y2 - y1) / 8));
    for (let i = 1; i <= steps; i++) {
      const f = i / steps;
      const x = x1 + (x2 - x1) * f;
      const y = y1 + (y2 - y1) * f;
      if (x >= TARGET.x - 8 && x <= TARGET.x + TARGET.w + 8 &&
          y >= TARGET.y - 8 && y <= TARGET.y + TARGET.h + 8) {
        return { x: x, y: y };
      }
    }
    return null;
  }

  function hitTarget(x, y) {
    if (targetBroken || !targetEl) return;
    targetHp -= 1;
    syncTargetPips();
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
      updateTargetChip();
      buildLevelStrip();
      targetEl.classList.add("broken");
      const mx = TARGET.x + TARGET.w / 2, my = TARGET.y + TARGET.h / 2;
      window.gameState.coins += 50;
      spawnPuff(mx, my, 24, "fire");
      spawnPuff(mx, my, 16, "coin");
      showStagePop(mx, my - 14, "UNLOCKED! +50 coins");
      showToast("Manual unlocked! Stays open until you die. (+50 coins)", "cheat");
      sfx("target");
      unlockAchievement("sniper");
      setTimeout(() => {
        if (targetEl) targetEl.style.display = "none";
        if (targetDestroyed && manualBackdrop) openModal(manualBackdrop);
      }, 450);
    } else {
      sfx("hit");
      showToast("Hit! " + targetHp + " more shot" + (targetHp === 1 ? "" : "s") + " to unlock the Manual");
    }
  }

  function demoFireball(targetX, targetY) {
    if (!running || paused || welcomeActive) return;
    const gs = window.gameState;
    const isGhost = !!gs.ghost || activeCheats.has("BHOOT");
    const cx = px + (PLAYER_W * gs.size) / 2;
    const cy = py + (PLAYER_H * gs.size) * 0.45;
    const hasTarget = typeof targetX === "number" && typeof targetY === "number";
    let dx = hasTarget ? targetX - cx : (facing < 0 ? -1 : 1);
    let dy = hasTarget ? targetY - cy : 0;
    const len = Math.hypot(dx, dy) || 1;
    dx /= len;
    dy /= len;
    facing = dx < 0 ? -1 : 1;

    const speed = 10.5;
    const maxDist = hasTarget ? Math.max(120, Math.min(Math.hypot(targetX - cx, targetY - cy) + 24, 560)) : 480;
    const maxLife = Math.ceil(maxDist / speed);
    const angleDeg = (Math.atan2(dy, dx) * 180 / Math.PI).toFixed(1);
    const sx = cx + dx * 14;
    const sy = cy + dy * 14;

    const b = document.createElement("i");
    b.className = "fireball" + (isGhost ? " ghost" : "");
    b.style.transform =
      "translate3d(" + (sx - 9) + "px," + (sy - 9) + "px,0) rotate(" + angleDeg + "deg)";
    stage.appendChild(b);

    projectiles.push({
      el: b,
      x: sx,
      y: sy,
      dx: dx,
      dy: dy,
      vx: dx * speed,
      vy: dy * speed,
      angleDeg: angleDeg,
      life: 0,
      maxLife: maxLife,
      ghost: isGhost,
    });

    spawnRing(sx, sy, 22, isGhost, false);
    spawnPuff(sx, sy, 5, isGhost ? "ghost" : "fire");
    sfx("fire");
  }

  function cheatBurst() {
    const gs = window.gameState;
    const cx = px + (PLAYER_W * gs.size) / 2;
    const cy = py + (PLAYER_H * gs.size) / 2;
    spawnPuff(cx, cy, 16, "cheat");
    spawnPuff(cx, cy, 14, "fire");
    fireCheatShots(cx, cy, 6);
  }

  function syncCheatFx() {
    if (!playerEl) return;
    playerEl.classList.toggle("fx-ghost", activeCheats.has("BHOOT"));
    playerEl.classList.toggle("fx-monster", activeCheats.has("THULO"));
    playerEl.classList.toggle("fx-amar", activeCheats.has("AMAR"));
  }

  function damageFx() {
    if (playerEl) {
      playerEl.classList.add("hurt");
      setTimeout(() => playerEl && playerEl.classList.remove("hurt"), 150);
    }
    stageFrame.classList.remove("shake");
    void stageFrame.offsetWidth;
    stageFrame.classList.add("shake");
    setTimeout(() => stageFrame.classList.remove("shake"), 300);
  }

  /* ── background decor ── */
  function addDecorations(dark) {
    if (dark) {
      const moon = el("deco-moon");
      stage.appendChild(moon);
    }
    [
      { left: 50, w: 160, h: 70, color: dark ? "#1a3a1a" : "#3a8c3a" },
      { left: 300, w: 120, h: 50, color: dark ? "#153015" : "#2d7a2d" },
      { left: 600, w: 180, h: 80, color: dark ? "#1a3a1a" : "#3a8c3a" },
      { left: 800, w: 100, h: 45, color: dark ? "#153015" : "#2d7a2d" },
    ].forEach(h => {
      stage.appendChild(el("deco-hill", {
        left: h.left + "px", width: h.w + "px", height: h.h + "px", background: h.color,
      }));
    });
    [
      { left: 160, w: 70, h: 25 },
      { left: 440, w: 90, h: 30 },
      { left: 720, w: 60, h: 22 },
    ].forEach(b => {
      const d = el("deco-bush", { left: b.left + "px" });
      const inner = document.createElement("div");
      inner.style.width = b.w + "px";
      inner.style.height = b.h + "px";
      d.appendChild(inner);
      stage.appendChild(d);
    });
  }

  /* ── level loading ── */
  function loadLevel(i) {
    currentLevelIndex = Math.max(0, Math.min(LEVELS.length - 1, i));
    lvl = LEVELS[currentLevelIndex];
    if (currentLevelIndex > progress.maxReached) {
      progress.maxReached = currentLevelIndex;
      saveProgress();
    }

    levelStartTime = performance.now();
    if (lastTriesLevel !== currentLevelIndex) {
      lastTriesLevel = currentLevelIndex;
      levelTries = 1;
    } else {
      levelTries += 1;
    }
    if (hud.tries) hud.tries.textContent = String(levelTries);
    editedThisLevel = false;
    cheatedThisLevel = false;
    closeObstacleEditor();
    clearProjectiles();
    stage.innerHTML = "";
    for (const tid of fallingTimers.values()) clearTimeout(tid);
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
    coyoteTimer = COYOTE_TICKS;
    jumpBufferTimer = 0;
    hurtCooldown = 0;
    lastHud = { speed: "", jump: "", size: "", coins: "", health: "", coinsCheck: "" };

    loseOverlay.classList.remove("show");
    if (pauseOverlay) pauseOverlay.classList.remove("show");
    paused = false;
    if (pauseBtn) pauseBtn.setAttribute("aria-pressed", "false");
    stageFrame.classList.toggle("dark", !!lvl.dark);
    const formatted = formatLevelName(lvl.name);
    const themeKey = (formatted.code.split("-")[0] || "W1").toLowerCase();
    for (let wn = 1; wn <= 7; wn++) stageFrame.classList.remove("theme-w" + wn);
    stageFrame.classList.add("theme-" + themeKey);
    if (levelChip) levelChip.textContent = formatted.code;
    if (stageBadgeCode) stageBadgeCode.textContent = formatted.code;
    if (stageBadgeName) stageBadgeName.textContent = formatted.title;

    addDecorations(!!lvl.dark);

    // Floating "?" target: spawns ONLY on Level 3 until destroyed.
    targetEl = null;
    targetPips = [];
    targetTagEl = null;
    targetHp = TARGET.hp;
    targetBroken = targetDestroyed;
    if (currentLevelIndex === MANUAL_LEVEL_INDEX && !targetDestroyed) {
      targetEl = el("cheat-target", {
        left: TARGET.x + "px", top: TARGET.y + "px",
        width: TARGET.w + "px", height: TARGET.h + "px",
      });
      targetTagEl = el("cheat-target-tag");
      targetTagEl.textContent = "SHOOT 3x";
      targetEl.appendChild(targetTagEl);

      const q = document.createElement("span");
      q.textContent = "?";
      targetEl.appendChild(q);

      const pips = el("cheat-target-pips");
      for (let p = 0; p < TARGET.hp; p++) {
        const dot = document.createElement("i");
        pips.appendChild(dot);
        targetPips.push(dot);
      }
      targetEl.appendChild(pips);
      targetEl.title = "Shoot me 3 times (click or press F) to unlock the Manual";
      stage.appendChild(targetEl);
    }
    updateTargetChip();

    ent = {
      platforms: lvl.platforms,
      spikes: [],
      conveyors: lvl.conveyors || [],
      tunnels: [lvl.tunnel, lvl.tunnel2, lvl.tunnel3].filter(Boolean),
      movingPlatforms: [],
      fallingBlocks: [],
      invisibles: [],
      movingSpikes: [],
      spikeBalls: [],
      fireBars: [],
      jumpPads: [],
      lasers: [],
      gates: [],
      coins: [],
      goal: lvl.goal,
    };

    lvl.platforms.forEach(p => {
      stage.appendChild(el("platform", {
        left: p.x + "px", top: p.y + "px", width: p.w + "px", height: p.h + "px",
      }));
    });

    (lvl.movingPlatforms || []).forEach((mp, idx) => {
      const d = el("moving-platform", {
        left: mp.x + "px", top: mp.y + "px", width: mp.w + "px", height: mp.h + "px",
      });
      d.dataset.idx = idx;
      d.dataset.baseX = mp.x;
      d.dataset.baseY = mp.y;
      d.dataset.moveX = mp.moveX || 0;
      d.dataset.moveY = mp.moveY || 0;
      d.dataset.speed = mp.speed;
      stage.appendChild(d);
      ent.movingPlatforms.push({
        el: d, baseX: mp.x, baseY: mp.y, curX: mp.x, curY: mp.y,
        moveX: mp.moveX || 0, moveY: mp.moveY || 0, speed: mp.speed,
        phase: mp.phase || 0, w: mp.w, h: mp.h,
      });
    });

    (lvl.jumpPads || []).forEach((jp, idx) => {
      const jw = jp.w || 34, jh = jp.h || 14;
      const d = el("jump-pad", {
        left: jp.x + "px", top: jp.y + "px", width: jw + "px", height: jh + "px",
      });
      d.dataset.idx = idx;
      d.dataset.power = String(jp.power || 24);
      d.title = "Click to edit bounce power (data-power)";
      stage.appendChild(d);
      ent.jumpPads.push({ el: d, x: jp.x, y: jp.y, w: jw, h: jh, cd: 0 });
    });

    (lvl.lasers || []).forEach((lz, idx) => {
      const lh = lz.h || 120;
      const d = el("laser", {
        left: lz.x + "px", top: lz.y + "px", height: lh + "px",
      });
      d.dataset.idx = idx;
      d.dataset.damage = String(lz.damage != null ? lz.damage : 60);
      d.title = "Click to edit laser damage (data-damage)";
      d.appendChild(el("laser-beam"));
      stage.appendChild(d);
      ent.lasers.push({
        el: d, x: lz.x, y: lz.y, w: 10, h: lh,
        period: lz.period || 130, offset: lz.offset || 0,
      });
    });

    (lvl.fallingBlocks || []).forEach((fb, idx) => {
      const d = el("falling-block", {
        left: fb.x + "px", top: fb.y + "px", width: fb.w + "px", height: fb.h + "px",
      });
      d.dataset.idx = idx;
      d.dataset.delay = fb.delay;
      d.dataset.fallen = "false";
      stage.appendChild(d);
      ent.fallingBlocks.push({
        el: d, x: fb.x, y: fb.y, w: fb.w, h: fb.h, delay: fb.delay, fallen: false,
      });
    });

    (lvl.conveyors || []).forEach((c, idx) => {
      const d = el("conveyor" + (c.dir === "left" ? " left" : ""), {
        left: c.x + "px", top: c.y + "px", width: c.w + "px", height: c.h + "px",
      });
      d.dataset.idx = idx;
      stage.appendChild(d);
    });

    (lvl.invisiblePlatforms || []).forEach((ip, idx) => {
      const d = el("invisible-platform", {
        left: ip.x + "px", top: ip.y + "px", width: ip.w + "px", height: ip.h + "px",
      });
      d.dataset.idx = idx;
      d.dataset.revealed = "false";
      stage.appendChild(d);
      ent.invisibles.push({ el: d, x: ip.x, y: ip.y, w: ip.w, h: ip.h, revealed: false });
    });

    (lvl.spikes || []).forEach(s => {
      const d = el("spike", {
        left: s.x + "px", top: s.y + "px", width: s.w + "px", height: s.h + "px",
      });
      d.dataset.damage = "100";
      d.title = "Click to edit damage";
      stage.appendChild(d);
      ent.spikes.push({ el: d, x: s.x, y: s.y, w: s.w, h: s.h });
    });

    (lvl.movingSpikes || []).forEach((s, idx) => {
      const d = el("spike", {
        left: s.baseX + "px", top: s.y + "px", width: s.w + "px", height: s.h + "px",
      });
      d.dataset.idx = idx;
      d.dataset.damage = "34";
      d.title = "Click to edit damage";
      stage.appendChild(d);
      ent.movingSpikes.push({
        el: d, baseX: s.baseX, range: s.range, speedMul: s.speedMul,
        y: s.y, w: s.w, h: s.h,
      });
    });

    (lvl.spikeBalls || []).forEach((sb, idx) => {
      const d = el("spike-ball", { left: sb.baseX + "px", top: sb.y + "px" });
      d.dataset.idx = idx;
      d.dataset.damage = "50";
      d.title = "Click to edit damage";
      stage.appendChild(d);
      ent.spikeBalls.push({
        el: d, baseX: sb.baseX, range: sb.range, speed: sb.speed,
        phase: sb.phase || 0, y: sb.y, w: sb.w, h: sb.h,
      });
    });

    (lvl.fireBars || []).forEach((fb, idx) => {
      const container = el("fire-bar", {
        left: fb.x + "px", top: fb.y + "px", position: "absolute", width: "0", height: "0",
      });
      container.dataset.idx = idx;
      container.dataset.armLen = fb.armLen;
      container.dataset.speed = fb.speed;
      container.dataset.damage = "40";
      container.title = "Click to edit damage";
      container.appendChild(el("fire-bar-pivot"));
      const arm = el("fire-bar-arm", { width: fb.armLen + "px" });
      container.appendChild(arm);
      stage.appendChild(container);
      ent.fireBars.push({
        container: container, arm: arm, x: fb.x, y: fb.y,
        armLen: fb.armLen, speed: fb.speed,
      });
    });

    (lvl.coins || []).forEach((c, idx) => {
      const d = el("coin", { left: c.x + "px", top: c.y + "px" });
      d.dataset.idx = idx;
      stage.appendChild(d);
      ent.coins.push({ el: d, x: c.x, y: c.y, collected: false });
    });

    [lvl.tunnel, lvl.tunnel2, lvl.tunnel3].forEach(t => {
      if (!t) return;
      stage.appendChild(el("tunnel-block", {
        left: t.x + "px", width: t.w + "px", height: t.openingTop + "px",
      }));
    });

    function addGate(g) {
      if (!g) return;
      const floorPlat = lvl.platforms.find(p => p.x <= g.x + g.w && p.x + p.w >= g.x);
      const gateBottom = floorPlat ? floorPlat.y : GROUND_Y;
      const gateEl = el("gate", {
        left: g.x + "px", top: "0px", width: g.w + "px", height: gateBottom + "px",
      });
      gateEl.dataset.required = g.required;
      gateEl.title = "Click to edit coins required";
      const label = el("gate-label");
      label.textContent = g.required + " coins";
      gateEl.appendChild(label);
      stage.appendChild(gateEl);
      ent.gates.push({ el: gateEl, x: g.x, w: g.w, required: g.required });
    }
    addGate(lvl.gate);
    addGate(lvl.gate2);
    addGate(lvl.gate3);

    // Subtle first-time "Click me" callout until player edits an obstacle once.
    if (!progress.hasEditedObstacle) {
      if (currentLevelIndex === 0 && ent.spikes.length > 0) {
        const sp = ent.spikes[0];
        const tip = el("click-me-hint", { left: (sp.x + sp.w / 2) + "px", top: (sp.y - 26) + "px" });
        tip.textContent = "Click spike to edit";
        stage.appendChild(tip);
      } else if (ent.gates.length > 0 && currentLevelIndex <= 6) {
        const gt = ent.gates[0];
        const tip = el("click-me-hint", { left: (gt.x + gt.w / 2) + "px", top: "36px" });
        tip.textContent = "Click gate to edit";
        stage.appendChild(tip);
      }
    }

    stage.appendChild(el("goal", {
      left: lvl.goal.x + "px", top: "0px", height: (lvl.goal.y || GROUND_Y) + "px",
    }));

    playerEl = el("", { left: "0px", top: "0px" });
    playerEl.id = "player";
    playerEl.style.transform = "translate3d(" + px + "px," + py + "px,0)";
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
    updateHud(window.gameState);

    const nameParts = formatted.code.split("-");
    const worldKey = nameParts[0];
    const worldNum = parseInt(worldKey.slice(1), 10) || 1;
    if (worldNum >= 3) unlockAchievement("world3");
    if (worldNum >= 7) unlockAchievement("world7");
    if (!welcomeActive && nameParts[1] === "1" && WORLD_STORY[worldKey] && !storySeen.has(worldKey)) {
      storySeen.add(worldKey);
      showWorldStory(WORLD_STORY[worldKey]);
    }
  }

  /* ── overlays ── */
  function loseLevel(reason) {
    manualLostThisDeath = false;
    if (targetDestroyed && !progress.casual) {
      targetDestroyed = false;
      progress.targetDestroyed = false;
      saveProgress();
      updateManualBtn(false);
      closeModal(manualBackdrop);
      manualLostThisDeath = true;
      showToast("Manual locked again. Break the Level 3 ? box to unlock.", "warn");
    }
    if (loseManualNote) loseManualNote.hidden = !manualLostThisDeath;
    if (goLevel3Btn) goLevel3Btn.hidden = !(manualLostThisDeath && currentLevelIndex !== MANUAL_LEVEL_INDEX);
    loseReason.textContent = reason;
    loseOverlay.classList.add("show");
    if (aimReticle) aimReticle.hidden = true;
    running = false;
    paused = false;
    sfx("lose");
  }

  function populateRunSummary() {
    let totalSec = 0;
    let legitCount = 0;
    LEVELS.forEach((_, idx) => {
      if (progress.best[idx] != null) totalSec += progress.best[idx];
      if (progress.clearMode && progress.clearMode[idx] === "legit") legitCount += 1;
    });
    if (sumTime) sumTime.textContent = totalSec.toFixed(1) + "s";
    if (sumLegit) sumLegit.textContent = legitCount + " / " + LEVELS.length;
    if (sumAwards) sumAwards.textContent = progress.achievements.length + " / " + ACHIEVEMENTS.length;
    if (sumEdits) sumEdits.textContent = String(progress.edits || 0);
  }

  function winGame() {
    populateRunSummary();
    winOverlay.classList.add("show");
    if (aimReticle) aimReticle.hidden = true;
    running = false;
    paused = false;
    sfx("win");
  }

  function jumpToLevel(n) {
    const idx = Math.max(1, Math.min(LEVELS.length, n)) - 1;
    dismissWelcome();
    flashStageTransition();
    loadLevel(idx);
    running = true;
    showToast("Jumped to Level " + (idx + 1) + ": " + formatLevelName(LEVELS[idx].name).title);
  }

  /* ── cheat typing & live state ── */
  function updateCheatTyping() {
    if (!cheatTyping) return;
    if (!cheatBuffer) {
      cheatTyping.hidden = true;
      cheatTyping.innerHTML = "";
      return;
    }
    cheatTyping.hidden = false;
    cheatTyping.innerHTML = "";
    const typed = document.createElement("span");
    typed.textContent = cheatBuffer.slice(-14);
    cheatTyping.appendChild(typed);
    const sug = findPrefixCheat(cheatBuffer);
    if (sug) {
      const hint = document.createElement("small");
      hint.textContent = "-> " + sug.code;
      cheatTyping.appendChild(hint);
    }
  }

  function cheatFlash() {
    stageFrame.classList.remove("cheat-flash");
    void stageFrame.offsetWidth;
    stageFrame.classList.add("cheat-flash");
    setTimeout(() => stageFrame.classList.remove("cheat-flash"), 500);
  }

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
    if (stateToggleBtn) stateToggleBtn.setAttribute("aria-pressed", String(!statePanel.hidden));
    if (!statePanel.hidden) updateStatePanel();
  }

  function disableCheat(code) {
    activeCheats.delete(code);
    const gs = window.gameState;
    switch (code) {
      case "UDA": gs.jumpPower = DEFAULT_JUMP; break;
      case "XITO": gs.speed = lvl && lvl.speedLock ? lvl.speedLock : DEFAULT_SPEED; break;
      case "AMAR": gs.invincible = false; break;
      case "SANO":
      case "THULO": gs.size = DEFAULT_SIZE; break;
      case "AKASH": gs.gravity = 1; break;
      case "UDNA": gs.fly = false; break;
      case "BHOOT": gs.ghost = false; break;
    }
    syncCheatFx();
    updateCheatLine();
    updateHud(gs);
    sfx("ui");
    showToast("Turned off " + code);
  }

  function updateCheatLine() {
    if (!cheatLine) return;
    if (activeCheats.size === 0) {
      cheatLine.hidden = true;
      cheatLine.innerHTML = "";
      return;
    }
    cheatLine.hidden = false;
    cheatLine.innerHTML = "";
    const lbl = document.createElement("span");
    lbl.className = "cheat-line-label";
    lbl.textContent = "Active (click to disable):";
    cheatLine.appendChild(lbl);
    activeCheats.forEach(code => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "cheat-chip";
      chip.title = "Turn off " + code;
      chip.textContent = code + " ";
      const x = document.createElement("span");
      x.textContent = "×";
      chip.appendChild(x);
      chip.addEventListener("click", () => disableCheat(code));
      cheatLine.appendChild(chip);
    });
  }

  function applyCheat(cheat) {
    activeCheats.add(cheat.code);
    cheatedThisLevel = true;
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
      updateHud(window.gameState);
      showToast("Code active: " + cheat.code + " — All powers ON", "cheat");
      return;
    }
    applyCheat(cheat);
    syncCheatFx();
    cheatBurst();
    updateCheatLine();
    updateHud(window.gameState);
    showToast("Code active: " + cheat.code + " — " + cheat.label, "cheat");
  }

  function resetCheats() {
    if (activeCheats.size > 0) showToast("Codes reset for the new level");
    activeCheats.clear();
    cheatBuffer = "";
    nearMissShown = false;
    clearTimeout(cheatTimer);
    syncCheatFx();
    updateCheatTyping();
    updateCheatLine();
  }

  /* ── pointer aiming & friendly rule editor ── */
  let mouseDown = false;
  let aimX = 0, aimY = 0;
  function pointerWorld(e) {
    const r = stage.getBoundingClientRect();
    return {
      x: (e.clientX - r.left) * (STAGE_W / r.width),
      y: (e.clientY - r.top) * (STAGE_H / r.height),
    };
  }

  let obstacleEditor = null;
  function closeObstacleEditor() {
    if (obstacleEditor) { obstacleEditor.remove(); obstacleEditor = null; }
  }
  function openObstacleEditor(targetObj, e) {
    closeObstacleEditor();
    const isGate = targetObj.classList.contains("gate");
    const isPad = targetObj.classList.contains("jump-pad");
    const attr = isGate ? "required" : isPad ? "power" : "damage";
    const cur = targetObj.dataset[attr] != null ? targetObj.dataset[attr] : "0";
    const p = pointerWorld(e);

    const box = el("obstacle-editor", {
      left: Math.max(10, Math.min(STAGE_W - 260, p.x + 12)) + "px",
      top: Math.max(10, Math.min(STAGE_H - 135, p.y - 54)) + "px",
    });

    const head = el("oe-head");
    const titleWrap = document.createElement("div");
    const title = el("oe-title");
    title.textContent = isGate ? "Coins needed to open gate" : isPad ? "Bounce launch power" : "Damage on hit (HP)";
    const attrNote = el("oe-attr");
    attrNote.textContent = isGate ? "data-required" : isPad ? "data-power" : "data-damage";
    titleWrap.appendChild(title);
    titleWrap.appendChild(attrNote);

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "oe-close";
    closeBtn.textContent = "×";
    closeBtn.setAttribute("aria-label", "Close editor");
    head.appendChild(titleWrap);
    head.appendChild(closeBtn);

    const row = el("oe-row");
    const input = document.createElement("input");
    input.type = "number";
    input.min = "0";
    input.value = cur;
    input.className = "oe-input";
    const applyBtn = document.createElement("button");
    applyBtn.type = "button";
    applyBtn.className = "oe-apply";
    applyBtn.textContent = "Apply";
    row.appendChild(input);
    row.appendChild(applyBtn);

    const quick = el("oe-quick");
    const presets = isGate ? [0, 10, 50, 500] : isPad ? [14, 22, 30, 42] : [0, 10, 50, 100];
    presets.forEach(num => {
      const qb = document.createElement("button");
      qb.type = "button";
      qb.textContent = String(num);
      qb.addEventListener("click", () => {
        input.value = String(num);
        commit();
      });
      quick.appendChild(qb);
    });

    const commit = () => {
      const val = parseInt(input.value, 10);
      if (isNaN(val) || val < 0) { showToast("Enter 0 or a higher number", "warn"); return; }
      targetObj.dataset[attr] = String(val);
      if (isGate) {
        const gl = targetObj.querySelector(".gate-label");
        if (gl) gl.textContent = val + " coins";
        showToast("Gate now requires " + val + " coins", "cheat");
      } else if (isPad) {
        showToast("Jump pad power set to " + val, "cheat");
      } else {
        showToast("Hazard damage set to " + val, "cheat");
      }
      editedThisLevel = true;
      progress.edits = (progress.edits || 0) + 1;
      progress.hasEditedObstacle = true;
      saveProgress();
      stage.querySelectorAll(".click-me-hint").forEach(elHint => elHint.remove());
      spawnPuff(p.x, p.y, 10, "cheat");
      sfx("ui");
      unlockAchievement("dom");
      closeObstacleEditor();
    };

    applyBtn.addEventListener("click", commit);
    closeBtn.addEventListener("click", closeObstacleEditor);
    input.addEventListener("keydown", ev => {
      ev.stopPropagation();
      if (ev.key === "Enter") commit();
      if (ev.key === "Escape") closeObstacleEditor();
    });
    box.addEventListener("pointerdown", ev => ev.stopPropagation());

    box.appendChild(head);
    box.appendChild(row);
    box.appendChild(quick);
    stageFrame.appendChild(box);
    obstacleEditor = box;
    input.focus();
    input.select();
  }

  stage.addEventListener("pointerdown", e => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    ensureAudio();
    if (welcomeActive || paused || !running) return;
    const editable = e.target.closest && e.target.closest(".gate, .spike, .spike-ball, .fire-bar, .jump-pad, .laser");
    if (editable) {
      e.preventDefault();
      openObstacleEditor(editable, e);
      return;
    }
    closeObstacleEditor();
    e.preventDefault();
    mouseDown = true;
    const p = pointerWorld(e);
    aimX = p.x; aimY = p.y;
    if (simTick - lastShotT >= 8) {
      lastShotT = simTick;
      demoFireball(aimX, aimY);
    }
    if (stage.setPointerCapture) {
      try { stage.setPointerCapture(e.pointerId); } catch (_) {}
    }
  });
  stage.addEventListener("pointermove", e => {
    const p = pointerWorld(e);
    aimX = p.x; aimY = p.y;
    if (aimReticle && !welcomeActive && !paused && running && e.pointerType !== "touch") {
      aimReticle.hidden = false;
      aimReticle.style.left = p.x + "px";
      aimReticle.style.top = p.y + "px";
      aimReticle.classList.toggle("ghost", !!(window.gameState.ghost || activeCheats.has("BHOOT")));
    }
  });
  stage.addEventListener("pointerup", () => { mouseDown = false; });
  stage.addEventListener("pointercancel", () => { mouseDown = false; });
  stage.addEventListener("pointerleave", () => {
    mouseDown = false;
    if (aimReticle) aimReticle.hidden = true;
  });

  /* ── keyboard input ── */
  document.addEventListener("keydown", e => {
    if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA")) return;
    ensureAudio();
    const k = e.key.toLowerCase();

    if (e.key === "Escape") {
      if (obstacleEditor) { closeObstacleEditor(); return; }
      if (manualBackdrop && manualBackdrop.classList.contains("show")) { closeModal(manualBackdrop); return; }
      if (achBackdrop && achBackdrop.classList.contains("show")) { closeModal(achBackdrop); return; }
      if (!welcomeActive && running) { setPaused(!paused); return; }
    }

    if (welcomeActive) {
      if (e.key === " " || e.key === "Enter" || k === "arrowright" || k === "d") {
        e.preventDefault();
        dismissWelcome();
        sfx("ui");
      }
      return;
    }

    if (!running && loseOverlay.classList.contains("show")) {
      if (e.key === " " || e.key === "Enter") {
        e.preventDefault();
        loadLevel(currentLevelIndex);
        running = true;
      }
      return;
    }

    if (!running && winOverlay.classList.contains("show")) {
      if (e.key === " " || e.key === "Enter") {
        e.preventDefault();
        winOverlay.classList.remove("show");
        loadLevel(0);
        running = true;
      }
      return;
    }

    if (e.key === "`" && !e.repeat) {
      e.preventDefault();
      toggleStatePanel();
      return;
    }

    if (anyModalOpen() || paused) return;

    keys[k] = true;
    if (e.key === " " || e.key === "ArrowUp" || e.key === "ArrowDown") e.preventDefault();

    if ((e.key === " " || k === "arrowup" || k === "w") && !e.repeat) {
      jumpBufferTimer = JUMP_BUFFER_TICKS;
    }

    if (k === "f" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      if (simTick - lastShotT >= 8) { lastShotT = simTick; demoFireball(); }
      return;
    }

    if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.repeat && /^[a-z]$/.test(k)) {
      cheatBuffer += k.toUpperCase();
      if (cheatBuffer.length > 32) cheatBuffer = cheatBuffer.slice(-32);
      updateCheatTyping();
      clearTimeout(cheatTimer);
      cheatTimer = setTimeout(() => { cheatBuffer = ""; nearMissShown = false; updateCheatTyping(); }, 3200);
      const matched = CHEATS.find(c => cheatBuffer.endsWith(c.code) || cheatBuffer.endsWith(c.alias));
      if (matched) {
        cheatBuffer = "";
        nearMissShown = false;
        clearTimeout(cheatTimer);
        updateCheatTyping();
        activateCheat(matched);
        return;
      }
      if (!nearMissShown && cheatBuffer.length >= 2) {
        const suggestion = findNearCheat(cheatBuffer);
        if (suggestion) {
          nearMissShown = true;
          sfx("ui");
          showToast("Close! Did you mean " + suggestion.code + "?", "warn");
        }
      }
    }

    if (k === "r" && cheatBuffer === "" && !e.ctrlKey && !e.metaKey) {
      flashStageTransition();
      loadLevel(currentLevelIndex);
      running = true;
    }
  });
  document.addEventListener("keyup", e => { keys[e.key.toLowerCase()] = false; });
  window.addEventListener("blur", () => { keys = {}; mouseDown = false; });

  /* ── touch / on-screen buttons ── */
  document.querySelectorAll(".touch-btn[data-key]").forEach(btn => {
    const keyName = btn.dataset.key;
    const press = ev => {
      ev.preventDefault();
      ensureAudio();
      dismissWelcome();
      keys[keyName] = true;
      if (keyName === " ") jumpBufferTimer = JUMP_BUFFER_TICKS;
      btn.classList.add("pressed");
    };
    const release = () => {
      keys[keyName] = false;
      btn.classList.remove("pressed");
    };
    btn.addEventListener("pointerdown", press);
    btn.addEventListener("pointerup", release);
    btn.addEventListener("pointercancel", release);
    btn.addEventListener("pointerleave", release);
  });
  const touchFireBtn = document.getElementById("touchFireBtn");
  if (touchFireBtn) {
    touchFireBtn.addEventListener("pointerdown", ev => {
      ev.preventDefault();
      ensureAudio();
      dismissWelcome();
      if (simTick - lastShotT >= 8) { lastShotT = simTick; demoFireball(); }
    });
  }

  /* ── UI button listeners ── */
  const startBtn = document.getElementById("startBtn");
  if (startBtn) startBtn.addEventListener("click", () => {
    ensureAudio();
    dismissWelcome();
    sfx("ui");
    if (lvl && WORLD_STORY[lvl.name.split(" // ")[0].split("-")[0]]) {
      const wk = lvl.name.split(" // ")[0].split("-")[0];
      if (!storySeen.has(wk)) { storySeen.add(wk); showWorldStory(WORLD_STORY[wk]); }
    }
  });
  const howToBtn = document.getElementById("howToBtn");
  if (howToBtn) howToBtn.addEventListener("click", () => {
    ensureAudio();
    showToast("Run, jump, click spikes/gates to edit them, and break the Level 3 ? box for the Manual.");
    dismissWelcome();
    sfx("ui");
  });

  if (pauseBtn) pauseBtn.addEventListener("click", () => {
    ensureAudio();
    if (welcomeActive) return;
    setPaused(!paused);
    sfx("ui");
  });
  const resumeBtn = document.getElementById("resumeBtn");
  if (resumeBtn) resumeBtn.addEventListener("click", () => { setPaused(false); sfx("ui"); });
  const pauseRetryBtn = document.getElementById("pauseRetryBtn");
  if (pauseRetryBtn) pauseRetryBtn.addEventListener("click", () => {
    flashStageTransition();
    loadLevel(currentLevelIndex);
    running = true;
    sfx("ui");
  });
  if (resetTopBtn) resetTopBtn.addEventListener("click", () => {
    ensureAudio();
    dismissWelcome();
    flashStageTransition();
    loadLevel(currentLevelIndex);
    running = true;
    sfx("ui");
  });
  if (stateToggleBtn) stateToggleBtn.addEventListener("click", () => {
    ensureAudio();
    toggleStatePanel();
    sfx("ui");
  });

  document.getElementById("retryBtn").addEventListener("click", () => {
    flashStageTransition();
    loadLevel(currentLevelIndex);
    running = true;
  });
  if (goLevel3Btn) goLevel3Btn.addEventListener("click", () => {
    flashStageTransition();
    loadLevel(MANUAL_LEVEL_INDEX);
    running = true;
  });
  document.getElementById("playAgainBtn").addEventListener("click", () => {
    winOverlay.classList.remove("show");
    flashStageTransition();
    loadLevel(0);
    running = true;
  });

  if (manualBtn) manualBtn.addEventListener("click", () => {
    if (!targetDestroyed) return;
    openModal(manualBackdrop);
    sfx("ui");
  });
  document.getElementById("closeManual").addEventListener("click", () => closeModal(manualBackdrop));
  if (manualBackdrop) manualBackdrop.addEventListener("click", e => {
    if (e.target === manualBackdrop) closeModal(manualBackdrop);
  });

  // Manual tabs
  document.querySelectorAll(".modal-tab[data-tab]").forEach(tab => {
    tab.addEventListener("click", () => {
      const target = tab.dataset.tab;
      document.querySelectorAll(".modal-tab").forEach(t => {
        const active = t === tab;
        t.classList.toggle("active", active);
        t.setAttribute("aria-selected", String(active));
      });
      document.querySelectorAll(".modal-panel").forEach(panel => {
        panel.hidden = panel.dataset.panel !== target;
      });
    });
  });

  updateMusicBtn();
  if (musicBtn) musicBtn.addEventListener("click", () => {
    progress.music = !progress.music;
    saveProgress();
    updateMusicBtn();
    if (progress.music) { ensureAudio(true); startMusic(); }
    else stopMusic();
  });

  if (casualCheck) {
    casualCheck.checked = !!progress.casual;
    casualCheck.addEventListener("change", () => {
      progress.casual = casualCheck.checked;
      saveProgress();
      showToast(progress.casual ? "Casual mode ON — Manual stays unlocked on death" : "Casual mode OFF — Manual locks on death");
    });
  }

  if (copySummaryBtn) copySummaryBtn.addEventListener("click", () => {
    const summaryText =
      "ROOTRUN ALL CLEAR — " + (sumTime ? sumTime.textContent : "") +
      " | Legit: " + (sumLegit ? sumLegit.textContent : "") +
      " | Awards: " + (sumAwards ? sumAwards.textContent : "") +
      " | Rules edited: " + (sumEdits ? sumEdits.textContent : "");
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(summaryText).then(
        () => showToast("Summary copied!", "cheat"),
        () => showToast(summaryText)
      );
    } else {
      showToast(summaryText);
    }
  });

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
    openModal(achBackdrop);
    sfx("ui");
  });
  const closeAchBtn = document.getElementById("closeAch");
  if (closeAchBtn) closeAchBtn.addEventListener("click", () => closeModal(achBackdrop));
  if (achBackdrop) achBackdrop.addEventListener("click", e => {
    if (e.target === achBackdrop) closeModal(achBackdrop);
  });

  // Two-step reset progress confirmation (safe for non-tech users)
  if (resetProgressBtn) resetProgressBtn.addEventListener("click", () => {
    if (!resetArmed) {
      resetArmed = true;
      if (resetConfirmNote) resetConfirmNote.hidden = false;
      resetProgressBtn.textContent = "Confirm Reset";
      clearTimeout(resetConfirmTimer);
      resetConfirmTimer = setTimeout(() => {
        resetArmed = false;
        if (resetConfirmNote) resetConfirmNote.hidden = true;
        resetProgressBtn.textContent = "Reset all progress";
      }, 4000);
      return;
    }
    clearTimeout(resetConfirmTimer);
    resetArmed = false;
    if (resetConfirmNote) resetConfirmNote.hidden = true;
    resetProgressBtn.textContent = "Reset all progress";
    resetProgress();
    stopMusic();
    updateMusicBtn();
    if (casualCheck) casualCheck.checked = !!progress.casual;
    updateSoundBtn();
    updateProgressUI();
    renderAchievements();
    loadLevel(0);
    running = true;
    winOverlay.classList.remove("show");
    closeModal(achBackdrop);
    showToast("All progress cleared");
  });

  /* ── window.world console helpers ── */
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
      updateHud(gs);
      showToast("world.hack() — all powers ON, gates open, +1000 coins", "cheat");
    },
    next() { jumpToLevel(currentLevelIndex + 2); },
    prev() { jumpToLevel(currentLevelIndex); },
    reset() {
      resetProgress();
      stopMusic();
      updateMusicBtn();
      if (casualCheck) casualCheck.checked = !!progress.casual;
      updateSoundBtn();
      updateProgressUI();
      renderAchievements();
      loadLevel(0);
      running = true;
      showToast("Progress cleared with world.reset()");
    },
  };

  /* ── HUD renderer ── */
  function updateHud(gs) {
    const speedTxt = gs.speed.toFixed(1);
    const jumpTxt = gs.jumpPower.toFixed(1);
    const sizeTxt = gs.size.toFixed(2);
    const coinsTxt = String(gs.coins);
    const hp = Math.max(0, Math.round(gs.health));
    const hpTxt = String(hp);

    if (speedTxt !== lastHud.speed) {
      lastHud.speed = speedTxt;
      hud.speed.textContent = speedTxt;
      hud.speed.classList.toggle("boosted", gs.speed > DEFAULT_SPEED + 0.5);
    }
    if (jumpTxt !== lastHud.jump) {
      lastHud.jump = jumpTxt;
      hud.jump.textContent = jumpTxt;
      hud.jump.classList.toggle("boosted", gs.jumpPower > DEFAULT_JUMP + 0.5);
    }
    if (sizeTxt !== lastHud.size) {
      lastHud.size = sizeTxt;
      hud.size.textContent = sizeTxt;
      hud.size.classList.toggle("boosted", Math.abs(gs.size - DEFAULT_SIZE) > 0.05);
    }
    if (coinsTxt !== lastHud.coins) {
      lastHud.coins = coinsTxt;
      hud.coins.textContent = coinsTxt;
    }
    if (hpTxt !== lastHud.health) {
      lastHud.health = hpTxt;
      hud.health.textContent = hpTxt;
      const pct = Math.min(100, hp);
      hud.bar.style.width = pct + "%";
      if (hud.barOuter) hud.barOuter.setAttribute("aria-valuenow", String(pct));
      hud.bar.style.background =
        hp > 55 ? "var(--success)" :
        hp > 25 ? "var(--accent)" :
                  "var(--danger)";
      hud.bar.classList.toggle("low", hp <= 25);
      hud.health.classList.toggle("danger", hp <= 25);
    }
    updateStatePanel();
    if (coinsTxt !== lastHud.coinsCheck) {
      lastHud.coinsCheck = coinsTxt;
      if (!hintRevealed) updateHintBar();
    }
  }

  /* ── fixed-timestep physics step (runs at exact 60 Hz) ── */
  function stepPhysics() {
    if (!running || paused || welcomeActive) return;
    simTick += 1;
    const gs = window.gameState;
    const wasGrounded = onGround;

    if (mouseDown && simTick - lastShotT >= 8) {
      lastShotT = simTick;
      demoFireball(aimX, aimY);
    }

    const w = PLAYER_W * gs.size;
    const h = PLAYER_H * gs.size;

    // Horizontal movement + conveyors
    vx = 0;
    if (keys["arrowleft"] || keys["a"]) vx -= gs.speed;
    if (keys["arrowright"] || keys["d"]) vx += gs.speed;

    for (let ci = 0; ci < ent.conveyors.length; ci++) {
      const c = ent.conveyors[ci];
      if (px + w > c.x && px < c.x + c.w && py + h > c.y && py < c.y + c.h + 20) {
        vx += c.dir === "right" ? c.force : -c.force;
      }
    }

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

    // Jump / fly with coyote time, jump buffer, and variable jump cut
    const upHeld = !!(keys[" "] || keys["arrowup"] || keys["w"]);
    if (gs.fly && upHeld) {
      vy = -6;
      onGround = false;
      coyoteTimer = 0;
      jumpBufferTimer = 0;
    } else {
      if (jumpBufferTimer > 0 && coyoteTimer > 0) {
        vy = -gs.jumpPower;
        onGround = false;
        coyoteTimer = 0;
        jumpBufferTimer = 0;
        spawnPuff(px + w / 2, py + h, 5, "jump");
        sfx("jump");
      }
      // Gentle variable jump height when releasing jump early
      if (jumpWasHeld && !upHeld && vy < -5) {
        vy *= 0.62;
      }
    }
    jumpWasHeld = upHeld;
    if (jumpBufferTimer > 0) jumpBufferTimer -= 1;

    vy += GRAVITY * gs.gravity;
    py += vy;
    if (gs.fly && py < 0) { py = 0; vy = 0; }

    // Platform collisions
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
      const wave = Math.sin(simTick * 0.03 * mp.speed + mp.phase);
      const newX = mp.baseX + wave * (mp.moveX / 2);
      const newY = mp.baseY + wave * (mp.moveY / 2);
      const dx = newX - mp.curX;
      const prevY = mp.curY;
      mp.curX = newX;
      mp.curY = newY;
      if (mp.moveX) mp.el.style.left = newX + "px";
      if (mp.moveY) mp.el.style.top = newY + "px";
      if (px + w > newX && px < newX + mp.w &&
          py + h >= Math.min(prevY, newY) - 4 && py + h <= Math.max(prevY, newY) + mp.h + 14 && vy >= 0) {
        py = newY - h;
        vy = 0;
        onGround = true;
        onAnyPlatform = true;
        px = Math.max(0, Math.min(STAGE_W - w, px + dx));
      }
    }

    // Jump pads (clickable live data-power)
    for (let ji = 0; ji < ent.jumpPads.length; ji++) {
      const jp = ent.jumpPads[ji];
      if (jp.cd > 0) jp.cd--;
      if (jp.cd === 0 && px + w > jp.x && px < jp.x + jp.w &&
          py + h >= jp.y && py + h <= jp.y + jp.h + 12 && vy >= 0) {
        const power = parseFloat(jp.el.dataset.power);
        vy = -(isNaN(power) ? 24 : power);
        py = jp.y - h;
        onGround = false;
        coyoteTimer = 0;
        jp.cd = 12;
        jp.el.classList.remove("boing");
        void jp.el.offsetWidth;
        jp.el.classList.add("boing");
        setTimeout(() => jp.el.classList.remove("boing"), 180);
        spawnPuff(jp.x + jp.w / 2, jp.y, 8, "coin");
        sfx("spring");
      }
    }

    for (let fi = 0; fi < ent.fallingBlocks.length; fi++) {
      const fb = ent.fallingBlocks[fi];
      if (fb.fallen) continue;
      if (px + w > fb.x && px < fb.x + fb.w &&
          py + h >= fb.y && py + h <= fb.y + fb.h + 14 && vy >= 0) {
        py = fb.y - h; vy = 0; onGround = true; onAnyPlatform = true;
        if (!fallingTimers.has(fb)) {
          fb.el.classList.add("warning");
          fallingTimers.set(fb, setTimeout(() => {
            fb.el.classList.remove("warning");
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
      if (dist < 88 && !ip.revealed) {
        ip.el.classList.add("revealed");
        ip.el.dataset.revealed = "true";
        ip.revealed = true;
      }
      if (ip.revealed &&
          px + w > ip.x && px < ip.x + ip.w &&
          py + h >= ip.y && py + h <= ip.y + ip.h + 14 && vy >= 0) {
        py = ip.y - h; vy = 0; onGround = true; onAnyPlatform = true;
      }
    }

    if (onGround) coyoteTimer = COYOTE_TICKS;
    else if (coyoteTimer > 0) coyoteTimer -= 1;

    if (!wasGrounded && onGround) spawnPuff(px + w / 2, py + h, 5, "dust");

    if (!onAnyPlatform && py > STAGE_H + 58) {
      loseLevel("You fell into the gap. Try timing your jump near the edge — or use a hint/code.");
      return;
    }

    // Hazards (with slight inward forgiveness on spikes)
    const pad = 3;
    for (let si = 0; si < ent.spikes.length; si++) {
      const s = ent.spikes[si];
      if (px + w > s.x + pad && px < s.x + s.w - pad &&
          py + h > s.y + pad && py < s.y + s.h) {
        if (!gs.invincible) {
          const dmg = parseInt(s.el.dataset.damage, 10);
          const amount = isNaN(dmg) ? 100 : dmg;
          gs.health -= amount;
          if (amount > 0) { damageFx(); sfx("damage"); }
        }
      }
    }

    for (let mi = 0; mi < ent.movingSpikes.length; mi++) {
      const s = ent.movingSpikes[mi];
      const cx = s.baseX + (s.range / 2) * Math.sin(simTick * 0.02 * s.speedMul);
      s.el.style.left = cx + "px";
      if (px + w > cx + pad && px < cx + s.w - pad &&
          py + h > s.y + pad && py < s.y + s.h) {
        if (hurtCooldown <= 0 && !gs.invincible) {
          const dmg = parseInt(s.el.dataset.damage, 10);
          const amount = isNaN(dmg) ? 34 : dmg;
          gs.health -= amount;
          hurtCooldown = 40;
          if (amount > 0) { damageFx(); sfx("damage"); }
        }
      }
    }

    for (let bi = 0; bi < ent.spikeBalls.length; bi++) {
      const sb = ent.spikeBalls[bi];
      const cx = sb.baseX + (sb.range / 2) * Math.sin(simTick * 0.025 * sb.speed + sb.phase);
      sb.el.style.left = cx + "px";
      if (px + w > cx + 2 && px < cx + sb.w - 2 &&
          py + h > sb.y + 2 && py < sb.y + sb.h - 2) {
        if (hurtCooldown <= 0 && !gs.invincible) {
          const dmg = parseInt(sb.el.dataset.damage, 10);
          const amount = isNaN(dmg) ? 50 : dmg;
          gs.health -= amount;
          hurtCooldown = 48;
          if (amount > 0) { damageFx(); sfx("damage"); }
        }
      }
    }

    for (let fi = 0; fi < ent.fireBars.length; fi++) {
      const fb = ent.fireBars[fi];
      const angle = simTick * 0.03 * fb.speed;
      fb.arm.style.transform = "rotate(" + (angle * (180 / Math.PI)) + "deg)";
      const steps = 5;
      for (let s2 = 1; s2 <= steps; s2++) {
        const frac = s2 / steps;
        const hitX = fb.x + Math.cos(angle) * fb.armLen * frac;
        const hitY = fb.y + Math.sin(angle) * fb.armLen * frac;
        if (px + w > hitX - 5 && px < hitX + 5 && py + h > hitY - 5 && py < hitY + 5) {
          if (hurtCooldown <= 0 && !gs.invincible) {
            const dmg = parseInt(fb.container.dataset.damage, 10);
            const amount = isNaN(dmg) ? 40 : dmg;
            gs.health -= amount;
            hurtCooldown = 45;
            if (amount > 0) { damageFx(); sfx("damage"); }
          }
          break;
        }
      }
    }

    for (let li = 0; li < ent.lasers.length; li++) {
      const lz = ent.lasers[li];
      const phase = (simTick + lz.offset) % lz.period;
      const active = phase < lz.period * 0.42;
      const warn = !active && phase > lz.period * 0.78;
      lz.el.classList.toggle("active", active);
      lz.el.classList.toggle("warn", warn);
      if (active && px + w > lz.x + 1 && px < lz.x + lz.w - 1 &&
          py + h > lz.y && py < lz.y + lz.h) {
        if (hurtCooldown <= 0 && !gs.invincible) {
          const dmg = parseInt(lz.el.dataset.damage, 10);
          const amount = isNaN(dmg) ? 60 : dmg;
          gs.health -= amount;
          hurtCooldown = 45;
          if (amount > 0) { damageFx(); sfx("damage"); }
        }
      }
    }

    if (hurtCooldown > 0) hurtCooldown--;

    if (gs.health <= 0) {
      loseLevel("Health hit zero. Click any hazard to edit its damage or use a hint.");
      return;
    }

    // Coins (generous magnet margin)
    for (let ci = 0; ci < ent.coins.length; ci++) {
      const c = ent.coins[ci];
      if (c.collected) continue;
      if (px + w > c.x - 4 && px < c.x + 24 &&
          py + h > c.y - 4 && py < c.y + 28) {
        c.collected = true;
        gs.coins += 10;
        c.el.style.display = "none";
        spawnPuff(c.x + 10, c.y + 12, 9, "coin");
        sfx("coin");
        updateHintBar();
      }
    }

    // Gates (live data-required)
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

    // Goal flagpole
    if (px >= ent.goal.x - 10) {
      const idx = currentLevelIndex;
      const elapsed = (performance.now() - levelStartTime) / 1000;
      const prevBest = progress.best[idx];
      const isNewBest = prevBest == null || elapsed < prevBest;
      if (isNewBest) {
        progress.best[idx] = Math.round(elapsed * 100) / 100;
      }
      const mode = (!cheatedThisLevel && !editedThisLevel) ? "legit" : "hacked";
      if (!progress.clearMode) progress.clearMode = {};
      if (progress.clearMode[idx] !== "legit") progress.clearMode[idx] = mode;
      if (progress.cleared.indexOf(idx) === -1) progress.cleared.push(idx);
      if (idx + 1 > progress.maxReached && idx + 1 < LEVELS.length) {
        progress.maxReached = idx + 1;
      }
      saveProgress();
      updateProgressUI();
      showToast(
        "Cleared " + formatLevelName(LEVELS[idx].name).code +
        " in " + elapsed.toFixed(1) + "s" +
        (isNewBest ? " (New Best)" : "") +
        (mode === "legit" ? " · Legit" : ""),
        mode === "legit" ? "cheat" : ""
      );
      if (elapsed <= 10) unlockAchievement("speed");
      if (idx === 0) unlockAchievement("boot");
      sfx("goal");
      if (idx + 1 < LEVELS.length) {
        flashStageTransition();
        loadLevel(idx + 1);
      } else {
        unlockAchievement("clear");
        winGame();
      }
      return;
    }

    // Render player sprite only when values change (transform keeps it on the GPU layer)
    const sizeChanged = gs.size !== pS;
    if (sizeChanged) {
      if (pS !== null) py += PLAYER_H * (pS - gs.size);
      pS = gs.size;
    }
    if (px !== pX || py !== pY || sizeChanged) {
      pX = px;
      pY = py;
      playerEl.style.transform =
        "translate3d(" + px + "px," + py + "px,0) scale(" + gs.size + ")";
    }

    if (vx < -0.05) facing = -1;
    else if (vx > 0.05) facing = 1;
    let spriteName;
    if (!onGround) spriteName = "jump";
    else if (Math.abs(vx) > 0.05) spriteName = (Math.floor(simTick / 5) % 2 === 0) ? "walkA" : "walkB";
    else spriteName = "idle";
    const key = spriteName + (facing < 0 ? "L" : "R");
    if (key !== spriteDrawn) {
      spriteDrawn = key;
      drawPlayerSprite(playerCtx, SPRITES[spriteName], facing < 0);
    }

    // Ghost mode ambient wisps & motion afterimages
    if (gs.ghost || activeCheats.has("BHOOT")) {
      const moving = Math.abs(vx) > 0.25 || Math.abs(vy) > 0.8;
      if (moving && simTick % 4 === 0) {
        spawnGhostEcho(w, h);
      }
      if (simTick % 14 === 0) {
        spawnTrailDot(px + Math.random() * w, py + h * (0.4 + Math.random() * 0.55), true);
      }
    }

    updateProjectiles();
    updateHud(gs);
  }

  /* ── main loop with fixed-timestep accumulator ── */
  let lastFrameTime = performance.now();
  let accumulator = 0;
  function loop(now) {
    requestAnimationFrame(loop);
    const dt = Math.min(100, Math.max(0, now - lastFrameTime));
    lastFrameTime = now;
    if (!running || paused || welcomeActive) {
      accumulator = 0;
      return;
    }
    accumulator += dt;
    while (accumulator >= FIXED_DT) {
      stepPhysics();
      accumulator -= FIXED_DT;
      if (!running || paused) break;
    }
  }

  /* ── boot ── */
  buildManualCheatGrid();
  updateManualBtn(false);
  updateProgressUI();
  renderAchievements();
  if (progress.music) startMusic();
  if (progress.seenWelcome) {
    welcomeActive = false;
    if (welcomeOverlay) welcomeOverlay.classList.remove("show");
  }
  loadLevel(0);
  requestAnimationFrame(loop);
})();
