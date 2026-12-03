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
  Maximize2,
  Music2,
  Pause,
  Play,
  RefreshCw,
  Search,
  Settings2,
  SkipForward,
  Upload,
  Wifi,
  X,
} from 'lucide-react';
import { Logo } from './components/Logo';
import { Vinyl } from './components/Vinyl';
import { Equalizer } from './components/Equalizer';
import { WaveProgress } from './components/WaveProgress';
import { TrackList } from './components/TrackList';
import { PlayerBar } from './components/PlayerBar';
import { VkSettingsModal } from './components/VkSettingsModal';
import { YouTubeModal } from './components/YouTubeModal';
import { DotifyIcon, VkIcon, YouTubeIcon } from './components/Icons';
import { tracks as libraryTracks, genreList } from './data/tracks';
import { makeCover } from './lib/cover';
import { formatTime, pluralTracks } from './lib/format';
import {
  downloadExe,
  downloadPortableHtml,
  hasEmbeddedExe,
  isDesktopApp,
  openExternalUrl,
  toggleAppFullscreen,
} from './lib/downloads';
import { getOfflineTrackUrl } from './lib/synth';
import {
  detectSearchIntent,
  searchAudius,
  searchDeezer,
  searchITunes,
  searchYouTube,
  spotifySearchUrl,
  deezerChart,
} from './lib/sources';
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
  YouTubeItem,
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
  { id: 'deezer', label: 'Deezer', icon: AudioLines, note: 'чарты и превью 30 сек' },
  { id: 'itunes', label: 'Apple Music', icon: Music2, note: 'iTunes Search · 30 сек' },
  { id: 'audius', label: 'Audius', icon: Cloud, note: 'полные треки' },
  { id: 'youtube', label: 'YouTube Music', icon: YouTubeIcon as typeof Globe2, note: 'поиск · iframe-плеер' },
  { id: 'spotify', label: 'Dotify / Spotify', icon: DotifyIcon as typeof Globe2, note: 'дотифай · глубокие ссылки' },
];

export default function App() {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const noticeTimer = useRef<number | undefined>(undefined);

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
      return JSON.parse(localStorage.getItem('byazen.favorites') || '[]') as Track[];
    } catch {
      return [];
    }
  });
  const [history, setHistory] = useState<Track[]>([]);
  const [myFiles, setMyFiles] = useState<Track[]>([]);

  const [onlineSource, setOnlineSource] = useState<OnlineSource>('deezer');
  const [onlineQuery, setOnlineQuery] = useState('');
  const [onlineTracks, setOnlineTracks] = useState<Track[]>([]);
  const [youtubeResults, setYoutubeResults] = useState<YouTubeItem[]>([]);
  const [onlineLoading, setOnlineLoading] = useState(false);
  const [onlineError, setOnlineError] = useState('');
  const [youtubeItem, setYoutubeItem] = useState<YouTubeItem | null>(null);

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

  const playTrack = useCallback(
    (track: Track, list: Track[]) => {
      if (!track.src) {
        if (track.youtubeId) {
          setYoutubeItem({
            id: track.youtubeId,
            title: track.title,
            channel: track.artist,
            thumbnail: track.cover,
            duration: track.duration,
            url: track.externalUrl || '',
          });
        }
        return;
      }
      if (current?.id === track.id && queue === list) {
        setIsPlaying((p) => !p);
        return;
      }
      setQueue(list);
      const nextIndex = list.findIndex((t) => t.id === track.id);
      setIndex(nextIndex >= 0 ? nextIndex : 0);
      setCurrentTime(0);
      setIsPlaying(true);
    },
    [current?.id, queue],
  );

  const togglePlay = useCallback(() => {
    if (!current?.src) return;
    setIsPlaying((p) => !p);
  }, [current?.src]);

  const next = useCallback(
    (auto = false) => {
      if (!queue.length) return;
      if (auto && repeat === 'one' && audioRef.current) {
        audioRef.current.currentTime = 0;
        void audioRef.current.play();
        return;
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
    [index, queue.length, repeat, shuffle],
  );

  const prev = useCallback(() => {
    if (audioRef.current && audioRef.current.currentTime > 3) {
      audioRef.current.currentTime = 0;
      setCurrentTime(0);
      return;
    }
    setIndex((i) => (i > 0 ? i - 1 : 0));
    setCurrentTime(0);
    setIsPlaying(true);
  }, []);

  const seek = useCallback(
    (ratio: number) => {
      const audio = audioRef.current;
      const total = audio?.duration || duration;
      if (!audio || !Number.isFinite(total) || total <= 0) return;
      const clamped = Math.max(0, Math.min(0.999, ratio));
      audio.currentTime = clamped * total;
      setCurrentTime(audio.currentTime);
    },
    [duration],
  );

  const cycleRepeat = useCallback(() => {
    setRepeat((r) => (r === 'off' ? 'all' : r === 'all' ? 'one' : 'off'));
  }, []);

  const changeVolume = useCallback((value: number) => {
    setVolume(value);
    setMuted(value === 0);
  }, []);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !current) return;
    if (!current.src) {
      setIsPlaying(false);
      return;
    }
    const resolvedSrc = current.src.startsWith('synth:')
      ? getOfflineTrackUrl(current.src.slice(6))
      : current.synthId && current.source === 'local'
        ? getOfflineTrackUrl(current.synthId)
        : current.src;
    if (audio.getAttribute('src') !== resolvedSrc) {
      audio.src = resolvedSrc;
      audio.load();
    }
    if (isPlaying) {
      void audio.play().catch(() => {
        setIsPlaying(false);
        flash('Нажмите кнопку Play ещё раз или выберите другой трек.');
      });
    } else {
      audio.pause();
    }
  }, [current, isPlaying, flash]);

  useEffect(() => {
    if (audioRef.current) audioRef.current.volume = muted ? 0 : volume;
  }, [volume, muted]);

  useEffect(() => {
    if (audioRef.current) audioRef.current.playbackRate = rate;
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
        if (audioRef.current) seek((audioRef.current.currentTime + 5) / (audioRef.current.duration || 1));
      } else if (event.code === 'ArrowLeft') {
        event.preventDefault();
        if (audioRef.current) seek((audioRef.current.currentTime - 5) / (audioRef.current.duration || 1));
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
  }, [changeVolume, muted, next, prev, seek, togglePlay, volume]);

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

  const openSpotify = useCallback(
    (query: string) => {
      const url = spotifySearchUrl(query);
      openExternalUrl(url);
      flash('Открыли поиск Dotify / Spotify.');
    },
    [flash],
  );

  const loadOnline = useCallback(
    async (source: OnlineSource, query: string) => {
      const intent = detectSearchIntent(query);
      if (source === 'spotify' || intent.service === 'spotify') {
        setOnlineSource('spotify');
        openSpotify(intent.query || query);
        return;
      }
      setOnlineLoading(true);
      setOnlineError('');
      try {
        if (source === 'youtube') {
          const items = await searchYouTube(query.trim() || 'phonk mono');
          setYoutubeResults(items);
          if (!items.length) setOnlineError('YouTube Music ничего не вернул. Попробуйте другой запрос.');
        } else {
          let list: Track[] = [];
          if (source === 'deezer') list = query.trim() ? await searchDeezer(query) : await deezerChart();
          if (source === 'itunes') list = await searchITunes(query.trim() || 'ambient');
          if (source === 'audius') list = await searchAudius(query.trim() || 'electronic');
          setOnlineTracks(list);
          if (!list.length) setOnlineError('Ничего не найдено. Измените запрос.');
        }
      } catch {
        setOnlineError(
          'Источник не ответил. Проверьте сеть или повторите запрос — для Deezer встроены CORS-фолбэки.',
        );
      } finally {
        setOnlineLoading(false);
      }
    },
    [openSpotify],
  );

  const selectOnlineSource = useCallback(
    (source: OnlineSource) => {
      setOnlineSource(source);
      setOnlineError('');
      setOnlineTracks([]);
      setYoutubeResults([]);
      if (source === 'spotify') {
        openSpotify(onlineQuery);
      } else if (source === 'deezer' && !onlineQuery.trim()) {
        void loadOnline('deezer', '');
      } else if (source === 'youtube' && onlineQuery.trim()) {
        void loadOnline('youtube', onlineQuery);
      }
    },
    [loadOnline, onlineQuery, openSpotify],
  );

  useEffect(() => {
    if (view === 'online' && onlineSource === 'deezer' && !onlineTracks.length && !onlineLoading) {
      void loadOnline('deezer', '');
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
      if (!vkToken) {
        setVkSettingsOpen(true);
        return;
      }
      if (!query.trim()) return;
      setVkLoading(true);
      setVkError('');
      try {
        const items = await vkSearchAudio(vkToken, query.trim());
        setVkTracks(items.map(mapVkTrack));
        if (!items.length) setVkError('Поиск VK ничего не нашёл.');
      } catch (error) {
        setVkError(formatVkError(error));
      } finally {
        setVkLoading(false);
      }
    },
    [vkToken],
  );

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
        preload="metadata"
        onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)}
        onLoadedMetadata={(event) => setDuration(event.currentTarget.duration)}
        onEnded={() => next(true)}
        onError={() => {
          if (current?.src) {
            setIsPlaying(false);
            flash('Поток недоступен. Возможно, источник запретил прямое воспроизведение.');
          }
        }}
      />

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
                  <p className="mt-6 max-w-md text-sm leading-relaxed text-white/40">
                    Локальная библиотека, честные превью и полные треки из открытых источников.
                    Никаких цветных акцентов — только форма, ритм и тишина между нотами.
                  </p>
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
                description="Deezer и Apple Music — превью по 30 секунд. Audius — полные треки. YouTube Music — встроенный iframe. Dotify / Spotify — поиск по глубокой ссылке."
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
                  void loadOnline(onlineSource, onlineQuery);
                }}
              >
                <div className="relative flex-1">
                  <Search size={16} className="absolute left-4 top-1/2 -translate-y-1/2 text-white/30" />
                  <input
                    value={onlineQuery}
                    onChange={(event) => setOnlineQuery(event.target.value)}
                    placeholder={
                      onlineSource === 'spotify'
                        ? 'дотифай phonk · dotify · спотифай · spotify'
                        : 'Трек, артист или жанр…'
                    }
                    className="w-full border border-white/10 bg-panel py-3.5 pl-11 pr-4 text-sm outline-none transition-colors placeholder:text-white/25 focus:border-white/35"
                  />
                </div>
                <button
                  type="submit"
                  className="bg-white px-7 py-3.5 text-xs font-semibold tracking-[0.14em] text-black transition-opacity hover:opacity-85"
                >
                  НАЙТИ
                </button>
                <button
                  type="button"
                  onClick={() => openSpotify(onlineQuery)}
                  className="flex items-center justify-center gap-2 border border-white/20 px-5 py-3.5 text-xs tracking-[0.1em] text-white/70 transition-colors hover:border-white/45 hover:text-white"
                >
                  <DotifyIcon size={15} /> дотифай (Spotify)
                </button>
              </form>

              {onlineSource === 'spotify' && (
                <div className="mt-8 border border-white/10 bg-panel p-8 sm:p-12">
                  <DotifyIcon size={30} className="text-white/70" />
                  <h3 className="mt-5 font-display text-2xl">Dotify / Spotify</h3>
                  <p className="mt-3 max-w-xl text-sm leading-relaxed text-white/45">
                    Встроенного воспроизведения нет: Spotify не отдаёт полные треки сторонним
                    плеерам. Мы открываем поиск в Spotify по глубокой ссылке. Понимаем запросы
                    «дотифай», «dotify», «спотифай» и «spotify» одинаково.
                  </p>
                  <button
                    type="button"
                    onClick={() => openSpotify(onlineQuery)}
                    className="mt-6 inline-flex items-center gap-2 bg-white px-6 py-3 text-xs font-semibold tracking-[0.12em] text-black hover:opacity-85"
                  >
                    ОТКРЫТЬ ПОИСК <ExternalLink size={14} />
                  </button>
                </div>
              )}

              {onlineLoading && (
                <div className="mt-10 flex items-center gap-3 text-xs tracking-[0.18em] text-white/40">
                  <span className="h-3 w-3 animate-spin rounded-full border border-white/25 border-t-white" />
                  ЗАГРУЖАЕМ ИСТОЧНИК…
                </div>
              )}

              {onlineError && !onlineLoading && (
                <div className="mt-8 border border-white/15 bg-white/[0.03] p-5 text-sm leading-relaxed text-white/60">
                  {onlineError}
                </div>
              )}

              {!onlineLoading && onlineSource === 'youtube' && youtubeResults.length > 0 && (
                <div className="mt-8 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                  {youtubeResults.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setYoutubeItem(item)}
                      className="group border border-white/10 bg-panel text-left transition-colors hover:border-white/35"
                    >
                      <div className="relative aspect-video overflow-hidden bg-black">
                        {item.thumbnail && (
                          <img
                            src={item.thumbnail}
                            alt=""
                            className="h-full w-full object-cover grayscale transition-transform duration-500 group-hover:scale-105"
                            loading="lazy"
                          />
                        )}
                        <span className="absolute inset-0 grid place-items-center bg-black/30 opacity-0 transition-opacity group-hover:opacity-100">
                          <span className="grid h-12 w-12 place-items-center rounded-full bg-white text-black">
                            <Play size={18} fill="currentColor" />
                          </span>
                        </span>
                        <span className="absolute bottom-2 right-2 bg-black/85 px-1.5 py-0.5 text-[10px] tabular-nums">
                          {formatTime(item.duration)}
                        </span>
                      </div>
                      <div className="p-4">
                        <p className="line-clamp-2 text-sm font-medium leading-snug">{item.title}</p>
                        <p className="mt-2 truncate text-xs text-white/40">{item.channel}</p>
                      </div>
                    </button>
                  ))}
                </div>
              )}

              {!onlineLoading && onlineSource !== 'youtube' && onlineSource !== 'spotify' && (
                <div className="mt-8">
                  <TrackList
                    tracks={onlineTracks}
                    currentId={current?.id}
                    isPlaying={isPlaying}
                    favoriteIds={favoriteIds}
                    onPlay={playTrack}
                    onToggleFavorite={toggleFavorite}
                    emptyText={
                      onlineSource === 'deezer'
                        ? 'Введите запрос или дождитесь загрузки чарта Deezer.'
                        : 'Введите запрос и нажмите «Найти».'
                    }
                  />
                </div>
              )}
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
                <div className="mt-8 border border-white/10 bg-panel p-8 sm:p-10">
                  <VkIcon size={28} className="text-white/60" />
                  <h3 className="mt-5 font-display text-xl">Подключите аккаунт VK</h3>
                  <p className="mt-3 max-w-2xl text-sm leading-relaxed text-white/45">
                    Укажите ID приложения, Redirect URI и войдите через popup. Для file:// / exe
                    можно вставить access_token вручную.
                  </p>
                  <button
                    type="button"
                    onClick={() => setVkSettingsOpen(true)}
                    className="mt-6 bg-white px-6 py-3 text-xs font-semibold tracking-[0.12em] text-black hover:opacity-85"
                  >
                    ОТКРЫТЬ НАСТРОЙКИ
                  </button>
                </div>
              )}

              {vkToken && (
                <form
                  className="mt-5 flex flex-col gap-2 sm:flex-row"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void runVkSearch(vkSearchQuery);
                  }}
                >
                  <input
                    value={vkSearchQuery}
                    onChange={(event) => setVkSearchQuery(event.target.value)}
                    placeholder="Поиск по музыке VK…"
                    className="flex-1 border border-white/10 bg-panel px-4 py-3 text-sm outline-none focus:border-white/35"
                  />
                  <button
                    type="submit"
                    className="border border-white/20 px-6 py-3 text-xs tracking-[0.12em] text-white/70 hover:border-white/45 hover:text-white"
                  >
                    НАЙТИ В VK
                  </button>
                </form>
              )}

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
                  <img src={track.cover} alt="" className="h-10 w-10 border border-white/10 object-cover grayscale" />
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

      <YouTubeModal
        item={youtubeItem}
        onClose={() => setYoutubeItem(null)}
        onPlayAsAudio={(yt, streamUrl) => {
          const ytTrack: Track = {
            id: `yt-audio-${yt.id}`,
            title: yt.title,
            artist: yt.channel,
            album: 'YouTube Music',
            cover: yt.thumbnail || makeCover(`yt-${yt.id}`, yt.title, yt.channel),
            src: streamUrl,
            duration: yt.duration,
            genre: 'YouTube · Аудио',
            source: 'youtube',
            externalUrl: yt.url,
          };
          playTrack(ytTrack, [ytTrack, ...queue.filter((t) => t.id !== ytTrack.id)]);
          flash(`Играет аудиопоток: ${yt.title}`);
        }}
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
