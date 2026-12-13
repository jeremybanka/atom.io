---
name: atom-io-devtools
description: Inspect a running atom.io store from the terminal with the atom.io command. Use to debug state at runtime, in a browser tab or a Node process, such as why a selector has its value, what a change affects, or what a click, request, or transaction wrote.
---

# The atom.io command

Use the `atom.io` command to read a live store when the code alone does not explain its state. The `atom.io` package provides the command and the installed `@atom.io/devtools` provides what it runs, so run it through the project's package manager, as in `pnpm exec atom.io snapshot`. Run it with `--help` for the commands and options of the installed version. The README shipped with `@atom.io/devtools` covers the setup. If pnpm linked this skill into an agent directory, follow the link to the skill directory and find `README.md` two directories above it.

## Find the store

A command with no `--target` reads the project's running dev server. Try `atom.io stores` first.

- A list of stores means a dev server is running the devtools bridge. Each line is a browser tab. With one tab, every command reads it. With several, pass the id of one with `--store`.
- `no browser stores are connected` means the bridge is running and no tab has the app open. Ask the user to open the app, or open it in a browser you control.
- `No Devtools target` means no dev server in this project is running the bridge. Start the project's dev server if its Vite config uses the plugin from `@atom.io/devtools/vite`. Otherwise ask the user before adding the plugin.
- For a store in a Node process, pass `--target` with the URL of its Devtools endpoint and set `ATOM_IO_DEVTOOLS_TOKEN` in your environment. Keep that token out of command arguments, files, and commits.

Connect to a loopback target freely. Connect to any other target only when the user names it.

## Choose a command

- `snapshot` finds keys. Keys are exact, and a family member's key includes its parameter, as in `todo("a")`. Narrow with `--filter` before raising `--limit`.
- `get` prints one state's full value, what it depends on, what reads it, and which transactions and timelines touch it.
- `trace` walks from a state up to the atoms it derives from. Use it to explain a selector's value.
- `record` watches the store for `--for` seconds, then prints the transactions that ran with their writes and the values each changed state passed through. Use it to learn what a click, request, or test does to the store. Run it in the background, wait for `recording for` on stderr, trigger the behavior, then wait for the command to exit.
- Text output is for reading. Add `--json` to pipe into `jq`, or to get the full values behind the previews that `record` and `snapshot` print.

## Read the output carefully

- `(uncached)` means the value was never evaluated or was evicted. It does not mean the state is undefined or broken.
- Dependencies are the ones recorded so far. A branch a selector has not taken yet does not appear, and an unknown or incomplete status is not evidence that a state has no dependencies.
- A transaction with no writes listed may still write. The target records a transaction's writes only while a client is connected, so `record` across the transaction to see them.
- In `record`, a `…` in a state's path or a count of updates means some intermediate values are not shown. Writes made in one synchronous burst arrive as a single step.
- A line that begins with `…`, or a note that says truncated, means the list is partial.
- `snapshot`, `get`, and `trace` each show one moment. Read again after the behavior you are investigating.
- A browser tab's store starts over when the tab reloads. Its id in `stores` stays the same.

## Stay read-only

`snapshot`, `get`, `trace`, `record`, and `stores` never change the store and never evaluate a selector. `gui` opens a viewer for a person and can edit a store whose host grants control, so leave it to the user. Changing state to test a hypothesis is a separate step that needs the user's go-ahead. When you report a cause, quote the output line that supports it.
