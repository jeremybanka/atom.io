import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"

import { build } from "esbuild"

const root = resolve(import.meta.dirname, `..`)
const cssTokenizer = `@csstools/css-tokenizer`
const fixture = await mkdtemp(join(tmpdir(), `spa-no-peers-`))
try {
	const packagePath = join(fixture, `node_modules/@atom.io/spa`)
	await mkdir(packagePath, { recursive: true })
	await cp(join(root, `dist`), join(packagePath, `dist`), { recursive: true })
	await cp(join(root, `package.json`), join(packagePath, `package.json`))
	for (const dependency of [`atom.io`, `csstype`, cssTokenizer]) {
		const target = join(fixture, `node_modules`, dependency)
		await mkdir(dirname(target), { recursive: true })
		await symlink(join(root, `node_modules`, dependency), target)
	}
	await writeFile(
		join(fixture, `package.json`),
		JSON.stringify({ type: `module` }),
	)
	await writeFile(
		join(fixture, `app.tsx`),
		`
import { render } from '@atom.io/spa'
import { BrandMark } from '@atom.io/spa/brand'
import { CapabilityBoundary } from '@atom.io/spa/capability-boundary'
import { cssPresenceCapability } from '@atom.io/spa/css-presence'

const app = (
	<CapabilityBoundary capabilities={[cssPresenceCapability()]}>
		<section css:enter css:exit><BrandMark size={32} /></section>
	</CapabilityBoundary>
)
void render
void app
`,
	)
	await writeFile(
		join(fixture, `tsconfig.json`),
		JSON.stringify({
			compilerOptions: {
				module: `Preserve`,
				moduleResolution: `Bundler`,
				target: `ES2024`,
				strict: true,
				jsx: `react-jsx`,
				jsxImportSource: `@atom.io/spa`,
				skipLibCheck: false,
				noEmit: true,
				types: [],
				lib: [`DOM`, `ESNext`],
			},
			files: [`app.tsx`],
		}),
	)
	const run = (args: string[]) => {
		const result = spawnSync(process.execPath, args, {
			cwd: fixture,
			stdio: `inherit`,
		})
		if (result.error) throw result.error
		assert.equal(result.status, 0)
	}
	const require = createRequire(import.meta.url)
	run([
		join(dirname(require.resolve(`typescript/package.json`)), `bin/tsc`),
		`-p`,
		join(fixture, `tsconfig.json`),
	])
	for (const conditions of [[], [`--conditions=development`]])
		run([
			...conditions,
			`--input-type=module`,
			`-e`,
			`
await import('@atom.io/spa')
const { jsx } = await import('@atom.io/spa/jsx-runtime')
const { renderToString } = await import('@atom.io/spa/server')
const { BrandMark } = await import('@atom.io/spa/brand')
const { CapabilityBoundary } = await import('@atom.io/spa/capability-boundary')
const { cssPresenceCapability } = await import('@atom.io/spa/css-presence')

const html = renderToString(() => jsx(CapabilityBoundary, {
	capabilities: [cssPresenceCapability()],
	children: jsx('section', { 'css:exit': true, children: jsx(BrandMark, {}) }),
}))
if (!html.includes('brand-mark')) throw new Error('Missing static brand')
`,
		])

	for (const entry of [
		`index`,
		`konva`,
		`three`,
		`motion`,
		`css-presence`,
		`capability-boundary`,
		`floating`,
		`brand`,
	]) {
		const output = await build({
			stdin: {
				contents: `export * from './dist/${entry}.js'`,
				resolveDir: root,
			},
			bundle: true,
			write: false,
			metafile: true,
			platform: `browser`,
			format: `esm`,
		})
		const inputs = Object.keys(output.metafile.inputs)
		const allowed =
			entry === `motion`
				? [`motion`, `framer-motion`]
				: entry === `floating`
					? [`@floating-ui/dom`, `@floating-ui/core`, `@floating-ui/utils`]
					: entry === `index` ||
						  entry === `css-presence` ||
						  entry === `capability-boundary`
						? []
						: entry === `brand`
							? [`three`]
							: [entry]
		const forbidden = [
			`motion`,
			`framer-motion`,
			`konva`,
			`three`,
			`@floating-ui/dom`,
			`@floating-ui/core`,
			`@floating-ui/utils`,
			`react`,
			`react-dom`,
		].filter((peer) => !allowed.includes(peer))
		for (const peer of forbidden)
			assert.ok(
				!inputs.some((input) => input.includes(`/node_modules/${peer}/`)),
				`${entry} imports unwanted peer ${peer}`,
			)
		// Style values are validated with the tokenizer on the server only.
		const imports = Object.values(output.metafile.inputs).flatMap(
			(input) => input.imports,
		)
		assert.ok(
			!inputs.some((input) =>
				input.includes(`/node_modules/${cssTokenizer}/`),
			) &&
				!imports.some(({ original, path }) => {
					const specifier = original ?? path
					return (
						specifier === cssTokenizer ||
						specifier.startsWith(`${cssTokenizer}/`)
					)
				}),
			`${entry} imports the server CSS tokenizer`,
		)
	}
	console.log(
		`Base runtime and declarations work without optional peers; integration bundles remain isolated.`,
	)
} finally {
	await rm(fixture, { recursive: true, force: true })
}
