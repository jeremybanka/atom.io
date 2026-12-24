import type { Canonical } from "atom.io/foundations/canonical"

import { capabilityProps } from "./capabilities.ts"
import type {
	Accessor,
	Children,
	RootOptions,
	Scope,
	SpaElement,
} from "./core.ts"
import {
	createRoot,
	createScope,
	dispose,
	fail,
	invalidate,
	observe,
	plain,
	untrack,
	within,
} from "./core.ts"
import { bindForm, changeHandler, controlValue } from "./dom-forms.ts"
import { hotRoot, trackRoot } from "./hot.ts"
import { identifyChildren, trackKeys } from "./identity.ts"
import { applyStyle, type StyleChanges } from "./inline-style.ts"
import { Fragment } from "./jsx-runtime.ts"
import type { PresenceCollection } from "./presence.ts"
import { instanceProps } from "./props.ts"

const HTML = `http://www.w3.org/1999/xhtml`
const SVG = `http://www.w3.org/2000/svg`
type Cursor = {
	node: Node | null
	report(expected: Node | null, found: Node | null): void
}
type RecordNode = {
	_value: Children
	_scope: Scope
	_start: Node
	_end: Node
	_index: number
}
function compatible(record: RecordNode, child: Children): boolean {
	return (
		typeof record._value === typeof child &&
		(record._value as SpaElement | null)?.type ===
			(child as SpaElement | null)?.type
	)
}

function finish(cursor?: Cursor): void {
	if (cursor?.node) {
		cursor.report(null, cursor.node)
		while (cursor.node) {
			const node: Node = cursor.node
			cursor.node = node.nextSibling
			;(node as ChildNode).remove()
		}
	}
}

function take(
	node: Node,
	parent: Node,
	before: Node | null,
	owner: Scope,
	cursor?: Cursor,
): Node {
	if (
		cursor &&
		!(node.nodeType === 3 && !node.nodeValue && cursor.node?.nodeType !== 3)
	) {
		const found = cursor.node
		if (
			!found ||
			found.nodeType !== node.nodeType ||
			found.nodeName !== node.nodeName ||
			(found as Element).namespaceURI !== (node as Element).namespaceURI ||
			(node.nodeType !== 1 && found.nodeValue !== node.nodeValue)
		) {
			cursor.report(node, found)
			parent.insertBefore(node, found)
			cursor.node = found?.nextSibling ?? null
			;(found as ChildNode | null)?.remove()
		} else {
			node = found
			cursor.node = found.nextSibling
		}
	} else parent.insertBefore(node, cursor ? cursor.node : before)
	if (import.meta.env.DEV && node.nodeType !== 8) owner._inspection?.node(node)
	owner._cleanups.add(() => {
		;(node as ChildNode).remove()
	})
	return node
}
function comment(
	value: string,
	parent: Node,
	before: Node | null,
	owner: Scope,
	cursor?: Cursor,
): Node {
	return take(
		parent.ownerDocument!.createComment(value),
		parent,
		before,
		owner,
		cursor,
	)
}
function property(
	element: Element,
	key: string,
	value: any,
	previous: any,
): void {
	if (/^(key|children|ref)$/.test(key)) return
	if (key === `innerHTML` && element.localName === `astro-slot`) return
	if (
		/^(innerHTML|outerHTML|textContent|innerText|dangerouslySetInnerHTML)$/.test(
			key,
		)
	)
		throw new Error(import.meta.env.DEV ? `spa: owned content` : undefined)
	if (key.startsWith(`on`)) {
		const capture = /(?<!Pointer)Capture$/.test(key)
		const event = key
			.slice(2, capture ? -7 : undefined)
			.toLowerCase()
			.replace(`doubleclick`, `dblclick`)
		const events =
			event === `change`
				? [`input`, `change`]
				: [event === `focus` ? `focusin` : event === `blur` ? `focusout` : event]
		if (previous)
			for (const name of events)
				element.removeEventListener(
					name,
					event === `change` ? changeHandler(previous) : previous,
					capture,
				)
		if (value != null) {
			if (import.meta.env.DEV && typeof value !== `function`)
				throw new Error(`spa: event handler`)
			for (const name of events)
				element.addEventListener(
					name,
					event === `change` ? changeHandler(value) : value,
					capture,
				)
		}
		return
	}
	if (key === `className`) key = `class`
	if (key === `htmlFor`) key = `for`
	if (
		element.namespaceURI === SVG &&
		key === `focusable` &&
		typeof value === `boolean`
	)
		value = String(value)
	if (
		element.namespaceURI === HTML &&
		key in element &&
		!/^(style|form|list)$/.test(key)
	) {
		const target = element as any
		if (
			key === `value` &&
			/^(input|textarea|select)$/.test(element.localName) &&
			value != null
		)
			controlValue(target, value)
		else target[key] = value ?? (typeof target[key] === `boolean` ? false : ``)
		if (value == null) element.removeAttribute(key)
	} else if (value == null || (value === false && !/^(aria-|data-)/.test(key)))
		element.removeAttribute(key)
	else
		element.setAttribute(
			key,
			value === true && !/^(aria-|data-)/.test(key) ? `` : String(value),
		)
}

function mount(
	value: Children,
	parent: Node,
	before: Node | null,
	owner: Scope,
	namespace: string,
	cursor?: Cursor,
	wholeParent = false,
	source = () => value,
	initialKey?: Canonical,
): void {
	if (typeof value === `function`) {
		// An element already bounds its own children. Only nested expressions
		// need anchors to distinguish their range from adjacent siblings.
		const begin = wholeParent
			? null
			: comment(`{`, parent, before, owner, cursor)
		let end: Node | null = null
		let records = new Map<string | number, RecordNode>()
		let presence: PresenceCollection<RecordNode, Children> | undefined
		const retire = (
			record: RecordNode,
			key: unknown,
			eligible: boolean,
			index: number,
		) => {
			if (presence) presence.remove(record, key, eligible, index, () => {})
			else dispose(record._scope)
		}
		let initial = cursor
		observe(
			owner,
			() => identifyChildren((source() as () => Children)()),
			(values) => {
				presence ??= owner._root._presence?.collection(
					(record: RecordNode) => record._scope,
					compatible,
				)
				const kept = new Map<string | number, RecordNode>()
				let previous: RecordNode | undefined
				const focus = parent.ownerDocument!.activeElement as HTMLElement | null
				for (let index = 0; index < values.length; index++) {
					const { value: child, key, id } = values[index]
					let record = records.get(id)
					if (record && !compatible(record, child)) {
						retire(
							record,
							id,
							child == null || typeof child === `boolean`,
							record._index,
						)
						record = undefined
					}
					record ??= presence?.take(id, child)
					if (!record) {
						const anchor = previous?._end ?? begin
						const at = anchor ? anchor.nextSibling : parent.firstChild
						const childOwner = createScope(owner)
						record = {
							_index: index,
							_value: child,
							_scope: childOwner,
							_start: comment(`[`, parent, at, childOwner, initial),
							_end: null!,
						}
						const held = record
						mount(
							child,
							parent,
							at,
							childOwner,
							namespace,
							initial,
							false,
							() => held._value,
							key,
						)
						record._end = comment(`]`, parent, at, childOwner, initial)
					} else {
						// Frozen descriptors opt into reuse; mutable props and accessors must refresh.
						const reusable =
							record._value === child &&
							typeof child === `object` &&
							child !== null &&
							Object.isFrozen(child) &&
							Object.isFrozen((child as SpaElement).props)
						record._value = child
						owner._root._presence?.resume(record._scope)
						if (!reusable) invalidate(record._scope)
					}
					record._index = index
					previous = record
					kept.set(id, record)
				}
				for (const [key, record] of records)
					if (!kept.has(key)) retire(record, key, true, record._index)
				if (!initial) {
					let at = end ?? before
					const rendered = presence?.merge([...kept.values()]) ?? [
						...kept.values(),
					]
					for (const record of rendered.reverse()) {
						if (record._end.nextSibling !== at) {
							const range = parent.ownerDocument!.createRange()
							range.setStartBefore(record._start)
							range.setEndAfter(record._end)
							parent.insertBefore(range.extractContents(), at)
						}
						at = record._start
					}
					if (
						focus?.isConnected &&
						!focus.closest(`[inert]`) &&
						focus !== parent.ownerDocument!.activeElement
					)
						focus.focus({ preventScroll: true })
				}
				initial = undefined
				records = kept
			},
		)
		if (begin) end = comment(`}`, parent, before, owner, cursor)
		return
	}
	if (Array.isArray(value)) {
		for (const child of value)
			mount(child, parent, before, owner, namespace, cursor)
		return
	}
	if (value == null || typeof value === `boolean`) return
	if (typeof value !== `object`) {
		comment(`t`, parent, before, owner, cursor)
		const text = take(
			parent.ownerDocument!.createTextNode(String(value)),
			parent,
			before,
			owner,
			cursor,
		)
		observe(owner, source as Accessor<string | number | bigint>, (next) => {
			const data = String(next)
			if (text.nodeValue !== data) text.nodeValue = data
		})
		return
	}
	if (import.meta.env.DEV && (!(`type` in value) || !(`props` in value)))
		throw new Error(`spa: invalid child`)
	const vnode = value as SpaElement
	const props = instanceProps(() => (source() as SpaElement).props, initialKey)
	if (!vnode.type || vnode.type === Fragment) {
		mount(() => props[`children`], parent, before, owner, namespace, cursor)
		return
	}
	if (typeof vnode.type === `function`) {
		const childOwner = createScope(owner)
		if (import.meta.env.DEV && owner._inspection) {
			const instance = owner._inspection.component(
				vnode.type.name || `Component`,
			)
			childOwner._inspection = instance
		}
		const output = within(childOwner, () =>
			untrack(() => (vnode.type as Function)(props)),
		)
		mount(trackKeys(output), parent, before, childOwner, namespace, cursor)
		return
	}
	const ns = vnode.type === `svg` ? SVG : namespace
	const element = take(
		parent.ownerDocument!.createElementNS(ns, vnode.type),
		parent,
		before,
		owner,
		cursor,
	) as Element
	const root = owner._root
	const mounts = root._flushing
	mounts?.add(element)
	if (ns === HTML && /^(input|textarea|select)$/.test(vnode.type))
		bindForm(element as HTMLInputElement, props, owner)
	if (ns === HTML && (props[`autoFocus`] || props[`autofocus`])) {
		root._mounts!.push(() => {
			if (!owner._dead) (element as HTMLElement).focus()
		})
	}
	if (vnode.type === `astro-slot`) {
		if (!cursor) element.innerHTML = props[`innerHTML`] ?? ``
	} else if (ns === HTML && /^(textarea|title|style|script)$/.test(vnode.type)) {
		observe(
			owner,
			() =>
				plain(
					vnode.type === `textarea`
						? (props[`value`] ?? props[`children`])
						: props[`children`],
				),
			(text) => {
				if (element.textContent !== text) element.textContent = text
			},
		)
	} else {
		const children = cursor
			? { node: element.firstChild, report: cursor.report }
			: undefined
		if (
			!/^(area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/.test(
				vnode.type,
			) ||
			ns !== HTML
		)
			mount(
				() => props[`children`] ?? [],
				element,
				null,
				owner,
				vnode.type === `foreignObject` ? HTML : ns,
				children,
				true,
			)
		finish(children)
	}
	let previous: Record<string, any> = {}
	let hydrating = Boolean(cursor)
	const nativeProps = capabilityProps(
		owner,
		{
			kind: `dom`,
			node: element,
			initialMount: !root._mounted || mounts?.has(parent),
		},
		() => ({ ...props }),
		(next) => {
			let styleChanges: StyleChanges | undefined
			for (const key in { ...previous, ...next })
				if (key === `style`) {
					styleChanges = applyStyle(element, next[key], previous[key], hydrating)
					previous[key] = next[key]
				} else if (
					!Object.is(previous[key], next[key]) ||
					typeof next[key] === `object`
				) {
					property(element, key, next[key], previous[key])
					previous[key] = next[key]
				}
			previous = next
			hydrating = false
			return styleChanges
		},
	)
	owner._cleanups.add(() => {
		for (const key in previous)
			if (key.startsWith(`on`)) property(element, key, null, previous[key])
	})
	observe(owner, () => ({ ...props }), nativeProps)
	const ref = untrack(() => props[`ref`])
	if (ref) {
		root._mounts!.unshift(() => {
			if (!owner._dead) {
				owner._cleanups.add(() => ref(null))
				within(owner, () => ref(element))
			}
		})
	}
}

export interface SpaRoot {
	dispose(): void
	flush(): void
}
function start(
	setup: () => Children,
	host: Element,
	options: RootOptions,
	hydrating: boolean,
	before: Node | null = null,
): SpaRoot {
	let reported = false
	const cursor: Cursor | undefined = hydrating
		? {
				node: host.firstChild,
				report(expected, found) {
					if (!reported) {
						reported = true
						// eslint-disable-next-line no-console -- Recoverable degradation must remain human-readable in production.
						console.warn(
							`spa: hydration mismatch. Repairing server HTML to match the browser view; replaced nodes may lose focus or unsaved input.`,
							{ host, expected, found },
						)
					}
				},
			}
		: undefined
	const marker = cursor?.node
	const prefix =
		marker?.nodeType === 8 && marker.nodeValue?.startsWith(`w:`)
			? marker.nodeValue.slice(2)
			: undefined
	const root = createRoot(options)
	root._host = host
	if (prefix !== undefined && options.idPrefix === undefined)
		root._prefix = prefix
	if (import.meta.env.DEV) trackRoot(root)
	try {
		if (import.meta.env.DEV && options.inspectPage) {
			const inspection = options.inspectPage(host, root._store)
			root._inspection = inspection
			root._cleanups.add(inspection.dispose)
		}
		comment(`w:${root._prefix}`, host, before, root, cursor)
		within(root, () => {
			mount(
				trackKeys(untrack(setup)),
				host,
				before,
				root,
				host.namespaceURI === SVG ? SVG : HTML,
				cursor,
			)
		})
		comment(`/w`, host, before, root, cursor)
		finish(cursor)
		root.flush()
		root._mounted = true
	} catch (error) {
		fail(root, error)
	}
	return {
		dispose: () => {
			dispose(root)
		},
		flush: root.flush,
	}
}
export function render(
	setup: () => Children,
	host: Element,
	options: RootOptions = {},
): SpaRoot {
	if (import.meta.env.DEV)
		return hotRoot(
			(next, before) => start(setup, host, next, false, before),
			options,
			host,
		)
	return start(setup, host, options, false)
}
export function hydrate(
	setup: () => Children,
	host: Element,
	options: RootOptions = {},
): SpaRoot {
	if (import.meta.env.DEV) {
		let initial = true
		return hotRoot(
			(next, before) => {
				const current = start(setup, host, next, initial, before)
				initial = false
				return current
			},
			options,
			host,
		)
	}
	return start(setup, host, options, true)
}
