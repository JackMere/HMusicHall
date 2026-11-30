const BANDS = 32;
const peaks = new Float32Array(BANDS);
const peakHold = new Uint8Array(BANDS);

function getAccentRgb() {
  const raw = getComputedStyle(document.documentElement).getPropertyValue('--accent-rgb').trim();
  if (!raw) return '56, 189, 248';
  return raw;
}

export function drawSpectrum(stageCanvas, dockCanvas, bins, playing) {
  const arr = Array.isArray(bins) && bins.length === BANDS ? bins : new Array(BANDS).fill(0);
  const accentRgb = getAccentRgb();

  if (stageCanvas && stageCanvas.offsetParent !== null) {
    const ctx = stageCanvas.getContext('2d');
    const w = stageCanvas.width;
    const h = stageCanvas.height;
    ctx.clearRect(0, 0, w, h);

    const gap = 5;
    const barW = (w - gap * (BANDS - 1)) / BANDS;
    const baseY = h - 6;
    const maxH = h - 16;

    const grad = ctx.createLinearGradient(0, baseY, 0, 8);
    grad.addColorStop(0, `rgba(${accentRgb}, 0.45)`);
    grad.addColorStop(0.55, `rgba(${accentRgb}, 0.92)`);
    grad.addColorStop(1, 'rgba(244, 114, 182, 0.98)');

    for (let i = 0; i < BANDS; i++) {
      const val = Math.max(0.03, Math.min(1, arr[i] || 0));
      if (val >= peaks[i]) {
        peaks[i] = val;
        peakHold[i] = 10;
      } else if (peakHold[i] > 0) {
        peakHold[i]--;
      } else {
        peaks[i] = Math.max(val, peaks[i] - 0.025);
      }

      const bh = Math.max(3, val * maxH);
      const x = i * (barW + gap);
      const y = baseY - bh;

      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.roundRect(x, y, barW, bh, barW / 2);
      ctx.fill();

      const py = baseY - peaks[i] * maxH - 3;
      ctx.fillStyle = 'rgba(248, 250, 252, 0.72)';
      ctx.beginPath();
      ctx.roundRect(x, Math.max(2, py), barW, 2.2, 1.1);
      ctx.fill();
    }
  }

  if (dockCanvas) {
    const ctx = dockCanvas.getContext('2d');
    const w = dockCanvas.width;
    const h = dockCanvas.height;
    ctx.clearRect(0, 0, w, h);
    const miniCount = 8;
    const gap = 2.5;
    const bw = (w - gap * (miniCount - 1)) / miniCount;
    for (let i = 0; i < miniCount; i++) {
      const sample = playing ? Math.max(0.14, arr[i * 4] || 0.14) : 0.14;
      const bh = Math.max(2, sample * (h - 2));
      const x = i * (bw + gap);
      ctx.fillStyle = playing ? `rgba(${accentRgb}, 0.9)` : 'rgba(255, 255, 255, 0.22)';
      ctx.beginPath();
      ctx.roundRect(x, h - bh, bw, bh, bw / 2);
      ctx.fill();
    }
  }
}
