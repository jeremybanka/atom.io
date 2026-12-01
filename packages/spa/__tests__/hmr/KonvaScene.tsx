import type { SpaElement } from "@atom.io/spa"
import { useSetter } from "@atom.io/spa"
import { Layer, Rect } from "@atom.io/spa/konva"

import { lifecycle, nativeClicksAtom, trackScene } from "./native-state.ts"

export function KonvaScene(): SpaElement {
	const setClicks = useSetter(nativeClicksAtom)
	trackScene()
	// NATIVE_SETUP_EDIT
	return (
		<Layer
			ref={(layer) => {
				layer?.off(`draw.hmrProbe`).on(`draw.hmrProbe`, () => {
					lifecycle.frameRevision = layer.getChildren()[0]?.name() ?? ``
					lifecycle.frames++
				})
			}}
		>
			<Rect
				name="child-v1"
				fill="red"
				width={96}
				height={96}
				onPointerDown={() => {
					lifecycle.events++
					setClicks((value) => value + 1)
				}}
			/>
		</Layer>
	)
}
