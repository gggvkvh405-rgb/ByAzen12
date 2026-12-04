// Генератор чёрно-белых обложек. Никаких внешних картинок — только SVG.

function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function makeCover(seed: string, title = '', subtitle = ''): string {
  const random = rng(hashString(seed || 'azen'));
  const variant = Math.floor(random() * 4);
  const lines: string[] = [];
  const circles: string[] = [];

  if (variant === 0) {
    // Концентрические кольца
    const cx = 300 + Math.floor(random() * 80 - 40);
    const cy = 260 + Math.floor(random() * 80 - 40);
    for (let r = 40; r < 420; r += 26) {
      circles.push(
        `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="rgba(255,255,255,${(
          0.08 +
          random() * 0.28
        ).toFixed(2)})" stroke-width="${random() > 0.7 ? 2 : 1}"/>`,
      );
    }
  } else if (variant === 1) {
    // Вертикальные полосы
    for (let x = 0; x < 600; x += 18 + Math.floor(random() * 22)) {
      const w = 1 + Math.floor(random() * 8);
      lines.push(
        `<rect x="${x}" y="0" width="${w}" height="600" fill="rgba(255,255,255,${(0.05 + random() * 0.3).toFixed(2)})"/>`,
      );
    }
  } else if (variant === 2) {
    // Диагональная сетка
    for (let i = -600; i < 900; i += 26) {
      lines.push(
        `<line x1="${i}" y1="0" x2="${i + 600}" y2="600" stroke="rgba(255,255,255,${(0.06 + random() * 0.24).toFixed(
          2,
        )})" stroke-width="${random() > 0.75 ? 3 : 1}"/>`,
      );
    }
  } else {
    // Точки
    for (let y = 30; y < 600; y += 34) {
      for (let x = 30; x < 600; x += 34) {
        if (random() > 0.55) {
          circles.push(
            `<circle cx="${x}" cy="${y}" r="${(1 + random() * 5).toFixed(1)}" fill="rgba(255,255,255,${(0.1 + random() * 0.5).toFixed(
                2,
              )})"/>`,
          );
        }
      }
    }
  }

  const safeTitle = (title || 'AZEN').slice(0, 18).replace(/[<&>]/g, '');
  const safeSub = (subtitle || 'MUSIC · MONO').slice(0, 24).replace(/[<&>]/g, '');
  const big = String(Math.floor(random() * 90 + 10));

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600" viewBox="0 0 600 600">
  <rect width="600" height="600" fill="#0a0a0a"/>
  ${circles.join('')}
  ${lines.join('')}
  <rect x="24" y="24" width="552" height="552" fill="none" stroke="rgba(255,255,255,0.28)" stroke-width="1"/>
  <text x="48" y="92" fill="rgba(255,255,255,0.92)" font-family="Arial, sans-serif" font-size="20" letter-spacing="8">AZEN</text>
  <text x="552" y="92" text-anchor="end" fill="rgba(255,255,255,0.45)" font-family="Arial, sans-serif" font-size="16" letter-spacing="3">${big}</text>
  <text x="48" y="520" fill="rgba(255,255,255,0.94)" font-family="Arial, sans-serif" font-size="34" font-weight="700" letter-spacing="1">${safeTitle.toUpperCase()}</text>
  <text x="48" y="556" fill="rgba(255,255,255,0.5)" font-family="Arial, sans-serif" font-size="14" letter-spacing="5">${safeSub.toUpperCase()}</text>
</svg>`;

  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/**
 * Единый обработчик сломанных обложек (i.ytimg.com / vk / любые недоступные хосты):
 * подменяем на процедурную монохромную обложку ровно один раз на элемент.
 */
export function coverImgOnError(
  event: { currentTarget: HTMLImageElement },
  seed: string,
  title = 'AZEN',
  subtitle?: string,
): void {
  const img = event.currentTarget;
  try {
    if (img.dataset.byazenFallback === '1') return;
    img.dataset.byazenFallback = '1';
    img.src = makeCover(seed || 'azen', title, subtitle || 'MUSIC · MONO');
  } catch {
    /* noop — даже обложка не критична */
  }
}
