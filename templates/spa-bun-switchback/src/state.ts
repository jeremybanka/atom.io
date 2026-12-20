import { atom, selectorFamily } from "atom.io"

import { EMPTY_RACE, type Race } from "./race.ts"

export type Lobby = { host: number; seats: { id: number; online: boolean }[] }
export const lobbyAtom = atom<Lobby>({
	key: "lobby",
	default: { host: -1, seats: [] },
})
export const raceAtom = atom<Race>({
	key: "race",
	default: EMPTY_RACE,
})
export const viewportAtom = atom<{ width: number; height: number }>({
	key: "viewport",
	default: { width: 1280, height: 800 },
})
export const cameraAtom = atom<{ follow: number; height: number }>({
	key: "camera",
	default: { follow: 6.8, height: 3.4 },
})

// Change the first color during a live race to try per-definition HMR.
export const kartColorSelectors = selectorFamily<string, number>({
	key: "kartColor",
	get: (id) => () => ["#ffe08a", "#9fe7cf", "#ffb0c8", "#c4b5ff"][id],
})
