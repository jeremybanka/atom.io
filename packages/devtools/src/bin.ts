#!/usr/bin/env node

import { main } from "./cli.ts"

/**
 * The command this package shipped before atom.io had one of its own. It took the
 * target as its only positional argument and opened the viewer.
 */
const [first, ...rest] = process.argv.slice(2)
await main(
	first && /^(?:https?|wss?):\/\//i.test(first)
		? [`gui`, `--target`, first, ...rest]
		: process.argv.slice(2),
)
