# @atom.io/realtime

## 0.2.2

### Patch Changes

- 1916e1f: Support @atom.io/react 0.4 alongside 0.3.

## 0.2.1

### Patch Changes

- f5cf5b5: Add coalesced, resource-authorized ephemeral signals and independent submission receipts for signals, history requests, resident batches and individual Mosaic operations.
- fd92130: Track authenticated sessions across socket replacement, negotiate protocol versions before connecting services, and enforce configurable service and schema validation limits. Registries bound registered sessions globally and per actor. Connection-scoped authentication keeps its existing uncapped behavior unless the host opts into a registry.
- 3502650: Align Rigid snapshots and Mosaic Domain residency checkpoints on resource, model, revision and snapshot identity. Negotiate bounded snapshot fragments per request, report correlated transfer failures, and preserve the original unfragmented residency path when no transfer limit is configured.
- 01a3825: Add bounded native WebSocket transport with reconnectable service listeners, a Cloudflare server entry and authenticated standard WebSocket lifecycle, and atomic SQLite persistence for Mosaic Domain batch streams with a retained byte limit. Document Workers compatibility and the remaining hibernation and checkpoint-retention limitations.
- dbe5c88: Add transport-independent resource membership with authorization, revocation, reference-counted joins, and restoration after reconnect. Support Durable Object WebSocket hibernation and SQLite-backed Mosaic checkpoint retention for bounded Domains. Idle WebSocket peers resume their authorized memberships, and bounded SQLite checkpoint admission reserves staging space for reclamation.
- aca4877: Expose subscription status for regular atom and family pulls, restore active subscriptions across reconnects during the cleanup grace period, and share Mosaic residency and presence subscriptions.
- 01a3825: Separate deterministic, socket, and runtime realtime tests into independently diagnosable CI jobs with explicit test ownership and serialized integration coverage.
- 3d59efe: Add independent sustained and burst budgets for persistent and ephemeral realtime traffic, per-event size limits, and correlated transport and Domain observations.
- a6b4031: Expose connection and hydration availability for Rigid resources, validate family subscription keys, and document migration of mutable family projections, selector dependencies and client-local timelines.
- 01a3825: Add opt-in versioned Rigid state controllers with authoritative snapshots, expected-version writes, expiring fenced leases, observable connection and publication results, dynamic authorization revalidation, and a React observer hook. Add opt-in schema-validated mutable snapshot/delta envelopes with contiguous revisions, duplicate suppression, gap resnapshot, reconnect and family revocation recovery. Existing consumers retain raw wire values by default.
- 21f8230: Share dependency tracking across overlapping pulls of the same selector or selector-family member so releasing one consumer keeps the others subscribed as dependencies change.
- 01a3825: Add validated, authorized commands with bounded process-local duplicate handling, correlated submission receipts, and explicit protocol admission helpers. Support a separate wire schema for transformed command results and preserve the server's settled value. Preserve guarded socket identity across reconnect and prevent removed listeners from receiving queued validation results.

## 0.2.0

### Minor Changes

- 0a04c9d: Update the React realtime bindings to use the renamed hooks in `@atom.io/react` 0.3. Upgrade the React adapter alongside this release.

### Patch Changes

- Updated dependencies [0a04c9d]
  - @atom.io/react@0.3.0

## 0.1.3

### Patch Changes

- ea17665: Add `@atom.io/realtime/spa` to subscribe to shared atoms, publish under a write lease, and bind realtime client services to a SPA component’s store and lifetime.

  Prepare lease state in isolated stores for headless, React, and SPA clients. Rigid subscriptions now report an error when two stores try to share the same socket and subscription key.

## 0.1.2

### Patch Changes

- 5f84875: Use explicit TypeScript file extensions in realtime helpers and documentation examples to satisfy the import extension rules.

## 0.1.1

### Patch Changes

- Updated dependencies [a51693d]
- Updated dependencies [a51693d]
  - @atom.io/react@0.2.0

## 0.1.0

### Minor Changes

- aa30b42: Release realtime collaboration as `@atom.io/realtime` 0.1.0, with shared protocol and models at the package root and `/client`, `/server`, `/react`, `/react/lexical`, `/testing/headless`, and `/testing/react` entry points. Replace the old `atom.io/realtime*` imports with the corresponding entries. Require `atom.io` ^0.54.0 and declare optional peers for renderer, transport, and test integrations, including `@atom.io/react` ^0.1. React APIs expose the shared socket contract instead of Socket.IO-specific types; retain a concrete socket separately when using transport-specific facilities. The server entry point targets Node; Cloudflare support remains follow-up work.

  Add Mosaic Domains for atomic replication of heterogeneous transactions, bounded partial residency, renewable presence, incremental checkpoint recovery, and actor-scoped undo and redo. Provide authenticated client and server adapters, atomic text/index document services, and reusable deterministic multi-client conformance testing.

  Replace the previous node-based Mosaic Text model with compact logical runs, stable run-relative positions, bounded indexing, viewport projections, and incremental storage roots for large documents. This changes the public node, operation, selection, and history shapes: positions use `runId` and `offset`, and the run-text model and its snapshots use version 2. Existing node-based snapshots are not accepted by the new snapshot loader. Migrate or reimport stored documents and coordinate client/server protocol upgrades; changing package imports alone does not migrate persisted data.

  Add optimistic text editing, revision-aware projections, session and residency coordination, a Store-owned text range controller, and a headless Lexical adapter. Consumers can compose editing status, collaborator geometry, and viewport residency without standard React state or effect hooks, and supply styling through a root class and typed part classes.

  Return stable per-submission receipts from Mosaic Domain batch clients, with transaction-to-batch correlation and React status hooks. Distinguish authoritative acceptance or rejection from offline and interrupted outcomes. Callers may await and discard `submit` results; explicit `Promise<void>` wrappers must discard the receipt or adopt the new return type. Preserve detailed server-validation and client-protocol errors in logs while exposing safe public reasons.

  Ship guides and typechecked exhibits for rigid synchronization, Atomic Mosaic, Mosaic Domains, text editors, storage, recovery, presence, history, and conformance testing. Document import and protocol migration, queued optimism, rejection retry, and receipt ownership. Generate the package README from MDX with shared branding, source-backed documentation, and a generated-file notice.
