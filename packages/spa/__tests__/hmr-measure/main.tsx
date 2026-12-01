import { render } from "@atom.io/spa"
import { Stage } from "@atom.io/spa/konva"
import { Canvas } from "@atom.io/spa/three"

import { counts, didDraw, drawn } from "./counters.ts"
import { Grid } from "./Grid.tsx"

const options = new URLSearchParams(location.search)
const three = options.get(`renderer`) === `three`
const side = Number(options.get(`side`))
const root = render(
	() =>
		three ? (
			<Canvas
				width={256}
				height={256}
				onCreated={({ scene }) => {
					counts.hosts++
					scene.onAfterRender = () => {
						didDraw(scene.children[0]?.name ?? ``)
					}
					return () => {
						counts.hostCleanups++
					}
				}}
			>
				<Grid three={three} side={side} />
			</Canvas>
		) : (
			<Stage
				width={256}
				height={256}
				ref={(stage) => {
					if (stage) counts.hosts++
					else counts.hostCleanups++
				}}
			>
				<Grid three={three} side={side} />
			</Stage>
		),
	document.querySelector(`main`)!,
)
const measurement = { drawn, counts, dispose: root.dispose }
Object.assign(window, { measurement })
declare global {
	interface Window {
		measurement: typeof measurement
	}
}
