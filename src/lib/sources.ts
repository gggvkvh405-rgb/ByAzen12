import type { OnlineSource, SourceKind, Track, YouTubeItem } from './types';
import { makeCover } from './cover';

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
];

const INVIDIOUS_INSTANCES = [
  'https://inv.nadeko.net',
  'https://invidious.nerdvpn.de',
  'https://yewtu.be',
  'https://invidious.privacyredirect.com',
];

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
  timeout = 5500,
  externalSignal?: AbortSignal,
): Promise<T> {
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
}

async function fetchText(
  url: string,
  timeout = 5500,
  externalSignal?: AbortSignal,
): Promise<string> {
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
      const key = normKey(track.artist, track.title) || track.id;
      const existing = seen.get(key);
      if (!existing) {
        seen.set(key, track);
      } else {
        // Всегда сохраняем и мгновенный src (для старта за 0 сек), и youtubeId / streamQuery (для подгрузки полного потока)
        const existingFull = Boolean(existing.src && !existing.preview);
        const candidateFull = Boolean(track.src && !track.preview);
        if (!existingFull && candidateFull) {
          seen.set(key, {
            ...track,
            cover: track.cover || existing.cover,
            youtubeId: track.youtubeId || existing.youtubeId,
          });
        } else {
          seen.set(key, {
            ...existing,
            cover: existing.cover || track.cover,
            src: existing.src || track.src,
            preview: existing.src ? existing.preview : track.preview,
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

function mapDeezer(item: DeezerTrack, overrideSource?: SourceKind, badge?: string): Track {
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
    src: item.preview,
    duration: asNumber(item.duration),
    genre: badge || 'Deezer · Аудио',
    source,
    preview: true,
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

export async function deezerChart(signal?: AbortSignal): Promise<Track[]> {
  const cached = getCachedTracks('deezer:__chart__');
  if (cached) return cached;
  const data = await raceFirstSuccess([
    () => deezerJsonp<{ data?: DeezerTrack[] }>('/chart/0/tracks?limit=40'),
    () => fetchJsonWithProxy<{ data?: DeezerTrack[] }>(`${DEEZER}/chart/0/tracks?limit=40`, signal),
  ]);
  const list = (data.data || []).filter((t) => t.preview).map((t) => mapDeezer(t));
  setCachedTracks('deezer:__chart__', list);
  return list;
}

export async function searchDeezer(query: string, signal?: AbortSignal): Promise<Track[]> {
  const q = query.trim();
  if (!q) return deezerChart(signal);
  const key = `deezer:${q.toLowerCase()}`;
  const cached = getCachedTracks(key);
  if (cached) return cached;

  const encoded = encodeURIComponent(q);
  const data = await raceFirstSuccess([
    () => deezerJsonp<{ data?: DeezerTrack[] }>(`/search?q=${encoded}&limit=35`),
    () => fetchJsonWithProxy<{ data?: DeezerTrack[] }>(`${DEEZER}/search?q=${encoded}&limit=35`, signal),
  ]);
  const list = (data.data || []).filter((t) => t.preview).map((t) => mapDeezer(t));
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
): Promise<Track[]> {
  const q = query.trim() || 'top hits';
  const key = `itunes:${country}:${q.toLowerCase()}`;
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
    .filter((t) => t.previewUrl && t.trackName)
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
        src: t.previewUrl,
        duration: Math.round(asNumber(t.trackTimeMillis) / 1000),
        genre: t.primaryGenreName || 'Apple Music',
        source: 'itunes' as const,
        preview: true,
        streamQuery: `${artist} - ${title}`,
        externalUrl: `https://music.apple.com/search?term=${encodeURIComponent(`${artist} ${title}`)}`,
      };
    });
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

let audiusHosts: string[] | null = null;

async function getAudiusHosts(signal?: AbortSignal): Promise<string[]> {
  if (audiusHosts?.length) return audiusHosts;
  const data = await fetchJson<{ data?: string[] }>(AUDIUS_DISCOVERY, 4500, signal);
  audiusHosts = (data.data || []).filter(Boolean);
  if (!audiusHosts.length) throw new Error('Audius: нет доступных узлов');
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
          5000,
          signal,
        );
        return { host, items: res.data || [] };
      },
    ),
  );

  const list = data.items.map((t) => {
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
      5000,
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
      .filter((item) => Boolean(item.id));
    if (!items.length) throw new Error('Empty Piped');
    return items;
  });

  const invidiousTasks = INVIDIOUS_INSTANCES.map((base) => async (): Promise<YouTubeItem[]> => {
    const data = await fetchJson<InvidiousSearchItem[]>(
      `${base}/api/v1/search?q=${encodeURIComponent(q)}&type=video`,
      5000,
      signal,
    );
    const items = (Array.isArray(data) ? data : [])
      .filter((v) => v.videoId && asNumber(v.lengthSeconds) > 25 && asNumber(v.lengthSeconds) < 1200)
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

  const result = await raceFirstSuccess([...pipedTasks, ...invidiousTasks]);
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
  let ruTracks: Track[] = [];
  let dzTracks: Track[] = [];
  let ytTracks: Track[] = [];

  const emit = () => {
    if (signal?.aborted) return [];
    const merged = deduplicateTracks([ruTracks, dzTracks, ytTracks]);
    if (merged.length) onPartial?.(merged);
    return merged;
  };

  await Promise.allSettled([
    searchITunes(query || 'phonk', signal, 'RU').then((res) => {
      ruTracks = res.map((t) => ({ ...t, source: 'youtube' as const, genre: 'YouTube · Аудио' }));
      emit();
    }),
    searchDeezer(query || 'phonk', signal).then((res) => {
      dzTracks = res.map((t) => ({ ...t, source: 'youtube' as const, genre: 'YouTube · Аудио' }));
      emit();
    }),
    searchYouTube(query, signal).then((res) => {
      ytTracks = res.map((item) => mapYouTubeToTrack(item, 'youtube', 'YouTube · Полный'));
      emit();
    }),
  ]);
  const merged = emit();
  warmTopTracks(merged, 4);
  return merged;
}

export async function resolveYouTubeAudioStream(
  videoId: string,
  timeoutMs = 2400,
): Promise<string | null> {
  const cached = streamUrlCache.get(videoId);
  if (cached && Date.now() - cached.ts < 20 * 60 * 1000) return cached.url;

  const pipedStreamTasks = PIPED_INSTANCES.map((base) => async (): Promise<string> => {
    const data = await fetchJson<PipedStreamsResponse>(`${base}/streams/${videoId}`, timeoutMs);
    const streams = (data.audioStreams || []).filter((s) => Boolean(s.url));
    if (!streams.length) throw new Error('No audioStreams');
    streams.sort((a, b) => {
      const aMp4 = (a.mimeType || '').includes('mp4') ? 1 : 0;
      const bMp4 = (b.mimeType || '').includes('mp4') ? 1 : 0;
      if (aMp4 !== bMp4) return bMp4 - aMp4;
      return asNumber(b.bitrate) - asNumber(a.bitrate);
    });
    if (!streams[0].url) throw new Error('Empty URL');
    return streams[0].url;
  });

  const invidiousStreamTasks = INVIDIOUS_INSTANCES.map((base) => async (): Promise<string> => {
    const data = await fetchJson<InvidiousVideoResponse>(
      `${base}/api/v1/videos/${videoId}`,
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
    return formats[0].url as string;
  });

  try {
    const url = await raceFirstSuccess([...pipedStreamTasks, ...invidiousStreamTasks]);
    streamUrlCache.set(videoId, { ts: Date.now(), url });
    return url;
  } catch {
    return null;
  }
}

export type ResolvedStreamResult = {
  url: string;
  youtubeId?: string;
  duration?: number;
  isPreview?: boolean;
};

/**
 * Мгновенный гоночный резолвер (< 200-400 мс!):
 * Запускает параллельно ВСЕ источники сразу (iTunes RU/US, Deezer, Audius, YouTube/Piped/Invidious).
 * Отдаёт ПЕРВЫЙ ЖЕ готовый поток, не дожидаясь медленных серверов, а если первым пришло превью —
 * тихо передаёт полный поток через `onFullUpgrade`, как только он ответит!
 */
export async function resolveInstantStream(
  track: Track,
  onFullUpgrade?: (full: ResolvedStreamResult) => void,
): Promise<ResolvedStreamResult | null> {
  const query = (track.streamQuery || `${track.artist} - ${track.title}`).trim();
  const fullCacheKey = `full:${query.toLowerCase()}`;
  const fastCacheKey = `fast:${query.toLowerCase()}`;

  if (track.youtubeId) {
    const ytCached = streamUrlCache.get(track.youtubeId);
    if (ytCached && Date.now() - ytCached.ts < 20 * 60 * 1000) {
      return { url: ytCached.url, youtubeId: track.youtubeId, duration: track.duration };
    }
  }
  const fullCached = streamUrlCache.get(fullCacheKey);
  if (fullCached && Date.now() - fullCached.ts < 20 * 60 * 1000) {
    return { url: fullCached.url, duration: track.duration };
  }
  const fastCached = streamUrlCache.get(fastCacheKey);

  // Фоновая задача полного потока (запускается СРАЗУ параллельно с быстрыми CDN)
  const fullPromise: Promise<ResolvedStreamResult> = (async () => {
    const fullTasks: Array<() => Promise<ResolvedStreamResult>> = [];

    if (track.youtubeId) {
      fullTasks.push(async () => {
        const direct = await resolveYouTubeAudioStream(track.youtubeId!, 3200);
        if (!direct) throw new Error('No direct YT stream');
        return { url: direct, youtubeId: track.youtubeId, duration: track.duration };
      });
    }

    fullTasks.push(async () => {
      const items = await searchYouTube(`${query} audio`);
      if (!items.length) throw new Error('No YT match');
      const best =
        track.duration > 40
          ? [...items].sort(
              (a, b) => Math.abs(a.duration - track.duration) - Math.abs(b.duration - track.duration),
            )[0]
          : items[0];
      const url = await resolveYouTubeAudioStream(best.id, 3200);
      if (!url) throw new Error('No YT stream');
      return { url, youtubeId: best.id, duration: best.duration || track.duration };
    });

    fullTasks.push(async () => {
      const list = await searchAudius(query);
      const match =
        list.find(
          (item) => item.src && normKey(item.artist, item.title) === normKey(track.artist, track.title),
        ) ||
        list.find(
          (item) =>
            item.src &&
            track.title.length >= 3 &&
            item.title.toLowerCase().includes(track.title.toLowerCase().slice(0, 12)),
        );
      if (!match?.src) throw new Error('No Audius match');
      return { url: match.src, duration: match.duration || track.duration };
    });

    const winner = await raceFirstSuccess<ResolvedStreamResult>(fullTasks);
    streamUrlCache.set(fullCacheKey, { ts: Date.now(), url: winner.url });
    return winner;
  })();

  if (fastCached && Date.now() - fastCached.ts < 20 * 60 * 1000) {
    if (onFullUpgrade) {
      void fullPromise.then((full) => onFullUpgrade(full)).catch(() => {});
    }
    return { url: fastCached.url, duration: track.duration, isPreview: true };
  }

  // Быстрые CDN (Apple iTunes RU/US + Deezer JSONP) отвечают за ~150-350 мс!
  const instantTasks: Array<() => Promise<ResolvedStreamResult>> = [
    () => fullPromise,
    async () => {
      const itRu = await searchITunes(query, undefined, 'RU');
      if (!itRu[0]?.src) throw new Error('No iTunes RU');
      return { url: itRu[0].src, duration: itRu[0].duration || track.duration, isPreview: true };
    },
    async () => {
      const dz = await searchDeezer(query);
      if (!dz[0]?.src) throw new Error('No Deezer');
      return { url: dz[0].src, duration: dz[0].duration || track.duration, isPreview: true };
    },
    async () => {
      const itUs = await searchITunes(query, undefined, 'US');
      if (!itUs[0]?.src) throw new Error('No iTunes US');
      return { url: itUs[0].src, duration: itUs[0].duration || track.duration, isPreview: true };
    },
  ];

  try {
    const first = await raceFirstSuccess<ResolvedStreamResult>(instantTasks);
    if (first.isPreview) {
      streamUrlCache.set(fastCacheKey, { ts: Date.now(), url: first.url });
      if (onFullUpgrade) {
        void fullPromise
          .then((full) => {
            if (full.url && full.url !== first.url) onFullUpgrade(full);
          })
          .catch(() => {});
      }
    }
    return first;
  } catch {
    return track.src ? { url: track.src, duration: track.duration } : null;
  }
}

export async function resolveFullStreamForTrack(track: Track): Promise<ResolvedStreamResult | null> {
  // Только для фонового апгрейда уже играющего превью до полной версии
  const query = (track.streamQuery || `${track.artist} - ${track.title}`).trim();
  const fullCacheKey = `full:${query.toLowerCase()}`;
  const cached = streamUrlCache.get(fullCacheKey);
  if (cached && Date.now() - cached.ts < 20 * 60 * 1000) {
    return { url: cached.url, duration: track.duration };
  }

  const tasks: Array<() => Promise<ResolvedStreamResult>> = [];
  if (track.youtubeId) {
    tasks.push(async () => {
      const direct = await resolveYouTubeAudioStream(track.youtubeId!, 2800);
      if (!direct) throw new Error('No direct YT');
      return { url: direct, youtubeId: track.youtubeId, duration: track.duration };
    });
  }
  tasks.push(async () => {
    const items = await searchYouTube(`${query} audio`);
    if (!items.length) throw new Error('No YT match');
    const best =
      track.duration > 40
        ? [...items].sort(
            (a, b) => Math.abs(a.duration - track.duration) - Math.abs(b.duration - track.duration),
          )[0]
        : items[0];
    const url = await resolveYouTubeAudioStream(best.id, 2800);
    if (!url) throw new Error('No YT stream');
    return { url, youtubeId: best.id, duration: best.duration || track.duration };
  });
  tasks.push(async () => {
    const list = await searchAudius(query);
    const match = list.find(
      (item) => item.src && normKey(item.artist, item.title) === normKey(track.artist, track.title),
    );
    if (!match?.src) throw new Error('No Audius match');
    return { url: match.src, duration: match.duration || track.duration };
  });

  try {
    const full = await raceFirstSuccess<ResolvedStreamResult>(tasks);
    streamUrlCache.set(fullCacheKey, { ts: Date.now(), url: full.url });
    return full;
  } catch {
    return null;
  }
}

/**
 * Предзагрузка потоков для первых треков списка поиска и наведённого трека (hover prefetch),
 * чтобы при клике звук включался за 0 мс!
 */
export function prefetchTrackStream(track: Track): void {
  if (!track || (track.src && !track.preview)) return;
  void resolveInstantStream(track).catch(() => {});
}

export function warmTopTracks(tracks: Track[], count = 3): void {
  for (const t of tracks.slice(0, count)) {
    if (!t.src) {
      void resolveInstantStream(t).catch(() => {});
    }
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

  let ruList: Track[] = [];
  let dzList: Track[] = [];
  let ytList: YouTubeItem[] = [];
  let yaList: Track[] = [];

  const emit = () => {
    if (signal?.aborted) return;
    if (yaList.length) {
      const itMap = new Map<string, Track>();
      for (const t of [...ruList, ...dzList]) itMap.set(normKey(t.artist, t.title), t);
      const mapped = yaList.map((track, idx) => {
        const fastMatch = itMap.get(normKey(track.artist, track.title)) || ruList[idx] || dzList[idx];
        const ytMatch = ytList[idx];
        return {
          ...track,
          src: fastMatch?.src,
          preview: Boolean(fastMatch?.src),
          youtubeId: ytMatch?.id,
          duration: track.duration || ytMatch?.duration || fastMatch?.duration || 0,
        };
      });
      onPartial?.(mapped);
      return mapped;
    }
    const fromRu = ruList.map((t) => ({
      ...t,
      id: `yandex-${t.id}`,
      source: 'yandex' as const,
      genre: 'Яндекс · В плеере',
      externalUrl: `https://music.yandex.ru/search?text=${encodeURIComponent(`${t.artist} ${t.title}`)}`,
    }));
    const fromDz = dzList.map((t) => ({
      ...t,
      id: `yandex-dz-${t.id}`,
      source: 'yandex' as const,
      genre: 'Яндекс · В плеере',
    }));
    const fromYt = ytList.map((item) =>
      mapYouTubeToTrack(item, 'yandex', 'Яндекс · Полный поток'),
    );
    const merged = deduplicateTracks([fromRu, fromDz, fromYt]);
    if (merged.length) onPartial?.(merged);
    return merged;
  };

  await Promise.allSettled([
    searchITunes(q, signal, 'RU').then((res) => {
      ruList = res;
      emit();
    }),
    searchDeezer(q, signal).then((res) => {
      dzList = res;
      emit();
    }),
    fetchYandexCatalogDirect(query, signal).then((res) => {
      yaList = res;
      emit();
    }),
    searchYouTube(q, signal).then((res) => {
      ytList = res;
      emit();
    }),
  ]);

  const result = emit() || [];
  warmTopTracks(result, 4);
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
      src: previewUrl,
      preview: Boolean(previewUrl),
      duration,
      genre: 'Dotify / Spotify · В плеере',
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
  let dzList: Track[] = [];
  let itList: Track[] = [];
  let ytMapped: Track[] = [];

  const emit = () => {
    if (signal?.aborted) return [];
    const merged = deduplicateTracks([dzList, itList, ytMapped]);
    if (merged.length) onPartial?.(merged);
    return merged;
  };

  await Promise.allSettled([
    (cleaned ? searchDeezer(effectiveQuery, signal) : deezerChart(signal)).then((res) => {
      dzList = res.map((t) => ({
        ...t,
        id: `spotify-${t.id}`,
        source: 'spotify' as const,
        genre: 'Dotify / Spotify · В плеере',
        externalUrl: `https://open.spotify.com/search/${encodeURIComponent(`${t.artist} ${t.title}`)}`,
      }));
      emit();
    }),
    searchITunes(effectiveQuery, signal, 'US').then((res) => {
      itList = res.map((t) => ({
        ...t,
        id: `spotify-${t.id}`,
        source: 'spotify' as const,
        genre: 'Dotify / Spotify · В плеере',
        externalUrl: `https://open.spotify.com/search/${encodeURIComponent(`${t.artist} ${t.title}`)}`,
      }));
      emit();
    }),
    searchYouTube(effectiveQuery, signal).then((res) => {
      ytMapped = res.map((item) => mapYouTubeToTrack(item, 'spotify', 'Dotify / Spotify · Полный'));
      emit();
    }),
  ]);

  const merged = emit();
  warmTopTracks(merged, 4);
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

  let fromRu: Track[] = [];
  let fromAudius: Track[] = [];
  let fromYt: Track[] = [];

  const emit = () => {
    if (signal?.aborted) return [];
    const merged = deduplicateTracks([fromRu, fromAudius, fromYt]);
    if (merged.length) onPartial?.(merged);
    return merged;
  };

  await Promise.allSettled([
    searchITunes(q, signal, 'RU').then((res) => {
      fromRu = res.map((t) => ({
        ...t,
        id: `vk-cat-${t.id}`,
        source: 'vk' as const,
        genre: 'VK · В плеере',
        externalUrl: `https://vk.com/audio?q=${encodeURIComponent(`${t.artist} ${t.title}`)}`,
      }));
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
    searchYouTube(q, signal).then((res) => {
      fromYt = res.map((item) => mapYouTubeToTrack(item, 'vk', 'VK · Полный в плеере'));
      emit();
    }),
  ]);

  const merged = emit();
  warmTopTracks(merged, 4);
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
    const chart = await deezerChart(signal);
    onPartial(chart);
    return chart;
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

  const buckets: Track[][] = [[], [], [], []];
  const pushUpdate = () => {
    if (signal?.aborted) return;
    const merged = deduplicateTracks(buckets);
    if (merged.length) onPartial(merged);
  };

  await Promise.allSettled([
    searchITunes(q, signal, 'RU').then((res) => {
      buckets[0] = res;
      pushUpdate();
    }),
    searchDeezer(q, signal).then((res) => {
      buckets[1] = res;
      pushUpdate();
    }),
    searchAudius(q, signal).then((res) => {
      buckets[2] = res;
      pushUpdate();
    }),
    searchYouTubeTracks(q, signal).then((res) => {
      buckets[3] = res;
      pushUpdate();
    }),
  ]);

  const finalList = deduplicateTracks(buckets);
  warmTopTracks(finalList, 4);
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
