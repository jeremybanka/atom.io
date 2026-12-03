import type { ForwardableProps } from "@atom.io/spa"

function Button(props: ForwardableProps<{ label: string; disabled?: boolean }>) {
	return <button disabled={props.disabled}>{props.label}</button>
}

export function SubmitButton(props: { busy?: boolean }) {
	return <Button label="Submit" disabled={props.busy} />
}
