---
name: resumability
description: Implement, debug, or review server-to-browser values using the resumability package. Use for Astro or Bun setup, resumable readers, and scope or seed behavior in SSR and renderer adapters.
---

# resumability

Read the README shipped with the installed package for complete Astro and Bun examples and the adapter API. If pnpm linked this skill into an agent directory, follow the link to the skill directory and find `README.md` two directories above it.

## Choose the host

- **Astro.** Use the default integration from `resumability/astro`. It installs the browser transform, collects awaited values per request, and harvests the page's JSON sidecar in the browser. Keep shared reader functions at module scope and invoke them during rendering. Use `Resumption.astro` for a subtree that needs its own scope, with scoped reads in a child component rendered inside the slot.
- **Bun.** Use the default plugin from `resumability/bun` in the browser build. Run the server read inside `collect` from `resumability/server`, pass the request signal, and embed the serialized payload as an inert JSON sidecar directly inside the app wrapper. On the client, create one scope from that wrapper with `createResumption` and reuse it.

## Keep the compiler boundary visible

Use a direct named import of `resumable` from `resumability` and call it with an inline options object and an inline server producer. Keep server-only dynamic imports inside that producer. The browser transform needs to see the call and producer together to remove server code before browser import analysis.

## Track seed ownership

- Use a stable key with the same meaning on the server and in the browser. Within one scope, each key identifies one logical value. Read the README for supported key shapes.
- A browser read with a seed and a client producer consumes the seed once. Later reads use the client producer. Omitting the client producer makes a seeded value reusable for the scope's lifetime. Every value in the payload is visible to the browser.
- Retain a custom scope across reads and resets. Recreating it from the DOM can read stale seeds again. `scope.run` provides an ambient scope only for synchronous work. Pass the scope explicitly for calls after an await, and dispose it when its owner ends.
