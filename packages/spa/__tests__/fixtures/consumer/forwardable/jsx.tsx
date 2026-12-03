import type { SpaElement } from "@atom.io/spa"

type Details = { title: string }
type RowProps =
	| ({ kind: `action` } & { details?: Details | null })
	| { kind: `link`; href: string; details: Details }

function Row(props: RowProps): SpaElement {
	return <span>{props.details?.title}</span>
}

function Picker<Value extends string>(props: {
	value: Value
	onPick?: (value: Value) => void
}): SpaElement {
	return <button onClick={() => props.onPick?.(props.value)} />
}

export function forwardWithProjectOptIn(props: {
	details?: Details | null
	onPick?: (value: `first`) => void
}): SpaElement[] {
	const details = { details: props.details }
	return [
		<Row kind="action" {...details} />,
		<Row kind="action" details={null} />,
		<Picker value="first" onPick={props.onPick} />,
		// @ts-expect-error Required props still need a value.
		<Row kind="link" href="/" details={undefined} />,
		// @ts-expect-error Required props still need to be supplied.
		<Row kind="link" details={{ title: `Link` }} />,
		// @ts-expect-error Props from the other union member stay excluded.
		<Row kind="action" href="/" />,
		// @ts-expect-error Optional nested props retain their value type.
		<Row kind="action" details={{ title: false }} />,
		// @ts-expect-error The callback must accept the inferred value.
		<Picker value="second" onPick={props.onPick} />,
	]
}
