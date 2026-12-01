import * as AR from "@atom.io/react"
import * as RTR from "@atom.io/realtime/react"
import * as RTS from "@atom.io/realtime/server"
import * as RTTest from "@atom.io/realtime/testing/react"
import { act, waitFor } from "@testing-library/react"
import * as AtomIO from "atom.io"

describe(`undo/redo`, () => {
	const countAtom = AtomIO.atom<number>({ key: `count`, default: 0 })
	const countTimeline = AtomIO.timeline({ key: `count`, scope: [countAtom] })
	const scenario = () =>
		RTTest.singleClient({
			server: ({ socket, userKey, silo: { store } }) => {
				const exposeSingle = RTS.realtimeStateProvider({
					socket,
					store,
					consumer: userKey,
				})
				return exposeSingle(countAtom)
			},
			client: () => {
				RTR.usePullAtom(countAtom)
				const count = AR.useValue(countAtom)
				return <i data-testid={`count:${count}`} />
			},
		})

	test(`server update; server undo; server redo`, async () => {
		const { client, server, teardown } = scenario()
		const app = client.init()
		app.renderResult.getByTestId(`count:0`)
		act(() => {
			server.silo.setState(countAtom, 1)
		})
		await waitFor(() => app.renderResult.getByTestId(`count:1`))
		act(() => {
			server.silo.undo(countTimeline)
		})
		await waitFor(() => app.renderResult.getByTestId(`count:0`))
		act(() => {
			server.silo.redo(countTimeline)
		})
		await waitFor(() => app.renderResult.getByTestId(`count:1`))
		await teardown()
	})
})
