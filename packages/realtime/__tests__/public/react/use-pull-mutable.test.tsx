import { StoreProvider } from "@atom.io/react"
import type { RigidMutableStatus } from "@atom.io/realtime"
import {
	RealtimeProvider,
	usePullMutable,
	usePullMutableAtomFamilyMember,
} from "@atom.io/realtime/react"
import {
	realtimeMutableFamilyProvider,
	realtimeMutableProvider,
} from "@atom.io/realtime/server"
import {
	createDeterministicTransport,
	VirtualClock,
} from "@atom.io/realtime/testing/headless"
import { act, render } from "@testing-library/react"
import { Silo } from "atom.io"
import { UList } from "atom.io/transceivers/u-list"
import { z } from "zod"

test.each([`atom`, `family`])(
	`versioned mutable %s shares one wire subscription and observes status per hook`,
	async (kind) => {
		const server = new Silo({
			name: `server`,
			lifespan: `ephemeral`,
			isProduction: false,
		})
		const client = new Silo({
			name: `client`,
			lifespan: `ephemeral`,
			isProduction: false,
		})
		const clock = new VirtualClock()
		const pair = createDeterministicTransport({ clock }).createDuplex(
			{ id: `client`, role: `client` },
			{ id: `server`, role: `server` },
		)
		const config = {
			socket: pair.right,
			consumer: `user::observer` as const,
			store: server.store,
		}
		const list = (silo: Silo) =>
			silo.mutableAtom<UList<number>>({ key: `list`, class: UList })
		const family = (silo: Silo) =>
			silo.mutableAtomFamily<UList<number>, string>({
				key: `list`,
				class: UList,
			})
		const allowedAtom = server.atom<string[]>({ key: `allowed`, default: [`a`] })
		const source =
			kind === `atom` ? list(server) : server.findState(family(server), `a`)
		const stop =
			kind === `atom`
				? realtimeMutableProvider(config)(source)
				: realtimeMutableFamilyProvider(config)(family(server), allowedAtom)
		const schemas = {
			snapshotSchema: z.array(z.number()),
			signalSchema: z.string(),
			clock,
		}
		type Props = {
			onStatus: (status: RigidMutableStatus) => void
			snapshotSchema?: typeof schemas.snapshotSchema
		}
		const Observer =
			kind === `atom`
				? (() => {
						const listAtom = list(client)
						return ({
							onStatus,
							snapshotSchema = schemas.snapshotSchema,
						}: Props) => {
							usePullMutable(listAtom, { ...schemas, snapshotSchema, onStatus })
							return null
						}
					})()
				: (() => {
						const token = family(client)
						return ({
							onStatus,
							snapshotSchema = schemas.snapshotSchema,
						}: Props) => {
							usePullMutableAtomFamilyMember(token, `a`, {
								...schemas,
								snapshotSchema,
								onStatus,
							})
							return null
						}
					})()
		const subscribe = vi.fn()
		pair.right.on(`sub:list`, subscribe)
		const first = vi.fn()
		const second = vi.fn()
		const updated = vi.fn()
		const renderObservers = (snapshotSchema?: typeof schemas.snapshotSchema) => (
			<StoreProvider store={client.store}>
				<RealtimeProvider socket={pair.left}>
					<Observer onStatus={first} />
					<Observer
						onStatus={snapshotSchema ? updated : second}
						{...(snapshotSchema ? { snapshotSchema } : {})}
					/>
				</RealtimeProvider>
			</StoreProvider>
		)
		const view = render(renderObservers())
		try {
			await act(async () => {})
			expect(subscribe).toHaveBeenCalledTimes(1)
			for (const observe of [first, second]) {
				expect(observe).toHaveBeenNthCalledWith(
					1,
					expect.objectContaining({ status: `hydrating` }),
				)
				expect(observe).toHaveBeenLastCalledWith(
					expect.objectContaining({ status: `live` }),
				)
			}
			view.rerender(renderObservers(z.array(z.number())))
			view.rerender(renderObservers(z.array(z.number())))
			await act(() => {
				server.setState(source, (value) => value.add(5))
				return Promise.resolve()
			})
			expect(updated).toHaveBeenLastCalledWith(
				expect.objectContaining({ status: `live`, revision: 1 }),
			)
			expect(subscribe).toHaveBeenCalledTimes(1)
		} finally {
			view.unmount()
			clock.advance(50)
			stop()
		}
	},
)
