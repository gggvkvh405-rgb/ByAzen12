interface EqualizerProps {
  playing: boolean;
  bars?: number;
  className?: string;
  height?: number;
}

export function Equalizer({ playing, bars = 5, className = '', height = 18 }: EqualizerProps) {
  return (
    <span
      className={`inline-flex items-end gap-[2px] ${className}`}
      style={{ height }}
      aria-hidden="true"
    >
      {Array.from({ length: bars }).map((_, i) => (
        <span
          key={i}
          className="eq-bar"
          style={{
            height: `${height}px`,
            animationDuration: `${0.55 + ((i * 37) % 10) / 18}s`,
            animationDelay: `${-((i * 13) % 9) / 10}s`,
            animationPlayState: playing ? 'running' : 'paused',
            opacity: playing ? 1 : 0.45,
          }}
        />
      ))}
    </span>
  );
}
