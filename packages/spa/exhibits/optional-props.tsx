import type { ForwardableProps, SpaElement } from "@atom.io/spa"

function Button(
	props: ForwardableProps<{ label: string; disabled?: boolean }>,
): SpaElement {
	return <button disabled={props.disabled}>{props.label}</button>
}

export function SubmitButton(props: { busy?: boolean }): SpaElement {
	return <Button label="Submit" disabled={props.busy} />
}
