import { api, coverUrl, connectSocket } from './api.js';
import { extractAuroraFromImage } from './aurora.js';
import { drawSpectrum } from './visualizer.js';
import { renderEQView } from './eq.js';
import { activeLyricIndex, bindLyricsScroll, renderLyricsList, updateLyricsProgress } from './lyrics.js';
import { Reactor3DStage } from './reactor3d.js';
import { KuroCatDJPet } from './kurocat_dj.js';

const $ = (sel) => document.querySelector(sel);

const isPetWindow = new URLSearchParams(window.location.search).get('mode') === 'pet';

const state = {
  isPetWindow,
  view: 'favorites',
  snap: null,
  favorites: [],
  favFilter: '',
  playlists: [],
  remotePlaylists: [],
  remoteLoaded: false,
  playlistDetail: null,
  searchQuery: '',
  searchResults: [],
  searchHasMore: false,
  searchNext: '',
  searchLoading: false,
  albumDetail: null,
  artistDetail: null,
  historyTab: 'local',
  historyLocal: [],
  historyRemote: [],
  queueOpen: false,
  stageOpen: false,
  stageMode: 'vinyl', // 'vinyl' | 'cover' | 'reactor3d'
  reactor3d: null,
  djPet: null,
  seeking: false,
  lastVol: 0.85,
  spectrum: new Array(32).fill(0),
};

function esc(s) {
  return String(s || '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function fmtTime(sec) {
  if (!sec || sec <= 0 || Number.isNaN(sec)) return '00:00';
  const s = Math.floor(sec);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function artistText(track) {
  if (!track || !Array.isArray(track.artists) || track.artists.length === 0) return '未知艺人';
  return track.artists.map((a) => a.name).filter(Boolean).join(' / ') || '未知艺人';
}

function toast(msg) {
  if (!msg) return;
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  $('#toastStack').appendChild(el);
  setTimeout(() => el.remove(), 2800);
}

function isFav(track) {
  if (!track) return false;
  return state.favorites.some((f) => f.id === track.id);
}

function renderTrackList(tracks, options = {}) {
  if (!tracks || tracks.length === 0) {
    return `<div class="empty-box"><h3>${esc(options.emptyTitle || '暂无曲目')}</h3><p>${esc(options.emptySub || '')}</p></div>`;
  }
  const curId = state.snap?.currentTrack?.id;
  return `
    <div class="track-list">
      ${tracks.map((t, i) => {
        const playing = curId && t.id === curId;
        const cUrl = coverUrl(t.coverUrl);
        const fav = isFav(t);
        const artistBtn = t.artists && t.artists[0]?.id
          ? `<button class="track-meta-link" data-artist-id="${esc(t.artists[0].id)}">${esc(artistText(t))}</button>`
          : `<span class="track-meta-link">${esc(artistText(t))}</span>`;
        const albumBtn = t.album?.id
          ? `<button class="track-meta-link" data-album-id="${esc(t.album.id)}">${esc(t.album.title || '')}</button>`
          : `<span class="track-meta-link">${esc(t.album?.title || '—')}</span>`;
        const dur = t.durationSeconds ? fmtTime(t.durationSeconds) : '--:--';
        return `
          <div class="track-row ${playing ? 'playing' : ''}" data-tidx="${i}">
            <div class="track-idx">${playing ? '♫' : i + 1}</div>
            <div class="track-thumb" data-play-idx="${i}">
              ${cUrl ? `<img src="${cUrl}" loading="lazy" alt="">` : `<span class="track-thumb-fallback">${esc((t.title || 'H')[0])}</span>`}
            </div>
            <div class="track-title-col">
              <div class="track-name" data-play-idx="${i}">${esc(t.title)}</div>
            </div>
            ${artistBtn}
            ${albumBtn}
            <div class="track-dur">${dur}</div>
            <div class="track-actions">
              <button class="icon-btn ${fav ? 'active' : ''}" data-fav-idx="${i}" title="${fav ? '取消收藏' : '加入收藏'}">${fav ? '♥' : '♡'}</button>
              <button class="icon-btn" data-addpl-idx="${i}" title="添加到歌单">+</button>
              ${options.removablePlaylistId ? `<button class="icon-btn" data-rempl-idx="${i}" title="从歌单移除">×</button>` : ''}
            </div>
          </div>
        `;
      }).join('')}
    </div>
  `;
}

function bindTrackRowEvents(container, tracks, options = {}) {
  container.querySelectorAll('[data-play-idx]').forEach((el) => {
    el.addEventListener('click', async () => {
      const idx = Number(el.dataset.playIdx);
      if (options.playQueue) {
        await api('/api/playback/play', { method: 'POST', body: JSON.stringify({ tracks, index: idx }) });
      } else {
        await api('/api/playback/play', { method: 'POST', body: JSON.stringify({ track: tracks[idx] }) });
      }
    });
  });

  container.querySelectorAll('[data-fav-idx]').forEach((el) => {
    el.addEventListener('click', async () => {
      const track = tracks[Number(el.dataset.favIdx)];
      try {
        const res = await api('/api/favorites/toggle', { method: 'POST', body: JSON.stringify(track) });
        await refreshFavorites();
        renderCurrentView();
        updateDock();
        toast(res.favorite ? '已加入我的收藏' : '已移出我的收藏');
      } catch (e) {
        toast(e.message);
      }
    });
  });

  container.querySelectorAll('[data-addpl-idx]').forEach((el) => {
    el.addEventListener('click', () => openAddToPlaylistModal(tracks[Number(el.dataset.addplIdx)]));
  });

  if (options.removablePlaylistId) {
    container.querySelectorAll('[data-rempl-idx]').forEach((el) => {
      el.addEventListener('click', async () => {
        const track = tracks[Number(el.dataset.remplIdx)];
        try {
          await api(`/api/playlists/${encodeURIComponent(options.removablePlaylistId)}/tracks/${encodeURIComponent(track.id)}`, { method: 'DELETE' });
          await openPlaylistDetail(options.removablePlaylistId);
          toast('已从歌单移除');
        } catch (e) {
          toast(e.message);
        }
      });
    });
  }

  container.querySelectorAll('[data-artist-id]').forEach((el) => {
    el.addEventListener('click', () => openArtistDetail(el.dataset.artistId));
  });
  container.querySelectorAll('[data-album-id]').forEach((el) => {
    el.addEventListener('click', () => openAlbumDetail(el.dataset.albumId));
  });
}

async function refreshFavorites() {
  const res = await api('/api/favorites');
  state.favorites = res.items || [];
}

async function refreshPlaylists() {
  const res = await api('/api/playlists');
  state.playlists = res.items || [];
}

async function loadRemotePlaylists() {
  if (state.snap?.auth?.state !== 'signedIn') return;
  try {
    const res = await api('/api/playlists/remote');
    state.remotePlaylists = res.items || [];
    state.remoteLoaded = true;
    if (state.view === 'playlists') renderCurrentView();
  } catch {
    // ignore background fetch failure
  }
}

function renderFavoritesView(stage) {
  const q = state.favFilter.trim().toLowerCase();
  const visible = q
    ? state.favorites.filter((t) => `${t.title} ${artistText(t)} ${t.album?.title || ''}`.toLowerCase().includes(q))
    : state.favorites;
  const loggedIn = state.snap?.auth?.state === 'signedIn';

  stage.innerHTML = `
    <div class="view-header">
      <div>
        <h1 class="view-title">我的收藏</h1>
        <p class="view-subtitle">本地曲库共 ${state.favorites.length} 首 · 独立于账号持久保留</p>
      </div>
      <div class="header-actions">
        <input class="inline-input" id="favFilterInput" type="search" placeholder="筛选收藏曲目..." value="${esc(state.favFilter)}">
        <button class="ghost-btn" id="syncFavBtn">${loggedIn ? '同步华为收藏' : '登录同步华为'}</button>
        <button class="primary-btn" id="playAllFavBtn" ${visible.length === 0 ? 'disabled' : ''}>▶ 播放全部</button>
      </div>
    </div>
    <div id="favListWrap"></div>
  `;

  stage.querySelector('#favFilterInput').addEventListener('input', (ev) => {
    state.favFilter = ev.target.value;
    renderFavRowsOnly();
  });

  function renderFavRowsOnly() {
    const kw = state.favFilter.trim().toLowerCase();
    const list = kw
      ? state.favorites.filter((t) => `${t.title} ${artistText(t)} ${t.album?.title || ''}`.toLowerCase().includes(kw))
      : state.favorites;
    const wrap = stage.querySelector('#favListWrap');
    wrap.innerHTML = renderTrackList(list, {
      emptyTitle: state.favorites.length === 0 ? '收藏曲库暂无歌曲' : '没有匹配的筛选结果',
      emptySub: loggedIn ? '点击右上角「同步华为收藏」导入你的华为音乐歌单与红心歌曲' : '先登录你的华为音乐账号，或从搜索发现中添加歌曲',
    });
    bindTrackRowEvents(wrap, list, { playQueue: true });
  }
  renderFavRowsOnly();

  stage.querySelector('#playAllFavBtn').addEventListener('click', async () => {
    const kw = state.favFilter.trim().toLowerCase();
    const list = kw
      ? state.favorites.filter((t) => `${t.title} ${artistText(t)} ${t.album?.title || ''}`.toLowerCase().includes(kw))
      : state.favorites;
    if (list.length > 0) {
      await api('/api/playback/play', { method: 'POST', body: JSON.stringify({ tracks: list, index: 0 }) });
    }
  });

  stage.querySelector('#syncFavBtn').addEventListener('click', async () => {
    if (!loggedIn) {
      await triggerHuaweiLogin();
      return;
    }
    const btn = stage.querySelector('#syncFavBtn');
    btn.disabled = true;
    btn.textContent = '同步中...';
    try {
      const res = await api('/api/favorites/import', { method: 'POST' });
      state.favorites = res.items || [];
      renderCurrentView();
      toast(`同步完成：新增 ${res.result.Added} 首，更新 ${res.result.Refreshed} 首`);
    } catch (e) {
      toast(e.message);
      btn.disabled = false;
      btn.textContent = '同步华为收藏';
    }
  });
}

function renderPlaylistsView(stage) {
  const localLists = state.playlists.filter((p) => p.Kind === 'local');
  const importedLists = state.playlists.filter((p) => p.Kind === 'imported');
  const loggedIn = state.snap?.auth?.state === 'signedIn';

  const cardHtml = (p, isRemote = false) => {
    const cUrl = coverUrl(p.CoverURL || p.coverUrl);
    const name = p.Name || p.name;
    const count = p.TrackCount ?? p.trackCount ?? 0;
    const tag = isRemote ? '华为云端' : (p.Kind === 'local' ? '本地歌单' : '已导入');
    return `
      <div class="media-card" data-pl-card="${isRemote ? 'remote:' + esc(p.id) : esc(p.ID)}">
        <div class="media-card-art">
          ${cUrl ? `<img src="${cUrl}" loading="lazy" alt="">` : `<span class="media-card-initial">${esc((name || '歌')[0])}</span>`}
          <span class="card-badge">${tag}</span>
          <button class="card-play-fab" data-pl-play="${isRemote ? 'remote:' + esc(p.id) : esc(p.ID)}" title="播放或导入">▶</button>
        </div>
        <div class="media-card-title">${esc(name)}</div>
        <div class="media-card-sub">${isRemote ? '点击导入到本地并播放' : `${count} 首歌曲`}</div>
      </div>
    `;
  };

  stage.innerHTML = `
    <div class="view-header">
      <div>
        <h1 class="view-title">歌单卡片墙</h1>
        <p class="view-subtitle">支持跨音源本地歌单与华为云端歌单镜像</p>
      </div>
      <div class="header-actions">
        ${loggedIn ? `<button class="ghost-btn" id="refreshRemotePlBtn">刷新华为歌单</button>` : ''}
        <button class="primary-btn" id="newLocalPlBtn">+ 新建本地歌单</button>
      </div>
    </div>

    <div class="section-heading"><span>我的本地歌单 (${localLists.length})</span></div>
    ${localLists.length > 0
      ? `<div class="card-wall">${localLists.map((p) => cardHtml(p, false)).join('')}</div>`
      : `<div class="empty-box"><h3>还没有本地歌单</h3><p>创建一个歌单来整理你的最爱曲目</p></div>`
    }

    <div class="section-heading"><span>已导入的华为歌单 (${importedLists.length})</span></div>
    ${importedLists.length > 0
      ? `<div class="card-wall">${importedLists.map((p) => cardHtml(p, false)).join('')}</div>`
      : `<div class="empty-box"><h3>暂无已导入歌单</h3><p>${loggedIn ? '在下方华为云端歌单点击导入即可离线浏览歌单目录' : '登录华为音乐后可查看并导入你的华为歌单'}</p></div>`
    }

    ${loggedIn ? `
      <div class="section-heading"><span>华为音乐云端歌单 (${state.remotePlaylists.length})</span></div>
      ${state.remotePlaylists.length > 0
        ? `<div class="card-wall">${state.remotePlaylists.map((p) => cardHtml(p, true)).join('')}</div>`
        : `<div class="empty-box"><h3>${state.remoteLoaded ? '云端暂无歌单' : '正在获取华为云端歌单...'}</h3></div>`
      }
    ` : ''}
  `;

  if (loggedIn && !state.remoteLoaded) {
    loadRemotePlaylists();
  }

  stage.querySelector('#newLocalPlBtn').addEventListener('click', openCreatePlaylistModal);
  stage.querySelector('#refreshRemotePlBtn')?.addEventListener('click', () => {
    state.remoteLoaded = false;
    loadRemotePlaylists();
  });

  stage.querySelectorAll('[data-pl-card]').forEach((card) => {
    card.addEventListener('click', async (ev) => {
      if (ev.target.closest('[data-pl-play]')) return;
      const key = card.dataset.plCard;
      if (key.startsWith('remote:')) {
        const remoteId = key.slice(7);
        const remote = state.remotePlaylists.find((r) => r.id === remoteId);
        if (!remote) return;
        toast(`正在导入「${remote.name}」...`);
        try {
          const pl = await api('/api/playlists/import', { method: 'POST', body: JSON.stringify(remote) });
          await refreshPlaylists();
          await openPlaylistDetail(pl.ID);
        } catch (e) {
          toast(e.message);
        }
      } else {
        await openPlaylistDetail(key);
      }
    });
  });

  stage.querySelectorAll('[data-pl-play]').forEach((btn) => {
    btn.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      const key = btn.dataset.plPlay;
      if (key.startsWith('remote:')) {
        const remote = state.remotePlaylists.find((r) => r.id === key.slice(7));
        if (!remote) return;
        const pl = await api('/api/playlists/import', { method: 'POST', body: JSON.stringify(remote) });
        await refreshPlaylists();
        const detail = await api(`/api/playlists/${encodeURIComponent(pl.ID)}/tracks`);
        if (detail.items?.length) {
          await api('/api/playback/play', { method: 'POST', body: JSON.stringify({ tracks: detail.items, index: 0 }) });
        }
      } else {
        const detail = await api(`/api/playlists/${encodeURIComponent(key)}/tracks`);
        if (detail.items?.length) {
          await api('/api/playback/play', { method: 'POST', body: JSON.stringify({ tracks: detail.items, index: 0 }) });
        } else {
          toast('歌单为空');
        }
      }
    });
  });
}

async function openPlaylistDetail(id) {
  try {
    const res = await api(`/api/playlists/${encodeURIComponent(id)}/tracks`);
    state.playlistDetail = { playlist: res.playlist, tracks: res.items || [] };
    setView('playlist-detail');
  } catch (e) {
    toast(e.message);
  }
}

function renderPlaylistDetailView(stage) {
  const { playlist, tracks } = state.playlistDetail || {};
  if (!playlist) return;
  const cUrl = coverUrl(playlist.CoverURL);
  const isLocal = playlist.Kind === 'local';

  stage.innerHTML = `
    <div style="margin-bottom: 14px;">
      <button class="ghost-btn" id="backToPlaylistsBtn">← 返回歌单墙</button>
    </div>
    <div class="detail-hero">
      <div class="detail-hero-cover">
        ${cUrl ? `<img src="${cUrl}" alt="">` : `<span class="media-card-initial">${esc((playlist.Name || '歌')[0])}</span>`}
      </div>
      <div class="detail-hero-info">
        <span class="meta-pill">${isLocal ? '本地歌单' : '华为导入歌单 · 只读镜像'}</span>
        <h1>${esc(playlist.Name)}</h1>
        <p class="detail-hero-desc">${esc(playlist.Description || `共 ${tracks.length} 首歌曲`)}</p>
        <div class="header-actions">
          <button class="primary-btn" id="playPlAllBtn" ${tracks.length === 0 ? 'disabled' : ''}>▶ 播放全部</button>
          <button class="ghost-btn danger-btn" id="deletePlBtn">删除歌单</button>
        </div>
      </div>
    </div>
    <div id="plDetailTracks"></div>
  `;

  stage.querySelector('#backToPlaylistsBtn').addEventListener('click', () => setView('playlists'));
  stage.querySelector('#playPlAllBtn').addEventListener('click', async () => {
    await api('/api/playback/play', { method: 'POST', body: JSON.stringify({ tracks, index: 0 }) });
  });
  stage.querySelector('#deletePlBtn').addEventListener('click', async () => {
    await api(`/api/playlists/${encodeURIComponent(playlist.ID)}`, { method: 'DELETE' });
    await refreshPlaylists();
    setView('playlists');
    toast('已删除歌单');
  });

  const wrap = stage.querySelector('#plDetailTracks');
  wrap.innerHTML = renderTrackList(tracks, {
    emptyTitle: '歌单内暂无歌曲',
    emptySub: '可在收藏或搜索结果中点击 + 添加曲目',
    removablePlaylistId: isLocal ? playlist.ID : null,
  });
  bindTrackRowEvents(wrap, tracks, { playQueue: true, removablePlaylistId: isLocal ? playlist.ID : null });
}

async function runSearch(query, append = false) {
  const q = (query ?? state.searchQuery).trim();
  if (!q) return;
  state.searchQuery = q;
  state.searchLoading = true;
  if (!append) {
    state.searchResults = [];
    state.searchNext = '';
    state.searchHasMore = false;
  }
  setView('search');
  try {
    const cursor = append ? state.searchNext : '';
    const page = await api(`/api/search?q=${encodeURIComponent(q)}&cursor=${encodeURIComponent(cursor)}&limit=30`);
    state.searchResults = append ? [...state.searchResults, ...(page.items || [])] : (page.items || []);
    state.searchHasMore = Boolean(page.hasMore);
    state.searchNext = page.nextCursor || '';
  } catch (e) {
    toast(e.message);
  } finally {
    state.searchLoading = false;
    if (state.view === 'search') renderCurrentView();
  }
}

function renderSearchView(stage) {
  stage.innerHTML = `
    <div class="view-header">
      <div>
        <h1 class="view-title">搜索发现</h1>
        <p class="view-subtitle">${state.searchQuery ? `华为音乐搜索：「${esc(state.searchQuery)}」` : '在顶部搜索框输入歌名、歌手或专辑'}</p>
      </div>
    </div>
    <div id="searchBody"></div>
  `;

  const body = stage.querySelector('#searchBody');
  if (state.searchLoading && state.searchResults.length === 0) {
    body.innerHTML = `<div class="empty-box"><h3>正在搜索华为音乐...</h3></div>`;
    return;
  }
  body.innerHTML = renderTrackList(state.searchResults, {
    emptyTitle: state.searchQuery ? '未找到相关曲目' : '输入关键词开启搜索',
    emptySub: '支持全库即时搜索与试听 / 无损播放',
  });
  bindTrackRowEvents(body, state.searchResults, { playQueue: false });

  if (state.searchHasMore) {
    const more = document.createElement('div');
    more.style.cssText = 'text-align:center; margin-top: 18px;';
    more.innerHTML = `<button class="ghost-btn" id="searchMoreBtn">${state.searchLoading ? '加载中...' : '加载更多'}</button>`;
    body.appendChild(more);
    more.querySelector('#searchMoreBtn').addEventListener('click', () => runSearch(state.searchQuery, true));
  }
}

async function openAlbumDetail(id) {
  try {
    state.albumDetail = await api(`/api/album/${encodeURIComponent(id)}`);
    setView('album-detail');
  } catch (e) {
    toast(e.message);
  }
}

function renderAlbumDetailView(stage) {
  const detail = state.albumDetail;
  if (!detail) return;
  const cUrl = coverUrl(detail.album?.coverUrl);
  const tracks = detail.tracks || [];
  stage.innerHTML = `
    <div style="margin-bottom: 14px;">
      <button class="ghost-btn" id="backAlbumBtn">← 返回</button>
    </div>
    <div class="detail-hero">
      <div class="detail-hero-cover">
        ${cUrl ? `<img src="${cUrl}" alt="">` : `<span class="media-card-initial">专</span>`}
      </div>
      <div class="detail-hero-info">
        <span class="meta-pill">专辑详情</span>
        <h1>${esc(detail.album?.title || '未知专辑')}</h1>
        <p class="detail-hero-desc">共 ${tracks.length} 首歌曲</p>
        <button class="primary-btn" id="playAlbumAllBtn" ${tracks.length === 0 ? 'disabled' : ''}>▶ 播放专辑</button>
      </div>
    </div>
    <div id="albumTrackWrap"></div>
  `;
  stage.querySelector('#backAlbumBtn').addEventListener('click', () => setView('search'));
  stage.querySelector('#playAlbumAllBtn').addEventListener('click', async () => {
    await api('/api/playback/play', { method: 'POST', body: JSON.stringify({ tracks, index: 0 }) });
  });
  const wrap = stage.querySelector('#albumTrackWrap');
  wrap.innerHTML = renderTrackList(tracks, { emptyTitle: '专辑暂无曲目' });
  bindTrackRowEvents(wrap, tracks, { playQueue: true });
}

async function openArtistDetail(id) {
  try {
    state.artistDetail = await api(`/api/artist/${encodeURIComponent(id)}`);
    setView('artist-detail');
  } catch (e) {
    toast(e.message);
  }
}

function renderArtistDetailView(stage) {
  const detail = state.artistDetail;
  if (!detail) return;
  const cUrl = coverUrl(detail.artist?.coverUrl);
  const tracks = detail.tracks || [];
  const albums = detail.albums || [];
  stage.innerHTML = `
    <div style="margin-bottom: 14px;">
      <button class="ghost-btn" id="backArtistBtn">← 返回</button>
    </div>
    <div class="detail-hero">
      <div class="detail-hero-cover">
        ${cUrl ? `<img src="${cUrl}" alt="">` : `<span class="media-card-initial">${esc((detail.artist?.name || '艺')[0])}</span>`}
      </div>
      <div class="detail-hero-info">
        <span class="meta-pill">歌手主页</span>
        <h1>${esc(detail.artist?.name || '未知歌手')}</h1>
        <p class="detail-hero-desc">热门歌曲 ${tracks.length} 首 · 专辑 ${albums.length} 张</p>
        <button class="primary-btn" id="playArtistAllBtn" ${tracks.length === 0 ? 'disabled' : ''}>▶ 播放热门</button>
      </div>
    </div>
    <div id="artistTrackWrap"></div>
    ${albums.length > 0 ? `
      <div class="section-heading"><span>代表专辑</span></div>
      <div class="card-wall">
        ${albums.map((a) => `
          <div class="media-card" data-open-album="${esc(a.id)}">
            <div class="media-card-art"><span class="media-card-initial">${esc((a.title || '专')[0])}</span></div>
            <div class="media-card-title">${esc(a.title)}</div>
          </div>
        `).join('')}
      </div>
    ` : ''}
  `;
  stage.querySelector('#backArtistBtn').addEventListener('click', () => setView('search'));
  stage.querySelector('#playArtistAllBtn').addEventListener('click', async () => {
    await api('/api/playback/play', { method: 'POST', body: JSON.stringify({ tracks, index: 0 }) });
  });
  stage.querySelectorAll('[data-open-album]').forEach((card) => {
    card.addEventListener('click', () => openAlbumDetail(card.dataset.openAlbum));
  });
  const wrap = stage.querySelector('#artistTrackWrap');
  wrap.innerHTML = renderTrackList(tracks, { emptyTitle: '暂无歌手曲目' });
  bindTrackRowEvents(wrap, tracks, { playQueue: true });
}

async function renderHistoryView(stage) {
  stage.innerHTML = `
    <div class="view-header">
      <div>
        <h1 class="view-title">播放历史</h1>
        <p class="view-subtitle">本机播放记录与华为云端最近听过</p>
      </div>
      <div class="header-actions">
        <button class="preset-pill ${state.historyTab === 'local' ? 'active' : ''}" data-htab="local">本机历史</button>
        <button class="preset-pill ${state.historyTab === 'remote' ? 'active' : ''}" data-htab="remote">华为云端历史</button>
      </div>
    </div>
    <div id="historyBody"><div class="empty-box"><h3>加载中...</h3></div></div>
  `;
  stage.querySelectorAll('[data-htab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.historyTab = btn.dataset.htab;
      renderHistoryView(stage);
    });
  });

  try {
    const res = await api('/api/history');
    state.historyLocal = res.local || [];
    state.historyRemote = res.remote || [];
  } catch {
    // ignore
  }
  const list = state.historyTab === 'remote' ? state.historyRemote : state.historyLocal;
  const body = stage.querySelector('#historyBody');
  if (!body) return;
  body.innerHTML = renderTrackList(list, {
    emptyTitle: '暂无播放历史',
    emptySub: state.historyTab === 'remote' ? '需要登录华为音乐后查看云端历史' : '播放几首歌后将自动记录在这里',
  });
  bindTrackRowEvents(body, list, { playQueue: false });
}

function renderSettingsView(stage) {
  const loggedIn = state.snap?.auth?.state === 'signedIn';
  const quality = state.snap?.quality || 'standard';
  const thirdPartyLrc = Boolean(state.snap?.thirdPartyLyrics);
  const closeToTray = Boolean(state.snap?.closeToTray);

  stage.innerHTML = `
    <div class="view-header">
      <div>
        <h1 class="view-title">设置与音源</h1>
        <p class="view-subtitle">内置华为音乐直连引擎 · 音频、托盘与歌词偏好配置</p>
      </div>
    </div>

    <div class="settings-grid">
      <div class="settings-card glass-subpanel">
        <h3>华为音乐音源（已内置直连）</h3>
        <p class="view-subtitle">已直接编译集成在主程序内核中，无需额外安装插件，支持标准与 FLAC 无损流媒体、收藏同步、歌单导入与逐字歌词。</p>
        <div class="settings-row">
          <span>账号状态</span>
          <strong>${loggedIn ? '已登录华为音乐账号' : '未登录'}</strong>
        </div>
        <div class="header-actions" style="margin-top: 6px;">
          ${loggedIn ? `
            <button class="primary-btn" id="settingsSyncBtn">同步收藏曲库</button>
            <button class="ghost-btn" id="settingsVerifyBtn">校验会话</button>
            <button class="ghost-btn danger-btn" id="settingsLogoutBtn">退出账号</button>
          ` : `
            <button class="primary-btn" id="settingsLoginBtn">登录华为音乐账号</button>
          `}
        </div>
      </div>

      <div class="settings-card glass-subpanel">
        <h3>播放、托盘与歌词设置</h3>
        <div class="settings-row">
          <span>首选音质</span>
          <div class="header-actions">
            <button class="preset-pill ${quality === 'standard' ? 'active' : ''}" data-q="standard">标准音质</button>
            <button class="preset-pill ${quality === 'lossless' ? 'active' : ''}" data-q="lossless">无损 FLAC</button>
          </div>
        </div>
        <div class="settings-row">
          <span>关闭窗口时隐藏到系统托盘（常驻后台播放）</span>
          <label class="toggle-switch">
            <input type="checkbox" id="closeToTrayToggle" ${closeToTray ? 'checked' : ''}>
            <span class="toggle-track"></span>
          </label>
        </div>
        <div class="settings-row">
          <span>第三方歌词兜底匹配（仅传歌名/艺人）</span>
          <label class="toggle-switch">
            <input type="checkbox" id="thirdPartyLrcToggle" ${thirdPartyLrc ? 'checked' : ''}>
            <span class="toggle-track"></span>
          </label>
        </div>
        <div class="settings-row">
          <span>本地数据目录（缓存、歌单与账号会话均保存于此）</span>
          <div class="header-actions" style="max-width: 62%;">
            <code class="mono" style="font-size: 12px; opacity: 0.85; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${esc(state.snap?.dataDir || '')}">${esc(state.snap?.dataDir || '安装目录\\data')}</code>
            <button class="ghost-btn" id="openDataDirBtn">打开目录</button>
          </div>
        </div>
        <div class="settings-row">
          <span>关于软件 · H音乐厅 v${esc(state.snap?.version || '0.0.3')}</span>
          <button class="ghost-btn danger-btn" id="quitAppBtn">退出程序</button>
        </div>
      </div>
    </div>
  `;

  stage.querySelector('#settingsLoginBtn')?.addEventListener('click', triggerHuaweiLogin);
  stage.querySelector('#settingsSyncBtn')?.addEventListener('click', async () => {
    try {
      const res = await api('/api/favorites/import', { method: 'POST' });
      state.favorites = res.items || [];
      toast(`已同步收藏：新增 ${res.result.Added} 首`);
    } catch (e) {
      toast(e.message);
    }
  });
  stage.querySelector('#settingsVerifyBtn')?.addEventListener('click', async () => {
    const st = await api('/api/auth/huawei/verify', { method: 'POST' });
    toast(st.state === 'signedIn' ? '华为账号会话有效' : '会话已过期，请重新登录');
  });
  stage.querySelector('#settingsLogoutBtn')?.addEventListener('click', async () => {
    await api('/api/auth/huawei/logout', { method: 'POST' });
    renderCurrentView();
    toast('已退出华为音乐账号');
  });

  stage.querySelectorAll('[data-q]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await api('/api/playback/quality', { method: 'POST', body: JSON.stringify({ quality: btn.dataset.q }) });
    });
  });

  stage.querySelector('#closeToTrayToggle').addEventListener('change', async (ev) => {
    await api('/api/settings', { method: 'POST', body: JSON.stringify({ closeToTray: ev.target.checked }) });
    toast(ev.target.checked ? '已开启关闭窗口隐藏到托盘' : '关闭窗口将直接退出程序');
  });

  stage.querySelector('#thirdPartyLrcToggle').addEventListener('change', async (ev) => {
    await api('/api/settings', { method: 'POST', body: JSON.stringify({ thirdPartyLyrics: ev.target.checked }) });
    toast('设置已保存');
  });

  stage.querySelector('#openDataDirBtn')?.addEventListener('click', async () => {
    try {
      await api('/api/app/open-data-dir', { method: 'POST' });
    } catch (e) {
      toast(e.message);
    }
  });

  stage.querySelector('#quitAppBtn').addEventListener('click', () => {
    api('/api/window/quit', { method: 'POST' }).catch(() => {});
  });
}

function renderCurrentView() {
  const stage = $('#mainStage');
  if (!stage) return;
  document.querySelectorAll('.nav-item').forEach((item) => {
    item.classList.toggle('active', item.dataset.view === state.view);
  });

  switch (state.view) {
    case 'favorites':
      renderFavoritesView(stage);
      break;
    case 'playlists':
      renderPlaylistsView(stage);
      break;
    case 'playlist-detail':
      renderPlaylistDetailView(stage);
      break;
    case 'search':
      renderSearchView(stage);
      break;
    case 'album-detail':
      renderAlbumDetailView(stage);
      break;
    case 'artist-detail':
      renderArtistDetailView(stage);
      break;
    case 'history':
      renderHistoryView(stage);
      break;
    case 'eq':
      renderEQView(stage, state.snap || {}, async (cfg) => {
        await api('/api/playback/eq', { method: 'POST', body: JSON.stringify(cfg) });
      });
      break;
    case 'settings':
      renderSettingsView(stage);
      break;
  }
}

function setView(view) {
  state.view = view;
  renderCurrentView();
}

function updateDock() {
  const s = state.snap;
  if (!s) return;
  const track = s.currentTrack;

  const isMini = Boolean(s.miniMode) && !state.isPetWindow;
  document.body.classList.toggle('mini-mode', isMini);
  $('#miniPlayer').classList.toggle('hidden', !isMini);
  $('#winPetBtn')?.classList.toggle('active', Boolean(s.petOpen));

  const loggedIn = s.auth?.state === 'signedIn';
  $('#authDot').classList.toggle('online', loggedIn);
  $('#authPillText').textContent = loggedIn ? '华为音乐已连接' : '点击登录华为音乐';

  const dockImg = $('#dockCoverImg');
  const dockFb = $('#dockCoverFallback');
  const stageImg = $('#stageCoverImg');
  const stageFb = $('#stageCoverFallback');
  const miniImg = $('#miniCoverImg');
  const miniFb = $('#miniCoverFallback');
  const cUrl = coverUrl(track?.coverUrl);

  if (cUrl) {
    dockImg.src = cUrl;
    dockImg.classList.remove('hidden');
    dockFb.classList.add('hidden');
    stageImg.src = cUrl;
    stageImg.classList.remove('hidden');
    stageFb.classList.add('hidden');
    miniImg.src = cUrl;
    miniImg.classList.remove('hidden');
    miniFb.classList.add('hidden');
    extractAuroraFromImage(cUrl);
  } else {
    dockImg.classList.add('hidden');
    dockFb.classList.remove('hidden');
    stageImg.classList.add('hidden');
    stageFb.classList.remove('hidden');
    miniImg.classList.add('hidden');
    miniFb.classList.remove('hidden');
    extractAuroraFromImage('');
  }

  $('#dockTitle').textContent = track ? track.title : '尚未选择歌曲';
  $('#miniTitle').textContent = track ? track.title : '尚未选择歌曲';
  let sub = '在华为音乐中搜索或从收藏播放';
  if (track) {
    if (s.resolving) sub = '正在连接华为音源...';
    else if (s.playbackError) sub = s.playbackError;
    else sub = artistText(track);
  }
  $('#dockArtist').textContent = sub;
  $('#miniArtist').textContent = track ? artistText(track) : 'H音乐厅';

  const fav = isFav(track);
  $('#dockFavBtn').disabled = !track;
  $('#dockFavBtn').classList.toggle('active', fav);
  $('#dockFavBtn').innerHTML = fav ? '♥' : '♡';
  $('#miniFavBtn').disabled = !track;
  $('#miniFavBtn').classList.toggle('active', fav);
  $('#miniFavBtn').textContent = fav ? '♥' : '♡';

  $('#playIcon').classList.toggle('hidden', s.playing);
  $('#pauseIcon').classList.toggle('hidden', !s.playing);
  $('#miniPlayIcon').classList.toggle('hidden', s.playing);
  $('#miniPauseIcon').classList.toggle('hidden', !s.playing);
  const petPlayBtn = $('#petPlayBtn');
  if (petPlayBtn) petPlayBtn.textContent = s.playing ? '❚❚' : '▶';
  $('#turntableWrap').classList.toggle('playing', s.playing);
  state.djPet?.setPlayback(s.playing);

  const qBtn = $('#qualityBtn');
  if (s.access === 'preview') {
    qBtn.textContent = '试听';
    qBtn.classList.add('active');
  } else if (s.quality === 'lossless') {
    qBtn.textContent = 'FLAC';
    qBtn.classList.add('active');
  } else {
    qBtn.textContent = '标准';
    qBtn.classList.remove('active');
  }

  $('#eqShortcutBtn').classList.toggle('active', Boolean(s.eq?.enabled));

  const modeBtn = $('#modeBtn');
  if (s.shuffle) modeBtn.title = '随机播放';
  else if (s.repeatMode === 'one') modeBtn.title = '单曲循环';
  else if (s.repeatMode === 'all') modeBtn.title = '列表循环';
  else modeBtn.title = '顺序播放';
  modeBtn.classList.toggle('active', s.shuffle || s.repeatMode !== 'off');

  $('#volumeSlider').value = s.volume ?? 0.85;
  updateProgressUI(s.position, s.duration);
  updateMiniLyric(s.lyrics || [], s.position || 0, s.lyricOffset || 0, track);

  // Stage metadata & lyrics
  $('#stageTitle').textContent = track ? track.title : '尚未选择歌曲';
  $('#stageArtist').textContent = track ? artistText(track) : '选择一首歌开启沉浸听感';
  $('#stageFavBtn').classList.toggle('active', fav);
  $('#stageFavBtn').textContent = fav ? '♥' : '♡';
  $('#stageQualityPill').textContent = s.access === 'preview' ? '试听片段' : (s.quality === 'lossless' ? 'FLAC 无损音质' : '标准音质');
  $('#stageLyricSource').textContent = s.lyricSource ? `H音乐厅 · ${s.lyricSource}` : 'H音乐厅 · 沉浸舞台';
  const offsetLabel = `${(s.lyricOffset || 0) >= 0 ? '+' : ''}${(s.lyricOffset || 0).toFixed(1)}s`;
  $('#offsetValueText').textContent = offsetLabel;
  $('#cubeOffsetText').textContent = offsetLabel;
  $('#reactorTrackSub').textContent = track ? `${track.title} · ${artistText(track)}` : '';
  $('#reactorStatusText').textContent = s.playing ? '实时声场 · 播放中' : '待机 · 演示预览';
  $('#reactorStatusPill').classList.toggle('playing', Boolean(s.playing));

  const scrollEl = $('#lyricsScroll');
  bindLyricsScroll(scrollEl);
  const trackKey = track ? `${track.id}:${s.lyricSource || ''}:${(s.lyrics || []).length}` : 'none';
  renderLyricsList(scrollEl, s.lyrics || [], trackKey, (t) => api('/api/playback/seek', { method: 'POST', body: JSON.stringify({ position: t }) }));
  updateLyricsProgress(scrollEl, s.lyrics || [], s.position || 0, s.lyricOffset || 0);

  if (state.reactor3d) {
    state.reactor3d.setTrack(track, cUrl, s.lyrics || [], s.lyricOffset || 0);
    state.reactor3d.setPlayback(s.playing, s.position || 0);
  }

  renderQueueDrawer();
}

function updateMiniLyric(lines, pos, offset, track) {
  const miniEl = $('#miniLyric');
  if (!miniEl) return;
  if (!track) {
    miniEl.textContent = '在主窗口选一首歌开始播放';
    return;
  }
  const idx = activeLyricIndex(lines, (pos || 0) + (offset || 0));
  miniEl.textContent = idx >= 0 && lines[idx]?.text ? lines[idx].text : `${track.title} · ${artistText(track)}`;
}

function updateProgressUI(pos, dur) {
  if (state.seeking) return;
  const slider = $('#progressSlider');
  const miniSlider = $('#miniProgressSlider');
  const max = dur > 0 ? dur : 100;
  const val = dur > 0 ? Math.min(max, pos || 0) : 0;
  slider.max = max;
  slider.value = val;
  if (miniSlider) {
    miniSlider.max = max;
    miniSlider.value = val;
  }
  $('#timeCurrent').textContent = fmtTime(pos);
  $('#timeDuration').textContent = dur > 0 ? fmtTime(dur) : '--:--';
}

function renderQueueDrawer() {
  const listEl = $('#queueList');
  const items = state.snap?.queue || [];
  const activeIdx = state.snap?.queueIndex ?? -1;
  $('#queueCountText').textContent = `${items.length} 首歌曲`;
  listEl.innerHTML = items.map((t, i) => `
    <div class="queue-item ${i === activeIdx ? 'active' : ''}" data-qidx="${i}">
      <div class="queue-item-meta">
        <div class="queue-item-title">${esc(t.title)}</div>
        <div class="queue-item-sub">${esc(artistText(t))}</div>
      </div>
      <button class="icon-btn" data-qrem="${i}" title="移除">×</button>
    </div>
  `).join('');

  listEl.querySelectorAll('[data-qidx]').forEach((row) => {
    row.addEventListener('click', (ev) => {
      if (ev.target.closest('[data-qrem]')) return;
      api('/api/queue/select', { method: 'POST', body: JSON.stringify({ index: Number(row.dataset.qidx) }) });
    });
  });
  listEl.querySelectorAll('[data-qrem]').forEach((btn) => {
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      api('/api/queue/remove', { method: 'POST', body: JSON.stringify({ index: Number(btn.dataset.qrem) }) });
    });
  });
}

async function triggerHuaweiLogin() {
  toast('正在打开华为音乐授权窗口...');
  try {
    await api('/api/auth/huawei/login', { method: 'POST' });
    await loadRemotePlaylists();
    toast('华为音乐登录成功');
  } catch (e) {
    toast(e.message || '登录已取消');
  }
}

function openCreatePlaylistModal() {
  const backdrop = $('#modalBackdrop');
  const card = $('#modalCard');
  card.innerHTML = `
    <h3>新建本地歌单</h3>
    <input id="newPlName" placeholder="输入歌单名称..." maxlength="60">
    <input id="newPlDesc" placeholder="简介（可选）..." maxlength="200">
    <div class="modal-actions">
      <button class="ghost-btn" id="cancelModalBtn">取消</button>
      <button class="primary-btn" id="confirmNewPlBtn">创建</button>
    </div>
  `;
  backdrop.classList.remove('hidden');
  card.querySelector('#newPlName').focus();
  card.querySelector('#cancelModalBtn').onclick = () => backdrop.classList.add('hidden');
  card.querySelector('#confirmNewPlBtn').onclick = async () => {
    const name = card.querySelector('#newPlName').value.trim();
    const description = card.querySelector('#newPlDesc').value.trim();
    if (!name) return toast('请输入歌单名称');
    try {
      await api('/api/playlists', { method: 'POST', body: JSON.stringify({ name, description }) });
      backdrop.classList.add('hidden');
      await refreshPlaylists();
      if (state.view === 'playlists') renderCurrentView();
      toast(`已创建歌单「${name}」`);
    } catch (e) {
      toast(e.message);
    }
  };
}

function openAddToPlaylistModal(track) {
  const localLists = state.playlists.filter((p) => p.Kind === 'local');
  const backdrop = $('#modalBackdrop');
  const card = $('#modalCard');
  card.innerHTML = `
    <h3>添加到本地歌单</h3>
    <div style="font-size: 13px; color: var(--text-2);">${esc(track.title)} · ${esc(artistText(track))}</div>
    <div style="display:flex; flex-direction:column; gap:8px; max-height:240px; overflow-y:auto;">
      ${localLists.length > 0
        ? localLists.map((p) => `<div class="modal-playlist-item" data-pick-pl="${esc(p.ID)}"><span>${esc(p.Name)}</span><span style="color:var(--text-3);font-size:12px;">${p.TrackCount} 首</span></div>`).join('')
        : `<div style="color:var(--text-3); font-size:13px;">暂无本地歌单，请先创建一个</div>`
      }
    </div>
    <div class="modal-actions">
      <button class="ghost-btn" id="createAndAddBtn">+ 新建歌单</button>
      <button class="ghost-btn" id="closeModalBtn">关闭</button>
    </div>
  `;
  backdrop.classList.remove('hidden');
  card.querySelector('#closeModalBtn').onclick = () => backdrop.classList.add('hidden');
  card.querySelector('#createAndAddBtn').onclick = openCreatePlaylistModal;
  card.querySelectorAll('[data-pick-pl]').forEach((row) => {
    row.onclick = async () => {
      try {
        await api(`/api/playlists/${encodeURIComponent(row.dataset.pickPl)}/tracks`, { method: 'POST', body: JSON.stringify(track) });
        backdrop.classList.add('hidden');
        await refreshPlaylists();
        toast('已添加到歌单');
      } catch (e) {
        toast(e.message);
      }
    };
  });
}

function setupControls() {
  // Titlebar & Stage topbar drag + window buttons
  $('#titlebar').addEventListener('mousedown', (ev) => {
    if (ev.button !== 0 || ev.target.closest('.no-drag, button, input')) return;
    api('/api/window/drag', { method: 'POST' }).catch(() => {});
  });
  $('#immersiveStage .stage-topbar').addEventListener('mousedown', (ev) => {
    if (ev.button !== 0 || ev.target.closest('button, input')) return;
    api('/api/window/drag', { method: 'POST' }).catch(() => {});
  });
  $('#titlebar').addEventListener('dblclick', (ev) => {
    if (ev.target.closest('.no-drag, button, input')) return;
    api('/api/window/maximize', { method: 'POST' }).catch(() => {});
  });
  $('#winPetBtn').onclick = () => api('/api/window/pet', { method: 'POST' }).catch(() => {});
  $('#winMiniBtn').onclick = () => api('/api/window/mini', { method: 'POST', body: JSON.stringify({ mini: true }) }).catch(() => {});
  $('#winMinBtn').onclick = () => api('/api/window/minimize', { method: 'POST' }).catch(() => {});
  $('#winMaxBtn').onclick = () => api('/api/window/maximize', { method: 'POST' }).catch(() => {});
  $('#winCloseBtn').onclick = () => api('/api/window/close', { method: 'POST' }).catch(() => {});

  // Mini player window controls
  $('#miniPlayer').addEventListener('mousedown', (ev) => {
    if (ev.button !== 0 || ev.target.closest('.no-drag, button, input')) return;
    api('/api/window/drag', { method: 'POST' }).catch(() => {});
  });
  $('#miniPrevBtn').onclick = () => api('/api/playback/prev', { method: 'POST' });
  $('#miniPlayBtn').onclick = () => api('/api/playback/toggle', { method: 'POST' });
  $('#miniNextBtn').onclick = () => api('/api/playback/next', { method: 'POST' });
  $('#miniExpandBtn').onclick = () => api('/api/window/normal', { method: 'POST' }).catch(() => {});
  $('#miniHideBtn').onclick = () => api('/api/window/close', { method: 'POST' }).catch(() => {});
  const mpSlider = $('#miniProgressSlider');
  mpSlider.addEventListener('pointerdown', () => { state.seeking = true; });
  mpSlider.addEventListener('change', async () => {
    state.seeking = false;
    await api('/api/playback/seek', { method: 'POST', body: JSON.stringify({ position: Number(mpSlider.value) }) });
  });

  // Pure Transparent KuroCat 2.5D Jiahe Desktop Pet window controls
  const syncPetModeBtn = () => {
    const modeBtn = $('#petModeBtn');
    if (!modeBtn || !state.djPet) return;
    const info = state.djPet.currentModeInfo();
    modeBtn.textContent = info.short;
    modeBtn.title = `嘉禾形态：${info.label}（点击或右键小猫切换）`;
    modeBtn.classList.toggle('active', info.id !== 'auto');
  };

  if (state.isPetWindow) {
    document.documentElement.classList.add('pet-mode');
    document.body.classList.add('pet-mode');
    $('#djPetPlayer').classList.remove('hidden');
    state.djPet = new KuroCatDJPet($('#djCatCanvas'));
    state.djPet.setActive(true);
    syncPetModeBtn();
  }

  let petDown = null;
  let petDragSent = false;
  const petCanvas = $('#djCatCanvas');
  petCanvas.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    petDown = { x: ev.clientX, y: ev.clientY };
    petDragSent = false;
  });
  petCanvas.addEventListener('pointermove', (ev) => {
    state.djPet?.handlePointerMove(ev.clientX, ev.clientY);
  });
  petCanvas.addEventListener('pointerleave', () => {
    state.djPet?.handlePointerLeave();
  });
  petCanvas.addEventListener('contextmenu', (ev) => {
    ev.preventDefault();
    state.djPet?.cycleMode();
    syncPetModeBtn();
  });
  window.addEventListener('pointermove', (ev) => {
    if (!petDown || petDragSent || state.djPet?.laserActive) return;
    if (Math.hypot(ev.clientX - petDown.x, ev.clientY - petDown.y) >= 5) {
      petDragSent = true;
      api('/api/window/pet-drag', { method: 'POST' }).catch(() => {});
    }
  });
  window.addEventListener('pointerup', (ev) => {
    if (petDown && !petDragSent) {
      state.djPet?.triggerPat(ev.clientX, ev.clientY);
    }
    petDown = null;
    petDragSent = false;
  });
  $('#petModeBtn').onclick = () => {
    state.djPet?.cycleMode();
    syncPetModeBtn();
  };
  $('#petLaserBtn').onclick = () => {
    const active = state.djPet?.toggleLaser();
    $('#petLaserBtn').classList.toggle('active', Boolean(active));
  };
  $('#petFeedBtn').onclick = () => state.djPet?.feedSnack();
  $('#petSkinBtn').onclick = () => state.djPet?.nextSkin();
  $('#petPlayBtn').onclick = () => api('/api/playback/toggle', { method: 'POST' });
  $('#petMainBtn').onclick = () => api('/api/window/show', { method: 'POST' }).catch(() => {});
  $('#petCloseBtn').onclick = () => api('/api/window/pet-close', { method: 'POST' }).catch(() => {});

  $('#brandHomeBtn').onclick = () => setView('favorites');
  $('#authPillBtn').onclick = () => {
    if (state.snap?.auth?.state === 'signedIn') setView('settings');
    else triggerHuaweiLogin();
  };

  // Search
  const sInput = $('#globalSearchInput');
  const sClear = $('#globalSearchClear');
  sInput.addEventListener('input', () => sClear.classList.toggle('hidden', !sInput.value));
  sInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && sInput.value.trim()) runSearch(sInput.value, false);
  });
  sClear.onclick = () => {
    sInput.value = '';
    sClear.classList.add('hidden');
    sInput.focus();
  };

  // Nav rail
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => setView(btn.dataset.view));
  });

  // Playback dock
  $('#playToggleBtn').onclick = () => api('/api/playback/toggle', { method: 'POST' });
  $('#prevBtn').onclick = () => api('/api/playback/prev', { method: 'POST' });
  $('#nextBtn').onclick = () => api('/api/playback/next', { method: 'POST' });

  const pSlider = $('#progressSlider');
  pSlider.addEventListener('pointerdown', () => { state.seeking = true; });
  pSlider.addEventListener('change', async () => {
    state.seeking = false;
    await api('/api/playback/seek', { method: 'POST', body: JSON.stringify({ position: Number(pSlider.value) }) });
  });

  $('#volumeSlider').addEventListener('input', (ev) => {
    const v = Number(ev.target.value);
    if (v > 0) state.lastVol = v;
    api('/api/playback/volume', { method: 'POST', body: JSON.stringify({ volume: v }) });
  });
  $('#muteBtn').onclick = () => {
    const cur = state.snap?.volume ?? 0.85;
    const next = cur > 0 ? 0 : (state.lastVol || 0.85);
    api('/api/playback/volume', { method: 'POST', body: JSON.stringify({ volume: next }) });
  };

  $('#qualityBtn').onclick = () => {
    const next = state.snap?.quality === 'lossless' ? 'standard' : 'lossless';
    api('/api/playback/quality', { method: 'POST', body: JSON.stringify({ quality: next }) });
    toast(next === 'lossless' ? '已切换至 FLAC 无损优先（重切曲目生效）' : '已切换至标准音质');
  };
  $('#eqShortcutBtn').onclick = () => setView('eq');

  $('#modeBtn').onclick = () => {
    const s = state.snap;
    if (!s) return;
    let nextMode = 'all', nextShuffle = false;
    if (!s.shuffle && s.repeatMode === 'off') { nextMode = 'all'; }
    else if (!s.shuffle && s.repeatMode === 'all') { nextMode = 'one'; }
    else if (!s.shuffle && s.repeatMode === 'one') { nextMode = 'off'; nextShuffle = true; }
    else { nextMode = 'off'; nextShuffle = false; }
    api('/api/playback/mode', { method: 'POST', body: JSON.stringify({ repeatMode: nextMode, shuffle: nextShuffle }) });
  };

  const toggleFavCurrent = async () => {
    const cur = state.snap?.currentTrack;
    if (!cur) return;
    const res = await api('/api/favorites/toggle', { method: 'POST', body: JSON.stringify(cur) });
    await refreshFavorites();
    updateDock();
    toast(res.favorite ? '已加入我的收藏' : '已移出我的收藏');
  };
  $('#dockFavBtn').onclick = toggleFavCurrent;
  $('#stageFavBtn').onclick = toggleFavCurrent;
  $('#miniFavBtn').onclick = toggleFavCurrent;

  // Queue drawer
  $('#queueToggleBtn').onclick = () => {
    state.queueOpen = !state.queueOpen;
    $('#queueDrawer').classList.toggle('hidden', !state.queueOpen);
  };
  $('#closeQueueBtn').onclick = () => {
    state.queueOpen = false;
    $('#queueDrawer').classList.add('hidden');
  };
  $('#clearQueueBtn').onclick = () => api('/api/queue/clear', { method: 'POST' });

  // Immersive stage & 3D Soundfield Reactor
  state.reactor3d = new Reactor3DStage($('#stage3DArena'));

  const applyStageLayout = () => {
    const is3d = state.stageMode === 'reactor3d';
    const stageEl = $('#immersiveStage');
    stageEl.classList.toggle('hidden', !state.stageOpen);
    stageEl.classList.toggle('reactor-mode', is3d);
    $('#stageGrid').classList.toggle('hidden', is3d);
    $('#reactorStatusPill').classList.toggle('hidden', !is3d);
    $('#turntableWrap').classList.toggle('cover-mode', state.stageMode === 'cover');
    document.querySelectorAll('.stage-mode-tab').forEach((tab) => {
      tab.classList.toggle('active', tab.dataset.stageMode === state.stageMode);
    });
    $('#stageToggleBtn').classList.toggle('active', state.stageOpen && !is3d);
    $('#stage3DBtn').classList.toggle('active', state.stageOpen && is3d);
    state.reactor3d.setActive(state.stageOpen && is3d);
  };

  const setStage = (open, mode = null) => {
    if (mode) state.stageMode = mode;
    state.stageOpen = open;
    applyStageLayout();
  };

  $('#dockCoverBtn').onclick = () => setStage(true);
  $('#stageToggleBtn').onclick = () => {
    if (state.stageOpen && state.stageMode !== 'reactor3d') setStage(false);
    else setStage(true, state.stageMode === 'reactor3d' ? 'vinyl' : state.stageMode);
  };
  $('#stage3DBtn').onclick = () => {
    if (state.stageOpen && state.stageMode === 'reactor3d') setStage(false);
    else setStage(true, 'reactor3d');
  };
  $('#closeStageBtn').onclick = () => setStage(false);

  document.querySelectorAll('.stage-mode-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      state.stageMode = tab.dataset.stageMode;
      applyStageLayout();
    });
  });

  const anglePresets = [
    { key: 'standard', label: '视角：标准' },
    { key: 'low', label: '视角：低空漫游' },
    { key: 'top', label: '视角：正顶俯瞰' },
  ];
  let angleIdx = 0;

  const syncOrbitBtn = () => {
    const btn = $('#reactorOrbitBtn');
    if (btn && state.reactor3d) {
      btn.classList.toggle('active', Boolean(state.reactor3d.autoOrbit));
    }
  };
  if (state.reactor3d) {
    state.reactor3d.onOrbitChange = syncOrbitBtn;
  }

  $('#reactorOrbitBtn').onclick = () => {
    state.reactor3d.toggleAutoOrbit();
    syncOrbitBtn();
  };
  $('#reactorAngleBtn').onclick = () => {
    angleIdx = (angleIdx + 1) % anglePresets.length;
    const preset = anglePresets[angleIdx];
    state.reactor3d.setAnglePreset(preset.key);
    $('#reactorAngleBtn').textContent = preset.label;
  };
  $('#reactorLyricModeBtn').onclick = () => {
    const next = state.reactor3d.lyricProjection === 'surface' ? 'floating' : 'surface';
    state.reactor3d.setLyricProjection(next);
    $('#reactorLyricModeBtn').textContent = next === 'floating' ? '全息悬浮' : '声场平铺';
  };
  $('#reactorResetBtn').onclick = () => {
    angleIdx = 0;
    $('#reactorAngleBtn').textContent = anglePresets[0].label;
    state.reactor3d.resetView();
    syncOrbitBtn();
  };

  const adjustOffset = (delta) => {
    const cur = state.snap?.lyricOffset || 0;
    api('/api/lyrics/offset', { method: 'POST', body: JSON.stringify({ offset: cur + delta }) });
  };
  $('#offsetMinusBtn').onclick = () => adjustOffset(-0.5);
  $('#offsetPlusBtn').onclick = () => adjustOffset(0.5);
  $('#cubeOffsetMinusBtn').onclick = () => adjustOffset(-0.5);
  $('#cubeOffsetPlusBtn').onclick = () => adjustOffset(0.5);

  // Global keyboard shortcuts
  window.addEventListener('keydown', (ev) => {
    const inInput = ['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName);
    if (ev.key === 'Escape') {
      if (!$('#modalBackdrop').classList.contains('hidden')) $('#modalBackdrop').classList.add('hidden');
      else if (state.queueOpen) { state.queueOpen = false; $('#queueDrawer').classList.add('hidden'); }
      else if (state.stageOpen) setStage(false);
      return;
    }
    if (inInput) return;
    if (ev.code === 'Space') {
      ev.preventDefault();
      api('/api/playback/toggle', { method: 'POST' });
    } else if (ev.key === 'ArrowRight' && state.snap?.duration > 0) {
      api('/api/playback/seek', { method: 'POST', body: JSON.stringify({ position: (state.snap.position || 0) + 5 }) });
    } else if (ev.key === 'ArrowLeft' && state.snap?.duration > 0) {
      api('/api/playback/seek', { method: 'POST', body: JSON.stringify({ position: Math.max(0, (state.snap.position || 0) - 5) }) });
    }
  });
}

async function init() {
  setupControls();
  const [snap] = await Promise.all([
    api('/api/bootstrap'),
    refreshFavorites(),
    refreshPlaylists(),
  ]);
  state.snap = snap;
  renderCurrentView();
  updateDock();
  drawSpectrum($('#stageSpectrumCanvas'), $('#dockMiniSpec'), state.spectrum, snap.playing);

  connectSocket((msg) => {
    if (msg.type === 'state' && msg.data) {
      const prevViewRefresh = state.snap?.eq?.preset !== msg.data.eq?.preset || state.snap?.auth?.state !== msg.data.auth?.state || state.snap?.quality !== msg.data.quality;
      state.snap = msg.data;
      updateDock();
      if (prevViewRefresh && (state.view === 'eq' || state.view === 'settings')) {
        renderCurrentView();
      }
      if (state.view === 'favorites' || state.view === 'search' || state.view === 'playlist-detail') {
        // Keep active playing highlight updated without clobbering scroll
        document.querySelectorAll('.track-row').forEach((row) => {
          const playing = state.snap.currentTrack && row.querySelector('.track-name')?.textContent === state.snap.currentTrack.title;
          row.classList.toggle('playing', Boolean(playing));
        });
      }
    } else if (msg.type === 'tick') {
      if (state.snap) {
        state.snap.position = msg.position;
        state.snap.duration = msg.duration || state.snap.duration;
        state.snap.playing = msg.playing;
      }
      state.spectrum = msg.spectrum || state.spectrum;
      updateProgressUI(msg.position, msg.duration || state.snap?.duration || 0);
      drawSpectrum($('#stageSpectrumCanvas'), $('#dockMiniSpec'), state.spectrum, msg.playing);
      if (state.snap?.miniMode && !state.isPetWindow) {
        drawSpectrum(null, $('#miniSpecCanvas'), state.spectrum, msg.playing);
        updateMiniLyric(state.snap.lyrics || [], msg.position || 0, state.snap.lyricOffset || 0, state.snap.currentTrack);
      }
      if (state.isPetWindow && state.snap) {
        state.djPet?.setPlayback(msg.playing);
        state.djPet?.pushSpectrum(state.spectrum);
        const petPlayBtn = $('#petPlayBtn');
        if (petPlayBtn) petPlayBtn.textContent = msg.playing ? '❚❚' : '▶';
      }
      if (state.stageOpen && state.snap) {
        updateLyricsProgress($('#lyricsScroll'), state.snap.lyrics || [], msg.position || 0, state.snap.lyricOffset || 0);
      }
      if (state.reactor3d) {
        state.reactor3d.pushSpectrum(state.spectrum);
        state.reactor3d.setPlayback(msg.playing, msg.position || 0);
      }
      $('#reactorStatusText').textContent = msg.playing ? '实时声场 · 播放中' : '待机 · 演示预览';
      $('#reactorStatusPill').classList.toggle('playing', Boolean(msg.playing));
    } else if (msg.type === 'pet_cursor' && msg.data && state.isPetWindow) {
      state.djPet?.setRemoteCursor(msg.data.inRange, msg.data.nx, msg.data.ny);
    } else if (msg.type === 'pet_drag' && msg.data && state.isPetWindow) {
      state.djPet?.setDragState(msg.data.dragging, msg.data.vx, msg.data.vy);
    }
  });
}

init().catch((err) => toast(err.message));
