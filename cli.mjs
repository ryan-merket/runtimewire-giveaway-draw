#!/usr/bin/env node
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve, dirname } from "node:path";
import { assert, canonical, digest, makePlan, select, validatePool, validatePlan, validateBeacon,
  validatePublication, roundTime, REPOSITORY } from "./core.mjs";
import { fetchBeacon, fetchPublication } from "./network.mjs";

const root = dirname(fileURLToPath(import.meta.url));
export async function sourceDigest() {
  const sources = {};
  for (const name of ["core.mjs", "network.mjs", "cli.mjs", "package.json"]) {
    sources[name] = await readFile(resolve(root, name), "utf8");
  }
  return digest(sources);
}
const json = async path => JSON.parse(await readFile(path, "utf8"));
const print = value => console.log(JSON.stringify(value, null, 2));
export async function exclusiveJson(path, value) {
  await mkdir(dirname(resolve(path)), { recursive: true });
  await writeFile(path, `${canonical(value)}\n`, { flag: "wx", mode: 0o600 });
}
export function verifyReceipt(pool, receipt, sources) {
  assert(receipt.schema === "runtimewire-draw-receipt-v1", "Unknown receipt");
  validatePlan(pool, receipt.plan, sources);
  validateBeacon(receipt.beacon, receipt.plan.round);
  assert(canonical(select(pool, receipt.plan, receipt.beacon.randomness)) === canonical(receipt.result), "Result does not reproduce");
  if (receipt.plan.mode === "official") validatePublication(receipt.publication, receipt.plan);
  return receipt.result;
}
export async function main(args = process.argv.slice(2)) {
  const command = args.shift();
  const options = {};
  while (args.length) {
    const name = args.shift();
    assert(/^--[a-z-]+$/.test(name) && args.length && !Object.hasOwn(options, name), "Use --name value pairs");
    options[name] = args.shift();
  }
  const need = name => {
    assert(options[`--${name}`], `Missing --${name}`);
    return options[`--${name}`];
  };
  const allowed = {
    inspect: ["pool"], commit: ["pool", "plan", "lead-seconds"],
    draw: ["pool", "plan", "commitment", "receipt"], verify: ["pool", "receipt", "online"], demo: [],
  };
  assert(allowed[command], "Commands: inspect, commit, draw, verify, demo. Read README.md before an official draw.");
  assert(Object.keys(options).every(k => allowed[command].includes(k.slice(2))), "Unknown command option");
  const sources = await sourceDigest();
  if (command === "demo") {
    const pool = await json(resolve(root, "example-pool.json"));
    const plan = makePlan(pool, sources, Date.parse("2026-01-01T00:00:00Z"));
    const signature = "12".repeat(96);
    const { sha256 } = await import("./core.mjs");
    const beacon = { round: plan.round, signature, previous_signature: "34".repeat(96),
      randomness: sha256(Buffer.from(signature, "hex")) };
    const receipt = { schema: "runtimewire-draw-receipt-v1", plan, beacon, result: select(pool, plan, beacon.randomness) };
    verifyReceipt(pool, receipt, sources);
    print({ notice: "SYNTHETIC REHEARSAL ONLY — NOT THE DGX DRAW", ...receipt, verified: true });
    return;
  }
  const pool = await json(need("pool"));
  const total = validatePool(pool);
  if (command === "inspect") {
    print({ campaign: pool.campaign, mode: pool.mode, entrants: pool.entries.length,
      totalTickets: total, poolDigest: digest(pool), sourceDigest: sources });
  } else if (command === "commit") {
    const plan = makePlan(pool, sources, Date.now(), Number(options["--lead-seconds"] ?? 300));
    assert(Date.parse(pool.frozenAt) <= Date.now(), "Pool freeze is in the future");
    await exclusiveJson(need("plan"), plan);
    print({ notice: "PLAN ONLY. No winner selected. Publish the exact plan JSON as a GitHub issue body BEFORE roundAt.",
      repository: REPOSITORY, issueTitle: `DRAW COMMITMENT: ${pool.campaign}`, ...plan });
  } else if (command === "draw") {
    const plan = await json(need("plan"));
    validatePlan(pool, plan, sources);
    assert(pool.mode === "official", "Use demo for rehearsal; draw accepts only an official frozen pool");
    const receiptPath = need("receipt");
    try {
      const existing = await json(receiptPath);
      assert(digest(existing.plan) === digest(plan), "Receipt belongs to another plan");
      verifyReceipt(pool, existing, sources);
      print({ notice: "EXISTING PROVISIONAL RESULT — no new selection", ...existing.result });
      return;
    } catch (error) { if (error.code !== "ENOENT") throw error; }
    // Persistent same-plan lock survives network errors; never switch rounds to retry.
    const lock = `${receiptPath}.lock`;
    try { await exclusiveJson(lock, { planDigest: digest(plan) }); }
    catch (error) {
      if (error.code !== "EEXIST") throw error;
      assert((await json(lock)).planDigest === digest(plan), "Another plan already reserved this receipt");
    }
    await fetchPublication(need("commitment"), plan);
    const wait = roundTime(plan.round) * 1000 - Date.now();
    assert(wait <= 86400000, "Round is too far in the future");
    console.log(`OFFICIAL PROVISIONAL DRAW · ${plan.campaign}\nEntrants: ${pool.entries.length} · Tickets: ${total}`);
    console.log(`Pool SHA-256: ${digest(pool)}\nSource SHA-256: ${sources}\nFixed drand round: ${plan.round}`);
    if (wait > 0) {
      console.log(`Waiting for the precommitted public randomness at ${plan.roundAt}. Do not create another plan.`);
      await new Promise(r => setTimeout(r, wait + 5000));
    }
    // Recheck the public commitment after waiting; do not draw against an
    // issue that was edited, replaced or duplicated during the countdown.
    const [beacon, publication] = await Promise.all([
      fetchBeacon(plan.round), fetchPublication(need("commitment"), plan),
    ]);
    const receipt = { schema: "runtimewire-draw-receipt-v1", plan, publication, beacon,
      result: select(pool, plan, beacon.randomness), executedAt: new Date().toISOString() };
    verifyReceipt(pool, receipt, sources);
    await exclusiveJson(receiptPath, receipt);
    print({ notice: "PROVISIONAL SELECTION — eligibility verification required; not a public winner announcement", ...receipt.result,
      receipt: receiptPath, receiptDigest: digest(receipt) });
  } else if (command === "verify") {
    const receipt = await json(need("receipt"));
    const result = verifyReceipt(pool, receipt, sources);
    if (options["--online"]) {
      assert(options["--online"] === "true", "Use --online true");
      assert(pool.mode === "official", "Online verification requires an official receipt");
      const [publication, beacon] = await Promise.all([
        fetchPublication(receipt.publication.issue.html_url, receipt.plan), fetchBeacon(receipt.plan.round),
      ]);
      assert(canonical(publication.issue.body) === canonical(receipt.publication.issue.body), "Public commitment changed");
      assert(beacon.randomness === receipt.beacon.randomness && beacon.signature === receipt.beacon.signature, "Beacon evidence changed");
    }
    print({ verified: true, mode: pool.mode, evidence: options["--online"] ? "live public endpoints" : "receipt snapshot only", ...result });
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { console.error(`FAIL: ${error.message}`); process.exitCode = 1; });
}
