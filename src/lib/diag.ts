/**
 * Диагностическая консоль ByAzen (Ctrl+Shift+D).
 * Копим последние события всех источников звука: кто отвечал, что упало, почему плеер молчит.
 * Без неё «тост» неотличим от «сети нет вообще».
 */

export interface DiagEntry {
  ts: number;
  msg: string;
}

const entries: DiagEntry[] = [];
const listeners = new Set<(entries: DiagEntry[]) => void>();

export function logDiag(msg: string): void {
  const entry = { ts: Date.now(), msg };
  entries.push(entry);
  if (entries.length > 150) entries.shift();
  listeners.forEach((l) => {
    try {
      l([...entries]);
    } catch {
      /* игнор */
    }
  });
  try {
    // eslint-disable-next-line no-console
    console.log('[byazen]', msg);
  } catch {
    /* игнор */
  }
}

export function subscribeDiag(listener: (entries: DiagEntry[]) => void): () => void {
  listeners.add(listener);
  listener([...entries]);
  return () => {
    listeners.delete(listener);
  };
}

export function formatDiag(entries: DiagEntry[]): string {
  return entries
    .map((e) => `${new Date(e.ts).toLocaleTimeString('ru-RU')} ${e.msg}`)
    .join('\n');
}
