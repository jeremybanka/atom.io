import * as AR from "@atom.io/react"
import * as RTR from "@atom.io/realtime/react"
import * as RTS from "@atom.io/realtime/server"
import * as RTTest from "@atom.io/realtime/testing/react"
import { waitFor } from "@testing-library/react"
import * as AtomIO from "atom.io"
import { UList } from "atom.io/transceivers/u-list"
import { z } from "zod"

/* eslint-disable no-console */
console.log = () => undefined
console.info = () => undefined
console.warn = () => undefined
console.error = () => undefined
/* eslint-enable no-console */

let LOGGING: boolean
beforeEach(() => (LOGGING = true))

const numbersCollectionAtom = AtomIO.mutableAtom<UList<number>>({
	key: `numbersCollection`,
	class: UList,
	effects: [
		({ setSelf }) => {
			setSelf((prev) => prev.add(0))
		},
	],
})

describe(`running transactions`, () => {
	const scenario = () =>
		RTTest.multiClient({
			server: ({ socket, userKey, silo: { store }, enableLogging }) => {
				if (LOGGING) {
					enableLogging()
				}
				const exposeMutable = RTS.realtimeMutableProvider({
					socket,
					consumer: userKey,
					store,
				})
				return exposeMutable(numbersCollectionAtom)
			},
			clients: {
				jane: () => {
					RTR.usePullMutable(numbersCollectionAtom)
					const numbers = AR.useJSON(numbersCollectionAtom)
					return (
						<>
							{numbers.map((n) => (
								<i data-testid={n} key={n} />
							))}
						</>
					)
				},
			},
		})

	test(`pull updates`, async () => {
		const { server, clients, teardown } = scenario()

		const jane = clients.jane.init()

		if (LOGGING) {
			jane.enableLogging()
		}

		jane.renderResult.getByTestId(`0`)

		server.silo.setState(numbersCollectionAtom, (prev) => prev.add(1))

		await waitFor(() => {
			jane.renderResult.getByTestId(`1`)
		})
		await teardown()
	})
})

test(`versioned React consumers sharing a projection each observe hydration`, async () => {
	const snapshotSchema = z.array(z.number())
	const signalSchema = z.string()
	const statuses: string[][] = [[], []]
	function Reader({ index }: { index: number }) {
		RTR.usePullMutable(numbersCollectionAtom, {
			snapshotSchema,
			signalSchema,
			onStatus: ({ status }) => {
				statuses[index].push(status)
			},
		})
		return null
	}
	const { client, teardown } = RTTest.singleClient({
		server: ({ socket, userKey, silo: { store } }) =>
			RTS.realtimeMutableProvider({ socket, consumer: userKey, store })(
				numbersCollectionAtom,
			),
		client: () => (
			<>
				<Reader index={0} />
				<Reader index={1} />
			</>
		),
	})
	try {
		client.init()
		await waitFor(() => {
			for (const observed of statuses) expect(observed.at(-1)).toBe(`live`)
		})
	} finally {
		await teardown()
	}
})
