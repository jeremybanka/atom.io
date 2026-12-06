import {
	acquireProjectionNode,
	frameSteps,
	motionValue,
	visualElementStore,
} from "motion"
import { expect, it, vi } from "vitest"

import { motionCapability } from "../src/motion.ts"

const flush = async () => {
	await new Promise((resolve) => setTimeout(resolve, 50))
}
it(`unregisters shared Motion values without removing another owner's values`, async () => {
	const element = document.createElement(`div`)
	element.style.cssText = `transform:rotate(5deg);opacity:.6`
	element.setAttribute(`data-layout`, `true`)
	document.body.append(element)
	const cap = motionCapability({ reducedMotion: `always` })
	const binding = cap.attach({ kind: `dom`, node: element })
	binding.update({ initial: false, animate: { x: 50, opacity: 0.2 } })
	const [node, detach] = acquireProjectionNode(element)
	const visual = node.options.visualElement!
	try {
		await flush()
		visual.render()
		expect(visual.values.has(`x`)).toBe(true)
		expect(element.style.opacity).toBe(`0.2`)
		binding.dispose()
		expect(binding.exit?.({ exit: { x: 100 } })).toBeUndefined()
		binding.resume?.()
		visual.render()
		expect(visual.values.has(`x`)).toBe(false)
		expect(visual.latestValues[`x`]).toBeUndefined()
		expect(visual.latestValues[`opacity`]).toBeUndefined()
		expect(Number(element.style.opacity)).toBe(0.6)
		const next = cap.attach({ kind: `dom`, node: element })
		next.update({ initial: false, animate: { x: 20 } })
		expect(visual.latestValues[`x`]).toBe(20)
		const borrowed = motionValue(30)
		visual.addValue(`x`, borrowed)
		next.dispose()
		expect(visual.values.get(`x`)).toBe(borrowed)
		visual.removeValue(`x`)
		borrowed.destroy()
	} finally {
		binding.dispose()
		detach()
		visualElementStore.delete(element)
		element.remove()
	}
})
function scene(
	read: (key: string) => unknown = (key) => (key === `position` ? [0, 0, 0] : 0),
) {
	const values: Record<string, unknown> = {}
	const listeners = new Map<string, () => void>()
	const all: (() => void)[] = []
	const binding = motionCapability({ reducedMotion: `always` }).attach({
		kind: `three`,
		node: {},
		read,
		write(key, value) {
			values[key] = value
		},
		listen(type, run) {
			listeners.set(type, run)
			all.push(run)
			return () => {
				listeners.delete(type)
			}
		},
	})
	return { binding, values, listeners, all }
}
it(`composes scene gesture targets, retargets tuples, and restores base values`, () => {
	const f = scene()
	f.binding.update({
		initial: { position: [-1, 0, 0] },
		animate: { position: [1, 2, 3], x: 1 },
		whileHover: { x: 2 },
		whileTap: { x: 3 },
	})
	expect(f.values[`position`]).toEqual([1, 2, 3])
	f.listeners.get(`pointerenter`)!()
	expect(f.values[`x`]).toBe(2)
	f.listeners.get(`pointerdown`)!()
	expect(f.values[`x`]).toBe(3)
	f.listeners.get(`pointerup`)!()
	expect(f.values[`x`]).toBe(2)
	f.listeners.get(`pointercancel`)!()
	expect(f.values[`x`]).toBe(2)
	f.listeners.get(`pointerleave`)!()
	expect(f.values[`x`]).toBe(1)
	f.binding.update({ animate: { position: [1, 2, 3] }, whileTap: { x: 4 } })
	f.listeners.get(`pointerdown`)!()
	expect(f.values[`x`]).toBe(4)
	f.binding.update({})
	expect(f.values[`position`]).toEqual([0, 0, 0])
	expect(f.values[`x`]).toBe(0)
	f.binding.dispose()
	f.binding.dispose()
	for (const run of f.all) run()
	f.binding.update({ whileHover: { x: 2 } })
	expect(f.listeners.size).toBe(0)
})
it(`supports initial:false and scalar scale with tuple-valued native transforms`, () => {
	const f = scene(() => [1, 1, 1])
	f.binding.update({ initial: false, animate: { scale: 2 } })
	expect(f.values[`scale`]).toBe(2)
	f.binding.update({ animate: { scale: 3 } })
	expect(f.values[`scale`]).toBe(3)
	f.binding.dispose()
	expect(f.values[`scale`]).toEqual([1, 1, 1])
})
it(`uses native rest values for inactive scalar gestures with initial:false`, () => {
	const f = scene((key) => (key === `scale` || key === `opacity` ? 1 : 0))
	const props = {
		initial: false,
		animate: { x: 100 },
		whileHover: { scale: 1.1 },
		whileTap: { opacity: 0.8 },
	}
	try {
		f.binding.update(props)
		expect(f.values).toMatchObject({ x: 100, scale: 1, opacity: 1 })
		f.listeners.get(`pointerenter`)!()
		expect(f.values[`scale`]).toBe(1.1)
		f.listeners.get(`pointerdown`)!()
		expect(f.values[`opacity`]).toBe(0.8)
		f.listeners.get(`pointerup`)!()
		expect(f.values[`opacity`]).toBe(1)
		f.listeners.get(`pointerleave`)!()
		expect(f.values[`scale`]).toBe(1)
		f.binding.update({ ...props, animate: { x: 200 } })
		expect(f.values).toMatchObject({ x: 200, scale: 1, opacity: 1 })
	} finally {
		f.binding.dispose()
	}
})
it(`keeps tuple gestures numeric and restores them with initial:false`, () => {
	const f = scene()
	try {
		f.binding.update({
			initial: false,
			animate: { x: 100 },
			whileHover: { position: [1, 2, 3] },
		})
		expect(f.values[`position`]).toEqual([0, 0, 0])
		f.listeners.get(`pointerenter`)!()
		expect(f.values[`position`]).toEqual([1, 2, 3])
		f.listeners.get(`pointerleave`)!()
		expect(f.values[`position`]).toEqual([0, 0, 0])
	} finally {
		f.binding.dispose()
	}
})
it(`uses sensible defaults for absent scene properties and validates changing target dimensions`, () => {
	const f = scene(() => undefined)
	f.binding.update({
		initial: false,
		animate: { x: 2, opacity: 0.2, scale: 2, color: `red` },
	})
	f.binding.dispose()
	expect(f.values).toEqual({ x: 0, opacity: 1, scale: 1, color: `red` })
	for (const read of [() => 0, () => [0, 0]]) {
		const g = scene(read)
		expect(() => {
			g.binding.update({ animate: { position: [1, 2, 3] } })
		}).toThrow(`matching numeric tuples`)
		g.binding.dispose()
	}
	const g = scene()
	g.binding.update({ animate: { position: [1, 2, 3] } })
	expect(() => {
		g.binding.update({ animate: { position: [1, 2] } })
	}).toThrow(`cannot change the shape`)
	g.binding.dispose()
	const h = scene()
	h.binding.update({ animate: { position: [1, 2, 3] } })
	expect(() => {
		h.binding.update({ whileHover: { position: [1, 2] } })
	}).toThrow(`cannot change the shape`)
	h.binding.dispose()
	const missing = motionCapability().attach({
		kind: `scene`,
		node: {},
		read: () => 0,
		write() {},
	})
	expect(() => {
		missing.update({ whileTap: { x: 1 } })
	}).toThrow(`event adapter`)
	missing.dispose()
	expect(() =>
		motionCapability().attach({ kind: `scene`, node: {}, read: () => 0 }),
	).toThrow(`does not support motion`)
})
it(`animates DOM styles and transforms, restores inline priorities, and cleans up gestures`, async () => {
	const element = document.createElement(`custom-panel`)
	element.style.setProperty(`background-color`, `red`, `important`)
	element.style.width = `20px`
	document.body.append(element)
	const binding = motionCapability({ reducedMotion: `always` }).attach({
		kind: `dom`,
		node: element,
	})
	const props = {
		initial: { opacity: 0, x: -10 },
		animate: { opacity: 1, x: 100, backgroundColor: `blue`, width: 30 },
		whileHover: { scale: 1.1 },
		whileTap: { scale: 0.9 },
	}
	try {
		binding.update(props)
		await flush()
		expect(element.style.transform).toContain(`100px`)
		expect(element.style.opacity).toBe(`1`)
		expect(element.style.width).toBe(`30px`)
		element.dispatchEvent(
			new PointerEvent(`pointerenter`, {
				pointerType: `mouse`,
				isPrimary: true,
			}),
		)
		await flush()
		expect(element.style.transform).toContain(`1.1`)
		element.dispatchEvent(
			new PointerEvent(`pointerdown`, {
				pointerType: `mouse`,
				isPrimary: true,
				button: 0,
			}),
		)
		await flush()
		expect(element.style.transform).toContain(`0.9`)
		window.dispatchEvent(
			new PointerEvent(`pointerup`, {
				pointerType: `mouse`,
				isPrimary: true,
				button: 0,
			}),
		)
		await flush()
		element.dispatchEvent(
			new PointerEvent(`pointerleave`, {
				pointerType: `mouse`,
				isPrimary: true,
			}),
		)
		await flush()
		binding.update({ animate: { x: 50, y: 20 }, whileHover: { scale: 1.2 } })
		await flush()
		expect(element.style.transform).toContain(`50px`)
		binding.update({ animate: { x: 50, y: 20 } })
		await flush()
		binding.dispose()
		binding.dispose()
		expect(element.style.getPropertyValue(`background-color`)).toBe(`red`)
		expect(element.style.getPropertyPriority(`background-color`)).toBe(
			`important`,
		)
		expect(element.style.transform).toBe(``)
		expect(element.style.width).toBe(`20px`)
	} finally {
		binding.dispose()
		element.remove()
	}
})
it(`rejects invalid DOM keyframes and preserves numeric/string default style values`, () => {
	const element = document.createElement(`div`)
	const binding = motionCapability({ reducedMotion: `always` }).attach({
		kind: `dom`,
		node: element,
	})
	expect(() => {
		binding.update({ initial: false, animate: { x: [1, false] } })
	}).toThrow(`keyframes require at least two scalar`)
	binding.dispose()
	const f = scene(() => ``)
	f.binding.update({ animate: { color: `red` } })
	expect(f.values[`color`]).toBe(`red`)
	f.binding.dispose()
})
it(`runs real tweens without reduced motion and schedules renderer drawing on Motion's clock`, async () => {
	const values = { x: 0 }
	const binding = motionCapability({ reducedMotion: `never` }).attach({
		kind: `scene`,
		node: values,
		read: () => values.x,
		write(_, value) {
			values.x = value as number
		},
	})
	const draw = vi.fn()
	const stop = motionCapability().scheduleFrame!(draw)
	try {
		binding.update({
			animate: { x: 10 },
			transition: { type: `tween`, duration: 0.01 },
		})
		await flush()
		await flush()
		expect(values.x).toBeCloseTo(10)
		expect(draw).toHaveBeenCalled()
		binding.update({ animate: { x: 20 } })
		await flush()
	} finally {
		stop()
		binding.dispose()
	}
})

it(`advances the scene clock after rendering, without advancing during projection flushes`, () => {
	const draw = vi.fn()
	const stop = motionCapability().scheduleFrame!(draw)
	const data = { delta: 16, timestamp: performance.now(), isProcessing: true }
	const project = () => {
		// Projection supplies fresh timestamps while synchronously flushing these steps.
		data.timestamp += 0.1
		frameSteps.update.process(data)
		frameSteps.preRender.process(data)
		frameSteps.render.process(data)
	}
	try {
		project()
		project()
		expect(draw).not.toHaveBeenCalled()
		frameSteps.postRender.process(data)
		expect(draw).toHaveBeenCalledExactlyOnceWith(data.timestamp)
		project()
		project()
		expect(draw).toHaveBeenCalledTimes(1)
		data.timestamp += 16
		frameSteps.postRender.process(data)
		expect(draw).toHaveBeenLastCalledWith(data.timestamp)
		expect(draw).toHaveBeenCalledTimes(2)
		stop()
		project()
		frameSteps.postRender.process(data)
		expect(draw).toHaveBeenCalledTimes(2)
	} finally {
		stop()
	}
})

it(`handles initial tuple-to-scalar values, missing targets, and malformed native base dimensions`, () => {
	const f = scene(() => 0)
	f.binding.update({
		initial: { x: [5, 6, 7] },
		animate: { x: 10, ignored: undefined },
	})
	expect(f.values[`x`]).toBe(10)
	f.binding.dispose()
	const g = scene(() => [0, 0])
	g.binding.update({
		initial: { position: [0, 0, 0] },
		animate: { position: [1, 2, 3] },
	})
	expect(() => {
		g.binding.update({})
	}).toThrow(`cannot change the shape`)
	g.binding.dispose()
})
it(`reacts to media changes for tuple animations and ignores non-reduced preferences`, () => {
	let changed = () => {}
	const preference = {
		matches: false,
		addEventListener(_event: string, run: () => void) {
			changed = run
		},
		removeEventListener() {},
	}
	vi.stubGlobal(`matchMedia`, () => preference)
	const values = { position: [0, 0, 0] }
	const binding = motionCapability().attach({
		kind: `three`,
		node: values,
		read: () => values.position,
		write(_, value) {
			values.position = value as number[]
		},
	})
	try {
		binding.update({ animate: { position: [1, 2, 3] } })
		changed()
		preference.matches = true
		changed()
		expect(values.position).toEqual([1, 2, 3])
	} finally {
		binding.dispose()
		vi.unstubAllGlobals()
	}
})
