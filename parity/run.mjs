#!/usr/bin/env node
/**
 * Deterministic Native == Wasm Differential Parity Harness for bloodquake.
 *
 * Verifies:
 *   1. Zero-import WebAssembly module (`WebAssembly.Module.imports(mod).length === 0`).
 *   2. Wasm ABI contract (`bloodquake_abi_version`, dimensions, lifecycle, input, step, render, SFX).
 *   3. Exact Native CLI == Wasm SHA-256 RGBA framebuffer & status JSON parity across
 *      scripted multi-tick input sequences (movement, mouse-look pitch+yaw, jumping,
 *      firing, weapon switching, doors/plats/teleports) for:
 *        a) Built-in deterministic demo map (no external .pak)
 *        b) Quake 1 Shareware assets/pak0.pak `start` map
 *        c) Quake 1 Shareware assets/pak0.pak `e1m1` map
 *        d) Real multi-step Shareware playthroughs:
 *           - `start` hub -> skill portal -> Episode Hub -> Episode 1 slipgate -> `e1m1`
 *           - `e1m1` double doors open & walk-through -> `func_button` -> elevator -> combat kill
 *           - `e1m6` `func_plat` lift ride + shells pickup, `demo` armor pickup
 *        e) All 9 Shareware maps boot + tick + render + Native == Wasm parity (`start`, `e1m1`..`e1m8`)
 *   4. Non-trivial rendered output checks (unique colors, luminance variance, alpha=255,
 *      not blank/black/single-color, and distinct frames when moving/turning camera).
 *   5. Optional `--dump-png-dir <dir>` to export lossless PNG frames for visual inspection.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');
const nativeBin = join(rootDir, 'dist', 'bloodquake');
const wasmPath = join(rootDir, 'dist', 'bloodquake.wasm');
const defaultPakPath = join(rootDir, 'assets', 'pak0.pak');

const SCREEN_W = 320;
const SCREEN_H = 200;
const FB_BYTES = SCREEN_W * SCREEN_H * 4;
const JSON_CAP = 32768;
const DEFAULT_DT_MS = 16;

// Button bitmask constants matching @hosts/#11 and @gameplay/#8
const BTN_JUMP = 1;
const BTN_FIRE = 2;
const BTN_USE = 4;
const BTN_RUN = 8;
const BTN_FWD = 16;
const BTN_BACK = 32;
const BTN_LEFT = 64;
const BTN_RIGHT = 128;
const BTN_TURN_LEFT = 256;
const BTN_TURN_RIGHT = 512;
const BTN_LOOK_UP = 1024;
const BTN_LOOK_DOWN = 2048;

/**
 * Helper to create a script segment: [repeat*]buttons,move_fwd,move_side,yaw_mrad,pitch_mrad,weapon_slot
 */
function seg(repeat, buttons = 0, moveFwd = 0, moveSide = 0, yawMrad = 0, pitchMrad = 0, weapon = 0) {
  return { repeat, buttons, moveFwd, moveSide, yawMrad, pitchMrad, weapon };
}

function serializeScript(segments) {
  if (!segments || segments.length === 0) return 'none';
  return segments
    .map((s) => {
      const prefix = s.repeat > 1 ? `${s.repeat}*` : '';
      return `${prefix}${s.buttons},${s.moveFwd},${s.moveSide},${s.yawMrad},${s.pitchMrad},${s.weapon}`;
    })
    .join(';');
}

function expandScript(segments) {
  const ticks = [];
  for (const s of segments) {
    for (let i = 0; i < s.repeat; i++) {
      ticks.push({
        buttons: s.buttons >>> 0,
        moveFwd: s.moveFwd | 0,
        moveSide: s.moveSide | 0,
        yawMrad: s.yawMrad | 0,
        pitchMrad: s.pitchMrad | 0,
        weapon: s.weapon >>> 0,
      });
    }
  }
  return ticks;
}

const demoCases = [
  {
    name: 'demo: spawn frame (0 ticks)',
    pngName: 'demo_spawn.png',
    segments: [],
  },
  {
    name: 'demo: mouse-look yaw+pitch + walk forward (24 ticks)',
    pngName: 'demo_look_walk.png',
    segments: [
      seg(10, BTN_FWD, 0, 0, -35, 18, 0),
      seg(8, BTN_FWD | BTN_RUN, 0, 0, 25, -14, 0),
      seg(6, BTN_FWD | BTN_RIGHT, 0, 0, -20, 0, 0),
    ],
  },
  {
    name: 'demo: air-strafe jump + fire + weapon switch (30 ticks)',
    pngName: 'demo_combat_jump.png',
    segments: [
      seg(6, BTN_FWD | BTN_RUN, 0, 0, 0, 0, 2),
      seg(2, BTN_FWD | BTN_JUMP | BTN_RIGHT, 0, 0, -25, 0, 0),
      seg(8, BTN_FWD | BTN_RIGHT, 0, 0, -18, 0, 0),
      seg(3, BTN_FIRE, 0, 0, 0, -10, 0),
      seg(3, 0, 0, 0, 30, 10, 1),
      seg(4, BTN_FIRE | BTN_FWD, 0, 0, 0, 0, 0),
      seg(4, BTN_BACK | BTN_LEFT, 0, 0, 20, 0, 5),
    ],
  },
  {
    name: 'demo: doors/plats/teleport exploration (60 ticks)',
    pngName: 'demo_explore.png',
    segments: [
      seg(15, BTN_FWD | BTN_RUN, 0, 0, 0, 0, 0),
      seg(4, BTN_USE | BTN_FWD, 0, 0, 0, 0, 0),
      seg(12, BTN_FWD, 0, 0, -20, 8, 0),
      seg(3, BTN_JUMP | BTN_FWD, 0, 0, 0, 0, 0),
      seg(12, BTN_FWD | BTN_RUN, 0, 0, 25, -8, 0),
      seg(4, BTN_FIRE | BTN_USE, 0, 0, 0, 0, 2),
      seg(10, BTN_FWD | BTN_LEFT, 0, 0, -15, 0, 0),
    ],
  },
];

const startMapCases = [
  {
    name: 'start: spawn frame (0 ticks)',
    pngName: 'start_spawn.png',
    segments: [],
  },
  {
    name: 'start: look yaw+pitch + advance into hall (30 ticks)',
    pngName: 'start_hall.png',
    segments: [
      seg(12, BTN_FWD | BTN_RUN, 0, 0, -18, 12, 0),
      seg(10, BTN_FWD | BTN_RUN, 0, 0, 18, -12, 0),
      seg(8, BTN_FWD | BTN_JUMP, 0, 0, 0, 0, 0),
    ],
  },
  {
    name: 'start: fire shotgun + turn + strafe toward slipgate (45 ticks)',
    pngName: 'start_action.png',
    segments: [
      seg(8, BTN_FWD | BTN_RUN, 0, 0, 0, 0, 2),
      seg(3, BTN_FIRE, 0, 0, 0, -15, 0),
      seg(10, BTN_FWD | BTN_LEFT, 0, 0, 45, 10, 0),
      seg(4, BTN_JUMP | BTN_FWD, 0, 0, -20, 0, 0),
      seg(12, BTN_FWD | BTN_RUN, 0, 0, -15, 5, 0),
      seg(8, BTN_USE | BTN_FWD, 0, 0, 0, 0, 1),
    ],
  },
];

const e1m1MapCases = [
  {
    name: 'e1m1: spawn frame (0 ticks)',
    pngName: 'e1m1_spawn.png',
    segments: [],
  },
  {
    name: 'e1m1: walk forward + look around Slipgate Complex (35 ticks)',
    pngName: 'e1m1_corridor.png',
    segments: [
      seg(15, BTN_FWD | BTN_RUN, 0, 0, -10, 8, 0),
      seg(10, BTN_FWD | BTN_RIGHT, 0, 0, 30, -12, 0),
      seg(10, BTN_FWD | BTN_RUN, 0, 0, -20, 4, 0),
    ],
  },
  {
    name: 'e1m1: jump + door/button + fire combat sequence (55 ticks)',
    pngName: 'e1m1_combat.png',
    segments: [
      seg(14, BTN_FWD | BTN_RUN, 0, 0, 0, 0, 2),
      seg(3, BTN_FIRE | BTN_FWD, 0, 0, -12, -8, 0),
      seg(8, BTN_FWD | BTN_USE, 0, 0, 20, 8, 0),
      seg(4, BTN_JUMP | BTN_FWD | BTN_LEFT, 0, 0, 18, 0, 0),
      seg(12, BTN_FWD | BTN_RUN, 0, 0, -15, 0, 0),
      seg(4, BTN_FIRE, 0, 0, 0, 0, 2),
      seg(10, BTN_BACK | BTN_RIGHT, 0, 0, 25, -6, 1),
    ],
  },
];

// All 9 Quake 1 Shareware maps inside assets/pak0.pak
const SHAREWARE_MAPS = ['start', 'e1m1', 'e1m2', 'e1m3', 'e1m4', 'e1m5', 'e1m6', 'e1m7', 'e1m8'];

// Shared multi-step playthrough script builders for real Quake 1 Shareware gameplay verification
const PLAYTHROUGH_START_TO_HUB = [
  seg(240, BTN_FWD | BTN_RUN, 0, 0, 0, 0, 0), // walk down Normal skill hall through trigger_multiple *16 & portal *2
  seg(35, 0, 0, 0, 0, 0, 0), // settle on Episode Hub floor
];

const PLAYTHROUGH_START_E1_ARCHWAY = [
  ...PLAYTHROUGH_START_TO_HUB,
  seg(1, 0, 0, 0, 1571, 0, 0), // turn left 90 deg (-X) into Episode 1 archway
  seg(55, BTN_FWD | BTN_RUN, 0, 0, 0, 0, 0), // cross trigger_onlyregistered *51 (must stay silent in Shareware)
];

const PLAYTHROUGH_START_TO_SLIPGATE = [
  ...PLAYTHROUGH_START_TO_HUB,
  seg(1, 0, 0, 0, 1571, 0, 0), // turn left 90 deg (-X)
  seg(115, BTN_FWD | BTN_RUN, 0, 0, 0, 0, 0), // walk up Episode 1 stairs past trigger_multiple *20 & *21
  seg(35, 0, 0, 0, 0, 0, 0), // settle in slipgate alcove
  seg(1, 0, 0, 0, 1571, 0, 0), // turn left 90 deg (-Y) to face Episode 1 slipgate
];

const PLAYTHROUGH_START_TO_E1M1 = [
  ...PLAYTHROUGH_START_TO_SLIPGATE,
  seg(24, BTN_FWD | BTN_RUN, 0, 0, 0, 0, 0), // step into trigger_changelevel *14 -> transition to e1m1!
];

const PLAYTHROUGH_E1M1_BEFORE_DOORS = [
  seg(173, BTN_FWD | BTN_RUN, 0, 0, 0, 0, 0), // walk down entrance hall to y~580
  seg(35, 0, 0, 0, 0, 0, 0), // settle velocity
  seg(1, 0, 0, 0, 1571, 0, 0), // turn left 90 deg (-X) facing double doors *1/*2
  seg(26, BTN_FWD | BTN_RUN, 0, 0, 0, 0, 0), // stand in front of closed doors (x~360)
];

const PLAYTHROUGH_E1M1_CLOSED_DOOR_LOS = [
  seg(173, BTN_FWD | BTN_RUN, 0, 0, 0, 0, 0), // walk down entrance hall to y~580
  seg(35, 0, 0, 0, 0, 0, 0), // settle velocity
  seg(1, 0, 0, 0, 1571, 0, 0), // turn left 90 deg (-X) facing closed double doors *1/*2
  seg(10, BTN_FWD | BTN_RUN, 0, 0, 0, 0, 0), // stop at x~381 strictly outside 60u door trigger field
  seg(4, BTN_FIRE, 0, 0, 0, 0, 0), // shoot closed double doors (must NOT alert/damage Grunt behind them!)
  seg(180, 0, 0, 0, 0, 0, 0), // wait ~3s: Grunt behind closed doors *1/*2 MUST NOT see or shoot player!
];

const PLAYTHROUGH_E1M1_OPEN_DOORWAY = [
  seg(173, BTN_FWD | BTN_RUN, 0, 0, 0, 0, 0),
  seg(35, 0, 0, 0, 0, 0, 0),
  seg(1, 0, 0, 0, 1571, 0, 0),
  seg(42, BTN_FWD | BTN_RUN, 0, 0, 0, 0, 0), // trigger door field (x~280) -> double doors slide open
  seg(10, 0, 0, 0, 0, 0, 0), // pause briefly so doors open wide visibly
];

const PLAYTHROUGH_E1M1_THROUGH_DOORS = [
  seg(173, BTN_FWD | BTN_RUN, 0, 0, 0, 0, 0),
  seg(35, 0, 0, 0, 0, 0, 0),
  seg(1, 0, 0, 0, 1571, 0, 0),
  seg(65, BTN_FWD | BTN_RUN, 0, 0, 0, 0, 0), // walk right through open doors *1/*2 (x=255..209 -> x<185)
];

const PLAYTHROUGH_E1M1_BUTTON_ELEV_COMBAT = [
  seg(173, BTN_FWD | BTN_RUN, 0, 0, 0, 0, 0),
  seg(35, 0, 0, 0, 0, 0, 0),
  seg(1, 0, 0, 0, 1571, 0, 0),
  seg(160, BTN_FWD | BTN_RUN, 0, 0, 0, 0, 0), // walk through open doors, press func_button *4, ride func_door *3 elevator down
  seg(30, 0, 0, 0, 0, 0, 0),
  seg(1, 0, 0, 0, -1571, 0, 0), // turn right 90 deg (+Y) into lower combat corridor
  seg(75, BTN_FWD | BTN_RUN, 0, 0, 0, 0, 0), // advance off elevator into lower hall
  seg(12, BTN_RIGHT | BTN_RUN, 0, 0, 0, 0, 0), // align with monster_army Grunt
  seg(15, 0, 0, 0, 0, 0, 0),
  seg(2, BTN_FIRE, 0, 0, 0, 0, 0),
  seg(28, 0, 0, 0, 0, 0, 0),
  seg(2, BTN_FIRE, 0, 0, 0, 0, 0),
  seg(28, 0, 0, 0, 0, 0, 0),
  seg(2, BTN_FIRE, 0, 0, 0, 0, 0),
  seg(28, 0, 0, 0, 0, 0, 0),
];

const PLAYTHROUGH_E1M6_PLAT_DROP = [
  seg(80, BTN_RIGHT | BTN_RUN, 0, 0, 0, 0, 0), // drop to pit floor z~24
  seg(15, 0, 0, 0, 0, 0, 0),
];

const PLAYTHROUGH_E1M6_PLAT_RIDE = [
  ...PLAYTHROUGH_E1M6_PLAT_DROP,
  seg(60, BTN_LEFT | BTN_RUN, 0, 0, 0, 0, 0), // step onto func_plat at y=641..703
  seg(60, 0, 0, 0, 0, 0, 0), // ride func_plat up to top ledge z~216
];

const PLAYTHROUGH_E1M6_PICKUP = [
  seg(25, BTN_FWD | BTN_RUN, 0, 0, 0, 0, 0), // grab shells pickup ahead of spawn
];

const PLAYTHROUGH_DEMO_PICKUP = [
  seg(25, BTN_RIGHT | BTN_RUN, 0, 0, 0, 0, 0),
  seg(35, BTN_FWD | BTN_RUN, 0, 0, 0, 0, 0), // grab armor1 pickup
];

// --- Pure-JS lossless PNG encoder (zero dependencies) ---

const CRC_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    tbl[n] = c >>> 0;
  }
  return tbl;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  const combined = Buffer.concat([typeBuf, data]);
  crcBuf.writeUInt32BE(crc32(combined), 0);
  return Buffer.concat([lenBuf, combined, crcBuf]);
}

function encodePngRgba(rgba, width, height, scale = 2) {
  const outW = width * scale;
  const outH = height * scale;
  const raw = Buffer.alloc(outH * (1 + outW * 4));
  for (let y = 0; y < outH; y++) {
    const sy = Math.floor(y / scale);
    const rowOff = y * (1 + outW * 4);
    raw[rowOff] = 0; // filter None
    for (let x = 0; x < outW; x++) {
      const sx = Math.floor(x / scale);
      const srcIdx = (sy * width + sx) * 4;
      const dstIdx = rowOff + 1 + x * 4;
      raw[dstIdx] = rgba[srcIdx];
      raw[dstIdx + 1] = rgba[srcIdx + 1];
      raw[dstIdx + 2] = rgba[srcIdx + 2];
      raw[dstIdx + 3] = rgba[srcIdx + 3];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(outW, 0);
  ihdr.writeUInt32BE(outH, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 6 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// --- Frame quality / non-trivial output analysis ---

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function analyzeFrame(rgba) {
  if (rgba.length !== FB_BYTES) {
    throw new Error(`Expected ${FB_BYTES} RGBA bytes, got ${rgba.length}`);
  }
  const pixels = SCREEN_W * SCREEN_H;
  const uniqueColors = new Set();
  let nonBlack = 0;
  let badAlpha = 0;
  let lumSum = 0;
  let lumSqSum = 0;

  // Also analyze upper 3D viewport (rows 0..175) separately from HUD bar (176..199)
  const vpColors = new Set();
  let vpNonBlack = 0;
  let vpLumSum = 0;
  let vpLumSqSum = 0;
  const vpPixels = SCREEN_W * 176;

  for (let i = 0; i < pixels; i++) {
    const o = i * 4;
    const r = rgba[o];
    const g = rgba[o + 1];
    const b = rgba[o + 2];
    const a = rgba[o + 3];
    if (a !== 255) badAlpha++;
    const rgb = (r << 16) | (g << 8) | b;
    uniqueColors.add(rgb);
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    if (r > 4 || g > 4 || b > 4) nonBlack++;
    lumSum += lum;
    lumSqSum += lum * lum;

    if (i < vpPixels) {
      vpColors.add(rgb);
      if (r > 4 || g > 4 || b > 4) vpNonBlack++;
      vpLumSum += lum;
      vpLumSqSum += lum * lum;
    }
  }

  const mean = lumSum / pixels;
  const stdDev = Math.sqrt(Math.max(0, lumSqSum / pixels - mean * mean));
  const vpMean = vpLumSum / vpPixels;
  const vpStdDev = Math.sqrt(Math.max(0, vpLumSqSum / vpPixels - vpMean * vpMean));

  return {
    uniqueColors: uniqueColors.size,
    nonBlackRatio: nonBlack / pixels,
    lumMean: mean,
    lumStdDev: stdDev,
    vpUniqueColors: vpColors.size,
    vpNonBlackRatio: vpNonBlack / vpPixels,
    vpLumMean: vpMean,
    vpLumStdDev: vpStdDev,
    badAlpha,
  };
}

function assertNonTrivialFrame(stats, label) {
  if (stats.badAlpha !== 0) {
    throw new Error(`${label}: found ${stats.badAlpha} pixels with alpha != 255`);
  }
  if (stats.vpUniqueColors < 8) {
    throw new Error(`${label}: 3D viewport looks single-color/blank (vpUniqueColors=${stats.vpUniqueColors})`);
  }
  if (stats.vpNonBlackRatio < 0.15) {
    throw new Error(`${label}: 3D viewport is mostly black (vpNonBlackRatio=${(stats.vpNonBlackRatio * 100).toFixed(1)}%)`);
  }
  if (stats.vpLumStdDev < 3.0) {
    throw new Error(`${label}: 3D viewport luminance variance too low (vpLumStdDev=${stats.vpLumStdDev.toFixed(2)})`);
  }
}

function assertFiniteStatus(status, label) {
  const numericFields = [
    'ticks',
    'health',
    'armor',
    'ammo',
    'shells',
    'nails',
    'rockets',
    'kills',
    'total_monsters',
    'player_x',
    'player_y',
    'player_z',
    'yaw_mrad',
    'pitch_mrad',
    'speed',
  ];
  for (const field of numericFields) {
    const v = status[field];
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      throw new Error(`${label}: non-finite status.${field} = ${String(v)}`);
    }
  }
  if (Math.abs(status.player_x) > 16384 || Math.abs(status.player_y) > 16384 || Math.abs(status.player_z) > 16384) {
    throw new Error(
      `${label}: out-of-bounds coordinates (${status.player_x}, ${status.player_y}, ${status.player_z})`,
    );
  }
}

function pixelDiffRatio(rgbaA, rgbaB) {
  let diff = 0;
  const pixels = SCREEN_W * SCREEN_H;
  for (let i = 0; i < pixels; i++) {
    const o = i * 4;
    if (
      rgbaA[o] !== rgbaB[o] ||
      rgbaA[o + 1] !== rgbaB[o + 1] ||
      rgbaA[o + 2] !== rgbaB[o + 2]
    ) {
      diff++;
    }
  }
  return diff / pixels;
}

// --- Native CLI runner ---

function runNative(segments, { pakPath = null, mapName = null, dtMs = DEFAULT_DT_MS } = {}) {
  const args = ['--headless', '--dt', String(dtMs), '--dump-hash'];
  if (pakPath) args.push('--pak', pakPath);
  if (mapName) args.push('--map', mapName);
  args.push('--script', serializeScript(segments));

  const res = spawnSync(nativeBin, args, {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  if (res.status !== 0) {
    throw new Error(`native CLI failed (status=${res.status}):\nargs: ${args.join(' ')}\nstderr: ${res.stderr}\nstdout: ${res.stdout}`);
  }
  const raw = res.stdout.trim();
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`native CLI invalid JSON stdout: ${err.message}\nstdout: ${raw}`);
  }
  if (!parsed.fb_sha256 || !/^[0-9a-f]{64}$/.test(parsed.fb_sha256)) {
    throw new Error(`native CLI missing valid 64-hex fb_sha256: ${raw}`);
  }
  return {
    fbSha256: parsed.fb_sha256,
    status: parsed.status,
    statusJson: JSON.stringify(parsed.status),
  };
}

// --- Wasm runner ---

async function createWasmHarness() {
  const bytes = readFileSync(wasmPath);
  const mod = new WebAssembly.Module(bytes);
  const imports = WebAssembly.Module.imports(mod);
  if (imports.length !== 0) {
    throw new Error(`Expected zero Wasm host imports, found ${imports.length}: ${JSON.stringify(imports)}`);
  }

  const instance = await WebAssembly.instantiate(mod, {});
  const e = instance.exports;
  if (typeof e.__wasm_call_ctors === 'function') e.__wasm_call_ctors();

  const requiredExports = [
    'memory',
    'blood_alloc',
    'blood_free',
    'bloodquake_abi_version',
    'bq_width',
    'bq_height',
    'bq_fb_len',
    'bq_init',
    'bq_destroy',
    'bq_load_pak',
    'bq_load_map',
    'bq_map_count',
    'bq_map_list',
    'bq_set_input',
    'bq_step',
    'bq_render',
    'bq_copy_fb',
    'bq_status_json',
    'bq_sfx_count',
    'bq_sfx_pop',
    'bq_player_health',
    'bq_player_armor',
    'bq_player_ammo',
  ];
  for (const name of requiredExports) {
    if (!(name in e)) {
      throw new Error(`Missing required Wasm export: ${name}`);
    }
  }

  const abiVer = Number(e.bloodquake_abi_version());
  const w = Number(e.bq_width());
  const h = Number(e.bq_height());
  const fbLen = Number(e.bq_fb_len());
  if (w !== SCREEN_W || h !== SCREEN_H || fbLen !== FB_BYTES) {
    throw new Error(`Unexpected Wasm dimensions: ${w}x${h} (${fbLen} bytes), expected ${SCREEN_W}x${SCREEN_H} (${FB_BYTES})`);
  }

  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const rgbaPtr = e.blood_alloc(FB_BYTES, 16) >>> 0;
  const jsonPtr = e.blood_alloc(JSON_CAP, 16) >>> 0;

  function allocBytes(buf) {
    if (!buf || buf.length === 0) return { ptr: 0, len: 0 };
    const ptr = e.blood_alloc(buf.length, 16) >>> 0;
    new Uint8Array(e.memory.buffer, ptr, buf.length).set(buf);
    return { ptr, len: buf.length };
  }

  function freeBytes(slice) {
    if (slice.ptr && slice.len) e.blood_free(slice.ptr, slice.len);
  }

  function readStatusJson(handle) {
    const n = Number(e.bq_status_json(handle, jsonPtr, JSON_CAP));
    if (n < 0) throw new Error(`bq_status_json failed (${n})`);
    const raw = dec.decode(new Uint8Array(e.memory.buffer, jsonPtr, n)).trim();
    return { raw, status: JSON.parse(raw) };
  }

  function readMapList(handle) {
    const n = Number(e.bq_map_list(handle, jsonPtr, JSON_CAP));
    if (n < 0) throw new Error(`bq_map_list failed (${n})`);
    const raw = dec.decode(new Uint8Array(e.memory.buffer, jsonPtr, n)).trim();
    return JSON.parse(raw);
  }

  function loadMap(handle, mapName) {
    const nameBytes = enc.encode(mapName);
    const slice = allocBytes(nameBytes);
    try {
      const rc = Number(e.bq_load_map(handle, slice.ptr, slice.len));
      if (rc !== 0) throw new Error(`bq_load_map("${mapName}") failed (${rc})`);
    } finally {
      freeBytes(slice);
    }
  }

  function runCase(segments, { pakBytes = null, mapName = null, dtMs = DEFAULT_DT_MS, viaHotReload = false } = {}) {
    let handle = 0n;
    if (viaHotReload && pakBytes) {
      handle = e.bq_init(0, 0);
      if (handle === 0n) throw new Error('bq_init(demo) returned 0');
      const pakSlice = allocBytes(pakBytes);
      try {
        const rc = Number(e.bq_load_pak(handle, pakSlice.ptr, pakSlice.len));
        if (rc !== 0) throw new Error(`bq_load_pak failed (${rc})`);
      } finally {
        freeBytes(pakSlice);
      }
    } else {
      const pakSlice = allocBytes(pakBytes);
      try {
        handle = e.bq_init(pakSlice.ptr, pakSlice.len);
        if (handle === 0n) throw new Error('bq_init returned 0');
      } finally {
        freeBytes(pakSlice);
      }
    }

    try {
      const mapCount = Number(e.bq_map_count(handle));
      const maps = readMapList(handle);
      if (mapName) {
        loadMap(handle, mapName);
      }

      const ticks = expandScript(segments);
      let sfxPopped = 0;
      for (const t of ticks) {
        const setRc = Number(
          e.bq_set_input(handle, t.buttons, t.moveFwd, t.moveSide, t.yawMrad, t.pitchMrad, t.weapon),
        );
        if (setRc !== 0) throw new Error(`bq_set_input failed (${setRc})`);
        const stepRc = Number(e.bq_step(handle, dtMs));
        if (stepRc < 0) throw new Error(`bq_step failed (${stepRc})`);
        // Drain SFX ring just like Web host does (must not perturb sim determinism)
        while (Number(e.bq_sfx_count(handle)) > 0) {
          const packed = Number(e.bq_sfx_pop(handle)) >>> 0;
          if (packed !== 0) sfxPopped++;
        }
      }

      const rLen = Number(e.bq_render(handle, rgbaPtr, FB_BYTES));
      if (rLen !== FB_BYTES) throw new Error(`bq_render returned ${rLen}, expected ${FB_BYTES}`);
      const rgba = Buffer.from(new Uint8Array(e.memory.buffer, rgbaPtr, FB_BYTES));

      // Also verify bq_copy_fb returns identical bytes
      const cLen = Number(e.bq_copy_fb(handle, rgbaPtr, FB_BYTES));
      if (cLen !== FB_BYTES) throw new Error(`bq_copy_fb returned ${cLen}, expected ${FB_BYTES}`);
      const rgbaCopy = Buffer.from(new Uint8Array(e.memory.buffer, rgbaPtr, FB_BYTES));
      if (Buffer.compare(rgba, rgbaCopy) !== 0) {
        throw new Error('bq_copy_fb diverged from bq_render framebuffer');
      }

      const { status } = readStatusJson(handle);
      const fbSha256 = sha256Hex(rgba);
      return {
        fbSha256,
        rgba,
        status,
        statusJson: JSON.stringify(status),
        mapCount,
        maps,
        sfxPopped,
        health: Number(e.bq_player_health(handle)),
        armor: Number(e.bq_player_armor(handle)),
        ammo: Number(e.bq_player_ammo(handle)),
      };
    } finally {
      const d = Number(e.bq_destroy(handle));
      if (d !== 0) throw new Error(`bq_destroy failed (${d})`);
    }
  }

  function benchmark(label, { pakBytes = null, mapName = null, frames = 60 } = {}) {
    const tInit0 = performance.now();
    const pakSlice = allocBytes(pakBytes);
    let handle = 0n;
    try {
      handle = e.bq_init(pakSlice.ptr, pakSlice.len);
      if (handle === 0n) throw new Error(`benchmark bq_init failed (${label})`);
    } finally {
      freeBytes(pakSlice);
    }
    if (mapName) loadMap(handle, mapName);
    const initMs = performance.now() - tInit0;

    try {
      for (let i = 0; i < 5; i++) {
        e.bq_set_input(handle, BTN_FWD, 0, 0, -15, 0, 0);
        e.bq_step(handle, DEFAULT_DT_MS);
        e.bq_render(handle, rgbaPtr, FB_BYTES);
      }
      const t0 = performance.now();
      for (let i = 0; i < frames; i++) {
        e.bq_set_input(handle, i % 2 === 0 ? BTN_FWD : (BTN_FWD | BTN_RIGHT), 0, 0, -10, 0, 0);
        e.bq_step(handle, DEFAULT_DT_MS);
        e.bq_render(handle, rgbaPtr, FB_BYTES);
      }
      const totalMs = performance.now() - t0;
      const avgMs = totalMs / frames;
      const fps = (frames * 1000) / totalMs;
      console.log(
        `  BENCH ${label.padEnd(28)} init=${initMs.toFixed(1)}ms  step+render=${avgMs.toFixed(2)} ms/frame (${fps.toFixed(1)} FPS)`,
      );
    } finally {
      e.bq_destroy(handle);
    }
  }

  return { abiVer, imports, runCase, benchmark };
}

function parseCliArgs(argv) {
  let dumpPngDir = null;
  let pakPath = defaultPakPath;
  let skipBench = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dump-png-dir' && argv[i + 1]) {
      dumpPngDir = resolve(argv[++i]);
    } else if (argv[i] === '--pak' && argv[i + 1]) {
      pakPath = resolve(argv[++i]);
    } else if (argv[i] === '--no-bench') {
      skipBench = true;
    }
  }
  return { dumpPngDir, pakPath, skipBench };
}

async function main() {
  const { dumpPngDir, pakPath, skipBench } = parseCliArgs(process.argv.slice(2));

  if (!existsSync(nativeBin) || !existsSync(wasmPath)) {
    console.error(`Missing build artifacts:\n  native: ${nativeBin}\n  wasm:   ${wasmPath}\nRun ./scripts/build.sh --release first.`);
    process.exit(1);
  }
  if (dumpPngDir) {
    mkdirSync(dumpPngDir, { recursive: true });
  }

  const wasm = await createWasmHarness();
  console.log(`  PASS  WebAssembly.Module.imports == [] (0 host imports, ABI v${wasm.abiVer}, ${SCREEN_W}x${SCREEN_H})`);

  let passed = 0;
  let failed = 0;

  function runSuite(suiteLabel, cases, { pakPath: suitePakPath = null, pakBytes = null, mapName = null } = {}) {
    console.log(`\n--- ${suiteLabel} ---`);
    const frames = [];

    for (let idx = 0; idx < cases.length; idx++) {
      const c = cases[idx];
      const nRes = runNative(c.segments, { pakPath: suitePakPath, mapName });
      const wRes = wasm.runCase(c.segments, { pakBytes, mapName });

      const shaEq = nRes.fbSha256 === wRes.fbSha256;
      const statusEq = nRes.statusJson === wRes.statusJson;

      // For the first case with a pak, also verify hot-reload via bq_load_pak matches fresh bq_init
      let hotReloadEq = true;
      if (idx === 0 && pakBytes) {
        const hrRes = wasm.runCase(c.segments, { pakBytes, mapName, viaHotReload: true });
        hotReloadEq = hrRes.fbSha256 === wRes.fbSha256 && hrRes.statusJson === wRes.statusJson;
      }

      const stats = analyzeFrame(wRes.rgba);
      let qualityErr = null;
      try {
        assertNonTrivialFrame(stats, c.name);
      } catch (err) {
        qualityErr = err.message;
      }

      if (dumpPngDir && c.pngName) {
        const pngBuf = encodePngRgba(wRes.rgba, SCREEN_W, SCREEN_H, 2);
        writeFileSync(join(dumpPngDir, c.pngName), pngBuf);
      }

      frames.push({ name: c.name, sha: wRes.fbSha256, rgba: wRes.rgba });

      if (shaEq && statusEq && hotReloadEq && !qualityErr) {
        passed++;
        console.log(
          `  PASS  ${c.name.padEnd(56)} sha256=${wRes.fbSha256.slice(0, 16)}.. ` +
          `colors=${stats.vpUniqueColors} std=${stats.vpLumStdDev.toFixed(1)} sfx=${wRes.sfxPopped}`,
        );
      } else {
        failed++;
        console.error(`  FAIL  ${c.name}`);
        if (!shaEq) {
          console.error(`    native sha256: ${nRes.fbSha256}`);
          console.error(`    wasm   sha256: ${wRes.fbSha256}`);
        }
        if (!statusEq) {
          console.error(`    native status: ${nRes.statusJson}`);
          console.error(`    wasm   status: ${wRes.statusJson}`);
        }
        if (!hotReloadEq) {
          console.error('    hot-reload (bq_load_pak) diverged from bq_init(pak)');
        }
        if (qualityErr) {
          console.error(`    quality check: ${qualityErr}`);
        }
      }
    }

    // Verify frames are genuinely distinct across movement / turning
    if (frames.length >= 2) {
      const spawn = frames[0];
      let distinctCount = 0;
      for (let i = 1; i < frames.length; i++) {
        const diff = pixelDiffRatio(spawn.rgba, frames[i].rgba);
        if (frames[i].sha !== spawn.sha && diff >= 0.05) {
          distinctCount++;
        } else {
          failed++;
          console.error(
            `  FAIL  ${suiteLabel}: frame "${frames[i].name}" too similar to spawn (diff=${(diff * 100).toFixed(2)}%)`,
          );
        }
      }
      if (distinctCount === frames.length - 1) {
        passed++;
        console.log(`  PASS  ${suiteLabel}: all ${frames.length} camera/motion frames are visually distinct`);
      }
    }
  }

  // 1. Built-in deterministic demo map
  runSuite('Demo Map (built-in, no external PAK)', demoCases, { mapName: 'demo' });

  // Helper to run a single parity + gameplay-assertion check in both Native and Wasm
  function runPlaythroughCheck(label, { pakPath: pPath = null, pakBytes = null, mapName, segments, pngName = null, verify }) {
    const nRes = runNative(segments, { pakPath: pPath, mapName });
    const wRes = wasm.runCase(segments, { pakBytes, mapName });
    const shaEq = nRes.fbSha256 === wRes.fbSha256;
    const statusEq = nRes.statusJson === wRes.statusJson;
    const stats = analyzeFrame(wRes.rgba);

    let err = null;
    try {
      assertFiniteStatus(wRes.status, label);
      assertNonTrivialFrame(stats, label);
      if (verify) verify(wRes.status, wRes);
    } catch (e) {
      err = e.message;
    }

    if (dumpPngDir && pngName) {
      const pngBuf = encodePngRgba(wRes.rgba, SCREEN_W, SCREEN_H, 2);
      writeFileSync(join(dumpPngDir, pngName), pngBuf);
    }

    if (shaEq && statusEq && !err) {
      passed++;
      console.log(
        `  PASS  ${label.padEnd(56)} sha256=${wRes.fbSha256.slice(0, 16)}.. ` +
        `map=${wRes.status.map_name} pos=(${wRes.status.player_x},${wRes.status.player_y},${wRes.status.player_z})`,
      );
    } else {
      failed++;
      console.error(`  FAIL  ${label}`);
      if (!shaEq) {
        console.error(`    native sha256: ${nRes.fbSha256}`);
        console.error(`    wasm   sha256: ${wRes.fbSha256}`);
      }
      if (!statusEq) {
        console.error(`    native status: ${nRes.statusJson}`);
        console.error(`    wasm   status: ${wRes.statusJson}`);
      }
      if (err) {
        console.error(`    assertion: ${err}`);
      }
    }
    return wRes;
  }

  // 2. Real Quake 1 Shareware pak0.pak (`start`, `e1m1`, full playthroughs, and all 9 maps)
  if (!existsSync(pakPath)) {
    failed++;
    console.error(`\n  FAIL  Missing Quake 1 Shareware PAK at ${pakPath}. Run ./scripts/fetch-quake-shareware.sh.`);
  } else {
    const pakBytes = readFileSync(pakPath);
    console.log(`\nLoaded Quake 1 Shareware PAK: ${pakPath} (${(pakBytes.length / 1048576).toFixed(2)} MiB)`);
    runSuite('Quake 1 Shareware pak0.pak — start', startMapCases, { pakPath, pakBytes, mapName: 'start' });
    runSuite('Quake 1 Shareware pak0.pak — e1m1', e1m1MapCases, { pakPath, pakBytes, mapName: 'e1m1' });

    console.log('\n--- Real Multi-Step Quake 1 Shareware Playthrough (Native == Wasm) ---');
    runPlaythroughCheck('playthrough: start skill portal -> Episode Hub floor', {
      pakPath,
      pakBytes,
      mapName: 'start',
      segments: PLAYTHROUGH_START_TO_HUB,
      pngName: 'start_episode_hall.png',
      verify: (st) => {
        if (st.map_name !== 'start' || !st.alive) {
          throw new Error(`expected alive in start, got map=${st.map_name} alive=${st.alive}`);
        }
        if (st.player_y < 1520 || st.player_y > 1800 || st.player_z < 18 || st.player_z > 64) {
          throw new Error(`did not land cleanly on Episode Hub floor: (${st.player_x},${st.player_y},${st.player_z})`);
        }
        if (!st.message.includes('NORMAL')) {
          throw new Error(`expected trigger_multiple NORMAL skill message, got "${st.message}"`);
        }
      },
    });

    runPlaythroughCheck('playthrough: start Episode 1 archway (silent *51 check)', {
      pakPath,
      pakBytes,
      mapName: 'start',
      segments: PLAYTHROUGH_START_E1_ARCHWAY,
      verify: (st) => {
        if (st.player_x >= 300) {
          throw new Error(`blocked before Episode 1 archway: x=${st.player_x}`);
        }
        if (/registered users only/i.test(st.message)) {
          throw new Error(`spurious registered-only message inside Episode 1 archway: "${st.message}"`);
        }
      },
    });

    runPlaythroughCheck('playthrough: start Episode 1 slipgate approach', {
      pakPath,
      pakBytes,
      mapName: 'start',
      segments: PLAYTHROUGH_START_TO_SLIPGATE,
      pngName: 'start_e1_slipgate.png',
      verify: (st) => {
        if (st.player_x > -20 || st.player_z < 96) {
          throw new Error(`did not climb Episode 1 stairs to slipgate: (${st.player_x},${st.player_y},${st.player_z})`);
        }
        if (!/slipgate/i.test(st.message)) {
          throw new Error(`expected Slipgate trigger_multiple message, got "${st.message}"`);
        }
      },
    });

    runPlaythroughCheck('playthrough: start -> Episode 1 slipgate -> e1m1', {
      pakPath,
      pakBytes,
      mapName: 'start',
      segments: PLAYTHROUGH_START_TO_E1M1,
      pngName: 'e1m1_after_slipgate.png',
      verify: (st) => {
        if (st.map_name !== 'e1m1') {
          throw new Error(`trigger_changelevel did not transition to e1m1 (map_name="${st.map_name}")`);
        }
        if (!st.alive || Math.abs(st.player_x - 480) > 64) {
          throw new Error(`unexpected e1m1 spawn after transition: (${st.player_x},${st.player_y},${st.player_z}) alive=${st.alive}`);
        }
      },
    });

    const beforeDoorsRes = runPlaythroughCheck('playthrough: e1m1 closed double doors (*1/*2) baseline', {
      pakPath,
      pakBytes,
      mapName: 'e1m1',
      segments: PLAYTHROUGH_E1M1_BEFORE_DOORS,
      verify: (st) => {
        if (st.player_x < 320 || st.player_x > 420) {
          throw new Error(`unexpected pre-door position x=${st.player_x}`);
        }
      },
    });

    runPlaythroughCheck('playthrough: e1m1 closed doors block enemy LOS & shots', {
      pakPath,
      pakBytes,
      mapName: 'e1m1',
      segments: PLAYTHROUGH_E1M1_CLOSED_DOOR_LOS,
      verify: (st) => {
        if (!st.alive || st.health !== 100) {
          throw new Error(`player took damage through closed e1m1 doors *1/*2 (hp=${st.health})`);
        }
        if (st.kills !== 0) {
          throw new Error(`player shot killed enemy through closed e1m1 doors *1/*2 (kills=${st.kills})`);
        }
      },
    });

    const openDoorsRes = runPlaythroughCheck('playthrough: e1m1 double doors (*1/*2) OPEN visibly', {
      pakPath,
      pakBytes,
      mapName: 'e1m1',
      segments: PLAYTHROUGH_E1M1_OPEN_DOORWAY,
      pngName: 'e1m1_open_doorway.png',
      verify: (st, wRes) => {
        const diff = pixelDiffRatio(beforeDoorsRes.rgba, wRes.rgba);
        if (diff < 0.08) {
          throw new Error(`doors did not visually open (frame diff vs closed = ${(diff * 100).toFixed(2)}%)`);
        }
        if (st.player_x > 315) {
          throw new Error(`did not reach door trigger field: x=${st.player_x}`);
        }
      },
    });
    void openDoorsRes;

    runPlaythroughCheck('playthrough: e1m1 walk RIGHT THROUGH open doorway', {
      pakPath,
      pakBytes,
      mapName: 'e1m1',
      segments: PLAYTHROUGH_E1M1_THROUGH_DOORS,
      verify: (st) => {
        if (!st.alive || st.player_x > 190) {
          throw new Error(`player blocked at e1m1 doorway *1/*2 (x=${st.player_x}, expected <= 190)`);
        }
      },
    });

    runPlaythroughCheck('playthrough: e1m1 func_button -> elevator -> grunt kill', {
      pakPath,
      pakBytes,
      mapName: 'e1m1',
      segments: PLAYTHROUGH_E1M1_BUTTON_ELEV_COMBAT,
      pngName: 'e1m1_combat_room.png',
      verify: (st) => {
        if (!st.alive) {
          throw new Error(`player died during e1m1 combat sequence (hp=${st.health})`);
        }
        if (st.player_z > -160) {
          throw new Error(`func_button *4 / elevator *3 did not lower player (z=${st.player_z})`);
        }
        if (st.kills < 1) {
          throw new Error(`expected >= 1 monster_army kill in e1m1 lower hall, got kills=${st.kills}`);
        }
        if (st.ammo >= 25) {
          throw new Error(`expected shotgun ammo consumption, got ammo=${st.ammo}`);
        }
      },
    });

    runPlaythroughCheck('playthrough: e1m6 func_plat pit drop -> lift ride up', {
      pakPath,
      pakBytes,
      mapName: 'e1m6',
      segments: PLAYTHROUGH_E1M6_PLAT_RIDE,
      verify: (st) => {
        if (!st.alive || st.player_z < 200) {
          throw new Error(`func_plat did not lift player to upper ledge (z=${st.player_z}, expected >= 200)`);
        }
      },
    });

    runPlaythroughCheck('playthrough: e1m6 shells pickup', {
      pakPath,
      pakBytes,
      mapName: 'e1m6',
      segments: PLAYTHROUGH_E1M6_PICKUP,
      verify: (st) => {
        if (st.shells <= 25 || !/shells/i.test(st.message)) {
          throw new Error(`shells pickup failed: shells=${st.shells} msg="${st.message}"`);
        }
      },
    });

    runPlaythroughCheck('playthrough: demo armor1 pickup', {
      pakPath: null,
      pakBytes: null,
      mapName: 'demo',
      segments: PLAYTHROUGH_DEMO_PICKUP,
      verify: (st) => {
        if (st.armor < 90) {
          throw new Error(`demo armor pickup failed: armor=${st.armor} msg="${st.message}"`);
        }
      },
    });

    console.log('\n--- All 9 Shareware Maps Boot, Tick, Render & Parity Suite ---');
    const bootSegments = [
      seg(15, BTN_FWD | BTN_RUN, 0, 0, 0, 0, 0),
      seg(5, BTN_FWD | BTN_JUMP, 0, 0, -180, 45, 0),
      seg(5, BTN_FIRE, 0, 0, 90, -30, 0),
    ];
    for (const mapName of SHAREWARE_MAPS) {
      runPlaythroughCheck(`shareware-boot: ${mapName} (25 ticks + render + parity)`, {
        pakPath,
        pakBytes,
        mapName,
        segments: bootSegments,
        verify: (st) => {
          if (st.map_name !== mapName) {
            throw new Error(`expected map_name="${mapName}", got "${st.map_name}"`);
          }
          if (st.ticks !== 25) {
            throw new Error(`expected 25 ticks, got ${st.ticks}`);
          }
        },
      });
    }

    if (!skipBench) {
      console.log('\n--- Persistent Wasm Frame-Time Benchmarks ---');
      wasm.benchmark('demo', { mapName: 'demo', frames: 60 });
      wasm.benchmark('pak0.pak start', { pakBytes, mapName: 'start', frames: 60 });
      wasm.benchmark('pak0.pak e1m1', { pakBytes, mapName: 'e1m1', frames: 60 });
    }
  }

  console.log(`\n=== bloodquake Native == Wasm Parity Summary: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
