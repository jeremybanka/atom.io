---
name: atom-io
description: Implement, debug, or review state management in TypeScript projects using atom.io. Use for atoms, selectors, families, transactions, framework bindings, or loadable remote data.
---

# atom.io

Read the documentation shipped with the project's installed `atom.io` version before looking up API usage elsewhere. In a workspace, find the dependency from the project that imports it. If you start from a linked skill, follow the symlink to the skill directory, then go up two directories to find the package root. If the workspace uses multiple versions, read the docs from the dependency used by the code you are editing.

## Find the relevant docs

These paths are relative to `docs/` in the installed package.

- Start with `index.md` for an overview or search `manifest.json` for the full list of published guides and examples.
- `pages/atom.io.md` covers the core API. Use `concepts/` for individual primitives and `examples/` for source-linked exhibits.
- `pages/atom.io-react.md` and `pages/atom.io-solid.md` cover framework bindings.
- `pages/you-dont-need-use-effect.md` maps common React effects to atom.io patterns.
- `pages/remote-data.md` covers queries, RPC-backed state, and loading flows.
- `pages/typesafe-router.md` covers typed routing with TreeTrunks.

## Inspect a running store

This package's `atom.io` command prints a running store's live state, dependency traces, and what a transaction wrote. It runs with the `@atom.io/devtools` installed in the project, and reaches a browser tab through the dev server or a Node process through its Devtools endpoint. Use that package's `atom-io-devtools` skill, or run `atom.io --help` through the project's package manager.

## Work with loadables

- In React, read with `useLoadable` during render to observe and hydrate the state.
- Key an `atomFamily` by route parameters or query inputs so each request has an explicit cache identity.
- A mount effect that calls `resetState` can duplicate the fetch started by the render read. Use `resetState` for intentional invalidation after a mutation, retry, explicit refresh, or during test setup.
- Let remote defaults fetch the full response. Normalize successful records in a synchronous atom `onSet` effect that skips pending promises and caught errors. Derive keys with selectors and reset the response loadable to refresh.
