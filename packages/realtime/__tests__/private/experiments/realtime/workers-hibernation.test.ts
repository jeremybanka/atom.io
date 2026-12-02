import { execFile } from "node:child_process"
import { resolve } from "node:path"
import { promisify } from "node:util"

import { test } from "vitest"

test(`Wrangler preserves authenticated sockets and SQLite checkpoints across eviction`, async () => {
	const fixture = resolve(
		import.meta.dirname,
		`../../../fixtures/worker/exercise-host.ts`,
	)
	await promisify(execFile)(process.execPath, [fixture], { timeout: 30_000 })
}, 35_000)
