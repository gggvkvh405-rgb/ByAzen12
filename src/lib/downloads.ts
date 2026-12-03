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
  saveBlob(
    base64ToBlob(exeBase64, 'application/vnd.microsoft.portable-executable'),
    'ByAzen.exe',
  );
  return true;
}

export function downloadPortableHtml(): void {
  saveBlob(new Blob([INITIAL_HTML_SNAPSHOT], { type: 'text/html;charset=utf-8' }), 'ByAzen.html');
}
