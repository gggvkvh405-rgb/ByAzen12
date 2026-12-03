interface LogoProps {
  compact?: boolean;
  onClick?: () => void;
}

export function Logo({ compact = false, onClick }: LogoProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="group flex items-center gap-3 text-left"
      aria-label="ByAzen — на главную"
    >
      <span className="relative grid h-11 w-11 shrink-0 place-items-center border border-white/20 bg-black transition-colors group-hover:border-white/50">
        <span className="h-5 w-5 rounded-full bg-white" />
        <span className="absolute h-1.5 w-1.5 rounded-full bg-black" />
      </span>
      {!compact && (
        <span className="leading-none">
          <span className="block font-display text-[17px] font-semibold tracking-tight text-white">
            ByAzen
          </span>
          <span className="mt-1.5 block text-[8px] font-medium tracking-[0.34em] text-white/45">
            MUSIC · MONO
          </span>
        </span>
      )}
    </button>
  );
}
