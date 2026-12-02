import { encodeRealtimePayload, realtimeCommand } from "@atom.io/realtime"
import { createRealtimeCommandClient } from "@atom.io/realtime/client"
import {
	createRealtimeCommandServer,
	realtimeCommandHandler,
} from "@atom.io/realtime/server"
import { VirtualClock } from "@atom.io/realtime/testing/headless"
import { z } from "zod"

const command = realtimeCommand({
	name: `increment`,
	parameters: z.number(),
	result: z.number(),
})
const context = { actor: `alice`, session: `tab-1` }
const request = {
	resource: `increment`,
	session: context.session,
	requestId: `one`,
	parameters: 2,
}

describe(`validated commands`, () => {
	test(`validates parameters, allowlists commands, and does not trust request identity`, async () => {
		const execute = vi.fn(() => 3)
		const server = createRealtimeCommandServer({
			handlers: [
				realtimeCommandHandler(command, { authorize: () => true, execute }),
			],
		})
		for (const input of [
			{ ...request, parameters: `bad` },
			{ ...request, session: `forged` },
			{ ...request, resource: `admin` },
		]) {
			expect((await server.handle(context, input)).status).toBe(`rejected`)
		}
		expect(execute).not.toHaveBeenCalled()
		expect(await server.handle(context, request)).toMatchObject({
			status: `accepted`,
			value: 3,
			session: context.session,
		})
	})

	test(`deduplicates concurrent requests, detects collisions, and isolates identities`, async () => {
		const execute = vi.fn(() => Promise.resolve(3))
		const server = createRealtimeCommandServer({
			handlers: [
				realtimeCommandHandler(command, { authorize: () => true, execute }),
			],
		})
		const [first, second] = await Promise.all([
			server.handle(context, request),
			server.handle(context, { ...request }),
		])
		expect(first).toEqual(second)
		expect(execute).toHaveBeenCalledTimes(1)
		expect(
			await server.handle(context, { ...request, parameters: 4 }),
		).toMatchObject({ rejection: { code: `collision` } })
		await server.handle({ ...context, actor: `bob` }, request)
		expect(execute).toHaveBeenCalledTimes(2)
	})

	test(`rechecks authority before replay and can reject duplicates explicitly`, async () => {
		let allowed = true
		const server = createRealtimeCommandServer({
			duplicate: `reject`,
			handlers: [
				realtimeCommandHandler(command, {
					authorize: () => allowed,
					execute: () => 3,
				}),
			],
		})
		await server.handle(context, request)
		expect(await server.handle(context, request)).toMatchObject({
			rejection: { code: `duplicate` },
		})
		allowed = false
		expect(await server.handle(context, request)).toMatchObject({
			rejection: { code: `unauthorized` },
		})
	})

	test(`bounds receipt retention without evicting deduplication evidence`, async () => {
		const execute = vi.fn(() => 3)
		const clock = new VirtualClock()
		const server = createRealtimeCommandServer({
			maxRequests: 1,
			clock,
			receiptRetentionMs: 10,
			handlers: [
				realtimeCommandHandler(command, { authorize: () => true, execute }),
			],
		})
		await server.handle(context, request)
		expect(
			await server.handle(context, { ...request, requestId: `two` }),
		).toMatchObject({ rejection: { code: `capacity` }, retryable: true })
		expect((await server.handle(context, request)).status).toBe(`accepted`)
		expect(execute).toHaveBeenCalledTimes(1)
		clock.advance(10)
		expect(
			await server.handle(context, { ...request, requestId: `two` }),
		).toMatchObject({
			status: `accepted`,
		})
		expect(execute).toHaveBeenCalledTimes(2)
	})

	test(`bounds concurrent validation and blocks disposal during authorization`, async () => {
		let release!: (value: boolean) => void
		const execute = vi.fn(() => 3)
		const server = createRealtimeCommandServer({
			maxPending: 1,
			handlers: [
				realtimeCommandHandler(command, {
					authorize: () =>
						new Promise<boolean>((resolve) => {
							release = resolve
						}),
					execute,
				}),
			],
		})
		const waiting = server.handle(context, request)
		await Promise.resolve()
		expect(await server.handle(context, request)).toMatchObject({
			rejection: { code: `capacity` },
			retryable: true,
		})
		server.dispose()
		release(true)
		expect(await waiting).toMatchObject({ rejection: { code: `disposed` } })
		expect(execute).not.toHaveBeenCalled()
	})

	test(`does not expose exceptions or automatically retry an uncertain effect`, async () => {
		const execute = vi.fn(() => {
			throw new Error(`secret database details`)
		})
		const report = vi.fn()
		const server = createRealtimeCommandServer({
			onError: report,
			handlers: [
				realtimeCommandHandler(command, { authorize: () => true, execute }),
			],
		})
		const result = await server.handle(context, request)
		expect(result).toMatchObject({
			status: `rejected`,
			retryable: false,
			rejection: { code: `failed` },
		})
		expect(JSON.stringify(result)).not.toContain(`secret`)
		await server.handle(context, request)
		expect(execute).toHaveBeenCalledTimes(1)
		expect(report).toHaveBeenCalledTimes(1)
	})

	test(`provides independent correlated receipts and validates server replies`, async () => {
		const server = createRealtimeCommandServer({
			handlers: [
				realtimeCommandHandler(command, {
					authorize: () => true,
					execute: (_, value) => value + 1,
				}),
			],
		})
		const client = createRealtimeCommandClient({
			session: context.session,
			request: (input) => server.handle(context, input),
		})
		const first = client.submit(command, 2, `first`)
		const second = client.submit(command, 5, `second`)
		expect(await first.settled).toMatchObject({
			requestId: `first`,
			status: `accepted`,
			value: 3,
		})
		expect(await second.settled).toMatchObject({
			requestId: `second`,
			status: `accepted`,
			value: 6,
		})
		const invalid = createRealtimeCommandClient({
			session: context.session,
			request: () =>
				Promise.resolve({
					...request,
					requestId: `other`,
					status: `accepted`,
					value: 3,
				}),
		})
		expect(await invalid.submit(command, 2, `first`).settled).toMatchObject({
			status: `interrupted`,
		})
	})

	test(`disposal settles pending receipts even when transport never returns`, async () => {
		const client = createRealtimeCommandClient({
			session: context.session,
			request: () => new Promise(() => {}),
		})
		const receipt = client.submit(command, 2, `first`)
		client.dispose()
		expect(await receipt.settled).toMatchObject({
			status: `interrupted`,
			reason: `disposed`,
		})
	})

	test.each([false, true])(
		`preserves the server's transformed command result (separate wire schema: %s)`,
		async (useWireResult) => {
			const transform = vi.fn((value: number) => value + 1)
			const definition = realtimeCommand({
				...command,
				result: z.number().transform(transform),
				...(useWireResult ? { wireResult: z.number().max(11) } : {}),
			})
			const server = createRealtimeCommandServer({
				handlers: [
					realtimeCommandHandler(definition, {
						authorize: () => true,
						execute: () => 10,
					}),
				],
			})
			const send = vi.fn((input: unknown) => server.handle(context, input))
			const client = createRealtimeCommandClient({
				session: context.session,
				request: send,
			})
			expect(
				await client.submit(definition, 2, request.requestId).settled,
			).toMatchObject({
				status: `accepted`,
				value: 11,
			})
			expect(await send.mock.results[0]?.value).toMatchObject({
				status: `accepted`,
				value: 11,
			})
			if (useWireResult) {
				expect(transform).toHaveBeenCalledTimes(1)
				const invalid = createRealtimeCommandClient({
					session: context.session,
					request: (input) =>
						Promise.resolve({ ...input, status: `accepted`, value: 12 }),
				})
				expect(
					await invalid.submit(definition, 2, request.requestId).settled,
				).toMatchObject({
					status: `interrupted`,
					reason: `invalid-response`,
				})
			}
		},
	)

	test(`bounds bytes, depth, and JSON validity before schema work`, () => {
		expect(encodeRealtimePayload({ value: `é`.repeat(100) }, 150)).toBeNull()
		expect(encodeRealtimePayload({ value: Number.NaN })).toBeNull()
		expect(encodeRealtimePayload({ value: undefined })).toBeNull()
		const cycle: Record<string, unknown> = {}
		cycle[`self`] = cycle
		expect(encodeRealtimePayload(cycle)).toBeNull()
		expect(encodeRealtimePayload({ value: 3 })).toBe(`{"value":3}`)
	})
})

test(`snapshots requests and authenticated context across awaits and isolates replay results`, async () => {
	const objectCommand = realtimeCommand({
		name: `rename`,
		parameters: z.object({ name: z.string() }),
		result: z.object({ name: z.string() }),
	})
	let release!: (allowed: boolean) => void
	const authenticated = { ...context }
	const input = {
		...request,
		resource: `rename`,
		parameters: { name: `original` },
	}
	const execute = vi.fn((_context, parameters) => parameters)
	let paused = true
	const server = createRealtimeCommandServer({
		handlers: [
			realtimeCommandHandler(objectCommand, {
				authorize: () =>
					paused
						? new Promise<boolean>((resolve) => {
								release = resolve
							})
						: true,
				execute,
			}),
		],
	})
	const first = server.handle(authenticated, input)
	await Promise.resolve()
	input.parameters.name = `mutated`
	authenticated.actor = `mallory`
	release(true)
	const output = await first
	expect(execute).toHaveBeenCalledWith(context, { name: `original` })
	if (output.status !== `accepted`) throw new Error(`Expected accepted result`)
	;(output.value as { name: string }).name = `corrupted`
	paused = false
	const duplicate = await server.handle(context, {
		...input,
		parameters: { name: `original` },
	})
	expect(duplicate).toMatchObject({
		status: `accepted`,
		value: { name: `original` },
	})
	expect(execute).toHaveBeenCalledTimes(1)
})

test(`wire validation cannot mutate the settled command value`, async () => {
	const shape = z.object({ count: z.number() })
	const definition = realtimeCommand({
		...command,
		result: shape,
		wireResult: z
			.custom<{ count: number }>((value) => shape.safeParse(value).success)
			.transform((value) => {
				value.count++
				return value
			}),
	})
	const client = createRealtimeCommandClient({
		session: context.session,
		request: (input) =>
			Promise.resolve({
				...input,
				status: `accepted`,
				value: { count: 5 },
			}),
	})
	expect(
		await client.submit(definition, 2, request.requestId).settled,
	).toMatchObject({
		status: `accepted`,
		value: { count: 5 },
	})
})

test(`encodes the exact UTF-8 budget without calling accessors or serialization hooks`, () => {
	const value = { text: [null, true, false, 12, `é🌿`, { '"': `\\` }] }
	const encoded = JSON.stringify(value)
	const bytes = new TextEncoder().encode(encoded).length
	expect(encodeRealtimePayload(value, bytes)).toBe(encoded)
	expect(encodeRealtimePayload(value, bytes - 1)).toBeNull()
	const getter = vi.fn(() => 1)
	expect(
		encodeRealtimePayload(
			Object.defineProperty({}, `value`, { enumerable: true, get: getter }),
		),
	).toBeNull()
	expect(getter).not.toHaveBeenCalled()
	const hook = vi.fn(() => null)
	expect(
		encodeRealtimePayload(
			Object.defineProperty({ count: 1 }, `toJSON`, { value: hook }),
		),
	).toBe(`{"count":1}`)
	expect(hook).not.toHaveBeenCalled()
	expect(encodeRealtimePayload(new Array(2))).toBeNull()
	expect(encodeRealtimePayload([1], 20, 0)).toBeNull()
	expect(encodeRealtimePayload(new Date())).toBeNull()
	expect(encodeRealtimePayload(1, NaN)).toBeNull()
})

test(`bounds the accepted envelope and reports uncertain outcomes when the result cannot fit`, async () => {
	const definition = realtimeCommand({
		name: command.name,
		parameters: command.parameters,
		result: z.string(),
	})
	const server = createRealtimeCommandServer({
		maxPayloadBytes: 256,
		handlers: [
			realtimeCommandHandler(definition, {
				authorize: () => true,
				execute: () => `a`.repeat(230),
			}),
		],
	})
	const client = createRealtimeCommandClient({
		session: context.session,
		maxPayloadBytes: 256,
		request: (input) => server.handle(context, input),
	})
	expect(await client.submit(definition, 2, `one`).settled).toMatchObject({
		status: `rejected`,
		rejection: { code: `failed` },
		retryable: false,
	})
})

test(`rejects invalid configurations and isolates validation failures`, async () => {
	expect(() => realtimeCommand({ ...command, name: `` })).toThrow()
	const handler = realtimeCommandHandler(command, {
		authorize() {
			throw new Error(`authorization unavailable`)
		},
		execute: () => 1,
	})
	expect(() =>
		createRealtimeCommandServer({ handlers: [handler, handler] }),
	).toThrow(/Duplicate/)
	expect(() =>
		createRealtimeCommandServer({ handlers: [], maxPending: 0 }),
	).toThrow(/limits/)
	const server = createRealtimeCommandServer({ handlers: [handler] })
	expect(await server.handle(context, request)).toMatchObject({
		rejection: { code: `failed` },
	})
	server.dispose()
	expect(await server.handle(context, request)).toMatchObject({
		rejection: { code: `disposed` },
	})
	expect(() =>
		createRealtimeCommandClient({
			session: ``,
			request: () => Promise.resolve(null),
		}),
	).toThrow()
})

test(`preserves queue capacity and ignores replies after disposal`, async () => {
	const response = Promise.withResolvers<unknown>()
	const send = vi.fn(() => response.promise)
	const client = createRealtimeCommandClient({
		session: context.session,
		maxPending: 1,
		request: send,
	})
	expect(await client.submit(command, 1, ``).settled).toMatchObject({
		rejection: { code: `invalid` },
	})
	const waiting = client.submit(command, 1, `one`)
	expect(await client.submit(command, 1, `two`).settled).toMatchObject({
		rejection: { code: `capacity` },
	})
	client.dispose()
	response.resolve({ ...request, status: `accepted`, value: 1 })
	expect(await waiting.settled).toMatchObject({
		status: `interrupted`,
		reason: `disposed`,
	})
	expect(await client.submit(command, 1, `three`).settled).toMatchObject({
		reason: `disposed`,
	})
	expect(send).toHaveBeenCalledTimes(1)
})

test.each([
	undefined,
	{ status: `accepted` },
	{ status: `accepted`, value: false },
	{ status: `mistake` },
	{ status: `rejected`, rejection: { code: `unknown` }, retryable: true },
])(`interrupts malformed command replies`, async (fields) => {
	const client = createRealtimeCommandClient({
		session: context.session,
		request: () => Promise.resolve(fields && { ...request, ...fields }),
	})
	expect(
		await client.submit(command, 1, request.requestId).settled,
	).toMatchObject({ status: `interrupted`, reason: `invalid-response` })
})

test(`retiring an authenticated session fences pending authorization and replies`, async () => {
	const auth = Promise.withResolvers<boolean>()
	const retired = new AbortController()
	const execute = vi.fn(() => 5)
	const server = createRealtimeCommandServer({
		handlers: [
			realtimeCommandHandler(command, {
				authorize: () => auth.promise,
				execute,
			}),
		],
	})
	const result = server.handle({ ...context, signal: retired.signal }, request)
	retired.abort()
	auth.resolve(true)
	expect(await result).toMatchObject({ rejection: { code: `unauthorized` } })
	expect(execute).not.toHaveBeenCalled()
})

test(`a retired command cannot disclose a pending effect result or deduplicated response`, async () => {
	const completed = Promise.withResolvers<number>()
	const executing = Promise.withResolvers<void>()
	const execute = vi.fn(() => {
		executing.resolve()
		return completed.promise
	})
	const server = createRealtimeCommandServer({
		handlers: [
			realtimeCommandHandler(command, { authorize: () => true, execute }),
		],
	})
	const lease = new AbortController()
	const auth = { ...context, signal: lease.signal }
	const original = server.handle(auth, request)
	await executing.promise
	const replay = server.handle(auth, request)
	await Promise.resolve()
	await Promise.resolve()
	lease.abort()
	completed.resolve(42)
	for (const result of await Promise.all([
		original,
		replay,
		server.handle(auth, request),
	])) {
		expect(result).toMatchObject({
			status: `rejected`,
			rejection: { code: `unauthorized` },
		})
		expect(result).not.toHaveProperty(`value`)
	}
	expect(execute).toHaveBeenCalledOnce()
	server.dispose()
})

test(`compares validated command parameters and protects remaining capacity for other actors`, async () => {
	const definition = realtimeCommand({
		name: `pair`,
		parameters: z.object({ first: z.number(), second: z.number() }),
		result: z.number(),
	})
	const execute = vi.fn(() => 3)
	const server = createRealtimeCommandServer({
		maxRequests: 2,
		handlers: [
			realtimeCommandHandler(definition, { authorize: () => true, execute }),
		],
	})
	const input = {
		...request,
		resource: definition.name,
		parameters: { first: 1, second: 2 },
	}
	const result = await server.handle(context, input)
	expect(
		await server.handle(context, {
			...input,
			ignored: true,
			parameters: { second: 2, ignored: `ignored`, first: 1 },
		}),
	).toEqual(result)
	expect(execute).toHaveBeenCalledTimes(1)
	expect(
		await server.handle(context, { ...input, requestId: `two` }),
	).toMatchObject({
		rejection: { code: `capacity` },
	})
	expect(await server.handle({ ...context, actor: `bob` }, input)).toMatchObject(
		{
			status: `accepted`,
		},
	)
})

test(`distinguishes pre-execution errors and exposes only immutable rejection fields`, async () => {
	const execute = vi.fn(() => 3)
	const server = createRealtimeCommandServer({
		handlers: [
			realtimeCommandHandler(command, {
				authorize: () => {
					throw new Error(`lookup failed`)
				},
				execute,
			}),
		],
	})
	expect(await server.handle(context, request)).toMatchObject({
		status: `rejected`,
		retryable: true,
	})
	expect(execute).not.toHaveBeenCalled()
	const client = createRealtimeCommandClient({
		session: context.session,
		request: (identity) =>
			Promise.resolve({
				...identity,
				value: `extra`,
				status: `rejected`,
				retryable: false,
				rejection: { code: `failed`, reason: `failed`, extra: `extra` },
			}),
	})
	const receipt = await client.submit(command, 2, `one`).settled
	expect(receipt).toEqual({
		status: `rejected`,
		retryable: false,
		rejection: { code: `failed`, reason: `failed` },
		resource: request.resource,
		session: request.session,
		requestId: request.requestId,
	})
	if (receipt.status === `rejected`)
		expect(Object.isFrozen(receipt.rejection)).toBe(true)
	const disconnected = createRealtimeCommandClient({
		session: context.session,
		request: () => Promise.reject(new Error(`closed`)),
	})
	expect(await disconnected.submit(command, 2, `one`).settled).toMatchObject({
		status: `interrupted`,
		reason: `transport-failed`,
	})
})
