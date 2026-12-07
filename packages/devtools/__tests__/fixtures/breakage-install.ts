// Breakage's candidate install, with devtools' own SPA from its local archive.
// Devtools depends on SPA's workspace version, which may be unpublished.
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"

const SPA_ARCHIVE = `packages/spa/.breakage/package.tgz`

const manifest = JSON.parse(readFileSync(`package.json`, `utf8`)) as {
	dependencies: Record<string, string>
	overrides?: Record<string, string>
}

/**
 * `npm check` installs workspace archives; `npm execute` installs the plan
 * bundle's copies, beside the devtools archive Breakage hands this stage.
 */
function spaArchive(): string {
	const devtools = manifest.dependencies[`@atom.io/devtools`].replace(
		/^file:/,
		``,
	)
	const plan = resolve(dirname(devtools), `../plan.json`)
	if (existsSync(plan)) {
		const { archives } = JSON.parse(readFileSync(plan, `utf8`)) as {
			archives: { path: string; file: string }[]
		}
		const archive = archives.find(({ path }) => path === SPA_ARCHIVE)
		if (!archive) throw new Error(`The Breakage plan has no ${SPA_ARCHIVE}.`)
		return resolve(dirname(plan), archive.file)
	}
	return resolve(import.meta.dirname, `../../../..`, SPA_ARCHIVE)
}

manifest.overrides = {
	...manifest.overrides,
	"@atom.io/spa": `file:${spaArchive()}`,
}
writeFileSync(`package.json`, `${JSON.stringify(manifest, null, `\t`)}\n`)
execFileSync(
	`npm`,
	[
		`install`,
		`--prefix`,
		`.`,
		`--workspaces=false`,
		`--ignore-scripts`,
		`--legacy-peer-deps`,
		`--package-lock=false`,
		`--no-audit`,
		`--no-fund`,
	],
	{ stdio: `inherit` },
)
