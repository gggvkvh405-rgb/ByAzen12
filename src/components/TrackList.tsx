import { Heart, Pause, Play } from 'lucide-react';
import type { Track } from '../lib/types';
import { formatTime } from '../lib/format';
import { prefetchTrackStream } from '../lib/sources';
import { Equalizer } from './Equalizer';

interface TrackListProps {
  tracks: Track[];
  currentId?: string;
  isPlaying: boolean;
  favoriteIds: Set<string>;
  onPlay: (track: Track, list: Track[]) => void;
  onToggleFavorite: (track: Track) => void;
  emptyText?: string;
}

const sourceLabel: Record<Track['source'], string> = {
  local: 'MONO',
  file: 'ФАЙЛ',
  deezer: 'DEEZER',
  itunes: 'APPLE',
  audius: 'AUDIUS',
  youtube: 'YOUTUBE',
  spotify: 'DOTIFY',
  yandex: 'ЯНДЕКС',
  vk: 'VK',
};

export function TrackList({
  tracks,
  currentId,
  isPlaying,
  favoriteIds,
  onPlay,
  onToggleFavorite,
  emptyText = 'Здесь пока тихо.',
}: TrackListProps) {
  if (!tracks.length) {
    return (
      <div className="border border-dashed border-white/10 px-6 py-16 text-center">
        <p className="font-serif text-2xl italic text-white/45">{emptyText}</p>
      </div>
    );
  }

  return (
    <div className="divide-y divide-white/[0.07] border-y border-white/[0.07]">
      {tracks.map((track, index) => {
        const active = track.id === currentId;
        const favorite = favoriteIds.has(track.id);
        return (
          <div
            key={track.id}
            onMouseEnter={() => prefetchTrackStream(track)}
            className={`group grid grid-cols-[28px_52px_minmax(0,1fr)_40px] items-center gap-3 px-2 py-3 transition-colors sm:grid-cols-[32px_56px_minmax(0,1fr)_140px_64px_44px] sm:px-4 ${
              active ? 'bg-white/[0.055]' : 'hover:bg-white/[0.03]'
            }`}
          >
            <button
              type="button"
              onClick={() => onPlay(track, tracks)}
              className="grid h-7 w-7 place-items-center text-white/40 transition-colors hover:text-white"
              aria-label={active && isPlaying ? 'Пауза' : `Слушать ${track.title}`}
            >
              {active && isPlaying ? (
                <Pause size={15} fill="currentColor" />
              ) : (
                <>
                  <span className="text-xs tabular-nums group-hover:hidden">
                    {String(index + 1).padStart(2, '0')}
                  </span>
                  <Play size={15} fill="currentColor" className="hidden group-hover:block" />
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => onPlay(track, tracks)}
              className="relative h-[52px] w-[52px] overflow-hidden border border-white/10 sm:h-14 sm:w-14"
              aria-label={`Слушать ${track.title}`}
            >
              <img src={track.cover} alt="" className="h-full w-full object-cover grayscale" loading="lazy" />
              {active && (
                <span className="absolute inset-0 grid place-items-center bg-black/55">
                  <Equalizer playing={isPlaying} bars={4} height={16} />
                </span>
              )}
            </button>

            <button type="button" onClick={() => onPlay(track, tracks)} className="min-w-0 text-left">
              <span className="flex items-center gap-2">
                <span
                  className={`truncate text-[14px] font-medium sm:text-[15px] ${
                    active ? 'text-white' : 'text-white/85'
                  }`}
                >
                  {track.title}
                </span>
                {track.preview && (
                  <span className="shrink-0 border border-white/15 px-1.5 py-0.5 text-[8px] tracking-[0.18em] text-white/40">
                    30 СЕК
                  </span>
                )}
              </span>
              <span className="mt-1 block truncate text-xs text-white/40">
                {track.artist}
                {track.album ? ` — ${track.album}` : ''}
              </span>
            </button>

            <span className="hidden text-[10px] tracking-[0.16em] text-white/35 sm:block">
              {track.genre || sourceLabel[track.source]}
            </span>
            <span className="hidden text-right text-xs tabular-nums text-white/40 sm:block">
              {formatTime(track.duration)}
            </span>

            <button
              type="button"
              onClick={() => onToggleFavorite(track)}
              className={`grid h-9 w-9 place-items-center transition-colors ${
                favorite ? 'text-white' : 'text-white/25 hover:text-white/70'
              }`}
              aria-label={favorite ? 'Убрать из избранного' : 'В избранное'}
            >
              <Heart size={16} fill={favorite ? 'currentColor' : 'none'} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
