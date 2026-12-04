/**
 * Яндекс Музыка — ПРЯМОЙ полный MP3 без логина (публичные handlers music.yandex.ru).
 * Цепочка: music-search.jsx (ids) → handlers/json/track/<id> (downloadInfos)
 *          → downloadInfoUrl (XML <host>/<path>/<s>) → https://<host>/get-mp3/<s>/<bitrate>/<path>
 * Это единственный стабильно достижимый из РФ источник полных треков (fetcher.music.yandex.net — российская инфраструктура).
 * Только полные версии: downloadInfos с preview=true пропускаются целиком.
 */

import type { Track } from './types';
import { makeCover } from './cover';
import { logDiag } from './diag';

const YA_WEB = 'https://music.yandex.ru';
const YA_REFERER = `${YA_WEB}/`;

const memCache = new Map<string, { ts: number; tracks: Track[] }>();
const negativeCache = new Map<string, number>();
const CACHE_TTL = 10 * 60 * 1000;
const NEGATIVE_TTL = 2 * 60 * 1000;

async function nativeFirstGet(url: string, timeoutMs = 4500): Promise<string> {
  const attempt = async (): Promise<string> => {
    if (typeof window !== 'undefined' && typeof window.byazenNativeHttp === 'function') {
      const body = await window.byazenNativeHttp('GET', url, '', '', YA_REFERER);
      if (!body) throw new Error('native bridge returned empty');
      return body;
    }
    try {
      const res = await fetch(`/__ya__?u=${encodeURIComponent(url)}`, { headers: { Accept: '*/*' } });
      if (res.ok) return await res.text();
    } catch {
      /* прямой fetch ниже */
    }
    const res = await fetch(url, { headers: { Accept: '*/*' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.text();
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      attempt(),
      new Promise<string>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

interface YaSearchItem {
  id?: number | string;
  title?: string;
  durationMs?: number;
  coverUri?: string;
  artists?: Array<{ name?: string }>;
  albums?: Array<{ title?: string }>;
}

interface YaDownloadInfo {
  codec?: string;
  bitrateInKbps?: number | string;
  preview?: boolean;
  downloadInfoUrl?: string;
  size?: number | string;
}
interface YaTrackPayload {
  track?: { id?: number | string; downloadInfos?: YaDownloadInfo[]; downloadInfo?: YaDownloadInfo[] };
  downloadInfos?: YaDownloadInfo[];
  downloadInfo?: YaDownloadInfo[];
}

function pickDownloadInfo(infos: YaDownloadInfo[]): YaDownloadInfo | null {
  const full = infos.filter((i) => i && i.downloadInfoUrl && i.preview !== true);
  if (!full.length) return null;
  const mp3 = full.filter((i) => /mp3/i.test(String(i.codec || 'mp3')));
  const pool = mp3.length ? mp3 : full;
  const num = (v: unknown) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  };
  return [...pool].sort((a, b) => num(b.bitrateInKbps) - num(a.bitrateInKbps))[0] || null;
}

function parseXmlTag(xml: string, tag: string): string | null {
  const m = xml.match(new RegExp(`<${tag}>([^<]+)</${tag}>`));
  return m?.[1]?.trim() ?? null;
}

async function resolveOne(item: YaSearchItem): Promise<Track | null> {
  const id = item.id == null ? '' : String(item.id);
  const title = (item.title || '').trim();
  if (!id || !title) return null;
  const artist = (item.artists || []).map((a) => a?.name).filter(Boolean).join(', ').trim() || 'Яндекс Музыка';
  try {
    logDiag(`YandexDirect: /json/track/${id} → …`);
    const raw = await nativeFirstGet(`${YA_WEB}/handlers/json/track/${id}`);
    const payload = JSON.parse(raw) as YaTrackPayload;
    const infos =
      payload?.track?.downloadInfos ||
      payload?.track?.downloadInfo ||
      payload?.downloadInfos ||
      payload?.downloadInfo ||
      [];
    const list = Array.isArray(infos) ? infos : [infos as YaDownloadInfo];
    const info = pickDownloadInfo(list);
    if (!info?.downloadInfoUrl) {
      logDiag(`YandexDirect: ${id} — downloadInfos пусты/все preview → пропускаем`);
      return null;
    }
    const bitrate = Number(info.bitrateInKbps) || 320;
    logDiag(`YandexDirect: ${id} codec=${info.codec || 'mp3'} bitrate=${bitrate} …`);
    const xml = await nativeFirstGet(info.downloadInfoUrl, 4500);
    const host = parseXmlTag(xml, 'host');
    const path = parseXmlTag(xml, 'path');
    const s = parseXmlTag(xml, 's');
    if (!host || !path || !s) {
      logDiag(`YandexDirect: ${id} — XML не распознан (host=${host} path=${path} s=${s})`);
      return null;
    }
    const url = `https://${host}/get-mp3/${s}/${bitrate}/${path}`;
    const rawCover = (item.coverUri || '').replace(/^https?:\/\//, '').replace(/%%/g, '400x400');
    const cover = rawCover ? `https://${rawCover}` : makeCover(`ya-${id}`, title, artist);
    logDiag(`YandexDirect: ${id} → MP3 ${bitrate}k готов (${host})`);
    return {
      id: `yandex-${id}`,
      title,
      artist,
      album: item.albums?.[0]?.title || 'Яндекс Музыка',
      cover,
      duration: Math.round(Number(item.durationMs || 0) / 1000),
      genre: 'Яндекс · Полный MP3',
      source: 'yandex',
      preview: false,
      src: url,
      streamQuery: `${artist} - ${title}`,
      externalUrl: `https://music.yandex.ru/track/${id}`,
    };
  } catch (err) {
    logDiag(`YandexDirect: ${id} — ошибка ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

/** Поиск Яндекс-треков с ГОТОВЫМ прямым MP3 в src (до `limit` штук). */
export async function resolveYandexDirect(
  query: string,
  limit = 3,
  durationHint = 0,
): Promise<Track[]> {
  const q = (query || '').trim();
  if (!q) return [];
  const key = q.toLowerCase();
  const now = Date.now();
  const hit = memCache.get(key);
  if (hit && now - hit.ts < CACHE_TTL) return hit.tracks;
  const neg = negativeCache.get(key);
  if (neg && now - neg < NEGATIVE_TTL) return [];

  let items: YaSearchItem[] = [];
  try {
    const raw = await nativeFirstGet(
      `${YA_WEB}/handlers/music-search.jsx?text=${encodeURIComponent(q)}&type=track&page=0&ncrnd=${Math.random()}`,
    );
    const data = JSON.parse(raw) as {
      tracks?: { items?: YaSearchItem[]; results?: YaSearchItem[] };
      chartPositions?: Array<{ track?: YaSearchItem }>;
    };
    items =
      data?.tracks?.items ||
      data?.tracks?.results ||
      (data?.chartPositions || []).map((c) => c?.track).filter((t): t is YaSearchItem => Boolean(t)) ||
      [];
    logDiag(`YandexDirect: поиск «${q}» → ${items.length} треков`);
  } catch (err) {
    logDiag(`YandexDirect: поиск не удался — ${err instanceof Error ? err.message : String(err)}`);
    negativeCache.set(key, now);
    return [];
  }

  const sorted = [...items]
    .filter((i) => i?.id != null && i.title)
    .sort((a, b) =>
      durationHint > 40
        ? Math.abs(Number(a.durationMs || 0) / 1000 - durationHint) - Math.abs(Number(b.durationMs || 0) / 1000 - durationHint)
        : 0,
    )
    .slice(0, Math.max(limit * 2, 4));

  const resolved: Track[] = [];
  for (const item of sorted) {
    if (resolved.length >= limit) break;
    const t = await resolveOne(item);
    if (t) resolved.push(t);
  }
  if (!resolved.length) {
    negativeCache.set(key, now);
  } else {
    memCache.set(key, { ts: now, tracks: resolved });
  }
  return resolved;
}
