/** @jsxImportSource @atom.io/spa */
import { onCleanup, onCommit, onMount, type SpaElement } from "@atom.io/spa"

import type { EcologySnapshot } from "./ecology.ts"
import { ecologyColor } from "./ecology-color.ts"
import { projectPage } from "./ecology-page-projection.ts"
import type { EcologyPageSource, PageComponent } from "./ecology-page-source.ts"
import { tracePageReads } from "./ecology-page-trace.ts"
import css from "./EcologyPage.module.css"
import { EditorIcon } from "./EditorIcon.tsx"

export function EcologyPage(props: {
	page: EcologyPageSource
	selected: string | undefined
	generation: number
	observerRevision: number
	observerCount(key: string): number | undefined
	snapshot(): EcologySnapshot | undefined
	select(key: string | null): void
}): SpaElement {
	let host: HTMLElement | null = null
	let update: (() => void) | undefined
	onCommit(
		() => [props.selected, props.generation, props.observerRevision],
		() => update?.(),
	)
	onMount(() => {
		const root = host!
		const page = props.page
		const doc = root.ownerDocument,
			win = doc.defaultView!
		const stage = root.querySelector<HTMLElement>(`[data-stage]`)!
		const field = root.querySelector<HTMLElement>(`[data-field]`)!
		const rail = root.querySelector<HTMLElement>(`[data-states]`)!
		const wires = field.querySelector(`:scope > svg`)!
		const icons = root.querySelector(`ecology-eye-icons`)!
		const picker = root.querySelector(`select`)!
		const slider = root.querySelector(`input`)!
		slider.value = win.matchMedia(`(prefers-reduced-motion: reduce)`).matches
			? `0`
			: `70`
		const status = root.querySelector(`output`)!
		let picked: PageComponent | undefined
		let lastSelected: string | undefined
		let projection: ReturnType<typeof projectPage>
		let frame = 0,
			dirty = true
		function schedule() {
			if (!frame) frame = win.requestAnimationFrame(draw)
		}
		function refresh() {
			dirty = true
			schedule()
		}
		function pickId(id: string | undefined) {
			if (id !== undefined)
				pick(
					[...projection.anchors.keys()].find(
						(component) => String(component.id) === id,
					),
				)
		}
		function pick(component?: PageComponent) {
			picked = component
			props.select(null)
			schedule()
		}
		function draw() {
			frame = 0
			if (dirty) {
				dirty = false
				projection = projectPage(page, stage)
				const options = [new Option(`Pick a component`, ``)]
				for (const component of projection.anchors.keys()) {
					options.push(
						new Option(
							`${component.name} · ${component.id}`,
							String(component.id),
						),
					)
				}
				picker.replaceChildren(...options)
				if (picked && !projection.anchors.has(picked)) picked = undefined
			}
			projection.syncControls()
			const { width, height, layers, anchors } = projection
			const spacing = Number(slider.value) / 100
			const scale = Math.min(
				(stage.clientWidth - 24) / width,
				(stage.clientHeight - 28) / height,
				1.5,
			)
			const surface = stage.firstElementChild as HTMLElement
			const scaleFactor = Math.max(0.01, scale * (1 - 0.14 * spacing))
			surface.style.transform = `translate(-50%, -50%) perspective(980px) rotateX(${spacing * 18}deg) rotateY(${-spacing * 22}deg) scale3d(${scaleFactor},${scaleFactor},1)`
			surface.style.setProperty(
				`--step`,
				`${spacing * Math.min(24, 85 / Math.max(1, layers - 1))}px`,
			)
			const graphSelection = props.selected
			if (graphSelection !== lastSelected && graphSelection !== undefined)
				picked = undefined
			lastSelected = graphSelection
			const selected = picked ? undefined : graphSelection
			picker.value = picked ? String(picked.id) : ``
			const snapshot = props.snapshot()
			const visibleReads = new Set<string>()
			for (const component of anchors.keys())
				for (const key of component.reads.keys()) visibleReads.add(key)
			const trace =
				selected !== undefined
					? tracePageReads(snapshot, selected, visibleReads)
					: undefined
			const links = new Map<string, Set<HTMLElement>>()
			const highlighted = new Set<HTMLElement>()
			for (const [component, { mark }] of anchors) {
				const reads = [...component.reads.keys()].filter(
					(key) =>
						picked === component || (!picked && trace?.reachable.has(key)),
				)
				if (picked === component || reads.length) highlighted.add(mark)
				for (const key of reads) {
					const targets = links.get(key)
					if (targets) targets.add(mark)
					else links.set(key, new Set([mark]))
				}
			}
			for (const { mark } of anchors.values())
				mark.toggleAttribute(`data-highlight`, highlighted.has(mark))
			const nodes = new Map(snapshot?.nodes.map((node) => [node.key, node]))
			const states = new Map<string, HTMLButtonElement>()
			const oldButtons = new Map(
				[...rail.querySelectorAll(`button`)].map((button) => [
					button.dataset[`key`]!,
					button,
				]),
			)
			function add(key: string, role: string) {
				if (states.has(key)) return
				const node = nodes.get(key)
				let button = oldButtons.get(key)
				if (!button) {
					button = doc.createElement(`button`)
					button.type = `button`
					button.dataset[`key`] = key
					const label = doc.createElement(`small`),
						name = doc.createElement(`span`)
					name.textContent = key
					button.append(label, name)
					rail.append(button)
				}
				oldButtons.delete(key)
				button.setAttribute(`aria-pressed`, String(key === selected))
				if (node) button.style.setProperty(`--node-color`, ecologyColor(node))
				button.firstElementChild!.textContent = role
				const count = props.observerCount(key)
				const previous = button.querySelector<HTMLElement>(`[data-observers]`)
				if (count === undefined) {
					previous?.remove()
					button.removeAttribute(`aria-label`)
				} else {
					const description = `${count} observer${count === 1 ? `` : `s`}`
					button.setAttribute(`aria-label`, `${key} · ${role} · ${description}`)
					if (previous?.dataset[`observers`] !== String(count)) {
						const badge = previous ?? doc.createElement(`span`)
						badge.dataset[`observers`] = String(count)
						badge.title = description
						badge.setAttribute(`aria-hidden`, `true`)
						const eye = count
							? icons.firstElementChild!
							: icons.lastElementChild!
						badge.replaceChildren(eye.cloneNode(true))
						if (count) {
							const number = doc.createElement(`span`)
							number.textContent = String(count)
							badge.prepend(number)
						}
						button.append(badge)
					}
				}
				button.style.order = String(states.size)
				states.set(key, button)
			}
			for (const key of links.keys()) add(key, nodes.get(key)?.kind ?? `State`)
			if (selected !== undefined) add(selected, `Selected state`)
			for (const edge of trace?.edges ?? []) {
				add(
					edge.dependency,
					edge.selector === selected ? `Depends on` : `Dependency`,
				)
				add(edge.selector, `Selector`)
			}
			for (const button of oldButtons.values()) button.remove()
			wires.replaceChildren()
			const fieldBox = field.getBoundingClientRect()
			for (const edge of trace?.edges ?? []) {
				const from = states.get(edge.dependency)!.getBoundingClientRect(),
					to = states.get(edge.selector)!.getBoundingClientRect()
				const x = Math.max(from.right, to.right) - fieldBox.left
				const y1 = from.top + from.height / 2 - fieldBox.top,
					y2 = to.top + to.height / 2 - fieldBox.top
				const path = doc.createElementNS(`http://www.w3.org/2000/svg`, `path`)
				path.dataset[`relation`] = `dependency`
				path.setAttribute(
					`d`,
					`M${x} ${y1} C${x + 18} ${y1} ${x + 18} ${y2} ${x} ${y2}`,
				)
				wires.append(path)
			}
			for (const [key, targets] of links) {
				const button = states.get(key)!
				const end = button.getBoundingClientRect()
				if (end.bottom < fieldBox.top || end.top > fieldBox.bottom) continue
				const x2 = end.left - fieldBox.left,
					y2 = end.top + end.height / 2 - fieldBox.top
				for (const target of targets) {
					const box = target.getBoundingClientRect()
					const x1 = box.right - fieldBox.left,
						y1 = box.top + box.height / 2 - fieldBox.top
					const mid = (x1 + x2) / 2
					const path = doc.createElementNS(`http://www.w3.org/2000/svg`, `path`)
					path.setAttribute(
						`d`,
						`M${x1} ${y1} C${mid} ${y1} ${mid} ${y2} ${x2} ${y2}`,
					)
					path.style.stroke =
						button.style.getPropertyValue(`--node-color`) || `var(--accent)`
					wires.append(path)
				}
			}
			status.textContent =
				(picked
					? `${picked.name} · ${links.size} direct read${links.size === 1 ? `` : `s`}`
					: selected !== undefined
						? links.size
							? `Consumers of ${selected}`
							: `No visible consumers`
						: `Select a component or a state`) +
				(projection.truncated ? ` · Partial page` : ``)
		}
		const click = (event: MouseEvent) => {
			const target = event.target as Element
			const state = target.closest<HTMLElement>(`button[data-key]`)
			if (state) props.select(state.dataset[`key`]!)
			else
				pickId(
					target.closest<HTMLElement>(`[data-component]`)?.dataset[`component`],
				)
		}
		const change = () => {
			pickId(picker.value)
		}
		const mutations = new win.MutationObserver((records) => {
			if (
				records.some(({ target }) => {
					const element =
						target.nodeType === 1 ? (target as Element) : target.parentElement
					return !element?.closest(`devtools,atom-io-ecology`)
				})
			)
				refresh()
		})
		mutations.observe(page.host, {
			subtree: true,
			childList: true,
			characterData: true,
			attributes: true,
		})
		// Ancestor themes and system color changes can repaint every measured mark.
		for (
			let parent = page.host.parentElement;
			parent;
			parent = parent.parentElement
		) {
			mutations.observe(parent, {
				attributes: true,
				attributeFilter: [`class`, `style`, `data-theme`],
			})
		}
		const scheme = win.matchMedia(`(prefers-color-scheme: dark)`)
		scheme.addEventListener(`change`, refresh)
		const resize = new win.ResizeObserver(refresh)
		resize.observe(page.host)
		resize.observe(stage)
		page.host.addEventListener(`load`, refresh, true)
		page.host.addEventListener(`input`, schedule, true)
		page.host.addEventListener(`change`, schedule, true)
		doc.addEventListener(`reset`, schedule, true)
		const scroll = (event: Event) => {
			if (event.target === rail) schedule()
			else if (
				event.target === doc ||
				(event.target instanceof Node &&
					(page.host.contains(event.target) ||
						event.target.contains(page.host)) &&
					!root.contains(event.target))
			)
				refresh()
		}
		win.addEventListener(`scroll`, scroll, true)
		root.addEventListener(`click`, click)
		slider.addEventListener(`input`, schedule)
		picker.addEventListener(`change`, change)
		const stop = page.listen(refresh)
		update = schedule
		schedule()
		onCleanup(() => {
			stop()
			mutations.disconnect()
			scheme.removeEventListener(`change`, refresh)
			resize.disconnect()
			page.host.removeEventListener(`load`, refresh, true)
			page.host.removeEventListener(`input`, schedule, true)
			page.host.removeEventListener(`change`, schedule, true)
			doc.removeEventListener(`reset`, schedule, true)
			win.removeEventListener(`scroll`, scroll, true)
			root.removeEventListener(`click`, click)
			slider.removeEventListener(`input`, schedule)
			picker.removeEventListener(`change`, change)
			win.cancelAnimationFrame(frame)
			update = undefined
		})
	})
	return (
		<ecology-page
			class={css.class}
			ref={(node) => {
				host = node
			}}
		>
			<ecology-page-controls>
				<select aria-label="Page component" />
				<label>
					Layer spacing <input type="range" min="0" max="100" />
				</label>
			</ecology-page-controls>
			<ecology-page-field data-field="">
				<ecology-page-stage data-stage="" />
				<svg aria-hidden="true" />
				<ecology-page-states
					data-states=""
					role="group"
					aria-label="Related states"
				/>
			</ecology-page-field>
			<output aria-live="polite" />
			<ecology-eye-icons hidden>
				<EditorIcon name="eyeOpen" />
				<EditorIcon name="eyeClosed" />
			</ecology-eye-icons>
		</ecology-page>
	)
}
