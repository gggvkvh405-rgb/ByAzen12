import { Readable } from 'node:stream';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

/**
 * Локальный прокси /__hitmo__?u=<encoded-url> → https://<mirror>/get/... с Referer зеркала.
 * Нужен только для браузерного превью: промежуточные ссылки Hitmo без Referer отдают HTML.
 * Разрешены только хосты Hitmo-семейства и аудио-CDN deliciousoranges/deliciouspeaches.
 */
const HITMO_HOST = /^([a-z0-9-]+\.)*(hitmo(x|z)?\.(com|net|org|me)|deliciousoranges\.com|deliciouspeaches\.com)$/i;
const SC_HOST = /^([a-z0-9-]+\.)*(soundcloud\.com|sndcdn\.com)$/i;
const YA_HOST = /^([a-z0-9-]+\.)*yandex\.(ru|net|com)$/i;

function makeAudioProxy(route: string, hostRe: RegExp, refererBase?: string): Plugin {
  const handler = async (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => {
    try {
      const reqUrl = new URL(req.url || '', 'http://localhost');
      const target = reqUrl.searchParams.get('u') || '';
      let parsed: URL;
      try {
        parsed = new URL(target);
      } catch {
        res.statusCode = 400;
        res.end('bad url');
        return;
      }
      if (parsed.protocol !== 'https:' || !hostRe.test(parsed.hostname)) {
        res.statusCode = 403;
        res.end('host not allowed');
        return;
      }
      const rangeHeader = (req.headers.range as string | undefined)?.trim();
      const upstream = await fetch(parsed.toString(), {
        headers: {
          Referer: refererBase ? `${refererBase}/` : `${parsed.protocol}//${parsed.host}/`,
          Origin: refererBase ?? `${parsed.protocol}//${parsed.host}`,
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Accept: 'audio/mpeg,audio/*;q=0.9,*/*;q=0.8',
          ...(rangeHeader ? { Range: rangeHeader } : {}),
        },
        redirect: 'follow',
      });
      res.statusCode = upstream.status;
      const ct = upstream.headers.get('content-type');
      if (ct) res.setHeader('content-type', ct);
      const cl = upstream.headers.get('content-length');
      if (cl) res.setHeader('content-length', cl);
      const cr = upstream.headers.get('content-range');
      if (cr) res.setHeader('content-range', cr);
      const ar = upstream.headers.get('accept-ranges');
      if (ar) res.setHeader('accept-ranges', ar);
      else res.setHeader('accept-ranges', 'bytes');
      res.setHeader('cache-control', 'no-store');
      res.setHeader('access-control-allow-origin', '*');
      if (!upstream.body) {
        res.end();
        return;
      }
      Readable.fromWeb(upstream.body as import('node:stream/web').ReadableStream).pipe(res);
    } catch {
      if (!res.headersSent) res.statusCode = 502;
      res.end();
    }
  };
  return {
    name: `byazen-audio-proxy-${route.replace(/\\/g, '')}`,
    configureServer(server) {
      server.middlewares.use(route, handler);
    },
    configurePreviewServer(server) {
      server.middlewares.use(route, handler);
    },
  };
}

function hitmoAudioProxy(): Plugin {
  return makeAudioProxy('/__hitmo__', HITMO_HOST);
}

function soundcloudProxy(): Plugin {
  return makeAudioProxy('/__sc__', SC_HOST, 'https://soundcloud.com');
}

function yandexProxy(): Plugin {
  return makeAudioProxy('/__ya__', YA_HOST, 'https://music.yandex.ru');
}

export default defineConfig({
  base: './',
  server: {
    host: '0.0.0.0',
    allowedHosts: true,
  },
  preview: {
    host: '0.0.0.0',
    allowedHosts: true,
  },
  plugins: [react(), viteSingleFile(), hitmoAudioProxy(), soundcloudProxy(), yandexProxy()],
  build: {
    target: 'es2020',
    cssCodeSplit: false,
    assetsInlineLimit: 100 * 1024 * 1024,
    chunkSizeWarningLimit: 10000,
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
});
