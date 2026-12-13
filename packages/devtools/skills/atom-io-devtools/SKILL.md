---
name: atom-io-devtools
description: Inspect a running atom.io store from the terminal with the atom-io-devtools CLI. Use to debug state at runtime, such as why a selector has its value, what a change affects, or what a request or transaction wrote.
---

# atom.io devtools CLI

Use the `atom-io-devtools` CLI from the installed `@atom.io/devtools` to read a live store when the code alone does not explain its state. Run the CLI with `--help` for the commands and options of the installed version. The README shipped with the package covers the endpoint the CLI connects to. If pnpm linked this skill into an agent directory, follow the link to the skill directory and find `README.md` two directories above it.

## Before you connect

- The target process must already call `attachDevtoolsWebSocket`, and its token must be in `ATOM_IO_DEVTOOLS_TOKEN` in your environment. Ask the user before adding the endpoint to an app. Keep the token out of command arguments, files, and commits.
- The endpoint grants control of the store to whoever holds the token. Connect to a loopback target freely. Connect to any other target only when the user names it.
- The CLI reaches a store through its process's HTTP server. A store that lives in a browser tab is out of reach.

## Choose a command

- `snapshot` finds keys. Keys are exact, and a family member's key includes its parameter, as in `todo("a")`. Narrow with `--filter` before raising `--limit`.
- `get` prints one state's full value, what it depends on, what reads it, and which transactions and timelines touch it.
- `trace` walks from a state up to the atoms it derives from. Use it to explain a selector's value.
- `record` watches the store for `--for` seconds, then prints the transactions that ran with their writes and the values each changed state passed through. Use it to learn what a request, event, or test does to the store. Run it in the background, wait for `recording for` on stderr, trigger the behavior, then wait for the command to exit.
- Text output is for reading. Add `--json` to pipe into `jq`, or to get the full values behind the previews that `record` and `snapshot` print.

## Read the output carefully

- `(uncached)` means the value was never evaluated or was evicted. It does not mean the state is undefined or broken.
- Dependencies are the ones recorded so far. A branch a selector has not taken yet does not appear, and an unknown or incomplete status is not evidence that a state has no dependencies.
- A transaction with no writes listed may still write. The target records a transaction's writes only while a client is connected, so `record` across the transaction to see them.
- In `record`, a `…` in a state's path or a count of updates means some intermediate values are not shown. Writes made in one synchronous burst arrive as a single step.
- A line that begins with `…`, or a note that says truncated, means the list is partial.
- `snapshot`, `get`, and `trace` each show one moment. Read again after the behavior you are investigating.

## Stay read-only

These commands never change the store and never evaluate a selector. Changing state to test a hypothesis is a separate step that needs the user's go-ahead. When you report a cause, quote the output line that supports it.
