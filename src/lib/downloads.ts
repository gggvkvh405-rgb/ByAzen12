let exeBase64 = '';
try {
  const modules = import.meta.glob('../assets/byazem.exe.base64.txt', {
    query: '?raw',
    import: 'default',
    eager: true,
  }) as Record<string, string>;
  exeBase64 = Object.values(modules)[0] || '';
} catch {
  exeBase64 = '';
}

declare global {
  interface Window {
    __BYAZEN_DESKTOP__?: boolean;
    byazenOpenExternal?: (url: string) => Promise<boolean>;
    byazenSaveFile?: (filename: string, base64Data: string) => Promise<boolean>;
    byazenToggleFullscreen?: () => Promise<boolean>;
    byazenNativeHttp?: (
      method: string,
      url: string,
      body: string,
      contentType: string,
      referer?: string,
      resolveMode?: string,
    ) => Promise<string>;
    byazenNativeAudio?: (url: string, referer?: string) => Promise<string>;
  }
}

export function isDesktopApp(): boolean {
  return typeof window !== 'undefined' && Boolean(window.__BYAZEN_DESKTOP__);
}

export async function toggleAppFullscreen(): Promise<boolean> {
  if (typeof window !== 'undefined' && typeof window.byazenToggleFullscreen === 'function') {
    return Boolean(await window.byazenToggleFullscreen());
  }
  if (typeof document !== 'undefined') {
    if (!document.fullscreenElement) {
      await document.documentElement.requestFullscreen?.();
      return true;
    }
    await document.exitFullscreen?.();
    return false;
  }
  return false;
}

export function openExternalUrl(url: string): void {
  if (typeof window !== 'undefined' && typeof window.byazenOpenExternal === 'function') {
    void window.byazenOpenExternal(url);
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

export function isLikelyAudioUrl(_url: string, contentType?: string): boolean {
  const ct = (contentType || '').toLowerCase();
  if (!ct) return true;
  if (ct.includes('text/html')) return false;
  return ct.startsWith('audio') || ct.includes('mpeg') || ct.includes('octet-stream') || ct.includes('binary');
}

const nativeAudioCache = new Map<string, string>();
const hitmoBridgeCache = new Map<string, string>();

/** True, если работаем внутри ByAzen.exe (WebView2 с нативным мостом). */
export function isDesktopBridge(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean(window.__BYAZEN_DESKTOP__ || typeof window.byazenNativeHttp === 'function')
  );
}

/**
 * URL для <audio> внутри ByAzen.exe: https://byazen.app/stream/<base64url(url)>.
 * Нативный AudioStreamHandler скачивает MP3 через WinHTTP (с Referer зеркала и Range)
 * и отдаёт в WebView2 как audio/mpeg (200/206) — мгновенно, без CORS/реферерных заглушек
 * и без промежуточных HTML-страниц вместо звука.
 * Работает для ЛЮБОГО прямого https-аудио: Hitmo, SoundCloud (cf-media), Saavn, Jamendo, Archive.
 */
export function streamBridgeUrl(url: string): string | null {
  if (!isDesktopBridge()) return null;
  if (!url || !/^https:\/\//i.test(url)) return null;
  const cached = hitmoBridgeCache.get(url);
  if (cached) return cached;
  try {
    const b64 = btoa(url).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const bridge = `https://byazen.app/stream/${b64}`;
    hitmoBridgeCache.set(url, bridge);
    return bridge;
  } catch {
    return null;
  }
}

export function hitmoBridgeUrl(url: string): string | null {
  return streamBridgeUrl(url);
}

/**
 * Гарантированная загрузка MP3 через нативный WinHTTP с Referer → blob URL.
 * Работает даже тогда, когда CDN отдаёт файл только с правильным Referer,
 * а <audio> его выставить не может.
 */
export async function nativeAudioDownload(url: string, referer?: string): Promise<string | null> {
  if (typeof window === 'undefined' || typeof window.byazenNativeAudio !== 'function') return null;
  const hit = nativeAudioCache.get(url);
  if (hit) return hit;
  let ref = referer;
  if (!ref) {
    try {
      ref = `${new URL(url).origin}/`;
    } catch {
      ref = 'https://ru.hitmox.com/';
    }
  }
  try {
    const b64 = await window.byazenNativeAudio(url, ref);
    if (!b64 || b64.length < 64) return null;
    const bytes = atob(b64);
    const size = bytes.length;
    const buffer = new Uint8Array(size);
    for (let i = 0; i < size; i += 1) buffer[i] = bytes.charCodeAt(i);
    // Отсекаем случайные HTML-страницы вместо MP3 (начинаются с '<' или "<!")
    const head = String.fromCharCode(buffer[0] || 0, buffer[1] || 0, buffer[2] || 0);
    if (head.startsWith('<')) return null;
    const blob = new Blob([buffer], { type: 'audio/mpeg' });
    const objUrl = URL.createObjectURL(blob);
    nativeAudioCache.set(url, objUrl);
    return objUrl;
  } catch {
    return null;
  }
}
const INITIAL_HTML_SNAPSHOT = `<!doctype html>\n${document.documentElement.outerHTML}`;

export function hasEmbeddedExe(): boolean {
  return exeBase64.replace(/\s/g, '').length > 256;
}

export function base64ToBlob(base64: string, mime: string): Blob {
  const clean = base64.replace(/\s/g, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export function downloadExe(): boolean {
  if (!hasEmbeddedExe()) return false;
  const clean = exeBase64.replace(/\s/g, '');
  if (typeof window !== 'undefined' && typeof window.byazenSaveFile === 'function') {
    void window.byazenSaveFile('ByAzen.exe', clean);
    return true;
  }
  saveBlob(
    base64ToBlob(clean, 'application/vnd.microsoft.portable-executable'),
    'ByAzen.exe',
  );
  return true;
}

export function downloadPortableHtml(): void {
  if (typeof window !== 'undefined' && typeof window.byazenSaveFile === 'function') {
    const encoded = btoa(unescape(encodeURIComponent(INITIAL_HTML_SNAPSHOT)));
    void window.byazenSaveFile('ByAzen.html', encoded);
    return;
  }
  saveBlob(new Blob([INITIAL_HTML_SNAPSHOT], { type: 'text/html;charset=utf-8' }), 'ByAzen.html');
}
