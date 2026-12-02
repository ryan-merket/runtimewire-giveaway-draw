import { createHash } from "node:crypto";

export const REPOSITORY = "ryan-merket/runtimewire-giveaway-draw";
export const CHAIN = {
  hash: "8990e7a9aaed2ffed73dbd7092123d6f289930540d7651336225dc172e51b2ce",
  genesis: 1595431050,
  period: 30,
};
export const sha256 = value => createHash("sha256").update(value).digest("hex");
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`;
  }
  if (value === null || ["string", "boolean"].includes(typeof value) ||
      (typeof value === "number" && Number.isFinite(value))) return JSON.stringify(value);
  throw new Error("Unsupported canonical JSON value");
}
export const digest = value => sha256(canonical(value));
export function assert(condition, message) {
  if (!condition) throw new Error(message);
}
const hex = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
function only(object, keys) {
  assert(object && typeof object === "object" && !Array.isArray(object), "Expected an object");
  assert(Object.keys(object).every(k => keys.includes(k)), "Unexpected field; do not include private entrant data");
}
export function validatePool(pool) {
  only(pool, ["schema", "campaign", "mode", "frozenAt", "privatePoolDigest", "entries"]);
  assert(pool.schema === "runtimewire-draw-pool-v1", "Unknown pool schema");
  assert(typeof pool.campaign === "string" && /^[a-z0-9-]{3,80}$/.test(pool.campaign), "Invalid campaign");
  assert(["official", "rehearsal"].includes(pool.mode), "Invalid pool mode");
  assert(Number.isFinite(Date.parse(pool.frozenAt)), "Missing frozen-pool timestamp");
  assert(hex(pool.privatePoolDigest), "Missing private frozen-pool commitment");
  assert(Array.isArray(pool.entries) && pool.entries.length > 0 && pool.entries.length <= 1000000, "Invalid pool size");
  let previous = "";
  let total = 0;
  for (const entry of pool.entries) {
    only(entry, ["id", "weight"]);
    assert(typeof entry.id === "string" && /^p_[a-f0-9]{32}$/.test(entry.id), "Use opaque random public IDs, not emails/account IDs");
    assert(entry.id > previous, "Public IDs must be unique and sorted");
    assert(Number.isSafeInteger(entry.weight) && entry.weight >= 1 && entry.weight <= 26, "Weight must be 1–26");
    previous = entry.id;
    total += entry.weight;
  }
  assert(Number.isSafeInteger(total), "Ticket total exceeds safe range");
  return total;
}
export const roundTime = round => CHAIN.genesis + (round - 1) * CHAIN.period;
export function makePlan(pool, sourceDigest, now = Date.now(), leadSeconds = 300) {
  const totalTickets = validatePool(pool);
  assert(hex(sourceDigest), "Invalid executed-source commitment");
  assert(Number.isInteger(leadSeconds) && leadSeconds >= 180 && leadSeconds <= 86400, "Lead time must be 180–86400 seconds");
  const round = Math.ceil((Math.ceil(now / 1000) + leadSeconds - CHAIN.genesis) / CHAIN.period) + 1;
  return {
    schema: "runtimewire-draw-plan-v1", campaign: pool.campaign, mode: pool.mode,
    poolDigest: digest(pool), sourceDigest, entrants: pool.entries.length, totalTickets,
    chainHash: CHAIN.hash, round, roundAt: new Date(roundTime(round) * 1000).toISOString(),
    createdAt: new Date(now).toISOString(),
  };
}
export function validatePlan(pool, plan, sourceDigest) {
  only(plan, ["schema", "campaign", "mode", "poolDigest", "sourceDigest", "entrants", "totalTickets",
    "chainHash", "round", "roundAt", "createdAt"]);
  assert(plan.schema === "runtimewire-draw-plan-v1", "Unknown plan schema");
  assert(plan.campaign === pool.campaign && plan.mode === pool.mode, "Campaign/mode mismatch");
  assert(plan.poolDigest === digest(pool), "Pool changed after commitment");
  assert(plan.sourceDigest === sourceDigest, "Executed source differs from committed source");
  assert(plan.totalTickets === validatePool(pool) && plan.entrants === pool.entries.length, "Pool totals mismatch");
  assert(plan.chainHash === CHAIN.hash && Number.isSafeInteger(plan.round) && plan.round > 0, "Invalid beacon chain/round");
  assert(plan.roundAt === new Date(roundTime(plan.round) * 1000).toISOString(), "Beacon timestamp mismatch");
  assert(Number.isFinite(Date.parse(plan.createdAt)) &&
    roundTime(plan.round) * 1000 - Date.parse(plan.createdAt) >= 180000, "Round was not committed sufficiently in advance");
  assert(Date.parse(pool.frozenAt) <= Date.parse(plan.createdAt), "Pool was not frozen before the plan");
}
// Rejection sampling, not a biased random-value modulo ticket-count mapping.
export function unbiasedTicket(total, hashAtCounter) {
  const n = BigInt(total);
  assert(Number.isSafeInteger(total) && total > 0, "Invalid ticket total");
  const space = 1n << 256n;
  const limit = space - (space % n);
  for (let counter = 0; counter < 100000; counter++) {
    const hash = hashAtCounter(counter);
    assert(hex(hash), "Invalid random digest");
    const value = BigInt(`0x${hash}`);
    if (value < limit) return { ticket: Number(value % n) + 1, counter };
  }
  throw new Error("Rejection limit exceeded; never substitute a different beacon round");
}
export function select(pool, plan, randomness) {
  assert(hex(randomness), "Invalid beacon randomness");
  const selected = unbiasedTicket(validatePool(pool), counter =>
    sha256(`runtimewire-weighted-draw-v1\n${digest(plan)}\n${randomness}\n${counter}`));
  let end = 0;
  for (const entry of pool.entries) {
    end += entry.weight;
    if (selected.ticket <= end) return { ...selected, publicId: entry.id, weight: entry.weight };
  }
  throw new Error("Ticket did not map to an entrant");
}
export function validateBeacon(beacon, round) {
  assert(beacon.round === round, "Wrong beacon round");
  assert(typeof beacon.signature === "string" && /^[a-f0-9]{192}$/.test(beacon.signature), "Invalid beacon signature encoding");
  assert(typeof beacon.previous_signature === "string" && /^[a-f0-9]{192}$/.test(beacon.previous_signature), "Missing chained-beacon predecessor");
  assert(hex(beacon.randomness) && sha256(Buffer.from(beacon.signature, "hex")) === beacon.randomness,
    "Randomness is not the hash of the returned signature");
  // This is an encoding/hash check, NOT BLS signature verification. See README.
}
export function validatePublication(publication, plan) {
  const { issue, matches } = publication;
  const title = `DRAW COMMITMENT: ${plan.campaign}`;
  assert(issue && issue.title === title && !issue.pull_request, "Wrong commitment issue");
  assert(issue.html_url === `https://github.com/${REPOSITORY}/issues/${issue.number}` &&
    Number.isSafeInteger(issue.number) && issue.number > 0, "Wrong public repository");
  assert(canonical(JSON.parse(issue.body)) === canonical(plan), "Published plan differs from local plan");
  const created = Date.parse(issue.created_at), updated = Date.parse(issue.updated_at);
  const before = roundTime(plan.round) * 1000;
  assert(Number.isFinite(created) && Number.isFinite(updated) && created <= updated &&
    created >= Date.parse(plan.createdAt) - 1000 && updated < before,
    "Commitment must be published before its beacon round and not edited afterward");
  assert(matches.length === 1 && matches[0].number === issue.number, "Multiple draw commitments found; stop, do not pick a preferred result");
}
