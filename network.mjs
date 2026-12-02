import { assert, canonical, CHAIN, REPOSITORY, validateBeacon, validatePublication } from "./core.mjs";

export async function getJson(url) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(15000), redirect: "error",
    headers: { accept: "application/json", "user-agent": "RuntimeWire-Public-Draw/1.0" },
  });
  assert(response.ok, `Public evidence request failed (${response.status}); retain the same plan and round`);
  return response.json();
}
export async function fetchPublication(url, plan) {
  const match = new RegExp(`^https://github\\.com/${REPOSITORY}/issues/([1-9][0-9]*)$`).exec(url);
  assert(match, "Use the commitment issue URL in the official public repository");
  const base = `https://api.github.com/repos/${REPOSITORY}`;
  const [issue, issues, repo] = await Promise.all([
    getJson(`${base}/issues/${match[1]}`),
    getJson(`${base}/issues?state=all&sort=created&direction=asc&per_page=100`),
    getJson(base),
  ]);
  assert(repo.private === false, "Commitment repository is not public");
  assert(Array.isArray(issues) && issues.length < 100, "Issue list requires a pagination review");
  const publication = { issue, matches: issues.filter(i => !i.pull_request && i.title === `DRAW COMMITMENT: ${plan.campaign}`) };
  validatePublication(publication, plan);
  return publication;
}
export async function fetchBeacon(round) {
  const providers = ["https://api.drand.sh", "https://drand.cloudflare.com"];
  const responses = await Promise.all(providers.map(host => getJson(`${host}/${CHAIN.hash}/public/${round}`)));
  responses.forEach(value => validateBeacon(value, round));
  assert(canonical(responses[0]) === canonical(responses[1]), "Beacon providers disagree; stop without changing the round");
  return { ...responses[0], providers };
}
