/** @jsxImportSource @atom.io/spa */
import type { Socket } from "@atom.io/realtime"
import { usePullAtom, usePush } from "@atom.io/realtime/spa"
import type { SpaElement } from "@atom.io/spa"

import { sharedCountAtom } from "./declare-rigid-state.ts"

export function SharedCounter({
	socket,
}: {
	socket: Socket | null
}): SpaElement {
	const count = usePullAtom(socket, sharedCountAtom)
	const { lease, push } = usePush(socket, sharedCountAtom)
	return (
		<button
			disabled={lease().state !== `owned`}
			onClick={() => {
				push((value) => value + 1)
			}}
			type="button"
		>
			{count()}
		</button>
	)
}
