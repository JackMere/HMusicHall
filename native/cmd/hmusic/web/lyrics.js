let manualHoldUntil = 0;
let lastActiveIdx = -1;
let lastRenderedTrackKey = '';

function escapeHtml(s) {
  return String(s || '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export function activeLyricIndex(lines, posSec) {
  if (!Array.isArray(lines) || lines.length === 0) return -1;
  let active = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].time < 0) continue;
    if (lines[i].time <= posSec + 0.05) {
      active = i;
    } else {
      break;
    }
  }
  return active;
}

export function bindLyricsScroll(scrollEl) {
  if (!scrollEl || scrollEl.dataset.bound) return;
  scrollEl.dataset.bound = '1';
  const hold = () => {
    manualHoldUntil = Date.now() + 5000;
    scrollEl.classList.add('manual-scrolling');
  };
  scrollEl.addEventListener('wheel', hold, { passive: true });
  scrollEl.addEventListener('pointerdown', hold, { passive: true });
}

export function renderLyricsList(scrollEl, lines, trackKey, onSeekLine) {
  if (!scrollEl) return;
  if (trackKey === lastRenderedTrackKey && scrollEl.dataset.count === String((lines || []).length)) {
    return;
  }
  lastRenderedTrackKey = trackKey;
  lastActiveIdx = -1;
  scrollEl.dataset.count = String((lines || []).length);

  if (!Array.isArray(lines) || lines.length === 0) {
    scrollEl.innerHTML = `
      <div class="lyrics-empty">
        <div class="lyrics-empty-title">暂无匹配歌词</div>
        <div class="lyrics-empty-sub">正在播放纯音乐，或当前曲目暂未返回时间轴歌词</div>
      </div>
    `;
    return;
  }

  scrollEl.innerHTML = lines.map((line, idx) => {
    const wordsHtml = Array.isArray(line.words) && line.words.length > 0
      ? line.words.map((w, wi) => `<span class="lrc-word" data-widx="${wi}">${escapeHtml(w.text)}</span>`).join('')
      : escapeHtml(line.text);
    const subLines = [];
    if (line.romanization) subLines.push(`<div class="lrc-sub lrc-roma">${escapeHtml(line.romanization)}</div>`);
    if (line.translation) subLines.push(`<div class="lrc-sub lrc-trans">${escapeHtml(line.translation)}</div>`);
    return `
      <div class="lrc-line" data-lidx="${idx}" data-time="${line.time}">
        <div class="lrc-main">${wordsHtml}</div>
        ${subLines.join('')}
      </div>
    `;
  }).join('');

  scrollEl.querySelectorAll('.lrc-line').forEach((el) => {
    el.addEventListener('click', () => {
      const t = Number(el.dataset.time);
      if (!Number.isNaN(t) && t >= 0) {
        manualHoldUntil = 0;
        onSeekLine(t);
      }
    });
  });
}

export function updateLyricsProgress(scrollEl, lines, position, offset) {
  if (!scrollEl || !Array.isArray(lines) || lines.length === 0) return;
  if (Date.now() > manualHoldUntil) {
    scrollEl.classList.remove('manual-scrolling');
  }

  const pos = position + (offset || 0);
  const idx = activeLyricIndex(lines, pos);
  const rowEls = scrollEl.querySelectorAll('.lrc-line');

  if (idx !== lastActiveIdx) {
    if (lastActiveIdx >= 0 && rowEls[lastActiveIdx]) {
      rowEls[lastActiveIdx].classList.remove('active');
      rowEls[lastActiveIdx].querySelectorAll('.lrc-word').forEach((w) => {
        w.style.removeProperty('--wp');
        w.classList.remove('sung', 'singing');
      });
    }
    if (idx >= 0 && rowEls[idx]) {
      rowEls[idx].classList.add('active');
      if (Date.now() > manualHoldUntil && scrollEl.offsetParent !== null) {
        const targetTop = rowEls[idx].offsetTop - scrollEl.clientHeight * 0.36;
        scrollEl.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });
      }
    }
    lastActiveIdx = idx;
  }

  // Word-by-word illumination sweep on active line
  if (idx >= 0 && rowEls[idx] && Array.isArray(lines[idx].words) && lines[idx].words.length > 0) {
    const words = lines[idx].words;
    const lineEnd = idx + 1 < lines.length && lines[idx + 1].time > lines[idx].time
      ? lines[idx + 1].time
      : words[words.length - 1].time + 0.6;
    const spans = rowEls[idx].querySelectorAll('.lrc-word');
    for (let i = 0; i < words.length; i++) {
      const span = spans[i];
      if (!span) continue;
      const start = words[i].time;
      const end = i + 1 < words.length ? words[i + 1].time : lineEnd;
      if (pos >= end) {
        span.classList.add('sung');
        span.classList.remove('singing');
        span.style.setProperty('--wp', '100%');
      } else if (pos <= start) {
        span.classList.remove('sung', 'singing');
        span.style.setProperty('--wp', '0%');
      } else {
        const pct = Math.max(0, Math.min(100, ((pos - start) / Math.max(0.08, end - start)) * 100));
        span.classList.remove('sung');
        span.classList.add('singing');
        span.style.setProperty('--wp', `${pct.toFixed(1)}%`);
      }
    }
  }
}
