#!/usr/bin/env node

import { launch } from "./launch.ts"

try {
	await launch(process.argv.slice(2), process.cwd())
} catch (thrown) {
	process.stderr.write(
		(thrown instanceof Error ? thrown.message : String(thrown)) + `\n`,
	)
	process.exitCode = 1
}
