---
"@atom.io/devtools": patch
---

Add `snapshot`, `get`, `trace`, and `record` commands to the `atom-io-devtools` CLI. Each reads a Devtools server's store and prints it to the terminal as text, or as JSON with `--json`, without sending the server any command. `record` stays connected for a few seconds and prints what changed and which transactions ran.
