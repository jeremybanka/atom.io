import { useValue } from "@atom.io/react"

import { countAtom } from "./declare-an-atom.ts"

export default function Counter(): React.JSX.Element {
	const count = useValue(countAtom)
	return <>{count}</>
}
