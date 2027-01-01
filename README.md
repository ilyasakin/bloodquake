<p align="center">
  <img src="docs/assets/bloodquake-banner.png" alt="bloodquake — Zero-Import Quake 1 Engine in Pure Blood" width="100%" />
</p>

<p align="center">
  <a href="https://ilyasakin.dev/bloodquake/"><img src="https://img.shields.io/badge/Live%20Demo-ilyasakin.dev%2Fbloodquake-e5192e?style=for-the-badge" alt="Live Demo" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-0f172a?style=for-the-badge" alt="MIT License" /></a>
</p>

# bloodquake

A deterministic Quake 1 (`.pak`, BSP29, WAD2, `.mdl`) 3D software engine written in pure [Blood](https://blood-lang.org) (`caps: []`, zero `unsafe`, 0 WebAssembly host imports). It compiles from a single codebase into a native ANSI terminal host (`877.8 KiB`) and a self-contained WebAssembly module (`671.2 KiB` raw / `185.2 KiB` Brotli) with bit-identical Native == Wasm framebuffer and simulation parity.

> **Try it in your browser:** **[ilyasakin.dev/bloodquake](https://ilyasakin.dev/bloodquake/)** (boots into the built-in demo map or loads Quake 1 Shareware `pak0.pak` client-side)

---

## Capabilities

| Area | Details |
| --- | --- |
| Formats & Rendering | `PACK` (`.pak`) archive reader, `palette.lmp`, `colormap.lmp`, `WAD2` (`gfx.wad`) status bar and `CONCHARS`, BSP29 (all 15 lumps) with RLE PVS visibility culling, IDPO v6 `.mdl` alias models; 320×200 RGBA8888 perspective-correct software rasterizer with `1/z` depth buffer, 5-plane frustum clipping, distance mipmapping (mip 0..3), bilinear lightmaps with Quake 1 lightstyles (`0..11`), dynamic muzzle light, warped water/lava/slime/teleporter surfaces, two-layer scrolling skies, Z-buffered world and viewmodel `.mdl` rendering, and `SBAR`/`IBAR` HUD |
| Gameplay & Physics | Fixed 60 Hz (`16 ms`) deterministic simulation with sub-tick render interpolation, yaw/pitch mouse-look, ground/air acceleration (`PM_AirAccelerate`), 3D swimming and `SV_CheckWaterJump` water exit, lava/slime hazards, brush hull collision (`trace_hull` + 18-unit step-up), solid entity collision, `func_door`, `func_plat`, `func_button`, `trigger_teleport`, `trigger_changelevel` (`start` to `e1m1`), 8 weapons (Axe through Thunderbolt), monster AI (Grunt, Dog, Ogre, Knight, Zombie, Fiend, Scrag, Chthon boss encounter on `e1m7`), and an event-driven SFX ring |
| Audio | Zero-dependency WebAudio module (`web/quake-audio.js`) decoding 87/87 SFX (`153` PCM WAVs) and 16/16 `ambience/*.wav` loops directly from `pak0.pak`, with procedural WebAudio synth fallback in built-in demo mode |
| Hosts & Determinism | Native terminal host (`--play`, `--demo-ansi`, `--headless`), static browser host (`web/`) running Wasm in a dedicated Web Worker with automatic main-thread fallback; bit-exact Native == Wasm SHA-256 framebuffer and state parity across built-in demo and all 9 Shareware maps (`start`, `e1m1`–`e1m8`) |

---

## Quick Start

Requires [Blood](https://blood-lang.org) `0.0.30`, `wasm-ld` (LLVM `lld` or `rust-lld`), and Node.js 20+.

### 1. Check, Test, Lint & Build

```sh
export PATH="$HOME/.blood/bin:$PATH"

blood check --all-errors
blood lint
blood test
./scripts/build.sh --release
```

`scripts/build.sh` builds `dist/bloodquake` and `dist/bloodquake.wasm`, verifies `WebAssembly.Module.imports(mod).length === 0`, and copies the `.wasm` binary to `web/bloodquake.wasm`. Built `.wasm` and `.pak` files are gitignored and never committed.

### 2. Fetch Quake 1 Shareware v1.06 (Optional)

```sh
./scripts/fetch-quake-shareware.sh
```

Downloads `quake106.zip` from the Internet Archive (`Quake_802`), extracts `ID1/PAK0.PAK` into `assets/pak0.pak` (gitignored), and verifies its SHA-256 (`35a9c55e5e5a284a159ad2a62e0e8def23d829561fe2f54eb402dbc0a9a946af`).

### 3. Play in the Terminal

```sh
# Built-in demo map (no external files required)
./dist/bloodquake --play

# Quake 1 Shareware start hub or E1M1
./dist/bloodquake --play --pak assets/pak0.pak --map start
./dist/bloodquake --play --pak assets/pak0.pak --map e1m1

# Single 80x25 truecolor half-block ANSI preview frame
./dist/bloodquake --demo-ansi --pak assets/pak0.pak --map e1m1
```

### 4. Run Locally in the Browser

```sh
# Optional: auto-load Shareware pak0.pak in local dev (gitignored)
mkdir -p web/assets && cp assets/pak0.pak web/assets/pak0.pak

python3 -m http.server -d web 8080
# Open http://localhost:8080/
```

Without `web/assets/pak0.pak`, the browser host starts in the built-in demo level; drop any Quake 1 `pak0.pak` onto the window or click **Open .PAK** to switch to `start` and `e1m1`–`e1m8`. All paths in `web/` are relative (`./`) for subpath deployments.

---

## Verification & Benchmarks

Verified on Blood `0.0.30` (`--release`), darwin arm64 (Apple Silicon), Node.js:

### Verification Summary

| Check | Command | Result |
| --- | --- | --- |
| Static check & lint | `blood check --all-errors && blood lint` | 0 errors, 0 lint findings |
| Unit tests | `blood test` | 69/69 pass |
| Zero-import Wasm check | `./scripts/build.sh --release` | 0 host imports (`29` exports, ABI v1) |
| Native == Wasm parity | `node ./parity/run.mjs` | 54/54 pass (0 pixel diffs across demo, `start`, and `e1m1`–`e1m8`) |

`parity/run.mjs` checks zero Wasm imports, ABI contract, exact Native CLI (`--headless`) == Wasm 320×200 RGBA SHA-256 and status JSON parity, non-trivial frame quality and camera motion distinctness, multi-step Shareware playthroughs (doors, lifts, buttons, `start` to `e1m1` level transition, combat, boss encounter, water exit, sub-tick interpolation), `pak0.pak` audio decoding (`87/87` SFX / `153` WAVs + `16/16` ambience loops), and boot/tick/render parity across all 9 Shareware maps.

### Release Artifact Sizes

| Artifact | Raw | `gzip -9` | `brotli -11` | Notes |
| --- | ---: | ---: | ---: | --- |
| `dist/bloodquake` | 898,887 B (877.8 KiB) | 452,290 B (441.7 KiB) | 347,729 B (339.6 KiB) | Native CLI (`arm64`, Blood `0.0.30 --release`) |
| `dist/bloodquake.wasm` | 687,308 B (671.2 KiB) | 244,413 B (238.7 KiB) | 189,683 B (185.2 KiB) | 0 host imports, `caps: []`, 0 `unsafe` |

### Persistent Wasm Frame Times

Measured via `node ./parity/run.mjs` (60 frames after 5 warmup frames, 320×200 RGBA software step + render in Node.js V8, Blood `0.0.30 --release`):

| Map | Init | Step + Render | Throughput |
| --- | ---: | ---: | ---: |
| Built-in `demo` | 2.1 ms | 0.39 ms/frame | 2,577 FPS |
| Shareware `start` | 7.8 ms | 1.34 ms/frame | 744 FPS |
| Shareware `e1m1` | 17.1 ms | 1.22 ms/frame | 819 FPS |

### Scope & Limitations

- Targets the built-in demo map and Quake 1 Shareware (`pak0.pak`, Episode 1 `start` and `e1m1`–`e1m8`). Registered Episodes 2–4 maps, mods, and custom QuakeC `progs.dat` bytecode are not implemented; game logic is written directly in Blood.
- Renders a fixed 320×200 software framebuffer (upscaled to 4:3 in the browser host and downsampled to half-block ANSI cells in the terminal host).
- Single-player only; networking, savegame persistence, and demo `.dem` recording/playback are out of scope.
- Built with Blood `0.0.30`, an early pre-alpha compiler; see [SECURITY.md](SECURITY.md) for toolchain notes.

---

## Architecture

```mermaid
flowchart LR
  PAK["pak0.pak or Built-In Demo\n(in-memory bytes, zero I/O)"] --> PARSE["pak.blood / bsp.blood / mdl.blood\nPACK, WAD2, BSP29, IDPO v6"]
  PARSE --> SIM["game.blood\n60 Hz Physics, AI, Weapons, SFX Ring"]
  SIM --> REND["renderer.blood\n320x200 Software 3D, Lightmaps, HUD"]
  REND --> ABI["wasm/ (caps: []) & cli/\nZero-Import Wasm / Native ANSI Host"]
```

| Path | Capabilities | Role |
| --- | --- | --- |
| `core/` | `caps: []` | Deterministic math, `PACK`/`WAD2`/BSP29/`.mdl` parsers, 320×200 software rasterizer + HUD, physics/entities/AI/weapons, SFX ring, `Engine` facade (0 `unsafe`) |
| `wasm/` | `caps: []` | Zero-import WebAssembly ABI (`bq_*` handle lifecycle, input, step, render, HUD/status JSON, SFX ring; 0 `unsafe`, 0 host imports) |
| `cli/` | `[.Stdio, .Env, .Fs, .Tty, .Clock, .Process]` | Native host: 24-bit half-block ANSI terminal player (`--play`), preview (`--demo-ansi`), scripted headless runner (`--headless`) |
| `web/` | Browser Wasm | Static HTML/JS/CSS 4:3 canvas, Web Worker Wasm runner, pointer-lock mouse-look, SOCD-safe WASD, WebAudio (`./` relative paths) |
| `parity/` | Node.js | Native == Wasm SHA-256 differential parity suite and persistent Wasm benchmark (`parity/run.mjs`) |
| `scripts/` | POSIX/Bash | Release build + zero-import verifier (`build.sh`), Shareware v1.06 fetcher (`fetch-quake-shareware.sh`), `wasm-ld` wrapper |

---

## Reference

<details>
<summary><strong>Controls (Browser &amp; Terminal)</strong></summary>

| Action | Browser (`web/`) | Native Terminal (`--play`) |
| --- | --- | --- |
| Move / Strafe | `W` `A` `S` `D` (SOCD last-input-wins) | `W` `A` `S` `D` |
| Look (Yaw / Pitch) | Pointer-lock mouse (or drag / Arrow keys) | Arrow keys / `I` `J` `K` `L` |
| Jump / Swim Up / Respawn | `Space` | `Space` |
| Fire | Left Click / `Ctrl` | `F` / `Enter` |
| Use / Activate | `E` | `E` |
| Run | `Shift` | `Shift` |
| Weapons (Axe through Thunderbolt) | `1`–`8` / Mouse Wheel | `1`–`8` |
| Scoreboard | `Tab` | `Tab` |
| Next Map | `M` (or map selector) | `M` |
| Restart (when dead) | `R` | `R` |
| Fullscreen | `F` | — |
| Pause / Release Mouse / Quit | `Esc` | `Q` / `Ctrl+C` (restores TTY) |

</details>

<details>
<summary><strong>WebAssembly Exports (ABI v1, 0 Host Imports)</strong></summary>

- **Lifecycle & Assets:** `bloodquake_abi_version`, `bq_init`, `bq_destroy`, `bq_load_pak`, `bq_load_map`, `bq_map_count`, `bq_map_list`
- **Simulation & Framebuffer:** `bq_width`, `bq_height`, `bq_fb_len`, `bq_set_input`, `bq_step`, `bq_render`, `bq_copy_fb`
- **State & Audio:** `bq_status_json`, `bq_hud_json`, `bq_sfx_count`, `bq_sfx_pop`, `bq_sfx_pop_id`, `bq_sfx_pop_vol`, `bq_sfx_pop_pan`, `bq_player_health`, `bq_player_armor`, `bq_player_ammo`
- **Runtime:** `memory`, `__wasm_call_ctors`, `blood_alloc`, `blood_free`, `__blood_last_trap_ptr`

</details>

---

## License & Assets

- Engine source code in this repository is licensed under the [MIT License](LICENSE) © 2026 İlyas Akın.
- Quake 1 Shareware data (`pak0.pak`) is © id Software and is not stored in this repository; `scripts/fetch-quake-shareware.sh` downloads it locally on demand.
