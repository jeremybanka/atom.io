import { atom, selectorFamily } from "atom.io"

import { EMPTY_RACE, type Race } from "./race.ts"

export type Lobby = { host: number; seats: { id: number; online: boolean }[] }
export const lobbyAtom = atom<Lobby>({
	key: "switchback:lobby",
	default: { host: -1, seats: [] },
})
export const raceAtom = atom<Race>({
	key: "switchback:race",
	default: EMPTY_RACE,
})
export const viewportAtom = atom({
	key: "switchback:viewport",
	default: { width: 900, height: 620 },
})
export const cameraAtom = atom({
	key: "switchback:camera",
	default: { follow: 6.8, height: 3.4 },
})

// Change the first color during a live race to try per-definition HMR.
export const kartColorSelectors = selectorFamily<string, number>({
	key: "switchback:kart-color",
	get: (id) => () => ["#ffd166", "#38dccc", "#ff7177", "#9899ff"][id],
})
