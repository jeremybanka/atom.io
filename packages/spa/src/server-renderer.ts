import type { ReadableToken } from "atom.io"
import type { Canonical } from "atom.io/foundations/canonical"
import type { RootStore } from "atom.io/internal"

import { capabilityNamespace, readCapabilityStyles } from "./capabilities.ts"
import type { Children, RootOptions, Scope } from "./core.ts"
import {
	createRoot,
	createScope,
	dispose,
	plain,
	untrack,
	within,
} from "./core.ts"
import { identifyChildren, trackKeys } from "./identity.ts"
import { Fragment } from "./jsx-runtime.ts"
import { instanceProps } from "./props.ts"
import { serializeBoundStyle } from "./style-serialization.ts"

const escape = (value: unknown): string =>
	String(value).replace(
		/[&<>"']/g,
		(char) =>
			({ "&": `&amp;`, "<": `&lt;`, ">": `&gt;`, '"': `&quot;`, "'": `&#39;` })[
				char
			]!,
	)
const voidTags =
	/^(area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/
const booleans = new Set(
	`allowfullscreen async autofocus autoplay checked controls credentialless default defer disabled disablepictureinpicture disableremoteplayback formnovalidate inert ismap itemscope loop multiple muted nomodule novalidate open playsinline readonly required reversed selected shadowrootclonable shadowrootdelegatesfocus shadowrootserializable`.split(
		` `,
	),
)
function stringify(
	value: Children,
	owner: Scope,
	namespace = `html`,
	selectValue?: string | number,
	initialKey?: Canonical,
): string {
	if (typeof value === `function`) {
		const values = within(owner, () => untrack(() => identifyChildren(value())))
		return (
			`<!--{-->` +
			values
				.map(
					({ value: child, key }) =>
						`<!--[-->${within(owner, () => stringify(child, createScope(owner), namespace, selectValue, key))}<!--]-->`,
				)
				.join(``) +
			`<!--}-->`
		)
	}
	if (Array.isArray(value))
		return value
			.map((child) => stringify(child, owner, namespace, selectValue))
			.join(``)
	if (value == null || typeof value === `boolean`) return ``
	if (typeof value !== `object`) return `<!--t-->${escape(value)}`
	if (!(`type` in value) || !(`props` in value))
		throw new TypeError(`spa: invalid child`)
	const { type, props } = value
	if (!type || type === Fragment)
		return stringify(() => props[`children`], owner, namespace, selectValue)
	if (typeof type === `function`) {
		const childOwner = createScope(owner)
		return within(childOwner, () =>
			stringify(
				trackKeys(untrack(() => type(instanceProps(() => props, initialKey)))),
				childOwner,
				namespace,
				selectValue,
			),
		)
	}
	if (!/^[A-Za-z][\w.:-]*$/.test(type)) throw new Error(`spa: invalid tag`)
	if (type === `astro-slot`)
		return `<astro-slot${props[`name`] ? ` name="${escape(props[`name`])}"` : ``}>${props[`innerHTML`] ?? ``}</astro-slot>`
	const ns = type === `svg` ? `svg` : namespace
	const keys = Object.keys(props)
	const hasStyle = keys.includes(`style`)
	const style = hasStyle ? props[`style`] : undefined
	if (style != null && typeof style !== `string`)
		throw new TypeError(`spa: CSS string required`)
	const declarations = readCapabilityStyles(owner, props, keys)
	const inlineStyle = declarations
		? serializeBoundStyle(style ?? undefined, declarations)
		: (style ?? undefined)
	if (!hasStyle && inlineStyle !== undefined) keys.push(`style`)
	let attrs = ``
	let textValue: string | number | undefined
	for (let key of keys) {
		if (
			capabilityNamespace(key) !== undefined ||
			key === `children` ||
			key === `ref` ||
			key === `key` ||
			key.startsWith(`on`)
		)
			continue
		if (
			/^(innerHTML|outerHTML|textContent|innerText|dangerouslySetInnerHTML)$/.test(
				key,
			)
		)
			throw new Error(`spa: owned content`)
		let attribute = key === `style` ? inlineStyle : props[key]
		if (ns === `html`) {
			if (key === `defaultValue` && (type === `input` || type === `textarea`)) {
				if (props[`value`] != null) continue
				key = `value`
			} else if (key === `defaultChecked` && type === `input`) {
				if (props[`checked`] != null) continue
				key = `checked`
			}
		}
		if (key === `className`) key = `class`
		if (key === `htmlFor`) key = `for`
		if (!/^[^\s"'<>/=]+$/.test(key)) throw new Error(`spa: invalid attribute`)
		if (key === `value` && (type === `select` || type === `textarea`)) {
			textValue = attribute ?? textValue
			continue
		}
		const boolean =
			ns === `html` &&
			(booleans.has(key.toLowerCase()) ||
				(/^(capture|download|hidden)$/.test(key) &&
					typeof attribute === `boolean`))
		if (attribute == null || (boolean && !attribute)) continue
		attrs += boolean ? ` ${key}=""` : ` ${key}="${escape(attribute)}"`
	}
	if (
		type === `option` &&
		selectValue !== undefined &&
		String(props[`value`]) === String(selectValue)
	)
		attrs += ` selected=""`
	if (ns === `html` && voidTags.test(type)) return `<${type}${attrs}>`
	if (ns === `html` && /^(textarea|title|style|script)$/.test(type)) {
		let text = plain(
			type === `textarea` ? (textValue ?? props[`children`]) : props[`children`],
		)
		if (type === `textarea` && text.startsWith(`\n`)) text = `\n${text}`
		if (/^(script|style)$/.test(type) && new RegExp(`</${type}`, `i`).test(text))
			throw new Error(`spa: unsafe raw text`)
		return `<${type}${attrs}>${/^(script|style)$/.test(type) ? text : escape(text)}</${type}>`
	}
	const children = stringify(
		() => props[`children`],
		owner,
		type === `foreignObject` ? `html` : ns,
		type === `select` ? textValue : selectValue,
	)
	return `<${type}${attrs}>${children}</${type}>`
}

export function renderToStringWithReads(
	setup: () => Children,
	options: RootOptions = {},
	onRead?: (
		value: unknown,
		token: ReadableToken<unknown>,
		store: RootStore,
	) => void,
): string {
	const root = createRoot(options, true)
	root._onRead = onRead
	if (/--|[<>]/.test(root._prefix)) throw new Error(`spa: invalid idPrefix`)
	try {
		return `<!--w:${root._prefix}-->${within(root, () => stringify(trackKeys(untrack(setup)), root))}<!--/w-->`
	} finally {
		dispose(root)
	}
}
