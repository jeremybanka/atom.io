import type { SpaElement } from "@atom.io/spa"
import { useSetter } from "@atom.io/spa"
import { BoxGeometry, Mesh, MeshBasicMaterial } from "@atom.io/spa/three"

import { lifecycle, nativeClicksAtom, trackScene } from "./native-state.ts"

export function ThreeScene(): SpaElement {
	const setClicks = useSetter(nativeClicksAtom)
	trackScene()
	// NATIVE_SETUP_EDIT
	return (
		<Mesh
			name="child-v1"
			onPointerDown={() => {
				lifecycle.events++
				setClicks((value) => value + 1)
			}}
		>
			<BoxGeometry />
			<MeshBasicMaterial color="red" />
		</Mesh>
	)
}
