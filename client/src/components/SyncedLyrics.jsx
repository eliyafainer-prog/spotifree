import React, { useEffect, useRef, useState, useMemo } from 'react';
import { usePlaybackTime } from '../hooks/useAudioPlayer';
import {
  X,
  Mic2,
  Sparkles,
  Music,
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Shuffle,
  Heart,
  Loader2
} from 'lucide-react';

export function SyncedLyrics({
  lyricsData,
  subscribeCurrentTime,
  getCurrentTime,
  duration = 0,
  isPlaying = false,
  isLoading = false,
  onSeek,
  onTogglePlay,
  onNext,
  onPrev,
  isShuffle = false,
  shuffleMode = 'off',
  onToggleShuffle,
  isLiked = false,
  onToggleLike,
  onClose,
  currentTrack
}) {
  const currentTime = usePlaybackTime(subscribeCurrentTime, getCurrentTime);
  const activeLineRef = useRef(null);
  const containerRef = useRef(null);
  const [userScrolled, setUserScrolled] = useState(false);
  const scrollTimeoutRef = useRef(null);
  const isAutoScrollingRef = useRef(false);

  const { synced = [], plain = [], hasSynced = false } = lyricsData || {};

  // Only use truly synced LRC timestamps; never generate fake linear timings that desync from the vocals
  const effectiveSynced = useMemo(() => {
    if (hasSynced && Array.isArray(synced) && synced.length > 0) {
      return synced;
    }
    return [];
  }, [hasSynced, synced]);

  const isSyncedActive = effectiveSynced.length > 0;
  const hasPlainLyrics = !isSyncedActive && Array.isArray(plain) && plain.filter(l => l && l.trim().length > 0).length > 0;

  // Find index of currently active line based on playback time
  let activeIndex = -1;
  if (isSyncedActive) {
    for (let i = 0; i < effectiveSynced.length; i++) {
      if (currentTime >= effectiveSynced[i].time) {
        activeIndex = i;
      } else {
        break;
      }
    }
  }

  // Smoothly auto-scroll container without scrolling the entire document or triggering scroll fighting
  useEffect(() => {
    if (userScrolled || activeIndex < 0 || !containerRef.current || !activeLineRef.current) return;

    const container = containerRef.current;
    const activeEl = activeLineRef.current;

    const containerRect = container.getBoundingClientRect();
    const activeRect = activeEl.getBoundingClientRect();
    const targetScrollTop = container.scrollTop + (activeRect.top - containerRect.top) - (containerRect.height / 2) + (activeRect.height / 2);

    isAutoScrollingRef.current = true;
    container.scrollTo({
      top: Math.max(0, targetScrollTop),
      behavior: 'smooth'
    });

    const resetTimer = setTimeout(() => {
      isAutoScrollingRef.current = false;
    }, 450);

    return () => clearTimeout(resetTimer);
  }, [activeIndex, userScrolled]);

  // Handle manual user scrolling: ignore programmatic scrolls to avoid jitter loops
  const handleScroll = () => {
    if (isAutoScrollingRef.current) return;
    setUserScrolled(true);
    if (scrollTimeoutRef.current) clearTimeout(scrollTimeoutRef.current);
    scrollTimeoutRef.current = setTimeout(() => {
      setUserScrolled(false);
    }, 3500);
  };

  // Close on Escape key press
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const formatTime = (secs) => {
    if (!secs || isNaN(secs)) return '0:00';
    const m = Math.floor(secs / 60);
    const s = Math.floor(secs % 60);
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  };

  const progressPercent = duration > 0 ? Math.min(100, Math.max(0, (currentTime / duration) * 100)) : 0;

  return (
    <div className="fixed inset-0 z-50 bg-black flex flex-col overflow-hidden select-none animate-fadeIn">
      {/* Dynamic Ambient Background Canvas derived from album artwork */}
      {currentTrack?.thumbnail && (
        <div className="absolute inset-0 overflow-hidden pointer-events-none">
          <img
            src={currentTrack.thumbnail}
            alt=""
            className="w-full h-full object-cover blur-[75px] opacity-45 scale-125 saturate-150 transform-gpu transition-all duration-1000"
          />
          <div className="absolute inset-0 bg-gradient-to-b from-black/40 via-black/60 to-black/85" />
        </div>
      )}

      {/* Top Header Bar */}
      <div className="relative z-10 flex items-center justify-between p-4 md:px-8 border-b border-white/10 backdrop-blur-md bg-black/40">
        <div className="flex items-center gap-3.5 min-w-0">
          <div className="w-12 h-12 rounded-xl bg-spotify-elevated overflow-hidden shadow-lg flex-shrink-0 relative border border-white/10">
            {currentTrack?.thumbnail ? (
              <img src={currentTrack.thumbnail} alt="" className="w-full h-full object-cover" />
            ) : (
              <div className="w-full h-full flex items-center justify-center text-spotify-subtext">
                <Music className="w-5 h-5" />
              </div>
            )}
          </div>

          <div className="flex flex-col min-w-0 text-right">
            <h2 className="font-black text-base md:text-xl text-white truncate max-w-xs md:max-w-md tracking-tight">
              {currentTrack?.title}
            </h2>
            <div className="flex items-center gap-2 mt-0.5">
              <span className="text-xs md:text-sm text-spotify-subtext truncate max-w-xs">
                {currentTrack?.artist}
              </span>
              {isSyncedActive ? (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-spotify-green/20 text-spotify-green border border-spotify-green/30 shadow-sm">
                  <Sparkles className="w-3 h-3 animate-pulse" />
                  מסונכרן לקצב
                </span>
              ) : hasPlainLyrics ? (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-white/10 text-white/70 border border-white/15">
                  מילים מלאות
                </span>
              ) : null}
            </div>
          </div>
        </div>

        <button
          onClick={onClose}
          title="סגור חלון מילים (Esc)"
          className="w-10 h-10 rounded-full bg-white/10 hover:bg-white/20 text-white/80 hover:text-white flex items-center justify-center transition-all hover:scale-105 active:scale-95 shadow-md"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      {/* Lyrics Scrollable Container */}
      <div
        ref={containerRef}
        onScroll={handleScroll}
        className="relative z-10 flex-1 overflow-y-auto max-w-3xl w-full mx-auto py-12 px-6 md:px-12 flex flex-col gap-6 md:gap-7 text-right [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden"
        dir="auto"
      >
        {isSyncedActive ? (
          effectiveSynced.map((line, idx) => {
            const isActive = idx === activeIndex;
            const isPast = idx < activeIndex;

            return (
              <div
                key={`${line.time}_${idx}`}
                ref={isActive ? activeLineRef : null}
                onClick={() => onSeek && onSeek(line.time)}
                className={`cursor-pointer transition-all duration-300 py-1.5 px-2 rounded-lg origin-right select-none ${
                  isActive
                    ? 'text-white font-black text-2xl sm:text-3xl md:text-4xl lg:text-5xl scale-[1.03] drop-shadow-[0_0_25px_rgba(255,255,255,0.45)]'
                    : isPast
                    ? 'text-white/40 hover:text-white/80 font-bold text-lg sm:text-xl md:text-2xl hover:scale-[1.01]'
                    : 'text-white/25 hover:text-white/70 font-bold text-lg sm:text-xl md:text-2xl hover:scale-[1.01]'
                }`}
              >
                <span className="inline-block leading-relaxed tracking-tight">
                  {line.text}
                </span>
              </div>
            );
          })
        ) : hasPlainLyrics ? (
          // Plain Lyrics Mode (Authentic Spotify: clean, readable static text with no fake timing)
          <div className="flex flex-col gap-4 py-4 text-white/90">
            {plain
              .filter(l => l && l.trim().length > 0)
              .map((line, idx) => (
                <p
                  key={idx}
                  className="font-bold text-lg sm:text-xl md:text-2xl leading-relaxed text-white/80 hover:text-white transition-colors"
                >
                  {line}
                </p>
              ))}
          </div>
        ) : (
          // Empty State
          <div className="flex flex-col items-center justify-center gap-4 my-auto text-spotify-subtext py-16 text-center">
            <div className="w-16 h-16 rounded-full bg-white/5 flex items-center justify-center text-spotify-subtext/60">
              <Mic2 className="w-8 h-8" />
            </div>
            <p className="text-xl font-black text-white/90">לא נמצאו מילים לשיר זה במאגר</p>
            <p className="text-sm text-spotify-subtext max-w-xs">
              המערכת סורקת מאגרי מילים רשמיים. נסה שיר אחר או חפש מחדש.
            </p>
          </div>
        )}
      </div>

      {/* Integrated Full Music Player Bottom Controls */}
      <div className="relative z-10 p-4 md:px-8 bg-black/60 backdrop-blur-xl border-t border-white/10 flex flex-col gap-3">
        {/* Progress Bar & Timestamps */}
        <div className="flex items-center gap-3 w-full max-w-2xl mx-auto text-xs font-medium text-spotify-subtext" dir="ltr">
          <span className="w-10 text-left font-mono">{formatTime(currentTime)}</span>
          <div className="flex-1 relative flex items-center group h-4">
            <div className="w-full h-1 bg-white/20 rounded-full overflow-hidden group-hover:h-1.5 transition-all">
              <div
                className="w-full h-full bg-spotify-green group-hover:bg-spotify-green-hover will-change-transform origin-left"
                style={{ transform: `scaleX(${progressPercent / 100})` }}
              />
            </div>
            <input
              type="range"
              min="0"
              max={duration || 100}
              value={currentTime}
              onChange={(e) => onSeek && onSeek(parseFloat(e.target.value))}
              className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
            />
          </div>
          <span className="w-10 text-right font-mono">{formatTime(duration)}</span>
        </div>

        {/* Buttons Bar */}
        <div className="flex items-center justify-between max-w-2xl w-full mx-auto">
          {/* Like Button */}
          <button
            onClick={() => onToggleLike && currentTrack && onToggleLike(currentTrack)}
            title={isLiked ? 'הסר משירים שאהבתי' : 'שמור בשירים שאהבתי'}
            className={`p-2 transition-transform hover:scale-110 active:scale-95 ${
              isLiked ? 'text-spotify-green' : 'text-spotify-subtext hover:text-white'
            }`}
          >
            <Heart className={`w-5 h-5 ${isLiked ? 'fill-spotify-green' : ''}`} />
          </button>

          {/* Main Controls (Prev, Play, Next) */}
          <div className="flex items-center gap-4">
            <button
              onClick={onPrev}
              title="שיר קודם"
              className="p-2 text-spotify-subtext hover:text-white transition-all hover:scale-110 active:scale-95"
            >
              <SkipBack className="w-6 h-6 fill-current" />
            </button>

            <button
              onClick={onTogglePlay}
              title={isPlaying ? 'השהה' : 'נגן'}
              className="w-12 h-12 rounded-full bg-white text-black flex items-center justify-center hover:scale-105 active:scale-95 transition-all shadow-xl"
            >
              {isLoading ? (
                <Loader2 className="w-5 h-5 animate-spin text-black" />
              ) : isPlaying ? (
                <Pause className="w-5 h-5 fill-current" />
              ) : (
                <Play className="w-5 h-5 fill-current translate-x-0.5" />
              )}
            </button>

            <button
              onClick={onNext}
              title="שיר הבא"
              className="p-2 text-spotify-subtext hover:text-white transition-all hover:scale-110 active:scale-95"
            >
              <SkipForward className="w-6 h-6 fill-current" />
            </button>
          </div>

          {/* Shuffle Button */}
          <button
            onClick={onToggleShuffle}
            title={shuffleMode === 'smart' ? 'ערבוב חכם ✨' : shuffleMode === 'standard' || isShuffle ? 'ערבוב רגיל 🔀' : 'ערבוב כבוי'}
            className={`p-2 transition-transform hover:scale-110 active:scale-95 ${
              shuffleMode !== 'off' || isShuffle ? 'text-spotify-green' : 'text-spotify-subtext hover:text-white'
            }`}
          >
            <div className="relative inline-flex items-center justify-center">
              <Shuffle className="w-5 h-5" />
              {shuffleMode === 'smart' && (
                <Sparkles className="w-2.5 h-2.5 text-emerald-300 absolute -top-1 -right-1.5 animate-pulse" />
              )}
            </div>
          </button>
        </div>
      </div>
    </div>
  );
}
