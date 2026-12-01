const DEFAULT_AURORA = {
  c1: [56, 189, 248],
  c2: [99, 102, 241],
  c3: [244, 114, 182],
  accent: [99, 179, 255],
};

let currentCoverKey = '';
let activePalette = {
  c1: [...DEFAULT_AURORA.c1],
  c2: [...DEFAULT_AURORA.c2],
  c3: [...DEFAULT_AURORA.c3],
  accent: [...DEFAULT_AURORA.accent],
};

function rgbStr(c, alpha = 1) {
  return `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${alpha})`;
}

export function getAuroraPalette() {
  return activePalette;
}

export function applyAuroraPalette(pal) {
  activePalette = {
    c1: [...(pal?.c1 || DEFAULT_AURORA.c1)],
    c2: [...(pal?.c2 || DEFAULT_AURORA.c2)],
    c3: [...(pal?.c3 || DEFAULT_AURORA.c3)],
    accent: [...(pal?.accent || DEFAULT_AURORA.accent)],
  };
  const root = document.documentElement.style;
  root.setProperty('--aurora-1', rgbStr(activePalette.c1, 0.38));
  root.setProperty('--aurora-2', rgbStr(activePalette.c2, 0.34));
  root.setProperty('--aurora-3', rgbStr(activePalette.c3, 0.28));
  root.setProperty('--accent-rgb', `${activePalette.accent[0]}, ${activePalette.accent[1]}, ${activePalette.accent[2]}`);
  root.setProperty('--accent', rgbStr(activePalette.accent, 1));
}

function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0, s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r: h = (g - b) / d + (g < b ? 6 : 0); break;
      case g: h = (b - r) / d + 2; break;
      case b: h = (r - g) / d + 4; break;
    }
    h /= 6;
  }
  return [h, s, l];
}

function brighten([r, g, b]) {
  const [h, s, l] = rgbToHsl(r, g, b);
  const sat = Math.min(0.95, Math.max(0.48, s * 1.15));
  const lum = Math.min(0.72, Math.max(0.56, l));
  const q = lum < 0.5 ? lum * (1 + sat) : lum + sat - lum * sat;
  const p = 2 * lum - q;
  const hue2rgb = (t) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [
    Math.round(hue2rgb(h + 1 / 3) * 255),
    Math.round(hue2rgb(h) * 255),
    Math.round(hue2rgb(h - 1 / 3) * 255),
  ];
}

export function extractAuroraFromImage(proxiedUrl) {
  if (!proxiedUrl) {
    currentCoverKey = '';
    applyAuroraPalette(DEFAULT_AURORA);
    return;
  }
  if (proxiedUrl === currentCoverKey) return;
  currentCoverKey = proxiedUrl;

  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    try {
      const canvas = document.createElement('canvas');
      canvas.width = 32;
      canvas.height = 32;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, 32, 32);
      const data = ctx.getImageData(0, 0, 32, 32).data;

      const buckets = new Map();
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i], g = data[i + 1], b = data[i + 2], a = data[i + 3];
        if (a < 180) continue;
        const [, s, l] = rgbToHsl(r, g, b);
        if (l < 0.08 || l > 0.92) continue;
        const key = `${r >> 5}-${g >> 5}-${b >> 5}`;
        const weight = 0.35 + s * 2.4;
        const entry = buckets.get(key) || { r: 0, g: 0, b: 0, w: 0 };
        entry.r += r * weight;
        entry.g += g * weight;
        entry.b += b * weight;
        entry.w += weight;
        buckets.set(key, entry);
      }

      const sorted = [...buckets.values()]
        .sort((a, b) => b.w - a.w)
        .map((e) => [Math.round(e.r / e.w), Math.round(e.g / e.w), Math.round(e.b / e.w)]);

      if (sorted.length === 0) {
        applyAuroraPalette(DEFAULT_AURORA);
        return;
      }
      const c1 = brighten(sorted[0]);
      const c2 = brighten(sorted[Math.min(2, sorted.length - 1)]);
      const c3 = brighten(sorted[Math.min(5, sorted.length - 1)]);
      applyAuroraPalette({ c1, c2, c3, accent: c1 });
    } catch {
      applyAuroraPalette(DEFAULT_AURORA);
    }
  };
  img.onerror = () => applyAuroraPalette(DEFAULT_AURORA);
  img.src = proxiedUrl;
}
