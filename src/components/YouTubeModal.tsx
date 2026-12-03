import { ExternalLink, X } from 'lucide-react';
import type { YouTubeItem } from '../lib/types';
import { youtubeEmbedUrl } from '../lib/sources';

interface YouTubeModalProps {
  item: YouTubeItem | null;
  onClose: () => void;
}

export function YouTubeModal({ item, onClose }: YouTubeModalProps) {
  if (!item) return null;
  return (
    <div className="fixed inset-0 z-[95] grid place-items-center bg-black/85 p-4 backdrop-blur-sm">
      <div className="w-full max-w-4xl border border-white/10 bg-[#080808] shadow-2xl">
        <div className="flex items-center justify-between gap-4 border-b border-white/10 px-4 py-3">
          <div className="min-w-0">
            <p className="truncate text-sm font-medium">{item.title}</p>
            <p className="truncate text-[11px] text-white/40">{item.channel} · YouTube Music</p>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <a
              href={item.url}
              target="_blank"
              rel="noreferrer"
              className="grid h-8 w-8 place-items-center text-white/40 hover:text-white"
              aria-label="Открыть на YouTube"
            >
              <ExternalLink size={16} />
            </a>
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
            key={item.id}
            src={youtubeEmbedUrl(item.id)}
            title={item.title}
            className="h-full w-full"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
          />
        </div>
        <p className="border-t border-white/10 px-4 py-3 text-[11px] text-white/35">
          Встроенный плеер YouTube. Если ролик запрещает встраивание, откройте его по стрелке справа.
        </p>
      </div>
    </div>
  );
}
