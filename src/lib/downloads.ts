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

// Снимок исходного документа (включая singlefile-скрипты и стили) до монтирования React.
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
