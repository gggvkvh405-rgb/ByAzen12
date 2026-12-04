import { coverImgOnError } from '../lib/cover';

interface VinylProps {
  cover: string;
  title: string;
  playing: boolean;
  size?: number;
}

export function Vinyl({ cover, title, playing, size = 260 }: VinylProps) {
  const disc = Math.round(size * 0.92);
  return (
    <div className="relative flex items-center" style={{ minHeight: size }}>
      <img
        src={cover}
        alt={title}
        className="relative z-10 border border-white/15 bg-panel object-cover grayscale shadow-[0_24px_80px_rgba(0,0,0,0.65)]"
        style={{ width: size, height: size }}
        draggable={false}
        onError={(event) => coverImgOnError(event, title || 'azen', title, 'MUSIC · MONO')}
      />
      <div
        className="vinyl-slide"
        style={{
          width: disc,
          height: disc,
          marginLeft: -disc * 0.28,
          transform: playing ? `translateX(${disc * 0.2}px)` : 'translateX(0)',
        }}
      >
        <div
          className={`vinyl-disc ${playing ? 'is-spinning' : ''}`}
          style={{ width: disc, height: disc }}
        >
          <div className="vinyl-label">
            <span className="font-display text-[8px] font-semibold tracking-[0.16em]">AZEN</span>
            <span className="text-[7px] tracking-[0.2em]">33⅓</span>
            <span className="text-[6px] tracking-[0.24em]">MONO</span>
          </div>
        </div>
      </div>
    </div>
  );
}
