/**
 * Authentic Spotify Floating Mini-Player powered by Document Picture-in-Picture API.
 * Stays always-on-top while switching tabs, minimizing the browser, or working in other apps,
 * keeping playback controls + cover art + live progress accessible at all times.
 */

let pipWindowRef = null;
let pipUnsubscribeTime = null;

export function isMiniPlayerSupported() {
  return typeof window !== 'undefined' && 'documentPictureInPicture' in window;
}

export function isMiniPlayerOpen() {
  return Boolean(pipWindowRef && !pipWindowRef.closed);
}

export function closeMiniPlayer() {
  if (pipUnsubscribeTime) {
    try { pipUnsubscribeTime(); } catch (e) {}
    pipUnsubscribeTime = null;
  }
  if (pipWindowRef && !pipWindowRef.closed) {
    try { pipWindowRef.close(); } catch (e) {}
  }
  pipWindowRef = null;
}

export function syncMiniPlayerState({ currentTrack, isPlaying, duration, getCurrentTime }) {
  const win = pipWindowRef;
  if (!win || win.closed || !currentTrack) return;
  const doc = win.document;

  const titleEl = doc.getElementById('sp-pip-title');
  const artistEl = doc.getElementById('sp-pip-artist');
  const imgEl = doc.getElementById('sp-pip-art');
  const bgEl = doc.getElementById('sp-pip-bg');
  const playIcon = doc.getElementById('sp-pip-play-icon');
  const barEl = doc.getElementById('sp-pip-bar');

  if (titleEl) titleEl.textContent = currentTrack.title || 'SpotiFree';
  if (artistEl) artistEl.textContent = currentTrack.artist || '';
  if (imgEl && currentTrack.thumbnail && imgEl.src !== currentTrack.thumbnail) {
    imgEl.src = currentTrack.thumbnail;
  }
  if (bgEl && currentTrack.thumbnail) {
    bgEl.style.backgroundImage = `url("${currentTrack.thumbnail}")`;
  }
  if (playIcon) {
    playIcon.innerHTML = isPlaying
      ? '<rect x="6" y="4" width="4" height="16" rx="1"></rect><rect x="14" y="4" width="4" height="16" rx="1"></rect>'
      : '<polygon points="6,4 20,12 6,20"></polygon>';
  }
  if (barEl && typeof getCurrentTime === 'function' && duration > 0) {
    const pct = Math.min(1, Math.max(0, getCurrentTime() / duration));
    barEl.style.transform = `scaleX(${pct})`;
  }
}

export async function toggleMiniPlayer({
  currentTrack,
  isPlaying,
  duration,
  getCurrentTime,
  subscribeCurrentTime,
  onTogglePlay,
  onNext,
  onPrev
}) {
  if (!currentTrack) return { ok: false, reason: 'no_track' };

  if (isMiniPlayerOpen()) {
    closeMiniPlayer();
    return { ok: true, state: 'closed' };
  }

  if (!isMiniPlayerSupported()) {
    return { ok: false, reason: 'unsupported' };
  }

  try {
    const pipWin = await window.documentPictureInPicture.requestWindow({
      width: 340,
      height: 146
    });
    pipWindowRef = pipWin;

    const doc = pipWin.document;
    doc.title = `${currentTrack.title || 'SpotiFree'} — SpotiFree`;
    doc.documentElement.dir = 'rtl';
    doc.documentElement.lang = 'he';

    const style = doc.createElement('style');
    style.textContent = `
      * { box-sizing: border-box; margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
      body { background: #121212; color: #fff; overflow: hidden; user-select: none; height: 100vh; display: flex; flex-direction: column; justify-content: space-between; position: relative; }
      #sp-pip-bg { position: absolute; inset: 0; background-size: cover; background-position: center; filter: blur(28px) saturate(1.4); opacity: 0.35; transform: scale(1.25); pointer-events: none; }
      .scrim { position: absolute; inset: 0; background: linear-gradient(180deg, rgba(18,18,18,0.45), rgba(0,0,0,0.92)); pointer-events: none; }
      .content { position: relative; z-index: 2; display: flex; align-items: center; gap: 12px; padding: 14px 14px 8px; }
      #sp-pip-art { width: 64px; height: 64px; border-radius: 6px; object-fit: cover; background: #282828; flex-shrink: 0; box-shadow: 0 8px 20px rgba(0,0,0,0.65); }
      .meta { flex: 1; min-width: 0; text-align: right; }
      #sp-pip-title { font-size: 14px; font-weight: 800; color: #fff; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      #sp-pip-artist { font-size: 12px; color: #b3b3b3; margin-top: 3px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .badge { display: inline-flex; align-items: center; gap: 5px; margin-top: 6px; font-size: 10px; font-weight: 700; color: #1ed760; }
      .dot { width: 6px; height: 6px; border-radius: 999px; background: #1ed760; }
      .controls { position: relative; z-index: 2; display: flex; align-items: center; justify-content: center; gap: 18px; padding: 0 14px 10px; direction: ltr; }
      button { border: none; background: transparent; color: #b3b3b3; cursor: pointer; display: flex; align-items: center; justify-content: center; transition: transform 0.12s, color 0.12s; }
      button:hover { color: #fff; transform: scale(1.08); }
      #sp-pip-play { width: 36px; height: 36px; border-radius: 999px; background: #1ed760; color: #000; box-shadow: 0 4px 12px rgba(30,215,96,0.35); }
      #sp-pip-play:hover { background: #3be477; color: #000; }
      .progress-wrap { position: relative; z-index: 2; width: 100%; height: 3px; background: rgba(255,255,255,0.18); direction: ltr; }
      #sp-pip-bar { width: 100%; height: 100%; background: #1ed760; transform-origin: left; transform: scaleX(0); will-change: transform; }
    `;
    doc.head.appendChild(style);

    doc.body.innerHTML = `
      <div id="sp-pip-bg"></div>
      <div class="scrim"></div>
      <div class="content">
        <img id="sp-pip-art" alt="" />
        <div class="meta">
          <div id="sp-pip-title"></div>
          <div id="sp-pip-artist"></div>
          <div class="badge"><span class="dot"></span><span>מתנגן ברקע</span></div>
        </div>
      </div>
      <div class="controls">
        <button id="sp-pip-prev" title="הקודם">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M6 6h2v12H6zm3.5 6l8.5 6V6z"/></svg>
        </button>
        <button id="sp-pip-play" title="נגן / השהה">
          <svg id="sp-pip-play-icon" width="18" height="18" viewBox="0 0 24 24" fill="currentColor"></svg>
        </button>
        <button id="sp-pip-next" title="הבא">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M16 6h2v12h-2zM6 18l8.5-6L6 6z"/></svg>
        </button>
      </div>
      <div class="progress-wrap"><div id="sp-pip-bar"></div></div>
    `;

    doc.getElementById('sp-pip-play')?.addEventListener('click', () => onTogglePlay?.());
    doc.getElementById('sp-pip-next')?.addEventListener('click', () => onNext?.());
    doc.getElementById('sp-pip-prev')?.addEventListener('click', () => onPrev?.());

    syncMiniPlayerState({ currentTrack, isPlaying, duration, getCurrentTime });

    if (typeof subscribeCurrentTime === 'function') {
      pipUnsubscribeTime = subscribeCurrentTime(() => {
        if (!pipWindowRef || pipWindowRef.closed) return;
        const barEl = pipWindowRef.document.getElementById('sp-pip-bar');
        if (barEl && duration > 0) {
          const pct = Math.min(1, Math.max(0, (getCurrentTime?.() || 0) / duration));
          barEl.style.transform = `scaleX(${pct})`;
        }
      });
    }

    pipWin.addEventListener('pagehide', () => {
      if (pipUnsubscribeTime) {
        try { pipUnsubscribeTime(); } catch (e) {}
        pipUnsubscribeTime = null;
      }
      pipWindowRef = null;
    });

    return { ok: true, state: 'opened' };
  } catch (e) {
    return { ok: false, reason: e?.message || 'error' };
  }
}
