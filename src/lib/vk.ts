import type { Track } from './types';
import { makeCover } from './cover';

export const VK_API_VERSION = '5.154';
export const VK_DOCS_URL = 'https://dev.vk.com/ru/method/audio.get';
export const VK_CREATE_APP_URL = 'https://dev.vk.com/ru/admin/create-app';

export const VK_LIMITATION_TEXT =
  'VK закрыл публичный метод audio.get для сторонних приложений. Даже после входа сервер может вернуть «Access denied» (ошибка 15): доступ к аудизаписям выдаётся только приложениям из белого списка VK. Это ограничение платформы, а не поломка плеера. Токен при этом остаётся только в вашей вкладке.';

export const VK_KEYS = {
  appId: 'byazen.vk.appId',
  redirect: 'byazen.vk.redirect',
  token: 'byazen.vk.token',
  userId: 'byazen.vk.userId',
} as const;

export interface VkUser {
  id: number;
  first_name: string;
  last_name: string;
  photo_100?: string;
  photo_200?: string;
}

export interface VkAudioItem {
  id: number;
  owner_id: number;
  artist: string;
  title: string;
  duration: number;
  url?: string;
  album?: { thumb?: { photo_300?: string; photo_600?: string } };
}

export interface VkApiError {
  error_code: number;
  error_msg: string;
  request_params?: Array<{ key: string; value: string }>;
}

export function defaultRedirectUri(): string {
  if (typeof location !== 'undefined' && /^https?:$/.test(location.protocol)) {
    if (location.hostname === 'byazen.app') {
      return 'https://oauth.vk.com/blank.html';
    }
    return `${location.origin}${location.pathname}`;
  }
  return 'https://oauth.vk.com/blank.html';
}

export function loadVkSettings(): { appId: string; redirectUri: string } {
  return {
    appId: localStorage.getItem(VK_KEYS.appId) || '',
    redirectUri: localStorage.getItem(VK_KEYS.redirect) || defaultRedirectUri(),
  };
}

export function saveVkSettings(appId: string, redirectUri: string): void {
  localStorage.setItem(VK_KEYS.appId, appId.replace(/\D/g, ''));
  localStorage.setItem(VK_KEYS.redirect, redirectUri.trim());
}

export function buildVkAuthUrl(appId: string, redirectUri: string): string {
  const params = new URLSearchParams({
    client_id: appId.replace(/\D/g, ''),
    redirect_uri: redirectUri,
    response_type: 'token',
    scope: 'audio,offline',
    v: VK_API_VERSION,
    display: 'popup',
  });
  return `https://oauth.vk.com/authorize?${params.toString()}`;
}

export interface VkTokenPayload {
  accessToken: string;
  userId?: string;
  expiresIn?: string;
}

export function parseVkTokenFromHash(hash: string): VkTokenPayload | null {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  const params = new URLSearchParams(raw);
  const accessToken = params.get('access_token');
  if (!accessToken) return null;
  return {
    accessToken,
    userId: params.get('user_id') || undefined,
    expiresIn: params.get('expires_in') || undefined,
  };
}

let jsonpCounter = 0;

/**
 * VK API поддерживает JSONP — это позволяет работать без бэкенда и CORS-прокси.
 */
export function vkApi<T>(
  method: string,
  params: Record<string, string | number | undefined> = {},
  token?: string,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const callbackName = `__byazenVk${Date.now()}${jsonpCounter++}`;
    const script = document.createElement('script');
    const timeout = window.setTimeout(() => {
      cleanup();
      reject(new Error('VK не ответил вовремя. Проверьте соединение.'));
    }, 15000);

    const cleanup = () => {
      window.clearTimeout(timeout);
      delete (window as unknown as Record<string, unknown>)[callbackName];
      script.remove();
    };

    (window as unknown as Record<string, unknown>)[callbackName] = (
      response: T & { error?: VkApiError },
    ) => {
      cleanup();
      if (response && typeof response === 'object' && 'error' in response && response.error) {
        reject(response.error);
        return;
      }
      resolve(response);
    };

    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== '') search.set(key, String(value));
    }
    if (token) search.set('access_token', token);
    search.set('v', VK_API_VERSION);
    search.set('callback', callbackName);
    script.src = `https://api.vk.com/method/${method}?${search.toString()}`;
    script.onerror = () => {
      cleanup();
      reject(new Error('Не удалось связаться с api.vk.com'));
    };
    document.head.appendChild(script);
  });
}

export async function vkGetUser(token: string): Promise<VkUser> {
  const response = await vkApi<{ response?: VkUser[] }>(
    'users.get',
    { fields: 'photo_100,photo_200' },
    token,
  );
  const user = response.response?.[0];
  if (!user) throw new Error('VK не вернул профиль пользователя');
  return user;
}

export async function vkGetAudio(token: string): Promise<VkAudioItem[]> {
  const response = await vkApi<{ response?: { items?: VkAudioItem[]; count?: number } }>(
    'audio.get',
    { count: 100 },
    token,
  );
  return response.response?.items || [];
}

export async function vkSearchAudio(token: string, query: string): Promise<VkAudioItem[]> {
  const response = await vkApi<{ response?: { items?: VkAudioItem[] } }>(
    'audio.search',
    { q: query, count: 60, auto_complete: 1 },
    token,
  );
  return response.response?.items || [];
}

export function mapVkTrack(item: VkAudioItem): Track {
  const title = item.title || 'VK Трек';
  const artist = item.artist || 'VK Музыка';
  return {
    id: `vk-${item.owner_id}_${item.id}`,
    title,
    artist,
    album: 'VK Музыка',
    cover:
      item.album?.thumb?.photo_600 ||
      item.album?.thumb?.photo_300 ||
      makeCover(`vk-${item.owner_id}_${item.id}`, title, artist),
    src: item.url,
    duration: item.duration || 0,
    genre: 'VK Музыка',
    source: 'vk',
    externalUrl: `https://vk.com/audio${item.owner_id}_${item.id}`,
  };
}

export function isVkAccessError(error: unknown): boolean {
  const code = (error as VkApiError)?.error_code;
  return code === 15 || code === 201 || code === 260 || code === 5;
}

export function formatVkError(error: unknown): string {
  if (error && typeof error === 'object' && 'error_code' in error) {
    const apiError = error as VkApiError;
    if (apiError.error_code === 15) {
      return 'Access denied: VK закрыл audio.get для этого приложения. Метод доступен только приложениям из белого списка VK — это ограничение платформы.';
    }
    if (apiError.error_code === 5) {
      return 'Токен недействителен или истёк. Войдите через VK ещё раз либо вставьте свежий access_token.';
    }
    return `Ошибка VK ${apiError.error_code}: ${apiError.error_msg}`;
  }
  return error instanceof Error ? error.message : 'Неизвестная ошибка VK';
}
