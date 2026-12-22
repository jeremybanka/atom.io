import assert from "node:assert/strict"
import { copyFile, mkdir, symlink } from "node:fs/promises"
import { join } from "node:path"

interface Server {
	url: string
	close(): Promise<void>
}

export async function startBunHmrServer(
	fixture: string,
	experimentalStateHmr = false,
): Promise<Server> {
	const packageRoot = join(import.meta.dirname, `..`)
	const exhibits = join(packageRoot, `exhibits`)
	await Promise.all([
		copyFile(
			join(
				exhibits,
				experimentalStateHmr ? `bunfig-state-hmr.toml` : `bunfig.toml`,
			),
			join(fixture, `bunfig.toml`),
		),
		copyFile(
			join(packageRoot, `__tests__/hmr-bun/server.ts`),
			join(fixture, `server.ts`),
		),
		experimentalStateHmr
			? copyFile(
					join(exhibits, `bun-state-hmr.ts`),
					join(fixture, `bun-state-hmr.ts`),
				)
			: undefined,
	])
	const modules = join(fixture, `node_modules`)
	await mkdir(join(modules, `@atom.io`), { recursive: true })
	await Promise.all([
		symlink(packageRoot, join(modules, `@atom.io/spa`), `junction`),
		symlink(
			join(packageRoot, `node_modules/atom.io`),
			join(modules, `atom.io`),
			`junction`,
		),
	])
	const listening = Promise.withResolvers<string>()
	const server = Bun.spawn([process.execPath, `server.ts`], {
		cwd: fixture,
		ipc(message) {
			assert.ok(typeof message === `string`)
			listening.resolve(message)
		},
		stdout: `inherit`,
		stderr: `inherit`,
	})
	const close = async () => {
		server.kill()
		await server.exited
	}
	try {
		const url = await Promise.race([
			listening.promise,
			server.exited.then((code) => {
				throw new Error(`Bun dev server exited during startup with code ${code}`)
			}),
		])
		return { url, close }
	} catch (error) {
		await close()
		throw error
	}
}
