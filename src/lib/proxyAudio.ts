/**
 * Обход «CDN недоступен с текущей сети (VPN/ТСПУ)»: те же байты, но запрошенные
 * через публичный HTTPS-прокси — медиа-элементу CORS не нужен, поэтому играет везде,
 * где жив хотя бы один прокси.
 * В ByAzen.exe цепочка идёт через нативный мост: byazen.app/stream/<b64(proxyWrap(cdnUrl))>
 * (WinHTTP ходит в прокси, отдаёт аудио как audio/mpeg 200/206).
 */

const PROXIES: Array<(url: string) => string> = [
  (url) => `https://corsproxy.io/?url=${encodeURIComponent(url)}`,
  (url) => `https://api.allorigins.win/raw?url=${encodeURIComponent(url)}`,
  (url) => `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(url)}`,
];

/** Все кандидаты для прямого CDN-файла (для <audio> напрямую в браузере). */
export function proxyAudioCandidates(url: string): string[] {
  if (!/^https:\/\//i.test(url)) return [];
  return PROXIES.map((wrap) => wrap(url));
}

/** Цели для нативного моста byazen.app/stream (в exe). */
export function proxyBridgeTargets(url: string): string[] {
  return proxyAudioCandidates(url);
}

/** Распознаёт и «расчпокивает» наши же proxy-обёртки (для эскалации кандидатов/сжигания). */
export function unwrapProxyUrl(url: string): string | null {
  try {
    const u = new URL(url);
    if (/corsproxy\.io$/i.test(u.hostname)) {
      const inner = u.searchParams.get('url');
      return inner ? decodeURIComponent(inner) : null;
    }
    if (/allorigins\.win$/i.test(u.hostname)) {
      const inner = u.searchParams.get('url');
      return inner ? decodeURIComponent(inner) : null;
    }
    if (/codetabs\.com$/i.test(u.hostname)) {
      const inner = u.searchParams.get('quest');
      return inner ? decodeURIComponent(inner) : null;
    }
    return null;
  } catch {
    return null;
  }
}
