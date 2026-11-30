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
  console.log(`PASS [1/7]: N=5 uniformity over ${trials.toLocaleString()} draws (24/24 cycles hit, chi2=${chiSq.toFixed(2)})`);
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
  console.log(`PASS [2/7]: 4-couple pairwise uniformity over ${trials.toLocaleString()} draws (valid cell range ${minValid}..${maxValid}, expected ${expectedValid})`);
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

  console.log(`PASS [3/7]: High-volume fuzz stress across N=3..64 (${totalDraws.toLocaleString()} valid draws, zero duplicates/violations)`);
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
  console.log("PASS [4/7]: Forced sub-loop fallback (200x) + Pigeonhole impossibility diagnostic");
}

/* 5. End-to-End Sealed Batch + #org Backup + Equal-Length Stress (100 full batches) */
{
  for (let b = 0; b < 100; b++) {
    const n = 4 + (b % 15);
    const names = Array.from({ length: n }, (_, i) => i === 0 ? "Al" : `Participant_${i}_${"x".repeat(i % 7)}`);
    const groups = Array.from({ length: n }, (_, i) => i < 4 ? Math.floor(i / 2) + 1 : 0);
    const notes = Array.from({ length: n }, (_, i) => i === 1 ? "🎁 ".repeat(30) + "Long wishlist!" : (i % 2 ? "Tea" : ""));

    const solved = sandbox.solveDraw(names, groups, []);
    assertValidAssignment(solved, n, groups, []);

    const batch = sandbox.buildSealedBatch("Family Santa", "Dec 25 • £50 limit", names, notes, solved.perm);
    const tokLens = new Set(batch.items.map(it => it.token.length));
    assert.equal(tokLens.size, 1, "Equal-length URL invariant violated");

    const unpackedOrg = sandbox.decodeOrgToken(batch.orgToken);
    assert(unpackedOrg && unpackedOrg.items.length === n);

    const decodedReceivers = new Set();
    for (let i = 0; i < n; i++) {
      assert.equal(unpackedOrg.items[i].token, batch.items[i].token);
      const card = sandbox.decodeCardToken(unpackedOrg.items[i].token);
      assert(card);
      assert.equal(card.giver, names[i]);
      assert.equal(card.receiver, names[solved.perm[i]]);
      assert.equal(card.note, notes[solved.perm[i]]);
      assert.notEqual(card.giver, card.receiver);
      assert(!decodedReceivers.has(card.receiver), `Duplicate decoded receiver: ${card.receiver}`);
      decodedReceivers.add(card.receiver);
    }
    assert.equal(decodedReceivers.size, n);
  }
  console.log("PASS [5/7]: 100 full end-to-end sealed batches (equal-length URLs, zero duplicates after decode)");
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
  console.log("PASS [6/7]: ChaCha20 tamper rejection, cross-domain isolation, and hash cleanup");
}

/* 7. Web Share Guard against Windows Desktop / file:// Chromium crash */
{
  assert.equal(sandbox.supportsMobileWebShare("file:///C:/dev/secret-santa/index.html#s1.abc"), false);
  sandbox.window.location.protocol = "https:";
  assert.equal(sandbox.supportsMobileWebShare("https://santa.example/#s1.abc"), false);
  sandbox.navigator.userAgent = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)";
  assert.equal(sandbox.supportsMobileWebShare("https://santa.example/#s1.abc"), true);
  console.log("PASS [7/8]: Web Share guard blocks file:// and Desktop Windows UWP bridge");
}

/* 8. Date Embed (v2 + v1 compat), Spoiler-Free .ics Export, Wishlist Links & Grand Reveal SVG */
{
  // Date encoding round-trips & invalid date rejection
  for (const d of ["2020-01-01", "2026-12-25", "2028-02-29", "2099-12-31"]) {
    assert.equal(sandbox.decodeDateU16(sandbox.encodeDateU16(d)), d, `Date round-trip failed for ${d}`);
  }
  assert.equal(sandbox.encodeDateU16(""), 0);
  assert.equal(sandbox.encodeDateU16("2026-02-30"), 0);

  // Batch with eventDate round-trip + spoiler-free .ics check
  const names = ["Alice", "Bob", "Carol", "Dave"];
  const notes = ["", "Wishlist: https://example.com/list <script>alert(1)</script>", "", ""];
  const solved = sandbox.solveDraw(names, [1, 1, 2, 2], []);
  const batch = sandbox.buildSealedBatch("Family Santa", "£50 limit", names, notes, solved.perm, "2026-12-25");

  const edges = [];
  for (const it of batch.items) {
    const card = sandbox.decodeCardToken(it.token);
    assert.equal(card.eventDate, "2026-12-25");
    edges.push([card.giver, card.receiver]);

    const ics = sandbox.buildIcsContent(card, `https://santa.example/#s1.${it.token}`);
    assert(ics.includes("BEGIN:VCALENDAR"));
    assert(ics.includes("DTSTART;VALUE=DATE:20261225"));
    assert(ics.includes("DTEND;VALUE=DATE:20261226"));
    assert(ics.includes("TRIGGER:-P7D"));
    assert(ics.includes(`#s1.${it.token}`));
    assert(!ics.includes(card.receiver), "ICS file must never leak receiver name!");

    const gcal = sandbox.buildGoogleCalendarUrl(card, `https://santa.example/#s1.${it.token}`);
    assert(gcal.startsWith("https://calendar.google.com/calendar/render?"));
    assert(gcal.includes("20261225%2F20261226"));
    assert(!gcal.includes(card.receiver), "Google Calendar URL must never leak receiver name!");

    const ocal = sandbox.buildOutlookCalendarUrl(card, `https://santa.example/#s1.${it.token}`);
    assert(ocal.startsWith("https://outlook.live.com/calendar/0/action/compose?"));
    assert(ocal.includes("startdt=2026-12-25") && ocal.includes("enddt=2026-12-26"));
    assert(!ocal.includes(card.receiver), "Outlook Calendar URL must never leak receiver name!");
  }

  // Wishlist auto-link + XSS escaping
  const htmlNote = sandbox.formatNoteHtml("Check https://example.com/wish & <b>bold</b>");
  assert(htmlNote.includes('<a href="https://example.com/wish" target="_blank" rel="noopener noreferrer">https://example.com/wish</a>'));
  assert(!htmlNote.includes("<b>"));

  // Grand Reveal cycle decomposition + SVG ring
  const cycles = sandbox.decomposeCycles(edges);
  assert.equal(cycles.length, 1);
  assert.equal(cycles[0].length, 4);
  const svg = sandbox.buildGrandRevealSvg(cycles);
  assert(svg.includes("<svg") && svg.includes("Grand Reveal"));
  for (const name of names) assert(svg.includes(name), `Grand Reveal SVG missing ${name}`);

  console.log("PASS [8/8]: Date embed (2-byte), spoiler-free .ics export, wishlist links & Grand Reveal SVG");
}

console.log(`\nALL 8 STRESS SUITES PASSED in ${(performance.now() - tStart).toFixed(0)} ms`);
