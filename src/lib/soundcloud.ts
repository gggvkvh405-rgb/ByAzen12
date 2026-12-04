/**
 * SoundCloud — полноценный источник полных треков (андеграунд РФ, madk1d, и т. д.).
 * Прямая выдача: api-v2.soundcloud.com (публичный client_id, самонастраивается при ротации)
 * → /search/tracks → progressive transcoding → https://cf-media.sndcdn.com/...mp3
 * <audio> играет напрямую (медиа-элементы не упираются в CORS).
 * В ByAzen.exe запросы идут через нативный WinHTTP-мост (без CORS вообще),
 * в браузерном превью — через vite-прокси /__sc__.
 */

import type { Track } from './types';
import { makeCover } from './cover';
import { logDiag } from './diag';

const SC_WEB = 'https://soundcloud.com';
const SC_API = 'https://api-v2.soundcloud.com';
const LS_CLIENT_ID = 'byazen.sc.client_id.v1';
const SC_REFERER = `${SC_WEB}/`;

/** GET-запрос «текстом»: exe → нативный мост, браузер → vite /__sc__ прокси, затем прямой fetch. */
async function nativeGet(url: string): Promise<string> {
  if (typeof window !== 'undefined' && typeof window.byazenNativeHttp === 'function') {
    const body = await window.byazenNativeHttp('GET', url, '', '', SC_REFERER);
    if (!body) throw new Error('native bridge returned empty');
    return body;
  }
  try {
    const res = await fetch(`/__sc__?u=${encodeURIComponent(url)}`, {
      headers: { Accept: '*/*' },
    });
    if (res.ok) return await res.text();
  } catch {
    /* идём дальше — прямой fetch */
  }
  const res = await fetch(url, { headers: { Accept: '*/*' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

const CLIENT_ID_RE = /client_id\s*[:=]\s*"([0-9a-zA-Z]{32})"/;

let cachedClientId: string | null = null;

/** Публичный client_id веб-плеера SoundCloud (кешируется 24 ч в localStorage + в памяти). */
export async function resolveScClientId(): Promise<string | null> {
  if (cachedClientId) return cachedClientId;
  try {
    const stored = window.localStorage?.getItem(LS_CLIENT_ID);
    if (stored && /^[0-9a-zA-Z]{32}$/.test(stored)) {
      cachedClientId = stored;
      return stored;
    }
    logDiag('SC: client_id в кэше нет — скрейпим веб-плеер…');
  } catch {
    /* localStorage недоступен — не страшно */
  }
  try {
    const html = await nativeGet(`${SC_WEB}/`);
    const inline = html.match(CLIENT_ID_RE);
    if (inline?.[1]) {
      cachedClientId = inline[1];
      try {
        window.localStorage?.setItem(LS_CLIENT_ID, inline[1]);
      } catch {
        /* ignore */
      }
      return inline[1];
    }
    const scripts = [...html.matchAll(/<script[^>]+src="(https:\/\/[^"]+\.js)"/g)].map((m) => m[1]);
    for (const src of [...scripts].reverse()) {
      if (!/sndcdn\.com/i.test(src)) continue;
      try {
        const js = await nativeGet(src);
        const match = js.match(CLIENT_ID_RE);
        if (match?.[1]) {
          cachedClientId = match[1];
          try {
            window.localStorage?.setItem(LS_CLIENT_ID, match[1]);
          } catch {
            /* ignore */
          }
          logDiag('SC: client_id найден в чанке ' + src.slice(0, 100));
          return match[1];
        }
      } catch {
        /* следующий чанк */
      }
    }
    logDiag('SC: client_id НЕ найден в HTML/чанках');
    return null;
  } catch (err) {
    logDiag('SC: скрейп client_id упал — ' + (err instanceof Error ? err.message : String(err)));
    return null;
  }
}

interface ScTranscoding {
  url?: string;
  format?: { protocol?: string; mime_type?: string };
}
interface ScTrack {
  id?: number;
  title?: string;
  duration?: number;
  artwork_url?: string | null;
  permalink_url?: string;
  user?: { username?: string };
  media?: { transcodings?: ScTranscoding[] };
}
interface ScSearchResponse {
  collection?: ScTrack[];
}

/** Прямой MP3-URL progressive-transcoding (с client_id), либо null (только hls / DRM). */
async function resolveProgressiveStreamUrl(
  track: ScTrack,
  clientId: string,
): Promise<string | null> {
  const transcodings = track.media?.transcodings ?? [];
  const progressive =
    transcodings.find((t) => t.format?.protocol === 'progressive') ??
    transcodings.find((t) => (t.format?.mime_type || '').includes('mpeg'));
  if (!progressive?.url) return null;
  const joiner = progressive.url.includes('?') ? '&' : '?';
  try {
    const raw = await nativeGet(`${progressive.url}${joiner}client_id=${clientId}`);
    const parsed = JSON.parse(raw) as { url?: string };
    if (parsed?.url && /^https:\/\//i.test(parsed.url)) return parsed.url;
    return null;
  } catch {
    return null;
  }
}

/** Поиск треков SoundCloud с прямыми progressive-MP3 в src (до 6 лучших). */
export async function searchSoundCloudFull(query: string): Promise<Track[]> {
  const q = (query || '').trim();
  if (!q) return [];
  const clientId = await resolveScClientId();
  if (!clientId) return [];
  let data: ScSearchResponse;
  try {
    const raw = await nativeGet(
      `${SC_API}/search/tracks?q=${encodeURIComponent(q)}&limit=12&offset=0&client_id=${clientId}`,
    );
    data = JSON.parse(raw) as ScSearchResponse;
  } catch {
    return [];
  }
  const items = Array.isArray(data?.collection) ? data.collection : [];
  logDiag(`SC: поиск «${q.slice(0, 40)}» → ${items.length} кандидатов`);
  const top = items.slice(0, 8);
  const resolved = await Promise.allSettled(
    top.map((t) => resolveProgressiveStreamUrl(t, clientId).then((url) => ({ t, url }))),
  );
  const out: Track[] = [];
  for (const entry of resolved) {
    if (entry.status !== 'fulfilled') continue;
    const { t, url } = entry.value;
    if (!url) continue;
    const title = (t.title || '').trim();
    if (!title) continue;
    const artist = (t.user?.username || 'SoundCloud').trim() || 'SoundCloud';
    const artwork = (t.artwork_url || '').replace(/-t\d+x\d+(\.\w+)$/, '-t500x500$1');
    out.push({
      id: `soundcloud-${t.id}`,
      title,
      artist,
      cover: artwork || makeCover(`sc-${t.id}-${title}`, title, artist),
      src: url,
      duration: Math.round((t.duration || 0) / 1000),
      genre: 'SoundCloud · Полный MP3',
      source: 'soundcloud' as Track['source'],
      preview: false,
      streamQuery: `${artist} - ${title}`,
      externalUrl: t.permalink_url,
    });
  }
  logDiag(`SC: «${q.slice(0, 40)}» → ${out.length} полных MP3 готово`);
  return out;
}
