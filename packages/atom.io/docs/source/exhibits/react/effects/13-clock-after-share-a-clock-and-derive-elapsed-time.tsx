import { useValue } from "@atom.io/react"
import { atom, selectorFamily } from "atom.io"
import type { ReactNode } from "react"

import { every } from "./every.ts"

const clockAtom = atom<number>({
	key: `clock`,
	default: () => Date.now(),
	effects: [
		({ setSelf }) =>
			every(1000, () => {
				setSelf(Date.now())
			}),
	],
})
const ageSelectors = selectorFamily<number, number>({
	key: `age`,
	get:
		(savedAt) =>
		({ get }) =>
			Math.floor((get(clockAtom) - savedAt) / 1000),
})
const exampleSavedAt = Date.now()

export default function SavedLabel({
	savedAt = exampleSavedAt,
}: {
	savedAt?: number
}): ReactNode {
	const seconds = useValue(ageSelectors, savedAt)
	return <output>Saved {seconds} seconds ago</output>
}
