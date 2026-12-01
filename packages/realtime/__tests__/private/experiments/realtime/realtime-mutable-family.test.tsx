import * as AR from "@atom.io/react"
import * as RTR from "@atom.io/realtime/react"
import * as RTS from "@atom.io/realtime/server"
import * as RTTest from "@atom.io/realtime/testing/react"
import { waitFor } from "@testing-library/react"
import * as AtomIO from "atom.io"
import { UList } from "atom.io/transceivers/u-list"
import { act } from "react"

/* eslint-disable no-console */
console.log = () => undefined
console.info = () => undefined
console.warn = () => undefined
console.error = () => undefined
/* eslint-enable no-console */

let LOGGING: boolean
beforeEach(() => (LOGGING = true))

type CollectionName = `bar` | `foo`

const numberCollectionAtoms = AtomIO.mutableAtomFamily<
	UList<number>,
	CollectionName
>({
	key: `numberCollection`,
	class: UList,
})
const exposedCollectionsAtom = AtomIO.atom<Set<CollectionName>>({
	key: `exposedCollections`,
	default: new Set([`foo`]),
})
const focusedCollectionNameAtom = AtomIO.atom<CollectionName>({
	key: `focusedCollectionName`,
	default: `foo`,
})

describe(`running transactions`, () => {
	const scenario = () =>
		RTTest.multiClient({
			server: ({ socket, userKey, silo: { store }, enableLogging }) => {
				if (LOGGING) {
					enableLogging()
				}
				const exposeMutableFamily = RTS.realtimeMutableFamilyProvider({
					socket,
					consumer: userKey,
					store,
				})
				return exposeMutableFamily(numberCollectionAtoms, exposedCollectionsAtom)
			},
			clients: {
				jane: () => {
					const name = AR.useValue(focusedCollectionNameAtom)
					RTR.usePullMutableAtomFamilyMember(numberCollectionAtoms, name)
					const numbers = AR.useJSON(numberCollectionAtoms, name)
					return (
						<ul data-testid={name}>
							{numbers.map((n) => (
								<li data-testid={n} key={n} />
							))}
						</ul>
					)
				},
			},
		})

	test(`subscribe to available family member`, async () => {
		const { clients, server, teardown } = scenario()

		const jane = clients.jane.init()

		if (LOGGING) {
			jane.enableLogging()
		}

		jane.renderResult.getByTestId(`foo`)
		server.silo.setState(numberCollectionAtoms, `foo`, (prev) => prev.add(1))

		await waitFor(() => jane.renderResult.getByTestId(`1`))

		await teardown()
	})
	test(`subscribe to unavailable family member that becomes available`, async () => {
		const { clients, server, teardown } = scenario()

		const jane = clients.jane.init()

		if (LOGGING) {
			jane.enableLogging()
		}

		jane.renderResult.getByTestId(`foo`)
		act(() => {
			jane.silo.setState(focusedCollectionNameAtom, `bar`)
		})
		await waitFor(() => jane.renderResult.getByTestId(`bar`))

		await new Promise<void>((resolve) => {
			jane.socket.once(`unavailable:numberCollection`, () => {
				resolve()
			})
		})

		server.silo.setState(exposedCollectionsAtom, (prev) => prev.add(`bar`))
		server.silo.setState(numberCollectionAtoms, `bar`, (prev) => prev.add(1))

		await waitFor(() => jane.renderResult.getByTestId(`1`))
		await teardown()
	})
	test(`revokes and later restores a mutable family member subscription`, async () => {
		const { clients, server, teardown } = scenario()
		const jane = clients.jane.init()

		act(() => {
			server.silo.setState(numberCollectionAtoms, `foo`, (prev) => prev.add(1))
		})
		await waitFor(() => jane.renderResult.getByTestId(`1`))

		const unavailable = new Promise<void>((resolve) => {
			jane.socket.once(`unavailable:numberCollection`, () => {
				resolve()
			})
		})
		act(() => {
			server.silo.setState(exposedCollectionsAtom, new Set<CollectionName>())
		})
		await unavailable
		act(() => {
			server.silo.setState(numberCollectionAtoms, `foo`, (prev) => prev.add(2))
		})
		await new Promise((resolve) => setTimeout(resolve, 100))
		expect(jane.renderResult.queryByTestId(`2`)).toBeNull()

		act(() => {
			server.silo.setState(exposedCollectionsAtom, new Set([`foo`]))
		})
		await waitFor(() => jane.renderResult.getByTestId(`2`))
		await teardown()
	})
})
