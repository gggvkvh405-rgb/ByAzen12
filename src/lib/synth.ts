// Процедурный генератор музыкальных WAV-треков в памяти браузера.
// Работает на 100% офлайн, внутри ByAzen.exe / file:// и без внешних серверов.

export interface SynthPreset {
  id: string;
  seconds: number;
  bpm: number;
  rootHz: number;
  progression: number[][]; // полутона относительно rootHz
  melody: number[];        // полутона относительно rootHz + октава
  subLevel: number;
  padLevel: number;
  leadLevel: number;
  pulseRate: number;
  warmth: number;
}

export const SYNTH_PRESETS: Record<string, SynthPreset> = {
  'azen-01': {
    id: 'azen-01',
    seconds: 48,
    bpm: 72,
    rootHz: 110, // A2
    progression: [
      [0, 3, 7, 10],
      [-4, 0, 3, 7],
      [-2, 2, 5, 9],
      [-5, -1, 2, 7],
    ],
    melody: [12, 15, 19, 17, 15, 12, 10, 12, 15, 22, 19, 15, 14, 15, 12, 7],
    subLevel: 0.34,
    padLevel: 0.34,
    leadLevel: 0.20,
    pulseRate: 1,
    warmth: 0.7,
  },
  'azen-02': {
    id: 'azen-02',
    seconds: 52,
    bpm: 84,
    rootHz: 98, // G2
    progression: [
      [0, 3, 7, 12],
      [5, 8, 12, 15],
      [3, 7, 10, 14],
      [-2, 2, 5, 10],
    ],
    melody: [12, 14, 15, 19, 15, 14, 10, 12, 15, 19, 22, 19, 17, 15, 14, 12],
    subLevel: 0.40,
    padLevel: 0.30,
    leadLevel: 0.22,
    pulseRate: 2,
    warmth: 0.55,
  },
  'azen-03': {
    id: 'azen-03',
    seconds: 45,
    bpm: 68,
    rootHz: 130.81, // C3
    progression: [
      [0, 3, 7, 11],
      [-3, 0, 4, 7],
      [-7, -3, 0, 5],
      [-5, -2, 2, 7],
    ],
    melody: [12, 19, 15, 12, 11, 12, 15, 7, 8, 12, 15, 19, 17, 15, 14, 12],
    subLevel: 0.28,
    padLevel: 0.36,
    leadLevel: 0.26,
    pulseRate: 2,
    warmth: 0.8,
  },
  'azen-04': {
    id: 'azen-04',
    seconds: 50,
    bpm: 90,
    rootHz: 82.41, // E2
    progression: [
      [0, 3, 7, 10],
      [3, 7, 10, 14],
      [-2, 2, 5, 9],
      [-4, 0, 3, 7],
    ],
    melody: [12, 15, 14, 10, 12, 7, 10, 12, 15, 18, 15, 12, 10, 7, 5, 7],
    subLevel: 0.44,
    padLevel: 0.28,
    leadLevel: 0.20,
    pulseRate: 2,
    warmth: 0.5,
  },
  'azen-05': {
    id: 'azen-05',
    seconds: 44,
    bpm: 64,
    rootHz: 116.54, // Bb2
    progression: [
      [0, 4, 7, 11],
      [-3, 0, 4, 9],
      [-5, -1, 2, 7],
      [-7, -3, 0, 4],
    ],
    melody: [12, 16, 19, 23, 19, 16, 14, 12, 11, 14, 16, 19, 16, 12, 9, 7],
    subLevel: 0.30,
    padLevel: 0.38,
    leadLevel: 0.18,
    pulseRate: 1,
    warmth: 0.85,
  },
  'azen-06': {
    id: 'azen-06',
    seconds: 48,
    bpm: 104,
    rootHz: 73.42, // D2
    progression: [
      [0, 3, 7],
      [1, 5, 8],
      [-2, 1, 5],
      [0, 3, 6],
    ],
    melody: [12, 12, 15, 12, 13, 12, 10, 12, 15, 18, 15, 13, 12, 10, 7, 6],
    subLevel: 0.46,
    padLevel: 0.25,
    leadLevel: 0.23,
    pulseRate: 4,
    warmth: 0.4,
  },
  'azen-07': {
    id: 'azen-07',
    seconds: 46,
    bpm: 76,
    rootHz: 146.83, // D3
    progression: [
      [0, 3, 7, 10],
      [-2, 2, 5, 9],
      [-5, -2, 2, 5],
      [-4, 0, 3, 7],
    ],
    melody: [12, 15, 19, 22, 19, 15, 14, 10, 12, 17, 15, 12, 10, 9, 7, 12],
    subLevel: 0.26,
    padLevel: 0.34,
    leadLevel: 0.28,
    pulseRate: 2,
    warmth: 0.78,
  },
  'azen-08': {
    id: 'azen-08',
    seconds: 54,
    bpm: 70,
    rootHz: 87.31, // F2
    progression: [
      [0, 3, 7, 12],
      [-4, 0, 3, 8],
      [-2, 1, 5, 10],
      [-5, -1, 2, 7],
    ],
    melody: [12, 15, 20, 19, 15, 12, 8, 12, 13, 17, 15, 12, 10, 8, 7, 12],
    subLevel: 0.36,
    padLevel: 0.36,
    leadLevel: 0.22,
    pulseRate: 1,
    warmth: 0.75,
  },
};

const blobCache = new Map<string, string>();

function semiToHz(rootHz: number, semitones: number): number {
  return rootHz * Math.pow(2, semitones / 12);
}

function softClip(x: number): number {
  if (x > 1.5) return 0.92;
  if (x < -1.5) return -0.92;
  return x - (x * x * x) / 6.75;
}

export function getOfflineTrackUrl(presetId: string): string {
  const cached = blobCache.get(presetId);
  if (cached) return cached;

  const preset = SYNTH_PRESETS[presetId] || SYNTH_PRESETS['azen-01'];
  const sampleRate = 16000;
  const channels = 2;
  const totalSamples = Math.floor(preset.seconds * sampleRate);
  const dataBytes = totalSamples * channels * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels * 2, true);
  view.setUint16(32, channels * 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataBytes, true);

  const beatSec = 60 / preset.bpm;
  const barSec = beatSec * 4;
  const stepSec = beatSec / 2;
  const twoPi = Math.PI * 2;
  const chordHz = preset.progression.map((chord) =>
    chord.map((semi) => semiToHz(preset.rootHz * 2, semi)),
  );
  const subHz = preset.progression.map((chord) => semiToHz(preset.rootHz, chord[0]));
  const melodyHz = preset.melody.map((semi) => semiToHz(preset.rootHz * 2, semi));

  // Небольшой стерео-буфер задержки (echo ~270 мс) для объёмного звучания
  const delaySamples = Math.floor(sampleRate * 0.27);
  const delayL = new Float32Array(delaySamples);
  const delayR = new Float32Array(delaySamples);
  let delayIdx = 0;
  let lpL = 0;
  let lpR = 0;

  let offset = 44;
  for (let i = 0; i < totalSamples; i++) {
    const t = i / sampleRate;

    // Плавный вход и выход трека
    const fadeIn = Math.min(1, t / 1.8);
    const fadeOut = Math.min(1, (preset.seconds - t) / 2.4);
    const masterEnv = fadeIn * fadeOut;

    const barIndex = Math.floor(t / barSec) % chordHz.length;
    const barPos = (t % barSec) / barSec;
    const chord = chordHz[barIndex];
    const chordEnv = Math.sin(Math.min(1, barPos * 6) * (Math.PI / 2)) * (1 - 0.15 * barPos);

    // Тёплый многоголосный пэд со стерео-расстройкой
    let padL = 0;
    let padR = 0;
    for (let c = 0; c < chord.length; c++) {
      const f = chord[c];
      const detune = (c % 2 === 0 ? 1 : -1) * 0.0028;
      const s1 = Math.sin(twoPi * f * (1 - detune) * t);
      const s2 = Math.sin(twoPi * f * (1 + detune) * t);
      const fifth = 0.28 * Math.sin(twoPi * f * 2 * t);
      padL += s1 + fifth;
      padR += s2 + fifth;
    }
    padL = (padL / chord.length) * chordEnv * preset.padLevel;
    padR = (padR / chord.length) * chordEnv * preset.padLevel;

    // Глубокий бас + мягкий ритмический пульс
    const subFreq = subHz[barIndex];
    const pulsePos = (t / (beatSec / Math.max(1, preset.pulseRate / 2))) % 1;
    const pulseEnv = 0.45 + 0.55 * Math.exp(-pulsePos * 3.8);
    const sub =
      (Math.sin(twoPi * subFreq * t) + 0.35 * Math.sin(twoPi * subFreq * 2 * t)) *
      0.74 *
      pulseEnv *
      preset.subLevel;

    // Мягкая бочка (kick) на долях для живого грува
    const beatPos = (t % beatSec) / beatSec;
    let kick = 0;
    if (preset.pulseRate >= 2 && beatPos < 0.22) {
      const kt = beatPos * beatSec;
      const kFreq = 46 + 95 * Math.exp(-kt * 28);
      kick = Math.sin(twoPi * kFreq * kt) * Math.exp(-kt * 14) * 0.28;
    }

    // Мелодия / арпеджио (электропианино / колокольчик)
    const stepIndex = Math.floor(t / stepSec);
    const stepTime = t - stepIndex * stepSec;
    const leadFreq = melodyHz[stepIndex % melodyHz.length];
    const noteEnv = Math.min(1, stepTime / 0.012) * Math.exp(-stepTime * (2.6 + (1 - preset.warmth) * 2));
    const fmMod = Math.sin(twoPi * leadFreq * 2 * t) * 0.65 * Math.exp(-stepTime * 7);
    const lead = Math.sin(twoPi * leadFreq * t + fmMod) * noteEnv * preset.leadLevel;
    const pan = 0.5 + 0.32 * Math.sin(stepIndex * 0.9);

    const wetL = delayL[delayIdx];
    const wetR = delayR[delayIdx];

    let mixL = padL + sub + kick + lead * pan + wetL * 0.32;
    let mixR = padR + sub + kick + lead * (1 - pan) + wetR * 0.32;

    delayL[delayIdx] = lead * (1 - pan) + padR * 0.25 + wetR * 0.28;
    delayR[delayIdx] = lead * pan + padL * 0.25 + wetL * 0.28;
    delayIdx = (delayIdx + 1) % delaySamples;

    // Мягкий low-pass фильтр для тёплого аналогового тембра
    const alpha = 0.38 + (1 - preset.warmth) * 0.42;
    lpL += alpha * (mixL - lpL);
    lpR += alpha * (mixR - lpR);

    const outL = Math.max(-1, Math.min(1, softClip(lpL * 1.35) * masterEnv));
    const outR = Math.max(-1, Math.min(1, softClip(lpR * 1.35) * masterEnv));

    view.setInt16(offset, Math.round(outL * 32760), true);
    view.setInt16(offset + 2, Math.round(outR * 32760), true);
    offset += 4;
  }

  const url = URL.createObjectURL(new Blob([buffer], { type: 'audio/wav' }));
  blobCache.set(presetId, url);
  return url;
}
