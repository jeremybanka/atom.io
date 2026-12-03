import type { Scope } from "./core.ts"
import { enqueue, isPresent, untrack } from "./core.ts"

type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
const changes = new WeakMap<EventListener, EventListener>()
const requests = new WeakMap<Element, () => void>()
const events = [`input`, `change`, `click`]
const wake = () => {}

/** Keep native input events, using per-edit change semantics for text/range controls. */
export function changeHandler(handler: EventListener): EventListener {
	let wrapped = changes.get(handler)
	if (!wrapped) {
		wrapped = (event) => {
			const target = event.target as Control | null
			const editing =
				target?.localName === `textarea` ||
				(target?.localName === `input` &&
					!/^(checkbox|radio|file)$/.test(target.type))
			if (event.type === (editing ? `input` : `change`))
				handler.call(event.currentTarget, event)
		}
		changes.set(handler, wrapped)
	}
	return wrapped
}

export function controlValue(control: Control, value: string | number): void {
	if (
		control.localName === `input` &&
		control.type === `number` &&
		typeof value === `number` &&
		control.value !== `` &&
		Number(control.value) === value
	)
		return
	if (control.value !== String(value)) control.value = String(value)
	if (control.localName === `select`) {
		const select = control as HTMLSelectElement
		if (select.selectedIndex < 0) {
			const first = [...select.options].find((option) => !option.disabled)
			if (first) first.selected = true
		}
	}
}

function requestRestore(control: Control): void {
	requests.get(control)?.()
	if (control.localName !== `input` || control.type !== `radio`) return
	const input = control as HTMLInputElement
	for (const peer of (
		input.getRootNode() as ParentNode
	).querySelectorAll<HTMLInputElement>(`input`)) {
		if (
			peer !== input &&
			peer.type === `radio` &&
			peer.name === input.name &&
			peer.form === input.form
		)
			requests.get(peer)?.()
	}
}

/** Restore controlled fields after event handlers and all queued option/prop updates. */
export function bindForm(
	control: Control,
	props: Record<string, any>,
	scope: Scope,
): void {
	let active: Event | undefined
	let timer: ReturnType<typeof setTimeout> | undefined
	let edited = false
	const initial = import.meta.env.DEV
		? untrack(() => ({
				value: props[`value`],
				checked: control.localName === `input` ? props[`checked`] : undefined,
			}))
		: undefined
	let valueChanged = false
	let checkedChanged = false
	let warned = false
	const restore = () => {
		if (!isPresent(scope)) return true
		const value = props[`value`]
		const checked = control.localName === `input` ? props[`checked`] : undefined
		if (active?.eventPhase) return value == null && checked == null
		const inputForDiagnostic = control as HTMLInputElement
		const checkEdit = import.meta.env.DEV && edited && !warned
		const beforeValue = checkEdit ? control.value : undefined
		const beforeChecked =
			checkEdit && checked != null ? inputForDiagnostic.checked : undefined
		if (value != null) controlValue(control, value)
		if (checked != null) {
			const input = control as HTMLInputElement
			if (input.checked !== Boolean(checked)) input.checked = Boolean(checked)
		}
		if (initial) {
			valueChanged ||= !Object.is(initial.value, value)
			checkedChanged ||= !Object.is(initial.checked, checked)
			edited = false
			if (
				checkEdit &&
				!control.matches(`:disabled`) &&
				!(`readOnly` in control && control.readOnly)
			) {
				const prop =
					checked != null &&
					!checkedChanged &&
					inputForDiagnostic.checked !== beforeChecked
						? `checked`
						: value != null && !valueChanged && control.value !== beforeValue
							? `value`
							: undefined
				if (prop) {
					warned = true
					const tag =
						control.localName === `input`
							? `input type="${inputForDiagnostic.type}"`
							: control.localName
					const initialProp =
						prop === `checked` ? `defaultChecked` : `defaultValue`
					// eslint-disable-next-line no-console -- Surface a development diagnostic beside the control.
					console.warn(
						`spa: <${tag}> restored an edit and its controlled ${prop} has never changed. Use ${initialProp} for an uncontrolled field, or update ${prop} in response to edits.`,
					)
				}
			}
		}
		return true
	}
	const finish = () => {
		// A radio edit can uncheck a peer without dispatching an event on it.
		if (import.meta.env.DEV) edited = true
		active = undefined
		clearTimeout(timer)
		enqueue(scope, wake)
	}
	const capture = (event: Event) => {
		if (event.type === `click` && !/^(checkbox|radio)$/.test(control.type))
			return
		active = event
		clearTimeout(timer)
		// A stopped native event never reaches the root's bubble listener.
		timer = setTimeout(() => {
			requestRestore(control)
		}, 0)
	}
	const root = scope._root
	if (!root._forms) {
		root._forms = new Set()
		const end = (event: Event) => {
			const target = event.target as Control
			// Checkbox/radio change follows click and input; its handlers must see the edit.
			if (
				event.type === `click` ||
				(event.type === `input` && /^(checkbox|radio)$/.test(target.type))
			)
				return
			requestRestore(target)
		}
		for (const event of events) root._host!.addEventListener(event, end)
		root._cleanups.add(() => {
			for (const event of events) root._host!.removeEventListener(event, end)
		})
	}
	const forms = root._forms
	forms.add(restore)
	requests.set(control, finish)
	for (const event of events) control.addEventListener(event, capture, true)
	scope._cleanups.add(() => {
		clearTimeout(timer)
		forms.delete(restore)
		requests.delete(control)
		for (const event of events) control.removeEventListener(event, capture, true)
	})
}
