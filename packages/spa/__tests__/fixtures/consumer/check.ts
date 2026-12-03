import { spawnSync } from "node:child_process"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const require = createRequire(import.meta.url)
const fixture = (name: string): string =>
	fileURLToPath(new URL(name, import.meta.url))
function run(args: string[]): void {
	const result = spawnSync(process.execPath, args, { stdio: `inherit` })
	if (result.error) throw result.error
	if (result.status !== 0) process.exit(result.status ?? 1)
}
const tsc = join(dirname(require.resolve(`typescript/package.json`)), `bin/tsc`)
// Astro's published declarations reference optional provider packages; validate
// tooling consumers separately while checking core declarations without skips.
for (const config of [
	`tsconfig.json`,
	`forwardable/tsconfig.json`,
	`tsconfig.tools.json`,
])
	run([tsc, `-p`, fixture(config)])
for (const conditions of [[], [`--conditions=development`]])
	run([...conditions, `--test`, fixture(`runtime.ts`)])
