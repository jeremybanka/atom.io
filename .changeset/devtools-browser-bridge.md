---
"@atom.io/devtools": patch
---

Let the `atom.io` command and the standalone viewer reach a store in a browser tab. The Vite plugin at `@atom.io/devtools/vite` hosts a relay on the dev server, connects each page to it, and tells commands run in the project where it is. `stores` lists the connected tabs and `--store` chooses one. `connectDevtoolsBridge` at `@atom.io/devtools/bridge` and `attachDevtoolsRelay` at `@atom.io/devtools/standalone` do the same for other servers and stores.
