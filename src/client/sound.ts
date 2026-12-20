// Sound effects synthesized with the Web Audio API: no audio assets to download or license.
// All functions are safe to call at any time; they do nothing while sound is off, before the
// browser allows audio (first user gesture), or while sounds are suppressed after (re)connecting.

const SOUND_KEY = 'holdem.sound';

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let noise: AudioBuffer | null = null;
let enabled = readEnabled();
// Silence the burst of state that arrives on page load or reconnect.
let suppressedUntil = Number.POSITIVE_INFINITY;

/** Recorded sound files (served from public/sounds); the synthesized sound is the fallback. */
const SAMPLE_URLS = {
  fold: '/sounds/player-folds.mp3',
  allIn: '/sounds/all-in.mp3',
} as const;
type SampleName = keyof typeof SAMPLE_URLS;
/** Recordings are mixed a little hotter than the synthesized bus so they sit at a similar level. */
const SAMPLE_GAIN = 1.5;
const samples: Partial<Record<SampleName, { buffer: AudioBuffer; offset: number }>> = {};
let samplesRequested = false;

/** Where the audio really starts: MP3 files carry encoder padding and lead-in silence. */
function firstAudibleSecond(buffer: AudioBuffer): number {
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) {
    if (Math.abs(data[i]!) > 0.01) return Math.max(0, i / buffer.sampleRate - 0.005);
  }
  return 0;
}

function loadSamples(ac: AudioContext): void {
  if (samplesRequested) return;
  samplesRequested = true;
  for (const [name, url] of Object.entries(SAMPLE_URLS) as [SampleName, string][]) {
    fetch(url)
      .then((res) => {
        if (!res.ok) throw new Error(`${url}: ${res.status}`);
        return res.arrayBuffer();
      })
      .then((data) => ac.decodeAudioData(data))
      .then((buffer) => {
        samples[name] = { buffer, offset: firstAudibleSecond(buffer) };
      })
      .catch(() => {
        // Missing or undecodable file: keep using the synthesized sound.
      });
  }
}

/** Plays a recorded sound if it has loaded; returns false so the caller can synthesize instead. */
function playSample(ac: AudioContext, name: SampleName, at: number): boolean {
  const sample = samples[name];
  if (!sample || !master) return false;
  const src = ac.createBufferSource();
  src.buffer = sample.buffer;
  const gain = ac.createGain();
  gain.gain.value = SAMPLE_GAIN;
  src.connect(gain);
  gain.connect(master);
  src.start(at, sample.offset);
  return true;
}

function readEnabled(): boolean {
  try {
    return localStorage.getItem(SOUND_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function soundEnabled(): boolean {
  return enabled;
}

export function setSoundEnabled(on: boolean): void {
  enabled = on;
  try {
    localStorage.setItem(SOUND_KEY, on ? 'on' : 'off');
  } catch {
    // Storage unavailable; the in-memory setting still applies.
  }
  if (on) unlockAudio();
}

/** Mute event sounds until the next snapshot has been rendered (page load, reconnect). */
export function suppressSounds(): void {
  suppressedUntil = Number.POSITIVE_INFINITY;
}

/** Allow sounds again shortly after the latest snapshot has rendered. */
export function releaseSounds(afterMs = 400): void {
  const until = performance.now() + afterMs;
  suppressedUntil = until;
}

export function soundsActive(): boolean {
  return enabled && !soundsSuppressed();
}

/** True while a freshly loaded snapshot is being rendered (page load, reconnect). */
export function soundsSuppressed(): boolean {
  return performance.now() < suppressedUntil;
}

/** True once the browser has allowed audio (after a user gesture). */
export function audioReady(): boolean {
  return !!ctx && ctx.state === 'running';
}

/** Browsers only start audio after a user gesture; call from any click/key handler. */
export function unlockAudio(): void {
  if (!enabled) return;
  if (!ctx) {
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = 0.55;
    master.connect(ctx.destination);
    noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const data = noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }
  loadSamples(ctx);
  if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
}

function ready(name: string): AudioContext | null {
  if (!soundsActive() || !ctx || !master || ctx.state !== 'running') return null;
  // Opt-in hook for automated checks: a page that defines window.__sfxLog records each sound played.
  (window as unknown as { __sfxLog?: string[] }).__sfxLog?.push(name);
  return ctx;
}

/** Exponential attack/decay envelope on a fresh gain node feeding the master bus. */
function envelope(ac: AudioContext, at: number, peak: number, attack: number, decay: number): GainNode {
  const g = ac.createGain();
  g.gain.setValueAtTime(0.0001, at);
  g.gain.exponentialRampToValueAtTime(peak, at + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, at + attack + decay);
  g.connect(master!);
  return g;
}

function tone(ac: AudioContext, at: number, freq: number, peak: number, decay: number, type: OscillatorType = 'sine', attack = 0.004, endFreq?: number) {
  const osc = ac.createOscillator();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, at);
  if (endFreq) osc.frequency.exponentialRampToValueAtTime(endFreq, at + attack + decay);
  osc.connect(envelope(ac, at, peak, attack, decay));
  osc.start(at);
  osc.stop(at + attack + decay + 0.05);
}

function burst(ac: AudioContext, at: number, opts: { type: BiquadFilterType; freq: number; endFreq?: number; q?: number; peak: number; attack: number; decay: number }) {
  const src = ac.createBufferSource();
  src.buffer = noise;
  src.playbackRate.value = 0.8 + Math.random() * 0.4;
  const filter = ac.createBiquadFilter();
  filter.type = opts.type;
  filter.Q.value = opts.q ?? 1;
  filter.frequency.setValueAtTime(opts.freq, at);
  if (opts.endFreq) filter.frequency.exponentialRampToValueAtTime(opts.endFreq, at + opts.attack + opts.decay);
  src.connect(filter);
  filter.connect(envelope(ac, at, opts.peak, opts.attack, opts.decay));
  src.start(at, Math.random() * 0.5);
  src.stop(at + opts.attack + opts.decay + 0.05);
}

/** One metallic coin/chip clink: two inharmonic partials plus a tiny click. */
function clink(ac: AudioContext, at: number, loudness = 1) {
  const f = 2600 + Math.random() * 1800;
  tone(ac, at, f, 0.16 * loudness, 0.09 + Math.random() * 0.08, 'sine', 0.002);
  tone(ac, at, f * 2.76, 0.05 * loudness, 0.05, 'sine', 0.002);
  burst(ac, at, { type: 'highpass', freq: 5000, peak: 0.08 * loudness, attack: 0.001, decay: 0.02 });
}

const t = (ac: AudioContext, delayMs = 0) => ac.currentTime + delayMs / 1000;

// Formant targets (F1, F2, F3 in Hz) for the vowel glide in "yeah": y -> eh -> ah.
const YEAH_FORMANTS = [
  { at: 0, f: [280, 2250, 2900] },
  { at: 0.12, f: [580, 1800, 2600] },
  { at: 0.45, f: [760, 1300, 2500] },
];

/**
 * A crowd of ~10 voices shouting "Yeah!" at low volume: sawtooth "vocal cords" with
 * vibrato, shaped by three moving formant filters, plus a little breath.
 */
function crowdYeah(ac: AudioContext, start: number) {
  const voices = 10;
  for (let v = 0; v < voices; v++) {
    const at = start + Math.random() * 0.18;
    const length = 0.8 + Math.random() * 0.45;
    // A mix of lower and higher voices; each shout rises then falls.
    const pitch = v % 2 ? 150 + Math.random() * 60 : 240 + Math.random() * 90;

    const voice = ac.createGain();
    voice.gain.setValueAtTime(0.0001, at);
    voice.gain.exponentialRampToValueAtTime(0.055, at + 0.07);
    voice.gain.setValueAtTime(0.055, at + length * 0.55);
    voice.gain.exponentialRampToValueAtTime(0.0001, at + length);
    const tone = ac.createBiquadFilter();
    tone.type = 'lowpass';
    tone.frequency.value = 3800;
    voice.connect(tone);
    tone.connect(master!);

    const formants = [1, 0.5, 0.22].map((level, i) => {
      const filter = ac.createBiquadFilter();
      filter.type = 'bandpass';
      filter.Q.value = 6 + i * 2;
      for (const target of YEAH_FORMANTS) {
        filter.frequency.linearRampToValueAtTime(target.f[i] * (0.94 + Math.random() * 0.12), at + target.at * (length / 0.9));
      }
      const gain = ac.createGain();
      gain.gain.value = level;
      filter.connect(gain);
      gain.connect(voice);
      return filter;
    });

    const cords = ac.createOscillator();
    cords.type = 'sawtooth';
    cords.frequency.setValueAtTime(pitch * 0.9, at);
    cords.frequency.linearRampToValueAtTime(pitch * 1.12, at + length * 0.3);
    cords.frequency.linearRampToValueAtTime(pitch * 0.8, at + length);
    const vibrato = ac.createOscillator();
    vibrato.frequency.value = 5 + Math.random() * 2;
    const depth = ac.createGain();
    depth.gain.value = pitch * 0.025;
    vibrato.connect(depth);
    depth.connect(cords.frequency);

    const breath = ac.createBufferSource();
    breath.buffer = noise;
    const breathLevel = ac.createGain();
    breathLevel.gain.value = 0.25;
    breath.connect(breathLevel);

    for (const filter of formants) {
      cords.connect(filter);
      breathLevel.connect(filter);
    }
    for (const node of [cords, vibrato, breath]) {
      node.start(at, node === breath ? Math.random() * 0.5 : undefined);
      node.stop(at + length + 0.05);
    }
  }
}

export const sfx = {
  /** A card sliding across the felt. */
  deal(delayMs = 0) {
    const ac = ready('deal');
    if (!ac) return;
    burst(ac, t(ac, delayMs), { type: 'bandpass', freq: 2800, endFreq: 1100, q: 0.9, peak: 0.22, attack: 0.01, decay: 0.16 });
  },

  /** A card being turned over. */
  flip(delayMs = 0) {
    const ac = ready('flip');
    if (!ac) return;
    const at = t(ac, delayMs);
    burst(ac, at, { type: 'highpass', freq: 2500, peak: 0.25, attack: 0.002, decay: 0.045 });
    tone(ac, at, 1700, 0.05, 0.03, 'triangle', 0.001);
  },

  /** Coins dropping into the pot; more chips for bigger bets (in big blinds). */
  chips(bigBlinds: number, delayMs = 0) {
    const ac = ready('chips');
    if (!ac) return;
    const count = Math.max(1, Math.min(8, Math.round(1 + Math.log2(Math.max(1, bigBlinds)))));
    let at = t(ac, delayMs);
    let gap = 0.07;
    for (let i = 0; i < count; i++) {
      clink(ac, at, 1 - i * 0.06);
      at += gap * (0.7 + Math.random() * 0.6);
      gap *= 0.85; // like coins settling
    }
  },

  /** A whole stack pushed in: the all-in.mp3 recording, or a synthesized push until it loads. */
  allIn(delayMs = 0) {
    const ac = ready('allIn');
    if (!ac) return;
    const at = t(ac, delayMs);
    if (playSample(ac, 'allIn', at)) return;
    tone(ac, at, 110, 0.35, 0.35, 'sine', 0.005, 55);
    for (let i = 0; i < 14; i++) clink(ac, at + 0.03 + i * 0.035 + Math.random() * 0.03, 1 - i * 0.04);
  },

  /**
   * One loud knock on a wooden door: knuckle crack, then the door's resonances. Most of the
   * energy is kept above ~200 Hz so it is clearly audible on laptop and phone speakers.
   */
  check(delayMs = 0) {
    const ac = ready('check');
    if (!ac) return;
    const at = t(ac, delayMs);
    // Knuckle hitting the wood.
    burst(ac, at, { type: 'bandpass', freq: 2600, q: 0.7, peak: 0.55, attack: 0.001, decay: 0.012 });
    burst(ac, at, { type: 'lowpass', freq: 1600, peak: 0.45, attack: 0.001, decay: 0.045 });
    // The door panel ringing: a few damped wooden modes.
    tone(ac, at, 230, 0.55, 0.15, 'sine', 0.001, 190);
    tone(ac, at, 455, 0.55, 0.1, 'sine', 0.001, 420);
    tone(ac, at, 760, 0.4, 0.07, 'sine', 0.001);
    tone(ac, at, 1180, 0.22, 0.045, 'sine', 0.001);
    // A little low thump for bigger speakers.
    tone(ac, at, 110, 0.3, 0.12, 'sine', 0.002, 70);
  },

  /** A player folds: the player-folds.mp3 recording, or a synthesized muck swish until it loads. */
  fold(delayMs = 0) {
    const ac = ready('fold');
    if (!ac) return;
    const at = t(ac, delayMs);
    if (playSample(ac, 'fold', at)) return;
    burst(ac, at, { type: 'bandpass', freq: 1400, endFreq: 500, q: 0.7, peak: 0.13, attack: 0.02, decay: 0.24 });
  },

  /** A quick riffle shuffle before the deal. */
  shuffle(delayMs = 0) {
    const ac = ready('shuffle');
    if (!ac) return;
    const start = t(ac, delayMs);
    for (let i = 0; i < 22; i++) {
      burst(ac, start + i * 0.022 + Math.random() * 0.01, { type: 'bandpass', freq: 3200, q: 1.2, peak: 0.12, attack: 0.001, decay: 0.018 });
    }
  },

  /** The "your turn" ding. */
  turn(delayMs = 0) {
    const ac = ready('turn');
    if (!ac) return;
    const at = t(ac, delayMs);
    tone(ac, at, 1318.5, 0.22, 1.1, 'sine', 0.004);
    tone(ac, at, 2637, 0.05, 0.6, 'sine', 0.004);
  },

  /** Chips swept to the winner. */
  win(delayMs = 0) {
    const ac = ready('win');
    if (!ac) return;
    const at = t(ac, delayMs);
    burst(ac, at, { type: 'bandpass', freq: 1800, endFreq: 900, q: 0.6, peak: 0.12, attack: 0.05, decay: 0.35 });
    for (let i = 0; i < 10; i++) clink(ac, at + 0.1 + i * 0.05 + Math.random() * 0.03, 0.8);
  },

  /** Loud applause plus a quieter crowd shouting "Yeah!" for the winner banner. */
  cheer(delayMs = 0) {
    const ac = ready('cheer');
    if (!ac) return;
    const start = t(ac, delayMs);
    const duration = 1.8;
    for (let person = 0; person < 8; person++) {
      // Each clapper has their own tempo; claps thin out towards the end.
      const interval = 0.12 + Math.random() * 0.08;
      for (let at = start + Math.random() * 0.1; at < start + duration; at += interval * (0.85 + Math.random() * 0.3)) {
        const fade = 1 - (at - start) / duration;
        burst(ac, at, {
          type: 'bandpass',
          freq: 900 + Math.random() * 1400,
          q: 1.4,
          peak: 0.45 + 0.6 * fade * Math.random(),
          attack: 0.001,
          decay: 0.03 + Math.random() * 0.04,
        });
      }
    }
    crowdYeah(ac, start + 0.05);
  },

  /** Just the crowd shouting "Yeah!" (also part of cheer). */
  crowd(delayMs = 0) {
    const ac = ready('crowd');
    if (!ac) return;
    crowdYeah(ac, t(ac, delayMs));
  },

  /** A new player sat down. */
  join() {
    const ac = ready('join');
    if (!ac) return;
    tone(ac, t(ac), 620, 0.14, 0.12, 'sine', 0.004, 930);
  },

  paused() {
    const ac = ready('paused');
    if (!ac) return;
    tone(ac, t(ac), 784, 0.12, 0.25, 'triangle');
    tone(ac, t(ac, 180), 587.3, 0.12, 0.4, 'triangle');
  },

  resumed() {
    const ac = ready('resumed');
    if (!ac) return;
    tone(ac, t(ac), 587.3, 0.12, 0.2, 'triangle');
    tone(ac, t(ac, 150), 784, 0.12, 0.35, 'triangle');
  },

  /** An action was rejected. */
  error() {
    const ac = ready('error');
    if (!ac) return;
    const osc = ac.createOscillator();
    osc.type = 'square';
    osc.frequency.value = 150;
    const filter = ac.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 900;
    osc.connect(filter);
    const at = t(ac);
    filter.connect(envelope(ac, at, 0.08, 0.005, 0.18));
    osc.start(at);
    osc.stop(at + 0.25);
  },

  /** The session is over. */
  sessionEnd(delayMs = 0) {
    const ac = ready('sessionEnd');
    if (!ac) return;
    [1046.5, 783.99, 659.25, 523.25].forEach((f, i) => tone(ac, t(ac, delayMs + i * 140), f, 0.12, 0.6, 'sine', 0.005));
  },
};
