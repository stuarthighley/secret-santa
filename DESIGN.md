# Serverless Secret Santa — High-Level Design Overview

## 1. Design Philosophy

Most Secret Santa web apps treat "shuffle `N` strings and show each person one string" like an enterprise SaaS problem: accounts, magic-link emails, databases, background queues, and megabytes of JavaScript frameworks.

None of that belongs to the problem.

At the hardware/network level, Secret Santa is:
1. **Input:** `N` participant names (`3 <= N <= 64`), optional gift notes, household/pair exclusions, and an optional compact budget (`currency` + 1-byte `uint8` limit).
2. **Transform:** Compute a random valid permutation `P` where `P[i] != i` and `(i, P[i])` is not excluded.
3. **Output:** Produce `N` opaque, equal-length URLs (`index.html#<payload>`) that the organizer sends out 1-to-1, plus an explicit **"Tap to Reveal"** gate on open.

**Actual footprint:** A single static `index.html` file (~80 KB unminified / ~20 KB gzipped, zero dependencies, zero build step, zero server, zero cookies, zero network requests after page load), including the inline Christmas stationery CSS, scratch-off `<canvas>` reveal, and SVG Grand Reveal diagram.

---

## 2. System Architecture

Because browsers **never transmit `location.hash` (`#...`) over HTTP**, a static file host (GitHub Pages, Cloudflare Pages, S3, Netlify, or `file://`) serves the exact same immutable `index.html` to everyone and sees zero participant data in server logs.

```
                      ┌─────────────────────────┐
                      │       index.html        │
                      │  (Single Static File)   │
                      └───────────┬─────────────┘
                                  │
                     Inspect window.location.hash
                                  │
        ┌─────────────────────────┼─────────────────────────┐
        ▼                         ▼                         ▼
   (Empty Hash)             (#s1.<payload>)           (#org.<payload>)
┌────────────────┐       ┌─────────────────┐       ┌──────────────────┐
│ Organizer Edit │       │  Participant    │       │ Organizer        │
│ & Draw Screen  │──────▶│  Reveal Screen  │       │ Dispatch Screen  │
└────────────────┘       └─────────────────┘       └──────────────────┘
  • Enter event            • Step 1 (Gate):          • Shows [Copy] /
  • Enter people             "For Alice —              [Share] per name
    + households             Tap to Reveal"          • Tracks sent ✓
    + gift notes           • Step 2 (Card):          • Plaintext pairs
  • Validate & solve         Shows target +            NEVER visible
                             note + budget
```

---

## 3. Data Structures (In Memory, Organizer Side)

No classes, no ORM, no nested state trees. Just flat data:

```js
// Organizer working state (only exists before/during draw)
const draftState = {
  currencyIdx: 0,                    // 1-byte currency symbol enum (0 = £, 1 = $, 2 = €, ...)
  budget:  50,                       // 1-byte uint (0..255; 0 = no budget)
  rows: [
    { name: "Alice", group: 1, note: "Likes tea" },
    { name: "Bob",   group: 1, note: "" },
    { name: "Carol", group: 2, note: "Size M socks" },
    { name: "Dave",  group: 0, note: "Sci-fi books" }
  ],                                 // group: 0 = none, >0 = Household ID (auto mutual exclusion)
  pairs:   [[0, 2]]                  // Symmetric extra exclusions: Alice (0) <-> Carol (2)
};
```

### Why flat arrays + bitmasks?
For `N <= 64` (using `BigInt` bitmasks, or `Uint32Array` for `N <= 32`), checking whether giver `i` is allowed to draw receiver `j` is a single bitwise test:
```js
const canDraw = (excludedMask[i] & (1n << BigInt(j))) === 0n;
```
Self-draws (`i === j`), household matches (`group[i] !== 0 && group[i] === group[j]`), and custom pair exclusions all compile down into the exact same `excludedMask[]` array before the solver runs. There is only **one** concept of constraint inside the solver.

---

## 4. The Solver Algorithm

Naive Secret Santa scripts make two classic mistakes:
1. **Sub-loops:** Allowing `Alice ↔ Bob` to draw each other when a single big loop (`Alice → Carol → Bob → Dave → Alice`) was possible.
2. **Ordering bias / hangs:** Picking greedily from person `0..N-1` without pre-checking impossible constraints, causing asymmetric probabilities or infinite retry loops.

### Two-Tier Solver (`solveDraw(N, excludedMask)`):

1. **Fast Feasibility Pre-Check (< 0.1 ms):**
   * Verify every giver has at least 1 valid receiver and every receiver has at least 1 valid giver.
   * Check household Pigeonhole bound: if any household has size `H` and total participants is `N`, and `H > N - H`, then at least `2H - N` members of that household *must* draw each other—fail immediately with a clear message: *"Household 'Smiths' has 4 of 6 participants; add more people outside that household."*

2. **Tier 1 — Single Hamiltonian Cycle (Preferred):**
   * **Unconstrained / Lightly Constrained Fast Path (Tier 1A):** Run up to `2,500` uniform random cyclic permutations (`Fisher-Yates` with buffered `crypto.getRandomValues` where index `0` is fixed and `order[k]` gives to `order[(k + 1) % N]`). If one satisfies `excludedMask`, return immediately. *(Mathematically 100% uniform over all valid single loops.)*
   * **Tightly Constrained Fallback (Tier 1B):** Randomized DFS Hamiltonian cycle search ordering next-hop candidates by fewest remaining options (Warnsdorff heuristic) with random tie-breaking. *(Heuristic fallback—not strictly uniform, only runs when rejection sampling misses.)*

3. **Tier 2 — General Derangement Fallback (Sub-loops allowed only if forced):**
   * Only runs if **zero** single-loop cycles exist mathematically under the user's custom exclusions.
   * Solves bipartite matching / randomized backtracking with most-constrained-giver-first (`MRV` heuristic) so even pathological valid graphs solve instantaneously. *(Heuristic fallback—not strictly uniform.)*

---

## 5. Binary Wire Format & Anti-Spoiler Packing (`#s1.<base64url>`)

### Subtle Leak Prevention: Equal-Length Padding
If Bob has an empty gift note and Carol has a 150-byte wishlist, naive encoding makes the link for *whoever drew Carol* visibly longer than the link for *whoever drew Bob*. When the organizer pastes links into texts, URL length leaks who got Carol.

**Fix:** During batch generation, serialize all `N` plaintext cards first, find `maxCardBytes` across the batch, and **zero-pad every card to `maxCardBytes`** before obfuscation. Every single link in a batch has the **exact same character count**.

### Binary Card Layout (Before Obfuscation)
Strings are UTF-8 encoded via `TextEncoder` with `u8` / `u16` byte lengths (no JSON key overhead):

```
Offset  Size   Field
──────  ─────  ─────────────────────────────────────────────
0       1      Version byte (0x03)
1       1      currencyIdx (uint8 index into CURRENCIES)
2       1      budget (uint8, 0..255; 0 = no budget)
3       1      giverLen (B1, max 16)
4..     B1     giverName UTF-8 bytes (max 16 bytes)
..      1      receiverLen (B2, max 16)
..      B2     receiverName UTF-8 bytes (max 16 bytes)
..      1      noteLen (B3, max 32)
..      B3     receiverNote UTF-8 bytes (max 32 bytes)
..      pad    0x00 padding bytes up to batch maxCardBytes
```

### Envelope & Anti-Spoiler Stream Mixing
Why **not** `window.crypto.subtle` (`AES-GCM`)?
1. The decryption key lives in the same URL fragment anyway—there is no secret key separated from the ciphertext. The goal is **opacity + tamper detection** against humans, clipboard managers, and chat link-preview crawlers, not resisting an attacker who already possesses the full URL.
2. `crypto.subtle` is disabled by browsers on `file://` and plain LAN `http://192.168.x.x` ("Insecure Context"), breaking local offline testing, and forces infectious `async/await` everywhere.
3. `crypto.getRandomValues` works everywhere (`https://`, `http://`, `file://`).

**Envelope (`12 bytes overhead` + `maxCardBytes`):**
* Generate an 8-byte random seed `nonce = crypto.getRandomValues(new Uint8Array(8))`.
* Compute a 4-byte integrity tag (`FNV-1a` / `CRC32` over `nonce || plaintext`).
* XOR `plaintext || tag` with a deterministic stream cipher (`ChaCha20` / `SplitMix`-based byte stream seeded by `nonce`—~20 lines of synchronous JS).
* Prepend `nonce` and encode as URL-safe Base64 (`A-Za-z0-9-_`, no `=` padding):
  `https://example.com/#s1.<base64url(nonce || maskedPayload)>`

Typical URL size for a 10-person family exchange with notes: **~140–220 characters**—well below SMS, WhatsApp, iMessage, Slack, and Discord limits, and every link in the draw is identical in length.

### Organizer Backup Payload (`#org.<base64url>`)
To let the organizer bookmark or re-open the dispatch list on another device without storing plaintext pairings, `#org.<blob>` packs:
* `version (0x02)` + `currencyIdx (u8)` + `budget (u8)` (for the Dispatch header).
* `count (u8)` + shared `tokenByteLen (u16)` (since every sealed card in a batch is identical in size).
* `count` entries of `giverName` + raw binary `s1` token (`nonce || maskedPayload`, avoiding double-Base64 bloat).

---

## 6. UI Screens & User Flows

### Screen A: Organizer Setup (`location.hash === ""`)
* **Gift Budget:** Currency symbol dropdown + 1-byte numeric budget (`0–255`, `0` = no limit).
* **Participant Table:** Fast keyboard-first entry (`Enter` adds next row):
  * `Name` | `Household / Group pill` (e.g., click to cycle or assign Couple A, Couple B, etc.) | `Gift Note / Wishlist (optional)` | `[+ Rule]` (only if custom non-household pair exclusion is needed).
* **Live Feasibility Indicator:** Immediately warns if constraints make a draw impossible *before* clicking Generate.
* **Primary Action:** **`Lock & Generate Secret Links`**.

### Screen B: Organizer Dispatch (`#org.<blob>` + `localStorage` backup)
* Immediately discards raw pairings from memory; holds only `{ giverName, shareUrl }[]`.
* Each row shows:
  * **`Alice`** — `[ Copy Link ]` `[ Copy Message ]` (plus `[ Share… ]` strictly on iOS/Android over `http(s)` verified via `navigator.canShare`, avoiding Windows Chromium's buggy UWP `DataTransferManager` / `file://` renderer crash) + automatic **`Sent ✓`** badge so the organizer never loses track of who they already messaged.
* **Organizer Recovery:** Saves the sealed dispatch list in `localStorage` *and* offers a **`[Copy Organizer Backup Link]`** (`#org.<blob>`) so if Uncle Bob deletes his text two weeks later, the organizer can re-send Bob's link from any device—still without seeing who Bob drew.

### Screen C: Participant Gate & Reveal (`#s1.<blob>`)
* **Zero Open-Graph Spoilers:** Static `<meta>` tags say only `"Secret Santa Assignment"`—chat preview bots cannot execute JS or read `#s1...`, and even headless previewers only hit the Gate screen.
* **Step 1 — Anti-Accident Gate:**
  * Displays `"Secret Santa"`, optional compact budget pill (e.g. `£50 budget`), and asks:
    > **"For Alice"**
    > *(If you are not Alice, close this tab now!)*
    > **`[ Open Envelope & Reveal ]`**
  * Protects the organizer if they accidentally tap a link instead of copying it!
* **Step 2 — Reveal Card:**
  * Shows **`receiverName`** (under scratch-off gold foil), optional **`budget`**, and **`receiverNote`** (wishlist/sizes).
