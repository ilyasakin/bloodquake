# bloodquake

A **pure Blood (`caps: []`, zero `unsafe`) Quake 1 `.pak` / BSP29 3D engine** compiling from one codebase into a native ANSI terminal host and zero-import WebAssembly (`ilyasakin.dev/bloodquake`).

> First DOOM (`blooddoom`). Now Quake.

## Architecture

- `core/` (`caps: []`, zero `unsafe`): `.pak` archive reader, BSP29 parser + PVS visibility, true 3D perspective-correct textured software rasterizer with lightmaps, `.mdl` alias models, player physics (bunnyhopping / air-strafing / swimming / doors / lifts), QuakeC / entity simulation, and WAV/SFX event ring.
- `wasm/` (`caps: []`, zero `unsafe`): Zero-import WebAssembly (`--target wasm32-unknown-unknown --emit cdylib`) exporting framebuffer, input, and audio ring buffers.
- `cli/`: Native host for deterministic headless verification and ANSI terminal playback.
- `web/`: Browser canvas + WebAudio host supporting Quake Shareware (`pak0.pak`) and drag-and-drop `.pak` files.
