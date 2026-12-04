import type { OnlineSource, SourceKind, Track, YouTubeItem } from './types';
import { makeCover } from './cover';
import { isLikelyAudioUrl, nativeAudioDownload, hitmoBridgeUrl } from './downloads';
import { searchSoundCloudFull } from './soundcloud';
import { resolveYandexDirect } from './yandexStream';
import { logDiag } from './diag';

const DEEZER = 'https://api.deezer.com';
const ITUNES = 'https://itunes.apple.com/search';
const AUDIUS_DISCOVERY = 'https://api.audius.co';

const PIPED_INSTANCES = [
  'https://pipedapi.private.coffee',
  'https://pipedapi.kavin.rocks',
  'https://api.piped.private.coffee',
  'https://pipedapi.adminforge.de',
  'https://pipedapi.ducks.party',
  'https://pipedapi.drgns.space',
  'https://pipedapi.smnz.de',
  'https://pipedapi.reallyaweso.me',
  'https://pipedapi.leptons.xyz',
  'https://pipedapi.nosebs.ru',
];

const INVIDIOUS_INSTANCES = [
  'https://inv.nadeko.net',
  'https://invidious.nerdvpn.de',
  'https://yewtu.be',
  'https://invidious.privacyredirect.com',
  'https://invidious.perennialte.ch',
  'https://inv.tux.pizza',
  'https://invidious.protokolla.fi',
];

/** itag'и полного аудио на Invidious: 140 (m4a 128k), 251 (webm opus), 139 (m4a 48k — на медленных ТСПУ). */
const INVIDIOUS_LOCAL_ITAGS = [140, 251, 139];

/** Проверка прямого аудио-URL первым байтом (native WinHTTP Range 0-0 или fetch с Range). */
async function probeAudioUrl(url: string, timeoutMs = 2600): Promise<boolean> {
  const withTimeout = <T,>(p: Promise<T>): Promise<T> =>
    Promise.race([
      p,
      new Promise<T>((_, reject) => window.setTimeout(() => reject(new Error('probe timeout')), timeoutMs)),
    ]);
  if (typeof window !== 'undefined' && typeof window.byazenNativeHttp === 'function') {
    try {
      const raw = await withTimeout(window.byazenNativeHttp('GET', url, '', '', '', 'resolve'));
      if (!raw) return false;
      const parsed = JSON.parse(raw) as { status?: number };
      const status = asNumber(parsed?.status);
      return status >= 200 && status < 400;
    } catch {
      return false;
    }
  }
  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { signal: controller.signal, headers: { Range: 'bytes=0-0' } });
      return res.ok || res.status === 206 || res.status === 200;
    } finally {
      window.clearTimeout(timer);
    }
  } catch {
    return false;
  }
}

/** Живой Invidious local=true прокси полного трека (без googlevideo, без API-вызовов). */
export async function resolveInvidiousLocalStream(
  videoId: string,
  timeoutMs = 2600,
): Promise<string | null> {
  const cached = streamUrlCache.get(`invlocal:${videoId}`);
  if (cached && Date.now() - cached.ts < 20 * 60 * 1000) return cached.url;
  const candidates: string[] = [];
  for (const itag of INVIDIOUS_LOCAL_ITAGS) {
    for (const base of INVIDIOUS_INSTANCES) {
      candidates.push(`${base}/latest_version?id=${encodeURIComponent(videoId)}&itag=${itag}&local=true`);
    }
  }
  try {
    const url = await raceFirstSuccess<string>(
      candidates.map((candidate) => () =>
        probeAudioUrl(candidate, timeoutMs).then((ok) => {
          if (!ok) throw new Error('probe failed');
          return candidate;
        }),
      ),
    );
    streamUrlCache.set(`invlocal:${videoId}`, { ts: Date.now(), url });
    return url;
  } catch {
    return null;
  }
}

const SAAVN_INSTANCES = [
  'https://saavn.dev',
  'https://jiosaavn-api-privatecvc2.vercel.app',
  'https://jiosaavn-api-ts.vercel.app',
  'https://saavn.sumit.co',
];

const JAMENDO_SEARCH =
  'https://api.jamendo.com/v3.0/tracks/?client_id=56d30c95&format=json&limit=25&audioformat=mp32';

const ARCHIVE_SEARCH = 'https://archive.org/advancedsearch.php';

const CORS_PROXIES = [
  (url: string) => `https://corsproxy.io/?url=${encodeURIComponent(url)}`,
  (url: string) => `https://api.allorigins.win/raw?url=${encodeURIComponent(url)}`,
  (url: string) => `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(url)}`,
];

/* --------------------------- LRU-кэш поиска --------------------------- */

const searchCache = new Map<string, { ts: number; tracks: Track[] }>();
const ytCache = new Map<string, { ts: number; items: YouTubeItem[] }>();
const streamUrlCache = new Map<string, { ts: number; url: string }>();
const CACHE_TTL_MS = 5 * 60 * 1000;

function getCachedTracks(key: string): Track[] | null {
  const hit = searchCache.get(key);
  if (hit && Date.now() - hit.ts < CACHE_TTL_MS) return hit.tracks;
  return null;
}

function setCachedTracks(key: string, tracks: Track[]) {
  if (!tracks.length) return;
  if (searchCache.size > 80) {
    const first = searchCache.keys().next().value;
    if (first) searchCache.delete(first);
  }
  searchCache.set(key, { ts: Date.now(), tracks });
}

/* --------------------- Быстрые конкурентные запросы ------------------- */

async function fetchJson<T>(
  url: string,
  timeout = 3800,
  externalSignal?: AbortSignal,
): Promise<T> {
  const browserFetch = async (): Promise<T> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    const onAbort = () => controller.abort();
    externalSignal?.addEventListener('abort', onAbort, { once: true });
    try {
      const response = await fetch(url, {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return (await response.json()) as T;
    } finally {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onAbort);
    }
  };

  // Запускаем нативный WinHTTP (без CORS!) И браузерный fetch ПАРАЛЛЕЛЬНО — кто ответит за первые миллисекунды, тот побеждает!
  if (typeof window !== 'undefined' && typeof window.byazenNativeHttp === 'function') {
    const nativeFetch = async (): Promise<T> => {
      const nativePromise = window.byazenNativeHttp!('GET', url, '', '').then((raw) => {
        if (!raw) throw new Error('Empty native HTTP response');
        return JSON.parse(raw) as T;
      });
      const timeoutPromise = new Promise<never>((_, reject) => {
        const t = window.setTimeout(() => reject(new Error('Native HTTP timeout')), timeout);
        externalSignal?.addEventListener(
          'abort',
          () => {
            window.clearTimeout(t);
            reject(new Error('Aborted'));
          },
          { once: true },
        );
      });
      return Promise.race([nativePromise, timeoutPromise]);
    };
    return raceFirstSuccess([nativeFetch, browserFetch]);
  }

  return browserFetch();
}

async function fetchText(
  url: string,
  timeout = 3800,
  externalSignal?: AbortSignal,
): Promise<string> {
  const browserFetch = async (): Promise<string> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    const onAbort = () => controller.abort();
    externalSignal?.addEventListener('abort', onAbort, { once: true });
    try {
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.text();
    } finally {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onAbort);
    }
  };

  if (typeof window !== 'undefined' && typeof window.byazenNativeHttp === 'function') {
    const nativeFetch = async (): Promise<string> => {
      const raw = await window.byazenNativeHttp!('GET', url, '', '');
      if (!raw) throw new Error('Empty native text');
      return raw;
    };
    return raceFirstSuccess([nativeFetch, browserFetch]);
  }
  return browserFetch();
}

async function raceFirstSuccess<T>(tasks: Array<() => Promise<T>>): Promise<T> {
  if (!tasks.length) throw new Error('No tasks');
  return new Promise<T>((resolve, reject) => {
    let rejectedCount = 0;
    let lastError: unknown = null;
    let settled = false;
    for (const fn of tasks) {
      Promise.resolve()
        .then(fn)
        .then((val) => {
          if (!settled) {
            settled = true;
            resolve(val);
          }
        })
        .catch((err) => {
          lastError = err;
          rejectedCount += 1;
          if (!settled && rejectedCount === tasks.length) {
            reject(lastError instanceof Error ? lastError : new Error('All endpoints failed'));
          }
        });
    }
  });
}

async function fetchJsonWithProxy<T>(url: string, signal?: AbortSignal): Promise<T> {
  return raceFirstSuccess([
    () => fetchJson<T>(url, 4500, signal),
    ...CORS_PROXIES.map((make) => () => fetchJson<T>(make(url), 5500, signal)),
  ]);
}

function asNumber(value: unknown, fallback = 0): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function normKey(artist: string, title: string): string {
  return `${artist} ${title}`
    .toLowerCase()
    .replace(/\(.*?\)|\[.*?\]/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export function deduplicateTracks(lists: Track[][]): Track[] {
  const seen = new Map<string, Track>();
  for (const list of lists) {
    for (const track of list) {
      // Отсекаем любые короткие урезанные ролики/превью <= 35 сек!
      if (track.preview) continue;
      if (track.duration > 0 && track.duration <= 35 && track.source !== 'local' && track.source !== 'file') {
        continue;
      }
      const key = normKey(track.artist, track.title) || track.id;
      const existing = seen.get(key);
      if (!existing) {
        seen.set(key, { ...track, preview: false });
      } else {
        const existingDirect = Boolean(existing.src && !existing.src.startsWith('yt:'));
        const candidateDirect = Boolean(track.src && !track.src.startsWith('yt:'));
        if (!existingDirect && candidateDirect) {
          seen.set(key, {
            ...track,
            cover: track.cover || existing.cover,
            src: track.src,
            preview: false,
            youtubeId: track.youtubeId || existing.youtubeId,
            streamQuery: track.streamQuery || existing.streamQuery,
            duration: Math.max(track.duration || 0, existing.duration || 0),
          });
        } else {
          seen.set(key, {
            ...existing,
            cover: existing.cover || track.cover,
            src: existingDirect ? existing.src : existing.src || track.src,
            preview: false,
            youtubeId: existing.youtubeId || track.youtubeId,
            streamQuery: existing.streamQuery || track.streamQuery,
            duration: Math.max(existing.duration || 0, track.duration || 0),
          });
        }
      }
    }
  }
  return Array.from(seen.values());
}

/* ------------------------------ Deezer ------------------------------ */

interface DeezerTrack {
  id: number;
  title: string;
  duration: number;
  preview?: string;
  artist?: { name?: string };
  album?: { title?: string; cover_medium?: string; cover_big?: string };
}

function mapDeezer(
  item: DeezerTrack,
  overrideSource?: SourceKind,
  badge?: string,
): Track {
  const artist = item.artist?.name || 'Deezer';
  const source = overrideSource || 'deezer';
  return {
    id: `${source}-dz-${item.id}`,
    title: item.title,
    artist,
    album: item.album?.title,
    cover:
      item.album?.cover_big ||
      item.album?.cover_medium ||
      makeCover(`${source}-${item.id}`, item.title, artist),
    src: undefined,
    duration: asNumber(item.duration),
    genre: badge || 'Deezer · Полный поток',
    source,
    preview: false,
    streamQuery: `${artist} - ${item.title}`,
    externalUrl: `https://www.deezer.com/track/${item.id}`,
  };
}

function deezerJsonp<T>(pathAndQuery: string, timeout = 4500): Promise<T> {
  return new Promise((resolve, reject) => {
    if (typeof document === 'undefined') {
      reject(new Error('Нет DOM'));
      return;
    }
    const cb = `__byazenDz${Date.now()}${Math.floor(Math.random() * 100000)}`;
    const script = document.createElement('script');
    const timer = window.setTimeout(() => {
      cleanup();
      reject(new Error('Deezer JSONP timeout'));
    }, timeout);

    const cleanup = () => {
      window.clearTimeout(timer);
      delete (window as unknown as Record<string, unknown>)[cb];
      script.remove();
    };

    (window as unknown as Record<string, unknown>)[cb] = (
      data: T & { error?: { message?: string } },
    ) => {
      cleanup();
      if (data && typeof data === 'object' && 'error' in data && data.error) {
        reject(new Error(data.error.message || 'Deezer error'));
        return;
      }
      resolve(data);
    };

    const sep = pathAndQuery.includes('?') ? '&' : '?';
    script.src = `${DEEZER}${pathAndQuery}${sep}output=jsonp&callback=${cb}`;
    script.onerror = () => {
      cleanup();
      reject(new Error('Deezer JSONP ошибка загрузки'));
    };
    document.head.appendChild(script);
  });
}

export async function deezerChart(
  signal?: AbortSignal,
  _allowPreviewSrc = false,
): Promise<Track[]> {
  const cacheKey = 'deezer:__chart__:full';
  const cached = getCachedTracks(cacheKey);
  if (cached) return cached;
  const data = await raceFirstSuccess([
    () => deezerJsonp<{ data?: DeezerTrack[] }>('/chart/0/tracks?limit=40'),
    () => fetchJsonWithProxy<{ data?: DeezerTrack[] }>(`${DEEZER}/chart/0/tracks?limit=40`, signal),
  ]);
  const list = (data.data || [])
    .filter((t) => Boolean(t.title) && asNumber(t.duration) > 35)
    .map((t) => mapDeezer(t, 'deezer'));
  warmTopTracks(list, 10);
  setCachedTracks(cacheKey, list);
  return list;
}

export async function searchDeezer(
  query: string,
  signal?: AbortSignal,
  _allowPreviewSrc = false,
): Promise<Track[]> {
  const q = query.trim();
  if (!q) return deezerChart(signal);
  const key = `deezer:full:${q.toLowerCase()}`;
  const cached = getCachedTracks(key);
  if (cached) return cached;

  const encoded = encodeURIComponent(q);
  const data = await raceFirstSuccess([
    () => deezerJsonp<{ data?: DeezerTrack[] }>(`/search?q=${encoded}&limit=35`),
    () => fetchJsonWithProxy<{ data?: DeezerTrack[] }>(`${DEEZER}/search?q=${encoded}&limit=35`, signal),
  ]);
  const list = (data.data || [])
    .filter((t) => Boolean(t.title) && asNumber(t.duration) > 35)
    .map((t) => mapDeezer(t, 'deezer'));
  warmTopTracks(list, 8);
  setCachedTracks(key, list);
  return list;
}

/* --------------------------- Apple / iTunes -------------------------- */

interface ITunesItem {
  trackId: number;
  trackName?: string;
  artistName?: string;
  collectionName?: string;
  artworkUrl100?: string;
  previewUrl?: string;
  trackTimeMillis?: number;
  primaryGenreName?: string;
}

function itunesJsonp<T>(query: string, country = 'RU', timeout = 4500): Promise<T> {
  return new Promise((resolve, reject) => {
    if (typeof document === 'undefined') {
      reject(new Error('Нет DOM'));
      return;
    }
    const cb = `__byazenIt${Date.now()}${Math.floor(Math.random() * 100000)}`;
    const script = document.createElement('script');
    const timer = window.setTimeout(() => {
      cleanup();
      reject(new Error('iTunes JSONP timeout'));
    }, timeout);

    const cleanup = () => {
      window.clearTimeout(timer);
      delete (window as unknown as Record<string, unknown>)[cb];
      script.remove();
    };

    (window as unknown as Record<string, unknown>)[cb] = (data: T) => {
      cleanup();
      resolve(data);
    };

    script.src = `${ITUNES}?term=${encodeURIComponent(query)}&country=${country}&media=music&entity=song&limit=35&callback=${cb}`;
    script.onerror = () => {
      cleanup();
      reject(new Error('iTunes JSONP ошибка загрузки'));
    };
    document.head.appendChild(script);
  });
}

export async function searchITunes(
  query: string,
  signal?: AbortSignal,
  country = 'RU',
  _allowPreviewSrc = false,
): Promise<Track[]> {
  const q = query.trim() || 'top hits';
  const key = `itunes:${country}:full:${q.toLowerCase()}`;
  const cached = getCachedTracks(key);
  if (cached) return cached;

  const data = await raceFirstSuccess([
    () =>
      fetchJson<{ results?: ITunesItem[] }>(
        `${ITUNES}?term=${encodeURIComponent(q)}&country=${country}&media=music&entity=song&limit=35`,
        4500,
        signal,
      ),
    () => itunesJsonp<{ results?: ITunesItem[] }>(q, country),
  ]);

  const list = (data.results || [])
    .filter((t) => Boolean(t.trackName) && Math.round(asNumber(t.trackTimeMillis) / 1000) > 35)
    .map((t) => {
      const artist = t.artistName || 'Apple Music';
      const title = t.trackName || 'Без названия';
      const art = (t.artworkUrl100 || '').replace('100x100bb', '600x600bb');
      return {
        id: `itunes-${t.trackId}`,
        title,
        artist,
        album: t.collectionName,
        cover: art || makeCover(`itunes-${t.trackId}`, title, artist),
        src: undefined,
        duration: Math.round(asNumber(t.trackTimeMillis) / 1000),
        genre: t.primaryGenreName ? `${t.primaryGenreName} · Полный` : 'Apple · Полный поток',
        source: 'itunes' as const,
        preview: false,
        streamQuery: `${artist} - ${title}`,
        externalUrl: `https://music.apple.com/search?term=${encodeURIComponent(`${artist} ${title}`)}`,
      };
    });
  warmTopTracks(list, 8);
  setCachedTracks(key, list);
  return list;
}

/* ------------------------------ Audius ------------------------------ */

interface AudiusTrack {
  id: string;
  title: string;
  duration: number;
  genre?: string;
  user?: { name?: string };
  artwork?: { '150x150'?: string; '480x480'?: string; '1000x1000'?: string };
}

const DEFAULT_AUDIUS_HOSTS = [
  'https://discoveryprovider.audius.co',
  'https://discoveryprovider2.audius.co',
  'https://discoveryprovider3.audius.co',
];

let audiusHosts: string[] | null = null;

async function getAudiusHosts(signal?: AbortSignal): Promise<string[]> {
  if (audiusHosts?.length) return audiusHosts;
  try {
    const data = await fetchJson<{ data?: string[] }>(AUDIUS_DISCOVERY, 1800, signal);
    const list = (data.data || []).filter(Boolean);
    if (list.length) {
      audiusHosts = list;
      return list;
    }
  } catch {
    /* fallback to default fast hosts */
  }
  audiusHosts = DEFAULT_AUDIUS_HOSTS;
  return audiusHosts;
}

export async function searchAudius(query: string, signal?: AbortSignal): Promise<Track[]> {
  const q = query.trim() || 'phonk';
  const key = `audius:${q.toLowerCase()}`;
  const cached = getCachedTracks(key);
  if (cached) return cached;

  const hosts = await getAudiusHosts(signal);
  const data = await raceFirstSuccess(
    hosts.slice(0, 3).map(
      (host) => async () => {
        const res = await fetchJson<{ data?: AudiusTrack[] }>(
          `${host}/v1/tracks/search?query=${encodeURIComponent(q)}&app_name=ByAzen&limit=30`,
          2800,
          signal,
        );
        return { host, items: res.data || [] };
      },
    ),
  );

  const list = data.items
    .filter((t) => asNumber(t.duration) > 35)
    .map((t) => {
      const artist = t.user?.name || 'Audius';
      return {
        id: `audius-${t.id}`,
        title: t.title,
        artist,
        cover:
          t.artwork?.['480x480'] ||
          t.artwork?.['1000x1000'] ||
          makeCover(`audius-${t.id}`, t.title, artist),
        src: `${data.host}/v1/tracks/${t.id}/stream?app_name=ByAzen`,
        duration: asNumber(t.duration),
        genre: t.genre ? `${t.genre} · Полный` : 'Audius · Полный',
        source: 'audius' as const,
        preview: false,
        externalUrl: `https://audius.co/tracks/${t.id}`,
      };
    });
  setCachedTracks(key, list);
  return list;
}

/* --------------------- JioSaavn + Internet Archive (ПРЯМЫЕ ПОЛНЫЕ ТРЕКИ!) --------------------- */

interface SaavnSongItem {
  id?: string;
  name?: string;
  title?: string;
  duration?: number | string;
  primaryArtists?: string;
  artists?: { primary?: Array<{ name?: string }> };
  album?: { name?: string };
  image?: Array<{ url?: string; link?: string; quality?: string }>;
  downloadUrl?: Array<{ url?: string; link?: string; quality?: string }>;
}

interface SaavnSearchResponse {
  data?: {
    results?: SaavnSongItem[];
  };
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&#039;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

/**
 * Прямой каталог полных студийных MP4/AAC треков (160–320 kbps, полная длительность 2–6 мин!).
 * Возвращает готовый прямой URL потока сразу в ответе поиска — играет за 0 мс и ЦЕЛИКОМ!
 */
export async function searchSaavnFull(
  query: string,
  signal?: AbortSignal,
  overrideSource: SourceKind = 'spotify',
): Promise<Track[]> {
  const q = query.trim();
  if (!q) return [];
  const cacheKey = `saavn:${overrideSource}:${q.toLowerCase()}`;
  const cached = getCachedTracks(cacheKey);
  if (cached) return cached;

  const tasks = SAAVN_INSTANCES.map((base) => async (): Promise<Track[]> => {
    const data = await fetchJson<SaavnSearchResponse & { results?: SaavnSongItem[] }>(
      `${base}/api/search/songs?query=${encodeURIComponent(q)}&limit=25`,
      2600,
      signal,
    );
    const results = data.data?.results || data.results || [];
    const mapped: Track[] = [];
    for (const item of results) {
      const downloads = item.downloadUrl || [];
      const bestAudio =
        downloads[downloads.length - 1]?.url ||
        downloads[downloads.length - 1]?.link ||
        downloads[0]?.url ||
        downloads[0]?.link;
      if (!bestAudio) continue;
      // Принудительно HTTPS, чтобы WebView2 на https://byazen.app не блокировал поток как Mixed Content!
      const safeAudio = bestAudio.replace(/^http:\/\//i, 'https://');

      const imgs = item.image || [];
      const bestImg = (
        imgs[imgs.length - 1]?.url ||
        imgs[imgs.length - 1]?.link ||
        imgs[0]?.url ||
        imgs[0]?.link ||
        ''
      ).replace(/^http:\/\//i, 'https://');

      const rawTitle = decodeHtmlEntities(item.name || item.title || 'Без названия');
      const rawArtist = decodeHtmlEntities(
        item.artists?.primary?.map((a) => a.name).filter(Boolean).join(', ') ||
          item.primaryArtists ||
          'Music',
      );
      const dur = asNumber(item.duration);
      if (dur > 0 && dur <= 35) continue;

      mapped.push({
        id: `${overrideSource}-sv-${item.id || mapped.length}`,
        title: rawTitle,
        artist: rawArtist,
        album: item.album?.name ? decodeHtmlEntities(item.album.name) : undefined,
        cover: bestImg || makeCover(`sv-${item.id}`, rawTitle, rawArtist),
        src: safeAudio,
        duration: dur,
        genre:
          overrideSource === 'spotify'
            ? 'Dotify · Полный 320k'
            : overrideSource === 'yandex'
              ? 'Яндекс · Полный поток'
              : overrideSource === 'vk'
                ? 'VK · Полный поток'
                : 'Полный трек',
        source: overrideSource,
        preview: false,
        streamQuery: `${rawArtist} - ${rawTitle}`,
      });
    }
    if (!mapped.length) throw new Error('Empty Saavn');
    return mapped;
  });

  try {
    const list = await raceFirstSuccess(tasks);
    setCachedTracks(cacheKey, list);
    return list;
  } catch {
    return [];
  }
}

interface JamendoItem {
  id?: string;
  name?: string;
  artist_name?: string;
  album_name?: string;
  album_image?: string;
  image?: string;
  audio?: string;
  duration?: number;
}

export async function searchJamendoFull(
  query: string,
  signal?: AbortSignal,
  overrideSource: SourceKind = 'audius',
): Promise<Track[]> {
  const q = query.trim() || 'electronic';
  const cacheKey = `jamendo:${overrideSource}:${q.toLowerCase()}`;
  const cached = getCachedTracks(cacheKey);
  if (cached) return cached;

  try {
    const data = await fetchJson<{ results?: JamendoItem[] }>(
      `${JAMENDO_SEARCH}&namesearch=${encodeURIComponent(q)}`,
      2600,
      signal,
    );
    const list = (data.results || [])
      .filter((t) => Boolean(t.audio) && asNumber(t.duration) > 35)
      .map((t, idx) => {
        const title = t.name || 'Без названия';
        const artist = t.artist_name || 'Jamendo';
        const img = (t.album_image || t.image || '').replace(/^http:\/\//i, 'https://');
        return {
          id: `${overrideSource}-jm-${t.id || idx}`,
          title,
          artist,
          album: t.album_name,
          cover: img || makeCover(`jm-${t.id || idx}`, title, artist),
          src: (t.audio || '').replace(/^http:\/\//i, 'https://'),
          duration: asNumber(t.duration),
          genre: 'Полный MP3',
          source: overrideSource,
          preview: false,
          streamQuery: `${artist} - ${title}`,
        };
      });
    if (list.length) setCachedTracks(cacheKey, list);
    return list;
  } catch {
    return [];
  }
}

interface ArchiveDoc {
  identifier?: string;
  title?: string;
  creator?: string | string[];
}

export async function searchArchiveFull(
  query: string,
  signal?: AbortSignal,
): Promise<Track[]> {
  const q = query.trim();
  if (!q) return [];
  const url = `${ARCHIVE_SEARCH}?q=${encodeURIComponent(
    `(${q}) AND mediatype:(audio) AND format:(VBR MP3)`,
  )}&fl[]=identifier&fl[]=title&fl[]=creator&rows=8&page=1&output=json`;

  try {
    const data = await fetchJson<{ response?: { docs?: ArchiveDoc[] } }>(url, 4200, signal);
    const docs = (data.response?.docs || []).filter((d) => Boolean(d.identifier)).slice(0, 4);
    const tracks = await Promise.all(
      docs.map(async (doc): Promise<Track | null> => {
        try {
          const id = doc.identifier!;
          const meta = await fetchJson<{
            files?: Array<{ name?: string; format?: string; length?: string }>;
          }>(`https://archive.org/metadata/${id}`, 3500, signal);
          const mp3 = (meta.files || []).find(
            (f) => f.name && /\.mp3$/i.test(f.name) && asNumber(f.length) > 45,
          );
          if (!mp3?.name) return null;
          const artist = Array.isArray(doc.creator)
            ? doc.creator[0] || 'Archive'
            : doc.creator || 'Archive';
          const title = doc.title || mp3.name.replace(/\.mp3$/i, '');
          return {
            id: `archive-${id}`,
            title,
            artist,
            cover: `https://archive.org/services/img/${id}`,
            src: `https://archive.org/download/${id}/${encodeURIComponent(mp3.name)}`,
            duration: Math.round(asNumber(mp3.length)),
            genre: 'Полный MP3',
            source: 'audius',
            preview: false,
          };
        } catch {
          return null;
        }
      }),
    );
    return tracks.filter((t): t is Track => Boolean(t));
  } catch {
    return [];
  }
}

/* --------------------- Hitmo / Hitmox (полные MP3, русский каталог!) --------------------- */

/**
 * Hitmo — крупнейший открытый каталог полных MP3 в РФ (ранжирование #1-2 в RU).
 * JSON API отдаёт готовые прямые ссылки на MP3 (CORS открыт), зеркала рендерят
 * разметку li.tracks__item с data-musmeta и /get/music/.../*.mp3.
 */
const HITMO_API = 'https://bakha.me/hitmoz';
const HITMO_MIRRORS = [
  'https://ru.hitmox.net',
  'https://ru.hitmox.com',
  'https://eu.hitmoz.com',
  'https://ru.hitmox.org',
  'https://hitmo.me',
  'https://hitmox.net',
];
// Живое зеркало: .org/.com/.me фильтруются ТСПУ у части провайдеров РФ, поэтому все
// ссылки на аудио нормализуем на ru.hitmox.net — путь /get/... на всех зеркалах одинаковый.
const HITMO_PREFERRED_MIRROR = 'https://ru.hitmox.net';
const HITMO_MIRROR_HOSTS = new Set([
  'ru.hitmox.com',
  'ru.hitmox.net',
  'eu.hitmoz.com',
  'ru.hitmox.org',
  'hitmox.net',
  'hitmo.me',
  'hitmo.org',
  'hitmo.com',
  'hitmox.org',
  'hitmoz.com',
]);

/** Переписывает любой известный hitmo-хост на живое зеркало (ru.hitmox.net). */
function rewriteHitmoMirrorUrl(url: string): string {
  try {
    const u = new URL(url);
    if (HITMO_MIRROR_HOSTS.has(u.hostname.toLowerCase())) {
      return `${HITMO_PREFERRED_MIRROR}${u.pathname}${u.search}`;
    }
    return url;
  } catch {
    return url;
  }
}

interface HitmoSong {
  id?: string | number;
  title?: string;
  artist?: string;
  duration?: string;
  seconds?: number | string;
  cover?: string;
  img?: string;
  url?: string;
  download?: string;
  stream?: string;
  link?: string;
}

interface HitmoSearchResponse {
  success?: boolean;
  count?: number;
  source?: string;
  songs?: HitmoSong[];
}

function parseClock(value?: string): number {
  if (!value) return 0;
  const parts = value.trim().split(':').map((n) => Number(n) || 0);
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0] || 0;
}

function absoluteHitmoUrl(url: string | undefined, mirror = HITMO_MIRRORS[0]): string | null {
  if (!url) return null;
  try {
    return rewriteHitmoMirrorUrl(new URL(url, mirror).toString().replace(/^http:\/\//i, 'https://'));
  } catch {
    return null;
  }
}

function hitmoMirrorFromResponse(data: HitmoSearchResponse): string {
  try {
    if (data.source) {
      const u = new URL(data.source);
      return `${u.protocol}//${u.host}`;
    }
  } catch {
    /* игнорируем — используем дефолтное зеркало */
  }
  return HITMO_MIRRORS[0];
}

/** Надёжная кириллица→латиница для редких случаев, когда запись не найдена по исходному запросу. */
export function transliterateRuToEn(input: string): string {
  const map: Record<string, string> = {
    а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'yo', ж: 'zh', з: 'z',
    и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r',
    с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch',
    ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
  };
  return input
    .split('')
    .map((ch) => map[ch.toLowerCase()] ?? (ch === ch.toUpperCase() && map[ch.toLowerCase()] !== undefined
      ? (map[ch.toLowerCase()] as string).toUpperCase()
      : ch))
    .join('');
}

export function isHitmoStreamUrl(url?: string | null): boolean {
  if (!url) return false;
  try {
    const u = new URL(url);
    return /hitmo/i.test(u.host) && /\/get\/(music|cuts)\//i.test(u.pathname);
  } catch {
    return false;
  }
}

function mapHitmoSongs(
  songs: HitmoSong[],
  mirror: string,
  overrideSource: SourceKind,
  badge: string,
): Track[] {
  const out: Track[] = [];
  for (const song of songs) {
    const direct = absoluteHitmoUrl(song.download, mirror) || absoluteHitmoUrl(song.stream, mirror);
    if (!direct) continue;
    const title = (song.title || '').toString().trim();
    if (!title) continue;
    const artist = (song.artist || '').toString().trim() || 'Hitmo';
    const seconds = asNumber(song.seconds) || parseClock(song.duration);
    if (seconds > 0 && seconds <= 35) continue;
    const cover = absoluteHitmoUrl(song.cover, mirror) || makeCover(`hm-${song.id}-${title}`, title, artist);
    out.push({
      id: `${overrideSource}-hm-${song.id ?? out.length}-${Math.abs(normKey(artist, title).length)}`,
      title,
      artist,
      cover,
      src: direct,
      duration: Math.round(seconds),
      genre: badge,
      source: overrideSource,
      preview: false,
      streamQuery: `${artist} - ${title}`,
      externalUrl: absoluteHitmoUrl(song.link, mirror) || undefined,
    });
  }
  return out;
}

function parseHitmoMirrorHtml(
  html: string,
  mirror: string,
  overrideSource: SourceKind,
  badge: string,
): Track[] {
  const out: Track[] = [];
  if (!html) return out;
  for (const chunk of html.split('<li')) {
    const m = chunk.match(/data-musmeta='([^']+)'/);
    if (!m) continue;
    let meta: HitmoSong;
    try {
      meta = JSON.parse(
        m[1]
          .replace(/&quot;/g, '"')
          .replace(/&amp;/g, '&')
          .replace(/&#0?39;|&apos;/g, "'")
          .replace(/&nbsp;/g, ' '),
      );
    } catch {
      continue;
    }
    const direct = absoluteHitmoUrl(meta.url, mirror);
    if (!direct) continue;
    const title = (meta.title || '').toString().trim();
    if (!title) continue;
    const artist = (meta.artist || '').toString().trim() || 'Hitmo';
    const durM = chunk.match(/track__fulltime[^>]*>\s*([\d:]+)\s*</) || chunk.match(/(\d{1,2}:\d{2})/);
    const seconds = parseClock(durM?.[1]);
    if (seconds > 0 && seconds <= 35) continue;
    const songId = chunk.match(/\/song\/(\d+)/)?.[1] || String(out.length);
    const cover = absoluteHitmoUrl(meta.cover || meta.img, mirror) || makeCover(`hm-${songId}`, title, artist);
    out.push({
      id: `${overrideSource}-hm-${songId}`,
      title,
      artist,
      cover,
      src: direct,
      duration: Math.round(seconds),
      genre: badge,
      source: overrideSource,
      preview: false,
      streamQuery: `${artist} - ${title}`,
      externalUrl: `${mirror}/song/${songId}`,
    });
    if (out.length >= 25) break;
  }
  return out;
}

async function searchHitmoViaMirrors(
  query: string,
  signal: AbortSignal | undefined,
  overrideSource: SourceKind,
  badge: string,
): Promise<Track[]> {
  for (const mirror of HITMO_MIRRORS) {
    try {
      const html = await fetchText(`${mirror}/search?q=${encodeURIComponent(query)}`, 3400, signal);
      const list = parseHitmoMirrorHtml(html, mirror, overrideSource, badge);
      if (list.length) return list;
    } catch {
      /* зеркало недоступно — пробуем следующее */
    }
  }
  return [];
}

export async function searchHitmoFull(
  query: string,
  signal?: AbortSignal,
  overrideSource: SourceKind = 'spotify',
  badge = 'Hitmo · Полный MP3',
): Promise<Track[]> {
  const q = query.trim();
  if (!q) return [];
  const cacheKey = `hitmo:${overrideSource}:${badge}:${q.toLowerCase()}`;
  const cached = getCachedTracks(cacheKey);
  if (cached) return cached;

  let list: Track[] = [];
  // 1) Публичный JSON API (быстро, CORS открыт, лимит до 400 результатов)
  try {
    const data = await fetchJson<HitmoSearchResponse>(
      `${HITMO_API}/search?q=${encodeURIComponent(q)}&limit=35`,
      4200,
      signal,
    );
    const mirror = hitmoMirrorFromResponse(data);
    list = mapHitmoSongs(Array.isArray(data.songs) ? data.songs : [], mirror, overrideSource, badge);
  } catch {
    list = [];
  }

  // 2) Кириллица не нашла — пробуем транслитерацию латиницей
  if (list.length < 3 && /[а-яё]/i.test(q)) {
    const translit = transliterateRuToEn(q).trim();
    if (translit && translit !== q && /[a-z0-9]/i.test(translit)) {
      try {
        const data = await fetchJson<HitmoSearchResponse>(
          `${HITMO_API}/search?q=${encodeURIComponent(translit)}&limit=35`,
          4200,
          signal,
        );
        const mirror = hitmoMirrorFromResponse(data);
        const extra = mapHitmoSongs(Array.isArray(data.songs) ? data.songs : [], mirror, overrideSource, badge);
        if (extra.length) {
          const seen = new Set(list.map((t) => normKey(t.artist, t.title)));
          for (const t of extra) {
            const key = normKey(t.artist, t.title);
            if (!seen.has(key)) {
              seen.add(key);
              list.push(t);
            }
          }
        }
      } catch {
        /* API недоступен — ниже попробуем прямые зеркала */
      }
    }
  }

  // 3) API не ответил вообще — прямые зеркала HTML через нативный WinHTTP (CORS не нужен)
  if (!list.length) {
    list = await searchHitmoViaMirrors(q, signal, overrideSource, badge);
  }

  if (list.length) setCachedTracks(cacheKey, list);
  return list;
}

/**
 * Разрешает конечный публичный CDN-URL (deliciousoranges / deliciouspeaches) для промежуточных
 * ссылок /get/music/... /get/cuts/... Hitmo: те отдают страницу песни без Referer-заголовка зеркала.
 * В нативном ByAzen.exe это делает WinHTTP (Range: bytes=0-0 + Referer) без скачивания тела.
 * В браузере пробуем прямой URL (<audio> сам пришлёт корректный Referer/Origin по правилам медиа).
 */
const hitmoResolveCache = new Map<string, { ts: number; url: string }>();
const HITMO_RESOLVE_TTL_MS = 45 * 60 * 1000;

/**
 * Разрешает конечную ссылку на аудио для промежуточных адресов Hitmo (/get/music|cuts/...),
 * которые без Referer отдают HTML-страницу песни вместо MP3.
 * Порядок попыток:
 *   1) нативный WinHTTP «resolve» (Range 0-0 + Referer) → конечный CDN-URL (мгновенное стримирование);
 *   2) нативный WinHTTP «audio» (полное тело с Referer) → blob URL (гарантированное воспроизведение);
 *   3) браузер: same-origin прокси /__hitmo__?u=... (vite preview) с нужным Referer.
 */
export async function resolveHitmoStreamUrl(rawUrl: string): Promise<string | null> {
  const url = (rawUrl || '').trim();
  if (!url) return null;
  if (!isHitmoStreamUrl(url)) return url;

  const cached = hitmoResolveCache.get(url);
  if (cached && Date.now() - cached.ts < HITMO_RESOLVE_TTL_MS) return cached.url;

  let referer = 'https://ru.hitmox.com/';
  try {
    referer = `${new URL(url).origin}/`;
  } catch {
    /* дефолтное зеркало */
  }

  if (typeof window !== 'undefined' && typeof window.byazenNativeHttp === 'function') {
    // 0) Мгновенный путь: нативный потоковый мост byazen.app/stream/<base64url(url)>
    //    (WinHTTP + Referer + Range прямо в <audio>, старт < 0.5 с, перемотка через 206)
    const bridge = hitmoBridgeUrl(url);
    if (bridge) {
      hitmoResolveCache.set(url, { ts: Date.now(), url: bridge });
      return bridge;
    }
    // 1) Одношаговое разрешение CDN-адреса после редиректов
    try {
      const raw = await window.byazenNativeHttp('GET', url, '', '', referer, 'resolve');
      if (raw) {
        const parsed = JSON.parse(raw) as { finalUrl?: string; status?: number; contentType?: string };
        const finalUrl = (parsed?.finalUrl || '').trim();
        const status = asNumber(parsed?.status);
        const finalOk =
          Boolean(finalUrl) &&
          /^https:\/\//i.test(finalUrl) &&
          !isHitmoStreamUrl(finalUrl) &&
          isLikelyAudioUrl(finalUrl, parsed?.contentType) &&
          (status === 0 || status === 200 || status === 206);
        if (finalOk) {
          hitmoResolveCache.set(url, { ts: Date.now(), url: finalUrl });
          return finalUrl;
        }
      }
    } catch {
      /* идём к полному скачиванию */
    }
    // 2) Гарантированный путь — скачиваем тело через WinHTTP с Referer
    const blob = await nativeAudioDownload(url, referer);
    if (blob) {
      hitmoResolveCache.set(url, { ts: Date.now(), url: blob });
      return blob;
    }
    return null;
  }

  // 3) Обычный браузер: same-origin прокси с Referer (vite preview отдаёт /__hitmo__?u=...)
  if (typeof window !== 'undefined') {
    const proxied = `/__hitmo__?u=${encodeURIComponent(url)}`;
    hitmoResolveCache.set(url, { ts: Date.now(), url: proxied });
    return proxied;
  }

  return url;
}

/** Выбор лучшего трека Hitmo под целевой «Артист — Название» (максимум 5 кандидатов проверяется мэтчем). */
function pickHitmoTrack(list: Track[], track: Track): Track | null {
  if (!list.length) return null;
  const anchorKey = normKey(track.artist, track.title);
  const exact = list.find((t) => normKey(t.artist, t.title) === anchorKey);
  if (exact) return exact;

  const titleKey = normKey('', track.title);
  const byTitle = list.find(
    (t) =>
      normKey('', t.title).includes(titleKey) ||
      (t.title.toLowerCase().includes(track.title.toLowerCase().slice(0, Math.min(10, track.title.length))) &&
        track.title.length >= 3),
  );
  if (byTitle) return byTitle;

  const anchorTitle = normKey('', track.title);
  const artistKey = normKey(track.artist, '');
  const scored = list
    .map((t) => {
      const a = normKey(t.artist, '');
      const ti = normKey('', t.title);
      let score = 0;
      if (a && artistKey && (a.includes(artistKey) || artistKey.includes(a))) score += 2;
      if (ti && anchorTitle && (ti.includes(anchorTitle) || anchorTitle.includes(ti))) score += 2;
      const dur = asNumber(t.duration);
      if (track.duration > 40 && dur > 40) {
        const delta = Math.abs(dur - track.duration);
        if (delta <= Math.max(8, track.duration * 0.06)) score += 2;
        else if (delta <= 20) score += 1;
      }
      return { t, score };
    })
    .filter((x) => x.score >= 3)
    .sort((x, y) => y.score - x.score);
  return scored[0]?.t || null;
}

/* --------------------- YouTube Music / Piped / Invidious --------------------- */

interface PipedItem {
  url?: string;
  title?: string;
  uploaderName?: string;
  thumbnail?: string;
  duration?: number;
  type?: string;
}

interface InvidiousSearchItem {
  videoId?: string;
  title?: string;
  author?: string;
  lengthSeconds?: number;
  videoThumbnails?: Array<{ url?: string; quality?: string }>;
}

interface PipedAudioStream {
  url?: string;
  mimeType?: string;
  bitrate?: number;
}

interface PipedStreamsResponse {
  title?: string;
  uploader?: string;
  thumbnailUrl?: string;
  duration?: number;
  audioStreams?: PipedAudioStream[];
}

interface InvidiousVideoResponse {
  adaptiveFormats?: Array<{
    url?: string;
    type?: string;
    bitrate?: string;
  }>;
}

export type YouTubeEmbedMode = 'youtube' | 'piped' | 'invidious';

async function searchYouTubeDirectHtml(
  query: string,
  signal?: AbortSignal,
): Promise<YouTubeItem[]> {
  const html = await fetchText(
    `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}&sp=EgIQAQ%253D%253D`,
    3800,
    signal,
  );
  const marker = 'var ytInitialData = ';
  const start = html.indexOf(marker);
  if (start < 0) throw new Error('No ytInitialData');
  const jsonStart = start + marker.length;
  const end = html.indexOf(';</script>', jsonStart);
  if (end < 0) throw new Error('No end of ytInitialData');
  const raw = html.slice(jsonStart, end);

  const items: YouTubeItem[] = [];
  const seen = new Set<string>();
  const videoRegex =
    /"videoRenderer":\{"videoId":"([\w-]{11})".*?"title":\{"runs":\[\{"text":"((?:\\.|[^"\\])*)"\}.*?"lengthText":\{(?:"accessibility":\{[^}]+\},)?"simpleText":"([\d:]+)"\}/g;
  let m: RegExpExecArray | null;
  while ((m = videoRegex.exec(raw)) !== null && items.length < 25) {
    const id = m[1];
    if (seen.has(id)) continue;
    seen.add(id);
    const title = m[2].replace(/\\"/g, '"').replace(/\\u0026/g, '&');
    const parts = m[3].split(':').map((n) => Number(n) || 0);
    const duration =
      parts.length === 3
        ? parts[0] * 3600 + parts[1] * 60 + parts[2]
        : parts.length === 2
          ? parts[0] * 60 + parts[1]
          : parts[0] || 0;
    if (duration <= 35 || duration > 1200) continue;
    items.push({
      id,
      title,
      channel: 'YouTube Music',
      thumbnail: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
      duration,
      url: `https://music.youtube.com/watch?v=${id}`,
    });
  }
  if (!items.length) throw new Error('Empty direct YT parse');
  return items;
}

export async function searchYouTube(
  query: string,
  signal?: AbortSignal,
): Promise<YouTubeItem[]> {
  const q = query.trim() || 'phonk';
  const cacheKey = q.toLowerCase();
  const cached = ytCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) return cached.items;

  const pipedTasks = PIPED_INSTANCES.map((base) => async (): Promise<YouTubeItem[]> => {
    const data = await fetchJson<{ items?: PipedItem[] }>(
      `${base}/search?filter=music_songs&q=${encodeURIComponent(q)}`,
      3800,
      signal,
    );
    const items = (data.items || [])
      .map((item) => {
        const match = (item.url || '').match(/[?&]v=([\w-]{6,})/);
        const id = match?.[1] || '';
        return {
          id,
          title: item.title || 'YouTube Music',
          channel: item.uploaderName || 'YouTube',
          thumbnail: item.thumbnail || (id ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : ''),
          duration: asNumber(item.duration),
          url: id ? `https://music.youtube.com/watch?v=${id}` : '',
        };
      })
      .filter((item) => Boolean(item.id) && (item.duration === 0 || item.duration > 35));
    if (!items.length) throw new Error('Empty Piped');
    return items;
  });

  const invidiousTasks = INVIDIOUS_INSTANCES.map((base) => async (): Promise<YouTubeItem[]> => {
    const data = await fetchJson<InvidiousSearchItem[]>(
      `${base}/api/v1/search?q=${encodeURIComponent(q)}&type=video`,
      3800,
      signal,
    );
    const items = (Array.isArray(data) ? data : [])
      .filter((v) => v.videoId && asNumber(v.lengthSeconds) > 35 && asNumber(v.lengthSeconds) < 1200)
      .slice(0, 25)
      .map((v) => {
        const id = v.videoId || '';
        return {
          id,
          title: v.title || 'YouTube Music',
          channel: (v.author || 'YouTube').replace(/\s*-\s*Topic$/i, ''),
          thumbnail:
            v.videoThumbnails?.[0]?.url || `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
          duration: asNumber(v.lengthSeconds),
          url: `https://music.youtube.com/watch?v=${id}`,
        };
      });
    if (!items.length) throw new Error('Empty Invidious');
    return items;
  });

  const directHtmlTask = () => searchYouTubeDirectHtml(q, signal);

  const result = await raceFirstSuccess([directHtmlTask, ...pipedTasks, ...invidiousTasks]);
  ytCache.set(cacheKey, { ts: Date.now(), items: result });
  return result;
}

export function mapYouTubeToTrack(item: YouTubeItem, source: SourceKind = 'youtube', badge = 'Полный трек'): Track {
  const cleanArtist = item.channel.replace(/\s*-\s*Topic$/i, '').trim() || 'YouTube Music';
  return {
    id: `${source}-yt-${item.id}`,
    title: item.title,
    artist: cleanArtist,
    album: source === 'spotify' ? 'Dotify / Spotify' : source === 'yandex' ? 'Яндекс Музыка' : source === 'vk' ? 'VK Музыка' : 'YouTube Music',
    cover: item.thumbnail || makeCover(`yt-${item.id}`, item.title, cleanArtist),
    duration: item.duration,
    genre: badge,
    source,
    preview: false,
    youtubeId: item.id,
    streamQuery: `${cleanArtist} - ${item.title}`,
    externalUrl: item.url,
  };
}

export async function searchYouTubeTracks(
  query: string,
  signal?: AbortSignal,
  onPartial?: (tracks: Track[]) => void,
): Promise<Track[]> {
  const q = query.trim() || 'phonk';
  let saavnTracks: Track[] = [];
  let ytTracks: Track[] = [];
  let ruTracks: Track[] = [];
  let hitmoTracks: Track[] = [];

  const emit = () => {
    if (signal?.aborted) return [];
    const merged = deduplicateTracks([hitmoTracks, saavnTracks, ytTracks, ruTracks]);
    if (merged.length) onPartial?.(merged);
    return merged;
  };

  await Promise.allSettled([
    searchHitmoFull(q, signal, 'youtube', 'YouTube · Полный MP3').then((res) => {
      hitmoTracks = res;
      emit();
    }),
    searchSaavnFull(q, signal, 'youtube').then((res) => {
      saavnTracks = res.map((t) => ({ ...t, genre: 'YouTube · Полный 320k' }));
      emit();
    }),
    searchYouTube(q, signal).then((res) => {
      ytTracks = res.map((item) => mapYouTubeToTrack(item, 'youtube', 'YouTube · Полный'));
      emit();
    }),
    searchITunes(q, signal, 'RU', false).then((res) => {
      ruTracks = res.map((t) => ({ ...t, source: 'youtube' as const, genre: 'YouTube · Полный поток' }));
      emit();
    }),
  ]);
  const merged = emit();
  warmTopTracks(merged, 6);
  return merged;
}

const COBALT_INSTANCES = [
  'https://cobalt-api.kwiatekmiki.com',
  'https://cobalt-backend.canine.tools',
  'https://capi.3kh0.net',
];

async function postJson<T>(url: string, payload: unknown, timeout = 2600): Promise<T> {
  const body = JSON.stringify(payload);
  const browserPost = async (): Promise<T> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const res = await fetch(url, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()) as T;
    } finally {
      clearTimeout(timer);
    }
  };

  if (typeof window !== 'undefined' && typeof window.byazenNativeHttp === 'function') {
    const nativePost = async (): Promise<T> => {
      const raw = await window.byazenNativeHttp!('POST', url, body, 'application/json');
      if (!raw) throw new Error('Empty native POST');
      return JSON.parse(raw) as T;
    };
    return raceFirstSuccess([nativePost, browserPost]);
  }
  return browserPost();
}

export async function resolveYouTubeAudioStream(
  videoId: string,
  timeoutMs = 2400,
): Promise<string | null> {
  const cached = streamUrlCache.get(videoId);
  if (cached && Date.now() - cached.ts < 20 * 60 * 1000) return cached.url;

  // 1) Прямые Invidious local=true прокси — ноль API-вызовов, полный трек, живёт при ТСПУ
  const localProxy = await resolveInvidiousLocalStream(videoId, timeoutMs);
  if (localProxy) {
    streamUrlCache.set(videoId, { ts: Date.now(), url: localProxy });
    return localProxy;
  }

  const cobaltTasks = COBALT_INSTANCES.map((base) => async (): Promise<string> => {
    const data = await postJson<{ url?: string; status?: string }>(
      `${base}/`,
      {
        url: `https://www.youtube.com/watch?v=${videoId}`,
        downloadMode: 'audio',
        audioFormat: 'mp3',
      },
      timeoutMs,
    );
    if (!data.url) throw new Error('No Cobalt tunnel url');
    return data.url;
  });

  const pipedStreamTasks = PIPED_INSTANCES.map((base) => async (): Promise<string> => {
    const data = await fetchJson<PipedStreamsResponse>(`${base}/streams/${videoId}`, timeoutMs);
    const streams = (data.audioStreams || []).filter((s) => Boolean(s.url));
    if (!streams.length) throw new Error('No audioStreams');
    streams.sort((a, b) => {
      const aProxied = sIsProxied(a.url) ? 1 : 0;
      const bProxied = sIsProxied(b.url) ? 1 : 0;
      if (aProxied !== bProxied) return bProxied - aProxied;
      const aMp4 = (a.mimeType || '').includes('mp4') ? 1 : 0;
      const bMp4 = (b.mimeType || '').includes('mp4') ? 1 : 0;
      if (aMp4 !== bMp4) return bMp4 - aMp4;
      return asNumber(b.bitrate) - asNumber(a.bitrate);
    });
    const best = streams[0].url;
    if (!best) throw new Error('Empty URL');
    // googlevideo разрешён: ТСПУ максимум замедляет видео, звук 128–160 Кбит/с проходит.
    // Отбраковывать нельзя — иначе для подпольных треков (madk1d и т.п.) не останется ни одного источника.
    return best;
  });

  const invidiousStreamTasks = INVIDIOUS_INSTANCES.map((base) => async (): Promise<string> => {
    const data = await fetchJson<InvidiousVideoResponse>(
      `${base}/api/v1/videos/${videoId}?local=true`,
      timeoutMs,
    );
    const formats = (data.adaptiveFormats || []).filter(
      (f) => f.url && (f.type || '').startsWith('audio/'),
    );
    if (!formats.length) throw new Error('No adaptive audio');
    formats.sort((a, b) => {
      const aMp4 = (a.type || '').includes('mp4') ? 1 : 0;
      const bMp4 = (b.type || '').includes('mp4') ? 1 : 0;
      if (aMp4 !== bMp4) return bMp4 - aMp4;
      return asNumber(b.bitrate) - asNumber(a.bitrate);
    });
    const rawUrl = formats[0].url as string;
    if (rawUrl.startsWith('/')) {
      return `${base}${rawUrl}`;
    }
    // Подписанные googlevideo-ссылки (adaptiveFormats) — полный поток; local=true оставляем фолбэком окна ошибки
    return rawUrl;
  });

  try {
    const url = await raceFirstSuccess([...cobaltTasks, ...pipedStreamTasks, ...invidiousStreamTasks]);
    streamUrlCache.set(videoId, { ts: Date.now(), url });
    return url;
  } catch {
    return null;
  }
}

function sIsProxied(url?: string): boolean {
  return Boolean(url && !url.includes('googlevideo.com'));
}

export type ResolvedStreamResult = {
  url: string;
  youtubeId?: string;
  duration?: number;
  isPreview?: boolean;
  /** Обложка из каталога, если источник знает её (Hitmo / iTunes не нужен — она уже в треке) */
  cover?: string;
};

export async function resolveFullStreamForTrack(track: Track): Promise<ResolvedStreamResult | null> {
  const query = (track.streamQuery || `${track.artist} - ${track.title}`).trim();
  const fullCacheKey = `full:${query.toLowerCase()}`;

  if (track.youtubeId) {
    const ytCached = streamUrlCache.get(track.youtubeId);
    if (ytCached && Date.now() - ytCached.ts < 20 * 60 * 1000) {
      return { url: ytCached.url, youtubeId: track.youtubeId, duration: track.duration, isPreview: false };
    }
  }
  const cached = streamUrlCache.get(fullCacheKey);
  if (cached && Date.now() - cached.ts < 20 * 60 * 1000) {
    return { url: cached.url, youtubeId: track.youtubeId, duration: track.duration, isPreview: false };
  }

  let discoveredYt: YouTubeItem | null = null;
  const findBestYt = async (): Promise<YouTubeItem> => {
    const items = await searchYouTube(`${query} audio`);
    if (!items.length) throw new Error('No YT match');
    const candidates = items.filter((i) => i.duration > 40);
    const best =
      track.duration > 40 && candidates.length
        ? [...candidates].sort(
            (a, b) => Math.abs(a.duration - track.duration) - Math.abs(b.duration - track.duration),
          )[0]
        : candidates[0] || items[0];
    discoveredYt = best;
    return best;
  };

  const ytSearchShared = track.youtubeId ? null : findBestYt();

  const tasks: Array<() => Promise<ResolvedStreamResult>> = [];

  if (track.youtubeId) {
    tasks.push(async () => {
      const direct = await resolveYouTubeAudioStream(track.youtubeId!, 2200);
      if (!direct) throw new Error('No direct YT');
      return { url: direct, youtubeId: track.youtubeId, duration: track.duration, isPreview: false };
    });
  }


  // 0а) Яндекс Музыка — ПРЯМОЙ полный МР3 без логина (fetcher.music.yandex.net, инфраструктура РФ).
  tasks.push(async () => {
    const ym = await resolveYandexDirect(query, 2, track.duration || 0);
    const match =
      ym.find((x) => normKey(x.artist, x.title) === normKey(track.artist, track.title)) ||
      ym.find((x) => x.title.toLowerCase().includes(track.title.toLowerCase().slice(0, Math.min(10, track.title.length))) && track.title.length >= 3) ||
      ym[0];
    if (!match?.src) throw new Error('No Yandex direct match');
    return { url: match.src, duration: match.duration || track.duration, cover: match.cover, isPreview: false };
  });
  // 0) Hitmo/Hitmox: крупнейший русский каталог полных MP3 (madk1d — «8 миля» и вся эстрада).
  // Разрешаем конечный CDN-URL (deliciousoranges/deliciouspeaches) через нативный WinHTTP — <audio> играет за ~0 мс!
  tasks.push(async () => {
    const hm = await searchHitmoFull(query, undefined, 'spotify', 'Hitmo · Полный MP3');
    const match = pickHitmoTrack(hm, track);
    if (!match?.src) throw new Error('No Hitmo match');
    const direct = await resolveHitmoStreamUrl(match.src);
    if (!direct) throw new Error('Hitmo stream unresolved (native bridge unavailable or CDN refused)');
    return {
      url: direct,
      duration: match.duration || track.duration,
      cover: match.cover,
      isPreview: false,
    };
  });

  // 0b) SoundCloud — прямая progressive-MP3 выдача: русская андеграунд-сцена, madk1d, релизы.
  tasks.push(async () => {
    const sd = await searchSoundCloudFull(query);
    const match =
      sd.find((x) => normKey(x.artist, x.title) === normKey(track.artist, track.title)) ||
      sd.find(
        (x) =>
          x.title.toLowerCase().includes(track.title.toLowerCase().slice(0, Math.min(10, track.title.length))) &&
          track.title.length >= 3,
      ) ||
      sd[0];
    if (!match?.src) throw new Error('No SoundCloud match');
    return { url: match.src, duration: match.duration || track.duration, cover: match.cover, isPreview: false };
  });

  // 1) Мгновенные прямые 320kbps потоки JioSaavn (работают напрямую без YouTube!)
  tasks.push(async () => {
    const saavn = await searchSaavnFull(query);
    const match =
      saavn.find((s) => s.src && normKey(s.artist, s.title) === normKey(track.artist, track.title)) ||
      saavn.find(
        (s) =>
          s.src &&
          track.title.length >= 3 &&
          s.title.toLowerCase().includes(track.title.toLowerCase().slice(0, 10)),
      ) ||
      saavn[0];
    if (!match?.src) throw new Error('No Saavn match');
    return { url: match.src, duration: match.duration || track.duration, isPreview: false };
  });

  // 2) Прямой аудиопоток через незаблокированные зеркала Piped + Invidious (НЕ вызывает yt: вперёд прямых потоков!)
  tasks.push(async () => {
    const best = track.youtubeId
      ? { id: track.youtubeId, duration: track.duration }
      : await (ytSearchShared || findBestYt());
    const directUrl = await resolveYouTubeAudioStream(best.id, 3000);
    if (!directUrl) throw new Error('No direct YT audio stream');
    return {
      url: directUrl,
      youtubeId: best.id,
      duration: best.duration || track.duration,
      isPreview: false,
    };
  });

  // 3) Полные потоки Audius
  tasks.push(async () => {
    const list = await searchAudius(query);
    const match =
      list.find(
        (item) => item.src && normKey(item.artist, item.title) === normKey(track.artist, track.title),
      ) ||
      list.find(
        (item) =>
          item.src &&
          track.title.length >= 3 &&
          item.title.toLowerCase().includes(track.title.toLowerCase().slice(0, 10)),
      ) ||
      list[0];
    if (!match?.src) throw new Error('No Audius match');
    return { url: match.src, duration: match.duration || track.duration, isPreview: false };
  });

  // 4) Полные MP3 из Jamendo (быстрый европейский CDN, отвечает за ~200 мс!)
  tasks.push(async () => {
    const jm = await searchJamendoFull(track.title || query);
    if (!jm[0]?.src) throw new Error('No Jamendo match');
    return { url: jm[0].src, duration: jm[0].duration || track.duration, isPreview: false };
  });

  // 5) Полные MP3 из Internet Archive
  tasks.push(async () => {
    const arch = await searchArchiveFull(query);
    if (!arch[0]?.src) throw new Error('No Archive match');
    return { url: arch[0].src, duration: arch[0].duration || track.duration, isPreview: false };
  });

  try {
    const full = await raceFirstSuccess<ResolvedStreamResult>(tasks);
    logDiag(`resolveFullStreamForTrack[${query.slice(0, 40)}] → ${full.url.startsWith('yt:') ? 'yt:' : (() => { try { return new URL(full.url).host; } catch { return full.url.slice(0, 60); } })()}`);
    streamUrlCache.set(fullCacheKey, { ts: Date.now(), url: full.url });
    return full;
  } catch {
    logDiag(`resolveFullStreamForTrack[${query.slice(0, 40)}] → ВСЕ источники отказали`);
    if (track.youtubeId) {
      const fallbackUrl = `yt:${track.youtubeId}`;
      return { url: fallbackUrl, youtubeId: track.youtubeId, duration: track.duration, isPreview: false };
    }
    const foundYt = discoveredYt as YouTubeItem | null;
    if (foundYt && foundYt.id) {
      const fallbackUrl = `yt:${foundYt.id}`;
      return {
        url: fallbackUrl,
        youtubeId: foundYt.id,
        duration: foundYt.duration || track.duration,
        isPreview: false,
      };
    }
    return null;
  }
}

export interface AlternateStreamResult {
  url: string;
  duration?: number;
  cover?: string;
}

/**
 * Параллельный поиск АЛЬТЕРНАТИВ для зависшего/сломавшегося трека.
 * Приоритет: SoundCloud (прямой MP3) → Hitmo (рус. каталог) → JioSaavn 320k → Audius → Jamendo → YouTube (прямой googlevideo).
 * Используется и onError аудио-элемента, и сторожевым таймером зависания — один и тот же путь восстановления везде.
 */
export async function resolveAlternateStream(
  track: Track,
  failedUrls?: string | Array<string | null | undefined> | null,
): Promise<AlternateStreamResult | null> {
  const query = (track.streamQuery || `${track.artist} - ${track.title}`).trim();
  const title = (track.title || query).trim();
  const failedList = Array.isArray(failedUrls)
    ? failedUrls
    : failedUrls
      ? [failedUrls]
      : [];
  const failed = new Set<string>(
    failedList.map((u) => (u || '').trim()).filter((u) => Boolean(u)),
  );
  const ok = (u?: string | null): u is string => {
    const v = (u || '').trim();
    return Boolean(v) && !failed.has(v);
  };
  const pick = (list: Track[]): AlternateStreamResult | null => {
    const m = list.find((t) => ok(t?.src));
    return m ? { url: m.src as string, duration: m.duration || track.duration, cover: m.cover } : null;
  };
  const [ya, sc, hm, sv, au, jm, yt] = await Promise.allSettled([
    resolveYandexDirect(query, 2, track.duration || 0),
    searchSoundCloudFull(query),
    searchHitmoFull(query, undefined, 'spotify', 'Hitmo · Полный MP3').then(async (list) => {
      const out: Track[] = [];
      for (const t of list.slice(0, 3)) {
        const finalUrl = await resolveHitmoStreamUrl(t.src || '');
        if (finalUrl) out.push({ ...t, src: finalUrl });
        if (out.length >= 2) break;
      }
      return out;
    }),
    searchSaavnFull(query),
    searchAudius(query),
    searchJamendoFull(title),
    track.youtubeId ? resolveYouTubeAudioStream(track.youtubeId, 2600) : Promise.resolve(null as string | null),
  ]);
  const yaList = ya.status === 'fulfilled' ? ya.value : [];
  const scList = sc.status === 'fulfilled' ? sc.value : [];
  const hmList = hm.status === 'fulfilled' ? hm.value : [];
  const svList = sv.status === 'fulfilled' ? sv.value : [];
  const auList = au.status === 'fulfilled' ? au.value : [];
  const jmList = jm.status === 'fulfilled' ? jm.value : [];
  const ytDirect = yt.status === 'fulfilled' ? yt.value : null;
  return (
    pick(yaList) ||
    pick(scList) ||
    pick(hmList) ||
    pick(svList) ||
    pick(auList) ||
    pick(jmList) ||
    (ok(ytDirect) ? { url: ytDirect as string, duration: track.duration } : null)
  );
}

export async function resolveInstantStream(
  track: Track,
  onFullUpgrade?: (full: ResolvedStreamResult) => void,
): Promise<ResolvedStreamResult | null> {
  // Если у трека уже есть ПРЯМОЙ полный поток (Saavn 320k / Audius / Archive / Piped / Hitmo CDN) — отдаём за 0 мс!
  if (track.src && !track.preview && !track.src.startsWith('yt:')) {
    // Промежуточные ссылки Hitmo /get/... без Referer отдают HTML страницы песни!
    // В нативном ByAzen.exe разрешаем конечный CDN-адрес; в браузере пробуем прямой URL.
    if (isHitmoStreamUrl(track.src)) {
      const direct = await resolveHitmoStreamUrl(track.src);
      if (direct) {
        return { url: direct, duration: track.duration, youtubeId: track.youtubeId, isPreview: false, cover: track.cover };
      }
      // Не разрешился — пойдём через полный резолвер (там гонка альтернатив)
    } else {
      return { url: track.src, duration: track.duration, youtubeId: track.youtubeId, isPreview: false };
    }
  }

  // Иначе запускаем быструю параллельную гонку ПРЯМЫХ полных аудиопотоков (работает даже там, где YouTube заблокирован!)
  const full = await resolveFullStreamForTrack(track);
  if (full?.url) {
    onFullUpgrade?.(full);
    return full;
  }
  return null;
}

/**
 * Предзагрузка ПОЛНЫХ потоков для первых треков списка поиска и наведённого трека (hover prefetch),
 * чтобы при клике ПОЛНЫЙ трек включался мгновенно за 0 мс!
 */
export function prefetchTrackStream(track: Track): void {
  if (!track) return;
  if (track.src) {
    if (isHitmoStreamUrl(track.src)) void resolveHitmoStreamUrl(track.src).catch(() => {});
    return;
  }
  void resolveFullStreamForTrack(track).catch(() => {});
}

export function warmTopTracks(tracks: Track[], count = 8): void {
  for (const t of tracks.slice(0, count)) {
    if (t.src && isHitmoStreamUrl(t.src)) {
      void resolveHitmoStreamUrl(t.src).catch(() => {});
      continue;
    }
    if (!t.src || t.preview || t.src.startsWith('yt:')) {
      void resolveFullStreamForTrack(t).catch(() => {});
    }
  }
}

export function invalidateCachedStream(track: Track): void {
  const query = (track.streamQuery || `${track.artist} - ${track.title}`).trim();
  streamUrlCache.delete(`full:${query.toLowerCase()}`);
  if (track.youtubeId) {
    streamUrlCache.delete(track.youtubeId);
  }
}

export function youtubeEmbedUrl(id: string, mode: YouTubeEmbedMode = 'youtube'): string {
  if (mode === 'piped') {
    return `https://piped.private.coffee/embed/${id}?autoplay=true`;
  }
  if (mode === 'invidious') {
    return `https://inv.nadeko.net/embed/${id}?autoplay=1`;
  }
  return `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0`;
}

/* --------------------- Яндекс Музыка (прямое подключение) --------------------- */

interface YandexHandlerTrack {
  id?: string | number;
  title?: string;
  durationMs?: number;
  coverUri?: string;
  ogImage?: string;
  artists?: Array<{ name?: string }>;
  albums?: Array<{ title?: string; genre?: string }>;
}

interface YandexSearchPayload {
  tracks?: { items?: YandexHandlerTrack[]; results?: YandexHandlerTrack[] };
}

async function fetchYandexCatalogDirect(
  query: string,
  signal?: AbortSignal,
): Promise<Track[]> {
  const q = query.trim();
  const target = q
    ? `https://music.yandex.ru/handlers/music-search.jsx?text=${encodeURIComponent(q)}&type=tracks&page=0&ncrnd=${Math.random()}`
    : `https://music.yandex.ru/handlers/main.jsx?what=chart&lang=ru`;

  const data = await fetchJsonWithProxy<YandexSearchPayload & { chartPositions?: Array<{ track?: YandexHandlerTrack }> }>(
    target,
    signal,
  );
  const rawItems =
    data.tracks?.items ||
    data.tracks?.results ||
    (data.chartPositions || []).map((c) => c.track).filter((t): t is YandexHandlerTrack => Boolean(t));

  if (!rawItems.length) throw new Error('Yandex handlers blocked or empty');

  return rawItems.slice(0, 35).map((item, idx) => {
    const artist = (item.artists || []).map((a) => a.name).filter(Boolean).join(', ') || 'Яндекс Музыка';
    const title = item.title || 'Без названия';
    const rawCover = item.coverUri || item.ogImage || '';
    const cover = rawCover
      ? `https://${rawCover.replace(/^https?:\/\//, '').replace('%%', '400x400')}`
      : makeCover(`ya-${item.id || idx}`, title, artist);
    return {
      id: `yandex-${item.id || idx}`,
      title,
      artist,
      album: item.albums?.[0]?.title || 'Яндекс Музыка',
      cover,
      duration: Math.round(asNumber(item.durationMs) / 1000),
      genre: 'Яндекс · В плеере',
      source: 'yandex' as const,
      preview: false,
      streamQuery: `${artist} - ${title}`,
      externalUrl: item.id
        ? `https://music.yandex.ru/track/${item.id}`
        : `https://music.yandex.ru/search?text=${encodeURIComponent(`${artist} ${title}`)}`,
    };
  });
}

export async function searchYandexMusic(
  query: string,
  signal?: AbortSignal,
  onPartial?: (tracks: Track[]) => void,
): Promise<Track[]> {
  const q = query.trim() || 'популярное россия';
  const cacheKey = `yandex:${q.toLowerCase()}`;
  const cached = getCachedTracks(cacheKey);
  if (cached) {
    onPartial?.(cached);
    return cached;
  }

  let saavnList: Track[] = [];
  let ruList: Track[] = [];
  let dzList: Track[] = [];
  let ytList: YouTubeItem[] = [];
  let yaList: Track[] = [];
  let hitmoList: Track[] = [];

  const emit = () => {
    if (signal?.aborted) return;
    if (yaList.length) {
      const svMap = new Map<string, Track>();
      for (const s of [...hitmoList, ...saavnList]) svMap.set(normKey(s.artist, s.title), s);
      const mapped = yaList.map((track, idx) => {
        const svMatch = svMap.get(normKey(track.artist, track.title));
        const ytMatch = ytList[idx];
        return {
          ...track,
          src: svMatch?.src,
          preview: false,
          youtubeId: ytMatch?.id,
          duration: track.duration || svMatch?.duration || ytMatch?.duration || 0,
        };
      });
      // Hitmo даёт готовый полный MP3! Прикрепляем ещё и те, которых не было в Яндекс-каталоге
      const yaKeys = new Set(yaList.map((t) => normKey(t.artist, t.title)));
      const extra = hitmoList.filter((t) => !yaKeys.has(normKey(t.artist, t.title))).slice(0, 8);
      const full = deduplicateTracks([mapped, extra]);
      onPartial?.(full);
      return full;
    }
    const fromYt = ytList.map((item) =>
      mapYouTubeToTrack(item, 'yandex', 'Яндекс · Полный поток'),
    );
    const fromRu = ruList.map((t) => ({
      ...t,
      id: `yandex-${t.id}`,
      source: 'yandex' as const,
      genre: 'Яндекс · Полный поток',
      externalUrl: `https://music.yandex.ru/search?text=${encodeURIComponent(`${t.artist} ${t.title}`)}`,
    }));
    const fromDz = dzList.map((t) => ({
      ...t,
      id: `yandex-dz-${t.id}`,
      source: 'yandex' as const,
      genre: 'Яндекс · Полный поток',
    }));
    const merged = deduplicateTracks([hitmoList, saavnList, fromYt, fromRu, fromDz]);
    if (merged.length) onPartial?.(merged);
    return merged;
  };

  await Promise.allSettled([
    searchHitmoFull(q, signal, 'yandex', 'Яндекс · Полный MP3').then((res) => {
      hitmoList = res;
      emit();
    }),
    searchSaavnFull(q, signal, 'yandex').then((res) => {
      saavnList = res;
      emit();
    }),
    searchYouTube(q, signal).then((res) => {
      ytList = res;
      emit();
    }),
    searchITunes(q, signal, 'RU', false).then((res) => {
      ruList = res;
      emit();
    }),
    searchDeezer(q, signal, false).then((res) => {
      dzList = res;
      emit();
    }),
    fetchYandexCatalogDirect(query, signal).then((res) => {
      yaList = res;
      emit();
    }),
  ]);

  const result = emit() || [];
  warmTopTracks(result, 6);
  setCachedTracks(cacheKey, result);
  return result;
}

/* --------------------- Dotify / Spotify (внутри плеера!) --------------------- */

// ВАЖНО: «дотифай» — это то же самое, что Spotify. Пользователь пишет именно так.
const SPOTIFY_ALIAS =
  /(^|\s|[^\p{L}\p{N}_])(дотифай|dotify|спотифай|spotify)(?=$|\s|[^\p{L}\p{N}_])/iu;
const YANDEX_ALIAS =
  /(^|\s|[^\p{L}\p{N}_])(яндекс|yandex|я\.музыка)(?=$|\s|[^\p{L}\p{N}_])/iu;
const VK_ALIAS = /(^|\s|[^\p{L}\p{N}_])(вк|вконтакте|vk)(?=$|\s|[^\p{L}\p{N}_])/iu;

export function hasSpotifyAlias(query: string): boolean {
  return SPOTIFY_ALIAS.test(query);
}

export function stripSpotifyAlias(query: string): string {
  return query
    .replace(SPOTIFY_ALIAS, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,.;:!?\-–—«»"']+|[\s,.;:!?\-–—«»"']+$/g, '')
    .trim();
}

function stripServiceAliases(query: string): string {
  return query
    .replace(SPOTIFY_ALIAS, ' ')
    .replace(YANDEX_ALIAS, ' ')
    .replace(VK_ALIAS, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,.;:!?\-–—«»"']+|[\s,.;:!?\-–—«»"']+$/g, '')
    .trim();
}

export function spotifySearchUrl(query: string): string {
  const cleaned = stripSpotifyAlias(query);
  return cleaned
    ? `https://open.spotify.com/search/${encodeURIComponent(cleaned)}`
    : 'https://open.spotify.com/search';
}

export function detectSearchIntent(query: string): {
  service: 'spotify' | 'yandex' | 'vk_catalog' | null;
  query: string;
} {
  if (SPOTIFY_ALIAS.test(query)) {
    return { service: 'spotify', query: stripServiceAliases(query) };
  }
  if (YANDEX_ALIAS.test(query)) {
    return { service: 'yandex', query: stripServiceAliases(query) };
  }
  if (VK_ALIAS.test(query)) {
    return { service: 'vk_catalog', query: stripServiceAliases(query) };
  }
  return { service: null, query: query.trim() };
}

/**
 * Распознаёт прямую ссылку open.spotify.com/track/... через публичный Spotify oEmbed / embed-страницу
 * и находит аудиопоток для воспроизведения прямо в ByAzen без перехода в браузер.
 */
async function resolveSpotifyUrlTrack(url: string, signal?: AbortSignal): Promise<Track | null> {
  const match = url.match(/open\.spotify\.com\/(?:intl-[a-z]+\/)?track\/([A-Za-z0-9]+)/i);
  if (!match) return null;
  const trackId = match[1];
  try {
    const oembed = await fetchJson<{ title?: string; thumbnail_url?: string }>(
      `https://open.spotify.com/oembed?url=${encodeURIComponent(`https://open.spotify.com/track/${trackId}`)}`,
      4500,
      signal,
    );
    // Попробуем также вытащить точного артиста и previewUrl из публичного embed JSON
    let artist = 'Dotify / Spotify';
    let title = oembed.title || 'Spotify Track';
    let previewUrl: string | undefined;
    let duration = 0;
    try {
      const html = await fetchText(
        `https://corsproxy.io/?url=${encodeURIComponent(`https://open.spotify.com/embed/track/${trackId}`)}`,
        4500,
        signal,
      );
      const nextData = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
      if (nextData?.[1]) {
        const parsed = JSON.parse(nextData[1]);
        const entity = parsed?.props?.pageProps?.state?.data?.entity;
        if (entity) {
          title = entity.title || entity.name || title;
          artist =
            (entity.artists || []).map((a: { name?: string }) => a.name).filter(Boolean).join(', ') ||
            entity.subtitle ||
            artist;
          previewUrl = entity.audioPreview?.url || undefined;
          duration = Math.round(asNumber(entity.duration) / 1000);
        }
      }
    } catch {
      // Если embed HTML недоступен, oEmbed уже дал название и обложку
    }
    return {
      id: `spotify-track-${trackId}`,
      title,
      artist,
      album: 'Dotify / Spotify',
      cover: oembed.thumbnail_url || makeCover(`sp-${trackId}`, title, artist),
      src: undefined,
      preview: false,
      duration,
      genre: 'Dotify / Spotify · Полный',
      source: 'spotify',
      streamQuery: `${artist} - ${title}`,
      externalUrl: `https://open.spotify.com/track/${trackId}`,
    };
  } catch {
    return null;
  }
}

export async function searchSpotifyPlayable(
  rawQuery: string,
  signal?: AbortSignal,
  onPartial?: (tracks: Track[]) => void,
): Promise<Track[]> {
  const cleaned = stripSpotifyAlias(rawQuery).trim();
  const cacheKey = `spotify:${cleaned.toLowerCase() || '__top__'}`;
  const cached = getCachedTracks(cacheKey);
  if (cached) {
    onPartial?.(cached);
    return cached;
  }

  if (cleaned.includes('open.spotify.com/')) {
    const directTrack = await resolveSpotifyUrlTrack(cleaned, signal);
    if (directTrack) {
      onPartial?.([directTrack]);
      const similar = await searchYouTube(`${directTrack.artist} ${directTrack.title}`, signal).catch(() => []);
      if (similar[0]) {
        directTrack.youtubeId = similar[0].id;
        directTrack.duration = directTrack.duration || similar[0].duration;
      }
      const list = [
        directTrack,
        ...similar.slice(1, 15).map((item) => mapYouTubeToTrack(item, 'spotify', 'Dotify · Полный')),
      ];
      warmTopTracks(list, 3);
      setCachedTracks(cacheKey, list);
      onPartial?.(list);
      return list;
    }
  }

  const effectiveQuery = cleaned || 'global top 50';
  let saavnList: Track[] = [];
  let dzList: Track[] = [];
  let itList: Track[] = [];
  let ytMapped: Track[] = [];
  let hitmoList: Track[] = [];

  const emit = () => {
    if (signal?.aborted) return [];
    const merged = deduplicateTracks([hitmoList, saavnList, ytMapped, dzList, itList]);
    if (merged.length) onPartial?.(merged);
    return merged;
  };

  await Promise.allSettled([
    searchHitmoFull(effectiveQuery, signal, 'spotify', 'Dotify · Полный MP3').then((res) => {
      hitmoList = res;
      emit();
    }),
    searchSaavnFull(effectiveQuery, signal, 'spotify').then((res) => {
      saavnList = res;
      emit();
    }),
    searchYouTube(effectiveQuery, signal).then((res) => {
      ytMapped = res.map((item) => mapYouTubeToTrack(item, 'spotify', 'Dotify / Spotify · Полный'));
      emit();
    }),
    (cleaned ? searchDeezer(effectiveQuery, signal, false) : deezerChart(signal, false)).then((res) => {
      dzList = res.map((t) => ({
        ...t,
        id: `spotify-${t.id}`,
        source: 'spotify' as const,
        genre: 'Dotify / Spotify · Полный',
        externalUrl: `https://open.spotify.com/search/${encodeURIComponent(`${t.artist} ${t.title}`)}`,
      }));
      emit();
    }),
    searchITunes(effectiveQuery, signal, 'US', false).then((res) => {
      itList = res.map((t) => ({
        ...t,
        id: `spotify-${t.id}`,
        source: 'spotify' as const,
        genre: 'Dotify / Spotify · Полный',
        externalUrl: `https://open.spotify.com/search/${encodeURIComponent(`${t.artist} ${t.title}`)}`,
      }));
      emit();
    }),
  ]);

  const merged = emit();
  warmTopTracks(merged, 6);
  setCachedTracks(cacheKey, merged);
  return merged;
}

/* --------------------- VK Музыка без входа (открытый каталог) --------------------- */

export async function searchVkCatalogPlayable(
  rawQuery: string,
  signal?: AbortSignal,
  onPartial?: (tracks: Track[]) => void,
): Promise<Track[]> {
  const q = stripServiceAliases(rawQuery).trim() || 'хиты вк музыка';
  const cacheKey = `vk_catalog:${q.toLowerCase()}`;
  const cached = getCachedTracks(cacheKey);
  if (cached) {
    onPartial?.(cached);
    return cached;
  }

  let fromSaavn: Track[] = [];
  let fromAudius: Track[] = [];
  let fromYt: Track[] = [];
  let fromRu: Track[] = [];
  let fromHitmo: Track[] = [];

  const emit = () => {
    if (signal?.aborted) return [];
    const merged = deduplicateTracks([fromHitmo, fromSaavn, fromYt, fromAudius, fromRu]);
    if (merged.length) onPartial?.(merged);
    return merged;
  };

  await Promise.allSettled([
    searchHitmoFull(q, signal, 'vk', 'VK · Полный MP3').then((res) => {
      fromHitmo = res;
      emit();
    }),
    searchSaavnFull(q, signal, 'vk').then((res) => {
      fromSaavn = res;
      emit();
    }),
    searchYouTube(q, signal).then((res) => {
      fromYt = res.map((item) => mapYouTubeToTrack(item, 'vk', 'VK · Полный в плеере'));
      emit();
    }),
    searchAudius(q, signal).then((res) => {
      fromAudius = res.slice(0, 12).map((t) => ({
        ...t,
        id: `vk-aud-${t.id}`,
        source: 'vk' as const,
        genre: 'VK · Полный ремикс',
      }));
      emit();
    }),
    searchITunes(q, signal, 'RU', false).then((res) => {
      fromRu = res.map((t) => ({
        ...t,
        id: `vk-cat-${t.id}`,
        source: 'vk' as const,
        genre: 'VK · Полный поток',
        externalUrl: `https://vk.com/audio?q=${encodeURIComponent(`${t.artist} ${t.title}`)}`,
      }));
      emit();
    }),
  ]);

  const merged = emit();
  warmTopTracks(merged, 6);
  setCachedTracks(cacheKey, merged);
  return merged;
}

/* --------------------- Турбо-поиск по ВСЕМ источникам сразу --------------------- */

/**
 * Стриминговый параллельный поиск: отдаёт первые результаты через ~250-500 мс,
 * и догружает остальные источники по мере прихода ответов, не блокируя интерфейс!
 */
export async function searchAllFast(
  rawQuery: string,
  onPartial: (tracks: Track[]) => void,
  signal?: AbortSignal,
): Promise<Track[]> {
  const q = stripServiceAliases(rawQuery).trim();
  if (!q) {
    let svChart: Track[] = [];
    let audChart: Track[] = [];
    let jmChart: Track[] = [];
    let dzChart: Track[] = [];
    let hmChart: Track[] = [];
    const emitChart = () => {
      if (signal?.aborted) return [];
      const merged = deduplicateTracks([hmChart, svChart, audChart, jmChart, dzChart]);
      if (merged.length) onPartial(merged);
      return merged;
    };
    await Promise.allSettled([
      (async () => {
        const data = await fetchJson<HitmoSearchResponse>(`${HITMO_API}/top?limit=40`, 4200, signal);
        const mirror = hitmoMirrorFromResponse(data);
        hmChart = mapHitmoSongs(Array.isArray(data.songs) ? data.songs : [], mirror, 'spotify', 'Турбо · Хиты MP3');
        emitChart();
      })(),
      searchSaavnFull('top global hits', signal, 'spotify').then((res) => {
        svChart = res;
        emitChart();
      }),
      searchAudius('phonk', signal).then((res) => {
        audChart = res;
        emitChart();
      }),
      searchJamendoFull('electronic', signal, 'spotify').then((res) => {
        jmChart = res;
        emitChart();
      }),
      deezerChart(signal).then((res) => {
        dzChart = res;
        emitChart();
      }),
    ]);
    const finalChart = emitChart();
    warmTopTracks(finalChart, 10);
    return finalChart;
  }

  const cacheKey = `all:${q.toLowerCase()}`;
  const cached = getCachedTracks(cacheKey);
  if (cached) {
    onPartial(cached);
    return cached;
  }

  // Если вставили ссылку на Spotify — обрабатываем приоритетно
  if (q.includes('open.spotify.com/')) {
    const sp = await searchSpotifyPlayable(q, signal);
    onPartial(sp);
    return sp;
  }

  const buckets: Track[][] = [[], [], [], [], [], [], [], []];
  const pushUpdate = () => {
    if (signal?.aborted) return;
    const merged = deduplicateTracks(buckets);
    if (merged.length) onPartial(merged);
  };

  await Promise.allSettled([
    searchHitmoFull(q, signal, 'spotify', 'Турбо · Полный MP3').then((res) => {
      buckets[6] = res;
      pushUpdate();
    }),
    searchSoundCloudFull(q).then((res) => {
      buckets[7] = res;
      pushUpdate();
    }),
    searchSaavnFull(q, signal, 'spotify').then((res) => {
      buckets[0] = res;
      pushUpdate();
    }),
    searchAudius(q, signal).then((res) => {
      buckets[1] = res;
      pushUpdate();
    }),
    searchJamendoFull(q, signal, 'audius').then((res) => {
      buckets[2] = res;
      pushUpdate();
    }),
    searchYouTube(q, signal).then((res) => {
      buckets[3] = res.map((item) => mapYouTubeToTrack(item, 'youtube', 'YouTube · Полный'));
      pushUpdate();
    }),
    searchITunes(q, signal, 'RU', false).then((res) => {
      buckets[4] = res;
      pushUpdate();
      // Если русские артисты записаны на латинице (madk1d, oxxxymiron), кириллический запрос
      // в Hitmo почти ничего не найдёт — добираем по КАНОНИЧЕСКОМУ имени из RU-каталога!
      const anchor = res.find((t) => t.artist && t.title && /[a-z0-9]/i.test(t.artist)) || res[0];
      if (anchor) {
        const derived = `${anchor.artist} ${anchor.title}`.trim();
        if (derived && derived.toLowerCase() !== q.toLowerCase()) {
          void searchHitmoFull(derived, signal, 'spotify', 'Турбо · Полный MP3')
            .then((hm) => {
              if (hm.length) {
                const seen = new Set((buckets[6] || []).map((t) => normKey(t.artist, t.title)));
                const extra = hm.filter((t) => !seen.has(normKey(t.artist, t.title)));
                if (extra.length) {
                  buckets[6] = [...(buckets[6] || []), ...extra];
                  pushUpdate();
                }
              }
            })
            .catch(() => undefined);
        }
      }
    }),
    searchDeezer(q, signal, false).then((res) => {
      buckets[5] = res;
      pushUpdate();
    }),
  ]);

  const finalList = deduplicateTracks(buckets);
  warmTopTracks(finalList, 6);
  setCachedTracks(cacheKey, finalList);
  return finalList;
}

export async function searchOnline(
  source: OnlineSource,
  query: string,
  signal?: AbortSignal,
): Promise<Track[]> {
  switch (source) {
    case 'all':
      return searchAllFast(query, () => {}, signal);
    case 'spotify':
      return searchSpotifyPlayable(query, signal);
    case 'yandex':
      return searchYandexMusic(query, signal);
    case 'vk_catalog':
      return searchVkCatalogPlayable(query, signal);
    case 'youtube':
      return searchYouTubeTracks(query, signal);
    case 'deezer':
      return query.trim() ? searchDeezer(query, signal) : deezerChart(signal);
    case 'itunes':
      return searchITunes(query, signal);
    case 'audius':
      return searchAudius(query, signal);
    default:
      return [];
  }
}
