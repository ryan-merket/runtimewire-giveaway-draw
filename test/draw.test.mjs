import test from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { canonical, digest, makePlan, validatePool, validatePlan, select, sha256,
  unbiasedTicket, validateBeacon, validatePublication, REPOSITORY } from "../core.mjs";
import { exclusiveJson, sourceDigest, verifyReceipt, main } from "../cli.mjs";

const fixture = JSON.parse(await readFile(new URL("../example-pool.json", import.meta.url)));
const sources = await sourceDigest();
const now = Date.parse("2026-01-01T00:00:00Z");
const copy = () => structuredClone(fixture);
const official = () => ({ ...copy(), campaign: "synthetic-official-protocol-test", mode: "official" });
function evidence(pool = official()) {
  const plan = makePlan(pool, sources, now);
  const signature = "12".repeat(96);
  const beacon = { round: plan.round, signature, previous_signature: "34".repeat(96),
    randomness: sha256(Buffer.from(signature, "hex")) };
  const issue = { number: 1, title: `DRAW COMMITMENT: ${pool.campaign}`, body: canonical(plan),
    created_at: "2026-01-01T00:00:01Z", updated_at: "2026-01-01T00:00:01Z",
    html_url: `https://github.com/${REPOSITORY}/issues/1` };
  const publication = { issue, matches: [issue] };
  const receipt = { schema: "runtimewire-draw-receipt-v1", plan, beacon, publication,
    result: select(pool, plan, beacon.randomness) };
  return { pool, plan, beacon, publication, receipt };
}
test("canonical hashes ignore object-key order, not array order", () => {
  assert.equal(digest({ b: 2, a: [1, 2] }), digest({ a: [1, 2], b: 2 }));
  assert.notEqual(digest([1, 2]), digest([2, 1]));
  assert.throws(() => canonical({ unsupported: undefined }));
});
test("fixture preserves the one-ticket base and 26-ticket cap", () => {
  assert.equal(validatePool(copy()), 30);
  for (const weight of [0, 27, 1.5, "2", NaN]) {
    const p = copy(); p.entries[0].weight = weight;
    assert.throws(() => validatePool(p), /Weight/);
  }
});
test("rejects empty pools, duplicates, unsorted entries and private fields", () => {
  const cases = [
    p => { p.entries = []; },
    p => { p.entries[1].id = p.entries[0].id; },
    p => { p.entries.reverse(); },
    p => { p.entries[0].email = "synthetic@example.invalid"; },
    p => { p.entries[0].id = "account-id"; },
    p => { p.entrantEmail = "synthetic@example.invalid"; },
  ];
  for (const change of cases) { const p = copy(); change(p); assert.throws(() => validatePool(p)); }
});
test("future plan binds pool, exact sources and weighted totals", () => {
  const p = copy(); const plan = makePlan(p, sources, now);
  assert.ok(Date.parse(plan.roundAt) - now >= 300000);
  validatePlan(p, plan, sources);
  for (const change of [
    q => { q.totalTickets++; }, q => { q.entrants++; }, q => { q.round++; },
    q => { q.chainHash = "0".repeat(64); }, q => { q.sourceDigest = "0".repeat(64); },
    q => { q.poolDigest = "0".repeat(64); }, q => { q.createdAt = q.roundAt; },
    q => { q.mode = "official"; }, q => { q.extra = true; },
  ]) {
    const q = structuredClone(plan); change(q); assert.throws(() => validatePlan(p, q, sources));
  }
  p.entries[0].weight++;
  assert.throws(() => validatePlan(p, plan, sources), /Pool changed/);
});
test("future freeze and insufficient preparation interval fail", () => {
  assert.throws(() => makePlan(copy(), sources, now, 1));
  const p = copy(), plan = makePlan(p, sources, now);
  p.frozenAt = plan.roundAt; plan.poolDigest = digest(p);
  assert.throws(() => validatePlan(p, plan, sources), /not frozen/);
});
test("rejection sampling rejects the biased tail rather than using modulo", () => {
  const result = unbiasedTicket(3, i => i === 0 ? "f".repeat(64) : "0".repeat(64));
  assert.deepEqual(result, { ticket: 1, counter: 1 });
  for (let i = 0; i < 30; i++) {
    assert.equal(unbiasedTicket(30, () => BigInt(i).toString(16).padStart(64, "0")).ticket, i + 1);
  }
});
test("fixed beacon produces a deterministic ticket inside the pool", () => {
  const { pool, plan, beacon } = evidence();
  const result = select(pool, plan, beacon.randomness);
  assert.deepEqual(result, select(pool, plan, beacon.randomness));
  assert.ok(result.ticket >= 1 && result.ticket <= 30);
  let first = 1;
  const expected = pool.entries.find(entry => {
    const contains = result.ticket >= first && result.ticket < first + entry.weight;
    first += entry.weight; return contains;
  });
  assert.equal(result.publicId, expected.id);
  assert.equal(result.weight, expected.weight);
});
test("beacon validation rejects wrong rounds, bad encodings and mismatched hash", () => {
  const { beacon, plan } = evidence();
  validateBeacon(beacon, plan.round);
  assert.throws(() => validateBeacon(beacon, plan.round + 1));
  for (const key of ["signature", "previous_signature", "randomness"]) {
    assert.throws(() => validateBeacon({ ...beacon, [key]: "0" }, plan.round));
  }
  assert.throws(() => validateBeacon({ ...beacon, randomness: "0".repeat(64) }, plan.round));
});
test("public commitment requires a unique matching issue published before the round", () => {
  const { publication, plan } = evidence();
  validatePublication(publication, plan);
  for (const change of [
    p => { p.issue.updated_at = plan.roundAt; },
    p => { p.issue.created_at = plan.roundAt; },
    p => { p.issue.title = "Different draw"; },
    p => { p.issue.html_url = "https://github.com/other/repo/issues/1"; },
    p => { p.issue.body = "{}"; },
    p => { p.matches = [p.issue, { number: 2 }]; },
    p => { p.matches = []; },
  ]) {
    const p = structuredClone(publication); change(p);
    assert.throws(() => validatePublication(p, plan));
  }
});
test("receipt reproduces without network and detects result tampering", () => {
  const { pool, receipt } = evidence();
  assert.deepEqual(verifyReceipt(pool, receipt, sources), receipt.result);
  receipt.result.ticket = receipt.result.ticket === 1 ? 2 : 1;
  assert.throws(() => verifyReceipt(pool, receipt, sources), /does not reproduce/);
});
test("exclusive files cannot overwrite an existing plan or receipt", async () => {
  const dir = await mkdtemp(resolve(tmpdir(), "rw-draw-test-"));
  try {
    const path = resolve(dir, "plan.json");
    await exclusiveJson(path, { first: true });
    await assert.rejects(exclusiveJson(path, { first: false }), { code: "EEXIST" });
    assert.deepEqual(JSON.parse(await readFile(path, "utf8")), { first: true });
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test("real CLI demo is offline, synthetic, successful and never an official draw", () => {
  const out = spawnSync(process.execPath, ["cli.mjs", "demo"], { cwd: new URL("..", import.meta.url), encoding: "utf8" });
  assert.equal(out.status, 0, out.stderr);
  const receipt = JSON.parse(out.stdout);
  assert.match(receipt.notice, /SYNTHETIC REHEARSAL ONLY/);
  assert.equal(receipt.plan.mode, "rehearsal");
  assert.equal(receipt.verified, true);
});
test("CLI inspect and commit work, refuse overwrite, and cannot draw rehearsal pool", async () => {
  const dir = await mkdtemp(resolve(tmpdir(), "rw-draw-cli-"));
  const cwd = new URL("..", import.meta.url);
  const run = args => spawnSync(process.execPath, ["cli.mjs", ...args], { cwd, encoding: "utf8" });
  try {
    const planPath = resolve(dir, "plan.json");
    assert.equal(run(["inspect", "--pool", "example-pool.json"]).status, 0);
    assert.equal(run(["commit", "--pool", "example-pool.json", "--plan", planPath]).status, 0);
    assert.notEqual(run(["commit", "--pool", "example-pool.json", "--plan", planPath]).status, 0);
    const failure = run(["draw", "--pool", "example-pool.json", "--plan", planPath, "--receipt", resolve(dir, "receipt.json")]);
    assert.notEqual(failure.status, 0);
    assert.match(failure.stderr, /only an official frozen pool/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test("synthetic official-protocol integration: public checks, receipt, replay and verification", async () => {
  const dir = await mkdtemp(resolve(tmpdir(), "rw-draw-synthetic-protocol-"));
  const originalFetch = globalThis.fetch;
  const originalLog = console.log;
  const { pool, plan, beacon, publication } = evidence();
  const poolPath = resolve(dir, "pool.json"), planPath = resolve(dir, "plan.json");
  const receiptPath = resolve(dir, "receipt.json");
  let requests = 0;
  try {
    await exclusiveJson(poolPath, pool); await exclusiveJson(planPath, plan);
    console.log = () => {};
    globalThis.fetch = async input => {
      requests++;
      const url = String(input);
      let value;
      if (url.endsWith("/issues/1")) value = publication.issue;
      else if (url.includes("/issues?")) value = publication.matches;
      else if (url === `https://api.github.com/repos/${REPOSITORY}`) value = { private: false };
      else if (url.includes(`/public/${plan.round}`)) value = beacon;
      else throw new Error(`Unexpected fixture request: ${url}`);
      return new Response(JSON.stringify(value), { status: 200 });
    };
    const command = () => ["draw", "--pool", poolPath, "--plan", planPath, "--commitment",
      publication.issue.html_url, "--receipt", receiptPath];
    await main(command());
    const receipt = JSON.parse(await readFile(receiptPath, "utf8"));
    assert.deepEqual(verifyReceipt(pool, receipt, sources), receipt.result);
    assert.ok(requests >= 8, "Must recheck commitment immediately before selection");
    const beforeReplay = requests;
    await main(command());
    assert.equal(requests, beforeReplay, "Replay must show the saved result without another draw");
    await main(["verify", "--pool", poolPath, "--receipt", receiptPath, "--online", "true"]);
    assert.ok(requests > beforeReplay);
    globalThis.fetch = async () => { throw new Error("simulated network failure"); };
    await assert.rejects(main(["verify", "--pool", poolPath, "--receipt", receiptPath, "--online", "true"]), /network failure/);
    assert.deepEqual(JSON.parse(await readFile(receiptPath, "utf8")).result, receipt.result);
  } finally {
    globalThis.fetch = originalFetch; console.log = originalLog;
    await rm(dir, { recursive: true, force: true });
  }
});
