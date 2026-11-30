import { render } from "@atom.io/spa"
import { jsx } from "@atom.io/spa/jsx-runtime"
import { Silo } from "atom.io"
import { afterEach, expect, it, vi } from "vitest"

import { captureEcologySnapshot } from "../src/ecology.ts"
import { projectPage } from "../src/ecology-page-projection.ts"
import { ecologyPages, inspectEcologyPage } from "../src/ecology-page-source.ts"
import { tracePageReads } from "../src/ecology-page-trace.ts"
import { EcologyPage } from "../src/EcologyPage.tsx"

function fixture() {
	const { store } = new Silo({
		name: `page`,
		lifespan: `ephemeral`,
		isProduction: true,
	})
	const host = document.createElement(`section`),
		stage = document.createElement(`section`)
	document.body.append(host, stage)
	const root = inspectEcologyPage(host, store)
	const [page] = ecologyPages(store).pages
	return { store, host, stage, root, page }
}

afterEach(() => {
	vi.restoreAllMocks()
	document.body.replaceChildren()
})

it(`retains a component read until its last binding releases it and isolates stores`, () => {
	const { store, page, root } = fixture()
	const component = root.component(`Row`),
		node = document.createTextNode(`row`)
	component.node(node)
	const changed = vi.fn(),
		stop = page.listen(changed)
	const first = component.subscribe(store, `total`),
		second = component.subscribe(store, `total`)
	const other = fixture()
	component.subscribe(other.store, `other total`)()
	first()
	expect([...page.owners.get(node)!.reads]).toEqual([[`total`, 1]])
	expect(changed).toHaveBeenCalledTimes(1)
	second()
	expect(changed).toHaveBeenCalledTimes(2)
	stop()
	root.dispose()
	expect(ecologyPages(store).pages.size).toBe(0)
	other.root.dispose()
})

it(`traces only selector paths leading to readers and includes immediate inputs`, () => {
	const { store } = fixture()
	const edge = (dependency: string, selector: string) => ({
		dependency,
		selector,
	})
	const through = edge(`count`, `subtotal`),
		input = edge(`fee`, `subtotal`),
		end = edge(`subtotal`, `price`)
	const snapshot = {
		...captureEcologySnapshot(store),
		edges: [through, input, end, edge(`count`, `unused`)],
	}
	expect(
		tracePageReads(snapshot, `count`, new Set([`price`, `unrelated`])).edges,
	).toEqual([through, end])
	expect(tracePageReads(snapshot, `subtotal`, new Set()).edges).toEqual([
		through,
		input,
	])
	expect(
		tracePageReads(undefined, `missing`, new Set([`missing`])).edges,
	).toEqual([])
})

it(`projects visible owned content in nested paint order and copies loaded images`, () => {
	const { host, root, page, stage } = fixture()
	host.innerHTML = `unowned<aside></aside><article>body<b>below</b><i>above</i></article>`
	const article = host.querySelector(`article`)!
	const wrapper = root.component(`Wrapper`),
		component = wrapper.component(`Article`)
	component.node(article)
	const ownText = document.createTextNode(`owned`)
	root.node(ownText)
	host.append(ownText)
	const hidden = document.createElement(`span`)
	hidden.style.display = `none`
	hidden.textContent = `hidden`
	article.append(hidden, document.createElement(`script`))
	const image = document.createElement(`img`)
	Object.defineProperties(image, {
		complete: { value: true },
		naturalWidth: { value: 10 },
	})
	article.append(image, document.createComment(`boundary`))
	const context = { drawImage: vi.fn() }
	vi.spyOn(HTMLCanvasElement.prototype, `getContext`).mockReturnValue(
		context as unknown as CanvasRenderingContext2D,
	)
	vi.spyOn(Element.prototype, `getBoundingClientRect`).mockReturnValue(
		new DOMRect(0, 0, 100, 30),
	)
	vi.spyOn(Range.prototype, `getBoundingClientRect`).mockReturnValue(
		new DOMRect(0, 0, 25, 10),
	)
	// happy-dom has no layout engine or UA initial values for these properties.
	for (const el of [host, ...host.querySelectorAll<HTMLElement>(`*`)]) {
		Object.assign(el.style, {
			position: `static`,
			zIndex: `auto`,
			transform: `none`,
			filter: `none`,
			visibility: `visible`,
			opacity: `1`,
		})
	}
	Object.assign(article.querySelector(`b`)!.style, {
		position: `relative`,
		zIndex: `-1`,
	})
	Object.assign(article.querySelector(`i`)!.style, {
		position: `relative`,
		zIndex: `4`,
	})
	image.style.scale = `1.2`
	const projection = projectPage(page, stage)
	expect(
		[...stage.querySelectorAll(`[data-plane]`)].map((el) => el.textContent),
	).toEqual([``, `below`, `bodyowned`, ``, `above`])
	expect(projection.anchors.size).toBe(3)
	expect(context.drawImage).toHaveBeenCalledWith(image, 0, 0, 100, 30)
	expect(stage.querySelector(`img,script`)).toBeNull()
	expect(projection.truncated).toBe(false)
})

it(`paints native controls on their component's plane and syncs their live properties`, () => {
	const { host, root, page, stage } = fixture()
	const owner = root.component(`Stock`)
	host.innerHTML = `<input type="range" min="4" max="24" step="2"><input type="number"><input type="checkbox"><input type="radio"><input type="password">`
	const inputs = [...host.querySelectorAll(`input`)]
	for (const input of inputs) {
		owner.node(input)
		Object.assign(input.style, {
			opacity: `1`,
			visibility: `visible`,
			accentColor: `red`,
		})
	}
	Object.assign(host.style, { opacity: `1`, visibility: `visible` })
	vi.spyOn(Element.prototype, `getBoundingClientRect`).mockReturnValue(
		new DOMRect(0, 0, 100, 25),
	)
	const projection = projectPage(page, stage)
	const mirrors = [...stage.querySelectorAll(`[data-component]`)].flatMap(
		(mark) => {
			const input = mark.shadowRoot?.querySelector(`input`)
			return input ? [input] : []
		},
	)
	expect(mirrors.map((input) => input.type)).toEqual([
		`range`,
		`number`,
		`checkbox`,
		`radio`,
	])
	expect(
		mirrors.every((input) => input.inert && !input.name && !input.form),
	).toBe(true)
	expect([mirrors[0].min, mirrors[0].max, mirrors[0].step]).toEqual([
		`4`,
		`24`,
		`2`,
	])
	inputs[0].value = `16`
	inputs[1].value = `24`
	inputs[2].indeterminate = true
	inputs[3].checked = true
	projection.syncControls()
	expect(mirrors[0].value).toBe(`16`)
	expect(mirrors[1].value).toBe(`24`)
	expect(mirrors[2].indeterminate).toBe(true)
	expect(mirrors[3].checked).toBe(true)
})

it(`caps long text captures and records truncation`, () => {
	const { host, page, root, stage } = fixture()
	host.style.visibility = `visible`
	host.style.opacity = `1`
	const text = document.createTextNode(`word `.repeat(4_100))
	root.node(text)
	host.append(text, document.createComment(`end`))
	expect(projectPage(page, stage).truncated).toBe(true)
})

it(`updates page geometry on source mutations and scroll, and clears a removed selection`, async () => {
	const { store, host, stage, root, page } = fixture()
	const row = document.createElement(`article`),
		nestedInspector = document.createElement(`devtools`)
	const component = root.component(`CartRow`)
	component.node(row)
	host.append(row, nestedInspector)
	Object.assign(host.style, { visibility: `visible`, opacity: `1` })
	Object.assign(row.style, { visibility: `visible`, opacity: `1` })
	row.textContent = `Initial`
	vi.spyOn(row, `getBoundingClientRect`).mockReturnValue(
		new DOMRect(0, 0, 90, 30),
	)
	vi.spyOn(Range.prototype, `getBoundingClientRect`).mockReturnValue(
		new DOMRect(1, 1, 20, 5),
	)
	const media = window.matchMedia(`(prefers-reduced-motion: no-preference)`)
	Object.defineProperty(media, `matches`, { value: false })
	vi.spyOn(window, `matchMedia`).mockReturnValue(media)
	vi.stubGlobal(`Option`, function (label: string, value: string) {
		return Object.assign(document.createElement(`option`), {
			textContent: label,
			value,
		})
	})
	let frame: FrameRequestCallback | undefined
	vi.spyOn(window, `requestAnimationFrame`).mockImplementation((callback) => {
		frame = callback
		return 1
	})
	const draw = () => {
		expect(frame).toBeDefined()
		const callback = frame!
		frame = undefined
		callback(0)
	}
	let selected: string | undefined
	const view = render(
		() =>
			jsx(EcologyPage, {
				page,
				get selected() {
					return selected
				},
				generation: 0,
				observerRevision: 0,
				observerCount: () => undefined,
				snapshot: () => undefined,
				select: (key: string | null) => {
					selected = key ?? undefined
				},
			}),
		stage,
		{ store },
	)
	try {
		draw()
		const slider = stage.querySelector(`input`)!,
			rail = stage.querySelector(`[data-states]`)!,
			output = stage.querySelector(`output`)!
		const scroll = (target: EventTarget) =>
			target.dispatchEvent(new Event(`scroll`))
		expect(slider.value).toBe(`70`)
		scroll(window)
		scroll(slider)
		expect(frame).toBeUndefined()
		for (const target of [rail, document, document.body, row]) {
			scroll(target)
			draw()
		}
		slider.click()
		expect(frame).toBeUndefined()
		component.subscribe(store, `unrecorded`)
		draw()
		stage.querySelector<HTMLElement>(`[data-component]`)!.click()
		draw()
		const button = rail.querySelector(`button`)!
		expect(button.textContent).toBe(`Stateunrecorded`)
		expect(
			stage.querySelector<SVGElement>(`[data-field] > svg > path`)!.style.stroke,
		).toBe(`var(--accent)`)
		const bounds = vi
			.spyOn(button, `getBoundingClientRect`)
			.mockReturnValue(new DOMRect(0, 300, 30, 20))
		scroll(rail)
		draw()
		expect(stage.querySelector(`[data-field] > svg > path`)).toBeNull()
		bounds.mockRestore()
		component.subscribe(store, `second`)
		draw()
		expect(output.textContent).toBe(`CartRow · 2 direct reads`)
		nestedInspector.setAttribute(`data-open`, `true`)
		// MutationObserver delivery precedes the next task.
		await new Promise((resolve) => setTimeout(resolve, 0))
		expect(frame).toBeUndefined()
		row.firstChild!.nodeValue = `Updated`
		await vi.waitFor(() => {
			expect(frame).toBeDefined()
		})
		draw()
		expect(stage.querySelector(`[data-surface]`)!.textContent).toBe(`Updated`)
		row.remove()
		await vi.waitFor(() => {
			expect(frame).toBeDefined()
		})
		draw()
		expect(output.textContent).toBe(`Select a component or a state`)
		selected = `unobserved`
		slider.dispatchEvent(new Event(`input`))
		draw()
		expect(output.textContent).toBe(`No visible consumers`)
		// No geometry for these words, but visiting them still consumes the projection budget.
		vi.mocked(Range.prototype.getBoundingClientRect).mockReturnValue(
			new DOMRect(),
		)
		row.textContent = `word `.repeat(4010)
		host.append(row)
		await vi.waitFor(() => {
			expect(frame).toBeDefined()
		})
		draw()
		expect(output.textContent).toContain(`Partial page`)
	} finally {
		view.dispose()
		vi.unstubAllGlobals()
	}
})
