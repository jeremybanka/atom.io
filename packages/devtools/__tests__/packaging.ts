import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
	cp,
	mkdtemp,
	readdir,
	readFile,
	realpath,
	rm,
	writeFile,
} from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

const packageRoot = resolve(import.meta.dirname, `..`)
/** A released SPA that predates devtools' own SPA, to prove the two can differ. */
const OLDER_SPA = `0.0.15`
const fixtureRoot = await mkdtemp(join(tmpdir(), `devtools-packaging-`))
function pnpm(cwd: string, ...args: string[]): void {
	execFileSync(`pnpm`, [`--reporter=append-only`, ...args], {
		cwd,
		stdio: `inherit`,
		timeout: 180_000,
	})
}

try {
	for (const name of [`atom.io`, `spa`, `react`, `devtools`]) {
		pnpm(
			resolve(packageRoot, `..`, name),
			`pack`,
			`--out`,
			join(fixtureRoot, `${name}.tgz`),
		)
	}
	for (const version of [null, `18`, `19`, `older-spa`, `no-spa`] as const) {
		const olderSpa = version === `older-spa`
		const noSpa = version === `no-spa`
		const react = version === `18` || version === `19` ? version : null
		const appRoot = join(fixtureRoot, `consumer-${version ?? `spa`}`)
		const fixture = join(
			packageRoot,
			`__tests__/fixtures`,
			react
				? `react-consumer`
				: olderSpa
					? `older-spa-consumer`
					: noSpa
						? `dom-consumer`
						: `consumer`,
		)
		await cp(fixture, appRoot, { recursive: true })
		await cp(
			join(packageRoot, `peer-environments/coordinated/pnpm-workspace.yaml`),
			join(appRoot, `pnpm-workspace.yaml`),
		)
		const dependencies: Record<string, string> = {
			"atom.io": `file:../atom.io.tgz`,
			...(noSpa
				? {}
				: { "@atom.io/spa": olderSpa ? OLDER_SPA : `file:../spa.tgz` }),
			"@atom.io/devtools": `file:../devtools.tgz`,
			"@types/node": `26.6.6`,
			"happy-dom": `21.0.4`,
			typescript: `7.0.2`,
		}
		if (react)
			Object.assign(dependencies, {
				"@atom.io/react": `file:../react.tgz`,
				"@types/react": react === `18` ? `18.3.31` : `19.3.0`,
				"@types/react-dom": react === `18` ? `18.3.7` : `19.3.0`,
				react: react === `18` ? `18.3.1` : `19.3.1`,
				"react-dom": react === `18` ? `18.3.1` : `19.3.1`,
			})
		await writeFile(
			join(appRoot, `package.json`),
			JSON.stringify({
				name: `devtools-consumer-${version ?? `spa`}`,
				private: true,
				type: `module`,
				dependencies,
			}),
		)
		pnpm(appRoot, `install`, `--ignore-scripts`, `--no-frozen-lockfile`)
		const require = createRequire(join(appRoot, `package.json`))
		const sdkManifest = require.resolve(`atom.io/package.json`)
		if (version === null) {
			// atom.io's command runs the installed Devtools, as does the earlier command name.
			for (const command of [`atom.io`, `atom-io-devtools`]) {
				const help = execFileSync(`pnpm`, [`exec`, command, `--help`], {
					cwd: appRoot,
					encoding: `utf8`,
					timeout: 10_000,
				})
				assert.match(help, /atom\.io get <key>/)
				assert.match(help, /--target/)
				assert.match(help, /--port/)
				assert.match(help, /ATOM_IO_DEVTOOLS_TOKEN/)
			}

			const installed = dirname(
				require.resolve(`@atom.io/devtools/package.json`),
			)
			for (const [entry, ...args] of [
				[join(installed, `dist/bin.js`), `./check.ts`],
				[join(installed, `dist/bin.js`), `gui`, `--target`, `./check.ts`],
				[
					join(dirname(sdkManifest), `dist/cli/atom.x.js`),
					`gui`,
					`--target`,
					`./check.ts`,
				],
			]) {
				const startup = spawnSync(
					process.execPath,
					[
						`--import`,
						`data:text/javascript,setInterval(() => {}, 1000)`,
						entry,
						...args,
					],
					{
						cwd: appRoot,
						encoding: `utf8`,
						timeout: 10_000,
					},
				)
				assert.ifError(startup.error)
				assert.equal(startup.status, 1)
				assert.match(
					startup.stderr,
					args.length === 1
						? /does not have a positional argument/
						: /Use an HTTP\(S\) or WebSocket URL/,
				)
			}
		}
		const sdk = await realpath(require.resolve(`atom.io/package.json`))
		for (const name of [
			...(noSpa ? [] : [`spa`]),
			`devtools`,
			...(react ? [`react`] : []),
		]) {
			const peerRequire = createRequire(
				require.resolve(`@atom.io/${name}/package.json`),
			)
			assert.equal(
				await realpath(peerRequire.resolve(`atom.io/package.json`)),
				sdk,
			)
		}
		const devtoolsRequire = createRequire(
			require.resolve(`@atom.io/devtools/package.json`),
		)
		// Devtools bundles the SPA it runs on. The application's SPA is only an
		// optional peer for the component host, which devtools never imports.
		const devtoolsRoot = dirname(
			require.resolve(`@atom.io/devtools/package.json`),
		)
		const devtoolsManifest = JSON.parse(
			await readFile(join(devtoolsRoot, `package.json`), `utf8`),
		) as Record<string, Record<string, unknown> | undefined>
		for (const field of [`dependencies`, `optionalDependencies`])
			assert.equal(devtoolsManifest[field]?.[`@atom.io/spa`], undefined)
		assert.deepEqual(
			devtoolsManifest[`peerDependenciesMeta`]?.[`@atom.io/spa`],
			{
				optional: true,
			},
		)
		for (const file of await readdir(join(devtoolsRoot, `dist`))) {
			if (!/\.(?:js|d\.ts)$/.test(file)) continue
			const source = await readFile(join(devtoolsRoot, `dist`, file), `utf8`)
			assert.doesNotMatch(source, /["']@atom\.io\/spa(?:\/[^"']*)?["']/, file)
		}
		if (noSpa) {
			// Negative probe: an application without SPA installs none for devtools.
			const spaManifest = [`@atom.io`, `spa`, `package.json`].join(`/`)
			assert.throws(() => require.resolve(spaManifest), {
				code: `MODULE_NOT_FOUND`,
			})
		} else if (olderSpa) {
			const appSpa = JSON.parse(
				await readFile(require.resolve(`@atom.io/spa/package.json`), `utf8`),
			) as { version: string }
			assert.equal(appSpa.version, OLDER_SPA)
		} else {
			const spaRequire = createRequire(
				require.resolve(`@atom.io/spa/package.json`),
			)
			assert.equal(
				await realpath(spaRequire.resolve(`motion/package.json`)),
				await realpath(devtoolsRequire.resolve(`motion/package.json`)),
			)
		}
		// These are negative probes of the isolated consumer, not imports used by this test.
		// Keep names as data so dependency analysis does not infer a dependency on them.
		const absentSpecifiers = react
			? []
			: [
					`react/package.json`,
					`react-dom/package.json`,
					`@atom.io/react/package.json`,
					`@types/react/package.json`,
				]
		for (const name of absentSpecifiers) {
			assert.throws(() => require.resolve(name), { code: `MODULE_NOT_FOUND` })
		}
		const css = await readFile(require.resolve(`@atom.io/devtools/css`), `utf8`)
		assert.match(css, /debugger-panel\.[\w-]+/)
		assert.match(css, /container:\s*atom-io-devtools\s*\/\s*size\b/)
		assert.match(css, /@container atom-io-devtools/)
		assert.doesNotMatch(css, /@container atom-io-\w+-module-atom-io-devtools/)
		const cssPath = require.resolve(`@atom.io/devtools/css`)
		const brandAssets = [...css.matchAll(/\.\/brand-fallback\/[\w@-]+\.webp/g)]
		assert.ok(brandAssets.length > 0)
		for (const [asset] of brandAssets) {
			const bytes = await readFile(new URL(asset, pathToFileURL(cssPath)))
			assert.equal(bytes.toString(`ascii`, 8, 12), `WEBP`)
		}
		const provenance = JSON.parse(
			await readFile(
				new URL(`./fonts/PROVENANCE.json`, pathToFileURL(cssPath)),
				`utf8`,
			),
		) as {
			license: string
			files: { name: string; weight: number; sha256: string }[]
		}
		assert.equal(provenance.license, `MPL-2.0`)
		assert.deepEqual(
			provenance.files.map((file) => file.weight),
			[200, 400, 500],
		)
		assert.match(
			await readFile(new URL(`./fonts/LICENSE`, pathToFileURL(cssPath)), `utf8`),
			/Mozilla Public License/,
		)
		for (const font of provenance.files) {
			const bytes = await readFile(
				new URL(`./fonts/${font.name}`, pathToFileURL(cssPath)),
			)
			assert.equal(createHash(`sha256`).update(bytes).digest(`hex`), font.sha256)
			assert.ok(css.includes(`./fonts/${font.name}`))
		}
		assert.doesNotMatch(css, /url\(["']?\/(?!\/)/)

		execFileSync(process.execPath, [join(appRoot, `check.ts`)], {
			cwd: appRoot,
			stdio: `inherit`,
			timeout: 180_000,
		})
	}
	process.stdout.write(
		`Packed SPA without React, React 18/19, older-SPA and SPA-free consumers retain types, styles, shared SDK identity, SSR and lifecycle behavior.\n`,
	)
} finally {
	await rm(fixtureRoot, { recursive: true, force: true })
}
