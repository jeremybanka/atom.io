import assert from "node:assert/strict"
import { fileURLToPath } from "node:url"

import { createTestHarness } from "wrangler"

const server = createTestHarness({
	workers: [
		{
			config: {
				name: `realtime-hibernation-test`,
				main: fileURLToPath(new URL(`./hibernation.ts`, import.meta.url)),
				compatibility_date: `2026-11-01`,
				compatibility_flags: [`nodejs_compat`],
				durable_objects: { bindings: [{ name: `ROOMS`, class_name: `Room` }] },
				migrations: [{ tag: `v1`, new_sqlite_classes: [`Room`] }],
			},
		},
	],
})
try {
	await server.listen()
	const worker = server.getWorker()
	const upgrade = (actor: string) =>
		worker.fetch(`/room`, {
			headers: { Upgrade: `websocket`, "x-test-actor": actor },
		})
	assert.equal((await upgrade(`unknown`)).status, 403)
	const alice = (await upgrade(`alice`)).webSocket!
	const secondTab = (await upgrade(`alice`)).webSocket!
	const bob = (await upgrade(`bob`)).webSocket!
	alice.accept()
	secondTab.accept()
	bob.accept()
	const send = (socket: typeof alice, event: string, args: unknown[] = []) => {
		socket.send(JSON.stringify({ v: 1, event, args }))
	}
	const receive = <T>(socket: typeof alice, name: string): Promise<T> =>
		new Promise((resolve, reject) => {
			const onMessage = (event: MessageEvent): void => {
				try {
					assert.equal(typeof event.data, `string`)
					if (typeof event.data !== `string`) return
					const frame = JSON.parse(event.data)
					if (frame.event !== name) return
					socket.removeEventListener(`message`, onMessage)
					resolve(frame.args[0])
				} catch (error) {
					socket.removeEventListener(`message`, onMessage)
					reject(error)
				}
			}
			socket.addEventListener(`message`, onMessage)
		})
	const ping = (socket: typeof alice) => {
		const result = receive<{
			actor: string
			boot: string
			epoch: number
			connection: string
		}>(socket, `pong`)
		send(socket, `ping`)
		return result
	}
	const route = { kind: `room`, key: `cart` }
	const clients = [alice, secondTab, bob]
	const status = (socket: typeof alice) =>
		receive<{ status: string; address: typeof route; requestId: string }>(
			socket,
			`rt:route:status`,
		)
	const joins = clients.map((socket, index) => {
		const reply = status(socket)
		send(socket, `rt:route:join`, [{ ...route, requestId: `join-${index}` }])
		return reply
	})
	assert.deepEqual(
		await Promise.all(joins),
		clients.map((_, index) => ({
			address: route,
			requestId: `join-${index}`,
			status: `active`,
		})),
	)
	const first = await ping(alice)
	const second = await ping(secondTab)
	const third = await ping(bob)
	assert.deepEqual(
		[first.actor, second.actor, third.actor],
		[`alice`, `alice`, `bob`],
	)
	assert.deepEqual([first.epoch, second.epoch, third.epoch], [1, 2, 3])
	assert.equal(
		new Set([first.connection, second.connection, third.connection]).size,
		3,
	)
	assert.equal(second.boot, first.boot)
	assert.equal(third.boot, first.boot)
	await worker.evictDurableObject(`Room`, {
		name: `test`,
		webSockets: `hibernate`,
	})
	const restoredRoutes = clients.map(status)
	const published = clients.map((socket) =>
		receive<{ boot: string; connection: string }>(socket, `published`),
	)
	send(alice, `publish`)
	const [pendingAlice, pendingSecondTab, pendingBob] =
		await Promise.all(published)
	assert.deepEqual(await Promise.all(restoredRoutes), await Promise.all(joins))
	assert.notEqual(pendingAlice.boot, first.boot)
	assert.deepEqual(pendingSecondTab, pendingAlice)
	assert.deepEqual(pendingBob, pendingAlice)
	assert.equal(pendingAlice.connection, first.connection)
	assert.deepEqual(await ping(alice), {
		...first,
		boot: pendingAlice.boot,
		epoch: 3,
	})

	await worker.evictDurableObject(`Room`, {
		name: `test`,
		webSockets: `hibernate`,
	})
	secondTab.close(1000)
	let released = false
	for (let attempt = 0; attempt < 20 && !released; attempt++) {
		const response = await worker.fetch(`/closed?id=${second.connection}`)
		released = (await response.json()) === true
		if (!released) await new Promise((resolve) => setTimeout(resolve, 10))
	}
	assert.equal(released, true, `Cold-close cleanup did not finish`)
	const afterClose = await ping(alice)
	assert.notEqual(afterClose.boot, pendingAlice.boot)
	assert.deepEqual(afterClose, { ...first, boot: afterClose.boot, epoch: 4 })
	const remaining = [alice, bob].map((socket) =>
		receive<{ boot: string; connection: string }>(socket, `published`),
	)
	send(alice, `publish`)
	assert.deepEqual(await Promise.all(remaining), [
		{ boot: afterClose.boot, connection: first.connection },
		{ boot: afterClose.boot, connection: first.connection },
	])
	alice.close(1000)
	bob.close(1000)
} finally {
	await server.close()
}
