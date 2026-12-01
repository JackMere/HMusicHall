import { activeLyricIndex } from './lyrics.js';
import { getAuroraPalette } from './aurora.js';

const GRID_RADIUS = 15;
const GRID_RADIUS_SQ = GRID_RADIUS * GRID_RADIUS;
const GRID_SIZE = GRID_RADIUS * 2 + 1;
const RING_TICK_COUNT = 72;
const CHASSIS_SEGMENTS = 96;
const MAX_GLYPH_QUADS = 260;

const DEFAULT_YAW = 0.44;
const DEFAULT_PITCH = 0.72;
const DEFAULT_ZOOM = 1.02;

const KEY_LIGHT = { x: -0.52, y: 0.76, z: 0.39 };
const RIM_LIGHT = { x: 0.68, y: 0.36, z: -0.64 };

const OBSIDIAN_BASES = [
  [24, 34, 56],
  [30, 42, 68],
  [36, 52, 82],
  [28, 46, 74],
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
        targetAmp: 0.14,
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

    const initPal = getAuroraPalette();
    this.pal = {
      c1: [...initPal.c1],
      c2: [...initPal.c2],
      c3: [...initPal.c3],
      accent: [...initPal.accent],
    };

    this.ringStepCount = CHASSIS_SEGMENTS;
    this.ticks = [];
    for (let i = 0; i < RING_TICK_COUNT; i++) {
      const a0 = (i / RING_TICK_COUNT) * Math.PI * 2;
      const a1 = a0 + (Math.PI * 2) / RING_TICK_COUNT * 0.42;
      this.ticks.push({ a0, a1 });
    }

    this.ripples = [];
    this.prevBass = 0;
    this.lastRippleAt = 0;

    // Power-of-two (2048x1024) padded per-character glyph atlas + batched WebGL renderer
    this.lyricCanvas = document.createElement('canvas');
    this.lyricCanvas.width = 2048;
    this.lyricCanvas.height = 1024;
    this.lyricCtx = this.lyricCanvas.getContext('2d');
    this.glyphs = [];
    this.glyphHeights = new Map();
    this.activeBarMeta = null;
    this.lastLyricSig = '';
    this.lastAtlasTrack = '';
    this.lastAtlasLineIdx = -999;
    this.sweepNorm = 0.5;
    this.glState = this.initLyricGL();
    this.lyricDirtyGL = true;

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

    this.debugStats = { glyphCount: 0, minY: 0, maxY: 0, spreadY: 0, sampleYs: [] };
    if (typeof window !== 'undefined') {
      window.__hmusicReactorDebug = () => this.debugStats;
    }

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

    const now = performance.now();
    if (this.playing && this.bass > 0.32 && this.bass - this.prevBass > 0.06 && now - this.lastRippleAt > 240) {
      this.lastRippleAt = now;
      this.ripples.push({ r: 1.5, alpha: 0.78, speed: 9.5 + this.bass * 6.5 });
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

  sampleFieldAmp(wx, wz) {
    const gx = Math.floor(wx);
    const gz = Math.floor(wz);
    const fx = wx - gx;
    const fz = wz - gz;
    let sum = 0;
    let wSum = 0;
    for (let dx = 0; dx <= 1; dx++) {
      const ix = gx + dx + GRID_RADIUS;
      if (ix < 0 || ix >= GRID_SIZE) continue;
      const wxW = dx === 0 ? 1 - fx : fx;
      const row = this.grid[ix];
      for (let dz = 0; dz <= 1; dz++) {
        const iz = gz + dz + GRID_RADIUS;
        if (iz < 0 || iz >= GRID_SIZE) continue;
        const rod = row[iz];
        if (!rod) continue;
        const w = wxW * (dz === 0 ? 1 - fz : fz);
        sum += rod.amp * w;
        wSum += w;
      }
    }
    if (wSum <= 0.001) return 0.12 + this.bass * 0.22;
    return sum / wSum;
  }

  sampleFieldHeight(wx, wz) {
    return 0.35 + this.sampleFieldAmp(wx, wz) * 3.55;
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
      wordStateKey = wordFracs.map((v) => Math.round(v * 16)).join(',');
    } else if (activeLine) {
      const lineStart = Math.max(0, activeLine.time);
      const lineEnd = idx + 1 < lines.length && lines[idx + 1].time > lineStart
        ? lines[idx + 1].time
        : lineStart + 4.0;
      const lineFrac = clamp((pos - lineStart) / Math.max(0.4, lineEnd - lineStart), 0, 1);
      this.sweepNorm = lineFrac;
      wordStateKey = `line:${Math.round(lineFrac * 32)}`;
    } else {
      this.sweepNorm = 0.5;
    }

    const accentKey = `${this.pal.accent[0]},${this.pal.accent[1]},${this.pal.accent[2]}`;
    const trackKey = this.track ? `${this.track.id}:${this.track.title}` : 'idle';
    const sig = `${trackKey}|${idx}|${this.playing ? 1 : 0}|${this.lyricProjection}|${accentKey}|${wordStateKey}`;
    if (!force && sig === this.lastLyricSig) return;
    this.lastLyricSig = sig;
    this.lyricDirtyGL = true;

    if (trackKey !== this.lastAtlasTrack || idx !== this.lastAtlasLineIdx) {
      this.glyphHeights.clear();
      this.lastAtlasTrack = trackKey;
      this.lastAtlasLineIdx = idx;
    }

    const ctx = this.lyricCtx;
    const W = this.lyricCanvas.width;
    const H = this.lyricCanvas.height;
    ctx.clearRect(0, 0, W, H);

    const fontFamily = '"HarmonyOS Sans SC", "MiSans", "PingFang SC", "Microsoft YaHei UI", "Segoe UI", sans-serif';
    const accentGlow = rgbStr(this.pal.accent, 0.88);
    const accentSoft = rgbStr(this.pal.accent, 0.42);
    const worldPerPx = 27.6 / 1920; // ~0.014375 world units per atlas px

    // Build structured line descriptors with per-character fill/glow fractions
    const lineSpecs = [];
    if (!this.track) {
      const titleChars = Array.from('H音乐厅 · 709 通道全息声场');
      lineSpecs.push({
        role: 'main',
        vCenter: 0.75,
        clearance: 0.65,
        bounceScale: 1.0,
        fontSize: 82,
        weight: 700,
        maxPxW: 1740,
        baseFill: 'rgba(248, 251, 255, 0.98)',
        glowColor: accentGlow,
        glowBlur: 24,
        chars: titleChars.map((ch) => ({ ch, sung: 1.0 })),
      });
      const subChars = Array.from('选择一首歌，让同步歌词与极光频谱在声场上逐字律动');
      lineSpecs.push({
        role: 'sub',
        vCenter: -2.05,
        clearance: 0.46,
        bounceScale: 0.85,
        fontSize: 38,
        weight: 500,
        maxPxW: 1680,
        baseFill: 'rgba(210, 230, 255, 0.88)',
        glowColor: accentSoft,
        glowBlur: 12,
        chars: subChars.map((ch) => ({ ch, sung: 0.0 })),
      });
      this.activeBarMeta = null;
    } else if (!lines || lines.length === 0) {
      const titleFont = `700 84px ${fontFamily}`;
      const titleTxt = this.fitText(ctx, this.track.title || '正在播放', 1720, titleFont);
      lineSpecs.push({
        role: 'main',
        vCenter: 0.75,
        clearance: 0.65,
        bounceScale: 1.0,
        fontSize: 84,
        weight: 700,
        maxPxW: 1720,
        baseFill: 'rgba(248, 251, 255, 0.98)',
        glowColor: accentGlow,
        glowBlur: 24,
        chars: Array.from(titleTxt).map((ch) => ({ ch, sung: 1.0 })),
      });
      const artist = Array.isArray(this.track.artists) && this.track.artists.length
        ? this.track.artists.map((a) => a.name).filter(Boolean).join(' / ')
        : 'H音乐厅 · CORE 01';
      const subFont = `500 38px ${fontFamily}`;
      const subTxt = this.fitText(ctx, `${artist} · 纯音乐 / 全息声场共鸣中`, 1680, subFont);
      lineSpecs.push({
        role: 'sub',
        vCenter: -2.05,
        clearance: 0.46,
        bounceScale: 0.85,
        fontSize: 38,
        weight: 500,
        maxPxW: 1680,
        baseFill: 'rgba(210, 230, 255, 0.88)',
        glowColor: accentSoft,
        glowBlur: 12,
        chars: Array.from(subTxt).map((ch) => ({ ch, sung: 0.0 })),
      });
      this.activeBarMeta = null;
    } else {
      if (prevLine?.text) {
        const pf = `500 38px ${fontFamily}`;
        const pt = this.fitText(ctx, prevLine.text, 1600, pf);
        lineSpecs.push({
          role: 'prev',
          vCenter: 4.15,
          clearance: 0.44,
          bounceScale: 0.75,
          fontSize: 38,
          weight: 500,
          maxPxW: 1600,
          baseFill: 'rgba(198, 214, 242, 0.48)',
          glowColor: null,
          glowBlur: 0,
          chars: Array.from(pt).map((ch) => ({ ch, sung: 0.0 })),
        });
      }

      const mainText = activeLine?.text || this.track.title || '♪ 准备歌唱';
      const subText = activeLine?.translation || activeLine?.romanization || '';
      const charList = [];
      if (activeLine && Array.isArray(activeLine.words) && activeLine.words.length > 0 && wordFracs) {
        for (let wi = 0; wi < activeLine.words.length; wi++) {
          const w = activeLine.words[wi];
          const wf = wordFracs[wi];
          for (const ch of Array.from(w.text || '')) {
            charList.push({ ch, sung: wf });
          }
        }
      } else {
        const rawChars = Array.from(mainText);
        const total = Math.max(1, rawChars.length);
        for (let ci = 0; ci < rawChars.length; ci++) {
          const f = activeLine ? clamp(this.sweepNorm * total - ci, 0, 1) : 1.0;
          charList.push({ ch: rawChars[ci], sung: f });
        }
      }

      lineSpecs.push({
        role: 'main',
        vCenter: subText ? 0.75 : 0.25,
        clearance: 0.68,
        bounceScale: 1.05,
        fontSize: 88,
        weight: 700,
        maxPxW: 1740,
        minFontSize: 48,
        baseFill: 'rgba(220, 234, 255, 0.48)',
        activeFill: '#FFFFFF',
        glowColor: accentGlow,
        glowBlur: 24,
        chars: charList,
      });

      if (subText) {
        const sf = `500 38px ${fontFamily}`;
        const st = this.fitText(ctx, subText, 1620, sf);
        lineSpecs.push({
          role: 'sub',
          vCenter: -1.85,
          clearance: 0.46,
          bounceScale: 0.82,
          fontSize: 38,
          weight: 500,
          maxPxW: 1620,
          baseFill: 'rgba(196, 224, 255, 0.90)',
          glowColor: accentSoft,
          glowBlur: 10,
          chars: Array.from(st).map((ch) => ({ ch, sung: 0.0 })),
        });
      }

      if (nextLine?.text) {
        const nf = `500 38px ${fontFamily}`;
        const nt = this.fitText(ctx, nextLine.text, 1600, nf);
        lineSpecs.push({
          role: 'next',
          vCenter: -4.25,
          clearance: 0.44,
          bounceScale: 0.75,
          fontSize: 38,
          weight: 500,
          maxPxW: 1600,
          baseFill: 'rgba(198, 214, 242, 0.48)',
          glowColor: null,
          glowBlur: 0,
          chars: Array.from(nt).map((ch) => ({ ch, sung: 0.0 })),
        });
      }
    }

    // Shelf-pack every non-whitespace character into isolated padded cells on the 2048x1024 atlas
    const packedGlyphs = [];
    let shelfX = 8;
    let shelfY = 8;
    let shelfH = 0;

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    for (const spec of lineSpecs) {
      let fontSize = spec.fontSize;
      const minSize = spec.minFontSize || 34;
      let fontStr = `${spec.weight} ${fontSize}px ${fontFamily}`;
      ctx.font = fontStr;
      let lineChars = spec.chars;

      const joined = lineChars.map((c) => c.ch).join('');
      while (ctx.measureText(joined).width > spec.maxPxW && fontSize > minSize) {
        fontSize -= 2;
        fontStr = `${spec.weight} ${fontSize}px ${fontFamily}`;
        ctx.font = fontStr;
      }
      if (ctx.measureText(joined).width > spec.maxPxW) {
        const fitted = this.fitText(ctx, joined, spec.maxPxW, fontStr);
        const fittedArr = Array.from(fitted);
        const nextChars = [];
        for (let i = 0; i < fittedArr.length; i++) {
          const src = i < lineChars.length ? lineChars[i] : lineChars[lineChars.length - 1];
          nextChars.push({ ch: fittedArr[i], sung: src ? src.sung : 0 });
        }
        lineChars = nextChars;
      }

      const advs = lineChars.map((c) => ctx.measureText(c.ch).width);
      const totalAdv = advs.reduce((a, b) => a + b, 0);

      if (spec.role === 'main') {
        const barHalf = clamp(totalAdv * 0.42 * worldPerPx, 3.2, 11.2);
        this.activeBarMeta = {
          halfU: barHalf,
          vPos: spec.vCenter - 1.25,
          sweep: clamp(this.sweepNorm, 0.04, 1),
        };
      }

      const padX = clamp(Math.round(fontSize * 0.28), 14, 26);
      const padY = clamp(Math.round(fontSize * 0.34), 16, 30);
      const cellH = Math.ceil(fontSize * 1.18) + padY * 2;

      let cursorPx = -totalAdv * 0.5;
      for (let ci = 0; ci < lineChars.length; ci++) {
        const { ch, sung } = lineChars[ci];
        const adv = advs[ci];
        const uCenter = (cursorPx + adv * 0.5) * worldPerPx;
        cursorPx += adv;

        if (!ch || /^\s$/.test(ch)) {
          continue;
        }

        const cellW = Math.ceil(adv) + padX * 2;
        if (shelfX + cellW > W - 8) {
          shelfX = 8;
          shelfY += shelfH + 6;
          shelfH = 0;
        }
        if (shelfY + cellH > H - 4) {
          break;
        }

        const drawX = shelfX + cellW * 0.5;
        const drawY = shelfY + cellH * 0.5;
        ctx.font = fontStr;

        // Draw base layer with dark depth cushion (no cartoon outline)
        ctx.shadowColor = 'rgba(4, 7, 16, 0.90)';
        ctx.shadowBlur = 12;
        ctx.shadowOffsetY = 2;
        ctx.fillStyle = sung > 0.98 && spec.activeFill ? spec.activeFill : spec.baseFill;
        ctx.fillText(ch, drawX, drawY);

        if (sung > 0.01 && spec.activeFill) {
          if (sung < 0.99) {
            ctx.save();
            ctx.beginPath();
            ctx.rect(drawX - adv * 0.5 - 3, shelfY, adv * sung + 5, cellH);
            ctx.clip();
            ctx.shadowColor = spec.glowColor || accentGlow;
            ctx.shadowBlur = spec.glowBlur || 24;
            ctx.shadowOffsetY = 0;
            ctx.fillStyle = spec.activeFill;
            ctx.fillText(ch, drawX, drawY);
            ctx.restore();
          } else {
            ctx.shadowColor = spec.glowColor || accentGlow;
            ctx.shadowBlur = spec.glowBlur || 24;
            ctx.shadowOffsetY = 0;
            ctx.fillStyle = spec.activeFill;
            ctx.fillText(ch, drawX, drawY);
          }
        } else if (spec.glowColor) {
          ctx.shadowColor = spec.glowColor;
          ctx.shadowBlur = spec.glowBlur || 12;
          ctx.shadowOffsetY = 0;
          ctx.fillStyle = spec.baseFill;
          ctx.fillText(ch, drawX, drawY);
        }

        ctx.shadowBlur = 0;
        ctx.shadowOffsetY = 0;

        const key = `${spec.role}:${ci}`;
        packedGlyphs.push({
          key,
          role: spec.role,
          charIndex: ci,
          uCenter,
          vCenter: spec.vCenter,
          clearance: spec.clearance,
          bounceScale: spec.bounceScale,
          worldW: cellW * worldPerPx,
          worldH: cellH * worldPerPx,
          u0: shelfX / W,
          v0: shelfY / H,
          u1: (shelfX + cellW) / W,
          v1: (shelfY + cellH) / H,
          sung,
          ySmooth: this.glyphHeights.get(key) ?? null,
        });

        shelfX += cellW + 6;
        if (cellH > shelfH) shelfH = cellH;
      }
    }

    this.glyphs = packedGlyphs;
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

    const vbo = gl.createBuffer();
    const verts = new Float32Array(MAX_GLYPH_QUADS * 4 * 5);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, verts.byteLength, gl.DYNAMIC_DRAW);

    const indices = new Uint16Array(MAX_GLYPH_QUADS * 6);
    for (let i = 0; i < MAX_GLYPH_QUADS; i++) {
      const vBase = i * 4;
      const iBase = i * 6;
      indices[iBase + 0] = vBase + 0;
      indices[iBase + 1] = vBase + 1;
      indices[iBase + 2] = vBase + 2;
      indices[iBase + 3] = vBase + 2;
      indices[iBase + 4] = vBase + 1;
      indices[iBase + 5] = vBase + 3;
    }
    const ibo = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);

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
      vbo,
      ibo,
      verts,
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
      const u = rod.gx * cosY - rod.gz * sinY;
      const v = -(rod.gx * sinY + rod.gz * cosY);
      let target;

      if (this.playing) {
        // Blend radial concentric bands + left-to-right spatial frequency bands so
        // different horizontal positions beneath the lyrics pulse independently.
        const binRadF = rod.rn * 30;
        const br0 = clamp(Math.floor(binRadF), 0, 30);
        const radSpec = this.bins[br0] * (1 - (binRadF - br0)) + this.bins[br0 + 1] * (binRadF - br0);

        const binHorizF = clamp((u + 14.5) / 29.0, 0, 1) * 30;
        const bh0 = clamp(Math.floor(binHorizF), 0, 30);
        const horizSpec = this.bins[bh0] * (1 - (binHorizF - bh0)) + this.bins[bh0 + 1] * (binHorizF - bh0);

        const spec = radSpec * 0.45 + horizSpec * 0.55;
        const travelWave = Math.sin(u * 0.34 - t * 4.4) * 0.5 + 0.5;
        const radialWave = Math.sin(rod.r * 0.56 - t * 4.2) * 0.5 + 0.5;
        const coreBoost = (1 - rod.rn) * this.bass * 0.42;
        target = 0.08 + spec * 0.68 + travelWave * (0.14 + this.mid * 0.28) + radialWave * (0.08 + this.treble * 0.25) + coreBoost;
      } else {
        // Sculpted idle harmonic travelling wave (left->right + radial standing wave) so
        // different characters across the soundfield clearly undulate at different heights.
        const waveLR = Math.sin(u * 0.38 - t * 2.25) * 0.5 + 0.5;
        const waveRad = Math.sin(rod.r * 0.48 - t * 1.55) * 0.5 + 0.5;
        const waveDiag = Math.cos(rod.theta * 3 + t * 0.9) * 0.5 + 0.5;
        target = 0.06 + waveLR * 0.42 + waveRad * 0.24 + waveDiag * 0.10;
      }

      for (let k = 0; k < this.ripples.length; k++) {
        const rp = this.ripples[k];
        const dist = Math.abs(rod.r - rp.r);
        if (dist < 1.9) {
          target += (1 - dist / 1.9) * rp.alpha * 0.36;
        }
      }

      if (this.track && Math.abs(v - 0.15) < 4.5) {
        const bandInfluence = Math.exp(-Math.pow((u - sweepU) / 4.0, 2)) * (1 - Math.abs(v - 0.15) / 4.5);
        target += bandInfluence * (this.playing ? 0.24 : 0.12);
      }

      rod.targetAmp = clamp(target, 0.04, 1.0);
      const speed = rod.targetAmp > rod.amp ? 15 : 7.0;
      rod.amp += (rod.targetAmp - rod.amp) * clamp(dt * speed, 0.04, 0.48);
    }

    this.lastDt = dt;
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

    drawDisc(17.5, -1.36, 'rgba(3, 5, 11, 0.78)', null);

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
      skirtSegs.push({ a0, a1, nx, nz, rz: rOuter * facing, facing });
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

      const m0 = this.projectPoint(cos0 * (rOuter + 0.02), -0.32, sin0 * (rOuter + 0.02), cam);
      const m1 = this.projectPoint(cos1 * (rOuter + 0.02), -0.32, sin1 * (rOuter + 0.02), cam);
      ctx.strokeStyle = rgbStr(this.pal.accent, 0.14 + sg.facing * 0.22 + this.bass * 0.18);
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(m0.x, m0.y);
      ctx.lineTo(m1.x, m1.y);
      ctx.stroke();
    }

    drawDisc(16.55, 0.02, '#0C1222', rgbStr(this.pal.accent, 0.28), 1.4);
    drawDisc(16.16, 0.08, null, 'rgba(184, 210, 248, 0.24)', 1.0);
    drawDisc(15.54, 0.0, '#090E1B', 'rgba(120, 148, 200, 0.25)', 1.0);

    for (let k = 0; k < this.ripples.length; k++) {
      const rp = this.ripples[k];
      drawDisc(rp.r, 0.06, null, rgbStr(this.pal.accent, rp.alpha * 0.48), 1.4);
    }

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

        const hRod = 0.35 + rod.amp * 3.55;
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

        let capArr;
        if (rod.zoneTone < 0.28) {
          capArr = mixArr([18, 25, 42], this.pal.c2, clamp(rod.amp * 0.55, 0, 0.55));
        } else if (rod.zoneTone < 0.62) {
          capArr = mixArr(rod.baseColor, this.pal.c2, clamp(0.24 + rod.amp * 0.58, 0, 0.85));
        } else if (rod.zoneTone < 0.88) {
          capArr = mixArr([26, 52, 86], this.pal.accent, clamp(0.22 + rod.amp * 0.78, 0, 1));
        } else {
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

        ctx.strokeStyle = mixRgb([84, 114, 164], PEARL_HIGH, rod.amp * 0.85, 0.32 + rod.amp * 0.48);
        ctx.lineWidth = 0.85;
        ctx.stroke();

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
    if (this.glyphs.length === 0) return;

    const floating = this.lyricProjection === 'floating';
    const dt = clamp(this.lastDt || 0.016, 0.004, 0.05);

    const uX = cam.cosY;
    const uZ = -cam.sinY;

    // Orientation basis: floating faces camera upright; surface adapts cleanly with pitch tilt
    const tilt = floating ? 0 : clamp((0.68 - this.pitch) * 1.15, 0, 0.58);
    const cosT = Math.cos(tilt);
    const sinT = Math.sin(tilt);

    const vVecX = floating ? -cam.sinY * cam.sinP : -cam.sinY * cosT;
    const vVecY = floating ? cam.cosP : sinT;
    const vVecZ = floating ? -cam.cosY * cam.sinP : -cam.cosY * cosT;

    // Soft readability floor cushion under the active lyric center
    const anchorY = floating ? centerRodPeak + 0.3 : 1.8;
    const floorP = this.projectPoint(0, anchorY, 0, cam);
    const glowR = floorP.s * 11.2;
    ctx.save();
    ctx.translate(floorP.x, floorP.y);
    ctx.scale(1, Math.max(0.32, Math.sin(this.pitch + tilt * 0.5) * 0.72));
    const cushion = ctx.createRadialGradient(0, 0, glowR * 0.08, 0, 0, glowR);
    cushion.addColorStop(0, rgbStr(this.pal.accent, 0.14 + this.bass * 0.10));
    cushion.addColorStop(0.6, 'rgba(6, 10, 22, 0.32)');
    cushion.addColorStop(1, 'rgba(6, 10, 22, 0)');
    ctx.fillStyle = cushion;
    ctx.beginPath();
    ctx.arc(0, 0, glowR, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    const quads = [];
    let minY = Infinity;
    let maxY = -Infinity;
    const sampleYs = [];

    for (let i = 0; i < this.glyphs.length && quads.length < MAX_GLYPH_QUADS; i++) {
      const g = this.glyphs[i];
      // Horizontal/depth world position of the soundfield rod beneath this character
      const fieldV = floating ? g.vCenter * 0.35 : g.vCenter;
      const wx = g.uCenter * uX - fieldV * cam.sinY;
      const wz = g.uCenter * uZ - fieldV * cam.cosY;

      const hC = this.sampleFieldHeight(wx, wz);
      const hL = this.sampleFieldHeight(wx - 1.15 * uX, wz - 1.15 * uZ);
      const hR = this.sampleFieldHeight(wx + 1.15 * uX, wz + 1.15 * uZ);
      const smoothH = hC * 0.66 + (hL + hR) * 0.17;
      const slopeU = clamp((hR - hL) / 2.3, -0.30, 0.30);

      let targetY;
      if (floating) {
        const baseY = Math.max(3.6, centerRodPeak + 1.55) + g.vCenter * 0.36;
        targetY = baseY + (smoothH - 1.2) * 0.65 * g.bounceScale;
      } else {
        targetY = smoothH * 1.16 + g.clearance + g.vCenter * sinT + (this.bass * 0.24 * g.bounceScale);
      }

      if (g.ySmooth === null) {
        g.ySmooth = targetY;
      } else {
        const k = targetY > g.ySmooth ? clamp(dt * 18, 0.1, 0.65) : clamp(dt * 10, 0.08, 0.45);
        g.ySmooth += (targetY - g.ySmooth) * k;
      }
      this.glyphHeights.set(g.key, g.ySmooth);

      const cy = g.ySmooth;
      const halfW = g.worldW * 0.5;
      const halfH = g.worldH * 0.5;
      const uSlope = floating ? slopeU * 0.45 : slopeU;

      // Center in floating mode shifts along upright vVec; surface mode already placed at (wx, cy, wz)
      const baseCX = floating ? g.uCenter * uX + g.vCenter * 0.42 * vVecX : wx;
      const baseCY = floating ? cy : cy;
      const baseCZ = floating ? g.uCenter * uZ + g.vCenter * 0.42 * vVecZ : wz;

      const duX = halfW * uX;
      const duY = halfW * uSlope;
      const duZ = halfW * uZ;
      const dvX = halfH * vVecX;
      const dvY = halfH * vVecY;
      const dvZ = halfH * vVecZ;

      const rz = baseCX * cam.sinY + baseCZ * cam.cosY;
      if (g.role === 'main') {
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;
        if (sampleYs.length < 16) sampleYs.push(Number(cy.toFixed(3)));
      }

      quads.push({
        g,
        rz,
        tl: { x: baseCX - duX + dvX, y: baseCY - duY + dvY, z: baseCZ - duZ + dvZ },
        tr: { x: baseCX + duX + dvX, y: baseCY + duY + dvY, z: baseCZ + duZ + dvZ },
        bl: { x: baseCX - duX - dvX, y: baseCY - duY - dvY, z: baseCZ - duZ - dvZ },
        br: { x: baseCX + duX - dvX, y: baseCY + duY - dvY, z: baseCZ + duZ - dvZ },
      });
    }

    this.debugStats = {
      glyphCount: quads.length,
      minY: isFinite(minY) ? Number(minY.toFixed(3)) : 0,
      maxY: isFinite(maxY) ? Number(maxY.toFixed(3)) : 0,
      spreadY: isFinite(minY) && isFinite(maxY) ? Number((maxY - minY).toFixed(3)) : 0,
      sampleYs,
    };

    quads.sort((a, b) => a.rz - b.rz);
    this.drawGlyphQuadsGL(ctx, cam, quads);

    // Draw wave-hugging acoustic progress hairline beneath active line
    if (this.activeBarMeta && !floating) {
      const { halfU, vPos, sweep } = this.activeBarMeta;
      const segs = 28;
      const pts = [];
      for (let s = 0; s <= segs; s++) {
        const frac = s / segs;
        const u = lerp(-halfU, halfU, frac);
        const wx = u * uX - vPos * cam.sinY;
        const wz = u * uZ - vPos * cam.cosY;
        const wy = this.sampleFieldHeight(wx, wz) * 1.12 + 0.36 + vPos * sinT;
        pts.push({ frac, p: this.projectPoint(wx, wy, wz, cam) });
      }
      ctx.save();
      ctx.lineWidth = 2.2;
      ctx.strokeStyle = 'rgba(180, 206, 248, 0.22)';
      ctx.beginPath();
      for (let s = 0; s <= segs; s++) {
        if (s === 0) ctx.moveTo(pts[s].p.x, pts[s].p.y);
        else ctx.lineTo(pts[s].p.x, pts[s].p.y);
      }
      ctx.stroke();

      ctx.lineWidth = 2.8;
      ctx.strokeStyle = rgbStr(this.pal.accent, 0.92);
      ctx.shadowColor = rgbStr(this.pal.accent, 0.78);
      ctx.shadowBlur = 10;
      ctx.beginPath();
      let started = false;
      for (let s = 0; s <= segs; s++) {
        if (pts[s].frac > sweep && s > 0) break;
        if (!started) {
          ctx.moveTo(pts[s].p.x, pts[s].p.y);
          started = true;
        } else {
          ctx.lineTo(pts[s].p.x, pts[s].p.y);
        }
      }
      ctx.stroke();
      ctx.restore();
    }
  }

  drawGlyphQuadsGL(ctx, cam, quads) {
    const gs = this.glState;
    if (!gs || quads.length === 0) return false;
    const { canvas, gl, prog, vbo, ibo, verts, tex, aPos, aUV, uniforms } = gs;
    const bw = Math.round(cam.w * this.dpr);
    const bh = Math.round(cam.h * this.dpr);
    if (canvas.width !== bw || canvas.height !== bh) {
      canvas.width = bw;
      canvas.height = bh;
    }

    gl.viewport(0, 0, bw, bh);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    gl.useProgram(prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    if (this.lyricDirtyGL) {
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.lyricCanvas);
      gl.generateMipmap(gl.TEXTURE_2D);
      this.lyricDirtyGL = false;
    }

    const count = Math.min(quads.length, MAX_GLYPH_QUADS);
    let offset = 0;
    for (let i = 0; i < count; i++) {
      const { g, tl, tr, bl, br } = quads[i];
      verts[offset++] = tl.x; verts[offset++] = tl.y; verts[offset++] = tl.z; verts[offset++] = g.u0; verts[offset++] = g.v0;
      verts[offset++] = tr.x; verts[offset++] = tr.y; verts[offset++] = tr.z; verts[offset++] = g.u1; verts[offset++] = g.v0;
      verts[offset++] = bl.x; verts[offset++] = bl.y; verts[offset++] = bl.z; verts[offset++] = g.u0; verts[offset++] = g.v1;
      verts[offset++] = br.x; verts[offset++] = br.y; verts[offset++] = br.z; verts[offset++] = g.u1; verts[offset++] = g.v1;
    }

    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, verts.subarray(0, count * 20));
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);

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

    gl.drawElements(gl.TRIANGLES, count * 6, gl.UNSIGNED_SHORT, 0);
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
