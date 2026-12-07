// Breakage's candidate install, with devtools' own SPA from its local archive.
// Devtools depends on SPA's workspace version, which may be unpublished.
import { execFileSync } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"

const spa = resolve(import.meta.dirname, `../../../spa/.breakage/package.tgz`)
const manifest = JSON.parse(readFileSync(`package.json`, `utf8`)) as {
	overrides?: Record<string, string>
}
manifest.overrides = { ...manifest.overrides, "@atom.io/spa": `file:${spa}` }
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
