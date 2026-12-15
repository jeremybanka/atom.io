import { pathToFileURL } from "node:url"

import { getPackageInfo, importModule, resolveModule } from "local-pkg"

const DEVTOOLS = `@atom.io/devtools`

type DevtoolsCli = { main(args: readonly string[]): Promise<void> }

/**
 * Run an atom.io command with the Devtools installed in the project at `cwd`.
 *
 * The commands live in Devtools so that this package stays free of their
 * dependencies. Looking Devtools up from the project means `npx atom.io` and a
 * locally installed `atom.io` run the same code.
 */
export async function launch(
	args: readonly string[],
	cwd: string,
): Promise<void> {
	const paths = [cwd]
	const devtools = await getPackageInfo(DEVTOOLS, { paths })
	if (!devtools)
		throw new Error(
			`atom.io's commands come from ${DEVTOOLS}, which this project has not installed. Add it as a development dependency, then run the command again.`,
		)
	const entry: unknown = resolveModule(`${DEVTOOLS}/cli`, { paths })
	if (typeof entry !== `string`)
		throw new Error(
			`${DEVTOOLS} ${devtools.version} has no commands for atom.io to run. Update it to its latest version.`,
		)
	const { main } = await importModule<DevtoolsCli>(pathToFileURL(entry).href)
	await main(args)
}
