import type { Track } from '../lib/types';
import { makeCover } from '../lib/cover';
import { SYNTH_PRESETS } from '../lib/synth';

const raw: Array<Omit<Track, 'cover' | 'source' | 'synthId'>> = [
  {
    id: 'azen-01',
    title: 'Северный свет',
    artist: 'MONO/LOG',
    album: 'Белая тишина',
    src: 'synth:azen-01',
    duration: SYNTH_PRESETS['azen-01'].seconds,
    genre: 'Эмбиент',
  },
  {
    id: 'azen-02',
    title: 'Тихий час',
    artist: 'Azen',
    album: 'Монохром',
    src: 'synth:azen-02',
    duration: SYNTH_PRESETS['azen-02'].seconds,
    genre: 'Даунтемпо',
  },
  {
    id: 'azen-03',
    title: 'Белая комната',
    artist: 'NORD',
    album: 'Пространство',
    src: 'synth:azen-03',
    duration: SYNTH_PRESETS['azen-03'].seconds,
    genre: 'Неоклассика',
  },
  {
    id: 'azen-04',
    title: 'После полуночи',
    artist: 'Monochrome',
    album: 'Ночной сеанс',
    src: 'synth:azen-04',
    duration: SYNTH_PRESETS['azen-04'].seconds,
    genre: 'Трип-хоп',
  },
  {
    id: 'azen-05',
    title: 'Точка тишины',
    artist: 'A. Zen',
    album: 'Дыхание',
    src: 'synth:azen-05',
    duration: SYNTH_PRESETS['azen-05'].seconds,
    genre: 'Эмбиент',
  },
  {
    id: 'azen-06',
    title: 'Монохром',
    artist: 'Sable',
    album: 'Серые зоны',
    src: 'synth:azen-06',
    duration: SYNTH_PRESETS['azen-06'].seconds,
    genre: 'Индастриал',
  },
  {
    id: 'azen-07',
    title: 'Дыхание',
    artist: 'Ira V',
    album: 'Фортепиано',
    src: 'synth:azen-07',
    duration: SYNTH_PRESETS['azen-07'].seconds,
    genre: 'Неоклассика',
  },
  {
    id: 'azen-08',
    title: 'Последний кадр',
    artist: 'Kino Black',
    album: 'Плёнка',
    src: 'synth:azen-08',
    duration: SYNTH_PRESETS['azen-08'].seconds,
    genre: 'Саундтрек',
  },
];

export const tracks: Track[] = raw.map((t) => ({
  ...t,
  synthId: t.id,
  source: 'local',
  cover: makeCover(t.id, t.title, t.artist),
}));

export const genreList = ['Все', ...Array.from(new Set(raw.map((t) => t.genre || 'Mono')))];
