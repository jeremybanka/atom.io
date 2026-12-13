import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"

/** Where a dev server tells the CLI how to reach its relay, relative to the project root. */
const DISCOVERY_FILE = `node_modules/.atom.io/devtools.json`

export interface DevtoolsDiscovery {
	url: string
	token: string
}

const LOOPBACK = [`localhost`, `127.0.0.1`, `[::1]`]

/** Whether a process is still running. One that ended abruptly leaves its file behind. */
function isRunning(pid: number): boolean {
	try {
		process.kill(pid, 0)
		return true
	} catch (error) {
		// Any other failure, such as lacking permission to signal it, means it exists.
		return (error as NodeJS.ErrnoException).code !== `ESRCH`
	}
}

/** Whether two addresses name the same server on this machine. */
function sameServer(address: string, url: string): boolean {
	const [a, b] = [URL.parse(address), URL.parse(url)]
	return (
		address === url ||
		(!!a &&
			!!b &&
			a.port === b.port &&
			LOOPBACK.includes(a.hostname) &&
			LOOPBACK.includes(b.hostname))
	)
}

/** Publish a relay for CLIs started in this project. Returns a function that withdraws it. */
export function writeDiscovery(
	root: string,
	discovery: DevtoolsDiscovery,
): () => void {
	const file = join(root, DISCOVERY_FILE)
	mkdirSync(dirname(file), { recursive: true })
	// The token grants access to the store, so only the owner may read it.
	writeFileSync(file, JSON.stringify({ ...discovery, pid: process.pid }), {
		mode: 0o600,
	})
	return () => {
		rmSync(file, { force: true })
	}
}

/**
 * @internal
 * Find the relay published by the nearest project at or above `from`. Exported for tests.
 */
export function findDiscovery(from: string): DevtoolsDiscovery | undefined {
	let folder = resolve(from)
	for (;;) {
		try {
			const found: unknown = JSON.parse(
				readFileSync(join(folder, DISCOVERY_FILE), `utf8`),
			)
			if (
				found !== null &&
				typeof found === `object` &&
				`url` in found &&
				`token` in found &&
				typeof found.url === `string` &&
				typeof found.token === `string` &&
				`pid` in found &&
				typeof found.pid === `number` &&
				isRunning(found.pid)
			)
				return { url: found.url, token: found.token }
		} catch {
			// No readable file here; look in the parent folder.
		}
		const parent = dirname(folder)
		if (parent === folder) return
		folder = parent
	}
}

/** Choose the target and the token that goes with it. */
export function resolveConnection(
	target: string | undefined,
	env: Record<string, string | undefined>,
	cwd: string,
): { address: string; token: string | undefined } {
	const found = findDiscovery(cwd)
	const address = target ?? env[`ATOM_IO_DEVTOOLS_TARGET`] ?? found?.url
	if (!address)
		throw new Error(
			`No Devtools target. Pass one with --target, set ATOM_IO_DEVTOOLS_TARGET, or start a dev server that runs the atom.io devtools bridge.`,
		)
	return {
		address,
		token:
			found && sameServer(address, found.url)
				? found.token
				: env[`ATOM_IO_DEVTOOLS_TOKEN`],
	}
}
