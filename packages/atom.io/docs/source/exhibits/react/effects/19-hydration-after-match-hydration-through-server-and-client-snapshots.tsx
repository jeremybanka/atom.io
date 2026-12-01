import { useValue } from "@atom.io/react"
import { atom } from "atom.io"
import type { ReactNode } from "react"
import { useSyncExternalStore } from "react"

const displayNameAtom = atom<string>({
	key: `displayName`,
	default: () =>
		typeof window === `undefined`
			? `guest`
			: (localStorage.getItem(`displayName`) ?? `guest`),
})
const subscribe = () => () => {}
const clientSnapshot = () => true
const serverSnapshot = () => false
function ClientGreeting() {
	const name = useValue(displayNameAtom)
	return <output>Welcome, {name}</output>
}
export default function Greeting(): ReactNode {
	const hydrated = useSyncExternalStore(
		subscribe,
		clientSnapshot,
		serverSnapshot,
	)
	return hydrated ? <ClientGreeting /> : <output>Welcome</output>
}
