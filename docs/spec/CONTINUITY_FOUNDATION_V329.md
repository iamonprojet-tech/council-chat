# Boby V3.29 — Continuity Foundation

Status: implementation candidate in an isolated laboratory. This specification
does not declare V3.28 or V3.29 stable.

## Scope

V3.29 extends the existing Mission OS instead of introducing a parallel mission
registry. `engine_runs.id` is the durable mission identifier. Provider sessions,
leases, checkpoints, recovery, evidence and proof exports are continuity records
attached to that mission.

The supported recovery boundary is deliberately limited to a fresh session of
the same provider and the same CLI. Multi-provider routing, automatic provider
switching, quota management, SaaS, local models, swarms and business Mission
Packs remain out of scope.

## Foundation invariants

- An active Mission Contract is immutable. A change is a new monotonic version.
- Activation consumes a signed, approved `tools_pending_confirm` bound to the
  exact contract hash, mission, project and version.
- A new version cannot remove or weaken an immutable constraint, forbidden
  action, required completion criterion or required acceptance test.
- Mission Capsule compilation is deterministic and uses code-unit ordering.
- Contract, forbidden actions, completion criteria, required tests, permissions,
  verified state, failures, budget and next safe action are never evicted.
- Optional context has fixed category priority; no caller or model supplies a
  ranking score.
- Every Capsule record resolves to an existing canonical source in the same
  mission/project and is bound to the canonical source payload.
- Candidate and archive memory are rejected. CORE memory requires a signed human
  qualification; VERIFIED memory additionally requires deterministic evidence.
- Capsule hashes cover `created_at`; only the self-referential ID and hash fields
  are excluded.
- A mission has one linear Capsule chain. A root is accepted only before any
  Capsule exists; every later Capsule names the current parent, and a parent can
  have only one child.
- Open failures are monotonic. Removing a failure requires a hashed resolution
  bound to the canonical stop event, granted Recovery, recomputed passing Gate,
  historical write-lease acquisition and resolving run. Resolutions remain
  byte-identical in every descendant Capsule.
- Contract supersession continues the same Capsule chain. The child uses the
  active successor Contract and preserves all unresolved failures and prior
  resolutions from the parent Contract.
- Persistence is immutable and idempotent under concurrent insertion.

## Runtime continuity invariants

- A mission has at most one write lease, protected by a monotonically increasing
  fencing token.
- A recovered session stays read-only until the deterministic Comprehension Gate
  passes against the active Contract and reconstructed Capsule.
- The engine continuity runtime uses only `BOBY_CONTINUITY_MODE`, with the exact
  values `off`, `shadow`, `enforce` and `canary`; an absent or unknown value is
  `off`. The former database toggle does not activate continuity.
- `off` does not query continuity authorization state or alter the legacy engine
  and gateway paths. For missions carrying an active Mission Contract, `shadow`
  records the decision the guard would have made and the observed legacy outcome,
  but never applies that decision. Other missions remain on the legacy path.
- `enforce` protects only missions carrying an active, human-approved Mission
  Contract. `canary` additionally requires the contract project and mission to
  appear respectively in the comma-separated laboratory allowlists
  `BOBY_CONTINUITY_CANARY_PROJECTS` and `BOBY_CONTINUITY_CANARY_MISSIONS`.
  Missing or inconsistent state inside an authorized scope fails closed before
  workspace creation or any write-capable dispatch.
- The runtime derives mission, project, provider/CLI and writer identity from
  server-side state. It does not accept security identities or authoritative
  continuity IDs from an untrusted client.
- Each write dispatch reloads the latest canonical Capsule and authorizes only
  its exact `next_safe_action`, under the active Contract hash and an unexpired
  write lease. The complete lease fence is revalidated again immediately before
  the guarded external dispatch. Every authorization and refusal is appended to
  the audit chain; a continuity refusal is terminal for the agentic loop.
- V3.29 continuity runtime authorizes one Capsule leaf action. Council planning
  is skipped before that boundary, and verify, autofix, diff, review and delivery
  are skipped afterwards because they are not receipt-modelled actions. Direct
  gateway calls using the engine conversation are refused unless they execute
  inside the receipt guard's internal authorization context.
- Checkpoint bytes are written, synced, renamed and re-read before a finalized DB
  row can become the mission head. Each checkpoint has its own transactionally
  bound audit event; that event's row cursor and the checkpoint creation date,
  never those of the source Capsule, are stored in the hashed checkpoint payload.
- A quarantined checkpoint never becomes a promoted head.
- A destructive operation starts only with a used high-risk confirmation whose
  valid signature binds the exact operation/idempotency key, mission, action
  type and ID, canonical target and user.
- Completed action receipts are replayed without re-execution. A crash after an
  opaque external effect but before its receipt is `UNKNOWN` and quarantined;
  V3.29 does not claim impossible exactly-once semantics for that case.
- Shadow telemetry is fail-open for the mission and cannot grant authority.
- AI review and Semantic Auditor outputs remain CANDIDATE or UNPROVEN until a
  deterministic authority supports them.

## Verification boundary

All destructive fault injection targets laboratory child processes, databases
and files only. Tests must use a laboratory-specific database, temporary root,
artifact root and network/PID namespace. Production services, processes, ports,
SQLite files and systemd units are never addressed.

Passing test evidence records the canonical sandbox working-directory reference
`workspace_root`; the observed sandbox path must match the supplied workspace.
Proof Pack reproduction commands use that symbolic reference so identical bytes
remain verifiable after relocation. A passing receipt is bound to a non-empty
verified input manifest, and the final checkpoint hashes every file in that
manifest. Injected host runners are not accepted as isolated evidence.

Migration rollback is transactional and defers self-referential foreign-key
checks while ordered tables are dropped. The post-operation foreign-key check
must show no new violation, and `allow_data_loss=false` remains fail-closed when
dependent migrations or rows exist.

Migration `004` gates the five legacy continuity triggers without changing the
frozen bytes of migrations `001`–`003`. Its mode functions are local to each
SQLite connection, so every writer able to mutate `engine_runs` must execute the
continuity migration bootstrap when opening or reopening its connection. A raw
connection without that bootstrap fails closed instead of silently bypassing a
trigger. Rolling `004` back restores the prior trigger schema; it does not
retroactively reconstruct evidence for state transitions accepted while
`off` or `shadow` was active. Operators must therefore drain writers and verify
mission state before rollback.

The final verdict can be at most PARTIAL if a mandatory Claude review is missing
or if the complete V3.28 validation set has not been executed.
