# AGENTS.md — Serverless Secret Santa

## Project Philosophy
This is a **zero-server, zero-dependency, single-file** Secret Santa web app designed around data-oriented simplicity:
- **Do not add** frameworks, bundlers, minifiers, `package.json`, external CDNs/fonts, analytics, or backend servers.
- Keep `index.html` readable and directly inspectable via View Source (gzip/Brotli on GitHub Pages already delivers it in a single TCP window).
- Default currency/locale in examples and defaults is **GBP (`£50`)**.

## Repository Map
- `index.html` — Complete application (inline CSS, inline SVG, vanilla JS). Deployed directly via GitHub Pages from `main` (`/`) at `https://stuarthighley.github.io/secret-santa/`.
- `test.mjs` — Zero-dependency Node.js invariant & statistical stress suite (extracts and executes the exact inline `<script>` from `index.html` inside `node:vm`).
- `DESIGN.md` — High-level architecture and wire-format specification.

## Non-Negotiable Invariants
1. **Hash-Only State (`location.hash`):**
   - All participant (`#s1.<b64url>`) and organizer backup (`#org.<b64url>`) payloads live strictly in the URL `#fragment` so browsers never transmit them to any server.
   - `cleanHashToken()` must strip whitespace and stray trailing punctuation copied from chat apps.
2. **Anti-Spoiler Equal-Length Padding:**
   - `buildSealedBatch()` must zero-pad all `N` serialized cards in a batch to `maxCardBytes` before sealing so every `#s1.` link in a draw has the exact same character length.
3. **Synchronous `file://`-Safe Crypto:**
   - Do **not** replace the synchronous ChaCha20 + FNV-1a integrity tag (`sealBytes`/`openBytes`) with `window.crypto.subtle` (`AES-GCM`). `crypto.subtle` is unavailable on `file://` and LAN `http://`, whereas `crypto.getRandomValues` works everywhere.
   - Maintain domain separation (`DOMAIN_CARD` vs `DOMAIN_ORG`).
4. **Binary Card Backward Compatibility:**
   - `parseCardRaw()` must continue decoding both `v1` (no date) and `v2` (2-byte `uint16` day offset since `2020-01-01`).
5. **Solver Guarantees (`solveDraw`):**
   - Supports `3 <= N <= 64` using `BigInt` bitmasks (`excludedMask`), symmetric household groups, and symmetric custom pair exclusions.
   - Tier 1A: uniform random single-loop sampling; Tier 1B: randomized Hamiltonian DFS; Tier 2: MRV general derangement fallback only when exclusions mathematically forbid a single loop.
6. **Windows Chromium `navigator.share` Crash Guard:**
   - Never expose or call `navigator.share()` on `file://` or Desktop Windows (Chromium's UWP `DataTransferManager` bridge crashes the tab with "Aw, Snap!"). Keep `supportsMobileWebShare()` gated to `http:`/`https:` + mobile OS + `navigator.canShare()`.
7. **Zero-Spoiler Organizer UX:**
   - Organizer Setup and Dispatch screens must never display plaintext pairings (only the explicit two-step **Post-Event Grand Reveal** card may decode and display the full gift chain).
   - `auditSealedBatch()` verifies the actual sealed `#s1.` tokens and returns counts/booleans only—never participant names. Keep checklist copy short and non-technical.
   - **No calendar export:** Calendar links/exports were intentionally removed because shared family calendars can expose private `#s1.` URLs.
8. **Player View & Mobile Ergonomics:**
   - Christmas stationery theme (`body.player-mode`) + pure-CSS snowfall + `<canvas>` gold-foil scratch-off reveal apply **only** to the `#s1.` player view.
   - Keep `input`/`select` at `font-size: 16px` under `@media (max-width: 620px)` to prevent iOS Safari auto-zoom, and keep `touch-action: none` on `#scratchCanvas`.

## Testing & Deployment
Run the full stress suite (~41,000+ draws, chi-square uniformity, pairwise couple uniformity, `N=3..64` fuzzing, tamper rejection, and audit checks) before every commit:
```powershell
node test.mjs
```

Deploying is just pushing to `main` (GitHub Pages publishes automatically in ~30–60s). On Windows, if `git push` hangs on a hidden credential prompt, run with `gh auth setup-git` and `$env:GIT_TERMINAL_PROMPT='0'`:
```powershell
$env:GIT_TERMINAL_PROMPT='0'; git push origin main
```
