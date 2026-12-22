import {
	onCleanup,
	onMount,
	useGetter,
	useSetter,
	type SpaElement,
} from "@atom.io/spa"

import { connectionAtom, createRoom, room, start, steer } from "./client.ts"
import { courseFor } from "./course.ts"
import {
	hudHit,
	hudLayout,
	type HudButton,
	type HudLayout,
	type Insets,
} from "./hud.ts"
import { DRIFT_READY, GRID, standings } from "./race.ts"
import { RaceScene } from "./scene.tsx"
import {
	kartColorSelectors,
	lobbyAtom,
	raceAtom,
	viewportAtom,
} from "./state.ts"

const ORDINALS = ["1st", "2nd", "3rd", "4th"]
const STEER_KEYS = { ArrowLeft: -1, KeyA: -1, ArrowRight: 1, KeyD: 1 }
const DRIFT_KEYS = new Set(["Space", "ShiftLeft", "ShiftRight"])

export function RaceView(): SpaElement {
	const race = useGetter(raceAtom)
	const lobby = useGetter(lobbyAtom)
	const player = useGetter(connectionAtom)
	const size = useGetter(viewportAtom)
	const resize = useSetter(viewportAtom)
	const colors = Array.from({ length: GRID }, (_, id) =>
		useGetter(kartColorSelectors, id),
	)
	const driver = () => race().drivers.find(({ id }) => id === player().id)
	const humans = () => lobby().seats.filter((seat) => seat.online).length
	const canStart = () =>
		player().status === "Connected" && lobby().host === player().id
	const driving = () => race().phase === "countdown" || race().phase === "racing"
	const bots = () =>
		race().phase === "lobby"
			? Array.from({ length: GRID }, (_, id) => id).filter(
					(id) => !lobby().seats.some((seat) => seat.id === id && seat.online),
				)
			: race()
					.drivers.filter((entry) => entry.bot)
					.map(({ id }) => id)

	// Pointer and keyboard state for the HUD, which redraws every frame.
	const ui = {
		hovered: null as HudButton | null,
		focused: null as HudButton | null,
		pressed: null as HudButton | null,
		toast: "",
		toastUntil: 0,
		insets: { top: 0, right: 0, bottom: 0, left: 0 } as Insets,
	}
	const layout = (): HudLayout =>
		hudLayout({
			...size(),
			phase: race().phase,
			canStart: canStart(),
			fullscreen: document.fullscreenEnabled,
			insets: ui.insets,
		})
	const notify = (message: string) => {
		ui.toast = message
		ui.toastUntil = performance.now() + 2400
	}
	const activate = (button: HudButton) => {
		if (!layout().buttons[button]) return
		if (button === "start") start()
		else if (button === "newRoom") void createRoom()
		else if (button === "invite")
			navigator.clipboard.writeText(location.href).then(
				() => notify("Invite link copied"),
				() => notify(location.href),
			)
		else if (button === "fullscreen") {
			if (document.fullscreenElement) void document.exitFullscreen()
			else
				document.documentElement
					.requestFullscreen()
					.catch(() => notify("Fullscreen is unavailable"))
		}
	}

	let host: HTMLElement
	let grab: { id: number; x: number; drift: boolean } | undefined
	let press: number | undefined
	const keys = new Set<string>()
	const point = (event: PointerEvent) => {
		const rect = host.getBoundingClientRect()
		return hudHit(layout(), event.clientX - rect.left, event.clientY - rect.top)
	}
	const release = () => {
		grab = undefined
		steer(0, false)
	}
	const steerFromKeys = () => {
		if (grab) return
		let direction = 0
		for (const key of keys)
			direction += STEER_KEYS[key as keyof typeof STEER_KEYS] ?? 0
		steer(
			direction * 0.85,
			[...keys].some((key) => DRIFT_KEYS.has(key)),
		)
	}
	const onKeyDown = (event: KeyboardEvent) => {
		if (event.metaKey || event.ctrlKey || event.altKey) return
		const steering = event.code in STEER_KEYS || DRIFT_KEYS.has(event.code)
		if (driving() && steering) {
			event.preventDefault()
			keys.add(event.code)
			steerFromKeys()
		} else if (event.code === "Tab") {
			// Cycle through the buttons drawn in the scene, then back to none.
			event.preventDefault()
			const buttons = Object.keys(layout().buttons).filter(
				(name) => name !== "drift",
			) as HudButton[]
			const index = ui.focused ? buttons.indexOf(ui.focused) : buttons.length
			const step = event.shiftKey ? buttons.length : 1
			ui.focused = buttons[(index + step) % (buttons.length + 1)] ?? null
		} else if (event.code === "Enter" || event.code === "Space") {
			event.preventDefault()
			if (ui.focused) activate(ui.focused)
			else if (event.code === "Enter") activate("start")
		} else if (event.code === "KeyF") activate("fullscreen")
	}
	const onKeyUp = (event: KeyboardEvent) => {
		if (keys.delete(event.code)) steerFromKeys()
	}
	const onBlur = () => {
		keys.clear()
		release()
	}
	onMount(() => {
		const observer = new ResizeObserver(() => {
			const rect = host.getBoundingClientRect()
			const style = getComputedStyle(host)
			// The host's padding holds the safe-area insets of notched screens.
			ui.insets = {
				top: parseFloat(style.paddingTop),
				right: parseFloat(style.paddingRight),
				bottom: parseFloat(style.paddingBottom),
				left: parseFloat(style.paddingLeft),
			}
			if (rect.width && rect.height)
				resize({
					width: Math.round(rect.width),
					height: Math.round(rect.height),
				})
		})
		observer.observe(host)
		window.addEventListener("keydown", onKeyDown)
		window.addEventListener("keyup", onKeyUp)
		window.addEventListener("blur", onBlur)
		onCleanup(() => {
			observer.disconnect()
			window.removeEventListener("keydown", onKeyDown)
			window.removeEventListener("keyup", onKeyUp)
			window.removeEventListener("blur", onBlur)
		})
	})
	onCleanup(release)

	const announcement = () => {
		const place = standings(race()).findIndex(({ id }) => id === player().id)
		switch (race().phase) {
			case "lobby":
				return `${player().status}. ${humans()} of ${GRID} drivers. ${canStart() ? "Press Enter to start." : "Waiting for the host."}`
			case "countdown":
				return "Get ready."
			case "racing": {
				if (driver()?.fall)
					return "Off the edge. A balloon is bringing you back."
				const { length } = courseFor(race().seed)
				const lap = Math.floor((driver()?.distance ?? 0) / length) + 1
				return `Lap ${Math.min(race().laps, Math.max(1, lap))} of ${race().laps}. ${ORDINALS[place] ?? ""} place.`
			}
			case "finished":
				return `Race complete. You finished ${ORDINALS[place] ?? "the race"}.`
		}
	}
	const drift = () => {
		const own = driver()
		if (own?.drifting) return own.charge >= DRIFT_READY ? "ready" : "active"
		return own?.boost ? "boost" : "idle"
	}

	return (
		<main
			class="game"
			aria-label="Switchback race"
			ref={(element) => {
				if (element) host = element
			}}
			data-phase={race().phase}
			data-round={race().round}
			data-tick={race().tick}
			data-own-lane={driver()?.lane ?? 0}
			data-status={player().status}
			data-drivers={humans()}
			data-drift={drift()}
			data-recovering={driver()?.fall ? "true" : "false"}
			data-bots={bots().join(",")}
			data-order={standings(race())
				.map(({ id }) => id)
				.join(",")}
			data-colors={colors.map((color) => color()).join(",")}
			onPointerDown={(event) => {
				if (event.button !== 0 || grab || press !== undefined) return
				const hit = point(event)
				if (hit && hit !== "drift") {
					press = event.pointerId
					ui.pressed = hit
				} else if (driving()) {
					grab = { id: event.pointerId, x: event.clientX, drift: !!hit }
					steer(0, grab.drift)
				} else return
				event.currentTarget.setPointerCapture(event.pointerId)
			}}
			onPointerMove={(event) => {
				if (grab?.id === event.pointerId) {
					const distance = event.clientX - grab.x
					const range = Math.min(112, host.clientWidth * 0.22)
					const amount = Math.min(
						1,
						Math.max(0, (Math.abs(distance) - 4) / range),
					)
					if (amount >= 0.74) grab.drift = true
					steer(
						Math.sign(distance) * amount * (0.65 + 0.35 * amount),
						grab.drift,
					)
				} else if (press === undefined && event.pointerType === "mouse") {
					ui.hovered = point(event) ?? null
					host.style.cursor =
						ui.hovered && ui.hovered !== "drift" ? "pointer" : ""
				}
			}}
			onPointerUp={(event) => {
				if (press === event.pointerId) {
					const button = ui.pressed
					press = undefined
					ui.pressed = null
					if (button && point(event) === button) activate(button)
				}
				if (grab?.id === event.pointerId) release()
			}}
			onPointerCancel={(event) => {
				if (press === event.pointerId) {
					press = undefined
					ui.pressed = null
				}
				if (grab?.id === event.pointerId) release()
			}}
			onLostPointerCapture={(event) => {
				if (grab?.id === event.pointerId) release()
			}}
			onPointerLeave={() => {
				ui.hovered = null
			}}
		>
			<RaceScene
				overlay={(hud, camera, own) => {
					if (ui.toast && performance.now() > ui.toastUntil) ui.toast = ""
					hud.update(
						camera,
						layout(),
						{
							race: race(),
							lobby: lobby(),
							player: player(),
							own,
							colors: colors.map((color) => color()),
							room,
							hovered: ui.hovered,
							focused: ui.focused,
							pressed: ui.pressed,
							toast: ui.toast,
							isFullscreen: !!document.fullscreenElement,
						},
						size().width,
						size().height,
					)
				}}
			/>
			<p class="announcer" role="status">
				{announcement()}
			</p>
		</main>
	)
}
