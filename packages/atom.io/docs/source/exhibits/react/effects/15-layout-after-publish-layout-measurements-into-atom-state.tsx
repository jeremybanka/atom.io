import { useSetter, useValue } from "@atom.io/react"
import { atomFamily } from "atom.io"
import type { ReactNode } from "react"
import { useLayoutEffect, useRef } from "react"

const heightAtoms = atomFamily<number, string>({
	key: `height`,
	default: 0,
})
export function Tooltip({
	viewId,
	text,
}: {
	viewId: string
	text: string
}): ReactNode {
	const node = useRef<HTMLDivElement>(null)
	const height = useValue(heightAtoms, viewId)
	const setHeight = useSetter(heightAtoms, viewId)
	useLayoutEffect(() => {
		setHeight(node.current?.getBoundingClientRect().height ?? 0)
	}, [text, setHeight])
	return (
		<div ref={node} style={{ position: `absolute`, top: -height }}>
			{text}
		</div>
	)
}
