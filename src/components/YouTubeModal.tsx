import { useEffect, useState } from 'react';
import { ExternalLink, Headphones, Loader2, ShieldOff, X } from 'lucide-react';
import type { YouTubeItem } from '../lib/types';
import {
  resolveYouTubeAudioStream,
  youtubeEmbedUrl,
  type YouTubeEmbedMode,
} from '../lib/sources';
import { openExternalUrl } from '../lib/downloads';

interface YouTubeModalProps {
  item: YouTubeItem | null;
  onClose: () => void;
  onPlayAsAudio?: (item: YouTubeItem, streamUrl: string) => void;
}

export function YouTubeModal({ item, onClose, onPlayAsAudio }: YouTubeModalProps) {
  const [mode, setMode] = useState<YouTubeEmbedMode>('youtube');
  const [audioLoading, setAudioLoading] = useState(false);
  const [audioError, setAudioError] = useState('');

  useEffect(() => {
    setMode('youtube');
    setAudioLoading(false);
    setAudioError('');
  }, [item?.id]);

  if (!item) return null;

  const handlePlayDirectAudio = async () => {
    if (!onPlayAsAudio || audioLoading) return;
    setAudioLoading(true);
    setAudioError('');
    const url = await resolveYouTubeAudioStream(item.id);
    setAudioLoading(false);
    if (url) {
      onPlayAsAudio(item, url);
      onClose();
      return;
    }
    setAudioError('Прямой аудиопоток недоступен — переключите режим на «Обход 18+ (Piped)».');
    setMode('piped');
  };

  return (
    <div className="fixed inset-0 z-[95] grid place-items-center bg-black/85 p-4 backdrop-blur-sm">
      <div className="w-full max-w-4xl border border-white/10 bg-[#080808] shadow-2xl">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 px-4 py-3">
          <div className="min-w-0">
            <p className="truncate text-sm font-medium">{item.title}</p>
            <p className="truncate text-[11px] text-white/40">{item.channel} · YouTube Music</p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {onPlayAsAudio && (
              <button
                type="button"
                onClick={() => void handlePlayDirectAudio()}
                disabled={audioLoading}
                className="inline-flex items-center gap-1.5 bg-white px-3 py-1.5 text-[11px] font-medium text-black transition-opacity hover:opacity-85 disabled:opacity-40"
                title="Извлечь чистый аудиопоток без ограничений 18+ и играть в плеере ByAzen"
              >
                {audioLoading ? (
                  <Loader2 size={13} className="animate-spin" />
                ) : (
                  <Headphones size={13} />
                )}
                Только звук (обход 18+)
              </button>
            )}
            <button
              type="button"
              onClick={() => setMode((m) => (m === 'youtube' ? 'piped' : m === 'piped' ? 'invidious' : 'youtube'))}
              className={`inline-flex items-center gap-1.5 border px-2.5 py-1.5 text-[11px] transition-colors ${
                mode !== 'youtube'
                  ? 'border-white/50 bg-white/10 text-white'
                  : 'border-white/15 text-white/60 hover:border-white/40 hover:text-white'
              }`}
              title="Переключить зеркало плеера для видео с возрастным ограничением 18+"
            >
              <ShieldOff size={12} />
              {mode === 'youtube'
                ? 'Обход 18+ (Piped)'
                : mode === 'piped'
                  ? 'Зеркало: Piped'
                  : 'Зеркало: Invidious'}
            </button>
            <button
              type="button"
              onClick={() => openExternalUrl(item.url)}
              className="grid h-8 w-8 place-items-center text-white/40 hover:text-white"
              aria-label="Открыть на YouTube"
              title="Открыть на YouTube"
            >
              <ExternalLink size={16} />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="grid h-8 w-8 place-items-center text-white/40 hover:text-white"
              aria-label="Закрыть плеер"
            >
              <X size={18} />
            </button>
          </div>
        </div>
        <div className="aspect-video w-full bg-black">
          <iframe
            key={`${item.id}-${mode}`}
            src={youtubeEmbedUrl(item.id, mode)}
            title={item.title}
            className="h-full w-full"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
            allowFullScreen
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 px-4 py-3 text-[11px] text-white/40">
          <span>
            {audioError ||
              'Если YouTube пишет «Возрастные ограничения», нажмите «Только звук (обход 18+)» или «Обход 18+ (Piped)».'}
          </span>
          <span className="text-white/25">F11 — полный экран</span>
        </div>
      </div>
    </div>
  );
}
