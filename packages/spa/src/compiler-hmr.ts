import { createHash } from "node:crypto"

import remapping from "@jridgewell/remapping"
import type { SourceMap } from "magic-string"
import MagicString from "magic-string"
import type { Node } from "oxc-parser"
import { parseSync, visitorKeys } from "oxc-parser"

function walk(
	node: Node,
	visit: (node: Node) => void,
	skip?: (node: Node) => boolean,
): void {
	if (skip?.(node)) return
	visit(node)
	for (const key of visitorKeys[node.type]) {
		const value = (node as unknown as Record<string, unknown>)[key]
		if (Array.isArray(value)) {
			for (const child of value) if (child) walk(child, visit, skip)
		} else if (value) walk(value as Node, visit, skip)
	}
}
const factories = new Set([
	`atom`,
	`atomFamily`,
	`selector`,
	`selectorFamily`,
	`transaction`,
	`timeline`,
	`timelineFamily`,
	`Silo`,
])
function stateIn(program: Node, replacements?: ReadonlySet<string>): boolean {
	const names = new Set(factories)
	walk(program, (node) => {
		if (
			node.type === `ImportDeclaration` &&
			node.source.value.startsWith(`atom.io`)
		) {
			for (const specifier of node.specifiers) {
				if (
					specifier.type === `ImportSpecifier` &&
					specifier.imported.type === `Identifier` &&
					factories.has(specifier.imported.name)
				)
					names.add(specifier.local.name)
			}
		}
	})
	let found = false
	walk(
		program,
		(node) => {
			if (node.type === `CallExpression` || node.type === `NewExpression`) {
				const callee = node.callee
				if (
					(callee.type === `Identifier` && names.has(callee.name)) ||
					(callee.type === `MemberExpression` &&
						!callee.computed &&
						callee.property.type === `Identifier` &&
						factories.has(callee.property.name))
				)
					found = true
			}
		},
		(node) => isHotStateCall(node, replacements),
	)
	return found
}

export function requiresModuleReload(code: string, filename: string): boolean {
	const { program } = parseSync(filename, code)
	return (
		stateIn(program) ||
		program.body.some((node) => {
			if (node.type === `ExportDefaultDeclaration`) return true
			if (node.type === `ExportAllDeclaration`) return node.exportKind !== `type`
			if (node.type !== `ExportNamedDeclaration` || node.exportKind === `type`)
				return false
			if (node.declaration)
				return ![
					`TSInterfaceDeclaration`,
					`TSTypeAliasDeclaration`,
					`TSDeclareFunction`,
				].includes(node.declaration.type)
			return node.specifiers.some((specifier) => specifier.exportKind !== `type`)
		})
	)
}

function componentBrand(node: Node): string | undefined {
	if (
		node.type !== `ExpressionStatement` ||
		node.expression.type !== `AssignmentExpression`
	)
		return undefined
	const { left, right } = node.expression
	if (
		left.type !== `MemberExpression` ||
		left.computed ||
		left.object.type !== `Identifier` ||
		left.property.type !== `Identifier` ||
		left.property.name !== `spa` ||
		right.type !== `Literal` ||
		right.value !== true
	)
		return undefined
	return left.object.name
}

function isHotStateCall(
	node: Node | null | undefined,
	bindings: ReadonlySet<string> | undefined,
): boolean {
	if (!bindings || !node) return false
	if (node.type === `ParenthesizedExpression`)
		return isHotStateCall(node.expression, bindings)
	// Bun emits the instrumented call as the development branch.
	if (node.type === `ConditionalExpression`)
		return isHotStateCall(node.consequent, bindings)
	return (
		node.type === `CallExpression` &&
		node.callee.type === `Identifier` &&
		bindings.has(node.callee.name)
	)
}

/** Instrument only local component exports, composing both edits back to authored JSX. */
export function hotModule(
	code: string,
	filename: string,
	originalMap: SourceMap | string,
	state?: { bindings: ReadonlySet<string>; locals: ReadonlySet<string> },
	bun = false,
):
	| {
			code: string
			map: string
			exports: string[]
	  }
	| undefined {
	const program = parseSync(filename, code, {
		lang: `tsx`,
		preserveParens: true,
	}).program
	if (stateIn(program, state?.bindings)) return
	const components = new Set<string>()
	const declarations = new Map<string, Node>()
	const exports = new Map<string, string[]>()
	const defaults: Extract<Node, { type: `ExportDefaultDeclaration` }>[] = []
	const identifiers = new Set<string>()
	walk(program, (node) => {
		if (node.type === `Identifier`) identifiers.add(node.name)
	})
	const branded = (node: Node): boolean => {
		const name = componentBrand(node)
		if (name) components.add(name)
		return name !== undefined
	}
	const declaration = (node: Node): boolean => {
		if (node.type === `FunctionDeclaration` && node.id) {
			declarations.set(node.id.name, node)
			return true
		}
		if (node.type === `VariableDeclaration`) {
			for (const entry of node.declarations) {
				if (entry.id.type === `Identifier`) declarations.set(entry.id.name, node)
				let unsafe = false
				let init = entry.init
				while (init?.type === `ParenthesizedExpression`) init = init.expression
				if (isHotStateCall(init, state?.bindings)) continue
				if (
					init &&
					init.type !== `ArrowFunctionExpression` &&
					init.type !== `FunctionExpression`
				)
					walk(init, (child) => {
						if (
							[
								`CallExpression`,
								`NewExpression`,
								`TaggedTemplateExpression`,
							].includes(child.type)
						)
							unsafe = true
					})
				if (unsafe) return false
			}
			return true
		}
		return [
			`TSInterfaceDeclaration`,
			`TSTypeAliasDeclaration`,
			`TSDeclareFunction`,
		].includes(node.type)
	}
	const add = (local: string, exported: string) => {
		if (!state?.locals.has(local))
			exports.set(local, [...(exports.get(local) ?? []), exported])
	}
	for (const statement of program.body) {
		if (
			statement.type === `ExportAllDeclaration` &&
			statement.exportKind === `type`
		)
			continue
		if (
			statement.type === `ImportDeclaration` ||
			statement.type === `EmptyStatement`
		)
			continue
		if (
			statement.type === `ExpressionStatement` &&
			(statement.directive ||
				branded(statement) ||
				isHotStateCall(statement.expression, state?.bindings))
		)
			continue
		if (statement.type === `ExportNamedDeclaration`) {
			if (statement.exportKind === `type`) continue
			if (statement.source) return
			if (statement.declaration) {
				const node = statement.declaration
				if (!declaration(node)) return
				if (node.type === `FunctionDeclaration` && node.id)
					add(node.id.name, node.id.name)
				if (node.type === `VariableDeclaration`)
					for (const entry of node.declarations) {
						if (entry.id.type !== `Identifier`) return
						add(entry.id.name, entry.id.name)
					}
			} else
				for (const specifier of statement.specifiers) {
					if (specifier.exportKind === `type`) continue
					add(
						// Local export names are identifiers; string names require a source above.
						(specifier.local as { name: string }).name,
						specifier.exported.type === `Identifier`
							? specifier.exported.name
							: specifier.exported.value,
					)
				}
		} else if (statement.type === `ExportDefaultDeclaration`) {
			const node = statement.declaration
			if (node.type === `Identifier`) {
				if (state?.locals.has(node.name)) continue
				add(node.name, `default`)
			} else if (node.type === `FunctionDeclaration` && node.id) {
				declaration(node)
				add(node.id.name, `default`)
			} else return
			defaults.push(statement)
		} else if (!declaration(statement)) return
	}
	if (
		!exports.size ||
		[...exports.keys()].some(
			(name) => !components.has(name) || !declarations.has(name),
		)
	)
		return
	const output = new MagicString(code)
	const mutable = new Set<Node>()
	for (const name of exports.keys()) {
		const node = declarations.get(name)!
		if (
			node.type === `VariableDeclaration` &&
			node.kind === `const` &&
			!mutable.has(node)
		) {
			output.update(node.start, node.start + 5, `let`)
			mutable.add(node)
		}
	}
	for (const node of defaults) {
		const value = node.declaration
		const name =
			value.type === `Identifier`
				? value.name
				: (value as { id: { name: string } }).id.name
		const prefix = code.slice(node.start, value.start)
		for (const token of prefix.matchAll(
			/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|\b(?:export|default)\b/g,
		)) {
			if (token[0] === `export` || token[0] === `default`)
				output.update(
					node.start + token.index,
					node.start + token.index + token[0].length,
					value.type === `Identifier` && token[0] === `export` ? `export {` : ``,
				)
		}
		if (value.type === `Identifier`)
			output.appendLeft(value.end, ` as default }`)
		else output.appendLeft(node.end, `;\nexport { ${name} as default };`)
	}
	const uid = (base: string) => {
		let name = base
		while (identifiers.has(name)) name += `_`
		identifiers.add(name)
		return name
	}
	const register = uid(`__spaHotRegister`),
		refresh = uid(`__spaHotRefresh`)
	output.appendLeft(
		injectionPoint(program),
		`\nimport { registerComponent as ${register}, ${bun ? `queueBunRefresh` : `refresh`} as ${refresh} } from "@atom.io/spa/hot";\n`,
	)
	output.append(`\nif (import.meta.hot) {\n`)
	for (const [name, aliases] of exports)
		output.append(
			`${name} = ${register}(${JSON.stringify(filename)}, ${JSON.stringify(aliases.sort()[0])}, ${name});\n`,
		)
	output.append(
		`import.meta.hot.accept(() => ${refresh}(${JSON.stringify(filename)}));\n}\n`,
	)
	return {
		code: output.toString(),
		map: remapping(
			[
				output
					.generateMap({
						source: filename,
						includeContent: true,
						hires: true,
					})
					.toString(),
				originalMap.toString(),
			],
			() => null,
		).toString(),
		exports: [...exports.values()].flat().sort(),
	}
}

const retainedFactories = new Set([
	...factories,
	`mutableAtom`,
	`mutableAtomFamily`,
])

const replaceableFactories = new Map([
	[`atom`, `hotAtom`],
	[`atomFamily`, `hotAtomFamily`],
	[`selector`, `hotReadonlySelector`],
	[`selectorFamily`, `hotReadonlySelectorFamily`],
])

function fingerprint(node: unknown): string {
	const normalized = JSON.stringify(node, (key, value: unknown) => {
		if (key === `start` || key === `end` || key === `raw`) return undefined
		return typeof value === `bigint` ? String(value) : value
	})
	return createHash(`sha256`).update(normalized).digest(`hex`)
}

interface HotStateModule {
	code: string
	map: string
	kinds: Map<string, string>
	bindings: ReadonlySet<string>
	locals: ReadonlySet<string>
	remainder: string
	componentRemainder: string
	flush: string
}

export type HotStateBoundary = Pick<
	HotStateModule,
	`kinds` | `remainder` | `componentRemainder`
> & { componentExports: string | undefined }

export function describeHotState(
	state: HotStateModule,
	exports?: readonly string[],
): HotStateBoundary {
	const { kinds, remainder, componentRemainder } = state
	return {
		kinds,
		remainder,
		componentRemainder,
		componentExports: exports?.join(`\0`),
	}
}

export function canReplaceHotState(
	previous: HotStateBoundary,
	next: HotStateBoundary,
): boolean {
	return (
		[...next.kinds].every(
			([key, kind]) =>
				!previous.kinds.has(key) || previous.kinds.get(key) === kind,
		) &&
		(next.remainder === previous.remainder ||
			(next.componentExports !== undefined &&
				next.componentExports === previous.componentExports &&
				next.componentRemainder === previous.componentRemainder))
	)
}

export function prepareHotModule(
	source: string,
	id: string,
	compiled: { code: string; map: SourceMap } | undefined,
	acceptedState?: boolean,
	bun = false,
): {
	state: HotStateModule | null | undefined
	component: ReturnType<typeof hotModule>
} {
	const state =
		acceptedState === undefined
			? undefined
			: hotStateModule(
					compiled?.code ?? source,
					id,
					acceptedState,
					compiled?.map,
					bun,
				)
	const component = compiled
		? hotModule(
				state?.code ?? compiled.code,
				id,
				state?.map ?? compiled.map,
				state ?? undefined,
				bun,
			)
		: undefined
	return { state, component }
}

/** Instrument state definitions independently of their neighboring declarations. */
function hotStateModule(
	code: string,
	filename: string,
	previouslyAccepted: boolean,
	originalMap?: SourceMap,
	bun = false,
): HotStateModule | null | undefined {
	const { program, errors } = parseSync(filename, code)
	if (errors.length) return null
	const imports = new Map<string, string>()
	const namespaces = new Set<string>()
	const identifiers = new Set<string>()
	walk(program, (node) => {
		if (node.type === `Identifier`) identifiers.add(node.name)
		if (node.type !== `ImportDeclaration` || node.source.value !== `atom.io`)
			return
		for (const specifier of node.specifiers) {
			if (specifier.type === `ImportNamespaceSpecifier`)
				namespaces.add(specifier.local.name)
			if (
				specifier.type === `ImportSpecifier` &&
				specifier.imported.type === `Identifier`
			)
				imports.set(specifier.local.name, specifier.imported.name)
		}
	})
	const uid = (base: string) => {
		let name = base
		while (identifiers.has(name)) name += `_`
		identifiers.add(name)
		return name
	}
	const output = new MagicString(code)
	const generated = new Map<string, string>()
	const locals = new Set<string>()
	const instrumented = new Set<Node>()
	const kinds = new Map<string, string>()
	const components = new Set(program.body.map(componentBrand))
	const retained = new Map<Node, string>()
	function instrument(node: Node, name: string): void {
		if (node.type !== `CallExpression` && node.type !== `NewExpression`) return
		const { callee } = node
		const imported =
			callee.type === `Identifier`
				? imports.get(callee.name)
				: callee.type === `MemberExpression` &&
					  !callee.computed &&
					  callee.object.type === `Identifier` &&
					  namespaces.has(callee.object.name) &&
					  callee.property.type === `Identifier`
					? callee.property.name
					: undefined
		if (!imported || !retainedFactories.has(imported)) return
		const factory = replaceableFactories.get(imported)
		const options = node.arguments[0]
		const key =
			factory &&
			node.type === `CallExpression` &&
			node.arguments.length === 1 &&
			options?.type === `ObjectExpression`
				? stateKey(options, factory.startsWith(`hotReadonlySelector`))
				: undefined
		if (!factory || key === undefined || kinds.has(key) || !options) {
			retained.set(node, name)
			return
		}
		kinds.set(key, factory)
		let local = generated.get(factory)
		if (!local)
			generated.set(factory, (local = uid(`__spaHot${factory.slice(3)}`)))
		output.overwrite(callee.start, callee.end, local)
		output.appendLeft(options.start, `${JSON.stringify(fingerprint(node))}, `)
		if (bun) {
			// Bun passes the same plugin config to development and production HTML
			// routes. Its bundler folds import.meta.hot away in production.
			output.prependLeft(node.start, `(import.meta.hot ? `)
			output.appendLeft(node.end, ` : ${code.slice(node.start, node.end)})`)
		}
		instrumented.add(node)
	}
	for (const statement of program.body) {
		const declaration =
			statement.type === `ExportNamedDeclaration`
				? statement.declaration
				: statement
		if (declaration?.type === `VariableDeclaration`) {
			for (const entry of declaration.declarations) {
				if (entry.id.type !== `Identifier` || !entry.init) continue
				instrument(entry.init, entry.id.name)
				if (instrumented.has(entry.init)) locals.add(entry.id.name)
			}
		} else if (declaration?.type === `ExportDefaultDeclaration`) {
			instrument(declaration.declaration, `default`)
		} else if (declaration?.type === `ExpressionStatement`) {
			instrument(declaration.expression, String(retained.size))
		}
	}
	if (!generated.size && !previouslyAccepted) return

	// Unchanged definitions still run their authored module, but retaining an
	// unsupported resource avoids registering a second timeline or selector.
	if (retained.size) {
		const cache = uid(`__spaHotRetained`)
		const pos = injectionPoint(program)
		output.appendLeft(
			pos,
			`
const ${cache} = import.meta.hot ? (import.meta.hot.data.atomIoRetained ??= new Map()) : undefined;
`,
		)
		for (const [node, name] of retained) {
			const key = JSON.stringify(`${name}:${fingerprint(node)}`)
			output.prependLeft(
				node.start,
				`(import.meta.hot ? (${cache}.has(${key}) ? ${cache}.get(${key}) : (${cache}.set(${key}, `,
			)
			output.appendLeft(
				node.end,
				`), ${cache}.get(${key}))) : ${code.slice(node.start, node.end)})`,
			)
		}
	}
	const flush = uid(`__spaFlushHotState`)
	const bindings = [...generated].map(
		([factory, local]) => `${factory} as ${local}`,
	)
	bindings.push(`flushHotState as ${flush}`)
	output.appendLeft(
		injectionPoint(program),
		`
import { ${bindings.join(`, `)} } from "atom.io/internal";
`,
	)
	let flushCallback = flush
	if (bun) {
		const queue = uid(`__spaQueueBunState`)
		output.appendLeft(
			injectionPoint(program),
			`
import { queueBunState as ${queue} } from "@atom.io/spa/hot";
`,
		)
		flushCallback = `() => ${queue}(${flush})`
	}

	function remainder(omitComponents: boolean): string {
		const rest: Node[] = []
		for (const statement of program.body) {
			if (
				statement.type === `EmptyStatement` ||
				(omitComponents && componentBrand(statement))
			)
				continue
			const declaration =
				statement.type === `ExportNamedDeclaration`
					? statement.declaration
					: statement
			if (declaration?.type === `VariableDeclaration`) {
				const declarations = declaration.declarations.filter(
					({ id, init }) =>
						!(init && instrumented.has(init)) &&
						!(
							omitComponents &&
							id.type === `Identifier` &&
							components.has(id.name)
						),
				)
				if (declarations.length) {
					const filtered = { ...declaration, declarations }
					rest.push(
						statement.type === `ExportNamedDeclaration`
							? { ...statement, declaration: filtered }
							: filtered,
					)
				}
			} else if (
				declaration?.type === `ExpressionStatement` &&
				instrumented.has(declaration.expression)
			) {
				continue
			} else if (statement.type === `ExportDefaultDeclaration`) {
				const value = statement.declaration
				if (
					!instrumented.has(value) &&
					!(value.type === `Identifier` && locals.has(value.name)) &&
					!(omitComponents && isNamedComponent(value, components))
				)
					rest.push(statement)
			} else if (
				statement.type === `ExportNamedDeclaration` &&
				!statement.declaration &&
				!statement.source
			) {
				const specifiers = statement.specifiers.filter(
					({ local }) =>
						local.type !== `Identifier` ||
						(!locals.has(local.name) &&
							!(omitComponents && components.has(local.name))),
				)
				if (specifiers.length) rest.push({ ...statement, specifiers })
			} else if (!(
				omitComponents &&
				declaration &&
				isNamedComponent(declaration, components)
			)) {
				rest.push(statement)
			}
		}
		const names = new Set<string>()
		for (const node of rest) {
			if (node.type === `ImportDeclaration`) continue
			walk(node, (child) => {
				if (child.type === `Identifier`) names.add(child.name)
			})
		}
		return fingerprint(
			rest.flatMap((node): Node[] => {
				if (
					node.type !== `ImportDeclaration` ||
					node.source.value !== `atom.io` ||
					!node.specifiers.length
				)
					return [node]
				const specifiers = node.specifiers.filter(
					(entry) =>
						names.has(entry.local.name) ||
						(entry.type !== `ImportNamespaceSpecifier` &&
							(entry.type !== `ImportSpecifier` ||
								entry.imported.type !== `Identifier` ||
								!replaceableFactories.has(entry.imported.name))),
				)
				return specifiers.length ? [{ ...node, specifiers }] : []
			}),
		)
	}

	const map = output
		.generateMap({ source: filename, includeContent: true, hires: true })
		.toString()
	return {
		kinds,
		locals,
		bindings: new Set(generated.values()),
		flush: flushCallback,
		code: output.toString(),
		map: originalMap
			? remapping([map, originalMap.toString()], () => null).toString()
			: map,
		remainder: remainder(false),
		componentRemainder: remainder(true),
	}
}

function isNamedComponent(
	node: Node,
	components: Set<string | undefined>,
): boolean {
	return (
		(node.type === `Identifier` && components.has(node.name)) ||
		(node.type === `FunctionDeclaration` &&
			!!node.id &&
			components.has(node.id.name))
	)
}

function injectionPoint(program: Extract<Node, { type: `Program` }>): number {
	let position = program.hashbang?.end ?? 0
	for (const statement of program.body) {
		if (statement.type !== `ExpressionStatement` || !statement.directive) break
		position = statement.end
	}
	return position
}

function stateKey(
	options: Extract<Node, { type: `ObjectExpression` }>,
	readonly: boolean,
): string | undefined {
	// A cooked template string is only null after a bad escape, which oxc rejects.
	let key: string | null | undefined
	for (const property of options.properties) {
		if (property.type !== `Property` || property.computed) return
		// A non-computed key is an identifier or a literal.
		const name =
			property.key.type === `Identifier`
				? property.key.name
				: (property.key as Extract<Node, { type: `Literal` }>).value
		if (readonly && (name === `const` || name === `set`)) return
		if (name !== `key`) continue
		const value = property.value
		key =
			value.type === `Literal` && typeof value.value === `string`
				? value.value
				: value.type === `TemplateLiteral` && !value.expressions.length
					? value.quasis[0].value.cooked
					: undefined
	}
	return key ?? undefined
}
