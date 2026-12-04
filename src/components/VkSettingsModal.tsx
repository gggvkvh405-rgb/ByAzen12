import { ExternalLink, KeyRound, LogIn, Settings2, ShieldAlert, X } from 'lucide-react';
import { VK_CREATE_APP_URL, VK_DOCS_URL, VK_LIMITATION_TEXT, type VkUser } from '../lib/vk';
import { coverImgOnError } from '../lib/cover';

interface VkSettingsModalProps {
  open: boolean;
  onClose: () => void;
  appId: string;
  redirectUri: string;
  onAppId: (value: string) => void;
  onRedirectUri: (value: string) => void;
  onSave: () => void;
  onLogin: () => void;
  manualToken: string;
  onManualToken: (value: string) => void;
  onApplyToken: () => void;
  onLogout: () => void;
  user: VkUser | null;
  loading: boolean;
  error: string;
}

export function VkSettingsModal({
  open,
  onClose,
  appId,
  redirectUri,
  onAppId,
  onRedirectUri,
  onSave,
  onLogin,
  manualToken,
  onManualToken,
  onApplyToken,
  onLogout,
  user,
  loading,
  error,
}: VkSettingsModalProps) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[90] grid place-items-center bg-black/80 p-4 backdrop-blur-sm">
      <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto border border-white/10 bg-[#0a0a0a] shadow-2xl">
        <div className="flex items-center justify-between border-b border-white/10 px-5 py-4">
          <div className="flex items-center gap-3">
            <Settings2 size={17} className="text-white/60" />
            <h2 className="font-display text-sm tracking-wide">VK Музыка · настройки</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="grid h-8 w-8 place-items-center text-white/40 hover:text-white"
            aria-label="Закрыть"
          >
            <X size={18} />
          </button>
        </div>

        <div className="space-y-5 p-5">
          {user && (
            <div className="flex items-center gap-3 border border-white/10 bg-white/[0.03] p-3">
              <img
                src={user.photo_200 || user.photo_100}
                alt=""
                className="h-11 w-11 rounded-full border border-white/15 object-cover grayscale"
                onError={(event) => coverImgOnError(event, `vk-modal-${user.id}`, user.first_name || 'VK', 'MUSIC')}
              />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">
                  {user.first_name} {user.last_name}
                </p>
                <p className="text-[11px] text-white/40">id{user.id} · сессия активна</p>
              </div>
              <button
                type="button"
                onClick={onLogout}
                className="text-[11px] text-white/45 underline underline-offset-4 hover:text-white"
              >
                Выйти
              </button>
            </div>
          )}

          <label className="block">
            <span className="mb-2 block text-[10px] tracking-[0.22em] text-white/45">
              ID VK-ПРИЛОЖЕНИЯ · ТОЛЬКО ЦИФРЫ
            </span>
            <input
              value={appId}
              inputMode="numeric"
              onChange={(event) => onAppId(event.target.value.replace(/\D/g, ''))}
              placeholder="12345678"
              className="w-full border border-white/10 bg-black px-3 py-2.5 text-sm outline-none transition-colors focus:border-white/40"
            />
          </label>

          <label className="block">
            <span className="mb-2 block text-[10px] tracking-[0.22em] text-white/45">REDIRECT URI</span>
            <input
              value={redirectUri}
              onChange={(event) => onRedirectUri(event.target.value)}
              placeholder="https://oauth.vk.com/blank.html"
              className="w-full border border-white/10 bg-black px-3 py-2.5 text-xs outline-none transition-colors focus:border-white/40"
            />
          </label>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={onSave}
              className="border border-white/15 px-4 py-2 text-xs text-white/70 transition-colors hover:border-white/40 hover:text-white"
            >
              Сохранить настройки
            </button>
            <a
              href={VK_CREATE_APP_URL}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 text-xs text-white/45 underline underline-offset-4 hover:text-white"
            >
              Создать VK-приложение <ExternalLink size={12} />
            </a>
          </div>

          <button
            type="button"
            onClick={onLogin}
            disabled={!appId || loading}
            className="flex w-full items-center justify-center gap-2 bg-white px-4 py-3 text-sm font-medium text-black transition-opacity hover:opacity-85 disabled:cursor-not-allowed disabled:opacity-30"
          >
            <LogIn size={16} />
            {loading ? 'Соединяемся с VK…' : 'Войти через аккаунт VK'}
          </button>

          <div className="border-t border-white/10 pt-5">
            <span className="mb-2 flex items-center gap-2 text-[10px] tracking-[0.22em] text-white/45">
              <KeyRound size={12} /> ИЛИ ВСТАВЬТЕ ACCESS_TOKEN ВРУЧНУЮ
            </span>
            <div className="flex gap-2">
              <input
                type="password"
                value={manualToken}
                onChange={(event) => onManualToken(event.target.value)}
                placeholder="vk1.a.…"
                className="min-w-0 flex-1 border border-white/10 bg-black px-3 py-2.5 text-xs outline-none focus:border-white/40"
              />
              <button
                type="button"
                onClick={onApplyToken}
                disabled={!manualToken.trim() || loading}
                className="border border-white/20 px-4 text-xs text-white/70 hover:border-white/50 hover:text-white disabled:opacity-30"
              >
                Применить
              </button>
            </div>
            <p className="mt-2 text-[11px] leading-relaxed text-white/35">
              Для file:// и .exe скопируйте токен из адресной строки после авторизации (параметр
              access_token) и вставьте сюда. Токен хранится только в sessionStorage.
            </p>
          </div>

          {error && (
            <div className="border border-white/20 bg-white/[0.04] p-4">
              <p className="flex items-start gap-2 text-xs leading-relaxed text-white/80">
                <ShieldAlert size={15} className="mt-0.5 shrink-0" />
                {error}
              </p>
            </div>
          )}

          <div className="border border-white/10 bg-black p-4">
            <p className="text-[11px] leading-relaxed text-white/45">{VK_LIMITATION_TEXT}</p>
            <a
              href={VK_DOCS_URL}
              target="_blank"
              rel="noreferrer"
              className="mt-2 inline-flex items-center gap-1.5 text-[11px] text-white/70 underline underline-offset-4 hover:text-white"
            >
              Документация VK: audio.get <ExternalLink size={11} />
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}
