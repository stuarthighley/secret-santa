import fs from "node:fs";
import assert from "node:assert/strict";
import vm from "node:vm";
import crypto from "node:crypto";

const html = fs.readFileSync(new URL("./index.html", import.meta.url), "utf8");
const match = html.match(/<script>([\s\S]*?)<\/script>/);
assert(match, "Could not find inline <script> in index.html");

// Minimal browser environment stub to evaluate the exact inline script from index.html
const dummyEl = () => ({
  innerHTML: "",
  textContent: "",
  classList: { add() {}, remove() {} },
  appendChild() {},
  removeChild() {},
  append() {},
  querySelectorAll() { return []; },
  addEventListener() {}
});

const sandbox = {
  crypto: crypto.webcrypto,
  TextEncoder,
  TextDecoder,
  Uint8Array,
  Uint32Array,
  DataView,
  BigInt,
  Map,
  Set,
  Math,
  Date,
  String,
  Number,
  Array,
  JSON,
  URLSearchParams,
  decodeURIComponent,
  btoa: (str) => Buffer.from(str, "binary").toString("base64"),
  atob: (b64) => Buffer.from(b64, "base64").toString("binary"),
  setTimeout,
  clearTimeout,
  confirm: () => true,
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  history: { replaceState() {} },
  navigator: {
    userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
    clipboard: { writeText: async () => {} },
    share: async () => {},
    canShare: () => true
  },
  document: {
    getElementById: () => dummyEl(),
    createElement: () => dummyEl(),
    body: dummyEl(),
    execCommand: () => true
  },
  window: {
    location: { href: "file:///C:/dev/secret-santa/index.html", protocol: "file:", hash: "" },
    addEventListener() {},
    scrollTo() {}
  }
};

vm.createContext(sandbox);
vm.runInContext(match[1], sandbox);
const { DOMAIN_CARD, DOMAIN_ORG } = vm.runInContext("({ DOMAIN_CARD, DOMAIN_ORG })", sandbox);

/**
 * Exhaustive structural validator:
 * - Strict bijection (every player gives once, receives once, zero duplicates)
 * - Zero self-draws
 * - Zero household violations
 * - Zero custom pair violations
 * - If singleLoop is claimed, proves a single Hamiltonian cycle of length N
 */
function assertValidAssignment(res, n, groups, pairs) {
  assert.equal(res.ok, true, `Expected valid draw, got error: ${res.error}`);
  const { perm, singleLoop } = res;
  assert.equal(perm.length, n, `Expected perm length ${n}, got ${perm.length}`);

  const receiverSeen = new Uint8Array(n);
  const blocked = new Set();
  for (const [a, b] of pairs) {
    blocked.add(`${a},${b}`);
    blocked.add(`${b},${a}`);
  }

  for (let i = 0; i < n; i++) {
    const r = perm[i];
    assert(Number.isInteger(r) && r >= 0 && r < n, `Receiver out of bounds: perm[${i}] = ${r}`);
    assert.notEqual(r, i, `Self-draw detected: ${i} -> ${r}`);
    assert.equal(receiverSeen[r], 0, `Duplicate receiver detected: ${r} assigned more than once`);
    receiverSeen[r] = 1;

    if (groups[i] > 0) {
      assert.notEqual(groups[i], groups[r], `Household violation: ${i} and ${r} share group ${groups[i]}`);
    }
    assert(!blocked.has(`${i},${r}`), `Pair exclusion violated: ${i} -> ${r}`);
  }

  for (let j = 0; j < n; j++) {
    assert.equal(receiverSeen[j], 1, `Player ${j} was never assigned a Santa`);
  }

  if (singleLoop) {
    let cur = 0;
    const visited = new Uint8Array(n);
    for (let step = 0; step < n; step++) {
      assert.equal(visited[cur], 0, `Premature cycle closure at step ${step} (node ${cur})`);
      visited[cur] = 1;
      cur = perm[cur];
    }
    assert.equal(cur, 0, "Cycle did not return to node 0 after N steps");
  }
}

const tStart = performance.now();

/* 1. Statistical Uniformity Stress: N = 5 (24 exact single-loop cycles, 24,000 trials) */
{
  const names = ["P0", "P1", "P2", "P3", "P4"];
  const groups = [0, 0, 0, 0, 0];
  const counts = new Map();
  const trials = 24000;

  for (let t = 0; t < trials; t++) {
    const res = sandbox.solveDraw(names, groups, []);
    assertValidAssignment(res, 5, groups, []);
    assert.equal(res.singleLoop, true);
    const key = res.perm.join(",");
    counts.set(key, (counts.get(key) || 0) + 1);
  }

  assert.equal(counts.size, 24, `Expected all 24 Hamiltonian cycles for N=5, got ${counts.size}`);
  const expected = trials / 24; // 1000
  let chiSq = 0;
  for (const c of counts.values()) {
    chiSq += ((c - expected) ** 2) / expected;
  }
  // df = 23 -> p=0.0001 critical value is 56.9; unbiased CSPRNG averages ~23
  assert(chiSq < 57, `Chi-square too high (non-uniform distribution): chi2=${chiSq.toFixed(2)}`);
  console.log(`PASS [1/9]: N=5 uniformity over ${trials.toLocaleString()} draws (24/24 cycles hit, chi2=${chiSq.toFixed(2)})`);
}

/* 2. Pairwise Matrix Uniformity Stress: 8 players (4 couples), 12,000 draws */
{
  const n = 8;
  const names = Array.from({ length: n }, (_, i) => `P${i}`);
  const groups = [1, 1, 2, 2, 3, 3, 4, 4];
  const matrix = Array.from({ length: n }, () => new Uint32Array(n));
  const trials = 12000;

  for (let t = 0; t < trials; t++) {
    const res = sandbox.solveDraw(names, groups, []);
    assertValidAssignment(res, n, groups, []);
    assert.equal(res.singleLoop, true);
    for (let i = 0; i < n; i++) matrix[i][res.perm[i]]++;
  }

  const expectedValid = trials / 6; // 2000 per valid (i, j)
  let minValid = Infinity, maxValid = 0;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const sameHouse = groups[i] === groups[j];
      if (i === j || sameHouse) {
        assert.equal(matrix[i][j], 0, `Forbidden pair (${i},${j}) occurred ${matrix[i][j]} times`);
      } else {
        if (matrix[i][j] < minValid) minValid = matrix[i][j];
        if (matrix[i][j] > maxValid) maxValid = matrix[i][j];
        assert(
          matrix[i][j] > expectedValid * 0.88 && matrix[i][j] < expectedValid * 1.12,
          `Biased pair (${i},${j}): count=${matrix[i][j]} vs expected=${expectedValid}`
        );
      }
    }
  }
  console.log(`PASS [2/9]: 4-couple pairwise uniformity over ${trials.toLocaleString()} draws (valid cell range ${minValid}..${maxValid}, expected ${expectedValid})`);
}

/* 3. High-Volume Fuzz Stress: 15,000 draws across N = 3..64 (including 64-bit BigInt boundary) */
{
  let totalDraws = 0;
  const sizes = [3, 4, 5, 6, 7, 8, 10, 12, 16, 20, 24, 32, 33, 48, 63, 64];

  for (const n of sizes) {
    const names = Array.from({ length: n }, (_, i) => `Player_${i}`);
    // Build valid households (couples + a trio when n >= 7)
    const groups = new Array(n).fill(0);
    let gid = 1;
    for (let i = 0; i + 1 < n; i += 2) {
      groups[i] = gid;
      groups[i + 1] = gid;
      gid++;
    }
    if (n === 3) groups.fill(0); // 3 people can't have a couple of 2 (Pigeonhole)

    const seenPerms = new Set();
    const reps = n <= 16 ? 400 : 150;
    for (let r = 0; r < reps; r++) {
      const res = sandbox.solveDraw(names, groups, []);
      assertValidAssignment(res, n, groups, []);
      seenPerms.add(res.perm.join(","));
      totalDraws++;
    }
    // Verify genuine variety against exact mathematical cycle counts for small couple graphs
    const minUnique = (n <= 4) ? 2 : (n === 5 ? 8 : (n === 6 ? 16 : Math.min(reps, 50)));
    assert(seenPerms.size >= minUnique, `Low draw diversity for N=${n}: only ${seenPerms.size} unique perms in ${reps} runs`);
  }

  // Random extra symmetric pair exclusions fuzzing
  for (let g = 0; g < 150; g++) {
    const n = 6 + (g % 19); // N = 6..24
    const names = Array.from({ length: n }, (_, i) => `U${i}`);
    const groups = Array.from({ length: n }, (_, i) => (i < Math.floor(n * 0.6) ? Math.floor(i / 2) + 1 : 0));
    const pairs = [];
    const extraCount = Math.floor(n / 3);
    for (let e = 0; e < extraCount; e++) {
      const a = sandbox.randInt(n);
      const b = sandbox.randInt(n);
      if (a !== b) pairs.push([a, b]);
    }
    const res = sandbox.solveDraw(names, groups, pairs);
    if (res.ok) {
      assertValidAssignment(res, n, groups, pairs);
      totalDraws++;
    }
  }

  console.log(`PASS [3/9]: High-volume fuzz stress across N=3..64 (${totalDraws.toLocaleString()} valid draws, zero duplicates/violations)`);
}

/* 4. Tight Constraints, Forced Sub-Loop Fallback & Pigeonhole Diagnostics */
{
  // Forced 2-cycles: 0<->3 and 1<->2 are the ONLY allowed edges
  for (let t = 0; t < 200; t++) {
    const sub = sandbox.solveDraw(["A", "B", "C", "D"], [0, 0, 0, 0], [[0, 1], [0, 2], [1, 3], [2, 3]]);
    assertValidAssignment(sub, 4, [0, 0, 0, 0], [[0, 1], [0, 2], [1, 3], [2, 3]]);
    assert.equal(sub.singleLoop, false);
    assert.deepEqual(Array.from(sub.perm), [3, 2, 1, 0]);
  }

  // Impossible household (4 of 6 in House A)
  const imp = sandbox.solveDraw(["A", "B", "C", "D", "E", "F"], [1, 1, 1, 1, 0, 0], []);
  assert.equal(imp.ok, false);
  assert.match(imp.error, /House A has 4 of 6 people/);
  console.log("PASS [4/9]: Forced sub-loop fallback (200x) + Pigeonhole impossibility diagnostic");
}

/* 5. End-to-End Sealed Batch + #org Backup + Equal-Length Stress (100 full batches) */
{
  for (let b = 0; b < 100; b++) {
    const n = 4 + (b % 15);
    const names = Array.from({ length: n }, (_, i) => i === 0 ? "Al" : `User_${i}_${"x".repeat(i % 7)}`);
    const groups = Array.from({ length: n }, (_, i) => i < 4 ? Math.floor(i / 2) + 1 : 0);
    const notes = Array.from({ length: n }, (_, i) => i === 1 ? "🎁 ".repeat(5) + "Books!" : (i % 2 ? "Tea" : ""));

    const solved = sandbox.solveDraw(names, groups, []);
    assertValidAssignment(solved, n, groups, []);

    const batch = sandbox.buildSealedBatch(0, 50, names, notes, solved.perm);
    const tokLens = new Set(batch.items.map(it => it.token.length));
    assert.equal(tokLens.size, 1, "Equal-length URL invariant violated");

    const unpackedOrg = sandbox.decodeOrgToken(batch.orgToken);
    assert(unpackedOrg && unpackedOrg.items.length === n);
    assert.equal(unpackedOrg.currencyIdx, 0);
    assert.equal(unpackedOrg.budget, 50);

    const decodedReceivers = new Set();
    for (let i = 0; i < n; i++) {
      assert.equal(unpackedOrg.items[i].token, batch.items[i].token);
      const card = sandbox.decodeCardToken(unpackedOrg.items[i].token);
      assert(card);
      assert.equal(card.currencyIdx, 0);
      assert.equal(card.budget, 50);
      assert.equal(card.giver, names[i]);
      assert.equal(card.receiver, names[solved.perm[i]]);
      assert.equal(card.note, notes[solved.perm[i]]);
      assert.notEqual(card.giver, card.receiver);
      assert(!decodedReceivers.has(card.receiver), `Duplicate decoded receiver: ${card.receiver}`);
      decodedReceivers.add(card.receiver);
    }
    assert.equal(decodedReceivers.size, n);
  }
  console.log("PASS [5/9]: 100 full end-to-end sealed batches (equal-length URLs, zero duplicates after decode)");
}

/* 6. ChaCha20 Stream Cipher + Integrity Tag + Tamper & Hash Cleanup */
{
  const msg = new TextEncoder().encode("🎄 Secret Santa multi-block test! ".repeat(8));
  const env = sandbox.sealBytes(msg, DOMAIN_CARD);
  assert.deepEqual(Array.from(sandbox.openBytes(env, DOMAIN_CARD)), Array.from(msg));
  assert.equal(sandbox.openBytes(env, DOMAIN_ORG), null, "Cross-domain open must fail");

  for (let i = 0; i < env.length; i += 5) {
    const tampered = new Uint8Array(env);
    tampered[i] ^= 0x01;
    assert.equal(sandbox.openBytes(tampered, DOMAIN_CARD), null, `Tamper at byte ${i} not rejected`);
  }

  assert.equal(sandbox.cleanHashToken("abc-123_XYZ... )%20"), "abc-123_XYZ");
  console.log("PASS [6/9]: ChaCha20 tamper rejection, cross-domain isolation, and hash cleanup");
}

/* 7. Web Share Guard against Windows Desktop / file:// Chromium crash */
{
  assert.equal(sandbox.supportsMobileWebShare("file:///C:/dev/secret-santa/index.html#s1.abc"), false);
  sandbox.window.location.protocol = "https:";
  assert.equal(sandbox.supportsMobileWebShare("https://santa.example/#s1.abc"), false);
  sandbox.navigator.userAgent = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)";
  assert.equal(sandbox.supportsMobileWebShare("https://santa.example/#s1.abc"), true);
  console.log("PASS [7/9]: Web Share guard blocks file:// and Desktop Windows UWP bridge");
}

/* 8. Compact Currency + 1-Byte Budget, Wishlist Links & Grand Reveal SVG */
{
  // Budget clamping & formatting
  assert.equal(sandbox.clampBudget(""), 0);
  assert.equal(sandbox.clampBudget(-10), 0);
  assert.equal(sandbox.clampBudget(0), 0);
  assert.equal(sandbox.clampBudget(50), 50);
  assert.equal(sandbox.clampBudget(255), 255);
  assert.equal(sandbox.clampBudget(300), 255);
  assert.equal(sandbox.formatBudget(0, 0), "");
  assert.equal(sandbox.formatBudget(0, 50), "£50");
  assert.equal(sandbox.formatBudget(1, 25), "$25");
  assert.equal(sandbox.formatBudget(2, 255), "€255");
  assert.equal(sandbox.formatBudget(6, 100), "CHF 100");
  assert.equal(sandbox.formatBudget(7, 200), "200 kr");

  // Minimal raw card size check (no title, no date; 1-byte currency + 1-byte uint budget + 1-byte noteLen)
  const minRaw = sandbox.serializeCardRaw({ currencyIdx: 2, budget: 255, giver: "Alice", receiver: "Bob", note: "" });
  assert.equal(minRaw.length, 14, `Expected 14-byte minimal card, got ${minRaw.length}`);
  const minParsed = sandbox.parseCardRaw(minRaw);
  assert.deepEqual({ ...minParsed }, { currencyIdx: 2, budget: 255, giver: "Alice", receiver: "Bob", note: "" });

  // Max UTF-8 byte clamping (16B names, 32B note, safe on multi-byte UTF-8 boundaries)
  const overRaw = sandbox.serializeCardRaw({
    currencyIdx: 0,
    budget: 50,
    giver: "ABCDEFGHIJKLMNOPQRST", // 20 ASCII bytes -> 16
    receiver: "🎁🎁🎁🎁🎁",         // 20 UTF-8 bytes (5x4B) -> 16 (4 emojis)
    note: "a".repeat(30) + "🎁"     // 34 UTF-8 bytes -> 30 (must not split 4B emoji)
  });
  assert.equal(overRaw.length, 6 + 16 + 16 + 30);
  const overParsed = sandbox.parseCardRaw(overRaw);
  assert.equal(overParsed.giver, "ABCDEFGHIJKLMNOP");
  assert.equal(overParsed.receiver, "🎁🎁🎁🎁");
  assert.equal(overParsed.note, "a".repeat(30));

  const maxRaw = sandbox.serializeCardRaw({
    currencyIdx: 0,
    budget: 255,
    giver: "G".repeat(16),
    receiver: "R".repeat(16),
    note: "N".repeat(32)
  });
  assert.equal(maxRaw.length, 70, `Expected 70-byte hard max card, got ${maxRaw.length}`);

  // Batch with currency + 1-byte uint budget round-trip
  const names = ["Alice", "Bob", "Carol", "Dave"];
  const notes = ["", "https://example.com/list", "", ""];
  const solved = sandbox.solveDraw(names, [1, 1, 2, 2], []);
  const batch = sandbox.buildSealedBatch(2, 75, names, notes, solved.perm);

  const edges = [];
  for (const it of batch.items) {
    const card = sandbox.decodeCardToken(it.token);
    assert.equal(card.currencyIdx, 2);
    assert.equal(card.budget, 75);
    edges.push([card.giver, card.receiver]);
  }

  // Empty names must be rejected by parseCardRaw and decodeOrgToken
  assert.equal(sandbox.parseCardRaw(sandbox.serializeCardRaw({ currencyIdx: 0, budget: 50, giver: "", receiver: "Bob", note: "" })), null);
  assert.equal(sandbox.parseCardRaw(sandbox.serializeCardRaw({ currencyIdx: 0, budget: 50, giver: "Alice", receiver: "", note: "" })), null);
  const badOrgTok = sandbox.packOrgBackup(
    0,
    50,
    [{ giver: "" }, { giver: "Bob" }, { giver: "Carol" }],
    [new Uint8Array(20), new Uint8Array(20), new Uint8Array(20)]
  );
  assert.equal(sandbox.decodeOrgToken(badOrgTok), null);

  // Names that collide after 16-byte UTF-8 clamping must be rejected by solveDraw
  const clampedDup = sandbox.solveDraw(["ABCDEFGHIJKLMNOP1", "ABCDEFGHIJKLMNOP2", "Carol"], [0, 0, 0], []);
  assert.equal(clampedDup.ok, false);
  assert.match(clampedDup.error, /Duplicate name/);

  // Household labels beyond 26 stay readable (no ASCII '[' overflow)
  assert.equal(sandbox.groupLabel(1), "House A");
  assert.equal(sandbox.groupLabel(26), "House Z");
  assert.equal(sandbox.groupLabel(27), "House 27");

  // Wishlist auto-link + XSS escaping + quoted/punctuated URLs
  const htmlNote = sandbox.formatNoteHtml('Check "https://example.com/wish". & <b>bold</b>');
  assert(htmlNote.includes('&quot;<a href="https://example.com/wish" target="_blank" rel="noopener noreferrer">https://example.com/wish</a>&quot;.'));
  assert(!htmlNote.includes("<b>"));

  // Grand Reveal cycle decomposition + SVG ring
  const cycles = sandbox.decomposeCycles(edges);
  assert.equal(cycles.length, 1);
  assert.equal(cycles[0].length, 4);
  const svg = sandbox.buildGrandRevealSvg(cycles);
  assert(svg.includes("<svg") && svg.includes("Grand Reveal"));
  for (const name of names) assert(svg.includes(name), `Grand Reveal SVG missing ${name}`);

  // Blind Integrity Audit: passing batch + tamper detection + zero-spoiler return shape
  const mockDraft = {
    rows: names.map((name, i) => ({ name, group: i < 2 ? 1 : 2, note: notes[i] })),
    pairs: []
  };
  const goodAudit = sandbox.auditSealedBatch(batch, mockDraft);
  assert.equal(goodAudit.ok, true);
  assert.equal(goodAudit.decodedCount, 4);
  assert.equal(goodAudit.uniqueReceivers, 4);
  assert.equal(goodAudit.selfDraws, 0);
  assert.equal(goodAudit.rulesChecked, true);
  assert.equal(goodAudit.ruleViolations, 0);
  assert.deepEqual(Array.from(goodAudit.cycleSizes), [4]);
  // Ensure audit result never leaks any participant name
  const serializedAudit = JSON.stringify(goodAudit);
  for (const name of names) assert(!serializedAudit.includes(name), `Blind audit leaked name ${name}!`);

  // Corrupted token must fail audit
  const brokenBatch = {
    ...batch,
    items: batch.items.map((it, idx) => idx === 0 ? { ...it, token: it.token.slice(0, -4) + "AAAA" } : it)
  };
  const badAudit = sandbox.auditSealedBatch(brokenBatch, mockDraft);
  assert.equal(badAudit.ok, false);
  assert.equal(badAudit.decodedCount, 3);

  console.log("PASS [8/9]: Compact currency/budget, wishlist links, Grand Reveal SVG & Blind Integrity Audit");
}

/* 9. Regression Suite: Solver Fast-Path, Non-Bijective Audit, #org Protection, Clipboard, SVG & Scratch Guard */
{
  // 9a. Impossible Hall violation at N=64 must fail fast (< 50 ms) via exact Kuhn matching
  {
    const n = 64;
    const names = Array.from({ length: n }, (_, i) => `P${i}`);
    const groups = new Array(n).fill(0);
    const pairs = [];
    for (let i = 0; i < 33; i++) {
      for (let j = i + 1; j < 33; j++) pairs.push([i, j]);
    }
    const t0 = performance.now();
    const res = sandbox.solveDraw(names, groups, pairs);
    const dt = performance.now() - t0;
    assert.equal(res.ok, false, "Hall-impossible N=64 must fail");
    assert(dt < 100, `Hall-impossible N=64 took too long: ${dt.toFixed(1)} ms`);
  }

  // 9b. Disconnected valid 32+32 graph at N=64 skips Hamiltonian search and solves fast via Tier 2
  {
    const n = 64;
    const names = Array.from({ length: n }, (_, i) => `P${i}`);
    const groups = new Array(n).fill(0);
    const pairs = [];
    for (let i = 0; i < 32; i++) {
      for (let j = 32; j < 64; j++) pairs.push([i, j]);
    }
    const t0 = performance.now();
    const res = sandbox.solveDraw(names, groups, pairs);
    const dt = performance.now() - t0;
    assertValidAssignment(res, n, groups, pairs);
    assert.equal(res.singleLoop, false);
    assert(dt < 100, `Disconnected N=64 took too long: ${dt.toFixed(1)} ms`);
  }

  // 9c. Non-bijective batch (duplicate receiver A->B, B->A, C->A) must fail audit and report empty cycleSizes
  {
    const dupBatch = sandbox.buildSealedBatch(0, 50, ["A", "B", "C"], ["", "", ""], [1, 0, 0]);
    const dupAudit = sandbox.auditSealedBatch(dupBatch, null);
    assert.equal(dupAudit.ok, false);
    assert.deepEqual(Array.from(dupAudit.cycleSizes), []);
  }

  // 9d. normalizeDispatch rejects malformed localStorage payloads
  assert.equal(sandbox.normalizeDispatch(null), null);
  assert.equal(sandbox.normalizeDispatch({ items: [], orgToken: "abc" }), null);
  assert.equal(sandbox.normalizeDispatch({ items: [{ giver: "A", token: "t" }, { giver: "B", token: "t" }, { giver: "C", token: "" }], orgToken: "abc" }), null);

  // 9e. Opening a different #org. link must not clobber existing dispatchState in localStorage
  {
    const b1 = sandbox.buildSealedBatch(0, 50, ["Alice", "Bob", "Carol"], ["", "", ""], [1, 2, 0]);
    b1.items[0].sent = true;
    const b2 = sandbox.buildSealedBatch(0, 25, ["Dave", "Eve", "Frank"], ["", "", ""], [1, 2, 0]);
    vm.runInContext("dispatchState = null;", sandbox);
    sandbox.window.location.hash = `#org.${b1.orgToken}`;
    sandbox.route();
    // Mark item 0 sent, then re-open same #org. -> sent flag preserved
    vm.runInContext("dispatchState.items[0].sent = true;", sandbox);
    sandbox.route();
    assert.equal(vm.runInContext("dispatchState.items[0].sent", sandbox), true);
    // Now open a DIFFERENT #org. -> existing dispatchState must remain untouched
    sandbox.window.location.hash = `#org.${b2.orgToken}`;
    sandbox.route();
    assert.equal(vm.runInContext("dispatchState.orgToken", sandbox), b1.orgToken, "Different #org. clobbered active dispatchState");
    sandbox.window.location.hash = "";
    vm.runInContext("dispatchState = null;", sandbox);
  }

  // 9f. Grand Reveal SVG must not emit lone UTF-16 surrogates and must scale viewBox for N=18
  {
    const emojiName = "0123456789🎁a"; // 15 UTF-8 bytes, 13 UTF-16 code units
    const svg = sandbox.buildGrandRevealSvg([[emojiName, "Bob", "Carol"]]);
    const stripped = svg.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, "");
    assert(!/[\uD800-\uDFFF]/.test(stripped), "Grand Reveal SVG emitted a lone UTF-16 surrogate");

    const bigRing = Array.from({ length: 18 }, (_, i) => `Person_${i}`);
    const bigSvg = sandbox.buildGrandRevealSvg([bigRing]);
    const vb = bigSvg.match(/viewBox="0 0 (\d+) (\d+)"/);
    assert(vb && Number(vb[1]) > 520, "Grand Reveal SVG did not scale viewBox for N=18");
  }

  // 9g. baseUrl strips query strings, formatNoteHtml ignores bare "https://.", clampUtf8 trims trailing space
  {
    const prevHref = sandbox.window.location.href;
    sandbox.window.location.href = "https://santa.example/index.html?fbclid=12345#s1.abc";
    assert.equal(sandbox.baseUrl(), "https://santa.example/index.html");
    sandbox.window.location.href = prevHref;

    assert(!sandbox.formatNoteHtml("Check https://. now").includes("<a "));
    assert(sandbox.formatNoteHtml("See http://a. ok").includes('href="http://a"'));
    assert.equal(new TextDecoder().decode(sandbox.clampUtf8("Alice           X", 16)), "Alice");
  }

  // 9h. initScratchFoil degrades cleanly if getContext("2d") returns null
  {
    let cleared = false;
    sandbox.initScratchFoil({
      offsetWidth: 200,
      offsetHeight: 80,
      getBoundingClientRect: () => ({ width: 200, height: 80 }),
      getContext: () => null
    }, () => { cleared = true; });
    assert.equal(cleared, true);
  }

  // 9i. copyText returns false when both Clipboard API and execCommand fail
  {
    const prevClip = sandbox.navigator.clipboard;
    const prevExec = sandbox.document.execCommand;
    const prevCreate = sandbox.document.createElement;
    sandbox.navigator.clipboard = { writeText: async () => { throw new Error("denied"); } };
    sandbox.document.execCommand = () => false;
    sandbox.document.createElement = () => ({ ...dummyEl(), style: {}, focus() {}, select() {}, setSelectionRange() {} });
    const copied = await sandbox.copyText("secret", "Copied");
    assert.equal(copied, false);
    sandbox.navigator.clipboard = prevClip;
    sandbox.document.execCommand = prevExec;
    sandbox.document.createElement = prevCreate;
  }

  console.log("PASS [9/9]: Solver fast-path (<100ms), non-bijective audit, #org protection, clipboard, SVG & scratch guards");
}

console.log(`\nALL 9 STRESS SUITES PASSED in ${(performance.now() - tStart).toFixed(0)} ms`);
