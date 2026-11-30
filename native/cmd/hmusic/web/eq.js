export const EQ_FREQS = ['31Hz', '62Hz', '125Hz', '250Hz', '500Hz', '1kHz', '2kHz', '4kHz', '8kHz', '16kHz'];

export const PRESET_LABELS = {
  flat: '原声',
  pop: '流行',
  rock: '摇滚',
  bass: '重低音',
  vocal: '人声',
  electronic: '电子',
  classical: '古典',
  jazz: '爵士',
  custom: '自定义',
};

export function drawEQCurve(canvas, gains, enabled) {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  const padX = 28;
  const padY = 20;
  const plotW = w - padX * 2;
  const plotH = h - padY * 2;
  const midY = padY + plotH / 2;

  // Grid lines (-12, -6, 0, +6, +12 dB)
  ctx.lineWidth = 1;
  for (const db of [-12, -6, 0, 6, 12]) {
    const y = midY - (db / 12) * (plotH / 2);
    ctx.strokeStyle = db === 0 ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.06)';
    ctx.beginPath();
    ctx.moveTo(padX, y);
    ctx.lineTo(w - padX, y);
    ctx.stroke();
  }

  const pts = (gains || new Array(10).fill(0)).map((g, i) => ({
    x: padX + (i / 9) * plotW,
    y: midY - (Math.max(-12, Math.min(12, g)) / 12) * (plotH / 2),
  }));

  const accentRgb = getComputedStyle(document.documentElement).getPropertyValue('--accent-rgb').trim() || '56, 189, 248';
  const lineColor = enabled ? `rgba(${accentRgb}, 1)` : 'rgba(148, 163, 184, 0.5)';

  // Smooth Catmull-Rom / quadratic spline
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 0; i < pts.length - 1; i++) {
    const cx = (pts[i].x + pts[i + 1].x) / 2;
    const cy = (pts[i].y + pts[i + 1].y) / 2;
    ctx.quadraticCurveTo(pts[i].x, pts[i].y, cx, cy);
  }
  ctx.lineTo(pts[pts.length - 1].x, pts[pts.length - 1].y);

  // Fill under curve
  ctx.save();
  ctx.lineTo(pts[pts.length - 1].x, h - padY);
  ctx.lineTo(pts[0].x, h - padY);
  ctx.closePath();
  const fillGrad = ctx.createLinearGradient(0, padY, 0, h - padY);
  fillGrad.addColorStop(0, enabled ? `rgba(${accentRgb}, 0.34)` : 'rgba(148, 163, 184, 0.12)');
  fillGrad.addColorStop(1, 'rgba(8, 10, 17, 0)');
  ctx.fillStyle = fillGrad;
  ctx.fill();
  ctx.restore();

  // Stroke glow curve
  ctx.strokeStyle = lineColor;
  ctx.lineWidth = 2.6;
  ctx.stroke();

  // Control nodes
  for (const p of pts) {
    ctx.fillStyle = '#080A11';
    ctx.beginPath();
    ctx.arc(p.x, p.y, 4.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = lineColor;
    ctx.lineWidth = 2;
    ctx.stroke();
  }
}

export function renderEQView(container, state, onChange) {
  const eq = state.eq || { enabled: false, preset: 'flat', gains: new Array(10).fill(0) };
  const presets = state.eqPresets || {};
  const presetOrder = ['flat', 'pop', 'rock', 'bass', 'vocal', 'electronic', 'classical', 'jazz'];

  container.innerHTML = `
    <div class="view-header">
      <div>
        <h1 class="view-title">音效中心 EQ</h1>
        <p class="view-subtitle">10 段双二阶均衡器 · 实时作用于原生音频引擎</p>
      </div>
      <label class="toggle-switch">
        <input type="checkbox" id="eqEnabledToggle" ${eq.enabled ? 'checked' : ''}>
        <span class="toggle-track"></span>
        <span class="toggle-label">${eq.enabled ? '已开启' : '已旁路'}</span>
      </label>
    </div>

    <div class="eq-presets-row" id="eqPresetsRow">
      ${presetOrder.map((key) => `
        <button class="preset-pill ${eq.preset === key ? 'active' : ''}" data-preset="${key}">
          ${PRESET_LABELS[key] || key}
        </button>
      `).join('')}
      ${eq.preset === 'custom' ? `<span class="preset-pill active">自定义</span>` : ''}
    </div>

    <div class="eq-curve-card glass-subpanel">
      <canvas id="eqCurveCanvas" width="760" height="150"></canvas>
    </div>

    <div class="eq-sliders-grid" id="eqSlidersGrid">
      ${EQ_FREQS.map((freq, idx) => {
        const val = Number((eq.gains && eq.gains[idx]) || 0);
        return `
          <div class="eq-band">
            <span class="eq-db" data-db-idx="${idx}">${val > 0 ? '+' : ''}${val.toFixed(1)}</span>
            <div class="eq-slider-wrap">
              <input type="range" class="eq-vslider" data-band="${idx}" min="-12" max="12" step="0.5" value="${val}" orient="vertical" aria-label="${freq}">
            </div>
            <span class="eq-freq">${freq}</span>
          </div>
        `;
      }).join('')}
    </div>
  `;

  const canvas = container.querySelector('#eqCurveCanvas');
  let draft = {
    enabled: Boolean(eq.enabled),
    preset: eq.preset || 'flat',
    gains: [...(eq.gains || new Array(10).fill(0))],
  };

  drawEQCurve(canvas, draft.gains, draft.enabled);

  container.querySelector('#eqEnabledToggle').addEventListener('change', (ev) => {
    draft.enabled = ev.target.checked;
    container.querySelector('.toggle-label').textContent = draft.enabled ? '已开启' : '已旁路';
    drawEQCurve(canvas, draft.gains, draft.enabled);
    onChange(draft);
  });

  container.querySelectorAll('[data-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.preset;
      const g = presets[key] || new Array(10).fill(0);
      draft = { enabled: true, preset: key, gains: [...g] };
      onChange(draft);
    });
  });

  let debounce = null;
  container.querySelectorAll('.eq-vslider').forEach((slider) => {
    slider.addEventListener('input', (ev) => {
      const idx = Number(ev.target.dataset.band);
      const val = Number(ev.target.value);
      draft.gains[idx] = val;
      draft.preset = 'custom';
      draft.enabled = true;
      const dbEl = container.querySelector(`[data-db-idx="${idx}"]`);
      if (dbEl) dbEl.textContent = `${val > 0 ? '+' : ''}${val.toFixed(1)}`;
      container.querySelector('#eqEnabledToggle').checked = true;
      container.querySelector('.toggle-label').textContent = '已开启';
      drawEQCurve(canvas, draft.gains, draft.enabled);
      clearTimeout(debounce);
      debounce = setTimeout(() => onChange(draft), 60);
    });
  });
}
