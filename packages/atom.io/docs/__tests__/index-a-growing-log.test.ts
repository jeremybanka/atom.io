import { getState, runTransaction, setState, Silo, transaction } from "atom.io"
import { setTestLogLevel, takeSnapshot } from "atom.io/testing"
import { beforeEach, describe, expect, it } from "vitest"

import type {
	Line,
	LogIndex,
} from "../source/exhibits/guides/incremental-selectors/index-a-growing-log.ts"
import {
	createLogIndex,
	logAtom,
	logIndexSelector,
} from "../source/exhibits/guides/incremental-selectors/index-a-growing-log.ts"

const { restore } = takeSnapshot()

beforeEach(() => {
	restore()
	setTestLogLevel(null)
})

const line = (text: string): Line => ({ text })
const append = (text: string) => (lines: readonly Line[]) => [
	...lines,
	line(text),
]

describe(`growing log exhibit`, () => {
	it(`finds lines as the log grows, shrinks and changes`, () => {
		const [first, second] = [line(`db slow slow`), line(`HTTP ok`)]
		setState(logAtom, [first, second])
		expect(getState(logIndexSelector).search(`slow`)).toEqual([first])
		expect(getState(logIndexSelector).search(`http`)).toEqual([second])

		setState(logAtom, append(`db ok`))
		expect(getState(logIndexSelector).search(`ok`)).toHaveLength(2)

		const edited = line(`db fast`)
		setState(logAtom, (lines) => lines.with(0, edited))
		expect(getState(logIndexSelector).search(`slow`)).toEqual([])
		expect(getState(logIndexSelector).search(`db`)[0]).toBe(edited)

		setState(logAtom, [line(`  `)])
		expect(getState(logIndexSelector).search(``)).toEqual([])

		setState(logAtom, [])
		expect(getState(logIndexSelector).search(`db`)).toEqual([])
	})

	it(`drops lines from a failed transaction after searching inside it`, () => {
		const failTransaction = transaction<() => void>({
			key: `fail`,
			do: ({ get, set }) => {
				set(logAtom, append(`error two`))
				expect(get(logIndexSelector).search(`error`)).toHaveLength(2)
				throw new Error(`abort`)
			},
		})
		setState(logAtom, append(`error one`))
		expect(getState(logIndexSelector).search(`error`)).toHaveLength(1)

		expect(runTransaction(failTransaction)).toThrow(`abort`)
		expect(getState(logIndexSelector).search(`error`)).toHaveLength(1)
	})

	it(`returns a new value after a change and keeps earlier values accurate`, () => {
		setState(logAtom, append(`error one`))
		const before = getState(logIndexSelector)
		setState(logAtom, append(`error two`))
		const after = getState(logIndexSelector)

		expect(after).not.toBe(before)
		expect(after.search(`error`)).toHaveLength(2)
		expect(before.search(`error`)).toHaveLength(1)
		expect(after.search(`error`)).toHaveLength(2)
	})

	it(`matches a full scan when two stores share one cache`, () => {
		const indexOf = createLogIndex()
		const [uno, dos] = [`uno`, `dos`].map((name) => {
			const silo = new Silo({
				name,
				lifespan: `ephemeral`,
				isProduction: false,
			})
			for (const logger of silo.store.loggers) logger.logLevel = null
			const linesAtom = silo.atom<readonly Line[]>({ key: `lines`, default: [] })
			const indexSelector = silo.selector<LogIndex>({
				key: `index`,
				get: ({ get }) => indexOf(get(linesAtom)),
			})
			return { silo, linesAtom, indexSelector }
		})
		uno.silo.setState(uno.linesAtom, [line(`error`), line(`ok`)])
		dos.silo.setState(dos.linesAtom, [line(`error`), line(`error`)])

		for (const { silo, linesAtom, indexSelector } of [uno, dos, uno]) {
			expect(silo.getState(indexSelector).search(`error`)).toEqual(
				silo.getState(linesAtom).filter(({ text }) => text === `error`),
			)
		}
	})
})
