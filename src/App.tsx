import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownToLine,
  AudioLines,
  Cloud,
  Download,
  ExternalLink,
  FileAudio,
  Globe2,
  HardDrive,
  Heart,
  History,
  Home,
  ListMusic,
  Loader2,
  Maximize2,
  Music2,
  Pause,
  Play,
  RefreshCw,
  Search,
  Settings2,
  SkipForward,
  Sparkles,
  Upload,
  Wifi,
  X,
  Zap,
} from 'lucide-react';
import { Logo } from './components/Logo';
import { Vinyl } from './components/Vinyl';
import { Equalizer } from './components/Equalizer';
import { WaveProgress } from './components/WaveProgress';
import { TrackList } from './components/TrackList';
import { PlayerBar } from './components/PlayerBar';
import { VkSettingsModal } from './components/VkSettingsModal';
import { DotifyIcon, VkIcon, YandexIcon, YouTubeIcon } from './components/Icons';
import { tracks as libraryTracks, genreList } from './data/tracks';
import { makeCover, coverImgOnError } from './lib/cover';
import { formatTime, pluralTracks } from './lib/format';
import {
  downloadExe,
  downloadPortableHtml,
  hasEmbeddedExe,
  isDesktopApp,
  streamBridgeUrl,
  toggleAppFullscreen,
} from './lib/downloads';
import { proxyAudioCandidates, unwrapProxyUrl } from './lib/proxyAudio';
import { getOfflineTrackUrl } from './lib/synth';
import { ytAudioEngine } from './lib/ytAudioEngine';
import {
  deezerChart,
  detectSearchIntent,
  invalidateCachedStream,
  resolveInstantStream,
  resolveAlternateStream,
  searchAllFast,
  searchAudius,
  searchDeezer,
  searchITunes,
  isHitmoStreamUrl,
  searchSpotifyPlayable,
  searchVkCatalogPlayable,
  searchYandexMusic,
  searchYouTube,
  searchYouTubeTracks,
} from './lib/sources';
import { logDiag, subscribeDiag, formatDiag } from './lib/diag';
import type { DiagEntry } from './lib/diag';
import {
  VK_KEYS,
  VK_LIMITATION_TEXT,
  buildVkAuthUrl,
  formatVkError,
  loadVkSettings,
  mapVkTrack,
  parseVkTokenFromHash,
  saveVkSettings,
  vkGetAudio,
  vkGetUser,
  vkSearchAudio,
  type VkUser,
} from './lib/vk';
import type {
  OnlineSource,
  RepeatMode,
  Track,
  ViewId,
} from './lib/types';

const NAV: Array<{ id: ViewId; label: string; icon: typeof Home }> = [
  { id: 'home', label: 'Главная', icon: Home },
  { id: 'favorites', label: 'Избранное', icon: Heart },
  { id: 'files', label: 'Мои файлы', icon: HardDrive },
  { id: 'history', label: 'Недавно слушали', icon: History },
  { id: 'online', label: 'Онлайн-источники', icon: Globe2 },
  { id: 'vk', label: 'VK Музыка', icon: Music2 },
];

const ONLINE_TABS: Array<{
  id: OnlineSource;
  label: string;
  icon: typeof Globe2;
  note: string;
}> = [
  { id: 'all', label: 'Турбо · Все сразу', icon: Zap, note: 'мгновенный мульти-поиск' },
  { id: 'spotify', label: 'Dotify / Spotify', icon: DotifyIcon as typeof Globe2, note: 'дотифай · прямо в плеере' },
  { id: 'yandex', label: 'Яндекс Музыка', icon: YandexIcon as typeof Globe2, note: 'RU-каталог · прямо в плеере' },
  { id: 'vk_catalog', label: 'VK Каталог', icon: VkIcon as typeof Globe2, note: 'без входа · прямо в плеере' },
  { id: 'youtube', label: 'YouTube Music', icon: YouTubeIcon as typeof Globe2, note: 'полные треки без видео' },
  { id: 'deezer', label: 'Deezer', icon: AudioLines, note: 'чарты + полный поток' },
  { id: 'itunes', label: 'Apple Music', icon: Music2, note: 'iTunes + полный поток' },
  { id: 'audius', label: 'Audius', icon: Cloud, note: 'полные релизы' },
];

export default function App() {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const noticeTimer = useRef<number | undefined>(undefined);
  const [diagEntries, setDiagEntries] = useState<DiagEntry[]>([]);
  const [showDiag, setShowDiag] = useState(false);
  useEffect(() => subscribeDiag(setDiagEntries), []);

  const [view, setView] = useState<ViewId>('home');
  const [queue, setQueue] = useState<Track[]>(libraryTracks);
  const [index, setIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(0.82);
  const [muted, setMuted] = useState(false);
  const [rate, setRate] = useState(1);
  const [shuffle, setShuffle] = useState(false);
  const [repeat, setRepeat] = useState<RepeatMode>('off');
  const [queueOpen, setQueueOpen] = useState(false);
  const [notice, setNotice] = useState('');
  const [genre, setGenre] = useState('Все');

  const [favorites, setFavorites] = useState<Track[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('byazen.favorites') || '[]') as Track[];
      return saved.map((t) =>
        t.preview || (t.src && /mzstatic\.com|dzcdn\.net/i.test(t.src))
          ? {
              ...t,
              src: t.youtubeId ? `yt:${t.youtubeId}` : undefined,
              preview: false,
            }
          : t,
      );
    } catch {
      return [];
    }
  });
  const [history, setHistory] = useState<Track[]>([]);
  const [myFiles, setMyFiles] = useState<Track[]>([]);

  const [onlineSource, setOnlineSource] = useState<OnlineSource>('all');
  const [onlineQuery, setOnlineQuery] = useState('');
  const [onlineTracks, setOnlineTracks] = useState<Track[]>([]);
  const [onlineLoading, setOnlineLoading] = useState(false);
  const [onlineError, setOnlineError] = useState('');
  const [resolvingTrackId, setResolvingTrackId] = useState<string | null>(null);
  const searchAbortRef = useRef<AbortController | null>(null);
  const debounceTimerRef = useRef<number | undefined>(undefined);
  const pendingFullUpgradeRef = useRef<{
    trackId: string;
    url: string;
    duration?: number;
    youtubeId?: string;
    cover?: string;
  } | null>(null);

  const [vkSettingsOpen, setVkSettingsOpen] = useState(false);
  const [vkAppId, setVkAppId] = useState('');
  const [vkRedirect, setVkRedirect] = useState('');
  const [vkToken, setVkToken] = useState('');
  const [vkUser, setVkUser] = useState<VkUser | null>(null);
  const [vkTracks, setVkTracks] = useState<Track[]>([]);
  const [vkManualToken, setVkManualToken] = useState('');
  const [vkSearchQuery, setVkSearchQuery] = useState('');
  const [vkLoading, setVkLoading] = useState(false);
  const [vkError, setVkError] = useState('');
  const vkLoadingRef = useRef(false);

  const [dragActive, setDragActive] = useState(false);

  const current = queue[index];
  const favoriteIds = useMemo(() => new Set(favorites.map((t) => t.id)), [favorites]);

  const flash = useCallback((text: string) => {
    setNotice(text);
    if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(''), 3600);
  }, []);

  /* ---------------------------- плеер ---------------------------- */

  const patchTrackStream = useCallback(
    (
      trackId: string,
      url: string,
      fullDuration?: number,
      ytId?: string,
      isPreview = false,
      cover?: string,
    ) => {
      const updater = (items: Track[]) =>
        items.map((item) =>
          item.id === trackId
            ? {
                ...item,
                src: url,
                preview: isPreview,
                duration: fullDuration || item.duration,
                youtubeId: ytId || item.youtubeId,
                cover: cover || item.cover,
              }
            : item,
        );
      setQueue(updater);
      setOnlineTracks(updater);
      setVkTracks(updater);
      setFavorites(updater);
      setHistory(updater);
    },
    [],
  );

  const isYtTrack = Boolean(current?.src?.startsWith('yt:'));

  // Безопасно обновляем поток на прямой 320kbps ТОЛЬКО когда трек не играет, чтобы не рвать уже звучащую песню!
  const upgradeStreamQuietly = useCallback(
    (trackId: string, url: string, fullDuration?: number, ytId?: string, cover?: string) => {
      const audio = audioRef.current;
      const playingHtmlAudio =
        current?.id === trackId && audio && !audio.paused && audio.currentTime > 0.3;
      const playingYtAudio =
        current?.id === trackId && current?.src?.startsWith('yt:') && isPlaying;
      if (playingHtmlAudio || playingYtAudio) {
        pendingFullUpgradeRef.current = { trackId, url, duration: fullDuration, youtubeId: ytId, cover };
        return;
      }
      patchTrackStream(trackId, url, fullDuration, ytId, false, cover);
    },
    [current?.id, current?.src, isPlaying, patchTrackStream],
  );

  const playTrack = useCallback(
    (track: Track, list: Track[]) => {
      logDiag(
        `playTrack «${(track.artist || '') + ' — ' + track.title}» src=${
          track.src ? (track.src.startsWith('yt:') ? 'yt:' : (track.src.startsWith('https:') ? (() => { try { return new URL(track.src).host; } catch { return 'direct'; } })() : 'local')) : 'нет'
        }`,
      );
      if (current?.id === track.id && queue === list && track.src) {
        setIsPlaying((p) => !p);
        return;
      }

      // 1) Если у трека уже есть ПРЯМОЙ полный поток (Saavn 320k, Audius, локальный файл или синтезатор) — включаем МГНОВЕННО за 0 мс!
      // Промежуточные ссылки Hitmo (/get/...) так включать нельзя: без Referer Hitmo отдаёт HTML-страницу.
      if (!track.preview && track.src && !track.src.startsWith('yt:') && !isHitmoStreamUrl(track.src)) {
        setQueue(list);
        const nextIndex = list.findIndex((t) => t.id === track.id);
        setIndex(nextIndex >= 0 ? nextIndex : 0);
        setCurrentTime(0);
        if (track.duration > 0) setDuration(track.duration);
        setIsPlaying(true);
        return;
      }

      // 2) Параллельная гонка ПРЯМЫХ полных потоков (Saavn 320k + Invidious/Piped proxy + Audius + Archive),
      // чтобы работать мгновенно и без ошибок даже при блокировке самого www.youtube.com!
      setResolvingTrackId(track.id);
      void resolveInstantStream(track, (full) => {
        if (full.url && !full.url.startsWith('yt:')) {
          upgradeStreamQuietly(track.id, full.url, full.duration, full.youtubeId, full.cover);
        }
      }).then((resolved) => {
        setResolvingTrackId((id) => (id === track.id ? null : id));
        if (resolved?.url) {
          const readyTrack: Track = {
            ...track,
            src: resolved.url,
            preview: false,
            duration: resolved.duration || track.duration,
            youtubeId: resolved.youtubeId || track.youtubeId,
            cover: resolved.cover || track.cover,
          };
          const updatedList = list.map((t) => (t.id === track.id ? readyTrack : t));
          patchTrackStream(track.id, resolved.url, resolved.duration, resolved.youtubeId, false, resolved.cover);
          setQueue(updatedList);
          const nextIndex = updatedList.findIndex((t) => t.id === track.id);
          setIndex(nextIndex >= 0 ? nextIndex : 0);
          setCurrentTime(0);
          if (readyTrack.duration > 0) setDuration(readyTrack.duration);
          setIsPlaying(true);
          return;
        }

        flash('Этот аудиопоток сейчас недоступен — выберите соседнюю версию трека в списке.');
      });
    },
    [current?.id, flash, patchTrackStream, queue, upgradeStreamQuietly],
  );

  // Единый путь восстановления «молчащего» потока (завис на 0:00 или <audio> onError).
  // Пробует SoundCloud → Hitmo → Saavn → Audius → Jamendo → прямой YouTube-поток;
  // в exe каждый найденный URL играет через нативный мост byazen.app/stream/<b64>.
  const fallbackBurnedRef = useRef(new Map<string, Set<string>>());
  const fallbackInFlightRef = useRef(new Set<string>());
  const proxyAttemptsRef = useRef(new Map<string, number>());
  const runCrossSourceFallback = useCallback(
    (track: Track, failedSrc?: string | null) => {
      if (!track?.id) return;
      if (fallbackInFlightRef.current.has(track.id)) return;
      fallbackInFlightRef.current.add(track.id);
      logDiag(`fallback[${track.id}] старт (завис сгорело: ${(failedSrc || '').slice(0, 60)})`);
      invalidateCachedStream(track);
      // Фаза A: тот же файл через публичные прокси (bypass CDN-блокировок VPN). Максимум 3 попытки на CDN-URL.
      const failedRaw = (failedSrc || '').trim();
      if (failedRaw && /^https:\/\//i.test(failedRaw) && !failedRaw.startsWith('https://byazen.app/')) {
        const base = unwrapProxyUrl(failedRaw) ?? failedRaw;
        const attempts = proxyAttemptsRef.current.get(base) ?? 0;
        const cand = proxyAudioCandidates(base)[attempts];
        if (cand) {
          proxyAttemptsRef.current.set(base, attempts + 1);
          logDiag(`fallback[${track.id}] фаза A #${attempts + 1}: тот же файл через прокси (${(() => { try { return new URL(cand).host; } catch { return cand; } })()})`);
          patchTrackStream(track.id, cand, track.duration, track.youtubeId, false, track.cover);
          setIsPlaying(true);
          fallbackInFlightRef.current.delete(track.id);
          return;
        }
      }
      const burned = fallbackBurnedRef.current.get(track.id) ?? new Set<string>();
      const failed = (failedSrc || '').trim();
      if (failed) burned.add(failed);
      fallbackBurnedRef.current.set(track.id, burned);
      void resolveAlternateStream(track, [...burned])
        .then((alt) => {
          if (alt?.url) {
            logDiag(`fallback[${track.id}] → альтернатива: ${(() => { try { return new URL(alt.url).host; } catch { return alt.url.slice(0, 60); } })()}`);
            burned.add(alt.url);
            patchTrackStream(track.id, alt.url, alt.duration, track.youtubeId, false, alt.cover);
            setIsPlaying(true);
          } else {
            logDiag(`fallback[${track.id}] → ИСЧЕРПАНЫ ВСЕ источники`);
            setIsPlaying(false);
            flash('Поток этой записи временно недоступен — выберите соседнюю версию трека в списке.');
          }
        })
        .catch(() => {
          setIsPlaying(false);
          flash('Поток этой записи временно недоступен — выберите соседнюю версию трека в списке.');
        })
        .finally(() => {
          fallbackInFlightRef.current.delete(track.id);
        });
    },
    [flash, patchTrackStream],
  );

  const togglePlay = useCallback(() => {
    if (!current?.src && !current?.youtubeId) return;
    setIsPlaying((p) => !p);
  }, [current?.src, current?.youtubeId]);

  const next = useCallback(
    (auto = false) => {
      if (!queue.length) return;
      if (auto && repeat === 'one') {
        if (current?.src?.startsWith('yt:')) {
          ytAudioEngine.seekTo(0);
          ytAudioEngine.play();
          setCurrentTime(0);
          return;
        }
        if (audioRef.current) {
          audioRef.current.currentTime = 0;
          void audioRef.current.play();
          return;
        }
      }
      if (shuffle && queue.length > 1) {
        let nextIndex = Math.floor(Math.random() * (queue.length - 1));
        if (nextIndex >= index) nextIndex += 1;
        setIndex(nextIndex);
        setCurrentTime(0);
        setIsPlaying(true);
        return;
      }
      if (index < queue.length - 1) {
        setIndex(index + 1);
        setCurrentTime(0);
        setIsPlaying(true);
      } else if (repeat === 'all' || !auto) {
        setIndex(0);
        setCurrentTime(0);
        setIsPlaying(true);
      } else {
        setIsPlaying(false);
        setCurrentTime(0);
      }
    },
    [current?.src, index, queue.length, repeat, shuffle],
  );

  const prev = useCallback(() => {
    if (current?.src?.startsWith('yt:')) {
      if (ytAudioEngine.getCurrentTime() > 3) {
        ytAudioEngine.seekTo(0);
        setCurrentTime(0);
        return;
      }
    } else if (audioRef.current && audioRef.current.currentTime > 3) {
      audioRef.current.currentTime = 0;
      setCurrentTime(0);
      return;
    }
    setIndex((i) => (i > 0 ? i - 1 : 0));
    setCurrentTime(0);
    setIsPlaying(true);
  }, [current?.src]);

  const seek = useCallback(
    (ratio: number) => {
      const clamped = Math.max(0, Math.min(0.999, ratio));
      if (current?.src?.startsWith('yt:')) {
        const total = ytAudioEngine.getDuration() || duration || current?.duration || 0;
        if (!Number.isFinite(total) || total <= 0) return;
        const targetSec = clamped * total;
        ytAudioEngine.seekTo(targetSec);
        setCurrentTime(targetSec);
        return;
      }
      const audio = audioRef.current;
      const total = audio?.duration || duration;
      if (!audio || !Number.isFinite(total) || total <= 0) return;
      audio.currentTime = clamped * total;
      setCurrentTime(audio.currentTime);
    },
    [current?.duration, current?.src, duration],
  );

  const cycleRepeat = useCallback(() => {
    setRepeat((r) => (r === 'off' ? 'all' : r === 'all' ? 'one' : 'off'));
  }, []);

  const changeVolume = useCallback((value: number) => {
    setVolume(value);
    setMuted(value === 0);
  }, []);

  // Связываем колбэки невидимого фонового движка YouTube с состоянием плеера
  useEffect(() => {
    ytAudioEngine.setCallbacks({
      onTimeUpdate: (cur, dur) => {
        if (current?.src?.startsWith('yt:')) {
          setCurrentTime(cur);
          if (dur > 0) setDuration(dur);
        }
      },
      onDurationChange: (dur) => {
        if (current?.src?.startsWith('yt:') && dur > 0) {
          setDuration(dur);
        }
      },
      onEnded: () => {
        if (current?.src?.startsWith('yt:')) {
          next(true);
        }
      },
      onError: () => {
        if (!current?.src?.startsWith('yt:')) return;
        const query = (current.streamQuery || `${current.artist} - ${current.title}`).trim();
        void searchYouTube(`${query} audio lyric`)
          .then((alts) => {
            const currentVid = current.src?.slice(3);
            const alt = alts.find((a) => a.id && a.id !== currentVid && a.duration > 35);
            if (alt) {
              patchTrackStream(current.id, `yt:${alt.id}`, alt.duration || current.duration, alt.id, false);
              setIsPlaying(true);
            } else {
              setIsPlaying(false);
              flash('Эта запись защищена правообладателем — выберите соседнюю версию трека.');
            }
          })
          .catch(() => {
            setIsPlaying(false);
          });
      },
    });
  }, [current, flash, next, patchTrackStream]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !current) return;
    if (!current.src) {
      ytAudioEngine.pause();
      if (isPlaying && resolvingTrackId !== current.id) {
        setResolvingTrackId(current.id);
        void resolveInstantStream(current, (full) => {
          if (full.url && !full.url.startsWith('yt:')) {
            upgradeStreamQuietly(current.id, full.url, full.duration, full.youtubeId, full.cover);
          }
        }).then((resolved) => {
          setResolvingTrackId((id) => (id === current.id ? null : id));
          if (resolved?.url) {
            patchTrackStream(
              current.id,
              resolved.url,
              resolved.duration,
              resolved.youtubeId,
              false,
              resolved.cover,
            );
            if (resolved.duration && resolved.duration > 0) setDuration(resolved.duration);
            setIsPlaying(true);
          } else {
            setIsPlaying(false);
          }
        });
      }
      return;
    }

    // Ветка 1: полный трек через невидимый фоновый движок (`yt:<videoId>`).
    // Если www.youtube.com заблокирован провайдером — тихо переключаемся на прямой поток Saavn 320k / Piped / Audius без ошибки про YouTube!
    if (current.src.startsWith('yt:')) {
      if (!audio.paused) audio.pause();
      audio.removeAttribute('src');
      const videoId = current.src.slice(3);
      if (current.duration > 0) setDuration((d) => (d > 0 ? d : current.duration));
      void ytAudioEngine.loadAndPlay(videoId, isPlaying).catch(() => {
        if (!isPlaying) return;
        runCrossSourceFallback(current, current.src);
      });
      // Сторож зависшего YouTube-iframe (ТСПУ душит video/аудио-пакеты: позиция вечно 0:00, onError НЕ приходит).
      // Через 8 с движемся дальше сами — SoundCloud/Hitmo/Saavn/…, не дожидаясь чуда.
      if (isPlaying) {
        const stalled = current;
        const timer = window.setTimeout(() => {
          try {
            logDiag(`watchdog(yt)[${stalled.id}] позиция ${ytAudioEngine.getCurrentTime().toFixed(2)}с — переключаюсь`);
            if (ytAudioEngine.getCurrentTime() < 0.5) {
              ytAudioEngine.stop();
              runCrossSourceFallback(stalled, stalled.src);
            }
          } catch {
            /* движок недоступен — что ж, пробуем альтернативные источники */
            ytAudioEngine.stop();
            runCrossSourceFallback(stalled, stalled.src);
          }
        }, 8000);
        return () => window.clearTimeout(timer);
      }
      return;
    }

    // Ветка 2: прямой студийный поток (Saavn 320kbps, Piped/Invidious audio, Audius, локальный файл или синтезатор)
    ytAudioEngine.stop();
    const resolvedSrc = current.src.startsWith('synth:')
      ? getOfflineTrackUrl(current.src.slice(6))
      : current.synthId && current.source === 'local'
        ? getOfflineTrackUrl(current.synthId)
        : current.src;
    // Внутри ByAzen.exe КАЖДЫЙ прямой https-поток играем через нативный мост
    // https://byazen.app/stream/<base64url(url)>: WinHTTP → audio/mpeg 200/206,
    // никаких CORS/реферерных заглушек и HTML вместо звука. В браузере — как есть.
    const playableSrc = resolvedSrc.startsWith('https://')
      ? streamBridgeUrl(resolvedSrc) ?? resolvedSrc
      : resolvedSrc;
    if (audio.getAttribute('src') !== playableSrc) {
      audio.src = playableSrc;
      audio.load();
    }
    if (isPlaying) {
      void audio.play().catch(() => {
        setIsPlaying(false);
      });
    } else {
      audio.pause();
    }
    // Сторож: прямой CDN не ответил (readyState<2 в первые секунды) — сами уходим на SoundCloud/Hitmo/Saavn/…
    if (isPlaying && !resolvedSrc.startsWith('synth:') && !resolvedSrc.startsWith('blob:')) {
      const stalled = current;
      const timer = window.setTimeout(() => {
        try {
          logDiag(`watchdog(audio)[${stalled.id}] readyState=${audio.readyState} t=${audio.currentTime.toFixed(2)}с`);
          if (audio.readyState < 2 && audio.currentTime < 0.1) {
            runCrossSourceFallback(stalled, resolvedSrc);
          }
        } catch {
          runCrossSourceFallback(stalled, resolvedSrc);
        }
      }, 6000);
      return () => window.clearTimeout(timer);
    }
  }, [current, isPlaying, flash, patchTrackStream, resolvingTrackId, upgradeStreamQuietly, runCrossSourceFallback]);

  useEffect(() => {
    if (audioRef.current) audioRef.current.volume = muted ? 0 : volume;
    ytAudioEngine.setVolume(volume, muted);
  }, [volume, muted]);

  useEffect(() => {
    if (audioRef.current) audioRef.current.playbackRate = rate;
    ytAudioEngine.setRate(rate);
  }, [rate]);

  useEffect(() => {
    if (!current) return;
    setHistory((prev) => [current, ...prev.filter((t) => t.id !== current.id)].slice(0, 60));
  }, [current?.id]);

  useEffect(() => {
    localStorage.setItem('byazen.favorites', JSON.stringify(favorites));
  }, [favorites]);

  const toggleFavorite = useCallback((track: Track) => {
    setFavorites((prev) =>
      prev.some((t) => t.id === track.id)
        ? prev.filter((t) => t.id !== track.id)
        : [track, ...prev],
    );
  }, []);

  /* ------------------------ горячие клавиши ------------------------ */

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.code === 'F11') {
        event.preventDefault();
        void toggleAppFullscreen();
        return;
      }
      if (event.ctrlKey && event.shiftKey && (event.code === 'KeyD' || event.key === 'D' || event.key === 'd' || event.key === 'В' || event.key === 'в')) {
        event.preventDefault();
        event.stopPropagation();
        setShowDiag((v) => !v);
        return;
      }
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (event.code === 'Space') {
        event.preventDefault();
        togglePlay();
      } else if (event.code === 'ArrowRight') {
        event.preventDefault();
        const total = isYtTrack
          ? ytAudioEngine.getDuration() || duration || current?.duration || 1
          : audioRef.current?.duration || duration || 1;
        const cur = isYtTrack ? ytAudioEngine.getCurrentTime() : audioRef.current?.currentTime || 0;
        seek((cur + 5) / total);
      } else if (event.code === 'ArrowLeft') {
        event.preventDefault();
        const total = isYtTrack
          ? ytAudioEngine.getDuration() || duration || current?.duration || 1
          : audioRef.current?.duration || duration || 1;
        const cur = isYtTrack ? ytAudioEngine.getCurrentTime() : audioRef.current?.currentTime || 0;
        seek((cur - 5) / total);
      } else if (event.code === 'ArrowUp') {
        event.preventDefault();
        changeVolume(Math.min(1, (muted ? 0 : volume) + 0.05));
      } else if (event.code === 'ArrowDown') {
        event.preventDefault();
        changeVolume(Math.max(0, (muted ? 0 : volume) - 0.05));
      } else if (event.code === 'KeyN') {
        next(false);
      } else if (event.code === 'KeyP') {
        prev();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [changeVolume, current?.duration, duration, isYtTrack, muted, next, prev, seek, togglePlay, volume]);

  /* --------------------------- файлы --------------------------- */

  const addFiles = useCallback(
    (fileList: FileList | File[]) => {
      const files = Array.from(fileList).filter((file) =>
        /\.(mp3|wav|ogg|oga|flac|m4a|aac)$/i.test(file.name) || file.type.startsWith('audio/'),
      );
      if (!files.length) {
        flash('Нужны аудиофайлы: MP3, WAV, OGG или FLAC.');
        return;
      }
      const added: Track[] = files.map((file) => {
        const id = `file-${file.name}-${file.size}-${file.lastModified}`;
        const title = file.name.replace(/\.[^.]+$/, '');
        const extension = file.name.split('.').pop()?.toUpperCase() || 'AUDIO';
        return {
          id,
          title,
          artist: 'Локальный файл',
          album: 'Мои файлы',
          cover: makeCover(id, title, 'LOCAL FILE'),
          src: URL.createObjectURL(file),
          duration: 0,
          genre: extension,
          source: 'file',
        };
      });
      setMyFiles((prev) => [...added, ...prev]);
      setView('files');
      flash(`${pluralTracks(added.length)} добавлено. Файлы не покидают устройство.`);

      added.forEach((track) => {
        const probe = document.createElement('audio');
        probe.preload = 'metadata';
        probe.src = track.src as string;
        probe.onloadedmetadata = () => {
          const seconds = probe.duration;
          setMyFiles((prev) =>
            prev.map((t) => (t.id === track.id ? { ...t, duration: seconds } : t)),
          );
        };
      });
    },
    [flash],
  );

  useEffect(() => {
    let depth = 0;
    const hasFiles = (event: DragEvent) =>
      Array.from(event.dataTransfer?.types || []).includes('Files');
    const onEnter = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      depth += 1;
      setDragActive(true);
    };
    const onOver = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
    };
    const onLeave = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragActive(false);
    };
    const onDrop = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      depth = 0;
      setDragActive(false);
      if (event.dataTransfer?.files.length) addFiles(event.dataTransfer.files);
    };
    window.addEventListener('dragenter', onEnter);
    window.addEventListener('dragover', onOver);
    window.addEventListener('dragleave', onLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onEnter);
      window.removeEventListener('dragover', onOver);
      window.removeEventListener('dragleave', onLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [addFiles]);

  /* --------------------------- онлайн --------------------------- */

  const loadOnline = useCallback(
    async (source: OnlineSource, rawQuery: string, autoPlayFirst = false) => {
      searchAbortRef.current?.abort();
      const controller = new AbortController();
      searchAbortRef.current = controller;

      const intent = detectSearchIntent(rawQuery);
      const effectiveSource =
        source === 'all' && intent.service ? intent.service : source;
      if (effectiveSource !== source) {
        setOnlineSource(effectiveSource);
      }

      const query = intent.service ? intent.query : rawQuery.trim();
      setOnlineLoading(true);
      setOnlineError('');

      let autoStarted = false;
      const triggerAutoPlayIfNeeded = (list: Track[]) => {
        if (!autoPlayFirst || autoStarted || !list.length) return;
        // Приоритет №1: трек с уже готовым прямым 320k потоком (включается за 0 мс и не зависит от блокировки YouTube!)
        const directReady = list.find((t) => Boolean(t.src && !t.src.startsWith('yt:')));
        const instantCandidate = directReady || list[0];
        if (instantCandidate) {
          autoStarted = true;
          playTrack(instantCandidate, list);
        }
      };

      const onStreamUpdate = (partial: Track[]) => {
        if (controller.signal.aborted) return;
        setOnlineTracks(partial);
        setOnlineLoading(false);
        triggerAutoPlayIfNeeded(partial);
      };

      try {
        if (effectiveSource === 'all') {
          const finalList = await searchAllFast(query, onStreamUpdate, controller.signal);
          if (controller.signal.aborted) return;
          setOnlineTracks(finalList);
          triggerAutoPlayIfNeeded(finalList);
          if (!finalList.length) setOnlineError('Ничего не найдено. Измените запрос.');
        } else if (effectiveSource === 'spotify') {
          const list = await searchSpotifyPlayable(query, controller.signal, onStreamUpdate);
          if (controller.signal.aborted) return;
          setOnlineTracks(list);
          triggerAutoPlayIfNeeded(list);
          if (!list.length) setOnlineError('Dotify / Spotify ничего не нашёл по этому запросу.');
        } else if (effectiveSource === 'yandex') {
          const list = await searchYandexMusic(query, controller.signal, onStreamUpdate);
          if (controller.signal.aborted) return;
          setOnlineTracks(list);
          triggerAutoPlayIfNeeded(list);
          if (!list.length) setOnlineError('Яндекс Музыка ничего не вернула. Попробуйте другой запрос.');
        } else if (effectiveSource === 'vk_catalog') {
          const list = await searchVkCatalogPlayable(query, controller.signal, onStreamUpdate);
          if (controller.signal.aborted) return;
          setOnlineTracks(list);
          triggerAutoPlayIfNeeded(list);
          if (!list.length) setOnlineError('Открытый каталог VK ничего не нашёл.');
        } else if (effectiveSource === 'youtube') {
          const tracksList = await searchYouTubeTracks(query || 'phonk', controller.signal, onStreamUpdate);
          if (controller.signal.aborted) return;
          setOnlineTracks(tracksList);
          triggerAutoPlayIfNeeded(tracksList);
          if (!tracksList.length) setOnlineError('YouTube Music ничего не вернул. Попробуйте другой запрос.');
        } else {
          let list: Track[] = [];
          if (effectiveSource === 'deezer') {
            list = query ? await searchDeezer(query, controller.signal) : await deezerChart(controller.signal);
          }
          if (effectiveSource === 'itunes') {
            list = await searchITunes(query || 'top hits', controller.signal);
          }
          if (effectiveSource === 'audius') {
            list = await searchAudius(query || 'electronic', controller.signal);
          }
          if (controller.signal.aborted) return;
          setOnlineTracks(list);
          triggerAutoPlayIfNeeded(list);
          if (!list.length) setOnlineError('Ничего не найдено. Измените запрос.');
        }
      } catch {
        if (!controller.signal.aborted) {
          setOnlineError('Источник временно не ответил. Проверьте сеть или переключитесь на «Турбо · Все сразу».');
        }
      } finally {
        if (!controller.signal.aborted) {
          setOnlineLoading(false);
        }
      }
    },
    [playTrack],
  );

  const selectOnlineSource = useCallback(
    (source: OnlineSource) => {
      setOnlineSource(source);
      setOnlineError('');
      void loadOnline(source, onlineQuery);
    },
    [loadOnline, onlineQuery],
  );

  // Мгновенный живой поиск по мере ввода (280 мс debounce + отмена прошлых запросов)
  const handleOnlineQueryChange = useCallback(
    (value: string) => {
      setOnlineQuery(value);
      if (debounceTimerRef.current) window.clearTimeout(debounceTimerRef.current);
      if (value.trim().length >= 2 || value.trim().length === 0) {
        debounceTimerRef.current = window.setTimeout(() => {
          void loadOnline(onlineSource, value);
        }, 280);
      }
    },
    [loadOnline, onlineSource],
  );

  useEffect(() => {
    if (view === 'online' && !onlineTracks.length && !onlineLoading) {
      void loadOnline(onlineSource, onlineQuery);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view]);

  /* ----------------------------- VK ----------------------------- */

  useEffect(() => {
    const settings = loadVkSettings();
    setVkAppId(settings.appId);
    setVkRedirect(settings.redirectUri);
    setVkToken(sessionStorage.getItem(VK_KEYS.token) || '');

    const payload = parseVkTokenFromHash(window.location.hash);
    if (payload) {
      if (window.opener) {
        window.opener.postMessage({ type: 'byazen-vk-token', payload }, '*');
        window.setTimeout(() => window.close(), 350);
      } else {
        sessionStorage.setItem(VK_KEYS.token, payload.accessToken);
        if (payload.userId) sessionStorage.setItem(VK_KEYS.userId, payload.userId);
        setVkToken(payload.accessToken);
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
      }
    }
  }, []);

  const loadVkData = useCallback(async (token: string) => {
    if (!token || vkLoadingRef.current) return;
    vkLoadingRef.current = true;
    setVkLoading(true);
    setVkError('');
    try {
      const user = await vkGetUser(token);
      setVkUser(user);
      try {
        const items = await vkGetAudio(token);
        setVkTracks(items.map(mapVkTrack));
      } catch (error) {
        setVkTracks([]);
        setVkError(formatVkError(error));
      }
    } catch (error) {
      setVkError(formatVkError(error));
    } finally {
      vkLoadingRef.current = false;
      setVkLoading(false);
    }
  }, []);

  useEffect(() => {
    if (vkToken && !vkUser && !vkLoadingRef.current) void loadVkData(vkToken);
  }, [vkToken, vkUser, loadVkData]);

  useEffect(() => {
    const handler = (event: MessageEvent) => {
      const data = event.data as { type?: string; payload?: { accessToken?: string; userId?: string } };
      if (data?.type === 'byazen-vk-token' && data.payload?.accessToken) {
        sessionStorage.setItem(VK_KEYS.token, data.payload.accessToken);
        if (data.payload.userId) sessionStorage.setItem(VK_KEYS.userId, data.payload.userId);
        setVkToken(data.payload.accessToken);
        setVkSettingsOpen(false);
        flash('VK подключён. Загружаем профиль и аудизаписи…');
      }
    };
    window.addEventListener('message', handler);
    return () => window.removeEventListener('message', handler);
  }, [flash]);

  const saveVk = useCallback(() => {
    saveVkSettings(vkAppId, vkRedirect);
    setVkAppId(vkAppId.replace(/\D/g, ''));
    flash('Настройки VK сохранены локально.');
  }, [flash, vkAppId, vkRedirect]);

  const loginVk = useCallback(() => {
    saveVkSettings(vkAppId, vkRedirect);
    if (!/^\d+$/.test(vkAppId)) {
      setVkError('ID приложения должен состоять только из цифр.');
      return;
    }
    const popup = window.open(
      buildVkAuthUrl(vkAppId, vkRedirect),
      'byazen-vk-auth',
      'width=760,height=820,menubar=no,toolbar=no',
    );
    if (!popup) {
      setVkError('Браузер заблокировал всплывающее окно. Разрешите popup или вставьте токен вручную.');
      return;
    }
    setVkError('');
    setVkLoading(true);
    const timer = window.setInterval(() => {
      if (popup.closed) {
        window.clearInterval(timer);
        setVkLoading(false);
      }
    }, 600);
  }, [vkAppId, vkRedirect]);

  const parsedFromInput = parseVkTokenFromHash(
    vkManualToken.includes('#')
      ? vkManualToken.slice(vkManualToken.indexOf('#'))
      : vkManualToken.includes('access_token=')
        ? vkManualToken
        : '',
  );

  const applyManualVkToken = useCallback(() => {
    const token = (parsedFromInput?.accessToken || vkManualToken).trim();
    if (!token) return;
    sessionStorage.setItem(VK_KEYS.token, token);
    if (parsedFromInput?.userId) sessionStorage.setItem(VK_KEYS.userId, parsedFromInput.userId);
    setVkToken(token);
    setVkManualToken('');
    setVkSettingsOpen(false);
    flash('Токен принят. Он хранится только в sessionStorage.');
  }, [flash, parsedFromInput, vkManualToken]);

  const logoutVk = useCallback(() => {
    sessionStorage.removeItem(VK_KEYS.token);
    sessionStorage.removeItem(VK_KEYS.userId);
    setVkToken('');
    setVkUser(null);
    setVkTracks([]);
    setVkError('');
  }, []);

  const runVkSearch = useCallback(
    async (query: string) => {
      const q = query.trim();
      setVkLoading(true);
      setVkError('');
      try {
        if (vkToken) {
          try {
            const items = await vkSearchAudio(vkToken, q || 'хиты');
            if (items.length) {
              setVkTracks(items.map(mapVkTrack));
              return;
            }
          } catch (error) {
            setVkError(`${formatVkError(error)} Включён открытый потоковый каталог VK.`);
          }
        }
        // Открытый каталог VK — работает сразу без токена и играет прямо в нашем плеере!
        const fallbackTracks = await searchVkCatalogPlayable(q || 'хиты вк музыка');
        setVkTracks(fallbackTracks);
      } catch {
        setVkError('Не удалось загрузить каталог VK. Проверьте соединение.');
      } finally {
        setVkLoading(false);
      }
    },
    [vkToken],
  );

  useEffect(() => {
    if (view === 'vk' && !vkTracks.length && !vkLoading) {
      void runVkSearch(vkSearchQuery);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view]);

  /* --------------------------- рендер --------------------------- */

  const homeTracks = useMemo(
    () => (genre === 'Все' ? libraryTracks : libraryTracks.filter((t) => t.genre === genre)),
    [genre],
  );

  const progress = duration > 0 ? currentTime / duration : 0;
  const upcoming = queue.slice(index + 1);

  return (
    <div className="min-h-screen bg-ink text-white">
      <audio
        ref={audioRef}
        preload="auto"
        onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)}
        onLoadedMetadata={(event) => setDuration(event.currentTarget.duration)}
        onEnded={() => {
          if (current?.src?.startsWith('yt:')) return;
          next(true);
        }}
        onError={(event) => {
          const mediaErr = event.currentTarget.error;
          logDiag(`<audio> onError[${current?.id || '—'}] code=${mediaErr?.code ?? '?'} src=${(current?.src || '').slice(0, 80)}`);
          if (!current?.src || current.src.startsWith('yt:')) return;
          if (!current.src.startsWith('synth:') && !current.src.startsWith('blob:')) {
            // Единый путь восстановления: SoundCloud → Hitmo → Saavn → Audius → Jamendo → YouTube.
            runCrossSourceFallback(current, current.src);
            return;
          }
          setIsPlaying(false);
          flash('Поток недоступен.');
        }}
      />

      {showDiag && (
        <div className="fixed bottom-24 left-3 z-[80] max-h-[46vh] w-[440px] overflow-hidden rounded-xl border border-emerald-400/30 bg-black/95 font-mono text-[10px] leading-relaxed text-emerald-300 shadow-2xl">
          <div className="flex items-center justify-between border-b border-emerald-400/20 px-3 py-1.5">
            <span>BYAZEN · ДИАГНОСТИКА СЕТИ (Ctrl+Shift+D)</span>
            <button
              type="button"
              className="rounded border border-emerald-400/40 px-2 py-0.5 text-[10px] text-emerald-200 hover:bg-emerald-400/10"
              onClick={() => {
                void navigator.clipboard?.writeText(formatDiag(diagEntries)).catch(() => {});
              }}
            >
              КОПИРОВАТЬ
            </button>
          </div>
          <div className="max-h-[38vh] overflow-y-auto px-3 py-2">
            {diagEntries.length === 0 ? (
              <div className="text-emerald-500/60">Пока пусто — нажмите Play на треке.</div>
            ) : (
              diagEntries.map((e, i) => (
                <div key={i} className="whitespace-pre-wrap border-b border-emerald-400/10 py-0.5 last:border-0">
                  <span className="text-emerald-500/70">{new Date(e.ts).toLocaleTimeString('ru-RU')} </span>
                  {e.msg}
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* Десктопный сайдбар */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-[248px] flex-col border-r border-white/10 bg-[#070707] px-5 pb-[110px] pt-7 lg:flex">
        <Logo onClick={() => setView('home')} />
        <nav className="mt-12 flex flex-col gap-1">
          {NAV.map((item) => {
            const Icon = item.icon;
            const active = view === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setView(item.id)}
                className={`group flex items-center gap-3 border-l px-3 py-3 text-left text-[13px] transition-all ${
                  active
                    ? 'border-white bg-white/[0.05] text-white'
                    : 'border-transparent text-white/40 hover:border-white/25 hover:text-white/85'
                }`}
              >
                <Icon size={16} strokeWidth={active ? 2 : 1.6} />
                <span className="tracking-wide">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="mt-auto space-y-3">
          {!isDesktopApp() && (
            <button
              type="button"
              disabled={!hasEmbeddedExe()}
              onClick={() => {
                if (!downloadExe()) flash('EXE ещё не собран в этой dev-сборке.');
                else flash('Скачивание ByAzen.exe началось.');
              }}
              className="flex w-full items-center gap-3 bg-white px-3 py-3 text-[12px] font-medium text-black transition-opacity hover:opacity-85 disabled:cursor-not-allowed disabled:opacity-30"
            >
              <ArrowDownToLine size={15} />
              Скачать ByAzen.exe
            </button>
          )}
          <button
            type="button"
            onClick={() => setVkSettingsOpen(true)}
            className="flex w-full items-center gap-3 border border-white/10 px-3 py-3 text-[12px] text-white/55 transition-colors hover:border-white/30 hover:text-white"
          >
            <Settings2 size={15} />
            Настройки VK
          </button>
          <button
            type="button"
            onClick={() => setView('files')}
            className="flex w-full items-center gap-3 border border-white/10 px-3 py-3 text-[12px] text-white/55 transition-colors hover:border-white/30 hover:text-white"
          >
            <Upload size={15} />
            Загрузить музыку
          </button>
          <button
            type="button"
            onClick={() => void toggleAppFullscreen()}
            className="flex w-full items-center gap-3 border border-white/10 px-3 py-3 text-[12px] text-white/55 transition-colors hover:border-white/30 hover:text-white"
          >
            <Maximize2 size={15} />
            Полный экран (F11)
          </button>
          <p className="pt-3 text-[9px] leading-relaxed tracking-[0.22em] text-white/25">
            SPACE · PLAY/PAUSE
            <br />
            ARROWS · SEEK / VOLUME
            <br />N / P · NEXT / PREV · F11
          </p>
        </div>
      </aside>

      {/* Мобильная шапка */}
      <header className="sticky top-0 z-30 border-b border-white/10 bg-[#050505]/92 backdrop-blur-xl lg:hidden">
        <div className="flex items-center justify-between px-4 py-3">
          <Logo compact onClick={() => setView('home')} />
          <div className="flex items-center gap-2">
            <span className="font-display text-[12px] tracking-tight">ByAzen</span>
            <button
              type="button"
              disabled={!hasEmbeddedExe()}
              onClick={() => {
                if (!downloadExe()) flash('EXE ещё не собран.');
                else flash('Скачивание ByAzen.exe началось.');
              }}
              className="grid h-9 w-9 place-items-center bg-white text-black disabled:opacity-30"
              aria-label="Скачать ByAzen.exe"
              title="Скачать ByAzen.exe"
            >
              <ArrowDownToLine size={15} />
            </button>
            <button
              type="button"
              onClick={() => setVkSettingsOpen(true)}
              className="grid h-9 w-9 place-items-center border border-white/10 text-white/60"
              aria-label="Настройки VK"
            >
              <Settings2 size={16} />
            </button>
          </div>
        </div>
        <nav className="no-scrollbar flex gap-1 overflow-x-auto px-3 pb-3">
          {NAV.map((item) => {
            const active = view === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setView(item.id)}
                className={`shrink-0 border px-3 py-2 text-[11px] tracking-wide transition-colors ${
                  active
                    ? 'border-white/40 bg-white text-black'
                    : 'border-white/10 text-white/45'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>
      </header>

      <main className="pb-44 lg:pl-[248px]">
        <div className="mx-auto max-w-[1440px] px-4 py-8 sm:px-8 sm:py-12 lg:px-12">
          {view === 'home' && (
            <div className="fade-up">
              <section className="relative">
                <div
                  aria-hidden="true"
                  className="outline-azen pointer-events-none absolute -top-16 right-0 font-display text-[24vw] font-bold leading-none lg:text-[15vw]"
                >
                  AZEN
                </div>
                <div className="relative">
                  <p className="font-serif text-xl italic text-white/50 sm:text-2xl">
                    Без цвета. Без шума.
                  </p>
                  <h1 className="mt-3 font-display text-[clamp(40px,7vw,92px)] font-semibold leading-[0.98] tracking-[-0.03em]">
                    ТОЛЬКО
                    <br />
                    ЗВУК.
                  </h1>
                  <p className="mt-6 max-w-lg text-sm leading-relaxed text-white/40">
                    Единый монохромный плеер для локальных файлов, Dotify / Spotify, Яндекс Музыки,
                    VK и YouTube Music — прямо внутри окна без перехода на сторонние сайты.
                  </p>
                  <form
                    className="mt-7 flex max-w-xl flex-col gap-2 sm:flex-row"
                    onSubmit={(event) => {
                      event.preventDefault();
                      setView('online');
                      void loadOnline('all', onlineQuery, true);
                    }}
                  >
                    <div className="relative flex-1">
                      <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-white/30" />
                      <input
                        value={onlineQuery}
                        onChange={(event) => setOnlineQuery(event.target.value)}
                        placeholder="Быстрый поиск трека (Spotify, Яндекс, VK, YouTube)…"
                        className="w-full border border-white/12 bg-panel py-3 pl-10 pr-4 text-xs outline-none transition-colors placeholder:text-white/25 focus:border-white/40"
                      />
                    </div>
                    <button
                      type="submit"
                      className="inline-flex items-center justify-center gap-1.5 bg-white px-5 py-3 text-[11px] font-semibold tracking-[0.14em] text-black hover:opacity-85"
                    >
                      <Zap size={13} /> СЛУШАТЬ ОНЛАЙН
                    </button>
                  </form>
                </div>
              </section>

              <section className="relative mt-12 overflow-hidden border border-white/10 bg-panel sm:mt-16">
                <div className="grid items-center gap-8 p-6 sm:p-10 lg:grid-cols-[minmax(0,1fr)_auto]">
                  <div className="min-w-0">
                    <div className="flex items-center gap-3">
                      <span className="text-[9px] tracking-[0.32em] text-white/40">СЕЙЧАС ИГРАЕТ</span>
                      <Equalizer playing={isPlaying} bars={5} height={14} />
                    </div>
                    <h2 className="mt-5 truncate font-display text-[clamp(22px,3vw,42px)] font-medium leading-tight tracking-tight">
                      {current?.title || 'Выберите трек'}
                    </h2>
                    <p className="mt-2 truncate text-sm text-white/45">
                      {current?.artist}
                      {current?.album ? ` — ${current.album}` : ''}
                    </p>
                    <div className="mt-8">
                      <WaveProgress seed={current?.id || 'azen'} progress={progress} onSeek={seek} />
                      <div className="mt-2 flex justify-between text-[10px] tabular-nums tracking-wider text-white/35">
                        <span>{formatTime(currentTime)}</span>
                        <span>{formatTime(duration || current?.duration || 0)}</span>
                      </div>
                    </div>
                    <div className="mt-7 flex flex-wrap items-center gap-3">
                      <button
                        type="button"
                        onClick={togglePlay}
                        className="flex items-center gap-2 bg-white px-6 py-3 text-xs font-semibold tracking-[0.14em] text-black transition-opacity hover:opacity-85"
                      >
                        {isPlaying ? <Pause size={14} fill="currentColor" /> : <Play size={14} fill="currentColor" />}
                        {isPlaying ? 'ПАУЗА' : 'СЛУШАТЬ'}
                      </button>
                      <button
                        type="button"
                        onClick={() => next(false)}
                        className="flex items-center gap-2 border border-white/15 px-5 py-3 text-xs tracking-[0.14em] text-white/60 transition-colors hover:border-white/40 hover:text-white"
                      >
                        <SkipForward size={14} /> ДАЛЕЕ
                      </button>
                      <span className="text-[10px] tracking-[0.2em] text-white/30">
                        {current?.genre?.toUpperCase() || 'MONO'}
                      </span>
                    </div>
                  </div>
                  <div className="flex justify-center overflow-hidden lg:justify-end">
                    <div className="origin-center scale-[0.78] sm:scale-100">
                      <Vinyl
                        cover={current?.cover || libraryTracks[0].cover}
                        title={current?.title || 'ByAzen'}
                        playing={isPlaying}
                        size={260}
                      />
                    </div>
                  </div>
                </div>
              </section>

              <section className="mt-14">
                <div className="flex flex-wrap items-end justify-between gap-4">
                  <div>
                    <p className="text-[9px] tracking-[0.32em] text-white/35">БИБЛИОТЕКА / 001</p>
                    <h2 className="mt-2 font-display text-2xl tracking-tight sm:text-3xl">Треки</h2>
                  </div>
                  <div className="no-scrollbar flex max-w-full gap-2 overflow-x-auto pb-1">
                    {genreList.map((item) => (
                      <button
                        key={item}
                        type="button"
                        onClick={() => setGenre(item)}
                        className={`shrink-0 border px-3 py-1.5 text-[10px] tracking-[0.14em] transition-colors ${
                          genre === item
                            ? 'border-white bg-white text-black'
                            : 'border-white/10 text-white/40 hover:border-white/30 hover:text-white'
                        }`}
                      >
                        {item.toUpperCase()}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="mt-6">
                  <TrackList
                    tracks={homeTracks}
                    currentId={current?.id}
                    isPlaying={isPlaying}
                    favoriteIds={favoriteIds}
                    onPlay={playTrack}
                    onToggleFavorite={toggleFavorite}
                  />
                </div>
              </section>

              <section className="mt-16 grid gap-4 md:grid-cols-2">
                <div className="border border-white/10 bg-panel p-7 sm:p-9">
                  <Download size={20} className="text-white/50" />
                  <h3 className="mt-5 font-display text-lg">ByAzen.exe</h3>
                  <p className="mt-3 text-xs leading-relaxed text-white/40">
                    Настоящее нативное Win32-приложение с собственным тёмным окном (Edge WebView2),
                    иконкой A и встроенным движком плеера — без открытия браузера и без установки.
                  </p>
                  <button
                    type="button"
                    disabled={!hasEmbeddedExe()}
                    onClick={() => {
                      if (!downloadExe()) flash('EXE ещё не собран в этой dev-сборке.');
                    }}
                    className="mt-6 flex items-center gap-2 bg-white px-5 py-3 text-xs font-semibold tracking-[0.08em] text-black transition-opacity hover:opacity-85 disabled:cursor-not-allowed disabled:opacity-25"
                  >
                    <ArrowDownToLine size={15} /> Скачать ByAzen.exe
                  </button>
                </div>
                <div className="border border-white/10 bg-panel p-7 sm:p-9">
                  <FileAudio size={20} className="text-white/50" />
                  <h3 className="mt-5 font-display text-lg">Портативный HTML</h3>
                  <p className="mt-3 text-xs leading-relaxed text-white/40">
                    Один файл со стилями, шрифтами, логикой и обложками. Сохраните на диск и
                    откройте двойным кликом — работает без сервера.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      downloadPortableHtml();
                      flash('HTML сохранён. Это автономная копия плеера.');
                    }}
                    className="mt-6 flex items-center gap-2 border border-white/20 px-5 py-3 text-xs font-semibold tracking-[0.08em] text-white/75 transition-colors hover:border-white/50 hover:text-white"
                  >
                    <Download size={15} /> Портативный HTML
                  </button>
                </div>
              </section>
            </div>
          )}

          {view === 'favorites' && (
            <Collection
              eyebrow="КОЛЛЕКЦИЯ / 002"
              title="Избранное"
              description="Сердечки сохраняются в localStorage этого браузера."
              tracks={favorites}
              empty="Нажмите на сердечко у трека — он появится здесь."
              currentId={current?.id}
              isPlaying={isPlaying}
              favoriteIds={favoriteIds}
              onPlay={playTrack}
              onToggleFavorite={toggleFavorite}
            />
          )}

          {view === 'files' && (
            <div className="fade-up">
              <SectionHeader
                eyebrow="ЛОКАЛЬНО / 003"
                title="Мои файлы"
                description="MP3, WAV, OGG, FLAC. Файлы играют через URL.createObjectURL и никуда не загружаются."
              />
              <label className="mt-8 flex cursor-pointer flex-col items-center justify-center border border-dashed border-white/20 bg-panel px-6 py-14 text-center transition-colors hover:border-white/45">
                <Upload size={24} className="text-white/45" />
                <span className="mt-4 text-sm text-white/75">Перетащите музыку сюда</span>
                <span className="mt-2 text-xs text-white/35">или нажмите, чтобы выбрать файлы</span>
                <input
                  type="file"
                  accept=".mp3,.wav,.ogg,.oga,.flac,.m4a,.aac,audio/*"
                  multiple
                  className="hidden"
                  onChange={(event) => {
                    if (event.target.files) addFiles(event.target.files);
                    event.target.value = '';
                  }}
                />
              </label>
              <div className="mt-8">
                <TrackList
                  tracks={myFiles}
                  currentId={current?.id}
                  isPlaying={isPlaying}
                  favoriteIds={favoriteIds}
                  onPlay={playTrack}
                  onToggleFavorite={toggleFavorite}
                  emptyText="Пока нет локальных файлов. Добавьте первый трек."
                />
              </div>
            </div>
          )}

          {view === 'history' && (
            <Collection
              eyebrow="СЕАНС / 004"
              title="Недавно слушали"
              description="История живёт в состоянии приложения и очищается после перезагрузки."
              tracks={history}
              empty="История пуста. Включите что-нибудь."
              currentId={current?.id}
              isPlaying={isPlaying}
              favoriteIds={favoriteIds}
              onPlay={playTrack}
              onToggleFavorite={toggleFavorite}
            />
          )}

          {view === 'online' && (
            <div className="fade-up">
              <SectionHeader
                eyebrow="СЕТЬ / 005"
                title="Онлайн-источники"
                description="Dotify / Spotify, Яндекс Музыка, VK, YouTube Music, Deezer, Apple Music и Audius — все треки запускаются прямо внутри плеера ByAzen без перехода на внешние сайты."
              />

              <div className="no-scrollbar mt-8 flex gap-2 overflow-x-auto pb-2">
                {ONLINE_TABS.map((tab) => {
                  const Icon = tab.icon;
                  const active = onlineSource === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => selectOnlineSource(tab.id)}
                      className={`flex shrink-0 items-center gap-2 border px-4 py-3 text-left transition-colors ${
                        active
                          ? 'border-white/45 bg-white text-black'
                          : 'border-white/10 text-white/50 hover:border-white/30 hover:text-white'
                      }`}
                    >
                      <Icon size={16} />
                      <span>
                        <span className="block text-[12px] font-medium">{tab.label}</span>
                        <span className={`block text-[9px] tracking-wide ${active ? 'text-black/55' : 'text-white/30'}`}>
                          {tab.note}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>

              <form
                className="mt-5 flex flex-col gap-2 sm:flex-row"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (debounceTimerRef.current) window.clearTimeout(debounceTimerRef.current);
                  void loadOnline(onlineSource, onlineQuery, true);
                }}
              >
                <div className="relative flex-1">
                  <Search size={16} className="absolute left-4 top-1/2 -translate-y-1/2 text-white/30" />
                  <input
                    value={onlineQuery}
                    onChange={(event) => handleOnlineQueryChange(event.target.value)}
                    placeholder={
                      onlineSource === 'spotify'
                        ? 'дотифай phonk, артист или ссылка open.spotify.com/track/…'
                        : onlineSource === 'yandex'
                          ? 'Яндекс Музыка: артист, трек или жанр…'
                          : onlineSource === 'vk_catalog'
                            ? 'Поиск треков VK прямо в плеере…'
                            : 'Живой турбо-поиск: трек, артист, дотифай, яндекс, вк…'
                    }
                    className="w-full border border-white/10 bg-panel py-3.5 pl-11 pr-10 text-sm outline-none transition-colors placeholder:text-white/25 focus:border-white/35"
                  />
                  {onlineQuery && (
                    <button
                      type="button"
                      onClick={() => handleOnlineQueryChange('')}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-white/35 hover:text-white"
                      aria-label="Очистить запрос"
                    >
                      <X size={15} />
                    </button>
                  )}
                </div>
                <button
                  type="submit"
                  className="bg-white px-7 py-3.5 text-xs font-semibold tracking-[0.14em] text-black transition-opacity hover:opacity-85"
                >
                  НАЙТИ
                </button>
                <button
                  type="button"
                  onClick={() => selectOnlineSource('spotify')}
                  className={`flex items-center justify-center gap-2 border px-4 py-3.5 text-xs tracking-[0.08em] transition-colors ${
                    onlineSource === 'spotify'
                      ? 'border-white bg-white text-black font-semibold'
                      : 'border-white/20 text-white/75 hover:border-white/45 hover:text-white'
                  }`}
                >
                  <DotifyIcon size={15} /> дотифай (Spotify)
                </button>
                <button
                  type="button"
                  onClick={() => selectOnlineSource('yandex')}
                  className={`flex items-center justify-center gap-2 border px-4 py-3.5 text-xs tracking-[0.08em] transition-colors ${
                    onlineSource === 'yandex'
                      ? 'border-white bg-white text-black font-semibold'
                      : 'border-white/20 text-white/75 hover:border-white/45 hover:text-white'
                  }`}
                >
                  <YandexIcon size={15} /> Яндекс
                </button>
              </form>

              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-[11px] text-white/38">
                <span className="inline-flex items-center gap-1.5">
                  <Sparkles size={12} className="text-white/55" />
                  Полные треки (до 320 kbps) без урезания до 30 секунд — воспроизведение прямо внутри ByAzen.
                </span>
                {resolvingTrackId && (
                  <span className="inline-flex items-center gap-1.5 text-white/80">
                    <Loader2 size={12} className="animate-spin" />
                    Подключаем полный аудиопоток…
                  </span>
                )}
              </div>

              {onlineLoading && (
                <div className="mt-6 flex items-center gap-3 text-xs tracking-[0.18em] text-white/45">
                  <span className="h-3 w-3 animate-spin rounded-full border border-white/25 border-t-white" />
                  ТУРБО-ПОИСК ПО ИСТОЧНИКАМ…
                </div>
              )}

              {onlineError && !onlineLoading && (
                <div className="mt-8 border border-white/15 bg-white/[0.03] p-5 text-sm leading-relaxed text-white/60">
                  {onlineError}
                </div>
              )}

              <div className="mt-6">
                <TrackList
                  tracks={onlineTracks}
                  currentId={current?.id}
                  isPlaying={isPlaying}
                  favoriteIds={favoriteIds}
                  onPlay={playTrack}
                  onToggleFavorite={toggleFavorite}
                  emptyText={
                    onlineLoading
                      ? 'Ищем треки параллельно по узлам…'
                      : 'Начните печатать название песни или артиста — результаты появятся мгновенно.'
                  }
                />
              </div>
            </div>
          )}

          {view === 'vk' && (
            <div className="fade-up">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <SectionHeader
                  eyebrow="ИНТЕГРАЦИЯ / 006"
                  title="VK Музыка"
                  description="OAuth Implicit Flow, users.get и audio.get. Токен — только sessionStorage, настройки приложения — localStorage."
                />
                <button
                  type="button"
                  onClick={() => setVkSettingsOpen(true)}
                  className="flex items-center gap-2 border border-white/15 px-4 py-2.5 text-xs text-white/60 hover:border-white/40 hover:text-white"
                >
                  <Settings2 size={14} /> Настройки VK
                </button>
              </div>

              {vkUser ? (
                <div className="mt-8 flex flex-wrap items-center gap-4 border border-white/10 bg-panel p-5">
                  <img
                    src={vkUser.photo_200 || vkUser.photo_100}
                    alt=""
                    className="h-14 w-14 rounded-full border border-white/15 object-cover grayscale"
                    onError={(event) =>
                      coverImgOnError(event, `vk-user-${vkUser.id}`, vkUser.first_name || 'VK', 'MUSIC')
                    }
                  />
                  <div className="min-w-0 flex-1">
                    <p className="font-display text-lg">
                      {vkUser.first_name} {vkUser.last_name}
                    </p>
                    <p className="text-xs text-white/40">id{vkUser.id} · VK подключён</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => vkToken && void loadVkData(vkToken)}
                    className="flex items-center gap-2 border border-white/15 px-4 py-2 text-xs text-white/60 hover:border-white/40 hover:text-white"
                  >
                    <RefreshCw size={13} className={vkLoading ? 'animate-spin' : ''} /> Обновить
                  </button>
                  <button
                    type="button"
                    onClick={logoutVk}
                    className="border border-white/15 px-4 py-2 text-xs text-white/60 hover:border-white/40 hover:text-white"
                  >
                    Выйти
                  </button>
                </div>
              ) : (
                <div className="mt-8 border border-white/10 bg-panel p-6 sm:p-8">
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div className="flex items-start gap-4">
                      <VkIcon size={26} className="mt-1 shrink-0 text-white/60" />
                      <div>
                        <h3 className="font-display text-lg">Открытый каталог VK работает сразу — без входа</h3>
                        <p className="mt-1.5 max-w-2xl text-xs leading-relaxed text-white/45">
                          Ищите и включайте любые треки ниже прямо в плеере ByAzen. А если хотите подтянуть
                          личные сохранённые аудиозаписи своего профиля — подключите OAuth-токен в настройках.
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setVkSettingsOpen(true)}
                      className="bg-white px-5 py-2.5 text-xs font-semibold tracking-[0.12em] text-black hover:opacity-85"
                    >
                      ВОЙТИ В ПРОФИЛЬ VK
                    </button>
                  </div>
                </div>
              )}

              <form
                className="mt-5 flex flex-col gap-2 sm:flex-row"
                onSubmit={(event) => {
                  event.preventDefault();
                  void runVkSearch(vkSearchQuery);
                }}
              >
                <div className="relative flex-1">
                  <Search size={16} className="absolute left-4 top-1/2 -translate-y-1/2 text-white/30" />
                  <input
                    value={vkSearchQuery}
                    onChange={(event) => setVkSearchQuery(event.target.value)}
                    placeholder="Быстрый поиск треков VK прямо в плеере (без перехода)…"
                    className="w-full border border-white/10 bg-panel py-3.5 pl-11 pr-4 text-sm outline-none focus:border-white/35"
                  />
                </div>
                <button
                  type="submit"
                  className="bg-white px-6 py-3.5 text-xs font-semibold tracking-[0.12em] text-black hover:opacity-85"
                >
                  {vkLoading ? 'ПОИСК…' : 'НАЙТИ В VK'}
                </button>
              </form>

              {vkError && (
                <div className="mt-6 border border-white/20 bg-white/[0.04] p-5">
                  <p className="text-sm leading-relaxed text-white/75">{vkError}</p>
                  <a
                    href="https://dev.vk.com/ru/method/audio.get"
                    target="_blank"
                    rel="noreferrer"
                    className="mt-3 inline-flex items-center gap-1.5 text-xs text-white/55 underline underline-offset-4 hover:text-white"
                  >
                    Документация VK: audio.get <ExternalLink size={12} />
                  </a>
                </div>
              )}

              <div className="mt-6 border border-white/10 bg-black p-5">
                <p className="text-[11px] leading-relaxed text-white/40">{VK_LIMITATION_TEXT}</p>
              </div>

              <div className="mt-8">
                <TrackList
                  tracks={vkTracks}
                  currentId={current?.id}
                  isPlaying={isPlaying}
                  favoriteIds={favoriteIds}
                  onPlay={playTrack}
                  onToggleFavorite={toggleFavorite}
                  emptyText={
                    vkToken
                      ? 'Список пуст. Возможно, доступ к аудио закрыт платформой VK.'
                      : 'Войдите через VK, чтобы увидеть аудизаписи.'
                  }
                />
              </div>
            </div>
          )}
        </div>
      </main>

      <PlayerBar
        track={current}
        isPlaying={isPlaying}
        currentTime={currentTime}
        duration={duration || current?.duration || 0}
        volume={volume}
        muted={muted}
        rate={rate}
        shuffle={shuffle}
        repeat={repeat}
        queueOpen={queueOpen}
        onToggle={togglePlay}
        onPrev={prev}
        onNext={() => next(false)}
        onSeek={seek}
        onVolume={changeVolume}
        onToggleMute={() => setMuted((m) => !m)}
        onRate={setRate}
        onToggleShuffle={() => setShuffle((s) => !s)}
        onCycleRepeat={cycleRepeat}
        onToggleQueue={() => setQueueOpen((q) => !q)}
      />

      {/* Очередь «Далее» */}
      {queueOpen && (
        <div className="fixed inset-y-0 right-0 z-50 flex w-full max-w-[360px] flex-col border-l border-white/10 bg-[#080808] pb-[100px] shadow-2xl">
          <div className="flex items-center justify-between border-b border-white/10 px-5 py-4">
            <div className="flex items-center gap-2">
              <ListMusic size={16} className="text-white/50" />
              <h2 className="font-display text-sm">Далее</h2>
              <span className="text-[10px] text-white/35">{pluralTracks(upcoming.length)}</span>
            </div>
            <button
              type="button"
              onClick={() => setQueueOpen(false)}
              className="grid h-8 w-8 place-items-center text-white/40 hover:text-white"
              aria-label="Закрыть очередь"
            >
              <X size={17} />
            </button>
          </div>
          {current && (
            <div className="border-b border-white/10 bg-white/[0.04] px-5 py-4">
              <p className="text-[9px] tracking-[0.26em] text-white/35">СЕЙЧАС</p>
              <div className="mt-2 flex items-center gap-3">
                <img src={current.cover} alt="" className="h-10 w-10 border border-white/10 object-cover grayscale" />
                <div className="min-w-0">
                  <p className="truncate text-sm">{current.title}</p>
                  <p className="truncate text-xs text-white/40">{current.artist}</p>
                </div>
                <Equalizer playing={isPlaying} bars={4} height={14} className="ml-auto" />
              </div>
            </div>
          )}
          <div className="flex-1 overflow-y-auto">
            {upcoming.length ? (
              upcoming.map((track, i) => (
                <button
                  key={`${track.id}-${i}`}
                  type="button"
                  onClick={() => {
                    setIndex(index + 1 + i);
                    setCurrentTime(0);
                    setIsPlaying(true);
                  }}
                  className="flex w-full items-center gap-3 border-b border-white/[0.06] px-5 py-3 text-left transition-colors hover:bg-white/[0.04]"
                >
                  <span className="w-5 text-[10px] tabular-nums text-white/30">{i + 1}</span>
                  <img src={track.cover} alt="" className="h-10 w-10 border border-white/10 object-cover grayscale" onError={(event) => coverImgOnError(event, track.id, track.title, track.artist)} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] text-white/85">{track.title}</span>
                    <span className="mt-0.5 block truncate text-[11px] text-white/35">{track.artist}</span>
                  </span>
                  <span className="text-[10px] tabular-nums text-white/30">
                    {formatTime(track.duration)}
                  </span>
                </button>
              ))
            ) : (
              <p className="px-5 py-10 text-center font-serif text-xl italic text-white/35">
                Очередь пуста. Тишина — тоже музыка.
              </p>
            )}
          </div>
        </div>
      )}

      <VkSettingsModal
        open={vkSettingsOpen}
        onClose={() => setVkSettingsOpen(false)}
        appId={vkAppId}
        redirectUri={vkRedirect}
        onAppId={setVkAppId}
        onRedirectUri={setVkRedirect}
        onSave={saveVk}
        onLogin={loginVk}
        manualToken={vkManualToken}
        onManualToken={setVkManualToken}
        onApplyToken={applyManualVkToken}
        onLogout={logoutVk}
        user={vkUser}
        loading={vkLoading}
        error={vkError}
      />

      {dragActive && (
        <div className="pointer-events-none fixed inset-0 z-[120] grid place-items-center border-2 border-dashed border-white/50 bg-black/85">
          <div className="text-center">
            <Upload size={32} className="mx-auto text-white/70" />
            <p className="mt-4 font-display text-xl">Отпустите, чтобы добавить</p>
            <p className="mt-2 text-xs tracking-[0.2em] text-white/40">MP3 · WAV · OGG · FLAC</p>
          </div>
        </div>
      )}

      {notice && (
        <div className="fixed bottom-[112px] left-1/2 z-[130] w-[calc(100%-32px)] max-w-md -translate-x-1/2 border border-white/20 bg-[#0d0d0d] px-5 py-3 text-center text-xs leading-relaxed text-white/80 shadow-2xl">
          {notice}
        </div>
      )}

      <div className="grain" aria-hidden="true" />
    </div>
  );
}

function SectionHeader({ eyebrow, title, description }: { eyebrow: string; title: string; description: string }) {
  return (
    <div>
      <p className="text-[9px] tracking-[0.32em] text-white/35">{eyebrow}</p>
      <h1 className="mt-3 font-display text-[clamp(28px,4.5vw,52px)] font-semibold leading-tight tracking-tight">
        {title}
      </h1>
      <p className="mt-4 max-w-2xl text-sm leading-relaxed text-white/40">{description}</p>
    </div>
  );
}

interface CollectionProps {
  eyebrow: string;
  title: string;
  description: string;
  tracks: Track[];
  empty: string;
  currentId?: string;
  isPlaying: boolean;
  favoriteIds: Set<string>;
  onPlay: (track: Track, list: Track[]) => void;
  onToggleFavorite: (track: Track) => void;
}

function Collection({
  eyebrow,
  title,
  description,
  tracks: list,
  empty,
  currentId,
  isPlaying,
  favoriteIds,
  onPlay,
  onToggleFavorite,
}: CollectionProps) {
  return (
    <div className="fade-up">
      <SectionHeader eyebrow={eyebrow} title={title} description={description} />
      <div className="mt-8">
        <TrackList
          tracks={list}
          currentId={currentId}
          isPlaying={isPlaying}
          favoriteIds={favoriteIds}
          onPlay={onPlay}
          onToggleFavorite={onToggleFavorite}
          emptyText={empty}
        />
      </div>
    </div>
  );
}
