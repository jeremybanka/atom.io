/** @jsxImportSource @atom.io/spa */
import type { Socket } from "@atom.io/realtime"
import { usePullAtom, usePush } from "@atom.io/realtime/spa"
import {
	type Accessor,
	type Children,
	Root,
	type SpaElement,
} from "@atom.io/spa"
import type { RootStore } from "atom.io/internal"

import { sharedCountAtom } from "./declare-rigid-state.ts"

export function SharedCounter({
	socket,
}: {
	socket: Socket | null
}): SpaElement {
	const getCount = usePullAtom(socket, sharedCountAtom)
	const { getOwnsLease, push } = usePush(socket, sharedCountAtom)
	return (
		<button
			disabled={!getOwnsLease()}
			onClick={() => {
				push((value) => value + 1)
			}}
			type="button"
		>
			{getCount()}
		</button>
	)
}

type CounterSession = { key: string; socket: Socket; store: RootStore }

export function ConnectedCounter(props: {
	getSession: Accessor<CounterSession | null>
}): Children {
	return () => {
		const session = props.getSession()
		return (
			session && (
				<Root key={session.key} store={session.store}>
					<SharedCounter socket={session.socket} />
				</Root>
			)
		)
	}
}
