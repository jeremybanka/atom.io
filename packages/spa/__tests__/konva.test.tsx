import { useGetter } from "@atom.io/spa"
import { Silo } from "atom.io"
import Konva from "konva"
import { expect, it, vi } from "vitest"

import { Group, konvaRenderer, Rect, Transformer } from "../src/konva.ts"

it(`updates native attrs and event handlers and removes owned nodes`, () => {
	vi.spyOn(Konva.Util, `isCanvasFarblingActive`).mockReturnValue(false)
	const silo = new Silo({
		name: `konva-test`,
		lifespan: `ephemeral`,
		isProduction: true,
	})
	const xAtom = silo.atom<number>({ key: `x`, default: 10 })
	const click = vi.fn()
	let rect!: Konva.Rect
	function App() {
		const getX = useGetter(xAtom)
		return (
			<Group>
				<Rect
					x={getX()}
					width={20}
					height={30}
					onClick={click}
					ref={(node) => {
						if (node) rect = node
					}}
				/>
			</Group>
		)
	}
	const parent = new Konva.Group()
	const root = konvaRenderer.render(() => <App />, parent, { store: silo.store })
	expect(rect.x()).toBe(10)
	rect.fire(`click`)
	expect(click).toHaveBeenCalledTimes(1)
	silo.setState(xAtom, 42)
	root.flush()
	expect(rect.x()).toBe(42)
	root.dispose()
	expect(parent.getChildren()).toHaveLength(0)
	rect.fire(`click`)
	expect(click).toHaveBeenCalledTimes(1)
})

it(`routes pointer capture and transform completion with optional native events`, () => {
	vi.spyOn(Konva.Util, `isCanvasFarblingActive`).mockReturnValue(false)
	const captured = vi.fn()
	const ended = vi.fn()
	const parent = new Konva.Group()
	const root = konvaRenderer.render(
		() => (
			<Rect
				onGotPointerCapture={(event) => {
					captured(event.evt.pointerId, event.currentTarget)
				}}
				onTransformEnd={(event) => {
					ended(event.evt?.type, event.currentTarget)
				}}
			/>
		),
		parent,
	)
	const rect = parent.getChildren()[0]
	try {
		rect.fire(`gotpointercapture`, {
			evt: new PointerEvent(`gotpointercapture`, { pointerId: 42 }),
		})
		expect(captured).toHaveBeenCalledExactlyOnceWith(42, rect)
		rect.fire(`transformend`, { evt: new MouseEvent(`mouseup`) })
		expect(ended).toHaveBeenLastCalledWith(`mouseup`, rect)
		rect.fire(`transformend`, { evt: undefined })
		expect(ended).toHaveBeenLastCalledWith(undefined, rect)
		expect(ended).toHaveBeenCalledTimes(2)
	} finally {
		root.dispose()
	}
})

it(`retains native Transformer handles and accepts targets through nodes()`, () => {
	vi.spyOn(Konva.Util, `isCanvasFarblingActive`).mockReturnValue(false)
	const parent = new Konva.Group()
	const root = konvaRenderer.render(
		() => (
			<>
				<Rect />
				<Transformer />
			</>
		),
		parent,
	)
	try {
		const [rect, transformer] = parent.getChildren()
		const controls = transformer as Konva.Transformer
		controls.nodes([rect])
		expect(controls.findOne(`.bottom-right`)).toBeDefined()
		expect(controls.nodes()).toEqual([rect])
	} finally {
		root.dispose()
	}
	expect(() =>
		konvaRenderer.render(
			() => (
				<Transformer>
					<Rect />
				</Transformer>
			),
			parent,
		),
	).toThrow(`attach Transformer targets`)
})

it.each([`direct`, `nested`, `unhovered`])(
	`releases only the departing Transformer's cursor (%s)`,
	(kind) => {
		vi.spyOn(Konva.Util, `isCanvasFarblingActive`).mockReturnValue(false)
		vi.spyOn(HTMLCanvasElement.prototype, `getContext`).mockReturnValue({
			scale() {},
		} as unknown as CanvasRenderingContext2D)
		vi.spyOn(Konva.Layer.prototype, `draw`).mockReturnThis()
		const stage = new Konva.Stage({ container: document.createElement(`div`) })
		stage.content = document.createElement(`div`)
		const layer = new Konva.Layer()
		stage.add(layer)
		const root = konvaRenderer.render(
			() =>
				kind === `nested` ? (
					<Group>
						<Transformer />
					</Group>
				) : (
					<Transformer />
				),
			layer,
		)
		try {
			stage.content.style.cursor = `crosshair`
			if (kind !== `unhovered`) {
				layer.findOne(`.bottom-right`)!.fire(`mouseenter`)
				expect(stage.content.style.cursor).toBe(`nwse-resize`)
			}
			root.dispose()
			expect(stage.content.style.cursor).toBe(
				kind === `unhovered` ? `crosshair` : ``,
			)
		} finally {
			root.dispose()
			stage.destroy()
		}
	},
)
