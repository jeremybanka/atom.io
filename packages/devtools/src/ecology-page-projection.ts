import type { EcologyPageSource, PageComponent } from "./ecology-page-source.ts"

interface Layer {
	z: number
	marks: HTMLElement[]
	children: Layer[]
}

function stackLevel(
	style: CSSStyleDeclaration,
	parentDisplay: string,
): number | undefined {
	const positioned =
		style.position !== `static` || /flex|grid/.test(parentDisplay)
	if (positioned && style.zIndex !== `auto`) return Number(style.zIndex)
	if (
		style.position === `fixed` ||
		style.position === `sticky` ||
		Number(style.opacity) < 1 ||
		style.transform !== `none` ||
		style.filter !== `none` ||
		style.isolation === `isolate` ||
		/(layout|paint|strict|content)/.test(style.contain) ||
		[style.rotate, style.scale, style.translate, style.perspective].some(
			(value) => value && value !== `none`,
		)
	)
		return 0
	return undefined
}

const projectedInputs = new Set([`range`, `number`, `checkbox`, `radio`])

function projectInput(
	input: HTMLInputElement,
	style: CSSStyleDeclaration,
): HTMLInputElement {
	// Use the browser's native track, thumb and field painter. A fresh inert
	// control inside a shadow root cannot join a source form or radio group.
	const mirror = input.ownerDocument.createElement(`input`)
	mirror.type = input.type
	mirror.inert = true
	mirror.setAttribute(`aria-hidden`, `true`)
	// A range without a minimum uses its initial value as its step base.
	if (input.type === `range`) mirror.defaultValue = input.defaultValue
	mirror.min = input.min
	mirror.max = input.max
	mirror.step = input.step
	mirror.disabled = input.matches(`:disabled`)
	mirror.placeholder = input.placeholder
	Object.assign(mirror.style, {
		display: `block`,
		boxSizing: `border-box`,
		margin: `0`,
		width: `100%`,
		height: `100%`,
		pointerEvents: `none`,
	})
	for (const property of [
		`accent-color`,
		`color-scheme`,
		`direction`,
		`writing-mode`,
		`font-family`,
		`font-size`,
		`font-weight`,
		`text-align`,
		`color`,
		`padding`,
		`background-color`,
		`border`,
		`border-radius`,
	]) {
		mirror.style.setProperty(property, style.getPropertyValue(property))
	}
	return mirror
}

// Repaint measured content without attaching source markup, handlers or form ownership.
export function projectPage(
	page: EcologyPageSource,
	stage: HTMLElement,
): {
	width: number
	height: number
	layers: number
	truncated: boolean
	syncControls(): void
	anchors: Map<PageComponent, { mark: HTMLElement; area: number }>
} {
	const document = stage.ownerDocument
	const source = page.host
	const win = source.ownerDocument.defaultView!
	const bounds = source.getBoundingClientRect()
	const width = Math.max(1, bounds.width),
		height = Math.max(1, bounds.height)
	const base: Layer = { z: 0, marks: [], children: [] }
	const anchors = new Map<PageComponent, { mark: HTMLElement; area: number }>()
	const range = source.ownerDocument.createRange()
	const controls = new Map<HTMLInputElement, HTMLInputElement>()
	function syncControls() {
		for (const [input, mirror] of controls) {
			if (mirror.type === `range` || mirror.type === `number`) {
				mirror.value = input.value
			} else {
				mirror.checked = input.checked
				mirror.indeterminate = input.indeterminate
			}
		}
	}
	let budget = 4000
	const mark = (
		rect: DOMRect,
		layer: Layer,
		owner: PageComponent | undefined,
	) => {
		const node = document.createElement(`span`)
		node.style.left = `${rect.left - bounds.left}px`
		node.style.top = `${rect.top - bounds.top}px`
		node.style.width = `${rect.width}px`
		node.style.height = `${rect.height}px`
		if (owner) {
			node.dataset[`component`] = String(owner.id)
			const area = rect.width * rect.height
			if (area > (anchors.get(owner)?.area ?? 0))
				anchors.set(owner, { mark: node, area })
		}
		layer.marks.push(node)
		return node
	}
	const visit = (
		element: Element,
		layer: Layer,
		parentDisplay: string,
		inherited?: PageComponent,
	) => {
		if (
			--budget < 0 ||
			element.matches(`devtools,atom-io-ecology,script,style,link,template`)
		)
			return
		const style = win.getComputedStyle(element)
		if (style.display === `none` || Number(style.opacity) === 0) return
		const owner = page.owners.get(element) ?? inherited
		const level =
			element === source ? undefined : stackLevel(style, parentDisplay)
		if (level !== undefined) {
			const child = { z: level, marks: [], children: [] }
			layer.children.push(child)
			layer = child
		}
		const rect = element.getBoundingClientRect()
		if (style.visibility === `visible` && rect.width && rect.height) {
			const box = mark(rect, layer, owner)
			box.style.opacity = String(Number(style.opacity) * 0.82)
			if (
				element instanceof win.HTMLInputElement &&
				projectedInputs.has(element.type)
			) {
				const mirror = projectInput(element, style)
				box.attachShadow({ mode: `open` }).append(mirror)
				controls.set(element, mirror)
			} else {
				box.style.backgroundColor = style.backgroundColor
				box.style.border = style.border
				box.style.borderRadius = style.borderRadius
			}
			if (
				element instanceof win.HTMLImageElement &&
				element.complete &&
				element.naturalWidth
			) {
				const image = document.createElement(`canvas`)
				image.width = Math.min(1024, Math.ceil(rect.width))
				image.height = Math.min(1024, Math.ceil(rect.height))
				image
					.getContext(`2d`)
					?.drawImage(element, 0, 0, image.width, image.height)
				box.append(image)
			}
		}
		for (const child of element.childNodes) {
			if (budget <= 0) break
			if (child.nodeType === 1) {
				// The mount host can also contain other roots or unrelated siblings.
				if (element !== source || page.owners.has(child))
					visit(child as Element, layer, style.display, owner)
			} else if (child.nodeType === 3 && style.visibility === `visible`) {
				if (element === source && !page.owners.has(child)) continue
				const text = child.nodeValue!
				for (const word of text.matchAll(/\S+/gu)) {
					if (--budget < 0) break
					range.setStart(child, word.index)
					range.setEnd(child, word.index + word[0].length)
					const position = range.getBoundingClientRect()
					if (!position.width || !position.height) continue
					const glyph = mark(position, layer, page.owners.get(child) ?? owner)
					glyph.textContent = word[0]
					glyph.style.color = style.color
					glyph.style.fontFamily = style.fontFamily
					glyph.style.fontSize = style.fontSize
					glyph.style.fontStyle = style.fontStyle
					glyph.style.fontWeight = style.fontWeight
					glyph.style.lineHeight = `${position.height}px`
					glyph.style.letterSpacing = style.letterSpacing
					glyph.style.textTransform = style.textTransform
				}
			}
		}
	}
	visit(source, base, ``)
	// A wrapper that returns another component can own reads without creating a host element.
	for (const [component, anchor] of [...anchors]) {
		for (
			let parent = component.parent;
			parent && !anchors.has(parent);
			parent = parent.parent
		) {
			anchors.set(parent, anchor)
		}
	}
	const surface = document.createElement(`div`)
	surface.dataset[`surface`] = ``
	surface.style.width = `${width}px`
	surface.style.height = `${height}px`
	let count = 0
	function paint(marks: HTMLElement[]) {
		if (!marks.length) return
		const plane = document.createElement(`div`)
		plane.dataset[`plane`] = ``
		plane.style.setProperty(`--rank`, String(count++))
		plane.append(...marks)
		surface.append(plane)
	}
	function flatten(layer: Layer) {
		const children = layer.children.sort((a, b) => a.z - b.z)
		const negative = children.filter((child) => child.z < 0)
		if (negative.length) {
			paint(layer.marks.slice(0, 1))
			for (const child of negative) flatten(child)
			paint(layer.marks.slice(1))
		} else paint(layer.marks)
		for (const child of children) if (child.z >= 0) flatten(child)
	}
	flatten(base)
	stage.replaceChildren(surface)
	return {
		width,
		height,
		anchors,
		layers: count,
		truncated: budget <= 0,
		syncControls,
	}
}
