---
"@atom.io/devtools": patch
---

Add `snapshot`, `get`, `trace`, and `record` commands, run through the `atom.io` command that the `atom.io` package now provides. Each reads a store and prints it to the terminal as text, or as JSON with `--json`, without sending its host any command. `record` stays connected for a few seconds and prints what changed and which transactions ran. The viewer is now the `gui` command. Every command takes its target from `--target`, then `ATOM_IO_DEVTOOLS_TARGET`, then the project's running dev server. The `atom-io-devtools` command remains, and `atom-io-devtools <url>` still opens the viewer.
