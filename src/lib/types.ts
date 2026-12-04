export type SourceKind =
  | 'local'
  | 'file'
  | 'deezer'
  | 'itunes'
  | 'audius'
  | 'youtube'
  | 'spotify'
  | 'yandex'
  | 'vk'
  | 'soundcloud';

export interface Track {
  id: string;
  title: string;
  artist: string;
  album?: string;
  cover: string;
  src?: string;
  duration: number;
  genre?: string;
  source: SourceKind;
  /** 30-секундное превью (если ещё не подтянут полный поток) */
  preview?: boolean;
  /** Ссылка на оригинал (Spotify / Яндекс / YouTube / VK) */
  externalUrl?: string;
  /** ID видео для встроенного YouTube-плеера или ленивого извлечения полного потока */
  youtubeId?: string;
  /** Текстовый ключ для автоматического подбора полного аудиопотока («Артист — Название») */
  streamQuery?: string;
  /** ID встроенного процедурного трека (100% офлайн-фолбэк) */
  synthId?: string;
}

export type RepeatMode = 'off' | 'all' | 'one';

export type ViewId =
  | 'home'
  | 'favorites'
  | 'files'
  | 'history'
  | 'online'
  | 'vk';

export type OnlineSource =
  | 'all'
  | 'spotify'
  | 'yandex'
  | 'vk_catalog'
  | 'youtube'
  | 'deezer'
  | 'itunes'
  | 'audius';

export interface YouTubeItem {
  id: string;
  title: string;
  channel: string;
  thumbnail: string;
  duration: number;
  url: string;
}
