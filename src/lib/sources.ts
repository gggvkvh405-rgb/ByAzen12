import type { OnlineSource, Track, YouTubeItem } from './types';
import { makeCover } from './cover';



const DEEZER = 'https://api.deezer.com';
const ITUNES = 'https://itunes.apple.com/search';
const AUDIUS_DISCOVERY = 'https://api.audius.co';
const PIPED_INSTANCES = [
  'https://pipedapi.private.coffee',
  'https://pipedapi.kavin.rocks',
  'https://api.piped.private.coffee',
];

const CORS_PROXIES = [
  (url: string) => `https://api.allorigins.win/raw?url=${encodeURIComponent(url)}`,
  (url: string) => `https://corsproxy.io/?url=${encodeURIComponent(url)}`,
  (url: string) => `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(url)}`,
  (url: string) => `https://thingproxy.freeboard.io/fetch/${url}`,
];

async function fetchJson<T>(url: string, timeout = 12000): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return (await response.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJsonWithProxy<T>(url: string): Promise<T> {
  const attempts = [url, ...CORS_PROXIES.map((make) => make(url))];
  let lastError: unknown = null;
  for (const attempt of attempts) {
    try {
      return await fetchJson<T>(attempt);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Сеть недоступна');
}

function asNumber(value: unknown, fallback = 0): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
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

function mapDeezer(item: DeezerTrack): Track {
  const artist = item.artist?.name || 'Deezer';
  return {
    id: `deezer-${item.id}`,
    title: item.title,
    artist,
    album: item.album?.title,
    cover:
      item.album?.cover_big ||
      item.album?.cover_medium ||
      makeCover(`deezer-${item.id}`, item.title, artist),
    src: item.preview,
    duration: asNumber(item.duration),
    genre: 'Deezer · 30 сек',
    source: 'deezer',
    preview: true,
    externalUrl: `https://www.deezer.com/track/${item.id}`,
  };
}

function deezerJsonp<T>(pathAndQuery: string, timeout = 10000): Promise<T> {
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

    (window as unknown as Record<string, unknown>)[cb] = (data: T & { error?: { message?: string } }) => {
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

export async function deezerChart(): Promise<Track[]> {
  let data: { data?: DeezerTrack[] };
  try {
    data = await deezerJsonp<{ data?: DeezerTrack[] }>('/chart/0/tracks?limit=40');
  } catch {
    data = await fetchJsonWithProxy<{ data?: DeezerTrack[] }>(`${DEEZER}/chart/0/tracks?limit=40`);
  }
  return (data.data || []).filter((t) => t.preview).map(mapDeezer);
}

export async function searchDeezer(query: string): Promise<Track[]> {
  const encoded = encodeURIComponent(query);
  let data: { data?: DeezerTrack[] };
  try {
    data = await deezerJsonp<{ data?: DeezerTrack[] }>(`/search?q=${encoded}&limit=40`);
  } catch {
    data = await fetchJsonWithProxy<{ data?: DeezerTrack[] }>(
      `${DEEZER}/search?q=${encoded}&limit=40`,
    );
  }
  return (data.data || []).filter((t) => t.preview).map(mapDeezer);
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

function itunesJsonp<T>(query: string, timeout = 10000): Promise<T> {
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

    script.src = `${ITUNES}?term=${encodeURIComponent(query)}&media=music&entity=song&limit=40&callback=${cb}`;
    script.onerror = () => {
      cleanup();
      reject(new Error('iTunes JSONP ошибка загрузки'));
    };
    document.head.appendChild(script);
  });
}

export async function searchITunes(query: string): Promise<Track[]> {
  let data: { results?: ITunesItem[] };
  try {
    data = await fetchJson<{ results?: ITunesItem[] }>(
      `${ITUNES}?term=${encodeURIComponent(query)}&media=music&entity=song&limit=40`,
    );
  } catch {
    data = await itunesJsonp<{ results?: ITunesItem[] }>(query);
  }
  return (data.results || [])
    .filter((t) => t.previewUrl && t.trackName)
    .map((t) => {
      const artist = t.artistName || 'Apple Music';
      const art = (t.artworkUrl100 || '').replace('100x100bb', '600x600bb');
      return {
        id: `itunes-${t.trackId}`,
        title: t.trackName || 'Без названия',
        artist,
        album: t.collectionName,
        cover: art || makeCover(`itunes-${t.trackId}`, t.trackName, artist),
        src: t.previewUrl,
        duration: Math.round(asNumber(t.trackTimeMillis) / 1000),
        genre: t.primaryGenreName ? `${t.primaryGenreName} · 30 сек` : 'Apple · 30 сек',
        source: 'itunes' as const,
        preview: true,
        externalUrl: `https://music.apple.com/search?term=${encodeURIComponent(
          `${t.artistName || ''} ${t.trackName || ''}`,
        )}`,
      };
    });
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

async function getAudiusHosts(): Promise<string[]> {
  if (audiusHosts?.length) return audiusHosts;
  const data = await fetchJson<{ data?: string[] }>(AUDIUS_DISCOVERY, 10000);
  audiusHosts = (data.data || []).filter(Boolean);
  if (!audiusHosts.length) throw new Error('Audius: нет доступных узлов');
  return audiusHosts;
}

export async function searchAudius(query: string): Promise<Track[]> {
  const hosts = await getAudiusHosts();
  let lastError: unknown = null;
  for (const host of hosts.slice(0, 5)) {
    try {
      const data = await fetchJson<{ data?: AudiusTrack[] }>(
        `${host}/v1/tracks/search?query=${encodeURIComponent(query)}&app_name=ByAzen&limit=40`,
        12000,
      );
      return (data.data || []).map((t) => {
        const artist = t.user?.name || 'Audius';
        return {
          id: `audius-${t.id}`,
          title: t.title,
          artist,
          cover:
            t.artwork?.['480x480'] ||
            t.artwork?.['1000x1000'] ||
            makeCover(`audius-${t.id}`, t.title, artist),
          src: `${host}/v1/tracks/${t.id}/stream?app_name=ByAzen`,
          duration: asNumber(t.duration),
          genre: t.genre || 'Audius',
          source: 'audius' as const,
          externalUrl: `https://audius.co/tracks/${t.id}`,
        };
      });
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Audius недоступен');
}

/* ------------------------- YouTube / Piped -------------------------- */

interface PipedItem {
  url?: string;
  title?: string;
  uploaderName?: string;
  thumbnail?: string;
  duration?: number;
  type?: string;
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

export type YouTubeEmbedMode = 'youtube' | 'piped' | 'invidious';

export async function searchYouTube(query: string): Promise<YouTubeItem[]> {
  let data: { items?: PipedItem[] } | null = null;
  let lastError: unknown = null;
  for (const base of PIPED_INSTANCES) {
    try {
      data = await fetchJson<{ items?: PipedItem[] }>(
        `${base}/search?filter=music_songs&q=${encodeURIComponent(query)}`,
        15000,
      );
      if (data?.items) break;
    } catch (error) {
      lastError = error;
    }
  }
  if (!data) {
    throw lastError instanceof Error ? lastError : new Error('YouTube Music недоступен');
  }
  return (data.items || [])
    .map((item) => {
      const match = (item.url || '').match(/[?&]v=([\w-]{6,})/);
      const id = match?.[1] || '';
      return {
        id,
        title: item.title || 'YouTube Music',
        channel: item.uploaderName || 'YouTube',
        thumbnail: item.thumbnail || '',
        duration: asNumber(item.duration),
        url: id ? `https://music.youtube.com/watch?v=${id}` : '',
      };
    })
    .filter((item) => item.id);
}

export async function resolveYouTubeAudioStream(videoId: string): Promise<string | null> {
  for (const base of PIPED_INSTANCES) {
    try {
      const data = await fetchJson<PipedStreamsResponse>(`${base}/streams/${videoId}`, 10000);
      const streams = (data.audioStreams || []).filter((s) => Boolean(s.url));
      if (streams.length) {
        // Предпочитаем m4a/mp4 или самый высокий битрейт
        streams.sort((a, b) => {
          const aMp4 = (a.mimeType || '').includes('mp4') ? 1 : 0;
          const bMp4 = (b.mimeType || '').includes('mp4') ? 1 : 0;
          if (aMp4 !== bMp4) return bMp4 - aMp4;
          return asNumber(b.bitrate) - asNumber(a.bitrate);
        });
        return streams[0].url || null;
      }
    } catch {
      // Переходим к следующему инстансу
    }
  }
  return null;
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

/* ------------------------------ Spotify ----------------------------- */

// ВАЖНО: «дотифай» — это то же самое, что Spotify. Пользователь пишет именно так.
const SPOTIFY_ALIAS = /(^|\s|[^\p{L}\p{N}_])(дотифай|dotify|спотифай|spotify)(?=$|\s|[^\p{L}\p{N}_])/iu;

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

export function spotifySearchUrl(query: string): string {
  const cleaned = stripSpotifyAlias(query);
  return cleaned
    ? `https://open.spotify.com/search/${encodeURIComponent(cleaned)}`
    : 'https://open.spotify.com/search';
}

export function detectSearchIntent(query: string): { service: 'spotify' | null; query: string } {
  if (hasSpotifyAlias(query)) {
    return { service: 'spotify', query: stripSpotifyAlias(query) };
  }
  return { service: null, query: query.trim() };
}

export async function searchOnline(
  source: Exclude<OnlineSource, 'spotify'>,
  query: string,
): Promise<Track[]> {
  switch (source) {
    case 'deezer':
      return query.trim() ? searchDeezer(query) : deezerChart();
    case 'itunes':
      return searchITunes(query);
    case 'audius':
      return searchAudius(query);
    case 'youtube':
      return [];
    default:
      return [];
  }
}
