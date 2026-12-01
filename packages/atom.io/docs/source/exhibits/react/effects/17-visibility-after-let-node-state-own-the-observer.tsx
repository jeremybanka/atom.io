import { useAtomicRef, useValue } from "@atom.io/react"
import { atomFamily, setState } from "atom.io"
import type { ReactNode } from "react"
import { useRef } from "react"

import { observeVisibility } from "./helpers.ts"

const visibleAtoms = atomFamily<boolean, string>({
	key: `visible`,
	default: false,
})
const cardNodeAtoms = atomFamily<HTMLDivElement | null, string>({
	key: `cardNode`,
	default: null,
	effects: (cardId) => [
		({ onSet }) => {
			let stopObserving = () => {}
			onSet(({ newValue }) => {
				stopObserving()
				setState(visibleAtoms, cardId, false)
				stopObserving = observeVisibility(newValue, (visible) => {
					setState(visibleAtoms, cardId, visible)
				})
			})
			return () => {
				stopObserving()
			}
		},
	],
})
export default function Card({
	cardId = `example-card`,
}: {
	cardId?: string
}): ReactNode {
	const node = useAtomicRef(cardNodeAtoms, cardId, useRef)
	const visible = useValue(visibleAtoms, cardId)
	return <div ref={node}>{visible ? `In view` : `Outside viewport`}</div>
}
