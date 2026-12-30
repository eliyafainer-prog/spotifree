import { useEffect, useRef } from 'react';
import { updateNativePlayback, registerNativeMediaListener, isNativeApp } from '../services/nativeAudio';

/**
 * Custom hook to bind HTML5 Audio to native MediaSession API
 * Supports headphone buttons (single click, double click, triple click),
 * lock-screen controls, smartwatch sync, and native Android Foreground Service.
 * Uses subscribeCurrentTime/getCurrentTime so 4Hz playback ticks never trigger React re-renders.
 */
export function useMediaSession({
  currentTrack,
  isPlaying,
  duration,
  getCurrentTime,
  subscribeCurrentTime,
  onPlay,
  onPause,
  onNext,
  onPrev,
  onSeek
}) {
  // Keep handlers in a ref so action handlers are bound once and never dropped or missed
  const handlersRef = useRef({});
  handlersRef.current = {
    onPlay,
    onPause,
    onNext,
    onPrev,
    onSeek,
    getCurrentTime,
    duration,
    isPlaying
  };

  // Sync to native Android Foreground Service & Notification
  useEffect(() => {
    if (!currentTrack) return;
    updateNativePlayback({
      title: currentTrack.title || 'Unknown Title',
      artist: currentTrack.artist || 'Unknown Artist',
      thumbnail: currentTrack.thumbnail || '',
      isPlaying: Boolean(isPlaying)
    });
  }, [currentTrack, isPlaying]);

  // Register listener for native Android media button events (headphone buttons, lockscreen)
  useEffect(() => {
    if (!isNativeApp) return;

    const unregister = registerNativeMediaListener((action) => {
      if (action === 'play') {
        handlersRef.current.onPlay?.();
      } else if (action === 'pause') {
        handlersRef.current.onPause?.();
      } else if (action === 'next') {
        handlersRef.current.onNext?.();
      } else if (action === 'prev') {
        handlersRef.current.onPrev?.();
      } else if (action.startsWith('seek:')) {
        const sec = parseFloat(action.split(':')[1]);
        if (!isNaN(sec)) {
          handlersRef.current.onSeek?.(sec);
        }
      }
    });

    return () => {
      unregister();
    };
  }, []);

  // Update Web MediaSession track metadata and artwork
  useEffect(() => {
    if (!('mediaSession' in navigator) || !currentTrack) return;

    let artworkUrl = currentTrack.thumbnail || '/icons/music-icon.svg';
    try {
      artworkUrl = new URL(artworkUrl, window.location.href).href;
    } catch {
      // Fallback if URL parsing fails
    }

    navigator.mediaSession.metadata = new window.MediaMetadata({
      title: currentTrack.title || 'Unknown Title',
      artist: currentTrack.artist || 'Unknown Artist',
      album: currentTrack.album || 'SpotiFree',
      artwork: [
        { src: artworkUrl, sizes: '96x96' },
        { src: artworkUrl, sizes: '128x128' },
        { src: artworkUrl, sizes: '192x192' },
        { src: artworkUrl, sizes: '256x256' },
        { src: artworkUrl, sizes: '384x384' },
        { src: artworkUrl, sizes: '512x512' }
      ]
    });
  }, [currentTrack]);

  // Update playback state
  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
  }, [isPlaying]);

  // Sync position state on track/play/duration change + throttled every 5s or on seek jump
  useEffect(() => {
    if (!('mediaSession' in navigator) || !('setPositionState' in navigator.mediaSession)) return;
    if (typeof duration !== 'number' || duration <= 0) return;

    const pushPos = (pos) => {
      if (typeof pos !== 'number' || isNaN(pos)) return;
      try {
        navigator.mediaSession.setPositionState({
          duration: Math.max(duration, 0),
          playbackRate: isPlaying ? 1.0 : 0.0,
          position: Math.min(Math.max(pos, 0), duration)
        });
      } catch (e) {}
    };

    let lastPushWall = Date.now();
    let lastPos = getCurrentTime ? getCurrentTime() : 0;
    pushPos(lastPos);

    if (!subscribeCurrentTime) return;
    return subscribeCurrentTime(() => {
      const now = Date.now();
      const pos = getCurrentTime ? getCurrentTime() : 0;
      const elapsedSec = (now - lastPushWall) / 1000;
      const expectedPos = isPlaying ? lastPos + elapsedSec : lastPos;
      // Only sync when 5s elapsed or user seeked (>1.5s jump)
      if (elapsedSec >= 5 || Math.abs(pos - expectedPos) > 1.5) {
        lastPushWall = now;
        lastPos = pos;
        pushPos(pos);
      }
    });
  }, [currentTrack, isPlaying, duration, getCurrentTime, subscribeCurrentTime]);

  // Register action handlers ONCE - never drop connection during playback
  useEffect(() => {
    if (!('mediaSession' in navigator)) return;

    const actionHandlers = [
      ['play', () => handlersRef.current.onPlay?.()],
      ['pause', () => handlersRef.current.onPause?.()],
      ['stop', () => handlersRef.current.onPause?.()],
      ['previoustrack', () => handlersRef.current.onPrev?.()],
      ['nexttrack', () => handlersRef.current.onNext?.()],
      ['seekto', (details) => {
        if (details.seekTime !== undefined && handlersRef.current.onSeek) {
          handlersRef.current.onSeek(details.seekTime);
        }
      }],
      ['seekforward', (details) => {
        const offset = details.seekOffset || 10;
        const cur = handlersRef.current.getCurrentTime?.() || 0;
        const dur = handlersRef.current.duration || 0;
        handlersRef.current.onSeek?.(Math.min(cur + offset, dur));
      }],
      ['seekbackward', (details) => {
        const offset = details.seekOffset || 10;
        const cur = handlersRef.current.getCurrentTime?.() || 0;
        const dur = handlersRef.current.duration || 0;
        handlersRef.current.onSeek?.(Math.max(cur - offset, 0));
      }]
    ];

    for (const [action, handler] of actionHandlers) {
      try {
        navigator.mediaSession.setActionHandler(action, handler);
      } catch (e) {}
    }

    return () => {
      for (const [action] of actionHandlers) {
        try {
          navigator.mediaSession.setActionHandler(action, null);
        } catch (e) {}
      }
    };
  }, []);
}
