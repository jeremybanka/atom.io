import { render, useGetter } from "@atom.io/spa"
import {
	getState,
	inspectTimeline,
	redo,
	setState,
	timeline,
	undo,
} from "atom.io"

import { PointDetail } from "./PointDetail.tsx"
import {
	labelSelector,
	pointAtoms,
	pointScaleSelectors,
	shapeAtom,
	zoomAtom,
	zoomTimeline,
} from "./state.ts"

declare global {
	interface Window {
		stateHmrEffects: string[]
		stateHmrUpdates: number
		stateHmrTest: typeof controls
	}
}

window.stateHmrEffects = []
window.stateHmrUpdates = 0
if (import.meta.hot) {
	import.meta.hot.on(`vite:afterUpdate`, () => {
		window.stateHmrUpdates++
	})
}
// Hold a key-based probe so removing the declaration leaves a valid import graph.
const removedAtom = { type: `atom`, key: `removed` } as const
const pointsTimeline = timeline({ key: `points`, scope: [pointAtoms] })
const controls = {
	snapshot() {
		return {
			points: [getState(pointAtoms, `a`), getState(pointAtoms, `b`)],
			zoom: getState(zoomAtom),
			shape: getState(shapeAtom),
			pointsTimeline: inspectTimeline(pointsTimeline),
			zoomTimeline: inspectTimeline(zoomTimeline),
			effects: [...window.stateHmrEffects],
		}
	},
	removedValue() {
		return getState(removedAtom)
	},
	setPoint(value: unknown) {
		setState(pointAtoms, `a`, value as { x: number })
	},
	setOtherValues() {
		setState(zoomAtom, 3)
		setState(shapeAtom, 4)
		setState(removedAtom, 9)
	},
	undoPoint() {
		undo(pointsTimeline)
	},
	redoPoint() {
		redo(pointsTimeline)
	},
}
window.stateHmrTest = controls

render(() => {
	const pointA = useGetter(pointAtoms, `a`)
	const pointB = useGetter(pointAtoms, `b`)
	const zoom = useGetter(zoomAtom)
	const shape = useGetter(shapeAtom)
	const text = useGetter(labelSelector)
	const otherScale = useGetter(pointScaleSelectors, 1)
	return (
		<div>
			<PointDetail />
			<output id="point-a">{JSON.stringify(pointA())}</output>
			<output id="point-b">{JSON.stringify(pointB())}</output>
			<output id="zoom">{zoom()}</output>
			<output id="shape">{JSON.stringify(shape())}</output>
			<output id="derived">{text()}</output>
			<output id="other-scale">{otherScale()}</output>
		</div>
	)
}, document.getElementById(`app`)!)
