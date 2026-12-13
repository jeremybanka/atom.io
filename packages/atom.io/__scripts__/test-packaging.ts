import { deepEqual, match } from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { cp, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const packageRoot = resolve(import.meta.dirname, `..`)
const fixtures = join(packageRoot, `__tests__/fixtures/peer-packages`)
const fixtureRoot = await mkdtemp(join(tmpdir(), `atom-io-peer-packages-`))

function pnpm(cwd: string, ...args: string[]): void {
	execFileSync(`pnpm`, [`--reporter=silent`, ...args], {
		cwd,
		stdio: `inherit`,
		timeout: 180_000,
	})
}

async function writeJson(path: string, value: unknown): Promise<void> {
	await writeFile(path, JSON.stringify(value, null, 2))
}

try {
	pnpm(packageRoot, `pack`, `--out`, join(fixtureRoot, `atom.io.tgz`))
	const appRoot = join(fixtureRoot, `core`)
	await mkdir(appRoot, { recursive: true })
	await cp(
		join(fixtures, `pnpm-workspace.yaml`),
		join(appRoot, `pnpm-workspace.yaml`),
	)
	await writeJson(join(appRoot, `package.json`), {
		private: true,
		type: `module`,
		dependencies: { "atom.io": `file:../atom.io.tgz` },
	})
	await cp(join(fixtures, `core-only.ts`), join(appRoot, `core-only.ts`))
	pnpm(appRoot, `install`, `--ignore-scripts`, `--no-frozen-lockfile`)
	const docs = await readdir(join(appRoot, `node_modules/atom.io/docs`))
	deepEqual(docs.sort(), [
		`README.md`,
		`concepts`,
		`examples`,
		`index.md`,
		`manifest.json`,
		`pages`,
	])
	execFileSync(process.execPath, [join(appRoot, `core-only.ts`)], {
		stdio: `inherit`,
	})
	console.log(`The packed SDK works without framework or realtime peers.`)
	// The command comes with the SDK, and says what it needs when Devtools is absent.
	const command = spawnSync(
		join(appRoot, `node_modules/.bin/atom.io`),
		[`snapshot`],
		{
			cwd: appRoot,
			encoding: `utf8`,
		},
	)
	deepEqual(command.status, 1)
	match(
		command.stderr,
		/@atom\.io\/devtools, which this project has not installed/,
	)
	console.log(`The packed SDK's command runs without any other package.`)
} finally {
	await rm(fixtureRoot, { recursive: true, force: true })
}
