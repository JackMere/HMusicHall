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
  { id: 'orangeWhite', url: '/kurocat/skins/orangeWhite.kurocat', eyeTheme: 'warmAmber', label: '橘白猫' },
  { id: 'black', url: '/kurocat/skins/black.kurocat', eyeTheme: 'neonChartreuse', label: '经典黑猫' },
  { id: 'siamese', url: '/kurocat/skins/siamese.kurocat', eyeTheme: 'siameseBlue', label: '暹罗猫' },
  { id: 'shorthair', url: '/kurocat/skins/shorthair.kurocat', eyeTheme: 'iceCyan', label: '银渐层' },
];

const SKIN_STORAGE_KEY = 'hmusic.kurocat.skin';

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
    this.eyeTheme = 'warmAmber';

    const savedId = localStorage.getItem(SKIN_STORAGE_KEY);
    if (savedId) {
      const idx = SKIN_CATALOG.findIndex((s) => s.id === savedId);
      if (idx >= 0) this.skinIndex = idx;
    }

    // Audio telemetry
    this.bins = new Float32Array(32);
    this.bass = 0;
    this.mid = 0;
    this.treble = 0;
    this.prevBass = 0;
    this.prevTreble = 0;
    this.beatPulse = 0;

    // Turntable & mixer animation
    this.leftAngle = 0.2;
    this.rightAngle = 1.6;
    this.faderU = 0.5;
    this.happyUntil = 0;
    this.nextBlinkTime = 2.4;
    this.nextEarTwitch = 3.0;
    this.noteTimer = 0;

    // Interaction / cursor tracking state (matches KuroCat web-pet.js)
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

    this.rafId = 0;
    this.lastFrameMs = performance.now();

    this.initFallbackSkin();
    this.loadSkins();
    this.syncCanvasSize();
  }

  initFallbackSkin() {
    if (!this.Spec || !this.Renderer) return;
    const templates = this.Spec.OFFICIAL_TEMPLATES;
    if (Array.isArray(templates) && templates.length > 0) {
      const picked = templates.find((t) => t && t.id === 'black') || templates[0];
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
          if (entry.id === 'orangeWhite') {
            if (!resolved.palette.nose) resolved.palette.nose = { r: 0.91, g: 0.49, b: 0.54, a: 1 };
            if (!resolved.palette.mouth) resolved.palette.mouth = { r: 0.60, g: 0.41, b: 0.33, a: 0.92 };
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
    return this.applySkinByIndex(this.skinIndex + 1);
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
    this.playing = Boolean(playing);
    if (this.playing) {
      this.live.lastActivity = performance.now();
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

    // Beat onset detection -> natural spring impulses + sparkles
    if (bassRise > 0.06 && this.bass > 0.24) {
      this.beatPulse = 1;
      this.springVel.headPitch = (this.springVel.headPitch || 0) + 3.2 * (0.6 + this.bass);
      this.state.bodySquash = Math.min(this.state.bodySquash || 1, 0.945 - this.bass * 0.035);
      this.state.tailAgility = Math.min(1, (this.state.tailAgility || 0) + 0.25);

      if (this.bass > 0.44) {
        this.happyUntil = performance.now() + 580;
        this.live.huntBurst = Math.min(1, this.live.huntBurst + 0.65);
      }
      if (this.state.sparkles && this.state.sparkles.length < 10 && Math.random() < 0.6) {
        this.state.sparkles.push({
          x: 130 + Math.random() * 108,
          y: 66 + Math.random() * 44,
          vx: (Math.random() - 0.5) * 18,
          vy: -18 - Math.random() * 14,
          life: 0,
          maxLife: 0.75,
          size: 3.2 + Math.random() * 2.0,
        });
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

    if (this.activeSkin && this.Renderer) {
      const pos = this.clientToCanvasPos(clientX, clientY);
      const hit = this.Renderer.hitTestCat(pos, this.activeSkin, this.state);
      if (hit === 'head') {
        this.live.petHead = Math.min(1, this.live.petHead + 0.14);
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
    this.live.lastActivity = performance.now();
    if (this.activeSkin && this.Renderer && typeof clientX === 'number' && typeof clientY === 'number') {
      const pos = this.clientToCanvasPos(clientX, clientY);
      const hit = this.Renderer.hitTestCat(pos, this.activeSkin, this.state);
      if (hit === 'body') {
        this.live.petBody = 0.95;
      } else {
        this.live.petHead = 1.0;
      }
    } else {
      this.live.petHead = 1.0;
    }
    this.springVel.headPitch = (this.springVel.headPitch || 0) + 2.4;
    if (this.state.sparkles && this.state.sparkles.length < 14) {
      for (let i = 0; i < 4; i++) {
        this.state.sparkles.push({
          x: 158 + (Math.random() - 0.5) * 52,
          y: 86 + (Math.random() - 0.5) * 24,
          vx: (Math.random() - 0.5) * 20,
          vy: -22 - Math.random() * 14,
          life: 0,
          maxLife: 0.85,
          size: 3.6 + Math.random() * 1.8,
        });
      }
    }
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

  /**
   * 2.5D KuroCat-style dual-turntable DJ controller matching KuroCat's angled desk perspective
   * and white sticker outline aesthetic.
   */
  drawDJDeck(ctx, state) {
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

    // Sticker white outer outline matching whiteOutline: true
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

    // Soft desk drop shadow
    traceQuad(
      { x: tl.x, y: tl.y + depth + 2.5 },
      { x: tr.x, y: tr.y + depth + 2.5 },
      { x: br.x, y: br.y + depth + 3.5 },
      { x: bl.x, y: bl.y + depth + 3.5 },
      7
    );
    ctx.fillStyle = 'rgba(0, 0, 0, 0.24)';
    ctx.fill();

    // Deck base bevel
    traceQuad(
      { x: tl.x, y: tl.y + depth },
      { x: tr.x, y: tr.y + depth },
      { x: br.x, y: br.y + depth },
      { x: bl.x, y: bl.y + depth },
      6.5
    );
    ctx.fillStyle = '#14161D';
    ctx.fill();

    // Top deck plate
    traceQuad(tl, tr, br, bl, 6.0);
    ctx.fillStyle = '#232732';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = 0.9;
    ctx.stroke();

    // Dual Vinyl Turntables
    const drawPlatter = (uCenter, vCenter, angle, labelColor) => {
      const c = qPt(uCenter, vCenter);
      ctx.save();
      ctx.translate(c.x, c.y);
      ctx.rotate(0.036); // align gently with angled deck horizon

      // Platter rim
      ctx.fillStyle = '#13161E';
      ctx.beginPath();
      ctx.ellipse(0, 0, 34, 17.5, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
      ctx.lineWidth = 1.0;
      ctx.stroke();

      // Vinyl grooves
      ctx.fillStyle = '#090B10';
      ctx.beginPath();
      ctx.ellipse(0, 0, 30.5, 15.5, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.ellipse(0, 0, 23, 11.6, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(0, 0, 17, 8.6, 0, 0, Math.PI * 2);
      ctx.stroke();

      // Rotating cue marker (visibly spins when playing!)
      const mx0 = Math.cos(angle) * 10.5;
      const my0 = Math.sin(angle) * 5.3;
      const mx1 = Math.cos(angle) * 26.5;
      const my1 = Math.sin(angle) * 13.4;
      ctx.strokeStyle = 'rgba(248, 250, 252, 0.85)';
      ctx.lineWidth = 2.0;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(mx0, my0);
      ctx.lineTo(mx1, my1);
      ctx.stroke();

      // Label + spindle
      ctx.fillStyle = labelColor;
      ctx.beginPath();
      ctx.ellipse(0, 0, 9.6, 4.9, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#F8FAFC';
      ctx.beginPath();
      ctx.ellipse(0, 0, 2.1, 1.1, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    };

    drawPlatter(0.215, 0.50, this.leftAngle, '#F5B029');
    drawPlatter(0.785, 0.50, this.rightAngle, '#38BDF8');

    // Center Mixer: 4 RGB Performance Pads
    const padCols = ['#38BDF8', '#A78BFA', '#F472B6', '#FBBF24'];
    for (let i = 0; i < 4; i++) {
      const u0 = 0.425 + i * 0.039;
      const u1 = u0 + 0.031;
      const p0 = qPt(u0, 0.16);
      const p1 = qPt(u1, 0.16);
      const p2 = qPt(u1, 0.34);
      const p3 = qPt(u0, 0.34);
      const e = this.playing ? this.bins[i * 7] || 0 : 0.08;
      traceQuad(p0, p1, p2, p3, 1.4);
      ctx.fillStyle = e > 0.22 ? padCols[i] : 'rgba(255, 255, 255, 0.16)';
      ctx.fill();
    }

    // Dual 4-Segment LED VU Level Bars
    const drawVU = (u0, level) => {
      for (let s = 0; s < 4; s++) {
        const v1 = 0.68 - s * 0.13;
        const v0 = v1 - 0.09;
        const p0 = qPt(u0, v0);
        const p1 = qPt(u0 + 0.018, v0);
        const p2 = qPt(u0 + 0.018, v1);
        const p3 = qPt(u0, v1);
        const lit = level > s * 0.22;
        ctx.fillStyle = !lit
          ? 'rgba(255, 255, 255, 0.10)'
          : s >= 3
            ? '#FB7185'
            : s >= 2
              ? '#FBBF24'
              : '#34D399';
        traceQuad(p0, p1, p2, p3, 0.6);
        ctx.fill();
      }
    };
    drawVU(0.395, this.playing ? this.bass * 1.15 : 0.1);
    drawVU(0.587, this.playing ? (this.mid + this.treble) * 0.78 : 0.1);

    // Crossfader slot & moving knob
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

    // Subtle front LED accent line synced to bass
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

      // Decay petting & hunt burst smoothly
      this.live.petHead = Math.max(0, this.live.petHead - dt * 0.58);
      this.live.petBody = Math.max(0, this.live.petBody - dt * 0.58);
      this.live.huntBurst = Math.max(0, this.live.huntBurst - dt * 0.9);

      // Tail wag & irregular ear twitch
      st.tailPhase += dt * (this.playing ? 3.8 + this.bass * 3.4 : 2.3);
      if (st.time >= this.nextEarTwitch) {
        st.earTwitch = (Math.random() < 0.5 ? -1 : 1) * 1.45;
        this.nextEarTwitch = st.time + 2.4 + Math.random() * 4.0;
      }

      const idleSec = (nowMs - this.live.lastActivity) / 1000;
      const isSleeping = !this.playing && idleSec > 26;

      // Natural blinking
      if (!isSleeping && this.live.petHead < 0.35) {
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

      // KuroCat native 2.5D headphones ease in smoothly when playing music!
      const wantMusic = this.playing ? 1 : 0;
      let mi = st.musicIntensity || 0;
      mi += (wantMusic - mi) * Math.min(1, dt * (wantMusic > mi ? 3.4 : 2.0));
      st.musicIntensity = mi < 0.002 && !wantMusic ? 0 : mi;
      if (st.musicIntensity > 0.005) {
        st.musicPhase = ((st.musicPhase || 0) + dt * (4.6 + this.bass * 3.8)) % 6283.18;
      }

      const rhythm = st.musicIntensity * (1 - Math.min(1, st.sleepiness * 1.1));
      const musicNod = Math.abs(Math.sin(st.musicPhase || 0)) * (0.14 + this.bass * 0.22) * rhythm;
      const musicSway = Math.sin((st.musicPhase || 0) * 0.5) * (0.075 + this.mid * 0.08) * rhythm;

      let tYaw = this.live.pointerActive
        ? this.live.yaw
        : this.playing
          ? Math.sin(st.time * 1.45) * 0.26
          : Math.sin(st.time * 0.7) * 0.14;
      let tPitch = this.live.pointerActive ? this.live.pitch : this.playing ? 0.12 : 0;
      let tPetH = this.live.petHead > 0.08 ? this.live.petHead : 0;
      let tPetB = this.live.petBody > 0.08 ? this.live.petBody : 0;
      let tSleep = isSleeping ? Math.min(1, (idleSec - 26) / 3.0) : 0;
      let tEarFold = Math.max(tPetH * 0.78, tPetB * 0.45, tSleep * 0.32);
      let tSquash = 1 - tPetH * 0.05 - tPetB * 0.04;
      let tHeadY = Math.max(tPetH * 3, tSleep * 6);
      if (isSleeping) tPitch = 0.35 * tSleep;

      const huntTarget = this.live.huntBurst > 0.1 && tPetH < 0.25 ? this.live.huntBurst : 0;
      if (huntTarget > 0) {
        tSquash = Math.min(tSquash, 1 - huntTarget * 0.07);
        tHeadY = Math.max(tHeadY, huntTarget * 4.5);
      }

      const k = Math.min(1, dt * 9);
      const lerp = (a, b) => a + (b - a) * k;
      st.huntIntensity = lerp(st.huntIntensity || 0, huntTarget);
      const hunt = clamp(st.huntIntensity, 0, 1);

      const headK = 88 + hunt * 75;
      const headC = 14.5 + hunt * 4.5;
      this.springStep('headYaw', clamp(tYaw, -1, 1), dt, headK, headC);
      this.springStep('headPitch', clamp(tPitch + musicNod, -1, 1), dt, headK, headC);
      this.springStep('bodyTilt', tYaw * 0.045, dt, 90, 14);
      this.springStep(
        'headTilt',
        st.bodyTilt * 0.45 + st.headYaw * (0.11 + hunt * 0.05) - st.headYaw * st.headPitch * 0.04 + musicSway,
        dt,
        130,
        16
      );
      this.springStep('eyeGazeX', (this.live.pointerActive ? this.live.gazeX : tYaw) * 0.88, dt, 210 + hunt * 80, 21);
      this.springStep('eyeGazeY', (this.live.pointerActive ? this.live.gazeY : tPitch) * 0.85, dt, 210 + hunt * 80, 21);

      st.petHead = lerp(st.petHead || 0, tPetH);
      st.petBody = lerp(st.petBody || 0, tPetB);
      st.sleepiness = lerp(st.sleepiness || 0, tSleep);
      st.earFold = lerp(st.earFold || 0, tEarFold);
      st.earTwitch = lerp(st.earTwitch || 0, 0);
      st.bodySquash = lerp(st.bodySquash || 1, tSquash);
      st.headOffsetY = lerp(st.headOffsetY || 0, tHeadY);

      // DJ turntable scratching paw choreography!
      if (this.playing && !isSleeping && tPetH < 0.65) {
        st.leftPawActive = true;
        st.rightPawActive = true;
        const speedL = 7.4 + this.treble * 5.0;
        const radiusL = 6.5 + this.bass * 7.5;
        const lxTarget = 123 + Math.cos(st.time * speedL) * radiusL;
        const lyTarget = 259 + Math.sin(st.time * speedL) * (radiusL * 0.48);

        // Right paw alternates between scratching the right platter and sliding the center fader!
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

        const pk = Math.min(1, dt * 18);
        st.leftPaw.x += (lxTarget - st.leftPaw.x) * pk;
        st.leftPaw.y += (lyTarget - st.leftPaw.y) * pk;
        st.rightPaw.x += (rxTarget - st.rightPaw.x) * pk;
        st.rightPaw.y += (ryTarget - st.rightPaw.y) * pk;
      } else {
        st.leftPawActive = false;
        st.rightPawActive = false;
        st.leftPaw.x = lerp(st.leftPaw.x, this.Renderer.LEFT_PAW_REST.x);
        st.leftPaw.y = lerp(st.leftPaw.y, this.Renderer.LEFT_PAW_REST.y);
        st.rightPaw.x = lerp(st.rightPaw.x, this.Renderer.RIGHT_PAW_REST.x);
        st.rightPaw.y = lerp(st.rightPaw.y, this.Renderer.RIGHT_PAW_REST.y);
      }

      const effectivePose = this.playing ? 'music' : isSleeping ? 'sleep' : 'idle';
      this.Renderer.stepPhysicsExtras(st, this.activeSkin, effectivePose, dt);

      this.ctx.setTransform(1, 0, 0, 1, 0, 0);
      this.Renderer.drawScene(this.ctx, this.activeSkin, st, {
        kbTheme: 'classicMilk',
        eyeTheme: this.eyeTheme,
        whiteOutline: true,
        eyeScale: 1.08,
        drawDesk: (c, s) => this.drawDJDeck(c, s),
      });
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
