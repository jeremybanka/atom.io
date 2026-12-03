import { onCleanup, onMount } from "@atom.io/spa"
import { afterEach, expect, it, vi } from "vitest"

import { stage } from "../src/storybook.ts"

function canvas() {
	const canvasElement = document.createElement(`section`)
	document.body.append(canvasElement)
	return { canvasElement, abortSignal: new AbortController().signal }
}

afterEach(() => {
	document.body.replaceChildren()
})

it(`keeps the story mounted when an HTML decorator rewraps it during an args update`, async () => {
	const mounted = vi.fn()
	const disposed = vi.fn()
	const renderStory = stage(function Panel(props: {
		label: string
		detail?: string
	}) {
		onMount(mounted)
		onCleanup(disposed)
		return (
			<label>
				{props.label}
				<input defaultValue="Initial" />
				{props.detail && <span>{props.detail}</span>}
			</label>
		)
	})
	const first = canvas()
	const second = canvas()
	const host = renderStory({ label: `First`, detail: `Optional` }, first)
	expect(mounted).not.toHaveBeenCalled()
	const wrapper = document.createElement(`div`)
	wrapper.append(host)
	first.canvasElement.append(wrapper)
	second.canvasElement.append(renderStory({ label: `Second` }, second))
	const input = host.querySelector(`input`)!
	input.value = `User input`

	const updatedHost = renderStory({ label: `Updated` }, first)
	expect(updatedHost).toBe(host)
	const updatedWrapper = document.createElement(`div`)
	updatedWrapper.append(updatedHost)
	first.canvasElement.replaceChildren(updatedWrapper)
	await Promise.resolve()
	expect(host.textContent).toBe(`Updated`)
	expect(host.querySelector(`input`)).toBe(input)
	expect(input.value).toBe(`User input`)
	expect(second.canvasElement.textContent).toBe(`Second`)
	expect(mounted).toHaveBeenCalledTimes(2)
	expect(disposed).not.toHaveBeenCalled()
})

it(`disposes a detached story and creates fresh root options on Storybook remount`, async () => {
	const disposed = vi.fn()
	const options = vi.fn(() => ({ idPrefix: `story` }))
	const renderStory = stage(function Label(props: { label: string }) {
		onCleanup(disposed)
		return <p>{props.label}</p>
	}, options)
	const context = canvas()
	const host = renderStory({ label: `First` }, context)
	context.canvasElement.append(host)

	const remount = { ...context, abortSignal: new AbortController().signal }
	const replacement = renderStory({ label: `Replacement` }, remount)
	context.canvasElement.replaceChildren(replacement)
	await Promise.resolve()
	expect(disposed).toHaveBeenCalledTimes(1)
	expect(options.mock.calls).toEqual([[context], [remount]])
	expect(host.textContent).toBe(``)
	expect(replacement.textContent).toBe(`Replacement`)

	context.canvasElement.remove()
	await Promise.resolve()
	expect(disposed).toHaveBeenCalledTimes(2)
	expect(replacement.textContent).toBe(``)
})
