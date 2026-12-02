function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function avgRange(arr, start, end) {
  let sum = 0;
  let count = 0;
  for (let i = start; i <= end && i < arr.length; i++) {
    sum += arr[i] || 0;
    count++;
  }
  return count > 0 ? sum / count : 0;
}

const LOGICAL_W = 360;
const LOGICAL_H = 320;

const SKIN_CATALOG = [
  { id: 'jiahe', url: '/kurocat/skins/jiahe.kurocat', eyeTheme: 'jiaheOlive', label: '嘉禾' },
  { id: 'orangeWhite', url: '/kurocat/skins/orangeWhite.kurocat', eyeTheme: 'warmAmber', label: '橘白猫' },
  { id: 'black', url: '/kurocat/skins/black.kurocat', eyeTheme: 'neonChartreuse', label: '经典黑猫' },
  { id: 'siamese', url: '/kurocat/skins/siamese.kurocat', eyeTheme: 'siameseBlue', label: '暹罗猫' },
  { id: 'shorthair', url: '/kurocat/skins/shorthair.kurocat', eyeTheme: 'iceCyan', label: '银渐层' },
];

const MODE_CATALOG = [
  { id: 'auto', label: '自动', short: '自' },
  { id: 'sit', label: '端坐', short: '坐' },
  { id: 'loaf', label: '揣手', short: '蹲' },
  { id: 'dj', label: 'DJ打碟', short: 'DJ' },
  { id: 'sleep', label: '睡觉', short: '睡' },
];

const SKIN_STORAGE_KEY = 'hmusic.kurocat.skin.v2';
const MODE_STORAGE_KEY = 'hmusic.kurocat.mode.v1';

export class KuroCatDJPet {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas ? canvas.getContext('2d') : null;
    this.Spec = window.KuroSpec;
    this.Renderer = window.KuroRenderer;

    this.active = false;
    this.playing = false;
    this.skins = new Map();
    this.skinIndex = 0;
    this.activeSkin = null;
    this.eyeTheme = 'jiaheOlive';

    const savedSkin = localStorage.getItem(SKIN_STORAGE_KEY);
    if (savedSkin) {
      const idx = SKIN_CATALOG.findIndex((s) => s.id === savedSkin);
      if (idx >= 0) this.skinIndex = idx;
    }

    this.manualMode = 'auto';
    const savedMode = localStorage.getItem(MODE_STORAGE_KEY);
    if (savedMode && MODE_CATALOG.some((m) => m.id === savedMode)) {
      this.manualMode = savedMode;
    }

    // Audio telemetry
    this.bins = new Float32Array(32);
    this.bass = 0;
    this.mid = 0;
    this.treble = 0;
    this.prevBass = 0;
    this.prevTreble = 0;
    this.beatPulse = 0;

    // Turntable & mixer animation + auto-hide slide (0 = hidden, 1 = visible)
    this.deckSlide = 0;
    this.leftAngle = 0.2;
    this.rightAngle = 1.6;
    this.faderU = 0.5;
    this.happyUntil = 0;
    this.nextBlinkTime = 2.4;
    this.nextEarTwitch = 3.0;
    this.nextTiltTime = 4.5;
    this.tiltHoldUntil = 0;
    this.tiltAngleTarget = 0;

    // Interactive states: touch zones, scruff drag, dizzy, anger, sneeze, snack, laser, bubbles
    this.laserActive = false;
    this.laserPos = { x: 180, y: 196 };
    this.laserTrail = [];
    this.laserPounceUntil = 0;

    this.snackAnim = null;
    this.bubbles = [];
    this.sneezeUntil = 0;
    this.angerUntil = 0;
    this.dizzyUntil = 0;
    this.bellyPokeTimes = [];

    this.dragging = false;
    this.dragShake = { prevDir: 0, reversals: [] };

    this.remoteCursor = { inRange: false, nx: 0, ny: 0 };

    this.live = {
      lastActivity: performance.now(),
      pointerActive: false,
      yaw: 0,
      pitch: 0,
      gazeX: 0,
      gazeY: 0,
      petHead: 0,
      petBody: 0,
      huntBurst: 0,
    };

    this.springVel = {};
    this.state = this.Renderer ? this.Renderer.createDefaultState() : {};
    this.state.marqueeEnabled = false;
    this.state.isTabletActive = false;
    this.state.pupilScale = 0.92;

    this.rafId = 0;
    this.lastFrameMs = performance.now();
    this.sleepBubbleCd = 0;

    this.initFallbackSkin();
    this.loadSkins();
    this.syncCanvasSize();
  }

  getCatName() {
    return this.activeSkin?.name || SKIN_CATALOG[this.skinIndex]?.label || '嘉禾';
  }

  currentModeInfo() {
    return MODE_CATALOG.find((m) => m.id === this.manualMode) || MODE_CATALOG[0];
  }

  setManualMode(modeId) {
    if (!MODE_CATALOG.some((m) => m.id === modeId)) return this.currentModeInfo();
    this.manualMode = modeId;
    this.live.lastActivity = performance.now();
    try {
      localStorage.setItem(MODE_STORAGE_KEY, modeId);
    } catch (_) {}
    const info = this.currentModeInfo();
    this.pushBubble(`形态：${info.label}`, '#E2E8F0', 1.1);
    return info;
  }

  cycleMode() {
    const curIdx = MODE_CATALOG.findIndex((m) => m.id === this.manualMode);
    const next = MODE_CATALOG[(curIdx + 1) % MODE_CATALOG.length];
    return this.setManualMode(next.id);
  }

  toggleLaser() {
    this.laserActive = !this.laserActive;
    this.live.lastActivity = performance.now();
    if (this.laserActive) {
      if (this.manualMode === 'sleep') {
        this.manualMode = 'auto';
      }
      this.angerUntil = 0;
      this.laserTrail = [];
      this.laserPos = { x: 118, y: 204 };
      this.pushBubble('发现小红点！', '#FB7185', 1.25);
    } else {
      this.laserTrail = [];
    }
    return this.laserActive;
  }

  feedSnack() {
    const now = performance.now();
    this.live.lastActivity = now;
    if (this.manualMode === 'sleep') {
      this.manualMode = 'auto';
    }
    this.angerUntil = 0;
    this.dizzyUntil = 0;
    this.snackAnim = {
      startMs: now,
      durationMs: 1650,
      eatenBurstDone: false,
    };
    this.happyUntil = now + 2400;
    this.live.petHead = Math.max(this.live.petHead, 0.88);
    this.spawnSparkles(184, 152, 6);
    this.pushBubble(`${this.getCatName()} ♥ 小鱼干`, '#FBBF24', 1.6);
  }

  initFallbackSkin() {
    if (!this.Spec || !this.Renderer) return;
    const templates = this.Spec.OFFICIAL_TEMPLATES;
    if (Array.isArray(templates) && templates.length > 0) {
      const picked = templates.find((t) => t && t.id === 'orangeWhite') || templates[0];
      if (picked?.skin) {
        this.activeSkin = this.Spec.resolveSkin(picked.skin);
        this.Renderer.preloadDecorations(this.activeSkin.decorations);
      }
    }
  }

  async loadSkins() {
    if (!this.Spec || !this.Renderer) return;
    await Promise.all(
      SKIN_CATALOG.map(async (entry) => {
        try {
          const resp = await fetch(entry.url);
          if (!resp.ok) return;
          const raw = await resp.json();
          const resolved = this.Spec.resolveSkin(raw);
          if (entry.id === 'orangeWhite' || entry.id === 'jiahe') {
            if (!resolved.palette.nose) resolved.palette.nose = { r: 0.95, g: 0.60, b: 0.63, a: 1 };
            if (!resolved.palette.mouth) resolved.palette.mouth = { r: 0.54, g: 0.34, b: 0.26, a: 0.92 };
          }
          this.Renderer.preloadDecorations(resolved.decorations);
          this.skins.set(entry.id, resolved);
        } catch (_) {
          // Fallback template remains active
        }
      })
    );
    this.applySkinByIndex(this.skinIndex);
  }

  applySkinByIndex(idx) {
    this.skinIndex = ((idx % SKIN_CATALOG.length) + SKIN_CATALOG.length) % SKIN_CATALOG.length;
    const entry = SKIN_CATALOG[this.skinIndex];
    const resolved = this.skins.get(entry.id);
    if (resolved) {
      this.activeSkin = resolved;
      this.eyeTheme = entry.eyeTheme;
      try {
        localStorage.setItem(SKIN_STORAGE_KEY, entry.id);
      } catch (_) {}
    }
    return entry.label;
  }

  nextSkin() {
    const label = this.applySkinByIndex(this.skinIndex + 1);
    this.pushBubble(`皮肤：${label}`, '#93C5FD', 1.1);
    return label;
  }

  syncCanvasSize() {
    if (!this.canvas) return;
    const res = Math.min(4, Math.max(2, Math.ceil((window.devicePixelRatio || 1) * 1.5)));
    const w = LOGICAL_W * res;
    const h = LOGICAL_H * res;
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  setActive(on) {
    const next = Boolean(on);
    if (this.active === next) return;
    this.active = next;
    if (next) {
      this.syncCanvasSize();
      this.lastFrameMs = performance.now();
      this.startLoop();
    } else if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
  }

  setPlayback(playing) {
    const next = Boolean(playing);
    if (next && !this.playing) {
      this.live.lastActivity = performance.now();
    }
    this.playing = next;
  }

  setRemoteCursor(inRange, nx, ny) {
    this.remoteCursor.inRange = Boolean(inRange);
    if (inRange) {
      this.remoteCursor.nx = clamp(Number(nx) || 0, -1, 1);
      this.remoteCursor.ny = clamp(Number(ny) || 0, -1, 1);
    }
  }

  setDragState(dragging, vx = 0, vy = 0) {
    const now = performance.now();
    if (dragging) {
      if (!this.dragging) {
        this.dragShake = { prevDir: 0, reversals: [] };
        this.live.lastActivity = now;
        if (this.manualMode === 'sleep') this.manualMode = 'auto';
      }
      this.dragging = true;
      this.state.dragSwingTarget = clamp(-vx * 0.048, -0.92, 0.92);
      this.state.dragSwingYTarget = clamp(-vy * 0.032, -0.75, 0.75);

      if (Math.abs(vx) >= 7) {
        const dir = vx > 0 ? 1 : -1;
        if (this.dragShake.prevDir !== 0 && dir !== this.dragShake.prevDir) {
          this.dragShake.reversals.push(now);
        }
        this.dragShake.prevDir = dir;
        this.dragShake.reversals = this.dragShake.reversals.filter((t) => now - t < 1500);
      }
    } else if (this.dragging) {
      this.dragging = false;
      this.live.lastActivity = now;
      if (this.dragShake.reversals.length >= 4) {
        this.dizzyUntil = now + 3800;
        this.pushBubble('好晕呀 @.@', '#FDE047', 1.7);
      } else {
        this.springVel.headPitch = (this.springVel.headPitch || 0) + 1.8;
      }
      this.dragShake.reversals = [];
    }
  }

  pushBubble(text, color = '#FFFFFF', durationSec = 1.35) {
    for (const b of this.bubbles) {
      b.y -= 26;
    }
    this.bubbles.push({
      text,
      color,
      x: 184 + (Math.random() - 0.5) * 18,
      y: 78,
      vy: -20,
      age: 0,
      maxAge: durationSec,
    });
    if (this.bubbles.length > 4) this.bubbles.shift();
  }

  spawnSparkles(cx, cy, count = 4) {
    if (!this.state.sparkles) this.state.sparkles = [];
    for (let i = 0; i < count && this.state.sparkles.length < 16; i++) {
      this.state.sparkles.push({
        x: cx + (Math.random() - 0.5) * 56,
        y: cy + (Math.random() - 0.5) * 26,
        vx: (Math.random() - 0.5) * 22,
        vy: -20 - Math.random() * 14,
        age: 0,
        lifetime: 0.85,
        size: 3.6 + Math.random() * 2.0,
      });
    }
  }

  pushSpectrum(bins) {
    if (!Array.isArray(bins) || bins.length === 0) return;
    for (let i = 0; i < 32; i++) {
      const target = clamp(Number(bins[i]) || 0, 0, 1);
      this.bins[i] += (target - this.bins[i]) * 0.46;
    }
    this.bass = avgRange(this.bins, 0, 5);
    this.mid = avgRange(this.bins, 6, 17);
    this.treble = avgRange(this.bins, 18, 31);

    const bassRise = this.bass - this.prevBass;
    const trebleRise = this.treble - this.prevTreble;
    this.prevBass = this.bass;
    this.prevTreble = this.treble;

    if (bassRise > 0.06 && this.bass > 0.24) {
      this.beatPulse = 1;
      this.springVel.headPitch = (this.springVel.headPitch || 0) + 3.2 * (0.6 + this.bass);
      this.state.bodySquash = Math.min(this.state.bodySquash || 1, 0.945 - this.bass * 0.035);
      this.state.tailAgility = Math.min(1, (this.state.tailAgility || 0) + 0.25);

      if (this.bass > 0.44) {
        this.happyUntil = performance.now() + 580;
        this.live.huntBurst = Math.min(1, this.live.huntBurst + 0.65);
      }
      if (Math.random() < 0.5) {
        this.spawnSparkles(184, 88, 1);
      }
    }

    if (trebleRise > 0.075 && this.treble > 0.22) {
      this.state.earTwitch = (Math.random() < 0.5 ? -1 : 1) * (1.2 + this.treble * 1.4);
    }
  }

  clientToCanvasPos(clientX, clientY) {
    if (!this.canvas) return { x: 180, y: 160 };
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return { x: 180, y: 160 };
    return {
      x: ((clientX - rect.left) / rect.width) * LOGICAL_W,
      y: ((clientY - rect.top) / rect.height) * LOGICAL_H,
    };
  }

  handlePointerMove(clientX, clientY) {
    if (!this.canvas) return;
    const now = performance.now();
    this.live.lastActivity = now;
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      const cx = rect.left + rect.width * 0.5;
      const cy = rect.top + rect.height * 0.42;
      const nx = clamp((clientX - cx) / (rect.width * 0.55), -1, 1);
      const ny = clamp((clientY - cy) / (rect.height * 0.55), -1, 1);
      this.live.pointerActive = true;
      this.live.yaw = nx;
      this.live.pitch = ny * 0.85;
      this.live.gazeX = nx;
      this.live.gazeY = ny;
    }

    const pos = this.clientToCanvasPos(clientX, clientY);
    if (this.laserActive) {
      this.laserPos = { x: clamp(pos.x, 36, LOGICAL_W - 36), y: clamp(pos.y, 64, LOGICAL_H - 22) };
      this.laserTrail.push({ x: this.laserPos.x, y: this.laserPos.y, t: now });
      if (this.laserTrail.length > 10) this.laserTrail.shift();
      this.live.huntBurst = Math.max(this.live.huntBurst, 0.85);
      return;
    }

    if (this.activeSkin && this.Renderer) {
      const hit = this.Renderer.hitTestCat(pos, this.activeSkin, this.state);
      if (hit === 'head') {
        this.live.petHead = Math.min(1, this.live.petHead + 0.14);
        if (this.angerUntil > now) {
          this.angerUntil = 0;
          this.pushBubble('原谅你啦 ♥', '#FDA4AF', 1.2);
        }
      } else if (hit === 'body') {
        this.live.petBody = Math.min(1, this.live.petBody + 0.1);
      }
      if (typeof this.Renderer.updateTailHover === 'function') {
        this.Renderer.updateTailHover(this.state, this.activeSkin, pos);
      }
    }
  }

  handlePointerLeave() {
    this.live.pointerActive = false;
  }

  triggerPat(clientX, clientY) {
    const now = performance.now();
    this.live.lastActivity = now;
    if (this.manualMode === 'sleep') {
      this.manualMode = 'auto';
      this.pushBubble('唔…醒了', '#CBD5E1', 1.1);
      return;
    }

    if (this.laserActive && typeof clientX === 'number' && typeof clientY === 'number') {
      const pos = this.clientToCanvasPos(clientX, clientY);
      this.laserPos = { x: clamp(pos.x, 36, LOGICAL_W - 36), y: clamp(pos.y, 64, LOGICAL_H - 22) };
      this.laserPounceUntil = now + 420;
      this.state.bodySquash = 0.89;
      this.springVel.headPitch = (this.springVel.headPitch || 0) + 4.2;
      this.spawnSparkles(this.laserPos.x, this.laserPos.y, 5);
      this.pushBubble('扑到了！', '#FB7185', 1.0);
      return;
    }

    if (this.activeSkin && this.Renderer && typeof clientX === 'number' && typeof clientY === 'number') {
      const pos = this.clientToCanvasPos(clientX, clientY);
      // 1. Nose poke zone -> sneeze!
      const noseX = 184 + (this.state.headYaw || 0) * 14;
      const noseY = 148 + (this.state.headPitch || 0) * 8;
      if (Math.hypot(pos.x - noseX, pos.y - noseY) < 18 && (this.state.scruffDrag || 0) < 0.2) {
        this.sneezeUntil = now + 560;
        this.state.earTwitch = 1.65;
        this.springVel.headPitch = -5.5;
        this.pushBubble('阿嚏！', '#BAE6FD', 1.1);
        return;
      }

      const hit = this.Renderer.hitTestCat(pos, this.activeSkin, this.state);
      const isTailZone = pos.x > 224 && pos.y > 194 && pos.y < 265;
      if (hit === 'body' || isTailZone) {
        this.bellyPokeTimes.push(now);
        this.bellyPokeTimes = this.bellyPokeTimes.filter((t) => now - t < 3500);
        this.live.petBody = 0.95;
        this.state.tailAgility = 1.0;
        if (this.bellyPokeTimes.length >= 4) {
          this.angerUntil = now + 4400;
          this.bellyPokeTimes = [];
          this.pushBubble('哼！不许乱戳', '#FCA5A5', 1.5);
        } else {
          this.pushBubble(isTailZone ? '摇摇尾巴~' : '呼噜噜~', '#FDE68A', 1.0);
        }
        return;
      }
    }

    // Default / head pat -> happy purr + calm anger
    this.live.petHead = 1.0;
    this.happyUntil = Math.max(this.happyUntil, now + 1200);
    if (this.angerUntil > now) {
      this.angerUntil = 0;
      this.pushBubble('原谅你啦 ♥', '#FDA4AF', 1.2);
    } else {
      this.pushBubble('♥', '#FDA4AF', 1.05);
    }
    this.springVel.headPitch = (this.springVel.headPitch || 0) + 2.4;
    this.spawnSparkles(180, 92, 4);
  }

  springStep(key, target, dt, stiffness, damping) {
    let v = this.springVel[key] || 0;
    let x = this.state[key] || 0;
    const h = dt / 2;
    for (let n = 0; n < 2; n++) {
      v += (stiffness * (target - x) - damping * v) * h;
      x += v * h;
    }
    this.springVel[key] = v;
    this.state[key] = x;
  }

  drawDJDeck(ctx, state) {
    if (this.deckSlide <= 0.01) {
      // No DJ deck when not playing -> soft grounded contact shadow directly under 嘉禾
      ctx.save();
      ctx.fillStyle = 'rgba(0, 0, 0, 0.24)';
      ctx.beginPath();
      ctx.ellipse(184, 246, 52, 8.5, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return;
    }

    const tl = { x: 74, y: 236 };
    const tr = { x: 294, y: 244 };
    const bl = { x: 68, y: 286 };
    const br = { x: 298, y: 294 };

    const qPt = (u, v) => {
      const tx = tl.x + (tr.x - tl.x) * u;
      const ty = tl.y + (tr.y - tl.y) * u;
      const bx = bl.x + (br.x - bl.x) * u;
      const by = bl.y + (br.y - bl.y) * u;
      return { x: tx + (bx - tx) * v, y: ty + (by - ty) * v };
    };

    const traceQuad = (p0, p1, p2, p3, r) => {
      ctx.beginPath();
      ctx.moveTo((p0.x + p1.x) * 0.5, (p0.y + p1.y) * 0.5);
      ctx.arcTo(p1.x, p1.y, p2.x, p2.y, r);
      ctx.arcTo(p2.x, p2.y, p3.x, p3.y, r);
      ctx.arcTo(p3.x, p3.y, p0.x, p0.y, r);
      ctx.arcTo(p0.x, p0.y, p1.x, p1.y, r);
      ctx.closePath();
    };

    const depth = 5.5;
    ctx.save();
    ctx.globalAlpha *= this.deckSlide;
    ctx.translate(0, (1 - this.deckSlide) * 28);

    traceQuad(
      { x: tl.x - 1.5, y: tl.y - 1.5 },
      { x: tr.x + 1.5, y: tr.y - 1.5 },
      { x: br.x + 1.5, y: br.y + depth + 2 },
      { x: bl.x - 1.5, y: bl.y + depth + 2 },
      7.5
    );
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.94)';
    ctx.lineWidth = 3.2;
    ctx.stroke();

    traceQuad(
      { x: tl.x, y: tl.y + depth + 2.5 },
      { x: tr.x, y: tr.y + depth + 2.5 },
      { x: br.x, y: br.y + depth + 3.5 },
      { x: bl.x, y: bl.y + depth + 3.5 },
      7
    );
    ctx.fillStyle = 'rgba(0, 0, 0, 0.24)';
    ctx.fill();

    traceQuad(
      { x: tl.x, y: tl.y + depth },
      { x: tr.x, y: tr.y + depth },
      { x: br.x, y: br.y + depth },
      { x: bl.x, y: bl.y + depth },
      6.5
    );
    ctx.fillStyle = '#14161D';
    ctx.fill();

    traceQuad(tl, tr, br, bl, 6.0);
    ctx.fillStyle = '#232732';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = 0.9;
    ctx.stroke();

    const drawPlatter = (uCenter, vCenter, angle, labelColor) => {
      const c = qPt(uCenter, vCenter);
      const rx = 26;
      const ry = 10.6;
      ctx.save();
      ctx.translate(c.x, c.y);

      ctx.fillStyle = '#0D0E13';
      ctx.beginPath();
      ctx.ellipse(0, 0, rx + 2.5, ry + 1.2, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#171922';
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
      ctx.lineWidth = 0.65;
      ctx.beginPath();
      ctx.ellipse(0, 0, rx * 0.72, ry * 0.72, 0, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
      ctx.lineWidth = 1.6;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(Math.cos(angle) * 5, Math.sin(angle) * 2.2);
      ctx.lineTo(Math.cos(angle) * (rx - 2), Math.sin(angle) * (ry - 1.2));
      ctx.stroke();

      ctx.fillStyle = labelColor;
      ctx.beginPath();
      ctx.ellipse(0, 0, 6.4, 2.8, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#F8FAFC';
      ctx.beginPath();
      ctx.ellipse(0, 0, 1.5, 0.7, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    };

    drawPlatter(0.22, 0.48, this.leftAngle, '#38BDF8');
    drawPlatter(0.78, 0.50, this.rightAngle, '#FB7185');

    const m0 = qPt(0.41, 0.14);
    const m1 = qPt(0.59, 0.14);
    const m2 = qPt(0.59, 0.86);
    const m3 = qPt(0.41, 0.86);
    traceQuad(m0, m1, m2, m3, 2.5);
    ctx.fillStyle = '#181B24';
    ctx.fill();

    for (let i = 0; i < 4; i++) {
      const pu = 0.44 + i * 0.04;
      const p0 = qPt(pu - 0.012, 0.25);
      const p1 = qPt(pu + 0.012, 0.25);
      const p2 = qPt(pu + 0.012, 0.39);
      const p3 = qPt(pu - 0.012, 0.39);
      traceQuad(p0, p1, p2, p3, 1);
      const lit = (this.bins[i * 7] || 0) > 0.34;
      ctx.fillStyle = lit ? (i % 2 === 0 ? '#38BDF8' : '#A78BFA') : '#2C3140';
      ctx.fill();
    }

    const fSlot0 = qPt(0.42, 0.72);
    const fSlot1 = qPt(0.58, 0.72);
    const fSlot2 = qPt(0.58, 0.79);
    const fSlot3 = qPt(0.42, 0.79);
    traceQuad(fSlot0, fSlot1, fSlot2, fSlot3, 1.5);
    ctx.fillStyle = '#0D0F14';
    ctx.fill();

    const fu = clamp(0.44 + this.faderU * 0.12, 0.43, 0.57);
    const k0 = qPt(fu - 0.014, 0.63);
    const k1 = qPt(fu + 0.014, 0.63);
    const k2 = qPt(fu + 0.014, 0.87);
    const k3 = qPt(fu - 0.014, 0.87);
    traceQuad(k0, k1, k2, k3, 1.5);
    ctx.fillStyle = '#F7F6F0';
    ctx.fill();
    ctx.strokeStyle = '#1A1C22';
    ctx.lineWidth = 0.8;
    ctx.stroke();

    const l0 = qPt(0.06, 0.95);
    const l1 = qPt(0.94, 0.95);
    ctx.strokeStyle = this.playing
      ? `rgba(56, 189, 248, ${0.45 + this.beatPulse * 0.45})`
      : 'rgba(148, 163, 184, 0.28)';
    ctx.lineWidth = 1.6;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(l0.x, l0.y);
    ctx.lineTo(l1.x, l1.y);
    ctx.stroke();

    ctx.restore();
  }

  drawExtrasOverlay(ctx, nowMs, dt) {
    // 1. Red laser pointer dot & glowing trail
    if (this.laserActive) {
      this.laserTrail = this.laserTrail.filter((p) => nowMs - p.t < 240);
      ctx.save();
      for (let i = 1; i < this.laserTrail.length; i++) {
        const prev = this.laserTrail[i - 1];
        const cur = this.laserTrail[i];
        const a = (1 - (nowMs - cur.t) / 240) * 0.45;
        ctx.strokeStyle = `rgba(255, 64, 96, ${a.toFixed(3)})`;
        ctx.lineWidth = 2.6;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(prev.x, prev.y);
        ctx.lineTo(cur.x, cur.y);
        ctx.stroke();
      }
      const lp = this.laserPos;
      const rad = 11;
      const g = ctx.createRadialGradient(lp.x, lp.y, 1, lp.x, lp.y, rad);
      g.addColorStop(0, '#FFFFFF');
      g.addColorStop(0.28, '#FF2E54');
      g.addColorStop(1, 'rgba(255, 46, 84, 0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(lp.x, lp.y, rad, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 2. Feeding golden dried fish animation
    if (this.snackAnim) {
      const el = nowMs - this.snackAnim.startMs;
      if (el >= this.snackAnim.durationMs) {
        this.snackAnim = null;
      } else {
        const u = clamp(el / this.snackAnim.durationMs, 0, 1);
        if (u < 0.65) {
          const drop = u / 0.65;
          const fx = 232 - drop * 48;
          const fy = 82 + Math.pow(drop, 1.35) * 86;
          const rot = -0.35 + drop * 0.45;
          ctx.save();
          ctx.translate(fx, fy);
          ctx.rotate(rot);
          ctx.fillStyle = '#F59E0B';
          ctx.strokeStyle = '#FFFFFF';
          ctx.lineWidth = 2.2;
          ctx.beginPath();
          ctx.ellipse(0, 0, 12, 6, 0, 0, Math.PI * 2);
          ctx.moveTo(10, 0);
          ctx.lineTo(18, -6);
          ctx.lineTo(18, 6);
          ctx.closePath();
          ctx.stroke();
          ctx.fill();
          ctx.fillStyle = '#78350F';
          ctx.beginPath();
          ctx.arc(-6, -1.5, 1.4, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        } else if (!this.snackAnim.eatenBurstDone) {
          this.snackAnim.eatenBurstDone = true;
          this.spawnSparkles(184, 152, 5);
        }
      }
    }

    // 3. Floating bubbles (speech / mood / Zzz)
    for (let i = this.bubbles.length - 1; i >= 0; i--) {
      const b = this.bubbles[i];
      b.age += dt;
      b.y += b.vy * dt;
      if (b.age >= b.maxAge) {
        this.bubbles.splice(i, 1);
        continue;
      }
      const alpha = b.age < 0.16 ? b.age / 0.16 : clamp(1 - (b.age - b.maxAge * 0.6) / (b.maxAge * 0.4), 0, 1);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.font = '700 12px "Microsoft YaHei UI", "Segoe UI", sans-serif';
      const w = ctx.measureText(b.text).width + 16;
      const bx = clamp(b.x - w * 0.5, 10, LOGICAL_W - w - 10);
      const by = clamp(b.y - 12, 10, LOGICAL_H - 34);
      ctx.fillStyle = 'rgba(15, 20, 34, 0.84)';
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(bx, by, w, 22, 11);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = b.color;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(b.text, bx + w * 0.5, by + 11.5);
      ctx.restore();
    }
  }

  tick(nowMs) {
    const dt = Math.min(0.05, Math.max(0.001, (nowMs - this.lastFrameMs) / 1000));
    this.lastFrameMs = nowMs;

    if (this.activeSkin && this.Renderer && this.ctx) {
      const st = this.state;
      st.time += dt;
      this.beatPulse *= Math.pow(0.04, dt);

      if (!this.playing) {
        this.bass *= 0.92;
        this.mid *= 0.92;
        this.treble *= 0.92;
        for (let i = 0; i < 32; i++) this.bins[i] *= 0.92;
      } else {
        this.leftAngle += dt * (3.1 + this.bass * 4.4 + Math.sin(st.time * 7.5) * this.treble * 2.2);
        this.rightAngle += dt * (2.8 + this.mid * 3.8 - Math.cos(st.time * 6.2) * this.treble * 1.6);
        this.faderU = 0.5 + Math.sin(st.time * 2.5) * 0.42;
      }

      this.live.petHead = Math.max(0, this.live.petHead - dt * 0.58);
      this.live.petBody = Math.max(0, this.live.petBody - dt * 0.58);
      this.live.huntBurst = Math.max(0, this.live.huntBurst - dt * 0.9);

      const idleSec = (nowMs - this.live.lastActivity) / 1000;
      const isAnger = nowMs < this.angerUntil && !this.dragging;
      const isDizzy = nowMs < this.dizzyUntil && !this.dragging;
      const isSneeze = nowMs < this.sneezeUntil && !this.dragging;
      const isEating = Boolean(this.snackAnim) && !this.dragging;

      let activeMode = this.manualMode;
      if (activeMode === 'auto') {
        if (this.playing) activeMode = 'dj';
        else if (idleSec > 45) activeMode = 'sleep';
        else if (idleSec > 18) activeMode = 'loaf';
        else activeMode = 'sit';
      }

      const isSleeping = !this.dragging && !this.laserActive && !isAnger && !isDizzy && activeMode === 'sleep';
      const isLoafing = !this.dragging && !this.laserActive && !isAnger && !isDizzy && !isSleeping && activeMode === 'loaf';
      const wantDJ = !this.dragging && !this.laserActive && !isSleeping && !isLoafing && activeMode === 'dj';

      // Smooth slide-in/slide-out of DJ deck & headphones!
      const deckTarget = wantDJ ? 1 : 0;
      this.deckSlide += (deckTarget - this.deckSlide) * Math.min(1, dt * (wantDJ ? 7.5 : 8.5));
      if (this.deckSlide < 0.004 && !wantDJ) this.deckSlide = 0;

      // Tail agility & ear twitch
      st.tailPhase += dt * (wantDJ ? 3.8 + this.bass * 3.4 : this.laserActive ? 5.6 : isSleeping ? 0.9 : 2.2);
      if (st.time >= this.nextEarTwitch && !isSleeping) {
        st.earTwitch = (Math.random() < 0.5 ? -1 : 1) * 1.45;
        this.nextEarTwitch = st.time + 2.4 + Math.random() * 4.0;
      }

      // Signature occasional "歪头杀" when sitting or tracking nearby cursor
      if (!isSleeping && !this.dragging && !isSneeze && st.time >= this.nextTiltTime) {
        const sign = this.remoteCursor.inRange ? (this.remoteCursor.nx >= 0 ? 1 : -1) : (Math.random() < 0.5 ? 1 : -1);
        this.tiltAngleTarget = sign * (0.20 + Math.random() * 0.08);
        this.tiltHoldUntil = st.time + 2.1 + Math.random() * 1.2;
        this.nextTiltTime = st.time + 7.5 + Math.random() * 7.0;
      }
      const isTilting = st.time < this.tiltHoldUntil && !isSleeping && !wantDJ && !this.dragging;
      if (!isTilting) this.tiltAngleTarget = 0;

      // Sleep Zzz floating bubbles
      if (isSleeping) {
        this.sleepBubbleCd -= dt;
        if (this.sleepBubbleCd <= 0) {
          this.sleepBubbleCd = 2.6 + Math.random() * 1.2;
          this.pushBubble('Zzz...', '#93C5FD', 1.8);
        }
      }

      // Natural blinking
      if (!isSleeping && this.live.petHead < 0.35 && nowMs >= this.happyUntil && !isDizzy) {
        if (st.time >= this.nextBlinkTime) {
          const el = st.time - this.nextBlinkTime;
          if (el < 0.08) st.blinkProgress = el / 0.08;
          else if (el < 0.17) st.blinkProgress = 1 - (el - 0.08) / 0.09;
          else {
            st.blinkProgress = 0;
            this.nextBlinkTime = st.time + (Math.random() < 0.16 ? 0.32 : 2.3 + Math.random() * 2.8);
          }
        }
      } else {
        st.blinkProgress += (0 - st.blinkProgress) * Math.min(1, dt * 10);
      }

      // DJ headphones ease in ONLY in DJ mode
      const wantMusic = wantDJ ? 1 : 0;
      let mi = st.musicIntensity || 0;
      mi += (wantMusic - mi) * Math.min(1, dt * (wantMusic > mi ? 3.8 : 4.6));
      st.musicIntensity = mi < 0.002 && !wantMusic ? 0 : mi;
      if (st.musicIntensity > 0.005) {
        st.musicPhase = ((st.musicPhase || 0) + dt * (4.6 + this.bass * 3.8)) % 6283.18;
      }

      const rhythm = st.musicIntensity * (this.playing ? 1 : 0.25) * (1 - Math.min(1, st.sleepiness * 1.1));
      const musicNod = Math.abs(Math.sin(st.musicPhase || 0)) * (0.14 + this.bass * 0.22) * rhythm;
      const musicSway = Math.sin((st.musicPhase || 0) * 0.5) * (0.075 + this.mid * 0.08) * rhythm;

      const cursorActive = this.live.pointerActive || this.remoteCursor.inRange;
      const rawYaw = this.live.pointerActive
        ? this.live.yaw
        : this.remoteCursor.inRange
          ? this.remoteCursor.nx
          : wantDJ
            ? Math.sin(st.time * 1.45) * 0.26
            : Math.sin(st.time * 0.7) * 0.12;
      const rawPitch = this.live.pointerActive
        ? this.live.pitch
        : this.remoteCursor.inRange
          ? this.remoteCursor.ny * 0.75
          : wantDJ
            ? 0.12
            : isLoafing
              ? -0.08
              : 0;

      let tYaw = rawYaw;
      let tPitch = rawPitch;
      if (this.laserActive) {
        tYaw = clamp((this.laserPos.x - 180) / 140, -1, 1);
        tPitch = clamp((this.laserPos.y - 140) / 110, -0.5, 0.85);
      } else if (isEating) {
        tYaw = 0.05;
        tPitch = 0.28 + Math.sin(st.time * 18) * 0.16;
      } else if (isSneeze) {
        tYaw = Math.sin(st.time * 42) * 0.52;
        tPitch = -0.25;
      }

      let tPetH = (this.live.petHead > 0.08 || nowMs < this.happyUntil) ? Math.max(this.live.petHead, nowMs < this.happyUntil ? 0.85 : 0) : 0;
      let tPetB = this.live.petBody > 0.08 ? this.live.petBody : 0;
      let tSleep = isSleeping ? 1 : 0;
      let tEarFold = Math.max(tPetH * 0.78, tPetB * 0.45, tSleep * 0.32, isAnger ? 0.92 : 0);
      let tSquash = 1 - tPetH * 0.05 - tPetB * 0.04 - (isLoafing ? 0.055 : 0) - (this.laserActive ? 0.04 : 0);
      let tHeadY = Math.max(tPetH * 3, tSleep * 6, isLoafing ? 2.5 : 0);
      if (isSleeping) tPitch = 0.35;

      const huntTarget = this.laserActive
        ? 1.0
        : (this.live.huntBurst > 0.1 && tPetH < 0.25 ? this.live.huntBurst : 0);
      if (huntTarget > 0) {
        tSquash = Math.min(tSquash, 1 - huntTarget * 0.07);
        tHeadY = Math.max(tHeadY, huntTarget * 4.5);
      }

      const k = Math.min(1, dt * 9);
      const lerp = (a, b) => a + (b - a) * k;
      st.huntIntensity = lerp(st.huntIntensity || 0, huntTarget);
      const hunt = clamp(st.huntIntensity, 0, 1);

      // Olive iris in calm pose <-> round big black grape eyes when hunting/curious/eating!
      const wantPupil = this.laserActive
        ? 1.48
        : isEating
          ? 1.38
          : (isTilting || this.remoteCursor.inRange)
            ? 1.24
            : clamp(0.90 + this.bass * 0.45, 0.90, 1.38);
      st.pupilScale = lerp(st.pupilScale || 0.92, wantPupil);

      const headK = 88 + hunt * 75;
      const headC = 14.5 + hunt * 4.5;
      this.springStep('headYaw', clamp(tYaw, -1, 1), dt, headK, headC);
      this.springStep('headPitch', clamp(tPitch + musicNod, -1, 1), dt, headK, headC);
      this.springStep('bodyTilt', tYaw * 0.045, dt, 90, 14);
      this.springStep(
        'headTilt',
        st.bodyTilt * 0.45 + st.headYaw * (0.11 + hunt * 0.05) - st.headYaw * st.headPitch * 0.04 + musicSway + this.tiltAngleTarget,
        dt,
        130,
        16
      );
      const gazeX = this.laserActive ? tYaw : (cursorActive ? (this.live.pointerActive ? this.live.gazeX : tYaw) : tYaw);
      const gazeY = this.laserActive ? tPitch : (cursorActive ? (this.live.pointerActive ? this.live.gazeY : tPitch) : tPitch);
      this.springStep('eyeGazeX', gazeX * 0.90, dt, 210 + hunt * 80, 21);
      this.springStep('eyeGazeY', gazeY * 0.88, dt, 210 + hunt * 80, 21);

      st.petHead = lerp(st.petHead || 0, tPetH);
      st.petBody = lerp(st.petBody || 0, tPetB);
      st.sleepiness = lerp(st.sleepiness || 0, tSleep);
      st.earFold = lerp(st.earFold || 0, tEarFold);
      st.earTwitch = lerp(st.earTwitch || 0, 0);
      st.bodySquash = lerp(st.bodySquash || 1, tSquash);
      st.headOffsetY = lerp(st.headOffsetY || 0, tHeadY);

      // Paw choreography across poses
      const pk = Math.min(1, dt * 16);
      if (this.dragging) {
        st.leftPawActive = false;
        st.rightPawActive = false;
      } else if (this.laserActive) {
        const useLeft = this.laserPos.x < 184;
        const pounceMul = nowMs < this.laserPounceUntil ? 0.92 : 0.65;
        st.leftPawActive = useLeft;
        st.rightPawActive = !useLeft;
        const lx = useLeft ? 164 + (this.laserPos.x - 164) * pounceMul : this.Renderer.LEFT_PAW_REST.x + 4;
        const ly = useLeft ? 235 + (this.laserPos.y - 235) * pounceMul : this.Renderer.LEFT_PAW_REST.y - 3;
        const rx = !useLeft ? 204 + (this.laserPos.x - 204) * pounceMul : this.Renderer.RIGHT_PAW_REST.x - 4;
        const ry = !useLeft ? 235 + (this.laserPos.y - 235) * pounceMul : this.Renderer.RIGHT_PAW_REST.y - 3;
        st.leftPaw.x += (lx - st.leftPaw.x) * pk;
        st.leftPaw.y += (ly - st.leftPaw.y) * pk;
        st.rightPaw.x += (rx - st.rightPaw.x) * pk;
        st.rightPaw.y += (ry - st.rightPaw.y) * pk;
      } else if (wantDJ && this.playing && !isSleeping && tPetH < 0.65) {
        st.leftPawActive = true;
        st.rightPawActive = true;
        const speedL = 7.4 + this.treble * 5.0;
        const radiusL = 6.5 + this.bass * 7.5;
        const lxTarget = 123 + Math.cos(st.time * speedL) * radiusL;
        const lyTarget = 259 + Math.sin(st.time * speedL) * (radiusL * 0.48);

        const mixCycle = Math.sin(st.time * 1.65);
        let rxTarget;
        let ryTarget;
        if (mixCycle > 0.35) {
          rxTarget = 174 + this.faderU * 24;
          ryTarget = 274 - this.beatPulse * 4.5;
        } else {
          const speedR = 6.8 + this.mid * 4.6;
          const radiusR = 6.5 + this.mid * 7.0;
          rxTarget = 244 + Math.sin(st.time * speedR) * radiusR;
          ryTarget = 264 + Math.cos(st.time * speedR) * (radiusR * 0.48);
        }

        st.leftPaw.x += (lxTarget - st.leftPaw.x) * pk;
        st.leftPaw.y += (lyTarget - st.leftPaw.y) * pk;
        st.rightPaw.x += (rxTarget - st.rightPaw.x) * pk;
        st.rightPaw.y += (ryTarget - st.rightPaw.y) * pk;
      } else if (isLoafing) {
        st.leftPawActive = true;
        st.rightPawActive = true;
        st.leftPaw.x += (172 - st.leftPaw.x) * pk * 0.45;
        st.leftPaw.y += (223 - st.leftPaw.y) * pk * 0.45;
        st.rightPaw.x += (196 - st.rightPaw.x) * pk * 0.45;
        st.rightPaw.y += (223 - st.rightPaw.y) * pk * 0.45;
      } else {
        st.leftPawActive = false;
        st.rightPawActive = false;
        st.leftPaw.x = lerp(st.leftPaw.x, this.Renderer.LEFT_PAW_REST.x);
        st.leftPaw.y = lerp(st.leftPaw.y, this.Renderer.LEFT_PAW_REST.y);
        st.rightPaw.x = lerp(st.rightPaw.x, this.Renderer.RIGHT_PAW_REST.x);
        st.rightPaw.y = lerp(st.rightPaw.y, this.Renderer.RIGHT_PAW_REST.y);
      }

      let effectivePose = 'idle';
      if (this.dragging) effectivePose = 'drag';
      else if (isDizzy) effectivePose = 'dizzy';
      else if (isAnger) effectivePose = 'anger';
      else if (isSleeping) effectivePose = 'sleep';
      else if (this.laserActive) effectivePose = 'hunt';
      else if (wantDJ) effectivePose = 'music';

      this.Renderer.stepPhysicsExtras(st, this.activeSkin, effectivePose, dt);

      this.ctx.setTransform(1, 0, 0, 1, 0, 0);
      this.Renderer.drawScene(this.ctx, this.activeSkin, st, {
        kbTheme: 'classicMilk',
        eyeTheme: this.eyeTheme,
        whiteOutline: true,
        eyeScale: 1.08,
        drawDesk: (c, s) => this.drawDJDeck(c, s),
      });

      // Sync canvas DPI transform before drawing overlays in logical 360x320 coords
      const res = this.canvas.width / LOGICAL_W;
      this.ctx.setTransform(res, 0, 0, res, 0, 0);
      this.drawExtrasOverlay(this.ctx, nowMs, dt);
    }

    if (this.active) {
      this.rafId = requestAnimationFrame((ms) => this.tick(ms));
    }
  }

  startLoop() {
    if (this.rafId) return;
    this.rafId = requestAnimationFrame((ms) => this.tick(ms));
  }
}
