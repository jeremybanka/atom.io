import type { IProjectionNode, ValueTransition } from "motion"
import { acquireProjectionNode, visualElementStore } from "motion"

import type { CapabilityBinding } from "./capabilities.ts"
import type { Cleanup, Root, Scope } from "./core.ts"
import { fail, onMount, within } from "./core.ts"
import type { StyleChanges } from "./inline-style.ts"
import type {
	MotionCapabilityOptions,
	MotionLayoutTransition,
} from "./motion.ts"

interface Props {
	animate?: boolean | `position` | `size`
	id?: string | number
	group?: string | number
	scroll?: boolean
	root?: boolean
	transition?: MotionLayoutTransition
}
interface LayoutController {
	commit(): void
	beforeUpdate(): Cleanup
	attach(element: HTMLElement, scope: Scope): CapabilityBinding
}
interface Entry {
	element: HTMLElement
	scope: Scope
	props: Props
	mounted: boolean
	dead: boolean
	node?: IProjectionNode | undefined
	release?: Cleanup | undefined
	beginStyles?: Cleanup | undefined
	measureStyles?: Cleanup | undefined
	endStyles?: Cleanup | undefined
	captureStyles?: ((changes: StyleChanges) => void) | undefined
	identity?: string
	size?: string
}
let serial = 0

export function createLayoutController(
	root: Root,
	options: MotionCapabilityOptions,
): LayoutController {
	const prefix = serial++
	const entries = new Set<Entry>()
	let dead = false
	let updating = false
	const preference =
		options.reducedMotion !== `never` && typeof matchMedia === `function`
			? matchMedia(`(prefers-reduced-motion: reduce)`)
			: undefined
	const reduced = () =>
		options.reducedMotion === `always` ||
		(options.reducedMotion !== `never` && Boolean(preference?.matches))
	const report = (error: unknown) => {
		try {
			fail(root, error)
		} catch (failure) {
			root.error(failure)
		}
	}
	const ordered = () =>
		[...entries]
			.filter(
				(entry) => entry.mounted && !entry.dead && entry.element.isConnected,
			)
			.sort((a, b) =>
				a.element.compareDocumentPosition(b.element) &
				Node.DOCUMENT_POSITION_FOLLOWING
					? -1
					: 1,
			)
	const release = (entry: Entry) => {
		const detach = entry.release
		entry.release = undefined
		entry.node = undefined
		entry.beginStyles =
			entry.measureStyles =
			entry.endStyles =
			entry.captureStyles =
				undefined
		detach?.()
	}
	const configure = (entry: Entry) => {
		const transition = entry.props.transition ??
			options.layoutTransition ?? { duration: 0.3 }
		for (const name of [
			`duration`,
			`delay`,
			`stiffness`,
			`damping`,
			`mass`,
		] as const) {
			const value = transition[name]
			if (
				value !== undefined &&
				(!Number.isFinite(value) ||
					value < 0 ||
					([`stiffness`, `damping`, `mass`].includes(name) && value === 0))
			)
				throw new Error(`spa/motion: transitions must settle in finite time`)
		}
		entry.node!.setOptions({
			layoutScroll: entry.props.scroll ?? false,
			layoutRoot: entry.props.root ?? false,
			animationType:
				typeof entry.props.animate === `string` ? entry.props.animate : `both`,
			animate: entry.props.animate !== false && !reduced(),
			transition: (reduced() ? { duration: 0 } : transition) as ValueTransition,
		})
		if (reduced()) entry.node!.finishAnimation()
	}
	const prepare = (entry: Entry) => {
		const { element, props } = entry
		const identity = JSON.stringify([
			prefix,
			props.group ?? ``,
			props.id ?? null,
			props.animate ?? true,
		])
		if (entry.node && entry.identity !== identity) release(entry)
		if (!entry.node) {
			const attrs = [`data-layout`, `data-layout-id`].map(
				(name) => [name, element.getAttribute(name)] as const,
			)
			const styleNames = [
				`transform`,
				`transform-origin`,
				`opacity`,
				`visibility`,
				`pointer-events`,
			]
			const style = element.ownerDocument.createElement(`div`).style
			style.cssText = element.style.cssText
			const restore = (name: string) => {
				const value = style.getPropertyValue(name)
				if (value)
					element.style.setProperty(name, value, style.getPropertyPriority(name))
				else element.style.removeProperty(name)
			}
			element.removeAttribute(`data-layout`)
			element.removeAttribute(`data-layout-id`)
			if (props.animate !== false)
				element.setAttribute(
					`data-layout`,
					typeof props.animate === `string` ? props.animate : `true`,
				)
			if (props.id !== undefined && props.animate !== false)
				element.setAttribute(
					`data-layout-id`,
					JSON.stringify([prefix, props.group ?? ``, props.id]),
				)
			const [node, detach] = acquireProjectionNode(element)
			// Motion clears inline transforms when it first adopts an element.
			restore(`transform`)
			entry.node = node
			entry.identity = identity
			const visual = node.options.visualElement!
			const getProps = visual.getProps
			const originalValues = { ...node.latestValues }
			let opacity = `1`
			let visibility = ``
			let pointerEvents = ``
			let transform = ``
			let rendered = ``
			let useAuthoredTransform = false
			const transformTemplate = (_: unknown, projected: string) =>
				`${projected === `none` ? `` : projected} ${transform}`.trim()
			visual.getProps = () => {
				const visualProps = getProps.call(visual)
				return useAuthoredTransform
					? { ...visualProps, transformTemplate }
					: visualProps
			}
			entry.captureStyles = (changes) => {
				for (const name of changes.keys()) {
					const value = element.style.getPropertyValue(name)
					if (value)
						style.setProperty(
							name,
							value,
							element.style.getPropertyPriority(name),
						)
					else style.removeProperty(name)
				}
			}
			entry.beginStyles = () => {
				// Resolve authored CSS against today's dimensions, without reading back
				// the opacity and percentage origins written by projection itself.
				rendered = element.style.cssText
				for (const name of styleNames) restore(name)
			}
			entry.measureStyles = () => {
				const authored = getComputedStyle(element)
				opacity = authored.opacity || `1`
				visibility = authored.visibility
				pointerEvents = authored.pointerEvents
				transform = authored.transform
				if (!visual.values.has(`opacity`))
					node.latestValues[`opacity`] = Number(opacity)
				const origin = authored.transformOrigin.split(` `)
				const width = element.offsetWidth,
					height = element.offsetHeight
				entry.size = `${width}:${height}`
				for (const [key, value] of [
					[`originX`, parseFloat(origin[0]) / (width || 1)],
					[`originY`, parseFloat(origin[1]) / (height || 1)],
				] as const)
					if (!visual.values.has(key) && Number.isFinite(value))
						node.latestValues[key] = value
				// Motion-owned transforms compose in projection; return to authored
				// transforms if that Motion binding is subsequently removed.
				useAuthoredTransform =
					Boolean(transform) &&
					transform !== `none` &&
					!Object.keys(visual.latestValues).some((key) =>
						/^(x|y|scale|rotate|skew)/.test(key),
					)
			}
			entry.endStyles = () => {
				element.style.cssText = rendered
			}
			const applyProjectionStyles = node.applyProjectionStyles
			node.applyProjectionStyles = (targetStyle, styleProp) => {
				applyProjectionStyles.call(node, targetStyle, {
					...styleProp,
					pointerEvents: styleProp?.[`pointerEvents`] ?? pointerEvents,
				})
				if (!targetStyle.visibility) targetStyle.visibility = visibility
				if (!targetStyle.opacity)
					targetStyle.opacity = String(node.latestValues[`opacity`] ?? opacity)
			}
			entry.release = () => {
				try {
					if (node.isLead()) node.finishAnimation()
					detach()
				} finally {
					node.applyProjectionStyles = applyProjectionStyles
					visual.projection = undefined
					visual.getProps = getProps
					for (const key of [`opacity`, `originX`, `originY`])
						if (!visual.values.has(key)) {
							if (originalValues[key] === undefined)
								Reflect.deleteProperty(node.latestValues, key)
							else node.latestValues[key] = originalValues[key]
						}
					const retained =
						!root._dead && !entry.scope._dead && visual.values.size > 0
					if (!visual.values.size && visualElementStore.get(element) === visual)
						visualElementStore.delete(element)
					for (const [name, value] of attrs) {
						if (value === null) element.removeAttribute(name)
						else element.setAttribute(name, value)
					}
					for (const name of styleNames) restore(name)
					if (retained) visual.scheduleRender()
				}
			}
			observer?.observe(element)
		}
	}
	const prepareAll = () => {
		const active = ordered()
		for (const entry of active) prepare(entry)
		const begun: Entry[] = []
		try {
			// Strip every projection before reading any authored style or dimension.
			// Interleaving these phases forces a layout for each registered element.
			for (const entry of active) {
				begun.push(entry)
				entry.beginStyles!()
			}
			for (const entry of active) entry.measureStyles!()
		} finally {
			for (const entry of begun) entry.endStyles!()
		}
		for (const entry of active) configure(entry)
		return active
	}
	const commit = () => {
		try {
			if (dead) return
			prepareAll()
			const roots = new Set(
				[...entries].flatMap((entry) =>
					entry.node ? [entry.node.root ?? entry.node] : [],
				),
			)
			for (const projection of roots) projection.didUpdate()
			// Mount replacements before dropping outgoing nodes so shared snapshots can hand off.
			for (const entry of entries)
				if (entry.dead) {
					observer?.unobserve(entry.element)
					release(entry)
					entries.delete(entry)
				}
		} finally {
			updating = false
		}
	}
	const observer =
		typeof ResizeObserver === `function`
			? new ResizeObserver((changes) => {
					if (dead || updating) return
					try {
						for (const change of changes) {
							const entry = [...entries].find(
								(candidate) => candidate.element === change.target,
							)
							if (
								!entry?.node ||
								entry.size ===
									`${entry.element.offsetWidth}:${entry.element.offsetHeight}`
							)
								continue
							const previous = entry.node.layout
							entry.node.willUpdate()
							if (previous) entry.node.snapshot = previous
						}
						commit()
					} catch (error) {
						report(error)
					}
				})
			: undefined
	const mediaChanged = () => {
		try {
			for (const entry of entries) if (entry.node) configure(entry)
		} catch (error) {
			report(error)
		}
	}
	preference?.addEventListener(`change`, mediaChanged)
	root._cleanups.add(() => {
		dead = true
		observer?.disconnect()
		preference?.removeEventListener(`change`, mediaChanged)
		const errors: unknown[] = []
		for (const entry of entries)
			try {
				release(entry)
			} catch (error) {
				errors.push(error)
			}
		entries.clear()
		if (errors.length) throw new AggregateError(errors)
	})
	return {
		commit,
		beforeUpdate(): Cleanup {
			updating = true
			// Snapshot the rendered projection; resolve authored styles once after the DOM changes.
			for (const entry of ordered()) {
				prepare(entry)
				entry.node!.willUpdate()
			}
			return commit
		},
		attach(element: HTMLElement, scope: Scope): CapabilityBinding {
			const entry: Entry = {
				element,
				scope,
				props: {},
				mounted: false,
				dead: false,
			}
			entries.add(entry)
			within(scope, () => {
				onMount(() => {
					entry.mounted = true
				})
			})
			return {
				update(props, styleChanges) {
					entry.props = props
					if (styleChanges) entry.captureStyles?.(styleChanges)
				},
				exit() {
					if (entry.node) entry.node.isPresent = false
					return undefined
				},
				resume() {
					if (entry.node) {
						entry.node.isPresent = true
						entry.node.promote()
					}
				},
				dispose() {
					entry.dead = true
					if (!updating) {
						observer?.unobserve(element)
						release(entry)
						entries.delete(entry)
					}
				},
			}
		},
	}
}
