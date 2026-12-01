import { activeLyricIndex } from './lyrics.js';
import { getAuroraPalette } from './aurora.js';

const GRID_RADIUS = 15;
const GRID_RADIUS_SQ = GRID_RADIUS * GRID_RADIUS;
const GRID_SIZE = GRID_RADIUS * 2 + 1;
const RING_TICK_COUNT = 72;
const CHASSIS_SEGMENTS = 96;

const DEFAULT_YAW = 0.44;
const DEFAULT_PITCH = 0.72;
const DEFAULT_ZOOM = 1.02;

// Normalized fixed directional light (upper front-left) and cool opposing rim light
const KEY_LIGHT = { x: -0.52, y: 0.76, z: 0.39 };
const RIM_LIGHT = { x: 0.68, y: 0.36, z: -0.64 };

// Base acoustic column mineral-slate undertones (before theme-energy tinting)
const OBSIDIAN_BASES = [
  [24, 34, 56], // deep obsidian slate
  [30, 42, 68], // midnight anodized titanium
  [36, 52, 82], // brushed sapphire graphite
  [28, 46, 74], // deep teal slate
];
const PEARL_HIGH = [242, 248, 255];

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function mixArr(c1, c2, t) {
  const k = clamp(t, 0, 1);
  return [
    Math.round(c1[0] + (c2[0] - c1[0]) * k),
    Math.round(c1[1] + (c2[1] - c1[1]) * k),
    Math.round(c1[2] + (c2[2] - c1[2]) * k),
  ];
}

function rgbStr(c, alpha = 1) {
  if (alpha >= 0.999) return `rgb(${c[0]},${c[1]},${c[2]})`;
  return `rgba(${c[0]},${c[1]},${c[2]},${alpha.toFixed(3)})`;
}

function mixRgb(c1, c2, t, alpha = 1) {
  return rgbStr(mixArr(c1, c2, t), alpha);
}

function hash2d(x, z) {
  const n = Math.sin(x * 127.1 + z * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

function pickBaseColor(gx, gz) {
  const h = hash2d(gx, gz);
  const zone = hash2d(Math.floor((gx + 16) / 4), Math.floor((gz + 16) / 4));
  const idx = Math.floor((h * 0.65 + zone * 0.35) * OBSIDIAN_BASES.length) % OBSIDIAN_BASES.length;
  return OBSIDIAN_BASES[idx];
}

function buildLattice() {
  const rods = [];
  const grid = Array.from({ length: GRID_SIZE }, () => new Array(GRID_SIZE).fill(null));
  for (let gx = -GRID_RADIUS; gx <= GRID_RADIUS; gx++) {
    for (let gz = -GRID_RADIUS; gz <= GRID_RADIUS; gz++) {
      if (gx * gx + gz * gz > GRID_RADIUS_SQ) continue;
      const r = Math.hypot(gx, gz);
      const rod = {
        gx,
        gz,
        r,
        rn: r / GRID_RADIUS,
        theta: Math.atan2(gz, gx),
        baseColor: pickBaseColor(gx, gz),
        zoneTone: hash2d(gx * 1.3 + 5, gz * 1.7 - 9),
        amp: 0.08 + hash2d(gx + 3, gz - 7) * 0.14,
        targetAmp: 0.12,
        phase: hash2d(gx * 2, gz * 2) * Math.PI * 2,
      };
      rods.push(rod);
      grid[gx + GRID_RADIUS][gz + GRID_RADIUS] = rod;
    }
  }
  return { rods, grid };
}

function buildDustMotes() {
  const motes = [];
  for (let i = 0; i < 38; i++) {
    const a = hash2d(i, 11) * Math.PI * 2;
    const rad = 2.0 + hash2d(i, 23) * 14.0;
    motes.push({
      x: Math.cos(a) * rad,
      z: Math.sin(a) * rad,
      yBase: 2.2 + hash2d(i, 37) * 4.8,
      speed: 0.5 + hash2d(i, 53) * 0.9,
      phase: hash2d(i, 71) * Math.PI * 2,
      size: 0.9 + hash2d(i, 97) * 1.5,
      tint: hash2d(i, 113),
    });
  }
  return motes;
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

export class Reactor3DStage {
  constructor(arenaEl) {
    this.arena = arenaEl;
    this.canvas = arenaEl.querySelector('#reactor3DCanvas');
    this.ctx = this.canvas ? this.canvas.getContext('2d') : null;

    const { rods, grid } = buildLattice();
    this.rods = rods;
    this.grid = grid;
    this.motes = buildDustMotes();

    // Live aurora palette (lerped smoothly toward active album theme)
    const initPal = getAuroraPalette();
    this.pal = {
      c1: [...initPal.c1],
      c2: [...initPal.c2],
      c3: [...initPal.c3],
      accent: [...initPal.accent],
    };

    // Perimeter bezel ticks
    this.ringStepCount = CHASSIS_SEGMENTS;
    this.ticks = [];
    for (let i = 0; i < RING_TICK_COUNT; i++) {
      const a0 = (i / RING_TICK_COUNT) * Math.PI * 2;
      const a1 = a0 + (Math.PI * 2) / RING_TICK_COUNT * 0.42;
      this.ticks.push({ a0, a1, am: (a0 + a1) * 0.5 });
    }

    // Bass ripple shockwaves
    this.ripples = [];
    this.prevBass = 0;
    this.lastRippleAt = 0;

    // Supersampled power-of-two (2048x1024) holographic lyric texture + WebGL perspective projector
    this.lyricCanvas = document.createElement('canvas');
    this.lyricCanvas.width = 2048;
    this.lyricCanvas.height = 1024;
    this.lyricCtx = this.lyricCanvas.getContext('2d');
    this.lastLyricSig = '';
    this.sweepNorm = 0.5;
    this.glState = this.initLyricGL();

    // Camera & orbit state
    this.yaw = DEFAULT_YAW;
    this.pitch = DEFAULT_PITCH;
    this.zoom = DEFAULT_ZOOM;
    this.targetYaw = DEFAULT_YAW;
    this.targetPitch = DEFAULT_PITCH;
    this.targetZoom = DEFAULT_ZOOM;
    this.velYaw = 0;
    this.velPitch = 0;
    this.dragging = false;
    this.lastPointer = null;
    this.autoOrbit = false;
    this.onOrbitChange = null;

    // Playback & audio state
    this.active = false;
    this.lyricProjection = 'surface'; // 'surface' | 'floating'
    this.playing = false;
    this.position = 0;
    this.lastPosAt = performance.now();
    this.offset = 0;
    this.track = null;
    this.lyrics = [];
    this.bins = new Float32Array(32);
    this.bass = 0;
    this.mid = 0;
    this.treble = 0;

    this.width = 1200;
    this.height = 760;
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.rafId = 0;
    this.time = 0;

    this.bindInput();
    this.observeResize();
    this.renderLyricTexture(true);
  }

  getChannelCount() {
    return this.rods.length;
  }

  observeResize() {
    this.syncSize();
    if (typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(() => this.syncSize());
      this.ro.observe(this.arena);
    } else {
      window.addEventListener('resize', () => this.syncSize());
    }
  }

  syncSize() {
    if (!this.canvas || !this.arena) return;
    const rect = this.arena.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.width = rect.width;
    this.height = rect.height;
    const bw = Math.round(rect.width * this.dpr);
    const bh = Math.round(rect.height * this.dpr);
    if (this.canvas.width !== bw || this.canvas.height !== bh) {
      this.canvas.width = bw;
      this.canvas.height = bh;
    }
  }

  bindInput() {
    if (!this.arena) return;
    this.arena.addEventListener('pointerdown', (ev) => {
      if (ev.target.closest('button, input, .reactor-hud-controls, .stage-topbar-actions')) return;
      this.dragging = true;
      this.lastPointer = { x: ev.clientX, y: ev.clientY };
      this.velYaw = 0;
      this.velPitch = 0;
      if (this.autoOrbit) {
        this.autoOrbit = false;
        this.onOrbitChange?.(false);
      }
      this.arena.setPointerCapture?.(ev.pointerId);
    });

    window.addEventListener('pointermove', (ev) => {
      if (!this.dragging || !this.lastPointer) return;
      const dx = ev.clientX - this.lastPointer.x;
      const dy = ev.clientY - this.lastPointer.y;
      this.lastPointer = { x: ev.clientX, y: ev.clientY };
      this.targetYaw -= dx * 0.0065;
      this.targetPitch = clamp(this.targetPitch + dy * 0.0055, 0.22, 1.38);
      this.velYaw = -dx * 0.0014;
      this.velPitch = dy * 0.0011;
    });

    const endDrag = () => {
      this.dragging = false;
      this.lastPointer = null;
    };
    window.addEventListener('pointerup', endDrag);
    window.addEventListener('pointercancel', endDrag);

    this.arena.addEventListener(
      'wheel',
      (ev) => {
        if (!this.active) return;
        ev.preventDefault();
        const factor = Math.exp(-ev.deltaY * 0.0011);
        this.targetZoom = clamp(this.targetZoom * factor, 0.65, 1.85);
      },
      { passive: false }
    );
  }

  setAutoOrbit(on) {
    this.autoOrbit = Boolean(on);
    this.onOrbitChange?.(this.autoOrbit);
  }

  toggleAutoOrbit() {
    this.setAutoOrbit(!this.autoOrbit);
    return this.autoOrbit;
  }

  setAnglePreset(preset) {
    this.velYaw = 0;
    this.velPitch = 0;
    switch (preset) {
      case 'low':
        this.targetYaw = 0.68;
        this.targetPitch = 0.30;
        this.targetZoom = 1.14;
        break;
      case 'top':
        this.targetYaw = 0.16;
        this.targetPitch = 1.26;
        this.targetZoom = 0.96;
        break;
      default:
        this.targetYaw = DEFAULT_YAW;
        this.targetPitch = DEFAULT_PITCH;
        this.targetZoom = DEFAULT_ZOOM;
        break;
    }
  }

  resetView() {
    this.setAutoOrbit(false);
    this.setAnglePreset('standard');
  }

  setLyricProjection(mode) {
    this.lyricProjection = mode === 'floating' ? 'floating' : 'surface';
    this.lastLyricSig = '';
    this.renderLyricTexture(true);
  }

  setActive(on) {
    const next = Boolean(on);
    if (this.active === next) return;
    this.active = next;
    this.arena.classList.toggle('hidden', !next);
    if (next) {
      this.syncSize();
      this.renderLyricTexture(true);
      this.startLoop();
    } else if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
  }

  setTrack(track, _proxiedCover, lyrics, offset) {
    this.track = track || null;
    this.lyrics = Array.isArray(lyrics) ? lyrics : [];
    this.offset = Number(offset) || 0;
    this.lastLyricSig = '';
    this.renderLyricTexture(true);
  }

  setPlayback(playing, position) {
    this.playing = Boolean(playing);
    this.position = Number(position) || 0;
    this.lastPosAt = performance.now();
  }

  pushSpectrum(bins) {
    if (!Array.isArray(bins) || bins.length === 0) return;
    for (let i = 0; i < 32; i++) {
      const target = clamp(Number(bins[i]) || 0, 0, 1);
      this.bins[i] += (target - this.bins[i]) * 0.44;
    }
    this.bass = avgRange(this.bins, 0, 5);
    this.mid = avgRange(this.bins, 6, 17);
    this.treble = avgRange(this.bins, 18, 31);

    // Trigger subtle concentric acoustic ripple on bass transients
    const now = performance.now();
    if (this.playing && this.bass > 0.34 && this.bass - this.prevBass > 0.065 && now - this.lastRippleAt > 260) {
      this.lastRippleAt = now;
      this.ripples.push({ r: 1.5, alpha: 0.72, speed: 9.5 + this.bass * 6 });
      if (this.ripples.length > 6) this.ripples.shift();
    }
    this.prevBass = this.bass;
  }

  currentLyricTime() {
    const dt = this.playing ? (performance.now() - this.lastPosAt) / 1000 : 0;
    return Math.max(0, this.position + dt + this.offset);
  }

  syncThemePalette(dt) {
    const target = getAuroraPalette();
    const k = clamp(dt * 4.5, 0.02, 0.25);
    let changed = false;
    for (const key of ['c1', 'c2', 'c3', 'accent']) {
      const cur = this.pal[key];
      const dst = target[key];
      for (let i = 0; i < 3; i++) {
        const nextVal = Math.round(lerp(cur[i], dst[i], k));
        if (nextVal !== cur[i]) {
          cur[i] = nextVal;
          changed = true;
        }
      }
    }
    if (changed) {
      this.lastLyricSig = '';
    }
  }

  renderLyricTexture(force = false) {
    const pos = this.currentLyricTime();
    const lines = this.lyrics;
    const idx = activeLyricIndex(lines, pos);
    const activeLine = idx >= 0 ? lines[idx] : null;
    const prevLine = idx > 0 ? lines[idx - 1] : null;
    const nextLine = idx >= 0 && idx + 1 < lines.length ? lines[idx + 1] : (idx < 0 && lines.length > 0 ? lines[0] : null);

    let wordStateKey = 'none';
    let wordFracs = null;
    if (activeLine && Array.isArray(activeLine.words) && activeLine.words.length > 0) {
      const words = activeLine.words;
      const lineEnd = idx + 1 < lines.length && lines[idx + 1].time > activeLine.time
        ? lines[idx + 1].time
        : words[words.length - 1].time + 0.65;
      wordFracs = new Array(words.length);
      let weightedDone = 0;
      for (let i = 0; i < words.length; i++) {
        const start = words[i].time;
        const end = i + 1 < words.length ? words[i + 1].time : lineEnd;
        let f = 0;
        if (pos >= end) f = 1;
        else if (pos > start) f = clamp((pos - start) / Math.max(0.08, end - start), 0, 1);
        wordFracs[i] = f;
        weightedDone += f;
      }
      this.sweepNorm = words.length > 0 ? clamp(weightedDone / words.length, 0, 1) : 0.5;
      wordStateKey = wordFracs.map((v) => Math.round(v * 20)).join(',');
    } else if (activeLine) {
      const lineStart = Math.max(0, activeLine.time);
      const lineEnd = idx + 1 < lines.length && lines[idx + 1].time > lineStart
        ? lines[idx + 1].time
        : lineStart + 4.0;
      const lineFrac = clamp((pos - lineStart) / Math.max(0.4, lineEnd - lineStart), 0, 1);
      this.sweepNorm = lineFrac;
      wordStateKey = `line:${Math.round(lineFrac * 30)}`;
    } else {
      this.sweepNorm = 0.5;
    }

    const accentKey = `${this.pal.accent[0]},${this.pal.accent[1]},${this.pal.accent[2]}`;
    const trackKey = this.track ? `${this.track.id}:${this.track.title}` : 'idle';
    const sig = `${trackKey}|${idx}|${this.playing ? 1 : 0}|${this.lyricProjection}|${accentKey}|${wordStateKey}`;
    if (!force && sig === this.lastLyricSig) return;
    this.lastLyricSig = sig;
    this.lyricDirtyGL = true;

    const ctx = this.lyricCtx;
    const W = this.lyricCanvas.width;
    const H = this.lyricCanvas.height;
    const cx = W * 0.5;
    const accentGlow = rgbStr(this.pal.accent, 0.82);
    const accentSoft = rgbStr(this.pal.accent, 0.34);

    ctx.clearRect(0, 0, W, H);

    // Wide feather depth vignette in midnight indigo (reaches 0 cleanly with zero visible oval edge)
    ctx.save();
    ctx.translate(cx, H * 0.5);
    ctx.scale(1, H / W);
    const veilR = W * 0.48;
    const veil = ctx.createRadialGradient(0, 0, W * 0.04, 0, 0, veilR);
    veil.addColorStop(0, 'rgba(6, 10, 22, 0.50)');
    veil.addColorStop(0.48, 'rgba(6, 10, 22, 0.24)');
    veil.addColorStop(0.84, 'rgba(6, 10, 22, 0.05)');
    veil.addColorStop(1, 'rgba(6, 10, 22, 0)');
    ctx.fillStyle = veil;
    ctx.beginPath();
    ctx.arc(0, 0, veilR, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const fontFamily = '"HarmonyOS Sans SC", "MiSans", "PingFang SC", "Microsoft YaHei UI", "Segoe UI", sans-serif';

    const drawCleanText = (text, x, y, font, fillStyle, glowColor, glowBlur) => {
      ctx.font = font;
      // Subtle ambient dark shadow for contrast against bright cyan rods without cartoon outline
      ctx.shadowColor = 'rgba(4, 7, 16, 0.88)';
      ctx.shadowBlur = 14;
      ctx.shadowOffsetY = 3;
      ctx.fillStyle = fillStyle;
      ctx.fillText(text, x, y);
      if (glowColor) {
        ctx.shadowColor = glowColor;
        ctx.shadowBlur = glowBlur;
        ctx.shadowOffsetY = 0;
        ctx.fillText(text, x, y);
      }
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;
    };

    if (!this.track) {
      drawCleanText(
        'H音乐厅 · 709 通道全息声场',
        cx,
        H * 0.43,
        `700 92px ${fontFamily}`,
        'rgba(248, 251, 255, 0.98)',
        accentGlow,
        30
      );
      drawCleanText(
        '选择一首歌，让同步歌词与极光频谱在 3D 声场阵列上共鸣律动',
        cx,
        H * 0.60,
        `500 42px ${fontFamily}`,
        'rgba(210, 230, 255, 0.88)',
        accentSoft,
        14
      );
      return;
    }

    if (!lines || lines.length === 0) {
      drawCleanText(
        this.fitText(ctx, this.track.title || '正在播放', W - 180, `700 96px ${fontFamily}`),
        cx,
        H * 0.43,
        `700 96px ${fontFamily}`,
        'rgba(248, 251, 255, 0.98)',
        accentGlow,
        30
      );
      const artist = Array.isArray(this.track.artists) && this.track.artists.length
        ? this.track.artists.map((a) => a.name).filter(Boolean).join(' / ')
        : 'H音乐厅 · CORE 01';
      drawCleanText(
        this.fitText(ctx, `${artist} · 纯音乐 / 全息声场共鸣中`, W - 200, `500 42px ${fontFamily}`),
        cx,
        H * 0.60,
        `500 42px ${fontFamily}`,
        'rgba(210, 230, 255, 0.88)',
        accentSoft,
        14
      );
      return;
    }

    // Previous lyric line
    if (prevLine?.text) {
      const prevFont = `500 44px ${fontFamily}`;
      const prevStr = this.fitText(ctx, prevLine.text, W - 220, prevFont);
      drawCleanText(prevStr, cx, 210, prevFont, 'rgba(196, 212, 240, 0.44)', null, 0);
    }

    // Active lyric line + progress hairline
    const mainText = activeLine?.text || this.track.title || '♪ 准备歌唱';
    const subText = activeLine?.translation || activeLine?.romanization || '';
    const mainY = subText ? 462 : 512;

    let fontSize = 104;
    let activeFont = `700 ${fontSize}px ${fontFamily}`;
    ctx.font = activeFont;
    while (ctx.measureText(mainText).width > W - 180 && fontSize > 52) {
      fontSize -= 2;
      activeFont = `700 ${fontSize}px ${fontFamily}`;
      ctx.font = activeFont;
    }

    if (activeLine && Array.isArray(activeLine.words) && activeLine.words.length > 0 && wordFracs) {
      const words = activeLine.words;
      const widths = words.map((w) => ctx.measureText(w.text || '').width);
      const totalWidth = widths.reduce((a, b) => a + b, 0);
      let cursorX = cx - totalWidth * 0.5;
      ctx.textAlign = 'left';

      for (let i = 0; i < words.length; i++) {
        const wText = words[i].text || '';
        const ww = widths[i];
        const frac = wordFracs[i];
        drawCleanText(wText, cursorX, mainY, activeFont, 'rgba(220, 234, 255, 0.44)', null, 0);

        if (frac > 0.01) {
          ctx.save();
          ctx.beginPath();
          ctx.rect(cursorX - 4, mainY - fontSize * 0.78, ww * frac + 6, fontSize * 1.56);
          ctx.clip();
          drawCleanText(wText, cursorX, mainY, activeFont, '#FFFFFF', accentGlow, 28);
          ctx.restore();
        }
        cursorX += ww;
      }
      ctx.textAlign = 'center';
    } else if (activeLine) {
      const fullW = ctx.measureText(mainText).width;
      const startX = cx - fullW * 0.5;
      drawCleanText(mainText, cx, mainY, activeFont, 'rgba(220, 234, 255, 0.46)', null, 0);

      const sweepW = fullW * clamp(this.sweepNorm, 0.08, 1);
      ctx.save();
      ctx.beginPath();
      ctx.rect(startX - 8, mainY - fontSize * 0.78, sweepW + 16, fontSize * 1.56);
      ctx.clip();
      drawCleanText(mainText, cx, mainY, activeFont, '#FFFFFF', accentGlow, 28);
      ctx.restore();
    } else {
      drawCleanText(mainText, cx, mainY, activeFont, '#FFFFFF', accentGlow, 26);
    }

    // Sleek luminous hairline bar beneath the active line
    const barW = Math.min(640, Math.max(240, ctx.measureText(mainText).width * 0.72));
    const barY = subText ? mainY + 62 : mainY + 68;
    ctx.fillStyle = 'rgba(180, 206, 248, 0.14)';
    ctx.fillRect(cx - barW * 0.5, barY, barW, 3);
    const fillW = barW * clamp(this.sweepNorm, 0.03, 1);
    const barGrad = ctx.createLinearGradient(cx - barW * 0.5, barY, cx - barW * 0.5 + fillW, barY);
    barGrad.addColorStop(0, rgbStr(this.pal.c2, 0.9));
    barGrad.addColorStop(1, rgbStr(this.pal.accent, 1));
    ctx.shadowColor = accentGlow;
    ctx.shadowBlur = 12;
    ctx.fillStyle = barGrad;
    ctx.fillRect(cx - barW * 0.5, barY, fillW, 3);
    ctx.shadowBlur = 0;

    // Translation / romanization subtitle
    if (subText) {
      const subFont = `500 42px ${fontFamily}`;
      const subStr = this.fitText(ctx, subText, W - 220, subFont);
      drawCleanText(subStr, cx, 608, subFont, 'rgba(196, 224, 255, 0.88)', accentSoft, 10);
    }

    // Next lyric line preview
    if (nextLine?.text) {
      const nextFont = `500 44px ${fontFamily}`;
      const nextStr = this.fitText(ctx, nextLine.text, W - 220, nextFont);
      drawCleanText(nextStr, cx, 810, nextFont, 'rgba(196, 212, 240, 0.44)', null, 0);
    }
  }

  initLyricGL() {
    const glCanvas = document.createElement('canvas');
    const gl = glCanvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: true });
    if (!gl) return null;

    const vsSrc = `
      attribute vec3 aPos;
      attribute vec2 aUV;
      uniform float uSinY, uCosY, uSinP, uCosP, uDist, uFocal, uCx, uCy, uW, uH;
      varying vec2 vUV;
      void main() {
        float rx = aPos.x * uCosY - aPos.z * uSinY;
        float rz = aPos.x * uSinY + aPos.z * uCosY;
        float camZ = max(8.0, uDist - (rz * uCosP + aPos.y * uSinP));
        float up = aPos.y * uCosP - rz * uSinP;
        float ndcX = rx * (2.0 * uFocal / uW) + camZ * (2.0 * uCx / uW - 1.0);
        float ndcY = up * (2.0 * uFocal / uH) + camZ * (1.0 - 2.0 * uCy / uH);
        gl_Position = vec4(ndcX, ndcY, 0.0, camZ);
        vUV = aUV;
      }
    `;
    const fsSrc = `
      precision mediump float;
      varying vec2 vUV;
      uniform sampler2D uTex;
      void main() {
        gl_FragColor = texture2D(uTex, vUV);
      }
    `;
    const compile = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) return null;
      return s;
    };
    const vs = compile(gl.VERTEX_SHADER, vsSrc);
    const fs = compile(gl.FRAGMENT_SHADER, fsSrc);
    if (!vs || !fs) return null;

    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(20), gl.DYNAMIC_DRAW);

    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    const uniforms = {};
    for (const name of ['uSinY', 'uCosY', 'uSinP', 'uCosP', 'uDist', 'uFocal', 'uCx', 'uCy', 'uW', 'uH', 'uTex']) {
      uniforms[name] = gl.getUniformLocation(prog, name);
    }

    return {
      canvas: glCanvas,
      gl,
      prog,
      buf,
      tex,
      aPos: gl.getAttribLocation(prog, 'aPos'),
      aUV: gl.getAttribLocation(prog, 'aUV'),
      uniforms,
    };
  }

  fitText(ctx, text, maxW, font) {
    if (font) ctx.font = font;
    if (ctx.measureText(text).width <= maxW) return text;
    let lo = 0;
    let hi = text.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (ctx.measureText(text.slice(0, mid) + '…').width <= maxW) lo = mid;
      else hi = mid - 1;
    }
    return text.slice(0, lo) + '…';
  }

  projectPoint(x, y, z, cam) {
    const rx = x * cam.cosY - z * cam.sinY;
    const rz = x * cam.sinY + z * cam.cosY;
    const camZ = cam.dist - (rz * cam.cosP + y * cam.sinP);
    const up = y * cam.cosP - rz * cam.sinP;
    const scale = cam.focal / Math.max(8, camZ);
    return {
      x: cam.cx + rx * scale,
      y: cam.cy - up * scale,
      s: scale,
      rz,
    };
  }

  updateSimulation(dt) {
    this.time += dt;
    this.syncThemePalette(dt);

    if (this.autoOrbit && !this.dragging) {
      this.targetYaw += dt * 0.22;
    } else if (!this.dragging) {
      if (Math.abs(this.velYaw) > 0.0001 || Math.abs(this.velPitch) > 0.0001) {
        this.targetYaw += this.velYaw;
        this.targetPitch = clamp(this.targetPitch + this.velPitch, 0.22, 1.38);
        this.velYaw *= 0.9;
        this.velPitch *= 0.9;
      }
    }

    const camEase = clamp(dt * 10, 0.05, 0.35);
    this.yaw += (this.targetYaw - this.yaw) * camEase;
    this.pitch += (this.targetPitch - this.pitch) * camEase;
    this.zoom += (this.targetZoom - this.zoom) * camEase;

    if (!this.playing) {
      this.bass *= 0.92;
      this.mid *= 0.92;
      this.treble *= 0.92;
      for (let i = 0; i < 32; i++) this.bins[i] *= 0.92;
    }

    for (let i = this.ripples.length - 1; i >= 0; i--) {
      const rp = this.ripples[i];
      rp.r += rp.speed * dt;
      rp.alpha -= dt * 0.65;
      if (rp.alpha <= 0.01 || rp.r > 16.2) {
        this.ripples.splice(i, 1);
      }
    }

    const t = this.time;
    const cosY = Math.cos(this.yaw);
    const sinY = Math.sin(this.yaw);
    const sweepU = -10.5 + this.sweepNorm * 21.0;

    for (let i = 0; i < this.rods.length; i++) {
      const rod = this.rods[i];
      let target;

      if (this.playing) {
        const binF = rod.rn * 30;
        const b0 = clamp(Math.floor(binF), 0, 30);
        const frac = binF - b0;
        const spec = this.bins[b0] * (1 - frac) + this.bins[b0 + 1] * frac;
        const ripple = Math.sin(rod.r * 0.60 - t * 4.5) * 0.5 + 0.5;
        const angular = Math.cos(rod.theta * 3 + t * 1.65) * 0.14 + 0.14;
        const coreBoost = (1 - rod.rn) * this.bass * 0.52;
        target = 0.11 + spec * 0.64 + ripple * (0.14 + this.mid * 0.32) + angular * (0.20 + this.treble * 0.48) + coreBoost;
      } else {
        // Sculpted idle aurora harmonic wave (rich 3D topography + cyan/rose highlights even on standby)
        const w1 = Math.sin(rod.r * 0.46 - t * 1.45) * 0.5 + 0.5;
        const w2 = Math.cos(rod.theta * 3 + rod.r * 0.28 - t * 0.95) * 0.5 + 0.5;
        const w3 = Math.sin(rod.gx * 0.28 + rod.gz * 0.22 - t * 1.1) * 0.5 + 0.5;
        target = 0.06 + w1 * 0.34 + w2 * 0.22 + w3 * 0.14;
      }

      // Add live bass ripple wave offset
      for (let k = 0; k < this.ripples.length; k++) {
        const rp = this.ripples[k];
        const dist = Math.abs(rod.r - rp.r);
        if (dist < 1.8) {
          target += (1 - dist / 1.8) * rp.alpha * 0.34;
        }
      }

      // Subtle resonant lift beneath active lyric sweep
      if (this.track) {
        const u = rod.gx * cosY - rod.gz * sinY;
        const v = -(rod.gx * sinY + rod.gz * cosY);
        if (Math.abs(v - 0.15) < 4.5) {
          const bandInfluence = Math.exp(-Math.pow((u - sweepU) / 4.2, 2)) * (1 - Math.abs(v - 0.15) / 4.5);
          target += bandInfluence * (this.playing ? 0.24 : 0.12);
        }
      }

      rod.targetAmp = clamp(target, 0.04, 1.0);
      const speed = rod.targetAmp > rod.amp ? 14 : 6.5;
      rod.amp += (rod.targetAmp - rod.amp) * clamp(dt * speed, 0.04, 0.45);
    }
  }

  drawContainmentVessel(ctx, cam) {
    const N = this.ringStepCount;
    const drawDisc = (radius, y, fill, stroke, lineWidth = 1) => {
      ctx.beginPath();
      for (let i = 0; i <= N; i++) {
        const a = (i / N) * Math.PI * 2;
        const p = this.projectPoint(Math.cos(a) * radius, y, Math.sin(a) * radius, cam);
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
      ctx.closePath();
      if (fill) {
        ctx.fillStyle = fill;
        ctx.fill();
      }
      if (stroke) {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = lineWidth;
        ctx.stroke();
      }
    };

    // Ambient aurora floor bloom directly beneath the hardware chassis
    const centerBase = this.projectPoint(0, -1.2, 0, cam);
    const bloomRadius = centerBase.s * (18.8 + this.bass * 1.4);
    const bloom = ctx.createRadialGradient(centerBase.x, centerBase.y, bloomRadius * 0.15, centerBase.x, centerBase.y, bloomRadius);
    bloom.addColorStop(0, rgbStr(this.pal.accent, 0.22 + this.bass * 0.16));
    bloom.addColorStop(0.55, rgbStr(this.pal.c2, 0.12 + this.mid * 0.08));
    bloom.addColorStop(1, 'rgba(6, 8, 15, 0)');
    ctx.fillStyle = bloom;
    ctx.beginPath();
    ctx.arc(centerBase.x, centerBase.y, bloomRadius, 0, Math.PI * 2);
    ctx.fill();

    // Soft cast shadow under deck
    drawDisc(17.5, -1.36, 'rgba(3, 5, 11, 0.78)', null);

    // 3D Cylindrical Beveled Chassis Skirt (y = 0.02 down to y = -1.32) visible from every yaw/pitch
    const skirtSegs = [];
    const rOuter = 16.55;
    for (let i = 0; i < N; i++) {
      const a0 = (i / N) * Math.PI * 2;
      const a1 = ((i + 1) / N) * Math.PI * 2;
      const am = (a0 + a1) * 0.5;
      const nx = Math.cos(am);
      const nz = Math.sin(am);
      const facing = nx * cam.sinY + nz * cam.cosY;
      if (facing < -0.18) continue;
      const rz = rOuter * facing;
      skirtSegs.push({ a0, a1, nx, nz, rz, facing });
    }
    skirtSegs.sort((a, b) => a.rz - b.rz);

    for (let i = 0; i < skirtSegs.length; i++) {
      const sg = skirtSegs[i];
      const cos0 = Math.cos(sg.a0);
      const sin0 = Math.sin(sg.a0);
      const cos1 = Math.cos(sg.a1);
      const sin1 = Math.sin(sg.a1);

      const t0 = this.projectPoint(cos0 * rOuter, 0.02, sin0 * rOuter, cam);
      const t1 = this.projectPoint(cos1 * rOuter, 0.02, sin1 * rOuter, cam);
      const b1 = this.projectPoint(cos1 * (rOuter - 0.18), -1.32, sin1 * (rOuter - 0.18), cam);
      const b0 = this.projectPoint(cos0 * (rOuter - 0.18), -1.32, sin0 * (rOuter - 0.18), cam);

      const keyDot = clamp(sg.nx * KEY_LIGHT.x + sg.nz * KEY_LIGHT.z, -1, 1);
      const rimDot = clamp(sg.nx * RIM_LIGHT.x + sg.nz * RIM_LIGHT.z, 0, 1);
      const lit = 0.5 + 0.5 * keyDot;
      const baseWall = mixArr([11, 16, 30], [26, 39, 68], lit * 0.72 + rimDot * 0.45);
      const wallCol = mixRgb(baseWall, this.pal.accent, rimDot * 0.22 + this.bass * 0.08);

      ctx.fillStyle = wallCol;
      ctx.beginPath();
      ctx.moveTo(t0.x, t0.y);
      ctx.lineTo(t1.x, t1.y);
      ctx.lineTo(b1.x, b1.y);
      ctx.lineTo(b0.x, b0.y);
      ctx.closePath();
      ctx.fill();

      // Subtle glowing accent hairline along upper machined chassis groove
      const m0 = this.projectPoint(cos0 * (rOuter + 0.02), -0.32, sin0 * (rOuter + 0.02), cam);
      const m1 = this.projectPoint(cos1 * (rOuter + 0.02), -0.32, sin1 * (rOuter + 0.02), cam);
      ctx.strokeStyle = rgbStr(this.pal.accent, 0.14 + sg.facing * 0.22 + this.bass * 0.18);
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(m0.x, m0.y);
      ctx.lineTo(m1.x, m1.y);
      ctx.stroke();
    }

    // Upper stepped precision bezel & recessed core floor
    drawDisc(16.55, 0.02, '#0C1222', rgbStr(this.pal.accent, 0.28), 1.4);
    drawDisc(16.16, 0.08, null, 'rgba(184, 210, 248, 0.24)', 1.0);
    drawDisc(15.54, 0.0, '#090E1B', 'rgba(120, 148, 200, 0.25)', 1.0);

    // Subtle expanding acoustic ripple rings inside core floor
    for (let k = 0; k < this.ripples.length; k++) {
      const rp = this.ripples[k];
      drawDisc(rp.r, 0.06, null, rgbStr(this.pal.accent, rp.alpha * 0.48), 1.4);
    }

    // 72 spectrum-reactive crystal bezel ticks
    const rIn = 15.65;
    const rOut = 16.01;
    for (let i = 0; i < this.ticks.length; i++) {
      const { a0, a1 } = this.ticks[i];
      const binIdx = Math.floor((i / this.ticks.length) * 32) % 32;
      const spec = clamp(this.bins[binIdx] || 0, 0, 1);
      const glow = this.playing ? 0.35 + spec * 0.65 : 0.28 + 0.16 * (Math.sin(this.time * 1.8 + i * 0.26) * 0.5 + 0.5);
      const cTick = mixArr(this.pal.c2, this.pal.accent, glow);
      ctx.fillStyle = mixRgb(cTick, PEARL_HIGH, clamp((glow - 0.55) * 1.4, 0, 0.8), 0.72 + glow * 0.28);

      const p0 = this.projectPoint(Math.cos(a0) * rIn, 0.09, Math.sin(a0) * rIn, cam);
      const p1 = this.projectPoint(Math.cos(a1) * rIn, 0.09, Math.sin(a1) * rIn, cam);
      const p2 = this.projectPoint(Math.cos(a1) * rOut, 0.09, Math.sin(a1) * rOut, cam);
      const p3 = this.projectPoint(Math.cos(a0) * rOut, 0.09, Math.sin(a0) * rOut, cam);
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.lineTo(p3.x, p3.y);
      ctx.closePath();
      ctx.fill();
    }
  }

  drawControlRods(ctx, cam) {
    const half = 0.41;
    const xFaceSign = cam.sinY >= 0 ? 1 : -1;
    const zFaceSign = cam.cosY >= 0 ? 1 : -1;
    const gxStep = cam.sinY >= 0 ? 1 : -1;
    const gzStep = cam.cosY >= 0 ? 1 : -1;
    const gxStart = gxStep > 0 ? -GRID_RADIUS : GRID_RADIUS;
    const gzStart = gzStep > 0 ? -GRID_RADIUS : GRID_RADIUS;
    const boreSquash = Math.max(0.24, Math.sin(this.pitch));

    // Directional lighting dot products per visible face normal
    const ndotlX = xFaceSign * KEY_LIGHT.x * 0.5 + 0.5;
    const rimX = clamp(xFaceSign * RIM_LIGHT.x, 0, 1);
    const ndotlZ = zFaceSign * KEY_LIGHT.z * 0.5 + 0.5;
    const rimZ = clamp(zFaceSign * RIM_LIGHT.z, 0, 1);

    const xLoBase = mixArr([13, 19, 34], [26, 38, 66], ndotlX * 0.72 + rimX * 0.35);
    const xHiBase = mixArr(xLoBase, this.pal.c2, 0.36 + rimX * 0.25);
    const zLoBase = mixArr([10, 15, 28], [22, 33, 58], ndotlZ * 0.72 + rimZ * 0.35);
    const zHiBase = mixArr(zLoBase, this.pal.c2, 0.32 + rimZ * 0.25);

    const sideLowX = rgbStr(xLoBase);
    const sideLowZ = rgbStr(zLoBase);

    let maxCenterHeight = 1.6;

    for (let gx = gxStart; gx >= -GRID_RADIUS && gx <= GRID_RADIUS; gx += gxStep) {
      const row = this.grid[gx + GRID_RADIUS];
      for (let gz = gzStart; gz >= -GRID_RADIUS && gz <= GRID_RADIUS; gz += gzStep) {
        const rod = row[gz + GRID_RADIUS];
        if (!rod) continue;

        const hRod = 0.38 + rod.amp * 3.15;
        const hSplit = hRod * 0.62;
        if (rod.r < 9 && hRod > maxCenterHeight) {
          maxCenterHeight = hRod;
        }

        const x0 = gx - half;
        const x1 = gx + half;
        const z0 = gz - half;
        const z1 = gz + half;

        const t00 = this.projectPoint(x0, hRod, z0, cam);
        const t10 = this.projectPoint(x1, hRod, z0, cam);
        const t11 = this.projectPoint(x1, hRod, z1, cam);
        const t01 = this.projectPoint(x0, hRod, z1, cam);

        const energyCol = mixArr(this.pal.c2, this.pal.accent, clamp((rod.amp - 0.14) * 1.15, 0, 1));
        const collarMix = clamp(rod.amp * 0.75, 0.08, 0.85);

        // X-facing side wall (lower anodized AO base + upper luminous collar)
        const xFace = xFaceSign > 0 ? x1 : x0;
        const xtA = xFaceSign > 0 ? t10 : t00;
        const xtB = xFaceSign > 0 ? t11 : t01;
        const xmA = this.projectPoint(xFace, hSplit, z0, cam);
        const xmB = this.projectPoint(xFace, hSplit, z1, cam);
        const xbA = this.projectPoint(xFace, 0, z0, cam);
        const xbB = this.projectPoint(xFace, 0, z1, cam);

        ctx.fillStyle = sideLowX;
        ctx.beginPath();
        ctx.moveTo(xmA.x, xmA.y);
        ctx.lineTo(xmB.x, xmB.y);
        ctx.lineTo(xbB.x, xbB.y);
        ctx.lineTo(xbA.x, xbA.y);
        ctx.closePath();
        ctx.fill();

        ctx.fillStyle = mixRgb(xHiBase, energyCol, collarMix * 0.75);
        ctx.beginPath();
        ctx.moveTo(xtA.x, xtA.y);
        ctx.lineTo(xtB.x, xtB.y);
        ctx.lineTo(xmB.x, xmB.y);
        ctx.lineTo(xmA.x, xmA.y);
        ctx.closePath();
        ctx.fill();

        // Z-facing side wall (lower anodized AO base + upper luminous collar)
        const zFace = zFaceSign > 0 ? z1 : z0;
        const ztA = zFaceSign > 0 ? t01 : t00;
        const ztB = zFaceSign > 0 ? t11 : t10;
        const zmA = this.projectPoint(x0, hSplit, zFace, cam);
        const zmB = this.projectPoint(x1, hSplit, zFace, cam);
        const zbA = this.projectPoint(x0, 0, zFace, cam);
        const zbB = this.projectPoint(x1, 0, zFace, cam);

        ctx.fillStyle = sideLowZ;
        ctx.beginPath();
        ctx.moveTo(zmA.x, zmA.y);
        ctx.lineTo(zmB.x, zmB.y);
        ctx.lineTo(zbB.x, zbB.y);
        ctx.lineTo(zbA.x, zbA.y);
        ctx.closePath();
        ctx.fill();

        ctx.fillStyle = mixRgb(zHiBase, energyCol, collarMix * 0.68);
        ctx.beginPath();
        ctx.moveTo(ztA.x, ztA.y);
        ctx.lineTo(ztB.x, ztB.y);
        ctx.lineTo(zmB.x, zmB.y);
        ctx.lineTo(zmA.x, zmA.y);
        ctx.closePath();
        ctx.fill();

        // Multi-zone obsidian / indigo / aurora-cyan / pearl-rose crystal cap contrast
        let capArr;
        if (rod.zoneTone < 0.28) {
          // Deep obsidian slate anchor tiles with crisp rim energy
          capArr = mixArr([18, 25, 42], this.pal.c2, clamp(rod.amp * 0.55, 0, 0.55));
        } else if (rod.zoneTone < 0.62) {
          // Sapphire indigo acoustic columns shifting smoothly toward cyan accent
          capArr = mixArr(rod.baseColor, this.pal.c2, clamp(0.24 + rod.amp * 0.58, 0, 0.85));
        } else if (rod.zoneTone < 0.88) {
          // Aurora cyan crystal pillars
          capArr = mixArr([26, 52, 86], this.pal.accent, clamp(0.22 + rod.amp * 0.78, 0, 1));
        } else {
          // Subtle warm aurora rose-violet accents
          capArr = mixArr([36, 36, 74], this.pal.c3, clamp(0.18 + rod.amp * 0.68, 0, 0.9));
        }
        if (rod.amp > 0.38) {
          capArr = mixArr(capArr, this.pal.accent, clamp((rod.amp - 0.38) * 0.85, 0, 0.65));
        }
        if (rod.amp > 0.64) {
          capArr = mixArr(capArr, PEARL_HIGH, clamp((rod.amp - 0.64) * 2.2, 0, 0.90));
        }

        ctx.fillStyle = rgbStr(capArr);
        ctx.beginPath();
        ctx.moveTo(t00.x, t00.y);
        ctx.lineTo(t10.x, t10.y);
        ctx.lineTo(t11.x, t11.y);
        ctx.lineTo(t01.x, t01.y);
        ctx.closePath();
        ctx.fill();

        // Crisp metallic chamfer edge on top cap
        ctx.strokeStyle = mixRgb([84, 114, 164], PEARL_HIGH, rod.amp * 0.85, 0.32 + rod.amp * 0.48);
        ctx.lineWidth = 0.85;
        ctx.stroke();

        // Recessed micro-well + luminous optical waveguide core
        const tcX = (t00.x + t10.x + t11.x + t01.x) * 0.25;
        const tcY = (t00.y + t10.y + t11.y + t01.y) * 0.25;
        const boreR = Math.max(1.2, t11.s * 0.115);
        const boreRY = Math.max(0.8, boreR * boreSquash);

        ctx.fillStyle = 'rgba(6, 9, 19, 0.88)';
        ctx.beginPath();
        ctx.ellipse(tcX, tcY, boreR, boreRY, 0, 0, Math.PI * 2);
        ctx.fill();

        const coreGlow = clamp(0.16 + rod.amp * 0.95, 0, 1);
        const emitterTint = rod.zoneTone > 0.86 ? this.pal.c3 : this.pal.accent;
        ctx.fillStyle = mixRgb(emitterTint, PEARL_HIGH, clamp((rod.amp - 0.42) * 1.4, 0, 0.85), 0.32 + coreGlow * 0.66);
        ctx.beginPath();
        ctx.ellipse(tcX, tcY, boreR * (0.42 + coreGlow * 0.22), boreRY * (0.42 + coreGlow * 0.22), 0, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    return maxCenterHeight;
  }

  drawAtmosphericMotes(ctx, cam) {
    const t = this.time;
    for (let i = 0; i < this.motes.length; i++) {
      const m = this.motes[i];
      const y = m.yBase + Math.sin(t * m.speed + m.phase) * 0.48 + this.treble * 0.45;
      const p = this.projectPoint(m.x, y, m.z, cam);
      const r = clamp((p.s / 24) * m.size * (0.85 + this.treble * 0.45), 0.8, 3.2);
      const col = m.tint > 0.62 ? this.pal.c3 : this.pal.accent;
      const pulse = 0.22 + 0.38 * (Math.sin(t * m.speed * 1.4 + m.phase) * 0.5 + 0.5);
      ctx.fillStyle = rgbStr(col, pulse);
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  drawProjectedLyrics(ctx, cam, centerRodPeak) {
    const texW = this.lyricCanvas.width;
    const texH = this.lyricCanvas.height;

    if (this.lyricProjection === 'floating') {
      const floatBob = Math.sin(this.time * 1.5) * 0.14;
      const anchor = this.projectPoint(0, Math.max(3.6, centerRodPeak + 1.85 + floatBob), 0, cam);
      const scale = clamp((anchor.s / 24) * (0.96 + this.bass * 0.08), 0.48, 1.42);
      const drawW = Math.min(this.width * 0.80, 760 * scale);
      const drawH = drawW * (texH / texW);

      // Holographic projection reflection halo on deck below floating lyrics
      const floorAnchor = this.projectPoint(0, centerRodPeak + 0.25, 0, cam);
      const haloR = drawW * 0.42;
      ctx.save();
      ctx.translate(floorAnchor.x, floorAnchor.y);
      ctx.scale(1, Math.max(0.28, Math.sin(this.pitch) * 0.65));
      const halo = ctx.createRadialGradient(0, 0, haloR * 0.1, 0, 0, haloR);
      halo.addColorStop(0, rgbStr(this.pal.accent, 0.22 + this.mid * 0.12));
      halo.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(0, 0, haloR, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      ctx.save();
      ctx.globalAlpha = 0.98;
      ctx.drawImage(this.lyricCanvas, anchor.x - drawW * 0.5, anchor.y - drawH * 0.5, drawW, drawH);
      ctx.restore();
      return;
    }

    // Surface mode: angle-adaptive holographic lyric plane hovering cleanly above the array
    // Lies flat from overhead angles, and gently pitches up toward the viewer at low horizon angles.
    const tilt = clamp((0.68 - this.pitch) * 1.15, 0, 0.58);
    const cosT = Math.cos(tilt);
    const sinT = Math.sin(tilt);

    const yPlane = clamp(centerRodPeak * 0.72 + 1.05 + sinT * 1.35, 1.55, 4.35);
    const halfU = 14.4;
    const halfV = 7.2;
    const vCenter = 0.15;

    const uX = cam.cosY;
    const uZ = -cam.sinY;
    const vX = -cam.sinY * cosT;
    const vY = sinT;
    const vZ = -cam.cosY * cosT;

    // Soft glowing projection halo directly onto array below lyric center
    const centerP = this.projectPoint(vCenter * vX, yPlane - 0.35, vCenter * vZ, cam);
    const glowR = centerP.s * 11.5;
    ctx.save();
    ctx.translate(centerP.x, centerP.y);
    ctx.scale(1, Math.max(0.32, Math.sin(this.pitch + tilt * 0.6) * 0.75));
    const surfaceHalo = ctx.createRadialGradient(0, 0, glowR * 0.08, 0, 0, glowR);
    surfaceHalo.addColorStop(0, rgbStr(this.pal.accent, 0.16 + this.bass * 0.10));
    surfaceHalo.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = surfaceHalo;
    ctx.beginPath();
    ctx.arc(0, 0, glowR, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    const vTop = vCenter + halfV;
    const vBot = vCenter - halfV;
    const tl3 = { x: -halfU * uX + vTop * vX, y: yPlane + vTop * vY, z: -halfU * uZ + vTop * vZ };
    const tr3 = { x: halfU * uX + vTop * vX, y: yPlane + vTop * vY, z: halfU * uZ + vTop * vZ };
    const bl3 = { x: -halfU * uX + vBot * vX, y: yPlane + vBot * vY, z: -halfU * uZ + vBot * vZ };
    const br3 = { x: halfU * uX + vBot * vX, y: yPlane + vBot * vY, z: halfU * uZ + vBot * vZ };

    if (this.drawLyricQuadGL(ctx, cam, tl3, tr3, bl3, br3)) {
      return;
    }

    // Software fallback (only if WebGL context unavailable)
    const pTL = this.projectPoint(tl3.x, tl3.y, tl3.z, cam);
    const pTR = this.projectPoint(tr3.x, tr3.y, tr3.z, cam);
    const pBL = this.projectPoint(bl3.x, bl3.y, bl3.z, cam);
    const dx = (pTR.x - pTL.x) / texW;
    const dy = (pTR.y - pTL.y) / texW;
    const vx = (pBL.x - pTL.x) / texH;
    const vy = (pBL.y - pTL.y) / texH;
    if (Math.abs(dx * vy - dy * vx) > 1e-6) {
      ctx.save();
      ctx.transform(dx, dy, vx, vy, pTL.x, pTL.y);
      ctx.drawImage(this.lyricCanvas, 0, 0);
      ctx.restore();
    }
  }

  drawLyricQuadGL(ctx, cam, tl, tr, bl, br) {
    const gs = this.glState;
    if (!gs) return false;
    const { canvas, gl, prog, buf, tex, aPos, aUV, uniforms } = gs;
    const bw = Math.round(cam.w * this.dpr);
    const bh = Math.round(cam.h * this.dpr);
    if (canvas.width !== bw || canvas.height !== bh) {
      canvas.width = bw;
      canvas.height = bh;
    }

    gl.viewport(0, 0, bw, bh);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.useProgram(prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    if (this.lyricDirtyGL) {
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.lyricCanvas);
      gl.generateMipmap(gl.TEXTURE_2D);
      this.lyricDirtyGL = false;
    }

    const verts = new Float32Array([
      tl.x, tl.y, tl.z, 0, 0,
      tr.x, tr.y, tr.z, 1, 0,
      bl.x, bl.y, bl.z, 0, 1,
      br.x, br.y, br.z, 1, 1,
    ]);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, verts);

    const stride = 20;
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 3, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(aUV);
    gl.vertexAttribPointer(aUV, 2, gl.FLOAT, false, stride, 12);

    gl.uniform1f(uniforms.uSinY, cam.sinY);
    gl.uniform1f(uniforms.uCosY, cam.cosY);
    gl.uniform1f(uniforms.uSinP, cam.sinP);
    gl.uniform1f(uniforms.uCosP, cam.cosP);
    gl.uniform1f(uniforms.uDist, cam.dist);
    gl.uniform1f(uniforms.uFocal, cam.focal);
    gl.uniform1f(uniforms.uCx, cam.cx);
    gl.uniform1f(uniforms.uCy, cam.cy);
    gl.uniform1f(uniforms.uW, cam.w);
    gl.uniform1f(uniforms.uH, cam.h);
    gl.uniform1i(uniforms.uTex, 0);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    ctx.drawImage(canvas, 0, 0, cam.w, cam.h);
    return true;
  }

  renderFrame(dt) {
    if (!this.ctx || !this.canvas) return;
    this.updateSimulation(dt);
    this.renderLyricTexture(false);

    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    const dpr = this.dpr;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const cam = {
      sinY: Math.sin(this.yaw),
      cosY: Math.cos(this.yaw),
      sinP: Math.sin(this.pitch),
      cosP: Math.cos(this.pitch),
      dist: 48 / this.zoom,
      focal: Math.min(w, h) * 1.24,
      cx: w * 0.5,
      cy: h * 0.445,
      w,
      h,
    };

    this.drawContainmentVessel(ctx, cam);
    const centerPeak = this.drawControlRods(ctx, cam);
    this.drawAtmosphericMotes(ctx, cam);
    this.drawProjectedLyrics(ctx, cam, centerPeak);
  }

  startLoop() {
    if (this.rafId) return;
    let last = performance.now();
    const tick = (now) => {
      if (!this.active) {
        this.rafId = 0;
        return;
      }
      const dt = Math.min(0.05, Math.max(0.004, (now - last) / 1000));
      last = now;
      this.renderFrame(dt);
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }
}
