import type { SpaElement } from "@atom.io/spa"
import { useSetter } from "@atom.io/spa"
import { BoxGeometry, Mesh, MeshBasicMaterial } from "@atom.io/spa/three"

import { lifecycle, nativeClicksAtom, trackScene } from "./native-state.ts"
import { borrowed, threeCounts, trackResource } from "./three-probes.ts"

export function ThreeScene(): SpaElement {
	const setClicks = useSetter(nativeClicksAtom)
	trackScene()
	// NATIVE_SETUP_EDIT
	return (
		<Mesh
			name="child-v1"
			args={[...borrowed]}
			onPointerDown={(event) => {
				event.setPointerCapture()
				threeCounts.pointerId = event.pointerId
				lifecycle.events++
				setClicks((value) => value + 1)
			}}
		>
			<BoxGeometry ref={trackResource} />
			<MeshBasicMaterial ref={trackResource} color="red" />
		</Mesh>
	)
}
