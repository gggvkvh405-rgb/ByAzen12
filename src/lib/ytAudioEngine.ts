/**
 * Невидимый фоновый аудио-движок YouTube IFrame Player API.
 * Никаких всплывающих окон, рамок или видео — размер 1x1 пиксель за границей экрана (opacity: 0).
 * Позволяет мгновенно воспроизводить 100% ПОЛНЫЕ треки (без 30-секундных ограничений)
 * прямо через нижний плеер ByAzen (Play/Pause, перемотка, громкость, скорость, автопереход).
 */

interface YTPlayerInstance {
  loadVideoById: (videoId: string, startSeconds?: number) => void;
  cueVideoById: (videoId: string, startSeconds?: number) => void;
  playVideo: () => void;
  pauseVideo: () => void;
  stopVideo: () => void;
  seekTo: (seconds: number, allowSeekAhead?: boolean) => void;
  setVolume: (volume: number) => void;
  mute: () => void;
  unMute: () => void;
  setPlaybackRate: (rate: number) => void;
  getCurrentTime: () => number;
  getDuration: () => number;
  getPlayerState: () => number;
  destroy: () => void;
}

interface YTGlobal {
  Player: new (
    elementId: string | HTMLElement,
    options: {
      width?: string | number;
      height?: string | number;
      videoId?: string;
      host?: string;
      playerVars?: Record<string, string | number>;
      events?: {
        onReady?: (event: { target: YTPlayerInstance }) => void;
        onStateChange?: (event: { data: number; target: YTPlayerInstance }) => void;
        onError?: (event: { data: number }) => void;
      };
    },
  ) => YTPlayerInstance;
  PlayerState?: {
    UNSTARTED: number;
    ENDED: number;
    PLAYING: number;
    PAUSED: number;
    BUFFERING: number;
    CUED: number;
  };
}

declare global {
  interface Window {
    YT?: YTGlobal;
    onYouTubeIframeAPIReady?: () => void;
  }
}

export interface YTAudioCallbacks {
  onTimeUpdate: (currentTime: number, duration: number) => void;
  onDurationChange: (duration: number) => void;
  onEnded: () => void;
  onError: (code: number) => void;
  onPlaying?: () => void;
}

class HiddenYouTubeAudioEngine {
  private player: YTPlayerInstance | null = null;
  private readyPromise: Promise<YTPlayerInstance> | null = null;
  private currentVideoId = '';
  private desiredPlaying = false;
  private desiredVolume = 82;
  private desiredMuted = false;
  private desiredRate = 1;
  private callbacks: YTAudioCallbacks | null = null;
  private timer: number | null = null;

  setCallbacks(cb: YTAudioCallbacks) {
    this.callbacks = cb;
  }

  /** Заранее подгружает скрипт YouTube IFrame API в фоне при запуске приложения, чтобы при клике задержка была 0 мс! */
  warmup(): void {
    void this.ensurePlayer().catch(() => {});
  }

  private loadScript(): Promise<void> {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      return Promise.reject(new Error('No DOM'));
    }
    if (window.YT && typeof window.YT.Player === 'function') {
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const existing = document.getElementById('byazen-yt-iframe-api') as HTMLScriptElement | null;
      if (existing && !window.YT) {
        existing.remove();
      }
      const prevReady = window.onYouTubeIframeAPIReady;
      const timeout = window.setTimeout(() => {
        reject(new Error('YT IFrame API load timeout'));
      }, 4000);

      window.onYouTubeIframeAPIReady = () => {
        window.clearTimeout(timeout);
        if (typeof prevReady === 'function') prevReady();
        resolve();
      };

      const tag = document.createElement('script');
      tag.id = 'byazen-yt-iframe-api';
      tag.src = 'https://www.youtube.com/iframe_api';
      tag.async = true;
      tag.onerror = () => {
        window.clearTimeout(timeout);
        tag.remove();
        reject(new Error('YT IFrame API script error'));
      };
      document.head.appendChild(tag);
    });
  }

  private ensureContainer(): HTMLElement {
    let host = document.getElementById('byazen-hidden-yt-host');
    if (!host) {
      host = document.createElement('div');
      host.id = 'byazen-hidden-yt-host';
      host.setAttribute('aria-hidden', 'true');
      host.style.cssText =
        'position:fixed;left:-9999px;bottom:-9999px;width:1px;height:1px;opacity:0;pointer-events:none;overflow:hidden;z-index:-1;';
      document.body.appendChild(host);
    }
    host.innerHTML = '<div id="byazen-hidden-yt-player"></div>';
    return document.getElementById('byazen-hidden-yt-player') || host;
  }

  private ensurePlayer(): Promise<YTPlayerInstance> {
    if (this.player) return Promise.resolve(this.player);
    if (this.readyPromise) return this.readyPromise;

    this.readyPromise = this.loadScript()
      .then(
        () =>
          new Promise<YTPlayerInstance>((resolve, reject) => {
            if (!window.YT || typeof window.YT.Player !== 'function') {
              this.readyPromise = null;
              reject(new Error('YT.Player unavailable'));
              return;
            }
            const targetEl = this.ensureContainer();
            const origin =
              typeof window !== 'undefined' && window.location.origin.startsWith('http')
                ? window.location.origin
                : 'https://byazen.app';

            const initTimer = window.setTimeout(() => {
              this.readyPromise = null;
              reject(new Error('YT.Player onReady timeout'));
            }, 4500);

            const instance = new window.YT.Player(targetEl, {
              width: 1,
              height: 1,
              host: 'https://www.youtube.com',
              playerVars: {
                autoplay: 0,
                controls: 0,
                disablekb: 1,
                fs: 0,
                iv_load_policy: 3,
                modestbranding: 1,
                playsinline: 1,
                rel: 0,
                origin,
              },
              events: {
                onReady: (ev) => {
                  window.clearTimeout(initTimer);
                  this.player = ev.target;
                  this.applyAudioParams();
                  resolve(ev.target);
                },
                onStateChange: (ev) => {
                  if (ev.data === 1) {
                    const dur = this.getDuration();
                    if (dur > 0) this.callbacks?.onDurationChange(dur);
                    this.callbacks?.onPlaying?.();
                    this.startProgressLoop();
                    if (!this.desiredPlaying) {
                      try {
                        ev.target.pauseVideo();
                      } catch {
                        /* ignore */
                      }
                    }
                  } else if (ev.data === 0) {
                    this.stopProgressLoop();
                    this.callbacks?.onEnded();
                  } else if (ev.data === 2) {
                    this.emitProgressOnce();
                  }
                },
                onError: (ev) => {
                  this.stopProgressLoop();
                  this.callbacks?.onError(ev.data);
                },
              },
            });
            void instance;
          }),
      )
      .catch((err) => {
        // ВАЖНО: сбрасываем закэшированный промис ошибки, чтобы при недоступности www.youtube.com не залипал отказ!
        this.readyPromise = null;
        throw err;
      });

    return this.readyPromise;
  }

  private applyAudioParams() {
    if (!this.player) return;
    try {
      this.player.setVolume(Math.round(Math.max(0, Math.min(100, this.desiredVolume))));
      if (this.desiredMuted || this.desiredVolume <= 0) {
        this.player.mute();
      } else {
        this.player.unMute();
      }
      this.player.setPlaybackRate(this.desiredRate);
    } catch {
      /* ignore */
    }
  }

  private emitProgressOnce() {
    if (!this.player) return;
    try {
      const cur = Number(this.player.getCurrentTime?.() || 0);
      const dur = Number(this.player.getDuration?.() || 0);
      if (Number.isFinite(cur)) {
        this.callbacks?.onTimeUpdate(cur, Number.isFinite(dur) ? dur : 0);
      }
      if (Number.isFinite(dur) && dur > 0) {
        this.callbacks?.onDurationChange(dur);
      }
    } catch {
      /* ignore */
    }
  }

  private startProgressLoop() {
    if (this.timer !== null) return;
    this.timer = window.setInterval(() => {
      this.emitProgressOnce();
    }, 200);
  }

  private stopProgressLoop() {
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
  }

  async loadAndPlay(videoId: string, autoPlay: boolean, startSeconds = 0): Promise<void> {
    this.desiredPlaying = autoPlay;
    const p = await this.ensurePlayer();
    this.applyAudioParams();
    if (this.currentVideoId !== videoId) {
      this.currentVideoId = videoId;
      if (autoPlay) {
        p.loadVideoById(videoId, startSeconds);
      } else {
        p.cueVideoById(videoId, startSeconds);
      }
    } else if (autoPlay) {
      p.playVideo();
    } else {
      p.pauseVideo();
    }
    if (autoPlay) this.startProgressLoop();
  }

  play(): void {
    this.desiredPlaying = true;
    if (!this.player) return;
    try {
      this.player.playVideo();
      this.startProgressLoop();
    } catch {
      /* ignore */
    }
  }

  pause(): void {
    this.desiredPlaying = false;
    this.stopProgressLoop();
    if (!this.player) return;
    try {
      this.player.pauseVideo();
    } catch {
      /* ignore */
    }
  }

  stop(): void {
    this.desiredPlaying = false;
    this.currentVideoId = '';
    this.stopProgressLoop();
    if (!this.player) return;
    try {
      this.player.stopVideo();
    } catch {
      /* ignore */
    }
  }

  seekTo(seconds: number): void {
    if (!this.player) return;
    try {
      this.player.seekTo(Math.max(0, seconds), true);
      this.emitProgressOnce();
    } catch {
      /* ignore */
    }
  }

  setVolume(volume0to1: number, muted: boolean): void {
    this.desiredVolume = Math.round(Math.max(0, Math.min(1, volume0to1)) * 100);
    this.desiredMuted = muted;
    this.applyAudioParams();
  }

  setRate(rate: number): void {
    this.desiredRate = rate;
    if (!this.player) return;
    try {
      this.player.setPlaybackRate(rate);
    } catch {
      /* ignore */
    }
  }

  getCurrentTime(): number {
    try {
      return Number(this.player?.getCurrentTime?.() || 0);
    } catch {
      return 0;
    }
  }

  getDuration(): number {
    try {
      return Number(this.player?.getDuration?.() || 0);
    } catch {
      return 0;
    }
  }

  isActiveVideo(videoId: string): boolean {
    return Boolean(this.currentVideoId && this.currentVideoId === videoId);
  }
}

export const ytAudioEngine = new HiddenYouTubeAudioEngine();
