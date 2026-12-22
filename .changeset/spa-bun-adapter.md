---
"@atom.io/spa": patch
---

Add a Bun frontend dev-server adapter that compiles reactive JSX, preserves atom state across component edits, and reloads the page when state definitions or component export boundaries change. The adapter also compiles the SPA pages imported by a Bun server build, including standalone executables.
