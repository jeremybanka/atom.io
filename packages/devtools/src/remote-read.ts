import type { RemoteStoreSnapshot } from "./remote-protocol.ts"
import { REMOTE_PROTOCOL_VERSION } from "./remote-protocol.ts"
import { targetConnector } from "./remote-target.ts"
import { decodeStandaloneFrame } from "./standalone-wire.ts"

/**
 * Read the target's opening store frame, then disconnect. Sends no commands, so
 * the target evaluates nothing and its state stays as it was.
 */
export function readRemoteStore(
	address: string,
	token: string | undefined,
	timeout = 10_000,
): Promise<RemoteStoreSnapshot> {
	const socket = targetConnector(address, token)()
	return new Promise((resolve, reject) => {
		const fail = (message: string, cause?: unknown) => {
			clearTimeout(timer)
			socket.terminate()
			reject(new Error(message, { cause }))
		}
		const timer = setTimeout(() => {
			fail(`Timed out waiting for the Devtools target's store`)
		}, timeout)
		socket.on(`error`, (error) => {
			fail(`Could not connect to the Devtools target: ` + String(error), error)
		})
		socket.once(`close`, () => {
			fail(`The Devtools target closed the connection before sending its store`)
		})
		socket.once(`message`, (data, binary) => {
			try {
				if (binary) throw new Error(`Expected a text frame`)
				const frame = decodeStandaloneFrame((data as Buffer).toString())
				if (frame.type !== `store` || frame.version !== REMOTE_PROTOCOL_VERSION)
					throw new Error(`Expected a version 1 store frame`)
				clearTimeout(timer)
				socket.terminate()
				resolve(frame.snapshot)
			} catch (error) {
				fail(
					`The Devtools target sent a store this CLI cannot read. Update both to the same version.`,
					error,
				)
			}
		})
	})
}
