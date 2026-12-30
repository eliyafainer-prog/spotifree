import React, { useState, useEffect, useCallback, useRef, useMemo, Suspense, lazy, useSyncExternalStore } from 'react';
import {
  Search,
  Home,
  PlusCircle,
  Plus,
  Heart,
  Music2,
  Sparkles,
  Flame,
  Clock,
  Play,
  Pause,
  Loader2,
  ArrowDownCircle,
  Server,
  BarChart3,
  Pin,
  X,
  LayoutGrid,
  List,
  Check,
  FolderSearch,
  Bell,
  Users,
  ListPlus,
  ChevronLeft,
  ChevronRight,
  Mic2,
  Headphones,
  Radio,
  Disc3,
  Zap,
  Moon,
  Sun,
  Star,
  Film,
  TrendingUp
} from 'lucide-react';

import { useAudioPlayer } from './hooks/useAudioPlayer';
import { useMediaSession } from './hooks/useMediaSession';
import { searchTracks, getCachedSearchSync, prefetchSearch, getSearchSuggestions, getTrendingTracks, getHomeCatalog, getCachedHomeCatalogSync, isHomeCatalogCacheFresh, getLyrics, downloadTrackAudioBlob, prefetchNextTracks, resolveTrack } from './services/api';
import {
  getLikedSongs,
  toggleLikeSong,
  getPlaylists,
  savePlaylist,
  deletePlaylist,
  getRecentTracks,
  updateTrackInPlaylists,
  addTrackToPlaylist,
  removeTrackFromPlaylist,
  createCustomPlaylist,
  reorderPlaylistTracks,
  reorderLikedSongs,
  renamePlaylist,
  isSameTrack
} from './services/storage';
import { recordTrackPlay, recordListeningSeconds } from './services/analytics';
import {
  saveTrackOffline,
  getAllOfflineTracks,
  getOfflineTrack,
  saveOfflineTrackLyrics,
  buildDownloadedIdSet,
  isTrackInIdSet,
  getTrackNormKey
} from './services/offlineStorage';

import { Sidebar, PlaylistThumb } from './components/Sidebar';
import { MobileNav } from './components/MobileNav';
import { PlayerBar } from './components/PlayerBar';
import { TrackRow } from './components/TrackRow';
import { isNativeApp } from './services/nativeAudio';
import { toggleMiniPlayer, syncMiniPlayerState } from './services/miniPlayerPip';

// Code-split heavy secondary views & modals so initial Home/Search JS bundle stays tiny & instant
const FullscreenPlayer = lazy(() => import('./components/FullscreenPlayer').then(m => ({ default: m.FullscreenPlayer })));
const SyncedLyrics = lazy(() => import('./components/SyncedLyrics').then(m => ({ default: m.SyncedLyrics })));
const ImportModal = lazy(() => import('./components/ImportModal').then(m => ({ default: m.ImportModal })));
const QueueModal = lazy(() => import('./components/QueueModal').then(m => ({ default: m.QueueModal })));
const AddToPlaylistModal = lazy(() => import('./components/AddToPlaylistModal').then(m => ({ default: m.AddToPlaylistModal })));
const PlaylistView = lazy(() => import('./components/PlaylistView').then(m => ({ default: m.PlaylistView })));
const AnalyticsView = lazy(() => import('./components/AnalyticsView').then(m => ({ default: m.AnalyticsView })));
const OfflineView = lazy(() => import('./components/OfflineView').then(m => ({ default: m.OfflineView })));
const ServerSettingsModal = lazy(() => import('./components/ServerSettingsModal').then(m => ({ default: m.ServerSettingsModal })));

const ViewFallback = () => (
  <div className="flex items-center justify-center py-24 text-[#b3b3b3]">
    <Loader2 className="w-7 h-7 animate-spin text-spotify-green" />
  </div>
);

/**
 * Isolated leaf subscriber for the Desktop Now Playing Lyrics Preview Card.
 * Subscribes ONLY to the active lyric index — re-renders ~once every 3-5s instead of 4x/sec!
 */
const LyricsPreviewCard = React.memo(function LyricsPreviewCard({
  lyricsData,
  subscribeCurrentTime,
  getCurrentTime,
  trackTitle,
  onOpenLyrics
}) {
  const getActiveIndex = useCallback(() => {
    if (!lyricsData?.hasSynced || !Array.isArray(lyricsData.synced) || lyricsData.synced.length === 0) return -2;
    const t = getCurrentTime ? getCurrentTime() : 0;
    let idx = -1;
    for (let i = 0; i < lyricsData.synced.length; i++) {
      if (t >= lyricsData.synced[i].time) idx = i;
      else break;
    }
    return idx;
  }, [lyricsData, getCurrentTime]);

  const activeIdx = useSyncExternalStore(subscribeCurrentTime, getActiveIndex, getActiveIndex);

  const lines = useMemo(() => {
    if (lyricsData?.hasSynced && Array.isArray(lyricsData.synced) && lyricsData.synced.length > 0) {
      if (activeIdx < 0) {
        return lyricsData.synced.slice(0, 4).map((l) => ({ text: l.text, isCurrent: false }));
      }
      const start = Math.max(0, activeIdx - 1);
      return lyricsData.synced.slice(start, start + 4).map((l, i) => ({
        text: l.text,
        isCurrent: start + i === activeIdx
      }));
    }
    if (lyricsData?.plain?.length > 0) {
      return lyricsData.plain.slice(0, 4).map((t) => ({ text: t, isCurrent: false }));
    }
    return null;
  }, [lyricsData, activeIdx]);

  return (
    <div
      onClick={onOpenLyrics}
      className="w-full rounded-xl bg-gradient-to-b from-[#6b1169] to-[#4a0c48] p-4 flex flex-col gap-2.5 cursor-pointer hover:brightness-110 transition-all shadow-lg"
    >
      <span className="text-xs font-bold text-white/90 text-right">
        תצוגה מקדימה של מילות השיר
      </span>
      {lines && lines.length > 0 ? (
        <div className="flex flex-col gap-1.5 text-right py-1">
          {lines.map((line, i) => (
            <p
              key={`${line.text}_${i}`}
              className={`font-extrabold leading-snug transition-colors ${
                line.isCurrent ? 'text-white text-lg' : 'text-white/50 text-base'
              }`}
            >
              {line.text}
            </p>
          ))}
        </div>
      ) : (
        <div className="flex flex-col gap-1.5 text-right py-2">
          <p className="text-white font-extrabold text-base">{trackTitle}</p>
          <p className="text-white/65 font-bold text-sm">לחץ לצפייה במילות השיר המלאות</p>
        </div>
      )}
    </div>
  );
});

const BROWSE_CATEGORIES = [
  { title: 'להיטים ישראליים', query: 'להיטים ישראליים עומר אדם נועה קירל פאר טסי', color: 'bg-gradient-to-br from-[#e13300] to-[#9a1f00]', icon: Flame },
  { title: 'פופ עולמי', query: 'Top Pop Hits The Weeknd Dua Lipa Bruno Mars', color: 'bg-gradient-to-br from-[#7358ff] to-[#4328c9]', icon: Star },
  { title: 'ים-תיכוני ומזרחית', query: 'מזרחית ים תיכוני אייל גולן עדן בן זקן משה פרץ', color: 'bg-gradient-to-br from-[#1e40af] to-[#0f2259]', icon: Disc3 },
  { title: 'היפ-הופ וראפ ישראלי', query: 'היפ הופ ישראלי טונה רביד פלוטניק יסמין מועלם', color: 'bg-gradient-to-br from-[#b45309] to-[#6b2d03]', icon: Mic2 },
  { title: 'מסיבה ודאנס', query: 'Party Dance Hits Electronic Club', color: 'bg-gradient-to-br from-[#db2777] to-[#831843]', icon: Zap },
  { title: 'קלאסיקות פסטיגל', query: 'פסטיגל שירים רשמיים מרגי נועה קירל אליאנה תדהר', color: 'bg-gradient-to-br from-[#0284c7] to-[#075985]', icon: Sparkles },
  { title: 'אימונים וכושר', query: 'Workout Gym Motivation High Energy', color: 'bg-gradient-to-br from-[#15803d] to-[#0b4a22]', icon: TrendingUp },
  { title: 'רוק ישראלי', query: 'רוק ישראלי משינה היהודים מוניקה סקס אביב גפן', color: 'bg-gradient-to-br from-[#9333ea] to-[#581c87]', icon: Radio },
  { title: 'שירים שקטים ורגועים', query: 'שירים שקטים בעברית עידן רייכל חנן בן ארי אקוסטי', color: 'bg-gradient-to-br from-[#0f766e] to-[#083e3b]', icon: Headphones },
  { title: 'נוסטלגיה ישראלית', query: 'קלאסיקות ישראליות אריק איינשטיין שלמה ארצי כוורת', color: 'bg-gradient-to-br from-[#6d28d9] to-[#3b1578]', icon: Disc3 },
  { title: 'להיטי שנות ה-2000', query: 'Throwback 2000s Pop R&B Classics', color: 'bg-gradient-to-br from-[#6b21a8] to-[#3b0764]', icon: Clock },
  { title: 'ויראלי וטיקטוק', query: 'Viral Trending Songs 2026', color: 'bg-gradient-to-br from-[#e11d48] to-[#881337]', icon: Flame },
  { title: 'היפ-הופ וראפ עולמי', query: 'Hip Hop Rap Drake Travis Scott Kendrick Lamar', color: 'bg-gradient-to-br from-[#c2410c] to-[#7c2d12]', icon: Mic2 },
  { title: 'רוק קלאסי ואגדות', query: 'Classic Rock Queen Nirvana Oasis', color: 'bg-gradient-to-br from-[#b91c1c] to-[#631010]', icon: Zap },
  { title: 'לטיני ורגאטון', query: 'Reggaeton Latin Bad Bunny Karol G', color: 'bg-gradient-to-br from-[#be185d] to-[#701a45]', icon: Sun },
  { title: 'אלקטרוני וטכנו', query: 'Electronic House Techno Calvin Harris Fred again', color: 'bg-gradient-to-br from-[#047857] to-[#064e3b]', icon: Radio },
  { title: 'R&B וסול', query: 'R&B Soul SZA Frank Ocean Rihanna', color: 'bg-gradient-to-br from-[#2563eb] to-[#1e3a8a]', icon: Headphones },
  { title: 'מזרחית של פעם', query: 'מזרחית נוסטלגיה זוהר ארגוב חיים משה שרית חדד', color: 'bg-gradient-to-br from-[#475569] to-[#1e293b]', icon: Star },
  { title: 'נסיעות לילה', query: 'Night Drive Synthwave Chill Pop', color: 'bg-gradient-to-br from-[#312e81] to-[#111827]', icon: Moon },
  { title: 'קיץ וחוף הים', query: 'Summer Beach Vibes פופ קיץ ישראלי', color: 'bg-gradient-to-br from-[#d97706] to-[#92400e]', icon: Sun }
];

export default function App() {
  const player = useAudioPlayer();

  useEffect(() => {
    if (!isNativeApp) return;
    const startService = async () => {
      try {
        const { ForegroundService } = await import('@capawesome-team/capacitor-android-foreground-service');
        await ForegroundService.startForegroundService({
          id: 1,
          title: 'SpotiFree',
          body: 'Playing music in background',
          smallIcon: 'ic_stat_name'
        });
      } catch (err) {}
    };
    startService();
  }, []);

  // Navigation & Views
  const [currentView, setCurrentView] = useState('home'); // 'home' | 'search' | 'library' | 'liked' | 'playlist' | 'offline' | 'analytics'
  const [homeFilter, setHomeFilter] = useState('all'); // 'all' | 'music' | 'playlists'
  const [libraryLayout, setLibraryLayout] = useState('list');
  const [selectedPlaylistId, setSelectedPlaylistId] = useState(null);
  const [showNowPlayingPanel, setShowNowPlayingPanel] = useState(true);
  const [mobileProfileMenuOpen, setMobileProfileMenuOpen] = useState(false);
  const [homeAmbientHue, setHomeAmbientHue] = useState('from-[#3b2667]/65 via-[#1e1535]/30');
  const desktopSearchInputRef = useRef(null);

  // Sync floating Spotify Mini-Player (Document PiP) whenever track/play state changes
  useEffect(() => {
    syncMiniPlayerState({
      currentTrack: player.currentTrack,
      isPlaying: player.isPlaying,
      duration: player.duration,
      getCurrentTime: player.getCurrentTime
    });
  }, [player.currentTrack, player.isPlaying, player.duration, player.getCurrentTime]);

  // Desktop History Navigation
  const [navHistory, setNavHistory] = useState([{ view: 'home', playlistId: null }]);
  const [navIndex, setNavIndex] = useState(0);
  const isNavigatingHistoryRef = useRef(false);

  useEffect(() => {
    if (isNavigatingHistoryRef.current) {
      isNavigatingHistoryRef.current = false;
      return;
    }
    setNavHistory(prev => {
      const currentEntry = prev[navIndex];
      if (currentEntry && currentEntry.view === currentView && currentEntry.playlistId === selectedPlaylistId) {
        return prev;
      }
      const next = prev.slice(0, navIndex + 1);
      return [...next, { view: currentView, playlistId: selectedPlaylistId }];
    });
    setNavIndex(prev => prev + 1);
  }, [currentView, selectedPlaylistId]);

  const goBack = useCallback(() => {
    if (navIndex > 0) {
      const target = navHistory[navIndex - 1];
      if (target) {
        isNavigatingHistoryRef.current = true;
        setNavIndex(prev => prev - 1);
        setCurrentView(target.view);
        setSelectedPlaylistId(target.playlistId);
      }
    }
  }, [navIndex, navHistory]);

  const goForward = useCallback(() => {
    if (navIndex < navHistory.length - 1) {
      const target = navHistory[navIndex + 1];
      if (target) {
        isNavigatingHistoryRef.current = true;
        setNavIndex(prev => prev + 1);
        setCurrentView(target.view);
        setSelectedPlaylistId(target.playlistId);
      }
    }
  }, [navIndex, navHistory]);

  const getSpotifyGreeting = () => {
    const hour = new Date().getHours();
    if (hour >= 5 && hour < 12) return 'בוקר טוב';
    if (hour >= 12 && hour < 17) return 'צהריים טובים';
    if (hour >= 17 && hour < 22) return 'ערב טוב';
    return 'לילה טוב';
  };

  // Library & Storage state
  const [likedSongs, setLikedSongs] = useState(() => getLikedSongs());
  const [playlists, setPlaylists] = useState(() => getPlaylists());
  const [recentTracks, setRecentTracks] = useState(() => getRecentTracks());

  // Search state + instant autocomplete + keyboard navigation
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [searchSuggestions, setSearchSuggestions] = useState([]);
  const [isSuggestOpen, setIsSuggestOpen] = useState(false);
  const [highlightedSuggestIdx, setHighlightedSuggestIdx] = useState(-1);
  const [isSearching, setIsSearching] = useState(false);
  const [activeSearchFilter, setActiveSearchFilter] = useState('all'); // 'all' | 'studio' | 'videos'
  const searchBoxRef = useRef(null);
  const lastCompletedQueryRef = useRef('');

  // O(1) Liked Songs lookup Set (eliminates O(N*M) scans across 100+ rows 4x/sec!)
  const likedTrackKeys = useMemo(() => {
    const set = new Set();
    for (const s of likedSongs) {
      if (!s) continue;
      if (s.id) set.add(String(s.id));
      if (s.streamableId) set.add(String(s.streamableId));
      if (s.originalId) set.add(String(s.originalId));
      if (s.title && s.artist) {
        set.add(`${s.title.trim().toLowerCase()}:::${s.artist.trim().toLowerCase()}`);
      }
    }
    return set;
  }, [likedSongs]);

  const isTrackLiked = useCallback((track) => {
    if (!track) return false;
    if (track.id && likedTrackKeys.has(String(track.id))) return true;
    if (track.streamableId && likedTrackKeys.has(String(track.streamableId))) return true;
    if (track.originalId && likedTrackKeys.has(String(track.originalId))) return true;
    if (track.title && track.artist) {
      return likedTrackKeys.has(`${track.title.trim().toLowerCase()}:::${track.artist.trim().toLowerCase()}`);
    }
    return false;
  }, [likedTrackKeys]);

  // Recent searches state (persisted in localStorage)
  const [recentSearches, setRecentSearches] = useState(() => {
    try {
      const saved = localStorage.getItem('spotifree_recent_searches');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const addRecentSearch = useCallback((query) => {
    const trimmed = String(query || '').trim();
    if (!trimmed || trimmed.length < 2) return;
    setRecentSearches(prev => {
      const filtered = prev.filter(q => q.toLowerCase() !== trimmed.toLowerCase());
      const updated = [trimmed, ...filtered].slice(0, 10);
      try {
        localStorage.setItem('spotifree_recent_searches', JSON.stringify(updated));
      } catch (e) {}
      return updated;
    });
  }, []);

  const removeRecentSearch = useCallback((queryToRemove, e) => {
    e?.stopPropagation();
    setRecentSearches(prev => {
      const updated = prev.filter(q => q !== queryToRemove);
      try {
        localStorage.setItem('spotifree_recent_searches', JSON.stringify(updated));
      } catch (e) {}
      return updated;
    });
  }, []);

  const clearAllRecentSearches = useCallback(() => {
    setRecentSearches([]);
    try {
      localStorage.removeItem('spotifree_recent_searches');
    } catch (e) {}
  }, []);

  // Trending tracks & multi-shelf catalog for Home view (instant 0ms hydration from localStorage cache)
  const initialCachedHome = useRef(getCachedHomeCatalogSync()).current;
  const [trendingTracks, setTrendingTracks] = useState(() => initialCachedHome?.tracks || []);
  const [catalogSections, setCatalogSections] = useState(() => initialCachedHome?.sections || []);
  const [showAllTrending, setShowAllTrending] = useState(false);
  const [isTrendingLoading, setIsTrendingLoading] = useState(() => !(initialCachedHome?.tracks?.length > 0));

  // Modals & Panels
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [isServerModalOpen, setIsServerModalOpen] = useState(false);
  const [isQueueOpen, setIsQueueOpen] = useState(false);
  const [isFullscreenPlayerOpen, setIsFullscreenPlayerOpen] = useState(false);
  const [isLyricsOpen, setIsLyricsOpen] = useState(false);
  const [lyricsData, setLyricsData] = useState({ synced: [], plain: [], hasSynced: false });
  const [trackForAddToPlaylist, setTrackForAddToPlaylist] = useState(null);
  const [toastMessage, setToastMessage] = useState(null);
  const [isNetworkOffline, setIsNetworkOffline] = useState(() => typeof navigator !== 'undefined' ? !navigator.onLine : false);
  const toastTimeoutRef = useRef(null);

  useEffect(() => {
    const handleOnline = () => setIsNetworkOffline(false);
    const handleOffline = () => setIsNetworkOffline(true);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  const showToast = useCallback((msg) => {
    setToastMessage(msg);
    if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);
    toastTimeoutRef.current = setTimeout(() => setToastMessage(null), 2800);
  }, []);

  useEffect(() => {
    if (player.playbackError) {
      showToast(player.playbackError);
      player.clearPlaybackError();
    }
  }, [player.playbackError, player.clearPlaybackError, showToast]);

  const handleToggleMiniPlayer = useCallback(async () => {
    const res = await toggleMiniPlayer({
      currentTrack: player.currentTrack,
      isPlaying: player.isPlaying,
      duration: player.duration,
      getCurrentTime: player.getCurrentTime,
      subscribeCurrentTime: player.subscribeCurrentTime,
      onTogglePlay: player.togglePlay,
      onNext: player.nextTrack,
      onPrev: player.prevTrack
    });
    if (!res.ok) {
      if (res.reason === 'unsupported') {
        showToast('המוזיקה ממשיכה לנגן ברקע גם כשעוברים טאב או ממזערים את החלון 🎵');
      }
    } else if (res.state === 'opened') {
      showToast('מיני-נגן צף נפתח — אפשר לצאת מהחלון ולהמשיך להאזין!');
    }
  }, [player.currentTrack, player.isPlaying, player.duration, player.getCurrentTime, player.subscribeCurrentTime, player.togglePlay, player.nextTrack, player.prevTrack, showToast]);

  const handleLibraryRestored = useCallback(() => {
    setPlaylists(getPlaylists());
    setLikedSongs(getLikedSongs());
  }, []);

  const handleToggleShuffle = useCallback(() => {
    const current = player.shuffleMode;
    const nextMode = current === 'off' ? 'standard' : current === 'standard' ? 'smart' : 'off';
    player.toggleShuffle();
    if (nextMode === 'standard') {
      showToast('🔀 השמעה אקראית מופעלת');
    } else if (nextMode === 'smart') {
      showToast('✨ ערבוב חכם מופעל (Smart Shuffle)');
    } else {
      showToast('➡️ השמעה אקראית כבויה');
    }
  }, [player, showToast]);

  const handlePlayShuffled = useCallback((trackList) => {
    if (!trackList || trackList.length === 0) return;
    player.playShuffled(trackList);
    showToast('🔀 השמעה אקראית מופעלת');
  }, [player, showToast]);

  // Offline Downloads state & Smart Concurrency-Limited Queue (Max 2 parallel downloads)
  const [downloadedIds, setDownloadedIds] = useState(new Set());
  const [downloadedTracksCount, setDownloadedTracksCount] = useState(0);
  const [downloadingIds, setDownloadingIds] = useState(new Set());
  const [queuedDownloadIds, setQueuedDownloadIds] = useState(new Set());
  const [activeDownloadTracks, setActiveDownloadTracks] = useState([]);
  const [downloadProgress, setDownloadProgress] = useState({});

  const downloadQueueRef = useRef([]);
  const activeWorkersRef = useRef(0);
  const downloadedIdsRef = useRef(new Set());
  const downloadingIdsRef = useRef(new Set());
  const queuedIdsRef = useRef(new Set());

  const getTrackKeys = (t) => [t?.id, t?.streamableId, t?.originalId, t?.spotifyId, t?.videoId, getTrackNormKey(t)].filter(Boolean);

  const refreshDownloads = useCallback(async () => {
    try {
      const tracks = await getAllOfflineTracks();
      const idSet = buildDownloadedIdSet(tracks);
      downloadedIdsRef.current = idSet;
      setDownloadedIds(idSet);
      setDownloadedTracksCount(tracks.length);
    } catch (e) {
      console.error(e);
    }
  }, []);

  useEffect(() => {
    refreshDownloads();
  }, [refreshDownloads]);

  const processDownloadQueue = useCallback(() => {
    const MAX_CONCURRENT = 2;

    while (activeWorkersRef.current < MAX_CONCURRENT && downloadQueueRef.current.length > 0) {
      const nextTrack = downloadQueueRef.current.shift();
      if (!nextTrack) continue;

      const initialKeys = getTrackKeys(nextTrack);
      initialKeys.forEach(k => queuedIdsRef.current.delete(k));
      setQueuedDownloadIds(new Set(queuedIdsRef.current));

      if (isTrackInIdSet(nextTrack, downloadedIdsRef.current) || isTrackInIdSet(nextTrack, downloadingIdsRef.current)) {
        continue;
      }

      activeWorkersRef.current += 1;
      initialKeys.forEach(k => downloadingIdsRef.current.add(k));
      setDownloadingIds(new Set(downloadingIdsRef.current));
      setActiveDownloadTracks(prev => [...prev.filter(x => x.id !== nextTrack.id), nextTrack]);

      const updateProgressForKeys = (keys, pct) => {
        setDownloadProgress(prev => {
          const next = { ...prev };
          keys.forEach(k => { next[k] = pct; });
          return next;
        });
      };

      updateProgressForKeys(initialKeys, 3);

      (async () => {
        let targetTrack = { ...nextTrack };
        let allKeys = [...initialKeys];

        try {
          // Download audio directly without blocking on YouTube resolution or lyrics!
          // /api/offline/download/:id natively resolves SoundCloud studio audio from title + artist in ~400ms
          const blob = await downloadTrackAudioBlob(targetTrack, (pct) => {
            updateProgressForKeys(allKeys, pct);
          });

          await saveTrackOffline(targetTrack, blob, null);

          allKeys.forEach(k => downloadedIdsRef.current.add(k));
          setDownloadedIds(new Set(downloadedIdsRef.current));
          setDownloadedTracksCount(prev => prev + 1);

          // Asynchronously enrich offline lyrics in the background without blocking the download queue
          getLyrics(targetTrack.title, targetTrack.artist, targetTrack.durationSeconds)
            .then(fetchedLyrics => {
              if (fetchedLyrics && (fetchedLyrics.hasSynced || (fetchedLyrics.plain && fetchedLyrics.plain.length > 0))) {
                saveOfflineTrackLyrics(targetTrack, fetchedLyrics).catch(() => {});
              }
            })
            .catch(() => {});

          if (downloadQueueRef.current.length === 0 && activeWorkersRef.current <= 1) {
            showToast(`✓ "${targetTrack.title}" נשמר להאזנה אופליין`);
          }
        } catch (err) {
          console.error('Download failed:', err);
          showToast(`⚠️ הורדת "${targetTrack.title}" נכשלה, נסה שוב`);
        } finally {
          allKeys.forEach(k => downloadingIdsRef.current.delete(k));
          setDownloadingIds(new Set(downloadingIdsRef.current));
          setActiveDownloadTracks(prev => prev.filter(x => x.id !== nextTrack.id && x.id !== targetTrack.id));
          setDownloadProgress(prev => {
            const next = { ...prev };
            allKeys.forEach(k => { delete next[k]; });
            return next;
          });
          activeWorkersRef.current = Math.max(0, activeWorkersRef.current - 1);
          setTimeout(() => processDownloadQueue(), 200);
        }
      })();
    }
  }, [showToast]);

  const handleDownloadTrack = useCallback((track) => {
    if (!track) return;
    if (
      isTrackInIdSet(track, downloadedIdsRef.current) ||
      isTrackInIdSet(track, downloadingIdsRef.current) ||
      isTrackInIdSet(track, queuedIdsRef.current)
    ) {
      return;
    }

    const keys = getTrackKeys(track);
    keys.forEach(k => queuedIdsRef.current.add(k));
    setQueuedDownloadIds(new Set(queuedIdsRef.current));
    downloadQueueRef.current.push(track);
    showToast(`⬇️ מוריד את "${track.title}" לאופליין...`);
    processDownloadQueue();
  }, [processDownloadQueue, showToast]);

  const handleDownloadBatch = useCallback((tracksList) => {
    if (!Array.isArray(tracksList) || tracksList.length === 0) return;
    const toQueue = tracksList.filter(
      t =>
        t &&
        !isTrackInIdSet(t, downloadedIdsRef.current) &&
        !isTrackInIdSet(t, downloadingIdsRef.current) &&
        !isTrackInIdSet(t, queuedIdsRef.current)
    );
    if (toQueue.length === 0) {
      showToast('✓ כל השירים כבר שמורים אופליין');
      return;
    }

    toQueue.forEach(t => {
      getTrackKeys(t).forEach(k => queuedIdsRef.current.add(k));
      downloadQueueRef.current.push(t);
    });
    setQueuedDownloadIds(new Set(queuedIdsRef.current));
    showToast(`⬇️ מוריד ${toQueue.length} שירים להאזנה אופליין...`);
    processDownloadQueue();
  }, [processDownloadQueue, showToast]);

  useMediaSession({
    currentTrack: player.currentTrack,
    isPlaying: player.isPlaying,
    duration: player.duration,
    getCurrentTime: player.getCurrentTime,
    subscribeCurrentTime: player.subscribeCurrentTime,
    onPlay: player.play,
    onPause: player.pause,
    onNext: player.nextTrack,
    onPrev: player.prevTrack,
    onSeek: player.seek
  });

  useEffect(() => {
    let isMounted = true;
    let retryTimer = null;

    const loadCatalog = (attempt = 1) => {
      if (!(initialCachedHome?.tracks?.length > 0)) {
        setIsTrendingLoading(true);
      }
      getHomeCatalog()
        .then(catalog => {
          if (!isMounted) return;
          const tracks = catalog.tracks || [];
          const sections = catalog.sections || [];
          if (tracks.length > 0) {
            setTrendingTracks(tracks);
            setCatalogSections(sections);
            prefetchNextTracks(tracks.slice(0, 2));
          } else if (attempt < 3) {
            retryTimer = setTimeout(() => loadCatalog(attempt + 1), 3500);
          }
        })
        .catch(err => {
          console.warn('Catalog fetch attempt', attempt, 'failed, retrying...', err);
          if (isMounted && attempt < 3) {
            retryTimer = setTimeout(() => loadCatalog(attempt + 1), 3500);
          }
        })
        .finally(() => {
          if (isMounted) setIsTrendingLoading(false);
        });
    };

    // Skip immediate network fetch if localStorage already has a fresh home catalog (<10 min old)
    if (isHomeCatalogCacheFresh()) {
      return;
    }

    loadCatalog(1);

    return () => {
      isMounted = false;
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, []);

  const activePlaylistForEffect = playlists.find(p => p.id === selectedPlaylistId);

  // Proactively prefetch and auto-enrich all playlist tracks in batches when opening a playlist
  useEffect(() => {
    const activePl = playlists.find(p => p.id === selectedPlaylistId);
    if (!activePl || !activePl.tracks || activePl.tracks.length === 0) return;

    prefetchNextTracks(activePl.tracks.slice(0, 4));

    // Only resolve legacy Spotify tracks that lack a valid 11-char YouTube ID (never spam /api/resolve on valid YT tracks!)
    const unverified = activePl.tracks.filter(
      t => !(/^[a-zA-Z0-9_-]{11}$/.test(String(t.streamableId || t.id || '')))
    );

    if (unverified.length > 0) {
      let cancelled = false;

      (async () => {
        const batchSize = 2;
        for (let i = 0; i < unverified.length; i += batchSize) {
          if (cancelled) break;
          // Pause background playlist resolution while offline downloads are actively running
          while (!cancelled && (activeWorkersRef.current > 0 || downloadQueueRef.current.length > 0)) {
            await new Promise(r => setTimeout(r, 1500));
          }
          if (cancelled) break;
          const batch = unverified.slice(i, i + batchSize);
          await Promise.all(
            batch.map(async (t) => {
              try {
                const res = await resolveTrack(t, true);
                if (res && res.streamableId) {
                  updateTrackInPlaylists({
                    ...t,
                    originalId: t.originalId || t.id,
                    streamableId: res.streamableId,
                    id: res.streamableId,
                    artist: res.artist || t.artist,
                    hasCustomArtwork: true,
                    studioResolvedV3: true,
                    studioResolvedV4: true,
                    studioResolvedV5: true,
                    studioResolvedV6: true,
                    studioResolvedV7: true,
                    thumbnail: res.thumbnail || t.thumbnail,
                    durationSeconds: (t.durationSeconds && t.durationSeconds >= 35 && t.durationSeconds <= 420)
                      ? t.durationSeconds
                      : (res.durationSeconds || t.durationSeconds)
                  });
                }
              } catch (e) {}
            })
          );
          if (!cancelled) {
            setPlaylists(getPlaylists());
          }
        }
      })();

      return () => { cancelled = true; };
    }
  }, [selectedPlaylistId, activePlaylistForEffect?.createdAt]);

  useEffect(() => {
    if (currentView === 'liked' && likedSongs.length > 0) {
      prefetchNextTracks(likedSongs.slice(0, 5));
    }
  }, [currentView, likedSongs]);

  const currentTrackKey = player.currentTrack
    ? `${player.currentTrack.title || ''}_${player.currentTrack.artist || ''}`
    : '';

  useEffect(() => {
    if (!player.currentTrack) {
      setLyricsData({ synced: [], plain: [], hasSynced: false });
      return;
    }

    let isMounted = true;
    const track = player.currentTrack;

    (async () => {
      // 1. Check if lyrics are already saved in Offline Storage (IndexedDB) for instant & offline playback
      try {
        const offlineRecord = await getOfflineTrack(track);
        if (
          offlineRecord?.lyrics &&
          (offlineRecord.lyrics.hasSynced || (offlineRecord.lyrics.plain && offlineRecord.lyrics.plain.length > 0))
        ) {
          if (isMounted) setLyricsData(offlineRecord.lyrics);
          return;
        }
      } catch (e) {}

      // 2. Otherwise fetch from backend lyrics API (and cache into IndexedDB if track is downloaded)
      try {
        const data = await getLyrics(track.title, track.artist, track.durationSeconds);
        if (isMounted && data) {
          setLyricsData(data);
          if (data.hasSynced || (data.plain && data.plain.length > 0)) {
            saveOfflineTrackLyrics(track, data).catch(() => {});
          }
        }
      } catch {
        if (isMounted) setLyricsData({ synced: [], plain: [], hasSynced: false });
      }
    })();

    return () => { isMounted = false; };
  }, [currentTrackKey]);

  // Sequence guard + AbortController so stale search responses never overwrite newer queries
  const searchSeqRef = useRef(0);
  const searchAbortRef = useRef(null);
  const suggestAbortRef = useRef(null);
  const activeSearchQueryRef = useRef('');
  const suppressSuggestQueryRef = useRef('');

  // Instant 0ms local fuzzy matches across already-loaded Library + Home tracks
  const instantLocalMatches = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (q.length < 2) return [];
    const seen = new Set();
    const matches = [];
    const pools = [
      likedSongs,
      ...playlists.map(p => p.tracks || []),
      trendingTracks,
      ...catalogSections.map(s => s.tracks || [])
    ];
    for (const pool of pools) {
      if (!Array.isArray(pool)) continue;
      for (const t of pool) {
        if (!t || !t.title) continue;
        const key = String(t.streamableId || t.id || `${t.title}_${t.artist}`);
        if (seen.has(key)) continue;
        const hay = `${t.title} ${t.artist || ''}`.toLowerCase();
        if (hay.includes(q)) {
          seen.add(key);
          matches.push(t);
          if (matches.length >= 12) return matches;
        }
      }
    }
    return matches;
  }, [searchQuery, likedSongs, playlists, trendingTracks, catalogSections]);

  // Close autocomplete dropdown on outside click
  useEffect(() => {
    const onDocClick = (e) => {
      if (searchBoxRef.current && !searchBoxRef.current.contains(e.target)) {
        setIsSuggestOpen(false);
        setHighlightedSuggestIdx(-1);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  // Ultra-fast ~45ms YouTube live autocomplete suggestions + speculative #1 prefetch
  useEffect(() => {
    const trimmed = searchQuery.trim();
    const lower = trimmed.toLowerCase();
    if (trimmed.length < 2) {
      setSearchSuggestions([]);
      setHighlightedSuggestIdx(-1);
      return;
    }

    // Skip fetching suggestions when query was just submitted/picked from dropdown or pill
    if (suppressSuggestQueryRef.current === lower) {
      return;
    }

    const timer = setTimeout(() => {
      if (suggestAbortRef.current) suggestAbortRef.current.abort();
      const controller = new AbortController();
      suggestAbortRef.current = controller;

      getSearchSuggestions(trimmed, controller.signal)
        .then(list => {
          if (!controller.signal.aborted) {
            setSearchSuggestions(list);
            setHighlightedSuggestIdx(-1);
            // Speculatively warm #1 suggestion into client RAM so Enter/click renders in 0ms!
            if (list[0]) prefetchSearch(list[0], 35);
          }
        })
        .catch(() => {});
    }, 45);

    return () => clearTimeout(timer);
  }, [searchQuery]);

  // Spotify-speed live search: 0ms synchronous cache hit, 0ms instant local preview, 120ms debounce for network
  useEffect(() => {
    const trimmed = searchQuery.trim();
    const lower = trimmed.toLowerCase();
    if (!trimmed) {
      searchSeqRef.current++;
      lastCompletedQueryRef.current = '';
      activeSearchQueryRef.current = '';
      if (searchAbortRef.current) searchAbortRef.current.abort();
      setSearchResults([]);
      setIsSearching(false);
      return;
    }

    if (trimmed.length < 2) {
      setIsSearching(false);
      return;
    }

    // 0ms instant cache hit (including prefetched suggestions and persisted localStorage cache!)
    const instantCached = getCachedSearchSync(trimmed, 35);
    if (instantCached && instantCached.length > 0) {
      searchSeqRef.current++;
      if (searchAbortRef.current) searchAbortRef.current.abort();
      activeSearchQueryRef.current = lower;
      lastCompletedQueryRef.current = lower;
      setSearchResults(instantCached);
      setIsSearching(false);
      return;
    }

    // Skip duplicate debounced fetch if immediate search already started or finished this exact query
    if (activeSearchQueryRef.current === lower || lastCompletedQueryRef.current === lower) {
      return;
    }

    const timer = setTimeout(() => {
      if (activeSearchQueryRef.current === lower || lastCompletedQueryRef.current === lower) return;
      const seq = ++searchSeqRef.current;
      activeSearchQueryRef.current = lower;
      if (searchAbortRef.current) searchAbortRef.current.abort();
      const controller = new AbortController();
      searchAbortRef.current = controller;

      setIsSearching(true);
      searchTracks(trimmed, 35, controller.signal)
        .then(results => {
          if (searchSeqRef.current !== seq) return;
          lastCompletedQueryRef.current = lower;
          setSearchResults(results);
          // Warm Top 2 stream URLs on local non-gated servers for instant click-to-audio!
          if (results.length > 0) {
            setTimeout(() => {
              if (searchSeqRef.current === seq) prefetchNextTracks(results.slice(0, 2));
            }, 250);
          }
        })
        .catch(err => {
          if (err?.name === 'AbortError' || searchSeqRef.current !== seq) return;
          if (activeSearchQueryRef.current === lower) activeSearchQueryRef.current = '';
          console.error('Live search error:', err);
        })
        .finally(() => {
          if (searchSeqRef.current === seq) setIsSearching(false);
        });
    }, 120);

    return () => clearTimeout(timer);
  }, [searchQuery]);

  const executeImmediateSearch = useCallback(async (queryText) => {
    const trimmed = String(queryText || '').trim();
    if (!trimmed) return;
    const lower = trimmed.toLowerCase();
    if (currentView !== 'search') setCurrentView('search');
    suppressSuggestQueryRef.current = lower;
    if (suggestAbortRef.current) suggestAbortRef.current.abort();
    setIsSuggestOpen(false);
    setHighlightedSuggestIdx(-1);
    setActiveSearchFilter('all');
    addRecentSearch(trimmed);

    // 0ms synchronous cache/prefetch hit!
    const instantCached = getCachedSearchSync(trimmed, 35);
    if (instantCached && instantCached.length > 0) {
      searchSeqRef.current++;
      if (searchAbortRef.current) searchAbortRef.current.abort();
      activeSearchQueryRef.current = lower;
      lastCompletedQueryRef.current = lower;
      setSearchResults(instantCached);
      setIsSearching(false);
      return;
    }

    // Avoid redundant duplicate network request if exact query is already loaded or in-flight
    if (
      (lastCompletedQueryRef.current === lower && searchResults.length > 0) ||
      activeSearchQueryRef.current === lower
    ) {
      return;
    }

    const seq = ++searchSeqRef.current;
    activeSearchQueryRef.current = lower;
    if (searchAbortRef.current) searchAbortRef.current.abort();
    const controller = new AbortController();
    searchAbortRef.current = controller;

    setIsSearching(true);
    try {
      const results = await searchTracks(trimmed, 35, controller.signal);
      if (searchSeqRef.current !== seq) return;
      lastCompletedQueryRef.current = lower;
      setSearchResults(results);
      if (results.length > 0) {
        setTimeout(() => {
          if (searchSeqRef.current === seq) prefetchNextTracks(results.slice(0, 2));
        }, 250);
      }
    } catch (err) {
      if (err?.name === 'AbortError' || searchSeqRef.current !== seq) return;
      if (activeSearchQueryRef.current === lower) activeSearchQueryRef.current = '';
      console.error('Search error:', err);
    } finally {
      if (searchSeqRef.current === seq) setIsSearching(false);
    }
  }, [currentView, addRecentSearch, searchResults.length]);

  const handleSearchSubmit = async (e) => {
    e?.preventDefault();
    if (isSuggestOpen && highlightedSuggestIdx >= 0 && searchSuggestions[highlightedSuggestIdx]) {
      const picked = searchSuggestions[highlightedSuggestIdx];
      setSearchQuery(picked);
      await executeImmediateSearch(picked);
      return;
    }
    await executeImmediateSearch(searchQuery);
  };

  const handleToggleLike = (track) => {
    const { updated, isLiked } = toggleLikeSong(track);
    setLikedSongs(updated);
    showToast(isLiked ? 'נוסף לשירים שאהבתם' : 'הוסר משירים שאהבתם');
  };

  const handlePlaylistImported = (newPlaylist) => {
    const updated = savePlaylist(newPlaylist);
    setPlaylists(updated);
    setSelectedPlaylistId(newPlaylist.id);
    setCurrentView('playlist');
  };

  const handleDeletePlaylist = (playlistId) => {
    const updated = deletePlaylist(playlistId);
    setPlaylists(updated);
    if (selectedPlaylistId === playlistId) {
      setSelectedPlaylistId(null);
      setCurrentView('library');
    }
  };

  const handleOpenAddToPlaylist = (track) => {
    setTrackForAddToPlaylist(track);
  };

  const handleCloseAddToPlaylist = () => {
    setTrackForAddToPlaylist(null);
  };

  const handleAddToPlaylist = (playlistId, track) => {
    const { updated } = addTrackToPlaylist(playlistId, track);
    setPlaylists(updated);
    showToast('השיר נוסף לפלייליסט');
  };

  const handleRemoveTrackFromPlaylist = (playlistId, trackId) => {
    const updated = removeTrackFromPlaylist(playlistId, trackId);
    setPlaylists(updated);
  };

  const handleCreatePlaylist = (title, trackToInsert = null) => {
    const { updated, playlist } = createCustomPlaylist(title);
    if (playlist && trackToInsert) {
      const res = addTrackToPlaylist(playlist.id, trackToInsert);
      setPlaylists(res.updated);
    } else {
      setPlaylists(updated);
    }
    if (playlist) {
      setSelectedPlaylistId(playlist.id);
      setCurrentView('playlist');
    }
  };

  const handleCreatePlaylistFromOffline = (title, initialTracks = []) => {
    const { updated, playlist } = createCustomPlaylist(
      title,
      'נוצר מתוך שירים שהורדו לאופליין',
      initialTracks
    );
    setPlaylists(updated);
    if (playlist) {
      setSelectedPlaylistId(playlist.id);
      setCurrentView('playlist');
      showToast(`✓ הפלייליסט "${playlist.title}" נוצר ממצב אופליין (${initialTracks.length} שירים)`);
    }
  };

  const handleReorderPlaylist = (playlistId, newTracks) => {
    const updated = reorderPlaylistTracks(playlistId, newTracks);
    setPlaylists(updated);
  };

  const handleReorderLiked = (newTracks) => {
    const updated = reorderLikedSongs(newTracks);
    setLikedSongs(updated);
  };

  const handleRenamePlaylist = (playlistId, newTitle) => {
    const updated = renamePlaylist(playlistId, newTitle);
    setPlaylists(updated);
    showToast(`שם הפלייליסט עודכן ל-"${newTitle}"`);
  };

  const handlePlayTrack = (track, queueList = null, index = -1) => {
    if (currentView === 'search' && searchQuery.trim()) {
      addRecentSearch(searchQuery.trim());
    }
    player.playTrack(track, queueList, index);
    recordTrackPlay(track);
    setTimeout(() => {
      setRecentTracks(getRecentTracks());
      setPlaylists(getPlaylists());
    }, 600);
  };

  useEffect(() => {
    if (!player.isPlaying) return;
    const interval = setInterval(() => {
      recordListeningSeconds(1);
    }, 1000);
    return () => clearInterval(interval);
  }, [player.isPlaying]);

  // Keep latest player actions in a ref so the global keydown listener binds ONCE (not 4x/sec!)
  const playerRef = useRef(player);
  playerRef.current = player;

  useEffect(() => {
    const handleKeyDown = (e) => {
      // Spotify-style Ctrl+K or '/' focuses search immediately
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCurrentView('search');
        desktopSearchInputRef.current?.focus();
        return;
      }
      if (['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;
      if (e.key === '/') {
        e.preventDefault();
        setCurrentView('search');
        desktopSearchInputRef.current?.focus();
        return;
      }
      const p = playerRef.current;

      if (e.code === 'Space') {
        e.preventDefault();
        p.togglePlay();
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        p.seek(Math.min(p.getCurrentTime() + 5, p.duration));
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        p.seek(Math.max(p.getCurrentTime() - 5, 0));
      } else if (e.code === 'ArrowUp') {
        e.preventDefault();
        p.setVolume(p.volume + 0.05);
      } else if (e.code === 'ArrowDown') {
        e.preventDefault();
        p.setVolume(p.volume - 0.05);
      } else if (e.key === 'm' || e.key === 'M' || e.key === 'צ') {
        e.preventDefault();
        p.toggleMute();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const activePlaylist = selectedPlaylistId
    ? playlists.find(p => p.id === selectedPlaylistId)
    : null;

  const isLikedPlaylist = currentView === 'liked';
  const isCurrentLiked = isTrackLiked(player.currentTrack);

  const likedPlaylistObj = useMemo(() => ({
    id: 'liked',
    title: 'שירים שאהבתם',
    cover: likedSongs[0]?.thumbnail || '',
    type: 'Favorites',
    tracks: likedSongs
  }), [likedSongs]);

  return (
    <div className="flex flex-col h-screen h-[100dvh] w-screen overflow-hidden bg-black text-white select-none">
      {/* Auto-Offline Detection Banner */}
      {isNetworkOffline && currentView !== 'offline' && (
        <div className="bg-emerald-950/90 border-b border-spotify-green/40 px-4 py-2 flex items-center justify-between text-xs z-50 flex-shrink-0">
          <div className="flex items-center gap-2 text-white font-semibold">
            <ArrowDownCircle className="w-4 h-4 text-spotify-green flex-shrink-0" />
            <span>אין חיבור לאינטרנט כעת • השירים שהורדת זמינים להאזנה מלאה באופליין!</span>
          </div>
          <button
            onClick={() => setCurrentView('offline')}
            className="px-3 py-1 rounded-full bg-spotify-green text-black font-extrabold text-xs hover:scale-105 transition-transform flex-shrink-0"
          >
            עבור לאופליין ({downloadedTracksCount})
          </button>
        </div>
      )}

      {/* ==================== DESKTOP GLOBAL TOP BAR (Exact Match to Image 1) ==================== */}
      <header className="hidden md:flex items-center justify-between h-16 px-4 bg-black flex-shrink-0 z-30">
        {/* Right side (RTL): Official Spotify White Logo + History Navigation */}
        <div className="flex items-center gap-4">
          <div
            onClick={() => {
              setCurrentView('home');
              setSelectedPlaylistId(null);
            }}
            className="flex items-center gap-2 cursor-pointer pr-1"
          >
            <svg viewBox="0 0 24 24" className="w-8 h-8 fill-white">
              <path d="M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.359-.66.48-1.021.24-2.82-1.74-6.36-2.101-10.561-1.141-.418.122-.779-.179-.899-.539-.12-.421.18-.78.54-.9 4.56-1.021 8.52-.6 11.64 1.32.42.18.479.659.301 1.02zm1.44-3.3c-.301.42-.841.6-1.262.3-3.239-1.98-8.159-2.58-11.939-1.38-.479.12-1.02-.12-1.14-.6-.12-.48.12-1.021.6-1.141C9.6 9.9 15 10.561 18.72 12.84c.361.181.54.78.241 1.2zm.12-3.36C15.24 8.4 8.82 8.16 5.16 9.301c-.6.179-1.2-.181-1.38-.721-.18-.601.18-1.2.72-1.381 4.26-1.26 11.28-1.02 15.721 1.621.539.3.719 1.02.419 1.56-.299.421-1.02.599-1.559.3z" />
            </svg>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              onClick={goBack}
              disabled={navIndex <= 0}
              className="w-8 h-8 rounded-full bg-[#121212]/80 hover:bg-[#282828] disabled:opacity-30 disabled:cursor-not-allowed flex items-center justify-center text-white transition-all"
              title="חזרה"
            >
              <ChevronRight className="w-5 h-5" />
            </button>
            <button
              onClick={goForward}
              disabled={navIndex >= navHistory.length - 1}
              className="w-8 h-8 rounded-full bg-[#121212]/80 hover:bg-[#282828] disabled:opacity-30 disabled:cursor-not-allowed flex items-center justify-center text-white transition-all"
              title="קדימה"
            >
              <ChevronLeft className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Center: Round Home Button + Global Pill Search Input ("מה אתם רוצים לנגן?") */}
        <div className="flex items-center gap-2 flex-1 max-w-[540px] mx-4">
          <button
            onClick={() => {
              setCurrentView('home');
              setSelectedPlaylistId(null);
            }}
            title="דף הבית"
            className="w-12 h-12 rounded-full bg-[#1f1f1f] hover:bg-[#2a2a2a] hover:scale-105 transition-all flex items-center justify-center flex-shrink-0 text-white"
          >
            <Home className={`w-6 h-6 ${currentView === 'home' ? 'fill-white' : ''}`} />
          </button>

          <div ref={searchBoxRef} className="relative flex-1">
            <form
              onSubmit={handleSearchSubmit}
              className="w-full h-12 rounded-full bg-[#1f1f1f] hover:bg-[#2a2a2a] focus-within:bg-[#242424] focus-within:ring-2 focus-within:ring-white/90 transition-all flex items-center px-3.5 gap-3"
            >
              <Search className="w-5 h-5 text-[#b3b3b3] flex-shrink-0" />
              <input
                ref={desktopSearchInputRef}
                type="text"
                placeholder="מה תרצו לנגן?"
                value={searchQuery}
                onFocus={() => {
                  if (currentView !== 'search') setCurrentView('search');
                  if (searchQuery.trim().length >= 2) setIsSuggestOpen(true);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    if (isSuggestOpen) {
                      setIsSuggestOpen(false);
                      setHighlightedSuggestIdx(-1);
                    } else {
                      setSearchQuery('');
                    }
                  } else if (e.key === 'ArrowDown' && searchSuggestions.length > 0) {
                    e.preventDefault();
                    setIsSuggestOpen(true);
                    setHighlightedSuggestIdx(prev => {
                      const next = (prev + 1) % searchSuggestions.length;
                      if (searchSuggestions[next]) prefetchSearch(searchSuggestions[next], 35);
                      return next;
                    });
                  } else if (e.key === 'ArrowUp' && searchSuggestions.length > 0) {
                    e.preventDefault();
                    setHighlightedSuggestIdx(prev => {
                      const next = prev <= 0 ? searchSuggestions.length - 1 : prev - 1;
                      if (searchSuggestions[next]) prefetchSearch(searchSuggestions[next], 35);
                      return next;
                    });
                  }
                }}
                onChange={(e) => {
                  const val = e.target.value;
                  suppressSuggestQueryRef.current = '';
                  activeSearchQueryRef.current = '';
                  setSearchQuery(val);
                  setIsSuggestOpen(val.trim().length >= 2);
                  if (currentView !== 'search') setCurrentView('search');
                }}
                className="flex-1 bg-transparent text-white text-sm font-medium focus:outline-none placeholder:text-[#b3b3b3] text-right"
              />
              {searchQuery ? (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setSearchSuggestions([]);
                    setIsSuggestOpen(false);
                  }}
                  className="w-7 h-7 rounded-full hover:bg-white/10 flex items-center justify-center text-[#b3b3b3] hover:text-white transition-colors flex-shrink-0"
                  title="נקה חיפוש"
                >
                  <X className="w-4 h-4" />
                </button>
              ) : (
                <div className="flex items-center gap-2 pr-2 border-r border-white/15 text-[#b3b3b3]">
                  <kbd className="hidden lg:inline-flex items-center px-1.5 py-0.5 text-[10px] font-semibold text-[#a7a7a7] bg-white/[0.06] border border-white/10 rounded">
                    Ctrl K
                  </kbd>
                  <FolderSearch
                    onClick={() => setCurrentView('search')}
                    className="w-5 h-5 hover:text-white cursor-pointer"
                    title="עיון בקטגוריות"
                  />
                </div>
              )}
            </form>

            {/* Instant ~90ms Live Autocomplete + 0ms Local Quick-Play Dropdown */}
            {isSuggestOpen && searchQuery.trim().length >= 2 && (searchSuggestions.length > 0 || instantLocalMatches.length > 0) && (
              <div className="absolute top-[54px] inset-x-0 z-50 bg-[#202020] border border-white/10 rounded-2xl shadow-[0_20px_50px_rgba(0,0,0,0.85)] overflow-hidden py-1.5">
                {searchSuggestions.length > 0 && (
                  <div className="flex flex-col">
                    {searchSuggestions.map((sug, idx) => (
                      <button
                        key={sug}
                        type="button"
                        onMouseEnter={() => prefetchSearch(sug, 35)}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          setSearchQuery(sug);
                          executeImmediateSearch(sug);
                        }}
                        className={`flex items-center gap-3 px-4 py-2 text-right text-sm transition-colors ${
                          idx === highlightedSuggestIdx
                            ? 'bg-white/15 text-white font-bold'
                            : 'text-[#e5e5e5] hover:bg-white/10'
                        }`}
                      >
                        <Search className="w-4 h-4 text-[#888] flex-shrink-0" />
                        <span dir="auto" className="truncate flex-1">{sug}</span>
                      </button>
                    ))}
                  </div>
                )}

                {instantLocalMatches.length > 0 && (
                  <div className={searchSuggestions.length > 0 ? 'mt-1 pt-1.5 border-t border-white/10' : ''}>
                    <div className="px-4 py-1 text-[11px] font-bold text-[#888] text-right">
                      ניגון מיידי מהמאגר (0ms)
                    </div>
                    {instantLocalMatches.slice(0, 3).map((t, i) => (
                      <button
                        key={`${t.id}_${i}`}
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          setIsSuggestOpen(false);
                          handlePlayTrack(t, instantLocalMatches, i);
                        }}
                        className="w-full flex items-center gap-3 px-4 py-1.5 hover:bg-white/10 transition-colors text-right"
                      >
                        <div className="w-8 h-8 rounded bg-[#282828] overflow-hidden flex-shrink-0">
                          {t.thumbnail ? (
                            <img src={t.thumbnail} alt="" decoding="async" className="w-full h-full object-cover" />
                          ) : (
                            <Music2 className="w-4 h-4 m-2 text-[#888]" />
                          )}
                        </div>
                        <div className="flex flex-col min-w-0 flex-1">
                          <span dir="auto" className="text-xs font-bold text-white truncate">{t.title}</span>
                          <span dir="auto" className="text-[11px] text-[#b3b3b3] truncate">{t.artist}</span>
                        </div>
                        <Play className="w-3.5 h-3.5 text-spotify-green fill-spotify-green flex-shrink-0" />
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Left side (RTL): White Pill Button + Icons + Green Profile Circle "E" (Exact Match to Image 1) */}
        <div className="flex items-center gap-3">
          <button
            onClick={() => setIsImportModalOpen(true)}
            className="bg-white hover:scale-105 active:scale-95 text-black font-extrabold text-xs px-4 py-1.5 rounded-full transition-transform"
          >
            ייבוא מספוטיפיי
          </button>

          <button
            onClick={() => setCurrentView('analytics')}
            title="סטטיסטיקות האזנה"
            className="p-2 text-[#b3b3b3] hover:text-white transition-colors"
          >
            <Bell className="w-4 h-4" />
          </button>

          <button
            onClick={() => setIsServerModalOpen(true)}
            title="הגדרות שרת"
            className="p-2 text-[#b3b3b3] hover:text-white transition-colors"
          >
            <Users className="w-4 h-4" />
          </button>

          <button
            onClick={() => setIsServerModalOpen(true)}
            title="פרופיל והגדרות"
            className="w-8 h-8 rounded-full bg-[#1ed760] text-black font-extrabold text-sm flex items-center justify-center ring-4 ring-[#1f1f1f] hover:scale-105 transition-transform"
          >
            E
          </button>
        </div>
      </header>

      {/* ==================== MAIN 3-COLUMN WORKSPACE ==================== */}
      <div className="flex flex-1 overflow-hidden md:px-2 md:gap-2">
        {/* Column 1 (Right in RTL): Your Library Sidebar */}
        <Sidebar
          currentView={currentView}
          setCurrentView={setCurrentView}
          playlists={playlists}
          likedCount={likedSongs.length}
          downloadedCount={downloadedTracksCount}
          openImportModal={() => setIsImportModalOpen(true)}
          onCreatePlaylist={() => handleCreatePlaylist(`פלייליסט מס׳ ${playlists.length + 1} שלי`)}
          selectedPlaylistId={selectedPlaylistId}
          setSelectedPlaylistId={setSelectedPlaylistId}
        />

        {/* Column 2 (Center): Main Content Feed */}
        <main className="flex-1 flex flex-col min-w-0 bg-[#121212] md:rounded-lg overflow-hidden relative">
          {/* Dynamic Spotify Ambient Top Gradient on Home View (shifts smoothly on Quick Pick hover!) */}
          {currentView === 'home' && (
            <div className={`absolute top-0 inset-x-0 h-72 bg-gradient-to-b ${homeAmbientHue} to-transparent pointer-events-none transition-all duration-700`} />
          )}

          {/* Top Bar inside Main Panel */}
          {currentView !== 'playlist' && currentView !== 'liked' && (
            <div className="relative z-20 flex items-center justify-between gap-2 px-4 pt-3.5 pb-2.5 sticky top-0">
              {currentView === 'home' ? (
                <div className="flex items-center gap-2 overflow-x-auto no-scrollbar w-full">
                  {/* Mobile Green Avatar "E" (Exact match to Image 3! Tapping opens Server/Analytics sheet) */}
                  <button
                    onClick={() => setMobileProfileMenuOpen(prev => !prev)}
                    className="md:hidden w-8 h-8 rounded-full bg-[#1ed760] text-black font-extrabold text-sm flex items-center justify-center flex-shrink-0 ml-1"
                  >
                    E
                  </button>

                  <button
                    onClick={() => setHomeFilter('all')}
                    className={`px-3.5 py-1.5 rounded-full text-xs font-semibold transition-colors whitespace-nowrap ${
                      homeFilter === 'all'
                        ? 'bg-[#1ed760] md:bg-white text-black font-bold'
                        : 'bg-[#2a2a2a] md:bg-white/10 text-white hover:bg-white/20'
                    }`}
                  >
                    הכול
                  </button>
                  <button
                    onClick={() => setHomeFilter('music')}
                    className={`px-3.5 py-1.5 rounded-full text-xs font-semibold transition-colors whitespace-nowrap ${
                      homeFilter === 'music'
                        ? 'bg-[#1ed760] md:bg-white text-black font-bold'
                        : 'bg-[#2a2a2a] md:bg-white/10 text-white hover:bg-white/20'
                    }`}
                  >
                    מוזיקה
                  </button>
                  <button
                    onClick={() => setHomeFilter('playlists')}
                    className={`px-3.5 py-1.5 rounded-full text-xs font-semibold transition-colors whitespace-nowrap ${
                      homeFilter === 'playlists'
                        ? 'bg-[#1ed760] md:bg-white text-black font-bold'
                        : 'bg-[#2a2a2a] md:bg-white/10 text-white hover:bg-white/20'
                    }`}
                  >
                    פודקאסטים
                  </button>
                </div>
              ) : currentView === 'search' ? (
                <div className="flex flex-col gap-3 w-full">
                  <div className="flex items-center justify-between md:hidden">
                    <div className="flex items-center gap-3">
                      <button
                        onClick={() => setMobileProfileMenuOpen(prev => !prev)}
                        className="w-8 h-8 rounded-full bg-[#1ed760] text-black font-extrabold text-sm flex items-center justify-center"
                      >
                        E
                      </button>
                      <h1 className="text-2xl font-extrabold text-white">חיפוש</h1>
                    </div>
                  </div>
                  {/* Mobile White Search Bar */}
                  <form onSubmit={handleSearchSubmit} className="w-full md:hidden relative">
                    <Search className="w-5 h-5 absolute right-3.5 top-1/2 -translate-y-1/2 text-[#121212]" />
                    <input
                      type="text"
                      placeholder="מה תרצו לנגן?"
                      value={searchQuery}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') setSearchQuery('');
                      }}
                      onChange={(e) => {
                        suppressSuggestQueryRef.current = '';
                        activeSearchQueryRef.current = '';
                        setSearchQuery(e.target.value);
                      }}
                      className="w-full h-11 bg-white text-[#121212] font-semibold text-[15px] pr-11 pl-10 rounded-[8px] focus:outline-none placeholder:text-zinc-500 text-right shadow-sm focus:ring-2 focus:ring-spotify-green"
                    />
                    {searchQuery && (
                      <button
                        type="button"
                        onClick={() => setSearchQuery('')}
                        className="w-7 h-7 rounded-full bg-black/10 hover:bg-black/20 flex items-center justify-center absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-700"
                        title="נקה חיפוש"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    )}
                  </form>
                </div>
              ) : (
                <div className="flex items-center justify-between w-full">
                  <div className="flex items-center gap-3">
                    <button
                      onClick={() => setMobileProfileMenuOpen(prev => !prev)}
                      className="md:hidden w-8 h-8 rounded-full bg-[#1ed760] text-black font-extrabold text-sm flex items-center justify-center"
                    >
                      E
                    </button>
                    <h1 className="text-xl font-extrabold text-white">
                      {currentView === 'library' && 'הספרייה'}
                      {currentView === 'offline' && 'הורדות אופליין'}
                      {currentView === 'analytics' && 'סטטיסטיקות האזנה'}
                    </h1>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Mobile Profile Quick Menu Drawer (when tapping green "E" circle) */}
          {mobileProfileMenuOpen && (
            <div className="md:hidden mx-4 mb-2 p-3 rounded-lg bg-[#282828] border border-white/10 flex items-center justify-around z-30 animate-fadeIn">
              <button
                onClick={() => {
                  setMobileProfileMenuOpen(false);
                  setIsImportModalOpen(true);
                }}
                className="flex items-center gap-1.5 text-xs font-bold text-spotify-green"
              >
                <PlusCircle className="w-4 h-4" />
                <span>ייבוא פלייליסט</span>
              </button>
              <button
                onClick={() => {
                  setMobileProfileMenuOpen(false);
                  setCurrentView('analytics');
                }}
                className="flex items-center gap-1.5 text-xs font-bold text-white"
              >
                <BarChart3 className="w-4 h-4" />
                <span>סטטיסטיקות</span>
              </button>
              <button
                onClick={() => {
                  setMobileProfileMenuOpen(false);
                  setIsServerModalOpen(true);
                }}
                className="flex items-center gap-1.5 text-xs font-bold text-white"
              >
                <Server className="w-4 h-4 text-spotify-green" />
                <span>הגדרות שרת</span>
              </button>
            </div>
          )}

          {/* Main Scrollable Content Area (no-scrollbar on mobile so there is no grey bar on the left edge!) */}
          <div className="relative z-10 flex-1 overflow-y-auto no-scrollbar px-4 md:px-6 pt-1 pb-36 md:pb-24">
            {/* ==================== VIEW: HOME (Exact Match to Image 1 & Image 3) ==================== */}
            {currentView === 'home' && (
              <div className="flex flex-col gap-6 animate-fadeIn">
                <h1 className="text-2xl md:text-3xl font-extrabold text-white tracking-tight pt-1">
                  {getSpotifyGreeting()}
                </h1>
                {/* Authentic Spotify Quick Picks Grid (adapts to panel width so titles NEVER crush!) */}
                <div
                  className={`grid grid-cols-2 gap-2.5 ${showNowPlayingPanel ? '2xl:grid-cols-4' : 'lg:grid-cols-3 xl:grid-cols-4'}`}
                  onMouseLeave={() => setHomeAmbientHue('from-[#3b2667]/65 via-[#1e1535]/30')}
                >
                  {/* Card 1: שירים שאהבתם */}
                  <div
                    onClick={() => setCurrentView('liked')}
                    onMouseEnter={() => setHomeAmbientHue('from-[#450af5]/60 via-[#2a1068]/30')}
                    className="flex items-center gap-3 h-[56px] sm:h-[64px] bg-white/[0.08] hover:bg-white/[0.18] active:bg-white/[0.22] rounded-[4px] overflow-hidden cursor-pointer transition-colors group"
                  >
                    <div className="w-[56px] h-[56px] sm:w-[64px] sm:h-[64px] bg-gradient-to-br from-[#450af5] via-[#8e8ee5] to-[#c4efd9] flex items-center justify-center flex-shrink-0 shadow-md">
                      <Heart className="w-6 h-6 fill-white text-white" />
                    </div>
                    <span className="flex-1 text-right font-bold text-[13px] sm:text-[14px] text-white line-clamp-2 pr-0.5 pl-2 leading-tight">
                      שירים שאהבתם
                    </span>
                    {likedSongs.length > 0 && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          handlePlayTrack(likedSongs[0], likedSongs, 0);
                        }}
                        className="hidden sm:flex w-10 h-10 rounded-full bg-spotify-green hover:bg-[#3be477] text-black items-center justify-center shadow-[0_8px_16px_rgba(0,0,0,0.45)] opacity-0 group-hover:opacity-100 transition-all hover:scale-105 ml-2.5 flex-shrink-0"
                        title="נגן"
                      >
                        <Play className="w-4 h-4 fill-black text-black translate-x-0.5" />
                      </button>
                    )}
                  </div>

                  {/* User's Saved/Imported Playlists with 2x2 Collage Covers */}
                  {playlists.slice(0, 6).map((pl, pIdx) => {
                    const hues = [
                      'from-[#1e3a8a]/65 via-[#172554]/30',
                      'from-[#14532d]/65 via-[#052e16]/30',
                      'from-[#7c2d12]/65 via-[#431407]/30',
                      'from-[#701a75]/65 via-[#4a044e]/30',
                      'from-[#155e75]/65 via-[#083344]/30',
                      'from-[#881337]/65 via-[#4c0519]/30'
                    ];
                    return (
                      <div
                        key={pl.id}
                        onClick={() => {
                          setSelectedPlaylistId(pl.id);
                          setCurrentView('playlist');
                        }}
                        onMouseEnter={() => setHomeAmbientHue(hues[pIdx % hues.length])}
                        className="flex items-center gap-3 h-[56px] sm:h-[64px] bg-white/[0.08] hover:bg-white/[0.18] active:bg-white/[0.22] rounded-[4px] overflow-hidden cursor-pointer transition-colors group"
                      >
                        <PlaylistThumb playlist={pl} className="w-[56px] h-[56px] sm:w-[64px] sm:h-[64px] shadow-md" />
                        <span className="flex-1 text-right font-bold text-[13px] sm:text-[14px] text-white line-clamp-2 pr-0.5 pl-2 leading-tight">
                          {pl.title}
                        </span>
                        {pl.tracks?.length > 0 && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              handlePlayTrack(pl.tracks[0], pl.tracks, 0);
                            }}
                            className="hidden sm:flex w-10 h-10 rounded-full bg-spotify-green hover:bg-[#3be477] text-black items-center justify-center shadow-[0_8px_16px_rgba(0,0,0,0.45)] opacity-0 group-hover:opacity-100 transition-all hover:scale-105 ml-2.5 flex-shrink-0"
                            title="נגן פלייליסט"
                          >
                            <Play className="w-4 h-4 fill-black text-black translate-x-0.5" />
                          </button>
                        )}
                      </div>
                    );
                  })}

                  {/* Recent Tracks fill remaining slots in the top 8 grid if user has fewer than 6 playlists */}
                  {playlists.length < 6 &&
                    recentTracks.slice(0, 6 - playlists.length).map((t, idx) => (
                      <div
                        key={`top_rec_${t.id || idx}`}
                        onClick={() => handlePlayTrack(t, recentTracks, idx)}
                        onMouseEnter={() => setHomeAmbientHue('from-[#881337]/60 via-[#3f0a1d]/30')}
                        className="flex items-center gap-3 h-[56px] sm:h-[64px] bg-white/[0.08] hover:bg-white/[0.18] active:bg-white/[0.22] rounded-[4px] overflow-hidden cursor-pointer transition-colors group"
                      >
                        <div className="w-[56px] h-[56px] sm:w-[64px] sm:h-[64px] bg-[#181818] flex-shrink-0 overflow-hidden shadow-md">
                          {t.thumbnail ? (
                            <img src={t.thumbnail} alt="" className="w-full h-full object-cover" loading="lazy" />
                          ) : (
                            <Music2 className="w-5 h-5 m-4 text-[#b3b3b3]" />
                          )}
                        </div>
                        <span dir="auto" className="flex-1 text-right font-bold text-[13px] sm:text-[14px] text-white line-clamp-2 pr-0.5 pl-2 leading-tight">
                          {t.title}
                        </span>
                        <button
                          className="hidden sm:flex w-10 h-10 rounded-full bg-spotify-green hover:bg-[#3be477] text-black items-center justify-center shadow-[0_8px_16px_rgba(0,0,0,0.45)] opacity-0 group-hover:opacity-100 transition-all hover:scale-105 ml-2.5 flex-shrink-0"
                          title="נגן"
                        >
                          <Play className="w-4 h-4 fill-black text-black translate-x-0.5" />
                        </button>
                      </div>
                    ))}

                  {/* Import Playlist Card if grid still has room */}
                  {playlists.length + recentTracks.length < 7 && (
                    <div
                      onClick={() => setIsImportModalOpen(true)}
                      onMouseEnter={() => setHomeAmbientHue('from-[#14532d]/60 via-[#052e16]/30')}
                      className="flex items-center gap-3 h-[56px] sm:h-[64px] bg-white/[0.08] hover:bg-white/[0.18] active:bg-white/[0.22] rounded-[4px] overflow-hidden cursor-pointer transition-colors group"
                    >
                      <div className="w-[56px] h-[56px] sm:w-[64px] sm:h-[64px] bg-[#1f1f1f] flex items-center justify-center flex-shrink-0 text-spotify-green">
                        <PlusCircle className="w-6 h-6" />
                      </div>
                      <span className="flex-1 text-right font-bold text-[13px] sm:text-[14px] text-white line-clamp-2 pr-0.5 pl-2 leading-tight">
                        ייבוא מספוטיפיי
                      </span>
                    </div>
                  )}
                </div>

                {/* Section 1: חזרה לנקודה האחרונה (Exact title from Image 1 & Image 3) */}
                {homeFilter !== 'playlists' && recentTracks.length > 0 && (
                  <section className="flex flex-col gap-3">
                    <div className="flex items-center justify-between">
                      <h2 className="font-extrabold text-[22px] text-white tracking-tight">חזרה לנקודה האחרונה</h2>
                      <span className="hidden sm:inline text-xs font-bold text-[#b3b3b3] hover:underline cursor-pointer">
                        הצגת כל האפשרויות
                      </span>
                    </div>
                    <div className="flex overflow-x-auto gap-4 no-scrollbar pb-1 -mx-4 px-4 sm:mx-0 sm:px-0">
                      {recentTracks.slice(0, 10).map((track, idx) => (
                        <div
                          key={track.id || idx}
                          onClick={() => handlePlayTrack(track, recentTracks, idx)}
                          className="w-[152px] sm:w-[172px] flex-shrink-0 sm:p-2.5 sm:rounded-md sm:hover:bg-[#181818] flex flex-col gap-1.5 group cursor-pointer transition-colors"
                        >
                          <div className="relative aspect-square w-full rounded-[6px] overflow-hidden bg-[#282828] shadow-md">
                            {track.thumbnail ? (
                              <img src={track.thumbnail} alt="" loading="lazy" className="w-full h-full object-cover" />
                            ) : (
                              <Music2 className="w-10 h-10 m-auto text-[#b3b3b3]" />
                            )}
                            <button className="hidden sm:flex absolute bottom-2 right-2 w-11 h-11 rounded-full bg-spotify-green text-black items-center justify-center shadow-xl opacity-0 translate-y-2 group-hover:opacity-100 group-hover:translate-y-0 transition-all duration-200 hover:scale-105">
                              <Play className="w-5 h-5 fill-black text-black translate-x-0.5" />
                            </button>
                          </div>
                          <div className="flex flex-col min-w-0 text-right mt-0.5">
                            <span className="font-bold text-[13px] truncate text-white">{track.title}</span>
                            <span className="text-xs text-[#b3b3b3] truncate mt-0.5">{track.artist}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </section>
                )}

                {/* Section 2: הפלייליסטים שלכם (Exact title from Image 3) */}
                {homeFilter !== 'music' && playlists.length > 0 && (
                  <section className="flex flex-col gap-3">
                    <div className="flex items-center justify-between">
                      <h2 className="font-extrabold text-[22px] text-white tracking-tight">הפלייליסטים שלכם</h2>
                      <span
                        onClick={() => setCurrentView('library')}
                        className="hidden sm:inline text-xs font-bold text-[#b3b3b3] hover:underline cursor-pointer"
                      >
                        הצגת כל האפשרויות
                      </span>
                    </div>
                    <div className="flex overflow-x-auto gap-4 no-scrollbar pb-1 -mx-4 px-4 sm:mx-0 sm:px-0">
                      {playlists.map((pl) => (
                        <div
                          key={pl.id}
                          onClick={() => {
                            setSelectedPlaylistId(pl.id);
                            setCurrentView('playlist');
                          }}
                          className="w-[152px] sm:w-[172px] flex-shrink-0 sm:p-2.5 sm:rounded-md sm:hover:bg-[#181818] flex flex-col gap-1.5 group cursor-pointer transition-colors"
                        >
                          <div className="relative aspect-square w-full rounded-[6px] overflow-hidden bg-[#282828] shadow-md">
                            <PlaylistThumb playlist={pl} className="w-full h-full" />
                            <button className="hidden sm:flex absolute bottom-2 right-2 w-11 h-11 rounded-full bg-spotify-green text-black items-center justify-center shadow-xl opacity-0 translate-y-2 group-hover:opacity-100 group-hover:translate-y-0 transition-all duration-200 hover:scale-105">
                              <Play className="w-5 h-5 fill-black text-black translate-x-0.5" />
                            </button>
                          </div>
                          <div className="flex flex-col min-w-0 text-right mt-0.5">
                            <span className="text-[11px] text-[#b3b3b3]">פלייליסט</span>
                            <span className="font-bold text-[13px] truncate text-white">{pl.title}</span>
                            <span className="text-xs text-[#b3b3b3] truncate">{pl.tracks?.length || 0} שירים</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </section>
                )}

                {/* Curated Multi-Genre Catalog Shelves (120+ Songs across 6 Shelves) */}
                {homeFilter !== 'playlists' && catalogSections.length > 0 && catalogSections.map((section) => (
                  <section key={section.id} className="cv-shelf flex flex-col gap-3">
                    <div className="flex items-center justify-between">
                      <div>
                        {section.subtitle && (
                          <p className="text-xs text-[#b3b3b3] mb-0.5">{section.subtitle}</p>
                        )}
                        <h2 className="font-extrabold text-[20px] sm:text-[22px] text-white tracking-tight">
                          {section.title}
                        </h2>
                      </div>
                      <button
                        onClick={() => {
                          setSearchQuery(section.title.split('—')[0].trim());
                          setCurrentView('search');
                        }}
                        className="text-xs font-bold text-[#b3b3b3] hover:text-white hover:underline cursor-pointer"
                      >
                        הצג הכל ({section.tracks?.length || 0})
                      </button>
                    </div>
                    <div className="flex overflow-x-auto gap-4 no-scrollbar pb-1 -mx-4 px-4 sm:mx-0 sm:px-0">
                      {(section.tracks || []).map((track, idx) => {
                        const active = isSameTrack(player.currentTrack, track);
                        const isSavedOffline = isTrackInIdSet(track, downloadedIds);
                        const isSavingOffline = isTrackInIdSet(track, downloadingIds) || isTrackInIdSet(track, queuedDownloadIds);
                        return (
                          <div
                            key={`${section.id}_${track.id || idx}`}
                            onClick={() => handlePlayTrack(track, section.tracks, idx)}
                            className="w-[152px] sm:w-[172px] flex-shrink-0 sm:p-2.5 rounded-md sm:hover:bg-[#181818] flex flex-col gap-1.5 group cursor-pointer transition-all duration-200"
                          >
                            <div className="relative aspect-square w-full rounded-[6px] overflow-hidden bg-[#282828] shadow-md">
                              {track.thumbnail ? (
                                <img src={track.thumbnail} alt="" loading="lazy" className="w-full h-full object-cover" />
                              ) : (
                                <Music2 className="w-10 h-10 m-auto text-[#b3b3b3]" />
                              )}
                              <div className="absolute top-2 left-2 flex items-center gap-1">
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleDownloadTrack(track);
                                  }}
                                  title={isSavedOffline ? 'שמור אופליין ✓' : 'הורד להאזנה אופליין'}
                                  className={`w-7 h-7 rounded-full bg-black/70 backdrop-blur-sm flex items-center justify-center transition-opacity ${
                                    isSavedOffline || isSavingOffline
                                      ? 'opacity-100'
                                      : 'opacity-0 group-hover:opacity-100'
                                  }`}
                                >
                                  {isSavingOffline ? (
                                    <Loader2 className="w-3.5 h-3.5 text-spotify-green animate-spin" />
                                  ) : isSavedOffline ? (
                                    <ArrowDownCircle className="w-4 h-4 fill-spotify-green text-black" />
                                  ) : (
                                    <ArrowDownCircle className="w-4 h-4 text-white hover:text-spotify-green" />
                                  )}
                                </button>
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleOpenAddToPlaylist(track);
                                  }}
                                  title="הוסף לפלייליסט או צור פלייליסט"
                                  className="w-7 h-7 rounded-full bg-black/70 backdrop-blur-sm flex items-center justify-center text-white hover:text-spotify-green opacity-0 group-hover:opacity-100 transition-opacity"
                                >
                                  <ListPlus className="w-3.5 h-3.5" />
                                </button>
                              </div>
                              <button
                                className={`absolute bottom-2 right-2 w-11 h-11 rounded-full bg-spotify-green text-black flex items-center justify-center shadow-xl transition-all duration-200 hover:scale-105 ${
                                  active
                                    ? 'opacity-100 translate-y-0'
                                    : 'opacity-0 translate-y-2 group-hover:opacity-100 group-hover:translate-y-0'
                                }`}
                              >
                                {active && player.isLoading ? (
                                  <Loader2 className="w-5 h-5 animate-spin text-black" />
                                ) : active && player.isPlaying ? (
                                  <Pause className="w-5 h-5 fill-black text-black" />
                                ) : (
                                  <Play className="w-5 h-5 fill-black text-black translate-x-0.5" />
                                )}
                              </button>
                            </div>
                            <div className="flex flex-col min-w-0 text-right mt-0.5">
                              <span dir="auto" className={`font-bold text-[13px] truncate ${active ? 'text-spotify-green' : 'text-white'}`}>
                                {track.title}
                              </span>
                              <span dir="auto" className="text-xs text-[#b3b3b3] truncate">{track.artist}</span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                ))}

                {/* Section 3: תחנות מומלצות ולהיטים חמים (Matches Image 1) */}
                {homeFilter !== 'playlists' && (
                  <section className="cv-shelf flex flex-col gap-3">
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-xs text-[#b3b3b3] mb-0.5">מוזיקה ללא הפסקה על סמך האמנים והשירים האהובים עליכם.</p>
                        <h2 className="font-extrabold text-[22px] text-white tracking-tight">
                          מאגר שירים ולהיטים מומלצים ({trendingTracks.length})
                        </h2>
                      </div>
                      {trendingTracks.length > 20 && (
                        <button
                          onClick={() => setShowAllTrending(prev => !prev)}
                          className="text-xs font-bold text-spotify-green hover:underline"
                        >
                          {showAllTrending ? 'הצג פחות' : `הצג את כל ${trendingTracks.length} השירים`}
                        </button>
                      )}
                    </div>

                    {isTrendingLoading ? (
                      <div className="flex items-center justify-center p-12 text-[#b3b3b3] gap-3">
                        <Loader2 className="w-6 h-6 animate-spin text-spotify-green" />
                        <span className="text-sm">טוען מאגר שירים עשיר...</span>
                      </div>
                    ) : (
                      <div className="flex overflow-x-auto sm:grid sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4 no-scrollbar pb-1 -mx-4 px-4 sm:mx-0 sm:px-0">
                        {(showAllTrending ? trendingTracks : trendingTracks.slice(0, 25)).map((track, idx) => {
                          const active = isSameTrack(player.currentTrack, track);
                          const isSavedOffline = isTrackInIdSet(track, downloadedIds);
                          const isSavingOffline = isTrackInIdSet(track, downloadingIds) || isTrackInIdSet(track, queuedDownloadIds);
                          return (
                            <div
                              key={track.id || idx}
                              onClick={() => handlePlayTrack(track, trendingTracks, idx)}
                              className="w-[152px] sm:w-auto flex-shrink-0 sm:p-2.5 rounded-md sm:hover:bg-[#181818] flex flex-col gap-1.5 group cursor-pointer transition-all duration-200"
                            >
                              <div className="relative aspect-square w-full rounded-[6px] overflow-hidden bg-[#282828] shadow-md">
                                {track.thumbnail ? (
                                  <img src={track.thumbnail} alt="" loading="lazy" className="w-full h-full object-cover" />
                                ) : (
                                  <Music2 className="w-10 h-10 m-auto text-[#b3b3b3]" />
                                )}
                                <div className="absolute top-2 left-2 flex items-center gap-1">
                                  <button
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleDownloadTrack(track);
                                    }}
                                    title={isSavedOffline ? 'שמור אופליין ✓' : 'הורד להאזנה אופליין'}
                                    className={`w-7 h-7 rounded-full bg-black/70 backdrop-blur-sm flex items-center justify-center transition-opacity ${
                                      isSavedOffline || isSavingOffline
                                        ? 'opacity-100'
                                        : 'opacity-0 group-hover:opacity-100'
                                    }`}
                                  >
                                    {isSavingOffline ? (
                                      <Loader2 className="w-3.5 h-3.5 text-spotify-green animate-spin" />
                                    ) : isSavedOffline ? (
                                      <ArrowDownCircle className="w-4 h-4 fill-spotify-green text-black" />
                                    ) : (
                                      <ArrowDownCircle className="w-4 h-4 text-white hover:text-spotify-green" />
                                    )}
                                  </button>
                                  <button
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleOpenAddToPlaylist(track);
                                    }}
                                    title="הוסף לפלייליסט או צור פלייליסט"
                                    className="w-7 h-7 rounded-full bg-black/70 backdrop-blur-sm flex items-center justify-center text-white hover:text-spotify-green opacity-0 group-hover:opacity-100 transition-opacity"
                                  >
                                    <ListPlus className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                                <button
                                  className={`absolute bottom-2 right-2 w-11 h-11 rounded-full bg-spotify-green text-black flex items-center justify-center shadow-xl transition-all duration-200 hover:scale-105 ${
                                    active
                                      ? 'opacity-100 translate-y-0'
                                      : 'opacity-0 translate-y-2 group-hover:opacity-100 group-hover:translate-y-0'
                                  }`}
                                >
                                  {active && player.isLoading ? (
                                    <Loader2 className="w-5 h-5 animate-spin text-black" />
                                  ) : active && player.isPlaying ? (
                                    <Pause className="w-5 h-5 fill-black text-black" />
                                  ) : (
                                    <Play className="w-5 h-5 fill-black text-black translate-x-0.5" />
                                  )}
                                </button>
                              </div>
                              <div className="flex flex-col min-w-0 text-right mt-0.5">
                                <span dir="auto" className={`font-bold text-[13px] truncate ${active ? 'text-spotify-green' : 'text-white'}`}>
                                  {track.title}
                                </span>
                                <span dir="auto" className="text-xs text-[#b3b3b3] truncate">{track.artist}</span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </section>
                )}
              </div>
            )}

            {/* ==================== VIEW: SEARCH ==================== */}
            {currentView === 'search' && (() => {
              // 0ms Instant Local Preview: show local/catalog matches immediately while fresh YouTube results load!
              const displayedSearchPool = (searchResults.length > 0)
                ? searchResults
                : (isSearching && instantLocalMatches.length > 0 ? instantLocalMatches : []);
              const studioTracks = displayedSearchPool.filter(t => t.isOfficialAudio || t.isTopic || t.url?.includes('music.youtube.com'));
              const videoTracks = displayedSearchPool.filter(t => !(t.isOfficialAudio || t.isTopic || t.url?.includes('music.youtube.com')));
              const filteredResults = activeSearchFilter === 'studio'
                ? studioTracks
                : activeSearchFilter === 'videos'
                ? videoTracks
                : displayedSearchPool;
              const recentLowerSet = new Set(recentSearches.map(r => r.toLowerCase()));
              const trendingSuggestions = [
                'פאר טסי', 'עומר אדם', 'אושר כהן', 'טונה', 'עדן חסון',
                'רביד פלוטניק', 'יסמין מועלם', 'אייל גולן', 'The Weeknd', 'פסטיגל'
              ].filter(s => !recentLowerSet.has(s.toLowerCase()));

              return (
              <div className="flex flex-col gap-6 animate-fadeIn pb-28 md:pb-12">
                {/* Mobile Instant Suggestions Pill Strip while typing */}
                {searchQuery.trim().length >= 2 && searchSuggestions.length > 0 && (
                  <div className="md:hidden flex items-center gap-2 overflow-x-auto no-scrollbar -mx-1 px-1">
                    {searchSuggestions.slice(0, 5).map((sug) => (
                      <button
                        key={sug}
                        onClick={() => {
                          setSearchQuery(sug);
                          executeImmediateSearch(sug);
                        }}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#222] border border-white/10 text-xs font-medium text-white whitespace-nowrap active:scale-95"
                      >
                        <Search className="w-3 h-3 text-spotify-green" />
                        <span dir="auto">{sug}</span>
                      </button>
                    ))}
                  </div>
                )}

                {/* Search Quick Suggestions & Recent Searches when no query typed */}
                {!searchQuery.trim() && (
                  <div className="flex flex-col gap-6">
                    {/* Recent Searches */}
                    {recentSearches.length > 0 && (
                      <div className="flex flex-col gap-3">
                        <div className="flex items-center justify-between">
                          <h2 className="text-lg font-bold text-white flex items-center gap-2">
                            <Clock className="w-4 h-4 text-[#b3b3b3]" />
                            <span>חיפושים אחרונים</span>
                          </h2>
                          <button
                            onClick={clearAllRecentSearches}
                            className="text-xs font-semibold text-[#b3b3b3] hover:text-white transition-colors"
                          >
                            נקה הכל
                          </button>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {recentSearches.map((term, i) => (
                            <div
                              key={`${term}_${i}`}
                              onClick={() => {
                                setSearchQuery(term);
                                executeImmediateSearch(term);
                              }}
                              className="group flex items-center gap-2 bg-[#1f1f1f] hover:bg-[#2c2c2c] text-white text-xs font-medium px-3.5 py-2 rounded-full cursor-pointer transition-colors border border-white/[0.06] active:scale-95"
                            >
                              <span dir="auto" className="font-semibold">{term}</span>
                              <button
                                onClick={(e) => removeRecentSearch(term, e)}
                                className="w-4 h-4 rounded-full hover:bg-white/20 flex items-center justify-center text-[#888] hover:text-white transition-colors"
                                title="הסר מחיפושים אחרונים"
                              >
                                <X className="w-3 h-3" />
                              </button>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Trending / Hot Searches (deduplicated against Recent Searches) */}
                    {trendingSuggestions.length > 0 && (
                      <div className="flex flex-col gap-3">
                        <h2 className="text-lg font-bold text-white flex items-center gap-2">
                          <TrendingUp className="w-4 h-4 text-spotify-green" />
                          <span>חיפושים חמים</span>
                        </h2>
                        <div className="flex flex-wrap gap-2">
                          {trendingSuggestions.map((suggestion) => (
                            <button
                              key={suggestion}
                              onClick={() => {
                                setSearchQuery(suggestion);
                                executeImmediateSearch(suggestion);
                              }}
                              className="bg-[#181818] hover:bg-[#262626] border border-white/10 hover:border-white/25 text-[#e5e5e5] hover:text-white text-xs font-semibold px-3.5 py-2 rounded-full transition-all active:scale-95"
                            >
                              <span dir="auto">{suggestion}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Spotify-Style Skeleton Shimmer Loader while searching (only if no 0ms local matches exist) */}
                {isSearching && displayedSearchPool.length === 0 ? (
                  <div className="flex flex-col gap-5 animate-pulse">
                    <div className="flex items-center gap-2">
                      <div className="h-7 w-20 rounded-full bg-white/10" />
                      <div className="h-7 w-24 rounded-full bg-white/10" />
                      <div className="h-7 w-20 rounded-full bg-white/10" />
                    </div>
                    <div className="bg-[#181818] rounded-xl p-5 flex items-center gap-4">
                      <div className="w-24 h-24 rounded-lg bg-white/10 flex-shrink-0" />
                      <div className="flex flex-col gap-2.5 flex-1">
                        <div className="h-6 w-2/3 rounded bg-white/10" />
                        <div className="h-4 w-1/3 rounded bg-white/10" />
                      </div>
                    </div>
                    <div className="flex flex-col gap-2.5">
                      {[0, 1, 2, 3, 4].map((n) => (
                        <div key={n} className="flex items-center gap-3 px-3 py-2 rounded-lg bg-[#161616]">
                          <div className="w-10 h-10 rounded bg-white/10 flex-shrink-0" />
                          <div className="flex flex-col gap-2 flex-1">
                            <div className="h-3.5 w-1/2 rounded bg-white/10" />
                            <div className="h-3 w-1/4 rounded bg-white/10" />
                          </div>
                          <div className="h-3 w-8 rounded bg-white/10" />
                        </div>
                      ))}
                    </div>
                  </div>
                ) : displayedSearchPool.length > 0 ? (
                  <div className="flex flex-col gap-6">
                    {/* Meaningful Filter Pills & Play All Action */}
                    <div className="flex items-center gap-2 flex-wrap">
                      <button
                        onClick={() => setActiveSearchFilter('all')}
                        className={`px-4 py-1.5 rounded-full text-xs font-bold transition-all ${
                          activeSearchFilter === 'all'
                            ? 'bg-white text-black shadow-md'
                            : 'bg-[#222222] text-[#b3b3b3] hover:text-white hover:bg-[#2c2c2c]'
                        }`}
                      >
                        הכל ({displayedSearchPool.length})
                      </button>
                      {studioTracks.length > 0 && (
                        <button
                          onClick={() => setActiveSearchFilter('studio')}
                          className={`px-4 py-1.5 rounded-full text-xs font-bold transition-all flex items-center gap-1.5 ${
                            activeSearchFilter === 'studio'
                              ? 'bg-white text-black shadow-md'
                              : 'bg-[#222222] text-[#b3b3b3] hover:text-white hover:bg-[#2c2c2c]'
                          }`}
                        >
                          <Disc3 className="w-3.5 h-3.5" />
                          <span>אולפן רשמי ({studioTracks.length})</span>
                        </button>
                      )}
                      {videoTracks.length > 0 && (
                        <button
                          onClick={() => setActiveSearchFilter('videos')}
                          className={`px-4 py-1.5 rounded-full text-xs font-bold transition-all flex items-center gap-1.5 ${
                            activeSearchFilter === 'videos'
                              ? 'bg-white text-black shadow-md'
                              : 'bg-[#222222] text-[#b3b3b3] hover:text-white hover:bg-[#2c2c2c]'
                          }`}
                        >
                          <Film className="w-3.5 h-3.5" />
                          <span>קליפים ({videoTracks.length})</span>
                        </button>
                      )}
                      {isSearching && (
                        <Loader2 className="w-4 h-4 animate-spin text-spotify-green mr-1" />
                      )}
                      <button
                        onClick={() => filteredResults.length > 0 && handlePlayTrack(filteredResults[0], filteredResults, 0)}
                        className="mr-auto px-4 py-1.5 rounded-full bg-spotify-green text-black hover:scale-105 active:scale-95 transition-all text-xs font-bold flex items-center gap-1.5 shadow-lg"
                      >
                        <Play className="w-3.5 h-3.5 fill-black" />
                        <span>נגן הכל</span>
                      </button>
                    </div>

                    {/* Top Result + Top 4 Songs layout (adapts cleanly to <main> width so titles NEVER crush!) */}
                    {activeSearchFilter === 'all' && filteredResults.length > 0 && (
                      <div className={`grid grid-cols-1 gap-6 ${showNowPlayingPanel ? '2xl:grid-cols-12' : 'lg:grid-cols-12'}`}>
                        {/* Top Result Hero Card ("התוצאה העליונה") */}
                        <div className={`${showNowPlayingPanel ? '2xl:col-span-5' : 'lg:col-span-5'} flex flex-col gap-3`}>
                          <h2 className="text-xl font-bold text-white">התוצאה העליונה</h2>
                          {(() => {
                            const topTrack = filteredResults[0];
                            const isCurrent = isSameTrack(player.currentTrack, topTrack);
                            const isCurrentPlaying = isCurrent && player.isPlaying;
                            const isCurrentLoading = isCurrent && player.isLoading;
                            const topLiked = isTrackLiked(topTrack);
                            const topDownloaded = isTrackInIdSet(topTrack, downloadedIds);
                            const topDownloading = isTrackInIdSet(topTrack, downloadingIds) || isTrackInIdSet(topTrack, queuedDownloadIds);
                            return (
                              <div
                                onClick={() => handlePlayTrack(topTrack, filteredResults, 0)}
                                className="relative group bg-gradient-to-br from-[#232323] via-[#1a1a1a] to-[#151515] hover:from-[#2b2b2b] hover:to-[#1f1f1f] border border-white/[0.06] p-5 rounded-xl transition-all duration-200 cursor-pointer flex flex-row 2xl:flex-col items-center 2xl:items-start gap-4 min-h-[136px] 2xl:min-h-[220px] shadow-lg"
                              >
                                <div className="w-24 h-24 md:w-28 md:h-28 rounded-lg bg-[#282828] overflow-hidden flex-shrink-0 shadow-2xl">
                                  {topTrack.thumbnail ? (
                                    <img
                                      src={topTrack.thumbnail}
                                      alt={topTrack.title}
                                      decoding="async"
                                      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                                      onError={(e) => {
                                        e.target.style.display = 'none';
                                      }}
                                    />
                                  ) : (
                                    <div className="w-full h-full flex items-center justify-center">
                                      <Music2 className="w-10 h-10 text-[#b3b3b3]" />
                                    </div>
                                  )}
                                </div>

                                <div className="flex flex-col min-w-0 flex-1 text-right gap-1.5">
                                  <h3 dir="auto" className="text-xl md:text-2xl font-extrabold text-white truncate leading-tight">
                                    {topTrack.title}
                                  </h3>
                                  <div className="flex items-center gap-2 flex-wrap text-sm text-[#b3b3b3]">
                                    <span dir="auto" className="font-semibold text-white/90 truncate max-w-[200px]">
                                      {topTrack.artist || 'אמן לא ידוע'}
                                    </span>
                                    <span className="bg-black/40 border border-white/10 text-[11px] font-bold px-2.5 py-0.5 rounded-full text-white/90">
                                      {topTrack.isOfficialAudio || topTrack.isTopic ? 'אולפן רשמי' : 'שיר'}
                                    </span>
                                  </div>

                                  {/* Direct quick actions right on Top Result */}
                                  <div className="flex items-center gap-2 mt-2" onClick={(e) => e.stopPropagation()}>
                                    <button
                                      onClick={() => handlePlayTrack(topTrack, filteredResults, 0)}
                                      className="h-9 px-4 rounded-full bg-spotify-green hover:bg-spotify-green-hover text-black font-extrabold text-xs flex items-center gap-1.5 shadow-md hover:scale-105 active:scale-95 transition-transform"
                                    >
                                      {isCurrentLoading ? (
                                        <Loader2 className="w-4 h-4 animate-spin text-black" />
                                      ) : isCurrentPlaying ? (
                                        <Pause className="w-4 h-4 fill-black" />
                                      ) : (
                                        <Play className="w-4 h-4 fill-black translate-x-0.5" />
                                      )}
                                      <span>{isCurrentPlaying ? 'השהה' : 'נגן'}</span>
                                    </button>
                                    <button
                                      onClick={() => handleToggleLike(topTrack)}
                                      title={topLiked ? 'הסר ממועדפים' : 'שמור במועדפים'}
                                      className={`w-9 h-9 rounded-full flex items-center justify-center transition-all ${
                                        topLiked ? 'bg-spotify-green/20 text-spotify-green' : 'bg-white/10 hover:bg-white/20 text-white'
                                      }`}
                                    >
                                      <Heart className={`w-4 h-4 ${topLiked ? 'fill-spotify-green' : ''}`} />
                                    </button>
                                    <button
                                      onClick={() => !topDownloaded && !topDownloading && handleDownloadTrack(topTrack)}
                                      title={topDownloaded ? 'שמור אופליין' : 'הורד לאופליין'}
                                      className="w-9 h-9 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center text-white transition-all"
                                    >
                                      {topDownloading ? (
                                        <Loader2 className="w-4 h-4 text-spotify-green animate-spin" />
                                      ) : topDownloaded ? (
                                        <ArrowDownCircle className="w-4 h-4 fill-spotify-green text-black" />
                                      ) : (
                                        <ArrowDownCircle className="w-4 h-4" />
                                      )}
                                    </button>
                                    <button
                                      onClick={() => handleOpenAddToPlaylist(topTrack)}
                                      title="הוסף לפלייליסט"
                                      className="w-9 h-9 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center text-white transition-all"
                                    >
                                      <ListPlus className="w-4 h-4" />
                                    </button>
                                  </div>
                                </div>
                              </div>
                            );
                          })()}
                        </div>

                        {/* Top 4 Songs List ("שירים") */}
                        <div className={`${showNowPlayingPanel ? '2xl:col-span-7' : 'lg:col-span-7'} flex flex-col gap-3`}>
                          <h2 className="text-xl font-bold text-white">שירים מובילים</h2>
                          <div className="flex flex-col">
                            {filteredResults.slice(0, 4).map((track, idx) => (
                              <TrackRow
                                key={track.id || idx}
                                index={idx}
                                compact={true}
                                track={track}
                                isCurrentTrack={isSameTrack(player.currentTrack, track)}
                                isPlaying={player.isPlaying}
                                isLoading={player.isLoading}
                                onPlay={(t) => handlePlayTrack(t, filteredResults, idx)}
                                isLiked={isTrackLiked(track)}
                                onToggleLike={handleToggleLike}
                                isDownloaded={isTrackInIdSet(track, downloadedIds)}
                                isDownloading={isTrackInIdSet(track, downloadingIds)}
                                isQueuedDownload={isTrackInIdSet(track, queuedDownloadIds)}
                                downloadProgress={
                                  downloadProgress[track.id] ||
                                  downloadProgress[track.streamableId] ||
                                  downloadProgress[track.originalId] ||
                                  0
                                }
                                onDownload={handleDownloadTrack}
                                onOpenAddToPlaylist={handleOpenAddToPlaylist}
                              />
                            ))}
                          </div>
                        </div>
                      </div>
                    )}

                    {/* All / More Results */}
                    {((activeSearchFilter === 'all' && filteredResults.length > 4) || activeSearchFilter !== 'all') && (
                      <div className="flex flex-col gap-2 mt-1">
                        <h2 className="text-xl font-bold text-white px-2">
                          {activeSearchFilter === 'studio'
                            ? 'שירי אולפן רשמיים'
                            : activeSearchFilter === 'videos'
                            ? 'קליפים וביצועים'
                            : 'תוצאות נוספות'}
                        </h2>
                        <div className="flex flex-col">
                          {(activeSearchFilter !== 'all' ? filteredResults : filteredResults.slice(4)).map((track, idx) => {
                            const actualIdx = activeSearchFilter !== 'all' ? idx : idx + 4;
                            return (
                              <TrackRow
                                key={track.id || actualIdx}
                                index={actualIdx}
                                track={track}
                                isCurrentTrack={isSameTrack(player.currentTrack, track)}
                                isPlaying={player.isPlaying}
                                isLoading={player.isLoading}
                                onPlay={(t) => handlePlayTrack(t, filteredResults, actualIdx)}
                                isLiked={isTrackLiked(track)}
                                onToggleLike={handleToggleLike}
                                isDownloaded={isTrackInIdSet(track, downloadedIds)}
                                isDownloading={isTrackInIdSet(track, downloadingIds)}
                                isQueuedDownload={isTrackInIdSet(track, queuedDownloadIds)}
                                downloadProgress={
                                  downloadProgress[track.id] ||
                                  downloadProgress[track.streamableId] ||
                                  downloadProgress[track.originalId] ||
                                  0
                                }
                                onDownload={handleDownloadTrack}
                                onOpenAddToPlaylist={handleOpenAddToPlaylist}
                              />
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                ) : searchQuery.trim() ? (
                  <div className="flex flex-col items-center justify-center py-20 text-center gap-3">
                    <div className="w-16 h-16 rounded-full bg-[#1e1e1e] flex items-center justify-center text-[#888]">
                      <Search className="w-8 h-8" />
                    </div>
                    <h3 className="text-xl font-bold text-white">לא נמצאו תוצאות עבור &quot;{searchQuery}&quot;</h3>
                    <p className="text-sm text-[#b3b3b3] max-w-sm">
                      ודאו שאין שגיאות כתיב, או נסו לחפש שיר אחר, שם אמן או סגנון מוזיקלי ביוטיוב.
                    </p>
                    <button
                      onClick={() => setSearchQuery('')}
                      className="mt-2 px-6 py-2.5 rounded-full bg-white text-black font-bold text-xs hover:scale-105 active:scale-95 transition-all shadow-md"
                    >
                      נקה חיפוש
                    </button>
                  </div>
                ) : (
                  <div className="flex flex-col gap-3 mt-1">
                    <h2 className="font-bold text-lg text-white">עיון בכל הקטגוריות</h2>
                    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3.5">
                      {BROWSE_CATEGORIES.map((cat, idx) => {
                        const CatIcon = cat.icon || Music2;
                        return (
                          <div
                            key={cat.title}
                            onClick={() => {
                              setSearchQuery(cat.query);
                              executeImmediateSearch(cat.query);
                            }}
                            className={`${cat.color} h-24 sm:h-28 rounded-xl p-4 relative overflow-hidden cursor-pointer hover:scale-[1.02] hover:brightness-110 active:scale-[0.98] transition-all duration-200 shadow-lg border border-white/10`}
                          >
                            <span className="font-extrabold text-[15px] sm:text-base text-white leading-snug block max-w-[78%] text-right drop-shadow-sm">
                              {cat.title}
                            </span>
                            <div className="w-16 h-16 rounded-xl shadow-[0_8px_20px_rgba(0,0,0,0.45)] bg-black/25 backdrop-blur-[2px] border border-white/10 absolute -bottom-2.5 -left-2.5 rotate-[22deg] flex items-center justify-center">
                              <CatIcon className="w-7 h-7 text-white/85" />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
              );
            })()}

            {/* ==================== VIEW: YOUR LIBRARY ==================== */}
            {currentView === 'library' && (
              <div className="flex flex-col gap-4 animate-fadeIn">
                <div className="flex items-center justify-between gap-2 pb-1">
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => handleCreatePlaylist(`פלייליסט מס׳ ${playlists.length + 1} שלי`)}
                      className="px-3.5 py-1.5 rounded-full bg-[#2a2a2a] hover:bg-[#383838] text-white text-xs font-semibold flex items-center gap-1.5"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>פלייליסט חדש</span>
                    </button>
                    <button
                      onClick={() => setIsImportModalOpen(true)}
                      className="px-3.5 py-1.5 rounded-full bg-[#2a2a2a] hover:bg-[#383838] text-spotify-green text-xs font-semibold flex items-center gap-1.5"
                    >
                      <PlusCircle className="w-3.5 h-3.5" />
                      <span>ייבוא מספוטיפיי</span>
                    </button>
                  </div>

                  <button
                    onClick={() => setLibraryLayout(prev => (prev === 'list' ? 'grid' : 'list'))}
                    className="p-1.5 text-[#b3b3b3] hover:text-white"
                    title="החלף תצוגה"
                  >
                    {libraryLayout === 'list' ? <LayoutGrid className="w-5 h-5" /> : <List className="w-5 h-5" />}
                  </button>
                </div>

                {libraryLayout === 'list' ? (
                  <div className="flex flex-col gap-1">
                    {/* Pinned: שירים שאהבתם */}
                    <div
                      onClick={() => setCurrentView('liked')}
                      className="flex items-center gap-3.5 p-2 rounded-md hover:bg-[#1f1f1f] active:bg-[#1f1f1f] cursor-pointer transition-colors"
                    >
                      <div className="w-16 h-16 rounded-[4px] bg-gradient-to-br from-[#450af5] via-[#8e8ee5] to-[#c4efd9] flex items-center justify-center text-white flex-shrink-0 shadow">
                        <Heart className="w-7 h-7 fill-white" />
                      </div>
                      <div className="flex flex-col min-w-0 flex-1 text-right">
                        <span className="text-base font-semibold text-white truncate">שירים שאהבתם</span>
                        <div className="flex items-center gap-1.5 text-[13px] text-[#b3b3b3] mt-0.5">
                          <Pin className="w-3.5 h-3.5 fill-spotify-green text-spotify-green rotate-45 flex-shrink-0" />
                          <span>פלייליסט • {likedSongs.length} שירים</span>
                        </div>
                      </div>
                    </div>

                    {/* Offline Downloads */}
                    <div
                      onClick={() => setCurrentView('offline')}
                      className="flex items-center gap-3.5 p-2 rounded-md hover:bg-[#1f1f1f] active:bg-[#1f1f1f] cursor-pointer transition-colors"
                    >
                      <div className="w-16 h-16 rounded-[4px] bg-gradient-to-br from-emerald-700 to-teal-900 flex items-center justify-center flex-shrink-0 shadow">
                        <ArrowDownCircle className="w-7 h-7 fill-spotify-green text-black" />
                      </div>
                      <div className="flex flex-col min-w-0 flex-1 text-right">
                        <span className="text-base font-semibold text-white truncate">הורדות אופליין</span>
                        <span className="text-[13px] text-[#b3b3b3] truncate mt-0.5">
                          שמורים במכשיר • {downloadedTracksCount} שירים
                        </span>
                      </div>
                    </div>

                    {/* Playlists with 2x2 Collages */}
                    {playlists.map((pl) => (
                      <div
                        key={pl.id}
                        onClick={() => {
                          setSelectedPlaylistId(pl.id);
                          setCurrentView('playlist');
                        }}
                        className="flex items-center gap-3.5 p-2 rounded-md hover:bg-[#1f1f1f] active:bg-[#1f1f1f] cursor-pointer transition-colors"
                      >
                        <PlaylistThumb playlist={pl} className="w-16 h-16 rounded-[4px] shadow" />
                        <div className="flex flex-col min-w-0 flex-1 text-right">
                          <span className="text-base font-semibold text-white truncate">{pl.title}</span>
                          <span className="text-[13px] text-[#b3b3b3] truncate mt-0.5">
                            {pl.type === 'album' ? 'אלבום' : 'פלייליסט'} • {pl.tracks?.length || 0} שירים
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4">
                    <div
                      onClick={() => setCurrentView('liked')}
                      className="flex flex-col gap-2 cursor-pointer group"
                    >
                      <div className="aspect-square rounded-[6px] bg-gradient-to-br from-[#450af5] via-[#8e8ee5] to-[#c4efd9] flex items-center justify-center shadow-lg">
                        <Heart className="w-14 h-14 fill-white text-white" />
                      </div>
                      <span className="font-bold text-sm text-white truncate">שירים שאהבתם</span>
                      <span className="text-xs text-[#b3b3b3]">פלייליסט • {likedSongs.length} שירים</span>
                    </div>

                    {playlists.map((pl) => (
                      <div
                        key={pl.id}
                        onClick={() => {
                          setSelectedPlaylistId(pl.id);
                          setCurrentView('playlist');
                        }}
                        className="flex flex-col gap-2 cursor-pointer group"
                      >
                        <PlaylistThumb playlist={pl} className="aspect-square w-full rounded-[6px] shadow-lg" />
                        <span className="font-bold text-sm text-white truncate">{pl.title}</span>
                        <span className="text-xs text-[#b3b3b3]">{pl.tracks?.length || 0} שירים</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* ==================== VIEW: LIKED SONGS ==================== */}
            {isLikedPlaylist && (
              <Suspense fallback={<ViewFallback />}>
                <PlaylistView
                  playlist={likedPlaylistObj}
                  currentTrack={player.currentTrack}
                  isPlaying={player.isPlaying}
                  isLoading={player.isLoading}
                  onPlayTrack={handlePlayTrack}
                  onTogglePlay={player.togglePlay}
                  likedSongs={likedSongs}
                  isTrackLiked={isTrackLiked}
                  onToggleLike={handleToggleLike}
                  downloadedIds={downloadedIds}
                  downloadingIds={downloadingIds}
                  queuedDownloadIds={queuedDownloadIds}
                  downloadProgress={downloadProgress}
                  onDownloadTrack={handleDownloadTrack}
                  onDownloadBatch={handleDownloadBatch}
                  onOpenAddToPlaylist={handleOpenAddToPlaylist}
                  shuffleMode={player.shuffleMode}
                  onToggleShuffle={handleToggleShuffle}
                  onPlayShuffled={handlePlayShuffled}
                  onReorderTracks={handleReorderLiked}
                  onBack={() => setCurrentView('home')}
                />
              </Suspense>
            )}

            {/* ==================== VIEW: SPECIFIC PLAYLIST ==================== */}
            {currentView === 'playlist' && activePlaylist && (
              <Suspense fallback={<ViewFallback />}>
                <PlaylistView
                  playlist={activePlaylist}
                  currentTrack={player.currentTrack}
                  isPlaying={player.isPlaying}
                  isLoading={player.isLoading}
                  onPlayTrack={handlePlayTrack}
                  onTogglePlay={player.togglePlay}
                  likedSongs={likedSongs}
                  isTrackLiked={isTrackLiked}
                  onToggleLike={handleToggleLike}
                  onDeletePlaylist={handleDeletePlaylist}
                  downloadedIds={downloadedIds}
                  downloadingIds={downloadingIds}
                  queuedDownloadIds={queuedDownloadIds}
                  downloadProgress={downloadProgress}
                  onDownloadTrack={handleDownloadTrack}
                  onDownloadBatch={handleDownloadBatch}
                  onOpenAddToPlaylist={handleOpenAddToPlaylist}
                  onRemoveTrackFromPlaylist={handleRemoveTrackFromPlaylist}
                  shuffleMode={player.shuffleMode}
                  onToggleShuffle={handleToggleShuffle}
                  onPlayShuffled={handlePlayShuffled}
                  onReorderTracks={(newTracks) => handleReorderPlaylist(activePlaylist.id, newTracks)}
                  onRenamePlaylist={(newTitle) => handleRenamePlaylist(activePlaylist.id, newTitle)}
                  onBack={() => setCurrentView('home')}
                />
              </Suspense>
            )}

            {/* ==================== VIEW: OFFLINE DOWNLOADS ==================== */}
            {currentView === 'offline' && (
              <Suspense fallback={<ViewFallback />}>
                <OfflineView
                  currentTrack={player.currentTrack}
                  isPlaying={player.isPlaying}
                  isLoading={player.isLoading}
                  onPlayTrack={handlePlayTrack}
                  onTogglePlay={player.togglePlay}
                  likedSongs={likedSongs}
                  isTrackLiked={isTrackLiked}
                  onToggleLike={handleToggleLike}
                  onTrackDeleted={refreshDownloads}
                  shuffleMode={player.shuffleMode}
                  onToggleShuffle={handleToggleShuffle}
                  onPlayShuffled={handlePlayShuffled}
                  downloadedCount={downloadedTracksCount}
                  downloadedIds={downloadedIds}
                  activeDownloads={activeDownloadTracks}
                  queuedDownloadsCount={downloadQueueRef.current.length}
                  downloadProgress={downloadProgress}
                  playlists={playlists}
                  onOpenAddToPlaylist={handleOpenAddToPlaylist}
                  onCreatePlaylistFromOffline={handleCreatePlaylistFromOffline}
                  onSelectPlaylist={(id) => {
                    setSelectedPlaylistId(id);
                    setCurrentView('playlist');
                  }}
                  onBack={() => setCurrentView('home')}
                />
              </Suspense>
            )}

            {/* ==================== VIEW: ANALYTICS ==================== */}
            {currentView === 'analytics' && (
              <Suspense fallback={<ViewFallback />}>
                <AnalyticsView />
              </Suspense>
            )}
          </div>
        </main>

        {/* ==================== Column 3 (Left in RTL): DESKTOP NOW PLAYING + LYRICS PREVIEW PANEL (Exact Match to Image 1) ==================== */}
        {showNowPlayingPanel && player.currentTrack && (
          <aside className="hidden xl:flex flex-col w-[300px] 2xl:w-[340px] flex-shrink-0 bg-[#121212] rounded-lg overflow-y-auto no-scrollbar p-4 gap-4 select-none">
            {/* Panel Header: Current Playlist / Source Name */}
            <div className="flex items-center justify-between">
              <span className="font-bold text-sm text-white truncate">
                {activePlaylist?.title || player.currentTrack.album || 'שירים שאהבתם'}
              </span>
              <button
                onClick={() => setShowNowPlayingPanel(false)}
                className="p-1 text-[#b3b3b3] hover:text-white rounded-full"
                title="סגור פאנל"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Large Square Track Cover (flex-shrink-0 preserves exact 1:1 Spotify square art!) */}
            <div
              onClick={() => setIsFullscreenPlayerOpen(true)}
              className="aspect-square w-full flex-shrink-0 rounded-[8px] overflow-hidden bg-[#282828] shadow-[0_12px_32px_rgba(0,0,0,0.6)] cursor-pointer"
            >
              {player.currentTrack.thumbnail ? (
                <img src={player.currentTrack.thumbnail} alt="" className="w-full h-full object-cover" />
              ) : (
                <div className="w-full h-full flex items-center justify-center text-[#b3b3b3]">
                  <Music2 className="w-16 h-16" />
                </div>
              )}
            </div>

            {/* Song Title & Artist on Right + Offline & Playlist & Like Actions on Left */}
            <div className="flex items-center justify-between gap-2">
              <div className="flex flex-col min-w-0 flex-1 text-right">
                <span className="text-xl font-extrabold text-white truncate hover:underline cursor-pointer">
                  {player.currentTrack.title}
                </span>
                <span className="text-sm text-[#b3b3b3] truncate mt-0.5">
                  {player.currentTrack.artist}
                </span>
              </div>

              <div className="flex items-center gap-1.5 flex-shrink-0">
                <button
                  onClick={() => handleDownloadTrack(player.currentTrack)}
                  className="p-1 text-[#b3b3b3] hover:text-spotify-green transition-transform active:scale-95"
                  title={isTrackInIdSet(player.currentTrack, downloadedIds) ? 'שמור באופליין ✓' : 'הורד לאופליין'}
                >
                  {isTrackInIdSet(player.currentTrack, downloadingIds) || isTrackInIdSet(player.currentTrack, queuedDownloadIds) ? (
                    <Loader2 className="w-5 h-5 text-spotify-green animate-spin" />
                  ) : isTrackInIdSet(player.currentTrack, downloadedIds) ? (
                    <ArrowDownCircle className="w-5 h-5 fill-spotify-green text-black" />
                  ) : (
                    <ArrowDownCircle className="w-5 h-5" />
                  )}
                </button>

                <button
                  onClick={() => handleOpenAddToPlaylist(player.currentTrack)}
                  className="p-1 text-[#b3b3b3] hover:text-spotify-green transition-transform active:scale-95"
                  title="הוסף לפלייליסט"
                >
                  <ListPlus className="w-5 h-5" />
                </button>

                <button
                  onClick={() => handleToggleLike(player.currentTrack)}
                  className="transition-transform active:scale-125"
                  title={isCurrentLiked ? 'הסר משירים שאהבתם' : 'הוסף לשירים שאהבתם'}
                >
                  {isCurrentLiked ? (
                    <span className="w-6 h-6 rounded-full bg-spotify-green text-black flex items-center justify-center shadow">
                      <Check className="w-3.5 h-3.5 stroke-[3.5]" />
                    </span>
                  ) : (
                    <PlusCircle className="w-6 h-6 text-[#b3b3b3] hover:text-white" />
                  )}
                </button>
              </div>
            </div>

            {/* Purple Live Lyrics Preview Card (isolated leaf subscriber: 0 App re-renders!) */}
            <LyricsPreviewCard
              lyricsData={lyricsData}
              subscribeCurrentTime={player.subscribeCurrentTime}
              getCurrentTime={player.getCurrentTime}
              trackTitle={player.currentTrack.title}
              onOpenLyrics={() => setIsLyricsOpen(true)}
            />

            {/* Next in Queue / Related Card */}
            {player.queue && player.queue.length > 1 && (
              <div className="w-full rounded-xl bg-[#1f1f1f] p-3.5 flex flex-col gap-2.5">
                <div className="flex items-center justify-between text-xs font-bold">
                  <span className="text-white">הבא בתור</span>
                  <span className="text-[#b3b3b3]">{player.currentTrack.artist}</span>
                </div>
                {player.queue
                  .slice(player.queueIndex + 1, player.queueIndex + 3)
                  .map((nextT, idx) => (
                    <div
                      key={nextT.id || idx}
                      onClick={() => handlePlayTrack(nextT)}
                      className="flex items-center gap-2.5 p-1.5 rounded-md hover:bg-white/10 cursor-pointer transition-colors"
                    >
                      <div className="w-10 h-10 rounded-[4px] bg-[#282828] overflow-hidden flex-shrink-0">
                        {nextT.thumbnail ? (
                          <img src={nextT.thumbnail} alt="" className="w-full h-full object-cover" />
                        ) : (
                          <Music2 className="w-4 h-4 m-3 text-[#b3b3b3]" />
                        )}
                      </div>
                      <div className="flex flex-col min-w-0 flex-1 text-right">
                        <span className="text-xs font-bold text-white truncate">{nextT.title}</span>
                        <span className="text-[11px] text-[#b3b3b3] truncate">{nextT.artist}</span>
                      </div>
                    </div>
                  ))}
              </div>
            )}
          </aside>
        )}
      </div>

      {/* Bottom Area: Fixed on mobile above Android nav bar, in-flow on desktop */}
      <div className="md:contents fixed bottom-0 inset-x-0 z-40 flex flex-col pointer-events-none pb-[env(safe-area-inset-bottom)]">
        <div className="pointer-events-auto w-full">
          <PlayerBar
            currentTrack={player.currentTrack}
            isPlaying={player.isPlaying}
            isLoading={player.isLoading}
            subscribeCurrentTime={player.subscribeCurrentTime}
            getCurrentTime={player.getCurrentTime}
            duration={player.duration}
            volume={player.volume}
            isMuted={player.isMuted}
            isShuffle={player.isShuffle}
            shuffleMode={player.shuffleMode}
            repeatMode={player.repeatMode}
            onTogglePlay={player.togglePlay}
            onNext={player.nextTrack}
            onPrev={player.prevTrack}
            onSeek={player.seek}
            onSetVolume={player.setVolume}
            onToggleMute={player.toggleMute}
            onToggleShuffle={handleToggleShuffle}
            onToggleRepeat={player.toggleRepeat}
            isLiked={isCurrentLiked}
            onToggleLike={handleToggleLike}
            isDownloaded={isTrackInIdSet(player.currentTrack, downloadedIds)}
            isDownloading={
              isTrackInIdSet(player.currentTrack, downloadingIds) ||
              isTrackInIdSet(player.currentTrack, queuedDownloadIds)
            }
            onDownloadTrack={handleDownloadTrack}
            onOpenAddToPlaylist={handleOpenAddToPlaylist}
            onOpenLyrics={() => setIsLyricsOpen(true)}
            onOpenFullscreen={() => setIsFullscreenPlayerOpen(true)}
            onOpenMiniPlayer={handleToggleMiniPlayer}
            onOpenQueue={() => setIsQueueOpen(true)}
            showNowPlayingPanel={showNowPlayingPanel}
            onToggleNowPlayingPanel={() => setShowNowPlayingPanel(prev => !prev)}
          />
        </div>

        <div className="pointer-events-auto w-full">
          <MobileNav
            currentView={currentView}
            setCurrentView={setCurrentView}
            openImportModal={() => setIsImportModalOpen(true)}
            setSelectedPlaylistId={setSelectedPlaylistId}
          />
        </div>
      </div>

      {/* Lazy-Loaded Fullscreen Player & Modals (0 KB in initial bundle, 0 mounts when closed!) */}
      <Suspense fallback={null}>
        {isFullscreenPlayerOpen && (
          <FullscreenPlayer
            isOpen={isFullscreenPlayerOpen}
            onClose={() => setIsFullscreenPlayerOpen(false)}
            currentTrack={player.currentTrack}
            volume={player.volume}
            isMuted={player.isMuted}
            onVolumeChange={player.setVolume}
            onToggleMute={player.toggleMute}
            onOpenQueue={() => setIsQueueOpen(true)}
            isPlaying={player.isPlaying}
            subscribeCurrentTime={player.subscribeCurrentTime}
            getCurrentTime={player.getCurrentTime}
            duration={player.duration}
            onTogglePlay={player.togglePlay}
            onNext={player.nextTrack}
            onPrev={player.prevTrack}
            onSeek={player.seek}
            isShuffle={player.isShuffle}
            shuffleMode={player.shuffleMode}
            onToggleShuffle={handleToggleShuffle}
            repeatMode={player.repeatMode}
            onToggleRepeat={player.toggleRepeat}
            isLiked={isCurrentLiked}
            onToggleLike={handleToggleLike}
            isDownloaded={isTrackInIdSet(player.currentTrack, downloadedIds)}
            isDownloading={
              isTrackInIdSet(player.currentTrack, downloadingIds) ||
              isTrackInIdSet(player.currentTrack, queuedDownloadIds)
            }
            onDownloadTrack={handleDownloadTrack}
            onOpenAddToPlaylist={handleOpenAddToPlaylist}
            onOpenLyrics={() => {
              setIsFullscreenPlayerOpen(false);
              setIsLyricsOpen(true);
            }}
            lyricsData={lyricsData}
            queue={player.queue}
            queueIndex={player.queueIndex}
            onPlayTrack={handlePlayTrack}
          />
        )}

        {isLyricsOpen && (
          <SyncedLyrics
            lyricsData={lyricsData}
            subscribeCurrentTime={player.subscribeCurrentTime}
            getCurrentTime={player.getCurrentTime}
            duration={player.duration}
            isPlaying={player.isPlaying}
            isLoading={player.isLoading}
            onSeek={player.seek}
            onTogglePlay={player.togglePlay}
            onNext={player.nextTrack}
            onPrev={player.prevTrack}
            isShuffle={player.isShuffle}
            shuffleMode={player.shuffleMode}
            onToggleShuffle={handleToggleShuffle}
            isLiked={isCurrentLiked}
            onToggleLike={handleToggleLike}
            onClose={() => setIsLyricsOpen(false)}
            currentTrack={player.currentTrack}
          />
        )}

        {isImportModalOpen && (
          <ImportModal
            isOpen={isImportModalOpen}
            onClose={() => setIsImportModalOpen(false)}
            onPlaylistImported={handlePlaylistImported}
            onLibraryRestored={handleLibraryRestored}
            showToast={showToast}
          />
        )}

        {isQueueOpen && (
          <QueueModal
            isOpen={isQueueOpen}
            onClose={() => setIsQueueOpen(false)}
            currentTrack={player.currentTrack}
            queue={player.queue}
            queueIndex={player.queueIndex}
            isPlaying={player.isPlaying}
            onPlayTrack={handlePlayTrack}
            onRemoveFromQueue={player.removeFromQueue}
            onMoveInQueue={player.moveInQueue}
            onClearQueue={player.clearQueue}
          />
        )}

        {Boolean(trackForAddToPlaylist) && (
          <AddToPlaylistModal
            isOpen={!!trackForAddToPlaylist}
            track={trackForAddToPlaylist}
            onClose={handleCloseAddToPlaylist}
            playlists={playlists}
            onAddToPlaylist={handleAddToPlaylist}
            onCreatePlaylist={handleCreatePlaylist}
          />
        )}

        {isServerModalOpen && (
          <ServerSettingsModal
            isOpen={isServerModalOpen}
            onClose={() => setIsServerModalOpen(false)}
            showToast={showToast}
          />
        )}
      </Suspense>

      {/* Floating Live Offline Download Progress Pill */}
      {(activeDownloadTracks.length > 0 || queuedDownloadIds.size > 0) && currentView !== 'offline' && (
        <div
          onClick={() => setCurrentView('offline')}
          className="fixed bottom-32 md:bottom-24 right-4 z-[90] bg-[#182820]/95 backdrop-blur-md border border-spotify-green/40 rounded-xl px-3.5 py-2.5 shadow-2xl cursor-pointer hover:bg-[#1e3329] transition-all flex flex-col gap-1.5 w-64 sm:w-72"
        >
          <div className="flex items-center justify-between text-xs">
            <div className="flex items-center gap-1.5 text-spotify-green font-bold truncate">
              <Loader2 className="w-3.5 h-3.5 animate-spin flex-shrink-0" />
              <span className="truncate">
                {activeDownloadTracks[0] ? `מוריד: ${activeDownloadTracks[0].title}` : 'מכין הורדה לאופליין...'}
              </span>
            </div>
            <span className="text-[11px] font-mono font-bold text-spotify-green flex-shrink-0 mr-1">
              {activeDownloadTracks[0]
                ? `${
                    downloadProgress[activeDownloadTracks[0].id] ||
                    downloadProgress[activeDownloadTracks[0].streamableId] ||
                    downloadProgress[activeDownloadTracks[0].originalId] ||
                    5
                  }%`
                : ''}
            </span>
          </div>
          <div className="w-full h-1.5 bg-white/10 rounded-full overflow-hidden">
            <div
              className="h-full bg-spotify-green transition-all duration-200 rounded-full"
              style={{
                width: `${
                  activeDownloadTracks[0]
                    ? downloadProgress[activeDownloadTracks[0].id] ||
                      downloadProgress[activeDownloadTracks[0].streamableId] ||
                      downloadProgress[activeDownloadTracks[0].originalId] ||
                      5
                    : 5
                }%`
              }}
            />
          </div>
          {downloadQueueRef.current.length > 0 && (
            <span className="text-[10px] text-[#b3b3b3] text-right">
              עוד {downloadQueueRef.current.length} שירים ממתינים בתור להורדה • לחץ לצפייה
            </span>
          )}
        </div>
      )}

      {/* Spotify Bottom Toast Notification */}
      {toastMessage && (
        <div className="fixed bottom-36 md:bottom-24 left-1/2 -translate-x-1/2 z-[100] px-4 py-2.5 rounded-[6px] bg-white text-black font-semibold text-xs shadow-2xl flex items-center gap-2 animate-fadeIn pointer-events-none">
          <span>{toastMessage}</span>
        </div>
      )}
    </div>
  );
}
