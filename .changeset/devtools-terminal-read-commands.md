---
"@atom.io/devtools": patch
---

Add `snapshot`, `get`, and `trace` commands to the `atom-io-devtools` CLI. Each reads a Devtools server's store once and prints it to the terminal as text, or as JSON with `--json`, without sending the server any command.
