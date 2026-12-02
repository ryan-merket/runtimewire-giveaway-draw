# RuntimeWire public giveaway draw

Small, dependency-free Node.js 22+ weighted drawing tool and verifier. MIT licensed.
It does not connect to RuntimeWire's database, handle entrant identities, send email,
announce winners, arrange witnesses, or start a livestream. It runs in a terminal
that the operator can screen-record.

**The shipped example is synthetic. Publishing this repository does not mean the
DGX entry review is finished or that a real winner has been selected.**

## Try it safely

```sh
node --test test/*.test.mjs
node cli.mjs demo
```

No installation or API keys required. The demo is entirely offline, uses pretend
entries and fabricated beacon bytes, and is prominently labeled a rehearsal.
No actual drawing is performed by tests, CI, or publishing this repository.

## Official recording procedure

1. Finish all eligibility decisions and appeals under the accepted campaign
   rules. Resolve any changes to the published draw procedure. A recording is
   not a substitute for any required witness, scrutineer or public viewing.
   This software makes no legal-compliance determination.
2. Freeze the eligible pool in the private campaign system. Include only accepted,
   verified, non-test entries. One base ticket plus existing eligible referral
   and previously awarded free bonuses, capped at 26; no paid/social/install
   advantage. Unsubscribe status must not cancel an otherwise valid entry.
3. Export a sanitized pool in `example-pool.json`'s format, with `mode: "official"`,
   the true `frozenAt`, the private frozen-pool digest, and independent random
   128-bit `p_` identifiers. Sort by those public IDs. Never derive IDs from
   email/account hashes. Keep their identity mapping separate, encrypted or
   access-restricted, and off-screen. The private system, not this tool,
   attests eligibility and those weights.
4. Publish the sanitized pool and pin this repository's exact source commit.
   Entrant IDs are pseudonymous, not a promise of absolute anonymity. Review
   disclosure before publishing a manifest; never include the private mapping.
5. Generate **one** plan, leaving time to publish it before the future round:

   ```sh
   node cli.mjs inspect --pool private/official-pool.json
   node cli.mjs commit --pool private/official-pool.json --plan private/plan.json --lead-seconds 600
   ```

6. Immediately create a public issue in
   `https://github.com/ryan-merket/runtimewire-giveaway-draw/issues`.
   Title: `DRAW COMMITMENT: <campaign>`. Body: the **exact plan JSON only**,
   with no Markdown fences. Do not edit, comment on, label or close the issue:
   any later update can invalidate its server timestamp. Its timestamp must
   precede the fixed round. Do not create multiple commitments for the same
   campaign. If publication misses the round or a commitment is wrong, STOP
   and document the problem; do not quietly choose another round.
7. Start the real screen recording before running:

   ```sh
   node cli.mjs draw --pool private/official-pool.json --plan private/plan.json --commitment https://github.com/ryan-merket/runtimewire-giveaway-draw/issues/NUMBER --receipt private/receipt.json
   ```

   The command displays entrant/ticket totals and pool/source commitments,
   waits for the already-fixed drand round if necessary, checks two public
   endpoints, and writes one exclusive result receipt. Only the public entrant
   identifier is displayed. No name or email is displayed.
8. Reproduce on screen:

   ```sh
   node cli.mjs verify --pool private/official-pool.json --receipt private/receipt.json --online true
   ```

   Publish the sanitized pool, original plan, result receipt, exact source
   commit and actual screen recording together after privacy review.
9. Identify the provisional entrant privately. Follow the campaign's eligibility
   verification, seven-calendar-day response window and applicable Canadian
   skill-test procedure. Do not publicly identify them before eligibility and
   publicity permission. No automatic alternate draws or winner notifications
   are implemented.

Commands work in PowerShell, macOS Terminal and Linux shells. From this private
app workspace, first `cd tools/giveaway-draw`; from a public repository clone,
run them at its root.

## How selection works

Canonical JSON recursively sorts object keys, preserves array order and permits
only finite JSON scalars. SHA-256 binds the complete public pool and exact executed
`core.mjs`, `network.mjs`, `cli.mjs`, and `package.json` bytes. The plan binds
those commitments, entrant/ticket totals, campaign, mode and a future round of
drand's fixed mainnet chained beacon:

- chain: `8990e7a9aaed2ffed73dbd7092123d6f289930540d7651336225dc172e51b2ce`
- genesis: Unix 1595431050; period: 30 seconds
- selection digest: SHA-256 of UTF-8
  `runtimewire-weighted-draw-v1\n<plan SHA-256>\n<randomness>\n<counter>`
- counter starts at zero. A 256-bit value at or above
  `2^256 - (2^256 mod totalTickets)` is rejected. Otherwise its remainder plus
  one selects a one-based ticket in sorted public-ID order.

The GitHub issue's server-created/updated timestamps are checked against the
fixed round; multiple same-campaign commitment issues fail closed. This is an
auditable protocol, not a mechanism preventing an administrator from publishing
other repositories, deleting public issues, falsifying eligibility, or modifying
the software. Preserve public commitments independently. A local result lock
prevents accidental overwrite, not malicious operators. Verification deliberately
can reproduce the same result repeatedly; that is not a new drawing.

## Randomness trust and verification limits

The two HTTPS endpoints (`api.drand.sh` and `drand.cloudflare.com`) must return
identical round data. The tool validates the expected round, chained signature
encoding, and `SHA-256(signature) == randomness`.

**It does not independently verify the BLS pairing signature.** This zero-dependency
version trusts TLS and agreement between those public endpoints for beacon
authenticity. Anyone can additionally verify the preserved round/signature using
a maintained drand BLS verifier and the fixed chain's public key. Do not describe
the hash/encoding check as cryptographic BLS verification. Offline receipt
verification checks mathematical reproducibility, not whether GitHub or drand
really served the saved evidence; use `--online true` for fresh public checks.

Network failure does not authorize a new seed, round, manifest or source version.
Retry the **same** command and plan; the fixed future beacon result is unchanged.
Receipts use exclusive creation and cannot silently overwrite a prior result.

## Privacy and scope

This repository contains source, tests and synthetic fixtures only. Never publish
the private application, raw exports, credentials, entrant contact details,
identity documents, or the public-ID mapping. The private pool digest is an
audit link; the public tool cannot independently establish that a private eligibility
review was fair or complete. The code deliberately does not waive campaign rules.
