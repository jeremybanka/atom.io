import type { Socket } from "@atom.io/realtime"
import { createRigidStateClient } from "@atom.io/realtime/client"
import { createRigidStateServer } from "@atom.io/realtime/server"
import type { MutableAtomFamilyToken, Silo } from "atom.io"
import { getJsonTokenFromStore } from "atom.io/internal"
import type { UList } from "atom.io/transceivers/u-list"
import { z } from "zod"

declare const authority: Silo
declare const projection: Silo
declare const serverLists: MutableAtomFamilyToken<UList<number>, string>
declare const clientLists: MutableAtomFamilyToken<UList<number>, string>
declare const allowedUsers: Set<string>
declare const socket: Socket
declare const serverSocket: Socket
declare const userId: string

// Select the member on the server from the host's registry of published resources.
const key = `featured`
const schema = z.array(z.number())
export const server = createRigidStateServer({
	store: authority.store,
	token: getJsonTokenFromStore(
		authority.store,
		authority.findState(serverLists, key),
	),
	schema,
	authorize: (user: string) => allowedUsers.has(user),
})
server.connect(serverSocket, userId)
export const client = createRigidStateClient({
	store: projection.store,
	token: getJsonTokenFromStore(
		projection.store,
		projection.findState(clientLists, key),
	),
	schema,
	socket,
	writable: true,
})
// Call server.revalidate() whenever allowedUsers changes.
