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
2. **Minimal Binary Wire Format & Equal-Length Padding:**
   - Card format is **v3** (no event title, no exchange date): `[ver=0x03, currencyIdx:u8, budget:u8, giverLen:u8, giver, receiverLen:u8, receiver, noteLen:u8, note, 0x00 pad]`.
   - Hard UTF-8 byte caps: `MAX_NAME_BYTES = 16`, `MAX_NOTE_BYTES = 32` (hard max: `70 B` plaintext / `82 B` sealed / `110` Base64URL chars). Enforce these live on inputs (`clampUtf8Str`) and on decode (`parseCardRaw`, `decodeOrgToken`), and reject empty names.
   - Budget is a 1-byte `uint8` (`0–255`, where `0` = no limit). Clamp live on input so the UI never displays a value different from what gets encoded.
   - **`CURRENCIES` is append-only:** its array index is serialized directly as `uint8` in `#s1.` and `#org.` tokens—never reorder or insert entries in the middle.
   - Org backup format is **v2**: `[ver=0x02, currencyIdx:u8, budget:u8, count:u8, tokenLen:u16 LE, (giverLen + giver + rawToken)...]`.
   - `buildSealedBatch()` must zero-pad all `N` serialized cards in a batch to `maxCardBytes` before sealing so every `#s1.` link in a draw has the exact same character length.
3. **Synchronous `file://`-Safe Crypto:**
   - Do **not** replace the synchronous ChaCha20 + FNV-1a integrity tag (`sealBytes`/`openBytes`) with `window.crypto.subtle` (`AES-GCM`). `crypto.subtle` is unavailable on `file://` and LAN `http://`, whereas `crypto.getRandomValues` works everywhere.
   - Maintain domain separation (`DOMAIN_CARD` vs `DOMAIN_ORG`).
4. **`localStorage` Schema Versioning & State Preservation:**
   - Current keys are `ss_draft_v2` and `ss_dispatch_v2`. Always bump `LS_DISPATCH` if a wire-format change invalidates previously saved tokens so stale draws do not trigger false audit failures.
   - Validate `LS_DISPATCH` on load via `normalizeDispatch()`.
   - Opening a bookmarked `#org.` link whose `orgToken` matches the active `dispatchState` must preserve existing `Sent ✓` flags; opening a `#org.` link with a *different* `orgToken` must never silently overwrite an existing saved `dispatchState` without explicit confirmation.
5. **Solver Guarantees (`solveDraw`):**
   - Supports `3 <= N <= 64` using `BigInt` bitmasks (`allowed` / `excluded`), symmetric household groups (up to 32 houses in UI; `House A`–`House Z`, then `House 27`–`House 32`), and symmetric custom pair exclusions.
   - Exact Kuhn's augmenting-path gate (`findExactMatching`) proves feasibility in < 0.1 ms before search and backs Tier 2 so valid graphs never falsely fail; connectivity pre-check (`isGraphConnected`) skips Tier 1A/1B on disconnected graphs.
   - Tier 1A: uniform random single-loop sampling; Tier 1B: randomized Hamiltonian DFS; Tier 2: MRV general derangement fallback only when exclusions mathematically forbid a single loop.
6. **Windows Chromium `navigator.share` Crash Guard:**
   - Never expose or call `navigator.share()` on `file://` or Desktop Windows (Chromium's UWP `DataTransferManager` bridge crashes the tab with "Aw, Snap!"). Keep `supportsMobileWebShare()` gated to `http:`/`https:` + mobile OS + `navigator.canShare()`.
7. **Zero-Spoiler Organizer UX:**
   - Organizer Setup and Dispatch screens must never display plaintext pairings (only the explicit two-step **Post-Event Grand Reveal** card may decode and display the full gift chain).
   - `auditSealedBatch()` verifies the actual sealed `#s1.` tokens and returns counts/booleans only—never participant names. Keep checklist copy short and non-technical.
   - **No calendar export:** Calendar links/exports were intentionally removed because shared family calendars can expose private `#s1.` URLs.
8. **Player View, HTML Escaping & Mobile Ergonomics:**
   - Christmas stationery theme (`body.player-mode`) + pure-CSS snowfall + `<canvas>` gold-foil scratch-off reveal apply **only** to the `#s1.` player view.
   - `initScratchFoil()` must size from `offsetWidth`/`offsetHeight` (not `getBoundingClientRect()`, which is scaled during `.xmas-unwrap`), map pointer coordinates proportionally across resizes/rotations, track a single `activePointerId` (no multi-touch cross-slashing), and degrade cleanly if `getContext("2d")` returns `null`.
   - `formatNoteHtml()` must match URLs on raw text *before* HTML-escaping and strip trailing sentence punctuation so `&quot;` or `.` are never swallowed into `href`.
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
