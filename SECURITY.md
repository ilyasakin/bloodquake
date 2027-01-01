# Security Policy

## Scope & Architecture

`bloodquake` compiles its entire Quake 1 engine — `PACK` (`.pak`), `WAD2`, BSP29, and IDPO v6 `.mdl` parsers, 320×200 software 3D rasterizer, physics, monster AI, weapons, and audio event ring (`core/` and `wasm/`) — in pure Blood with:

- **`caps: []` (Zero Capabilities):** Compile-time verified zero host syscalls in `core/` and `wasm/`. The engine has no network, filesystem, process, clock, or environment capabilities.
- **Zero `unsafe`:** No `unsafe` blocks and no `std.Unsafe` usage anywhere in `core/` or `wasm/`.
- **Zero-Import WebAssembly:** `bloodquake.wasm` compiles with `WebAssembly.Module.imports(mod).length === 0` — it cannot reach browser DOM, `fetch`, storage, `fs`, or any host API.
- **Untrusted Asset Isolation:** Because `core/` and `wasm/` lack all network and filesystem capabilities, untrusted `.pak`, `.bsp`, `.wad`, or `.mdl` input bytes cannot initiate network requests, read local files, or execute host syscalls.
- **Deterministic Output:** Stepping and rendering identical inputs and asset bytes produces byte-for-byte identical RGBA framebuffers and simulation state across native CLI and WebAssembly builds, with no host clock or randomness leaks.

> **Pre-alpha notice:** Blood (`blood-lang.org`) is an early pre-alpha compiler whose ownership checker and toolchain are still evolving. Review upstream [Blood security notes](https://github.com/anomalyco/blood/blob/dev/.github/SECURITY.md).

## Reporting a Vulnerability

1. **Preferred:** Open a private report via GitHub Security Advisories on [`ilyasakin/bloodquake`](https://github.com/ilyasakin/bloodquake/security/advisories/new).
2. **Email:** Send details and a minimal reproduction to `me@ilyasakin.dev`.
