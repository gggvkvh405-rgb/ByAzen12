import { useMemo } from 'react';

interface WaveProgressProps {
  seed: string;
  progress: number;
  onSeek: (ratio: number) => void;
  bars?: number;
  className?: string;
}

function hash(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function randomGen(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function WaveProgress({
  seed,
  progress,
  onSeek,
  bars = 64,
  className = '',
}: WaveProgressProps) {
  const heights = useMemo(() => {
    const rnd = randomGen(hash(seed));
    return Array.from({ length: bars }, (_, i) => {
      const envelope = 0.55 + 0.45 * Math.sin((i / bars) * Math.PI);
      return Math.max(0.14, Math.min(1, (0.2 + rnd() * 0.8) * envelope));
    });
  }, [seed, bars]);

  return (
    <div
      className={`flex h-12 w-full items-center gap-[2px] ${className}`}
      role="slider"
      aria-label="Позиция трека"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(progress * 100)}
    >
      {heights.map((h, i) => {
        const ratio = (i + 0.5) / bars;
        const active = ratio <= progress;
        return (
          <button
            key={i}
            type="button"
            tabIndex={-1}
            onClick={() => onSeek(ratio)}
            className="group flex h-full flex-1 cursor-pointer items-center"
            aria-label={`Перемотать на ${Math.round(ratio * 100)}%`}
          >
            <span
              className="block w-full transition-colors duration-150 group-hover:bg-white"
              style={{
                height: `${Math.round(h * 100)}%`,
                backgroundColor: active ? 'rgba(255,255,255,0.95)' : 'rgba(255,255,255,0.17)',
              }}
            />
          </button>
        );
      })}
    </div>
  );
}
