# Security Policy

## Scope & Architecture

`bloodquake` compiles its core Quake 1 `.pak`/BSP29/MDL/QuakeC engine (`core/`) and WebAssembly target (`wasm/`) in pure Blood with `caps: []` (compile-time proven zero host syscalls) and zero `unsafe` blocks.

> **Pre-alpha notice:** Blood (`blood-lang.org`) is an early pre-alpha compiler whose ownership checker and toolchain are still evolving. Review upstream [Blood security notes](https://github.com/anomalyco/blood/blob/dev/.github/SECURITY.md).

## Reporting a Vulnerability

1. **Preferred:** Open a private report via GitHub Security Advisories on [`ilyasakin/bloodquake`](https://github.com/ilyasakin/bloodquake/security/advisories/new).
2. **Email:** Send details and a minimal reproduction to `ashnwor@gmail.com`.
