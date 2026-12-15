// @vitest-environment node

import { afterEach, expect, it, vi } from "vitest"

import { launch } from "../../src/cli/launch.ts"

vi.mock(`../../src/cli/launch.ts`, () => ({ launch: vi.fn() }))

/** Stand in for the process, so that the command's exit code stays out of the test run's. */
function invokedAs(...args: string[]) {
	const stand = {
		argv: [process.execPath, `atom.io`, ...args],
		cwd: () => `/project`,
		exitCode: undefined as number | undefined,
		stderr: { write: vi.fn() },
	}
	vi.stubGlobal(`process`, stand)
	return stand
}

afterEach(() => {
	vi.resetModules()
	vi.clearAllMocks()
	vi.unstubAllGlobals()
})

it(`launches the command it was given from the folder it was run in`, async () => {
	const stand = invokedAs(`get`, `count`)
	await import(`../../src/cli/atom.x.ts`)
	expect(launch).toHaveBeenCalledExactlyOnceWith([`get`, `count`], `/project`)
	expect(stand.exitCode).toBeUndefined()
	expect(stand.stderr.write).not.toHaveBeenCalled()
})

it.each([
	[new Error(`Devtools is not installed`), `Devtools is not installed\n`],
	[`The command stopped`, `The command stopped\n`],
])(
	`reports a launch that fails with %o and exits with 1`,
	async (thrown, report) => {
		vi.mocked(launch).mockRejectedValueOnce(thrown)
		const stand = invokedAs()
		await import(`../../src/cli/atom.x.ts`)
		expect(stand.stderr.write).toHaveBeenCalledExactlyOnceWith(report)
		expect(stand.exitCode).toBe(1)
	},
)
