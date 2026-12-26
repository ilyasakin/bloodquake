/**
 * BloodQuake WebAudio Engine (`web/quake-audio.js`)
 * Pure ES module, zero dependencies — works in both Browser (WebAudio) and Node.js (parsing/tests).
 *
 * Features:
 *  1. Direct Quake 1 `PACK` (.pak) archive reader extracting all `sound/*.wav` lumps.
 *  2. Pure-JS RIFF/WAVE PCM decoder (8-bit unsigned & 16-bit signed, mono/stereo, 11025/22050/44100 Hz)
 *     so authentic Quake 1 11kHz 8-bit WAVs decode reliably in every browser & Node.js.
 *  3. Spatial stereo panning (`StereoPannerNode`) + volume scaling per SFX event.
 *  4. Procedural Quake-style WebAudio synth SFX fallback for every sound ID when running in demo mode
 *     without a `.pak` file, plus a subtle dark industrial gothic ambient drone.
 */

export const SFX_ID = Object.freeze({
  AXE_SWING: 1,
  SHOTGUN: 2,
  SUPER_SHOTGUN: 3,
  NAILGUN: 4,
  ROCKET_FIRE: 5,
  ROCKET_EXPLODE: 6,
  JUMP: 7,
  LAND: 8,
  PLAYER_PAIN: 9,
  PLAYER_DEATH: 10,
  HEALTH_PICKUP: 11,
  ARMOR_PICKUP: 12,
  WEAPON_PICKUP: 13,
  DOOR_CLOSE: 14,
  DOOR_MOVE: 15,
  PLAT_MOVE: 16,
  BUTTON: 17,
  TELEPORT: 18,
  SOLDIER_SIGHT: 19,
  SOLDIER_ATTACK: 20,
  SOLDIER_PAIN: 21,
  SOLDIER_DEATH: 22,
  DOG_SIGHT: 23,
  OGRE_SIGHT: 24,
  KNIGHT_SIGHT: 25,
  ZOMBIE_IDLE: 26,
  DEMON_SIGHT: 27,
  WATER_ENTER: 28,
  LAVA_BURN: 29,
});

/** Canonical pak0.pak WAV lookup paths (with fallbacks) matching core/src/game.blood SFX IDs 1..29. */
export const SFX_PATHS = Object.freeze({
  1: ['weapons/ax1.wav', 'player/axhit2.wav'],
  2: ['weapons/guncock.wav'],
  3: ['weapons/shotgn2.wav', 'weapons/guncock.wav'],
  4: ['weapons/rocket1i.wav', 'weapons/spike2.wav'],
  5: ['weapons/sgun1.wav', 'weapons/guncock.wav'],
  6: ['weapons/r_exp3.wav'],
  7: ['player/plyrjmp8.wav'],
  8: ['player/land.wav', 'player/land2.wav'],
  9: ['player/pain1.wav', 'player/pain2.wav', 'player/pain3.wav'],
  10: ['player/death1.wav', 'player/death2.wav'],
  11: ['items/health1.wav', 'items/r_item1.wav', 'items/r_item2.wav'],
  12: ['items/armor1.wav'],
  13: ['weapons/pkup.wav', 'weapons/lock4.wav'],
  14: ['doors/drclos4.wav', 'doors/ddoor2.wav', 'doors/meduse.wav'],
  15: ['doors/doormv1.wav', 'doors/ddoor1.wav', 'doors/medtry.wav'],
  16: ['plats/plat1.wav', 'plats/medplat1.wav'],
  17: ['buttons/airbut1.wav', 'buttons/switch04.wav', 'buttons/switch21.wav'],
  18: ['misc/r_tele1.wav', 'misc/r_tele2.wav', 'misc/r_tele3.wav'],
  19: ['soldier/sight1.wav'],
  20: ['soldier/sattck1.wav', 'weapons/guncock.wav'],
  21: ['soldier/pain1.wav', 'soldier/pain2.wav'],
  22: ['soldier/death1.wav'],
  23: ['dog/dsight.wav', 'dog/dattack1.wav'],
  24: ['ogre/ogwake.wav', 'ogre/ogidle.wav'],
  25: ['knight/ksight.wav', 'knight/kdeath.wav'],
  26: ['zombie/z_idle.wav', 'zombie/z_pain.wav'],
  27: ['demon/sight2.wav', 'demon/dland2.wav'],
  28: ['player/inh2o.wav', 'misc/h2ohit1.wav', 'player/h2ojump.wav'],
  29: ['player/lburn1.wav', 'player/lburn2.wav', 'player/pain1.wav'],
});

function readU16LE(bytes, off) {
  return bytes[off] | (bytes[off + 1] << 8);
}

function readU32LE(bytes, off) {
  return (bytes[off] | (bytes[off + 1] << 8) | (bytes[off + 2] << 16) | (bytes[off + 3] << 24)) >>> 0;
}

function readAscii(bytes, off, len) {
  let out = '';
  for (let i = 0; i < len && off + i < bytes.length; i++) {
    const c = bytes[off + i];
    if (c === 0) break;
    out += String.fromCharCode(c);
  }
  return out;
}

/**
 * Parses a Quake 1 `PACK` archive and extracts all `sound/*.wav` entries.
 * Keys in the returned `Map` are lowercase paths relative to `sound/` (e.g. `weapons/guncock.wav`).
 */
export function parsePakAudioLumps(pakBytes) {
  const wavs = new Map();
  if (!pakBytes || pakBytes.length < 12) {
    return { wavs, entryCount: 0 };
  }
  const magic = readAscii(pakBytes, 0, 4);
  if (magic !== 'PACK') {
    return { wavs, entryCount: 0 };
  }
  const dirOff = readU32LE(pakBytes, 4);
  const dirLen = readU32LE(pakBytes, 8);
  if (dirOff + dirLen > pakBytes.length || dirLen % 64 !== 0) {
    return { wavs, entryCount: 0 };
  }
  const entryCount = dirLen / 64;
  for (let i = 0; i < entryCount; i++) {
    const entry = dirOff + i * 64;
    const rawName = readAscii(pakBytes, entry, 56).replace(/\\/g, '/').toLowerCase();
    const fpos = readU32LE(pakBytes, entry + 56);
    const size = readU32LE(pakBytes, entry + 60);
    if (size < 44 || fpos + size > pakBytes.length) continue;
    if (rawName.startsWith('sound/') && rawName.endsWith('.wav')) {
      const rel = rawName.slice(6);
      wavs.set(rel, pakBytes.subarray(fpos, fpos + size));
    }
  }
  return { wavs, entryCount };
}

/**
 * Pure-JS RIFF/WAVE PCM decoder supporting 8-bit unsigned and 16-bit signed PCM (mono/stereo).
 * Returns `{ sampleRate, channels, frames, data: Float32Array[] }` or `null` if unsupported.
 */
export function decodeWavPcm(wavBytes) {
  if (!wavBytes || wavBytes.length < 44) return null;
  if (readAscii(wavBytes, 0, 4) !== 'RIFF' || readAscii(wavBytes, 8, 4) !== 'WAVE') {
    return null;
  }

  let audioFormat = 0;
  let channels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataOff = -1;
  let dataLen = 0;

  let off = 12;
  while (off + 8 <= wavBytes.length) {
    const id = readAscii(wavBytes, off, 4);
    const chunkSize = readU32LE(wavBytes, off + 4);
    const payload = off + 8;
    if (id === 'fmt ' && chunkSize >= 16 && payload + 16 <= wavBytes.length) {
      audioFormat = readU16LE(wavBytes, payload);
      channels = readU16LE(wavBytes, payload + 2);
      sampleRate = readU32LE(wavBytes, payload + 4);
      bitsPerSample = readU16LE(wavBytes, payload + 14);
    } else if (id === 'data') {
      dataOff = payload;
      dataLen = Math.min(chunkSize, Math.max(0, wavBytes.length - payload));
      break;
    }
    off = payload + chunkSize + (chunkSize & 1);
  }

  if (audioFormat !== 1 || channels < 1 || channels > 2) return null;
  if (sampleRate < 4000 || sampleRate > 96000) return null;
  if (bitsPerSample !== 8 && bitsPerSample !== 16) return null;
  if (dataOff < 0 || dataLen === 0) return null;

  const bytesPerSample = bitsPerSample >> 3;
  const frameSize = bytesPerSample * channels;
  const frames = Math.floor(dataLen / frameSize);
  if (frames <= 0) return null;

  const chData = [];
  for (let c = 0; c < channels; c++) {
    chData.push(new Float32Array(frames));
  }

  if (bitsPerSample === 8) {
    let p = dataOff;
    for (let i = 0; i < frames; i++) {
      for (let c = 0; c < channels; c++) {
        chData[c][i] = (wavBytes[p++] - 128) / 128;
      }
    }
  } else {
    let p = dataOff;
    for (let i = 0; i < frames; i++) {
      for (let c = 0; c < channels; c++) {
        let s = wavBytes[p] | (wavBytes[p + 1] << 8);
        if (s & 0x8000) s -= 0x10000;
        chData[c][i] = s / 32768;
        p += 2;
      }
    }
  }

  return { sampleRate, channels, frames, data: chData };
}

export class QuakeAudio {
  constructor(options = {}) {
    this.onStateChange = options.onStateChange || null;
    this.ctx = null;
    this.masterGain = null;
    this.sfxGain = null;
    this.ambientGain = null;
    this.noiseBuffer = null;

    this.sfxMuted = false;
    this.ambientMuted = false;
    this.rawWavs = new Map();
    this.decodedBuffers = new Map();
    this.lastPlayedMs = new Map();

    this._ambientStarted = false;
    this._ambientNodes = [];
    this._ambientTimer = null;
  }

  _ensureContext() {
    if (this.ctx) return this.ctx;
    const AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AudioCtx) return null;
    this.ctx = new AudioCtx();
    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = 0.85;
    this.masterGain.connect(this.ctx.destination);

    this.sfxGain = this.ctx.createGain();
    this.sfxGain.gain.value = this.sfxMuted ? 0 : 0.9;
    this.sfxGain.connect(this.masterGain);

    this.ambientGain = this.ctx.createGain();
    this.ambientGain.gain.value = this.ambientMuted ? 0 : 0.22;
    this.ambientGain.connect(this.masterGain);

    // Pre-build 2s white noise buffer for procedural explosions/shotguns/water
    const sr = this.ctx.sampleRate;
    const buf = this.ctx.createBuffer(1, sr * 2, sr);
    const ch = buf.getChannelData(0);
    let seed = 0x1337beef;
    for (let i = 0; i < ch.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      ch[i] = (seed / 0x80000000) - 1;
    }
    this.noiseBuffer = buf;

    this.ctx.addEventListener?.('statechange', () => {
      if (this.ctx?.state === 'running') this._startAmbient();
      this.onStateChange?.();
    });
    return this.ctx;
  }

  isUnlocked() {
    return Boolean(this.ctx && this.ctx.state === 'running');
  }

  unlock() {
    const ctx = this._ensureContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      ctx.resume().then(() => {
        this._startAmbient();
        this.onStateChange?.();
      }).catch(() => {});
    } else if (ctx.state === 'running') {
      this._startAmbient();
    }
    this.onStateChange?.();
  }

  loadPak(pakBytes) {
    this.decodedBuffers.clear();
    if (!pakBytes || pakBytes.length === 0) {
      this.rawWavs = new Map();
      return { wavCount: 0 };
    }
    const { wavs } = parsePakAudioLumps(pakBytes);
    this.rawWavs = wavs;
    return { wavCount: wavs.size };
  }

  getStats() {
    return {
      wavLumps: this.rawWavs.size,
      sfxMuted: this.sfxMuted,
      ambientMuted: this.ambientMuted,
      unlocked: this.isUnlocked(),
    };
  }

  toggleSfxMute() {
    this.sfxMuted = !this.sfxMuted;
    if (this.sfxGain && this.ctx) {
      this.sfxGain.gain.setTargetAtTime(this.sfxMuted ? 0 : 0.9, this.ctx.currentTime, 0.015);
    }
    this.onStateChange?.();
    return this.sfxMuted;
  }

  toggleAmbientMute() {
    this.ambientMuted = !this.ambientMuted;
    if (this.ambientGain && this.ctx) {
      this.ambientGain.gain.setTargetAtTime(this.ambientMuted ? 0 : 0.22, this.ctx.currentTime, 0.08);
    }
    this.onStateChange?.();
    return this.ambientMuted;
  }

  _getPakBuffer(id) {
    if (!this.ctx || this.rawWavs.size === 0) return null;
    if (this.decodedBuffers.has(id)) return this.decodedBuffers.get(id);

    const candidates = SFX_PATHS[id];
    if (!candidates) return null;
    for (const path of candidates) {
      const bytes = this.rawWavs.get(path);
      if (!bytes) continue;
      const pcm = decodeWavPcm(bytes);
      if (!pcm) continue;
      const ab = this.ctx.createBuffer(pcm.channels, pcm.frames, pcm.sampleRate);
      for (let c = 0; c < pcm.channels; c++) {
        ab.copyToChannel(pcm.data[c], c);
      }
      this.decodedBuffers.set(id, ab);
      return ab;
    }
    this.decodedBuffers.set(id, null);
    return null;
  }

  /**
   * Plays a Quake SFX event (`id`: 1..29, `vol`: 0..255, `pan`: -127..127).
   */
  playSfx(id, vol = 255, pan = 0) {
    if (this.sfxMuted || !id) return;
    const ctx = this._ensureContext();
    if (!ctx || ctx.state !== 'running') return;

    const nowMs = performance.now();
    const prevMs = this.lastPlayedMs.get(id) || 0;
    if (nowMs - prevMs < 28) return;
    this.lastPlayedMs.set(id, nowMs);

    const gainVal = Math.max(0.02, Math.min(1, (vol & 0xff) / 255));
    const panVal = Math.max(-1, Math.min(1, pan / 127));

    let dest = this.sfxGain;
    if (typeof ctx.createStereoPanner === 'function' && Math.abs(panVal) > 0.01) {
      const panner = ctx.createStereoPanner();
      panner.pan.value = panVal;
      panner.connect(this.sfxGain);
      dest = panner;
    }

    const pakBuf = this._getPakBuffer(id);
    if (pakBuf) {
      const src = ctx.createBufferSource();
      src.buffer = pakBuf;
      const g = ctx.createGain();
      g.gain.value = gainVal;
      src.connect(g);
      g.connect(dest);
      src.start();
      return;
    }

    this._playSynthSfx(id, gainVal, dest);
  }

  playEvents(events) {
    if (!events || events.length === 0) return;
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      this.playSfx(ev.id, ev.vol, ev.pan);
    }
  }

  _startAmbient() {
    if (this._ambientStarted || !this.ctx || !this.ambientGain) return;
    this._ambientStarted = true;
    const ctx = this.ctx;
    const t = ctx.currentTime;

    // Dark gothic industrial Quake-inspired drone (detuned low D1 + A1 + filtered rumble)
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 175;
    lp.Q.value = 2.6;
    lp.connect(this.ambientGain);

    const freqs = [36.71, 36.92, 55.0, 73.42];
    for (let i = 0; i < freqs.length; i++) {
      const osc = ctx.createOscillator();
      osc.type = i % 2 === 0 ? 'sawtooth' : 'triangle';
      osc.frequency.value = freqs[i];
      const g = ctx.createGain();
      g.gain.value = i < 2 ? 0.24 : 0.12;
      osc.connect(g);
      g.connect(lp);
      osc.start(t);
      this._ambientNodes.push(osc, g);
    }

    // Slow breathing filter modulation
    const lfo = ctx.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.value = 0.09;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 65;
    lfo.connect(lfoGain);
    lfoGain.connect(lp.frequency);
    lfo.start(t);
    this._ambientNodes.push(lfo, lfoGain, lp);

    // Subtle cavernous wind / distant iron resonance
    if (this.noiseBuffer) {
      const wind = ctx.createBufferSource();
      wind.buffer = this.noiseBuffer;
      wind.loop = true;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 240;
      bp.Q.value = 4.0;
      const wg = ctx.createGain();
      wg.gain.value = 0.14;
      wind.connect(bp);
      bp.connect(wg);
      wg.connect(this.ambientGain);
      wind.start(t);
      this._ambientNodes.push(wind, bp, wg);
    }
  }

  _noiseBurst(t, dur, freq, q, filterType, vol, dest) {
    const ctx = this.ctx;
    if (!this.noiseBuffer) return;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filt = ctx.createBiquadFilter();
    filt.type = filterType;
    filt.frequency.setValueAtTime(freq, t);
    filt.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(Math.max(0.001, vol), t);
    g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
    src.connect(filt);
    filt.connect(g);
    g.connect(dest);
    src.start(t);
    src.stop(t + dur + 0.02);
  }

  _toneSweep(t, dur, f0, f1, type, vol, dest) {
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, f0), t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(Math.max(0.001, vol), t);
    g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
    osc.connect(g);
    g.connect(dest);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }

  _playSynthSfx(id, vol, dest) {
    const t = this.ctx.currentTime;
    switch (id) {
      case SFX_ID.AXE_SWING:
        this._noiseBurst(t, 0.14, 900, 1.8, 'bandpass', 0.45 * vol, dest);
        this._toneSweep(t, 0.12, 340, 110, 'triangle', 0.25 * vol, dest);
        break;
      case SFX_ID.SHOTGUN:
        this._noiseBurst(t, 0.24, 1400, 0.7, 'lowpass', 0.85 * vol, dest);
        this._toneSweep(t, 0.14, 190, 42, 'sawtooth', 0.6 * vol, dest);
        break;
      case SFX_ID.SUPER_SHOTGUN:
        this._noiseBurst(t, 0.34, 1700, 0.6, 'lowpass', 1.0 * vol, dest);
        this._toneSweep(t, 0.2, 160, 32, 'sawtooth', 0.78 * vol, dest);
        break;
      case SFX_ID.NAILGUN:
        this._noiseBurst(t, 0.06, 2600, 1.5, 'bandpass', 0.45 * vol, dest);
        this._toneSweep(t, 0.06, 520, 160, 'square', 0.32 * vol, dest);
        break;
      case SFX_ID.ROCKET_FIRE:
        this._noiseBurst(t, 0.28, 700, 1.0, 'bandpass', 0.72 * vol, dest);
        this._toneSweep(t, 0.26, 240, 58, 'sawtooth', 0.55 * vol, dest);
        break;
      case SFX_ID.ROCKET_EXPLODE:
        this._noiseBurst(t, 0.65, 520, 0.5, 'lowpass', 1.0 * vol, dest);
        this._toneSweep(t, 0.45, 110, 24, 'sawtooth', 0.8 * vol, dest);
        break;
      case SFX_ID.JUMP:
        this._toneSweep(t, 0.11, 130, 220, 'triangle', 0.36 * vol, dest);
        this._toneSweep(t + 0.02, 0.08, 190, 120, 'sawtooth', 0.18 * vol, dest);
        break;
      case SFX_ID.LAND:
        this._toneSweep(t, 0.09, 105, 38, 'sine', 0.45 * vol, dest);
        this._noiseBurst(t, 0.06, 400, 1.0, 'lowpass', 0.28 * vol, dest);
        break;
      case SFX_ID.PLAYER_PAIN:
        this._toneSweep(t, 0.19, 260, 105, 'sawtooth', 0.52 * vol, dest);
        break;
      case SFX_ID.PLAYER_DEATH:
        this._toneSweep(t, 0.55, 220, 48, 'sawtooth', 0.65 * vol, dest);
        break;
      case SFX_ID.HEALTH_PICKUP:
        this._toneSweep(t, 0.08, 440, 660, 'triangle', 0.38 * vol, dest);
        this._toneSweep(t + 0.07, 0.12, 660, 880, 'triangle', 0.38 * vol, dest);
        break;
      case SFX_ID.ARMOR_PICKUP:
        this._toneSweep(t, 0.1, 330, 550, 'square', 0.28 * vol, dest);
        this._toneSweep(t + 0.08, 0.15, 550, 740, 'triangle', 0.34 * vol, dest);
        break;
      case SFX_ID.WEAPON_PICKUP:
        this._toneSweep(t, 0.07, 520, 780, 'square', 0.28 * vol, dest);
        this._toneSweep(t + 0.06, 0.14, 780, 1040, 'sawtooth', 0.3 * vol, dest);
        break;
      case SFX_ID.DOOR_CLOSE:
      case SFX_ID.DOOR_MOVE:
      case SFX_ID.PLAT_MOVE:
        this._noiseBurst(t, 0.38, 280, 1.4, 'lowpass', 0.52 * vol, dest);
        this._toneSweep(t, 0.35, 92, 54, 'sawtooth', 0.36 * vol, dest);
        break;
      case SFX_ID.BUTTON:
        this._toneSweep(t, 0.08, 720, 420, 'square', 0.35 * vol, dest);
        break;
      case SFX_ID.TELEPORT:
        this._toneSweep(t, 0.32, 180, 980, 'sine', 0.45 * vol, dest);
        this._toneSweep(t + 0.05, 0.34, 620, 140, 'triangle', 0.38 * vol, dest);
        this._noiseBurst(t, 0.28, 1200, 2.2, 'bandpass', 0.35 * vol, dest);
        break;
      case SFX_ID.WATER_ENTER:
        this._noiseBurst(t, 0.28, 650, 1.5, 'bandpass', 0.55 * vol, dest);
        break;
      case SFX_ID.LAVA_BURN:
        this._noiseBurst(t, 0.22, 2200, 1.2, 'highpass', 0.42 * vol, dest);
        this._toneSweep(t, 0.18, 210, 95, 'sawtooth', 0.3 * vol, dest);
        break;
      default:
        // Monster vocalizations (sight / attack / pain / death)
        this._toneSweep(t, 0.26, 175 + (id % 5) * 28, 68, 'sawtooth', 0.46 * vol, dest);
        this._noiseBurst(t, 0.18, 520, 2.0, 'bandpass', 0.25 * vol, dest);
        break;
    }
  }
}
