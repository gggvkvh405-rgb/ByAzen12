import {
  ListMusic,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { RepeatMode, Track } from '../lib/types';
import { formatTime } from '../lib/format';
import { coverImgOnError } from '../lib/cover';

const RATES = [0.75, 1, 1.25, 1.5, 2];

interface PlayerBarProps {
  track?: Track;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  volume: number;
  muted: boolean;
  rate: number;
  shuffle: boolean;
  repeat: RepeatMode;
  queueOpen: boolean;
  onToggle: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSeek: (ratio: number) => void;
  onVolume: (value: number) => void;
  onToggleMute: () => void;
  onRate: (value: number) => void;
  onToggleShuffle: () => void;
  onCycleRepeat: () => void;
  onToggleQueue: () => void;
}

export function PlayerBar({
  track,
  isPlaying,
  currentTime,
  duration,
  volume,
  muted,
  rate,
  shuffle,
  repeat,
  queueOpen,
  onToggle,
  onPrev,
  onNext,
  onSeek,
  onVolume,
  onToggleMute,
  onRate,
  onToggleShuffle,
  onCycleRepeat,
  onToggleQueue,
}: PlayerBarProps) {
  const progress = duration > 0 ? Math.min(1, currentTime / duration) : 0;
  const cycleRate = () => {
    const index = RATES.indexOf(rate);
    onRate(RATES[(index + 1) % RATES.length]);
  };

  return (
    <footer className="fixed inset-x-0 bottom-0 z-40 border-t border-white/10 bg-[#080808]/95 backdrop-blur-xl">
      <button
        type="button"
        className="absolute inset-x-0 top-0 h-[3px] -translate-y-1/2 cursor-pointer"
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          onSeek((event.clientX - rect.left) / rect.width);
        }}
        aria-label="Перемотать"
      >
        <span className="absolute inset-0 bg-white/10" />
        <span className="absolute inset-y-0 left-0 bg-white" style={{ width: `${progress * 100}%` }} />
      </button>

      <div className="flex h-[86px] items-center gap-3 px-3 sm:h-[94px] sm:px-5 lg:pl-[268px]">
        <div className="flex min-w-0 flex-1 items-center gap-3 sm:w-[28%] sm:flex-none">
          <div className="relative h-12 w-12 shrink-0 overflow-hidden border border-white/10 bg-panel sm:h-14 sm:w-14">
            {track ? (
              <img
                src={track.cover}
                alt=""
                className="h-full w-full object-cover grayscale"
                onError={(event) => coverImgOnError(event, track.id, track.title, track.artist)}
              />
            ) : (
              <span className="grid h-full w-full place-items-center">
                <span className="h-4 w-4 rounded-full border border-white/25" />
              </span>
            )}
          </div>
          <div className="min-w-0">
            <p className="truncate text-[13px] font-medium text-white sm:text-sm">
              {track?.title || 'Ничего не играет'}
            </p>
            <p className="mt-0.5 truncate text-[11px] text-white/40">
              {track?.artist || 'Выберите трек'}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1 sm:flex-1 sm:justify-center sm:gap-3">
          <button
            type="button"
            onClick={onToggleShuffle}
            className={`hidden h-9 w-9 place-items-center transition-colors sm:grid ${
              shuffle ? 'text-white' : 'text-white/35 hover:text-white'
            }`}
            aria-label="Случайный порядок"
          >
            <Shuffle size={16} />
          </button>
          <button
            type="button"
            onClick={onPrev}
            className="grid h-10 w-10 place-items-center text-white/70 transition-colors hover:text-white"
            aria-label="Предыдущий трек"
          >
            <SkipBack size={20} fill="currentColor" />
          </button>
          <button
            type="button"
            onClick={onToggle}
            className="grid h-11 w-11 place-items-center rounded-full bg-white text-black transition-transform hover:scale-105 active:scale-95"
            aria-label={isPlaying ? 'Пауза' : 'Играть'}
          >
            {isPlaying ? <Pause size={19} fill="currentColor" /> : <Play size={19} fill="currentColor" className="ml-0.5" />}
          </button>
          <button
            type="button" onClick={onNext}
            className="grid h-10 w-10 place-items-center text-white/70 transition-colors hover:text-white"
            aria-label="Следующий трек"
          >
            <SkipForward size={20} fill="currentColor" />
          </button>
          <button
            type="button"
            onClick={onCycleRepeat}
            className={`hidden h-9 w-9 place-items-center transition-colors sm:grid ${
              repeat !== 'off' ? 'text-white' : 'text-white/35 hover:text-white'
            }`}
            aria-label="Повтор"
          >
            {repeat === 'one' ? <Repeat1 size={16} /> : <Repeat size={16} />}
          </button>
        </div>

        <div className="hidden w-[30%] items-center justify-end gap-3 md:flex">
          <span className="text-[11px] tabular-nums text-white/35">
            {formatTime(currentTime)} / {formatTime(duration)}
          </span>
          <button
            type="button"
            onClick={cycleRate}
            className="h-8 min-w-[48px] border border-white/10 px-2 text-[10px] font-medium tabular-nums text-white/60 transition-colors hover:border-white/30 hover:text-white"
            aria-label="Скорость воспроизведения"
          >
            {rate}×
          </button>
          <button
            type="button"
            onClick={onToggleMute}
            className="grid h-9 w-9 place-items-center text-white/50 transition-colors hover:text-white"
            aria-label={muted ? 'Включить звук' : 'Без звука'}
          >
            {muted || volume === 0 ? <VolumeX size={17} /> : <Volume2 size={17} />}
          </button>
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={muted ? 0 : volume}
            onChange={(event) => onVolume(Number(event.target.value))}
            className="volume-slider w-24"
            aria-label="Громкость"
          />
          <button
            type="button"
            onClick={onToggleQueue}
            className={`grid h-9 w-9 place-items-center transition-colors ${
              queueOpen ? 'text-white' : 'text-white/40 hover:text-white'
            }`}
            aria-label="Очередь"
          >
            <ListMusic size={18} />
          </button>
        </div>

        <button
          type="button"
          onClick={onToggleQueue}
          className={`grid h-9 w-9 shrink-0 place-items-center md:hidden ${
            queueOpen ? 'text-white' : 'text-white/40'
          }`}
          aria-label="Очередь"
        >
          <ListMusic size={18} />
        </button>
      </div>
    </footer>
  );
}
