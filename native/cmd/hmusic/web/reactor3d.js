import { activeLyricIndex } from './lyrics.js';

const GRID_RADIUS = 15;
const GRID_RADIUS_SQ = GRID_RADIUS * GRID_RADIUS;
const GRID_SIZE = GRID_RADIUS * 2 + 1;
const RING_TICK_COUNT = 72;

const DEFAULT_YAW = 0.44;
const DEFAULT_PITCH = 0.76;
const DEFAULT_ZOOM = 1.0;

// RBMK-inspired muted mineral palette + luminous pale-gold peak (high amplitude)
const CAP_PALETTE = [
  [164, 106, 82],  // terracotta / rust
  [178, 118, 92],  // warm oxide
  [94, 122, 120],  // oxidized slate teal
  [112, 138, 135], // pale slate blue-green
  [162, 169, 140], // industrial sage
  [178, 184, 152], // light olive sage
  [202, 194, 150], // warm sand khaki
];
const PEAK_GOLD = [242, 232, 162];

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function mixRgb(c1, c2, t) {
  const k = clamp(t, 0, 1);
  const r = Math.round(c1[0] + (c2[0] - c1[0]) * k);
  const g = Math.round(c1[1] + (c2[1] - c1[1]) * k);
  const b = Math.round(c1[2] + (c2[2] - c1[2]) * k);
  return `rgb(${r},${g},${b})`;
}

function hash2d(x, z) {
  const n = Math.sin(x * 127.1 + z * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

function pickCapColor(gx, gz) {
  // Blend spatial noise with gentle zonal variation so colors distribute naturally like an RBMK core map
  const h = hash2d(gx, gz);
  const zone = hash2d(Math.floor((gx + 16) / 3), Math.floor((gz + 16) / 3));
  const blend = h * 0.72 + zone * 0.28;
  if (blend < 0.23) return CAP_PALETTE[h < 0.13 ? 0 : 1];
  if (blend < 0.47) return CAP_PALETTE[h < 0.35 ? 2 : 3];
  if (blend < 0.80) return CAP_PALETTE[h < 0.64 ? 4 : 5];
  return CAP_PALETTE[6];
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
        baseColor: pickCapColor(gx, gz),
        amp: 0.08 + hash2d(gx + 3, gz - 7) * 0.18,
        targetAmp: 0.14,
        phase: hash2d(gx * 2, gz * 2) * Math.PI * 2,
      };
      rods.push(rod);
      grid[gx + GRID_RADIUS][gz + GRID_RADIUS] = rod;
    }
  }
  return { rods, grid };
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

    // Precompute containment perimeter ring polygons
    this.ringStepCount = 96;
    this.ticks = [];
    for (let i = 0; i < RING_TICK_COUNT; i++) {
      const a0 = (i / RING_TICK_COUNT) * Math.PI * 2;
      const a1 = a0 + (Math.PI * 2) / RING_TICK_COUNT * 0.44;
      this.ticks.push({ a0, a1 });
    }

    // Offscreen lyric surface (projected onto the 3D soundfield)
    this.lyricCanvas = document.createElement('canvas');
    this.lyricCanvas.width = 1440;
    this.lyricCanvas.height = 540;
    this.lyricCtx = this.lyricCanvas.getContext('2d');
    this.lastLyricSig = '';
    this.sweepNorm = 0.5; // 0..1 position of word highlight along active line

    // Camera state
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

    // Viewport sizing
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
      this.arena.setPointerCapture?.(ev.pointerId);
    });

    window.addEventListener('pointermove', (ev) => {
      if (!this.dragging || !this.lastPointer) return;
      const dx = ev.clientX - this.lastPointer.x;
      const dy = ev.clientY - this.lastPointer.y;
      this.lastPointer = { x: ev.clientX, y: ev.clientY };
      this.targetYaw -= dx * 0.0065;
      this.targetPitch = clamp(this.targetPitch + dy * 0.0055, 0.24, 1.32);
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

  resetView() {
    this.targetYaw = DEFAULT_YAW;
    this.targetPitch = DEFAULT_PITCH;
    this.targetZoom = DEFAULT_ZOOM;
    this.velYaw = 0;
    this.velPitch = 0;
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
      this.bins[i] += (target - this.bins[i]) * 0.42;
    }
    this.bass = avgRange(this.bins, 0, 5);
    this.mid = avgRange(this.bins, 6, 17);
    this.treble = avgRange(this.bins, 18, 31);
  }

  currentLyricTime() {
    const dt = this.playing ? (performance.now() - this.lastPosAt) / 1000 : 0;
    return Math.max(0, this.position + dt + this.offset);
  }

  renderLyricTexture(force = false) {
    const pos = this.currentLyricTime();
    const lines = this.lyrics;
    const idx = activeLyricIndex(lines, pos);
    const activeLine = idx >= 0 ? lines[idx] : null;
    const prevLine = idx > 0 ? lines[idx - 1] : null;
    const nextLine = idx >= 0 && idx + 1 < lines.length ? lines[idx + 1] : (idx < 0 && lines.length > 0 ? lines[0] : null);

    // Compute word-by-word progress (0..1) or line progress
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

    const trackKey = this.track ? `${this.track.id}:${this.track.title}` : 'idle';
    const sig = `${trackKey}|${idx}|${this.playing ? 1 : 0}|${this.lyricProjection}|${wordStateKey}`;
    if (!force && sig === this.lastLyricSig) return;
    this.lastLyricSig = sig;

    const ctx = this.lyricCtx;
    const W = this.lyricCanvas.width;
    const H = this.lyricCanvas.height;
    ctx.clearRect(0, 0, W, H);

    // Elliptical feathered acoustic veil (reaches 0 strictly inside bounds, zero hard edges)
    ctx.save();
    ctx.translate(W * 0.5, H * 0.5);
    ctx.scale(1, H / W);
    const veilR = W * 0.48;
    const veil = ctx.createRadialGradient(0, 0, W * 0.06, 0, 0, veilR);
    veil.addColorStop(0, 'rgba(11, 13, 11, 0.78)');
    veil.addColorStop(0.55, 'rgba(11, 13, 11, 0.48)');
    veil.addColorStop(0.84, 'rgba(11, 13, 11, 0.14)');
    veil.addColorStop(1, 'rgba(11, 13, 11, 0)');
    ctx.fillStyle = veil;
    ctx.beginPath();
    ctx.arc(0, 0, veilR, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(10, 12, 10, 0.94)';
    const cx = W * 0.5;

    if (!this.track) {
      ctx.font = '700 68px "Segoe UI", "Microsoft YaHei UI", sans-serif';
      ctx.lineWidth = 9;
      ctx.strokeText('声场待机 · 709 通道谐振已就绪', cx, H * 0.40);
      ctx.fillStyle = 'rgba(246, 236, 159, 0.96)';
      ctx.shadowColor = 'rgba(242, 232, 162, 0.36)';
      ctx.shadowBlur = 22;
      ctx.fillText('声场待机 · 709 通道谐振已就绪', cx, H * 0.40);
      ctx.shadowBlur = 0;
      ctx.font = '500 34px "Segoe UI", "Microsoft YaHei UI", sans-serif';
      ctx.lineWidth = 6.5;
      ctx.strokeText('选择一首歌，让同步歌词在 3D 声场阵列上共鸣律动', cx, H * 0.62);
      ctx.fillStyle = 'rgba(228, 232, 214, 0.90)';
      ctx.fillText('选择一首歌，让同步歌词在 3D 声场阵列上共鸣律动', cx, H * 0.62);
      return;
    }

    if (!lines || lines.length === 0) {
      ctx.font = '700 72px "Segoe UI", "Microsoft YaHei UI", sans-serif';
      ctx.lineWidth = 9;
      ctx.strokeText(this.fitText(ctx, this.track.title || '正在播放', W - 120), cx, H * 0.40);
      ctx.fillStyle = 'rgba(246, 236, 159, 0.96)';
      ctx.shadowColor = 'rgba(0, 0, 0, 0.85)';
      ctx.shadowBlur = 18;
      ctx.fillText(this.fitText(ctx, this.track.title || '正在播放', W - 120), cx, H * 0.40);
      ctx.shadowBlur = 0;
      ctx.font = '500 34px "Segoe UI", "Microsoft YaHei UI", sans-serif';
      const artist = Array.isArray(this.track.artists) && this.track.artists.length
        ? this.track.artists.map((a) => a.name).filter(Boolean).join(' / ')
        : 'H音乐厅 · CORE 01';
      const sub = this.fitText(ctx, `${artist} · 纯音乐 / 声场共鸣中`, W - 120);
      ctx.lineWidth = 6.5;
      ctx.strokeText(sub, cx, H * 0.62);
      ctx.fillStyle = 'rgba(222, 226, 206, 0.90)';
      ctx.fillText(sub, cx, H * 0.62);
      return;
    }

    // Previous lyric line
    if (prevLine?.text) {
      const prevStr = this.fitText(ctx, prevLine.text, W - 140);
      ctx.font = '500 36px "Segoe UI", "Microsoft YaHei UI", sans-serif';
      ctx.lineWidth = 6;
      ctx.strokeText(prevStr, cx, 86);
      ctx.fillStyle = 'rgba(218, 224, 206, 0.52)';
      ctx.fillText(prevStr, cx, 86);
    }

    // Active lyric line (word-by-word golden highlight sweep or smooth line glow)
    const mainText = activeLine?.text || this.track.title || '♪ 准备歌唱';
    const subText = activeLine?.translation || activeLine?.romanization || '';
    const mainY = subText ? 236 : 262;

    let fontSize = 86;
    ctx.font = `700 ${fontSize}px "Segoe UI", "Microsoft YaHei UI", sans-serif`;
    while (ctx.measureText(mainText).width > W - 110 && fontSize > 46) {
      fontSize -= 2;
      ctx.font = `700 ${fontSize}px "Segoe UI", "Microsoft YaHei UI", sans-serif`;
    }
    ctx.lineWidth = 9.5;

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
        // Unsung base layer with crisp dark outline
        ctx.shadowColor = 'rgba(0, 0, 0, 0.9)';
        ctx.shadowBlur = 14;
        ctx.strokeText(wText, cursorX, mainY);
        ctx.fillStyle = 'rgba(230, 233, 218, 0.52)';
        ctx.fillText(wText, cursorX, mainY);

        if (frac > 0.01) {
          ctx.save();
          ctx.beginPath();
          ctx.rect(cursorX - 3, mainY - fontSize * 0.78, ww * frac + 4, fontSize * 1.56);
          ctx.clip();
          ctx.shadowColor = 'rgba(246, 236, 159, 0.72)';
          ctx.shadowBlur = 24;
          ctx.fillStyle = '#F6EC9F';
          ctx.fillText(wText, cursorX, mainY);
          ctx.restore();
        }
        cursorX += ww;
      }
      ctx.textAlign = 'center';
    } else if (activeLine) {
      const fullW = ctx.measureText(mainText).width;
      const startX = cx - fullW * 0.5;
      ctx.shadowColor = 'rgba(0, 0, 0, 0.9)';
      ctx.shadowBlur = 14;
      ctx.strokeText(mainText, cx, mainY);
      ctx.fillStyle = 'rgba(234, 236, 222, 0.60)';
      ctx.fillText(mainText, cx, mainY);

      const sweepW = fullW * clamp(this.sweepNorm, 0.12, 1);
      ctx.save();
      ctx.beginPath();
      ctx.rect(startX - 6, mainY - fontSize * 0.78, sweepW + 12, fontSize * 1.56);
      ctx.clip();
      ctx.shadowColor = 'rgba(246, 236, 159, 0.64)';
      ctx.shadowBlur = 22;
      ctx.fillStyle = '#F6EC9F';
      ctx.fillText(mainText, cx, mainY);
      ctx.restore();
    } else {
      ctx.shadowColor = 'rgba(0, 0, 0, 0.85)';
      ctx.shadowBlur = 14;
      ctx.strokeText(mainText, cx, mainY);
      ctx.fillStyle = 'rgba(246, 236, 159, 0.96)';
      ctx.fillText(mainText, cx, mainY);
    }

    // Translation / romanization subtitle
    if (subText) {
      const subStr = this.fitText(ctx, subText, W - 140);
      ctx.shadowColor = 'rgba(0, 0, 0, 0.88)';
      ctx.shadowBlur = 8;
      ctx.font = '600 36px "Segoe UI", "Microsoft YaHei UI", sans-serif';
      ctx.lineWidth = 6.5;
      ctx.strokeText(subStr, cx, 334);
      ctx.fillStyle = 'rgba(230, 224, 186, 0.94)';
      ctx.fillText(subStr, cx, 334);
    }

    // Next lyric line preview
    if (nextLine?.text) {
      const nextStr = this.fitText(ctx, nextLine.text, W - 140);
      ctx.shadowColor = 'rgba(0, 0, 0, 0.78)';
      ctx.shadowBlur = 8;
      ctx.font = '500 36px "Segoe UI", "Microsoft YaHei UI", sans-serif';
      ctx.lineWidth = 6;
      ctx.strokeText(nextStr, cx, 448);
      ctx.fillStyle = 'rgba(218, 224, 206, 0.56)';
      ctx.fillText(nextStr, cx, 448);
    }
    ctx.shadowBlur = 0;
  }

  fitText(ctx, text, maxW) {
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
    };
  }

  updateSimulation(dt) {
    this.time += dt;

    if (!this.dragging) {
      if (Math.abs(this.velYaw) > 0.0001 || Math.abs(this.velPitch) > 0.0001) {
        this.targetYaw += this.velYaw;
        this.targetPitch = clamp(this.targetPitch + this.velPitch, 0.24, 1.32);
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
        const ripple = Math.sin(rod.r * 0.62 - t * 4.6) * 0.5 + 0.5;
        const angular = Math.cos(rod.theta * 3 + t * 1.7) * 0.14 + 0.14;
        const coreBoost = (1 - rod.rn) * this.bass * 0.52;
        target = 0.12 + spec * 0.64 + ripple * (0.14 + this.mid * 0.34) + angular * (0.2 + this.treble * 0.5) + coreBoost;
      } else {
        // Gentle idle standing-wave preview
        const w1 = Math.sin(rod.r * 0.45 - t * 1.45) * 0.5 + 0.5;
        const w2 = Math.cos(rod.theta * 2 + rod.r * 0.25 - t * 0.9) * 0.5 + 0.5;
        target = 0.08 + w1 * 0.26 + w2 * 0.12 + Math.sin(t * 0.7 + rod.phase) * 0.04;
      }

      // Subtle resonant lift beneath the active lyric sweep along the soundfield center band
      if (this.track) {
        const u = rod.gx * cosY - rod.gz * sinY;
        const v = -(rod.gx * sinY + rod.gz * cosY);
        if (Math.abs(v - 0.2) < 4.5) {
          const bandInfluence = Math.exp(-Math.pow((u - sweepU) / 4.2, 2)) * (1 - Math.abs(v - 0.2) / 4.5);
          target += bandInfluence * (this.playing ? 0.26 : 0.14);
        }
      }

      rod.targetAmp = clamp(target, 0.04, 1.0);
      const speed = rod.targetAmp > rod.amp ? 14 : 6.5;
      rod.amp += (rod.targetAmp - rod.amp) * clamp(dt * speed, 0.04, 0.45);
    }
  }

  drawContainmentVessel(ctx, cam) {
    const N = this.ringStepCount;
    const drawDisc = (radius, fill, stroke, lineWidth = 1) => {
      ctx.beginPath();
      for (let i = 0; i <= N; i++) {
        const a = (i / N) * Math.PI * 2;
        const p = this.projectPoint(Math.cos(a) * radius, 0, Math.sin(a) * radius, cam);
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

    // Deep containment shadow & floor plate
    drawDisc(17.1, 'rgba(6, 7, 6, 0.72)', null);
    drawDisc(16.45, '#0D0F0D', '#292E26', 1.4);
    drawDisc(16.08, null, 'rgba(84, 92, 74, 0.55)', 1.0);
    drawDisc(15.52, '#101310', 'rgba(62, 68, 56, 0.55)', 1.0);

    // 72 pale-yellow glowing perimeter calibration ticks
    const tickGlow = 0.68 + this.treble * 0.32;
    ctx.fillStyle = mixRgb([186, 178, 108], [238, 228, 148], (tickGlow - 0.68) * 3);
    const rIn = 15.62;
    const rOut = 15.96;
    for (let i = 0; i < this.ticks.length; i++) {
      const { a0, a1 } = this.ticks[i];
      const p0 = this.projectPoint(Math.cos(a0) * rIn, 0.04, Math.sin(a0) * rIn, cam);
      const p1 = this.projectPoint(Math.cos(a1) * rIn, 0.04, Math.sin(a1) * rIn, cam);
      const p2 = this.projectPoint(Math.cos(a1) * rOut, 0.04, Math.sin(a1) * rOut, cam);
      const p3 = this.projectPoint(Math.cos(a0) * rOut, 0.04, Math.sin(a0) * rOut, cam);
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
    const half = 0.415;
    const xFaceSign = cam.sinY >= 0 ? 1 : -1;
    const zFaceSign = cam.cosY >= 0 ? 1 : -1;
    const gxStep = cam.sinY >= 0 ? 1 : -1;
    const gzStep = cam.cosY >= 0 ? 1 : -1;
    const gxStart = gxStep > 0 ? -GRID_RADIUS : GRID_RADIUS;
    const gzStart = gzStep > 0 ? -GRID_RADIUS : GRID_RADIUS;
    const boreSquash = Math.max(0.28, Math.sin(this.pitch));

    let maxCenterHeight = 1.6;

    for (let gx = gxStart; gx >= -GRID_RADIUS && gx <= GRID_RADIUS; gx += gxStep) {
      const row = this.grid[gx + GRID_RADIUS];
      for (let gz = gzStart; gz >= -GRID_RADIUS && gz <= GRID_RADIUS; gz += gzStep) {
        const rod = row[gz + GRID_RADIUS];
        if (!rod) continue;

        const hRod = 0.38 + rod.amp * 3.05;
        if (rod.r < 9 && hRod > maxCenterHeight) {
          maxCenterHeight = hRod;
        }

        const x0 = gx - half;
        const x1 = gx + half;
        const z0 = gz - half;
        const z1 = gz + half;

        // Top cap corners (Order: NW(x0,z0), NE(x1,z0), SE(x1,z1), SW(x0,z1))
        const t00 = this.projectPoint(x0, hRod, z0, cam);
        const t10 = this.projectPoint(x1, hRod, z0, cam);
        const t11 = this.projectPoint(x1, hRod, z1, cam);
        const t01 = this.projectPoint(x0, hRod, z1, cam);

        // Visible X-facing side quad
        const xFace = xFaceSign > 0 ? x1 : x0;
        const xtA = xFaceSign > 0 ? t10 : t00;
        const xtB = xFaceSign > 0 ? t11 : t01;
        const xbA = this.projectPoint(xFace, 0, z0, cam);
        const xbB = this.projectPoint(xFace, 0, z1, cam);

        ctx.fillStyle = xFaceSign > 0 ? '#4B5044' : '#3E4238';
        ctx.beginPath();
        ctx.moveTo(xtA.x, xtA.y);
        ctx.lineTo(xtB.x, xtB.y);
        ctx.lineTo(xbB.x, xbB.y);
        ctx.lineTo(xbA.x, xbA.y);
        ctx.closePath();
        ctx.fill();

        // Visible Z-facing side quad
        const zFace = zFaceSign > 0 ? z1 : z0;
        const ztA = zFaceSign > 0 ? t01 : t00;
        const ztB = zFaceSign > 0 ? t11 : t10;
        const zbA = this.projectPoint(x0, 0, zFace, cam);
        const zbB = this.projectPoint(x1, 0, zFace, cam);

        ctx.fillStyle = zFaceSign > 0 ? '#2C2F28' : '#252822';
        ctx.beginPath();
        ctx.moveTo(ztA.x, ztA.y);
        ctx.lineTo(ztB.x, ztB.y);
        ctx.lineTo(zbB.x, zbB.y);
        ctx.lineTo(zbA.x, zbA.y);
        ctx.closePath();
        ctx.fill();

        // Top cap (interpolated from mineral base color toward luminous gold by amplitude)
        const goldMix = clamp((rod.amp - 0.14) * 0.92, 0, 0.92);
        ctx.fillStyle = mixRgb(rod.baseColor, PEAK_GOLD, goldMix);
        ctx.beginPath();
        ctx.moveTo(t00.x, t00.y);
        ctx.lineTo(t10.x, t10.y);
        ctx.lineTo(t11.x, t11.y);
        ctx.lineTo(t01.x, t01.y);
        ctx.closePath();
        ctx.fill();

        ctx.strokeStyle = 'rgba(18, 20, 17, 0.55)';
        ctx.lineWidth = 0.75;
        ctx.stroke();

        // Centered dark bore hole in top cap
        const tcX = (t00.x + t10.x + t11.x + t01.x) * 0.25;
        const tcY = (t00.y + t10.y + t11.y + t01.y) * 0.25;
        const boreR = Math.max(1.1, t11.s * 0.102);
        ctx.fillStyle = '#181B16';
        ctx.beginPath();
        ctx.ellipse(tcX, tcY, boreR, Math.max(0.75, boreR * boreSquash), 0, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    return maxCenterHeight;
  }

  drawProjectedLyrics(ctx, cam, centerRodPeak) {
    const texW = this.lyricCanvas.width;
    const texH = this.lyricCanvas.height;

    if (this.lyricProjection === 'floating') {
      const anchor = this.projectPoint(0, Math.max(3.6, centerRodPeak + 1.85), 0, cam);
      const scale = clamp((anchor.s / 24) * (0.94 + this.bass * 0.08), 0.45, 1.35);
      const drawW = Math.min(this.width * 0.78, 720 * scale);
      const drawH = drawW * (texH / texW);
      ctx.save();
      ctx.globalAlpha = 0.96;
      ctx.drawImage(this.lyricCanvas, anchor.x - drawW * 0.5, anchor.y - drawH * 0.5, drawW, drawH);
      ctx.restore();
      return;
    }

    // Surface mode: large bold lyrics lying directly ON the 3D soundfield
    const yPlane = clamp(centerRodPeak * 0.78 + 0.85, 1.45, 3.75);
    const halfU = 14.8;
    const halfV = 9.2;
    const vCenter = 0.2;

    const uX = cam.cosY;
    const uZ = -cam.sinY;
    const vX = -cam.sinY;
    const vZ = -cam.cosY;

    const slices = 24;
    const sliceTexH = texH / slices;

    for (let s = 0; s < slices; s++) {
      const t0 = s / slices;
      const t1 = (s + 1) / slices;
      const v0 = vCenter + (1 - 2 * t0) * halfV;
      const v1 = vCenter + (1 - 2 * t1) * halfV;

      const pTL = this.projectPoint(-halfU * uX + v0 * vX, yPlane, -halfU * uZ + v0 * vZ, cam);
      const pTR = this.projectPoint(halfU * uX + v0 * vX, yPlane, halfU * uZ + v0 * vZ, cam);
      const pBL = this.projectPoint(-halfU * uX + v1 * vX, yPlane, -halfU * uZ + v1 * vZ, cam);

      const dx = (pTR.x - pTL.x) / texW;
      const dy = (pTR.y - pTL.y) / texW;
      const vx = (pBL.x - pTL.x) / sliceTexH;
      const vy = (pBL.y - pTL.y) / sliceTexH;

      if (dx * vy - dy * vx === 0) continue;

      ctx.save();
      ctx.transform(dx, dy, vx, vy, pTL.x, pTL.y);
      ctx.drawImage(
        this.lyricCanvas,
        0,
        s * sliceTexH,
        texW,
        sliceTexH + 0.65,
        0,
        0,
        texW,
        sliceTexH + 0.65
      );
      ctx.restore();
    }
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
      focal: Math.min(w, h) * 1.26,
      cx: w * 0.5,
      cy: h * 0.435,
    };

    this.drawContainmentVessel(ctx, cam);
    const centerPeak = this.drawControlRods(ctx, cam);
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
