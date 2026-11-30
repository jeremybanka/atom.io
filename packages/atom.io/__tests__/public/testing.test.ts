import { atom, getState, selector, setState, Silo } from "atom.io"
import { setTestLogLevel, takeSnapshot } from "atom.io/testing"

describe(`testing`, () => {
	it(`takes a snapshot and restores the implicit store while preserving setup state`, () => {
		const countAtom = atom<number>({
			key: `count`,
			default: 0,
		})
		const doubledSelector = selector<number>({
			key: `doubled`,
			get: ({ get }) => get(countAtom) * 2,
		})

		const { restore } = takeSnapshot()

		setState(countAtom, 3)
		expect(getState(doubledSelector)).toBe(6)

		restore()

		expect(getState(countAtom)).toBe(0)
		expect(getState(doubledSelector)).toBe(0)
	})
	it(`preserves the live state if a snapshot definition fails to reinstall`, () => {
		const silo = new Silo({
			name: `restore`,
			lifespan: `ephemeral`,
			isProduction: true,
		})
		let rejectInstall = false
		const countAtom = silo.atom<number>({
			key: `count`,
			default: 1,
			effects: [
				() => {
					if (rejectInstall) throw new Error(`install failed`)
				},
			],
		})
		const snapshot = takeSnapshot(silo.store)
		silo.setState(countAtom, 5)
		rejectInstall = true
		expect(snapshot.restore).toThrow(`install failed`)
		expect(silo.getState(countAtom)).toBe(5)
		rejectInstall = false
		snapshot.restore()
		expect(silo.getState(countAtom)).toBe(1)
	})
	it(`sets test logging while typing non-null levels as temporary debug changes`, () => {
		setTestLogLevel(null)

		// @ts-expect-error Non-null levels are for local debugging only.
		setTestLogLevel(`info`)

		setTestLogLevel(null)
	})
})
