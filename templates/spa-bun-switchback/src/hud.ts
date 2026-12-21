import {
	CanvasTexture,
	Group,
	LinearFilter,
	Mesh,
	MeshBasicMaterial,
	PlaneGeometry,
	SRGBColorSpace,
	type PerspectiveCamera,
} from "three"

import { courseFor } from "./course.ts"
import {
	COUNTDOWN,
	DRIFT_FULL,
	DRIFT_READY,
	GRID,
	standings,
	TICK_HZ,
	type Driver,
	type Race,
} from "./race.ts"
import type { Lobby } from "./state.ts"

type Rect = { x: number; y: number; width: number; height: number }
export type Insets = { top: number; right: number; bottom: number; left: number }
export type HudButton = "start" | "invite" | "newRoom" | "fullscreen" | "drift"
export type HudMode = {
	width: number
	height: number
	phase: Race["phase"]
	canStart: boolean
	fullscreen: boolean
	insets?: Insets
}
export type HudLayout = {
	scale: number
	lap: Rect
	standings: Rect
	speed: Rect
	countdown: Rect
	card: Rect
	toast: Rect
	buttons: Partial<Record<HudButton, Rect>>
}

const NO_INSETS: Insets = { top: 0, right: 0, bottom: 0, left: 0 }

// One layout drives drawing, pointer hit tests, and the browser test's clicks.
export function hudLayout(mode: HudMode): HudLayout {
	const { width, height, phase, canStart, fullscreen } = mode
	const insets = mode.insets ?? NO_INSETS
	// Short landscape phones scale by height so the briefing clears the standings.
	const s = Math.min(1, Math.max(0.7, Math.min(width / 440, height / 560)))
	const m = 16 * s
	const top = insets.top + m
	const left = insets.left + m
	const right = width - insets.right - m
	const bottom = height - insets.bottom - m
	const briefing = phase === "lobby" || phase === "finished"
	const driving = phase === "countdown" || phase === "racing"
	const buttons: HudLayout["buttons"] = {}
	const icon = 40 * s
	const standingsWidth = Math.min(236 * s, width * 0.46)
	const standingsRight = fullscreen ? right - icon - 8 * s : right
	const standings = {
		x: standingsRight - standingsWidth,
		y: top,
		width: standingsWidth,
		height: 164 * s,
	}
	const lap = { x: left, y: top, width: 132 * s, height: 62 * s }
	const speed = { x: left, y: bottom - 70 * s, width: 104 * s, height: 70 * s }
	if (driving)
		buttons.drift = {
			x: right - 150 * s,
			y: bottom - 84 * s,
			width: 150 * s,
			height: 84 * s,
		}
	const countdownSize = 240 * s
	const countdown = {
		x: (width - countdownSize) / 2,
		y: (height - countdownSize) / 2,
		width: countdownSize,
		height: countdownSize,
	}
	const cardWidth = Math.min(440 * s, right - left)
	const cardHeight = 214 * s
	const card = {
		x: (width - cardWidth) / 2,
		y: Math.max(
			standings.y + standings.height + m,
			Math.min(height / 2 - cardHeight / 2 + 40 * s, bottom - cardHeight),
		),
		width: cardWidth,
		height: cardHeight,
	}
	if (briefing) {
		const pad = 20 * s
		const inner = card.width - 2 * pad
		if (canStart)
			buttons.start = {
				x: card.x + pad,
				y: card.y + 104 * s,
				width: inner,
				height: 46 * s,
			}
		const half = (inner - 10 * s) / 2
		const row = card.y + 162 * s
		buttons.invite = { x: card.x + pad, y: row, width: half, height: 36 * s }
		buttons.newRoom = {
			x: card.x + pad + half + 10 * s,
			y: row,
			width: half,
			height: 36 * s,
		}
	}
	// Last, so Tab reaches the briefing buttons first.
	if (fullscreen)
		buttons.fullscreen = { x: right - icon, y: top, width: icon, height: icon }
	const toast = {
		x: (width - 280 * s) / 2,
		y: bottom - 40 * s - (driving ? 96 * s : 0),
		width: 280 * s,
		height: 40 * s,
	}
	return { scale: s, lap, standings, speed, countdown, card, toast, buttons }
}

export function hudHit(
	layout: HudLayout,
	x: number,
	y: number,
): HudButton | undefined {
	for (const [name, rect] of Object.entries(layout.buttons)) {
		if (
			x >= rect.x &&
			x <= rect.x + rect.width &&
			y >= rect.y &&
			y <= rect.y + rect.height
		)
			return name as HudButton
	}
	return undefined
}

function formatTime(ticks: number): string {
	const time = ticks / TICK_HZ
	return `${Math.floor(time / 60)}:${(time % 60).toFixed(2).padStart(5, "0")}`
}

export type HudState = {
	race: Race
	lobby: Lobby
	player: { id: number; status: string }
	own: Driver | undefined
	colors: readonly string[]
	room: string
	hovered: HudButton | null
	focused: HudButton | null
	pressed: HudButton | null
	toast: string
	isFullscreen: boolean
}

const INK = "#4b3d63"
const MUTED = "#8678a0"
const ACCENT = "#ef6fa6"
const BLUSH = "#ffc4dc"
const PANEL = "rgba(255, 255, 255, 0.84)"
const HOVER = "rgba(255, 236, 245, 0.95)"
const EDGE = "rgba(205, 184, 230, 0.9)"
const FONT = `Segnavia, system-ui, sans-serif`

// Canvas text does not redraw when a web font arrives, so panels redraw once it loads.
let fontsLoaded = 0
globalThis.document?.fonts
	.load(`400 16px Segnavia`)
	.then(() => {
		fontsLoaded++
	})
	.catch(() => {})

// A faint, fixed speckle gives the panels the same rough grain as the scene.
let speckle: CanvasPattern | null | undefined
function grain(context: CanvasRenderingContext2D): CanvasPattern | null {
	if (speckle !== undefined) return speckle
	const tile = document.createElement("canvas")
	tile.width = tile.height = 96
	const pixels = tile.getContext("2d")!.createImageData(96, 96)
	let seed = 405
	for (let index = 0; index < pixels.data.length; index += 4) {
		seed = (seed * 16_807) % 2_147_483_647
		const dark = seed % 2 === 0
		pixels.data.set(
			[dark ? 75 : 255, dark ? 61 : 255, dark ? 99 : 255, (seed % 26) + 6],
			index,
		)
	}
	tile.getContext("2d")!.putImageData(pixels, 0, 0)
	speckle = context.createPattern(tile, "repeat")
	return speckle
}

type Draw = (
	context: CanvasRenderingContext2D,
	width: number,
	height: number,
) => void

function font(weight: number, size: number): string {
	return `${weight} ${size}px ${FONT}`
}

function frame(
	context: CanvasRenderingContext2D,
	rect: Rect,
	radius: number,
	fill: string,
	stroke = EDGE,
): void {
	context.beginPath()
	context.roundRect(
		rect.x + 0.5,
		rect.y + 0.5,
		rect.width - 1,
		rect.height - 1,
		radius,
	)
	context.fillStyle = fill
	context.fill()
	const pattern = grain(context)
	if (pattern) {
		context.save()
		context.clip()
		context.fillStyle = pattern
		context.fillRect(rect.x, rect.y, rect.width, rect.height)
		context.restore()
	}
	context.strokeStyle = stroke
	context.lineWidth = 1
	context.stroke()
}

function ring(
	context: CanvasRenderingContext2D,
	rect: Rect,
	radius: number,
): void {
	context.beginPath()
	context.roundRect(
		rect.x - 3,
		rect.y - 3,
		rect.width + 6,
		rect.height + 6,
		radius + 3,
	)
	context.strokeStyle = ACCENT
	context.lineWidth = 2
	context.stroke()
}

// A camera-facing quad textured by a 2D canvas, redrawn only when its content changes.
class Panel {
	readonly mesh: Mesh<PlaneGeometry, MeshBasicMaterial>
	private readonly canvas = document.createElement("canvas")
	private readonly texture = new CanvasTexture(this.canvas)
	private key = ""

	constructor() {
		this.texture.colorSpace = SRGBColorSpace
		this.texture.minFilter = LinearFilter
		this.texture.generateMipmaps = false
		this.mesh = new Mesh(
			new PlaneGeometry(1, 1),
			new MeshBasicMaterial({
				map: this.texture,
				transparent: true,
				depthTest: false,
				depthWrite: false,
				fog: false,
				toneMapped: false,
			}),
		)
		this.mesh.renderOrder = 10_000
		this.mesh.frustumCulled = false
		this.mesh.visible = false
	}

	show(rect: Rect, key: string, draw: Draw, view: View): void {
		const dpr = Math.min(2, globalThis.devicePixelRatio || 1)
		const width = Math.max(1, Math.round(rect.width * dpr))
		const height = Math.max(1, Math.round(rect.height * dpr))
		const sized = `${width}x${height}:${fontsLoaded}:${key}`
		if (sized !== this.key) {
			this.key = sized
			if (this.canvas.width !== width || this.canvas.height !== height) {
				this.canvas.width = width
				this.canvas.height = height
				this.texture.dispose()
			}
			const context = this.canvas.getContext("2d")!
			context.setTransform(dpr, 0, 0, dpr, 0, 0)
			context.clearRect(0, 0, rect.width, rect.height)
			context.textBaseline = "middle"
			draw(context, rect.width, rect.height)
			this.texture.needsUpdate = true
		}
		const k = view.unit
		this.mesh.position.set(
			(rect.x + rect.width / 2 - view.width / 2) * k,
			-(rect.y + rect.height / 2 - view.height / 2) * k,
			-view.depth,
		)
		this.mesh.scale.set(rect.width * k, rect.height * k, 1)
		this.mesh.visible = true
	}

	hide(): void {
		this.mesh.visible = false
	}

	dispose(): void {
		this.texture.dispose()
		this.mesh.geometry.dispose()
		this.mesh.material.dispose()
	}
}

type View = { width: number; height: number; depth: number; unit: number }

const ORDINALS = ["1st", "2nd", "3rd", "4th"]

export class Hud {
	readonly group = new Group()
	private readonly panels = {
		lap: new Panel(),
		standings: new Panel(),
		speed: new Panel(),
		drift: new Panel(),
		countdown: new Panel(),
		card: new Panel(),
		toast: new Panel(),
		fullscreen: new Panel(),
	}

	constructor() {
		for (const panel of Object.values(this.panels)) this.group.add(panel.mesh)
	}

	update(
		camera: PerspectiveCamera,
		layout: HudLayout,
		state: HudState,
		width: number,
		height: number,
	): void {
		// Follow the camera so screen-space rectangles stay fixed while the world moves.
		this.group.position.copy(camera.position)
		this.group.quaternion.copy(camera.quaternion)
		const depth = 1
		const view = {
			width,
			height,
			depth,
			unit: (2 * depth * Math.tan((camera.fov * Math.PI) / 360)) / height,
		}
		const { race, own } = state
		const s = layout.scale
		const p = this.panels
		const driving = race.phase === "countdown" || race.phase === "racing"
		const briefing = !driving
		const highlight = (name: HudButton) =>
			`${state.hovered === name ? "h" : ""}${state.focused === name ? "f" : ""}${state.pressed === name ? "p" : ""}`

		const elapsed = Math.max(0, race.tick - COUNTDOWN)
		const lapNumber = Math.min(
			race.laps,
			Math.max(
				1,
				Math.floor((own?.distance ?? 0) / courseFor(race.seed).length) + 1,
			),
		)
		const clock = formatTime(own?.finished || elapsed)
		p.lap.show(
			layout.lap,
			`${lapNumber}|${clock}|${s}`,
			(c, w, h) => {
				frame(c, { x: 0, y: 0, width: w, height: h }, 8 * s, PANEL)
				c.fillStyle = MUTED
				c.font = font(650, 11 * s)
				c.fillText("LAP", 12 * s, 17 * s)
				c.fillText("TIME", 58 * s, 17 * s)
				c.fillStyle = INK
				c.font = font(800, 19 * s)
				c.fillText(`${lapNumber}`, 12 * s, 41 * s)
				c.fillStyle = MUTED
				c.font = font(600, 12 * s)
				c.fillText(`/${race.laps}`, 25 * s, 43 * s)
				c.fillStyle = INK
				c.font = font(750, 17 * s)
				c.fillText(clock, 58 * s, 41 * s)
			},
			view,
		)

		const rows =
			race.phase === "lobby"
				? Array.from({ length: GRID }, (_, id) => {
						const online = state.lobby.seats.some(
							(seat) => seat.id === id && seat.online,
						)
						return { id, bot: !online, finished: 0 }
					})
				: standings(race).map(({ id, bot, finished }) => ({ id, bot, finished }))
		const humans = state.lobby.seats.filter((seat) => seat.online).length
		const standingsKey = JSON.stringify([
			rows,
			state.colors,
			state.player,
			humans,
			race.phase === "lobby",
			s,
		])
		p.standings.show(
			layout.standings,
			standingsKey,
			(c, w, h) => {
				frame(c, { x: 0, y: 0, width: w, height: h }, 9 * s, PANEL)
				c.fillStyle = INK
				c.font = font(720, 12 * s)
				c.fillText(
					race.phase === "lobby" ? "STARTING GRID" : "STANDINGS",
					12 * s,
					17 * s,
				)
				rows.forEach((row, index) => {
					const y = 43 * s + index * 26 * s
					const mine = row.id === state.player.id
					if (mine) {
						c.fillStyle = "rgba(255, 196, 220, 0.4)"
						c.fillRect(6 * s, y - 12 * s, w - 12 * s, 24 * s)
					}
					c.fillStyle = MUTED
					c.font = font(600, 10 * s)
					c.fillText(String(index + 1).padStart(2, "0"), 12 * s, y)
					c.fillStyle = state.colors[row.id] ?? INK
					c.fillRect(33 * s, y - 4 * s, 8 * s, 8 * s)
					c.fillStyle = INK
					c.font = font(mine ? 750 : 550, 12 * s)
					c.fillText(
						row.bot ? `Bot ${row.id + 1}` : `Driver ${row.id + 1}`,
						48 * s,
						y,
					)
					const detail = row.finished
						? formatTime(row.finished)
						: mine
							? "YOU"
							: row.bot
								? "CPU"
								: "LIVE"
					c.fillStyle = mine ? ACCENT : MUTED
					c.font = font(650, 10 * s)
					c.textAlign = "right"
					c.fillText(detail, w - 12 * s, y)
					c.textAlign = "left"
				})
				const footer = h - 16 * s
				c.fillStyle = state.player.status === "Connected" ? "#5fcf9f" : "#b4abc6"
				c.beginPath()
				c.arc(15 * s, footer, 3.5 * s, 0, Math.PI * 2)
				c.fill()
				c.fillStyle = MUTED
				c.font = font(550, 10 * s)
				c.fillText(state.player.status, 24 * s, footer, w * 0.55)
				c.textAlign = "right"
				c.fillText(`${state.room} · ${humans}/${GRID}`, w - 12 * s, footer)
				c.textAlign = "left"
			},
			view,
		)

		if (layout.buttons.fullscreen) {
			const on = state.isFullscreen
			p.fullscreen.show(
				layout.buttons.fullscreen,
				`${on}|${highlight("fullscreen")}|${s}`,
				(c, w, h) => {
					const rect = { x: 3, y: 3, width: w - 6, height: h - 6 }
					frame(c, rect, 8 * s, state.hovered === "fullscreen" ? HOVER : PANEL)
					if (state.focused === "fullscreen") ring(c, rect, 8 * s)
					c.strokeStyle = INK
					c.lineWidth = 2 * s
					const a = 12 * s
					const b = 5 * s
					const corners: [number, number, number, number][] = [
						[a, a, 1, 1],
						[w - a, a, -1, 1],
						[a, h - a, 1, -1],
						[w - a, h - a, -1, -1],
					]
					for (const [x, y, dx, dy] of corners) {
						const inward = on ? -1 : 1
						c.beginPath()
						c.moveTo(x, y + dy * b * inward)
						c.lineTo(x, y)
						c.lineTo(x + dx * b * inward, y)
						c.stroke()
					}
				},
				view,
			)
		} else p.fullscreen.hide()

		if (driving) {
			const kmh = Math.round((own?.speed ?? 0) * 3.6)
			p.speed.show(
				layout.speed,
				`${kmh}|${s}`,
				(c, w, h) => {
					frame(c, { x: 0, y: 0, width: w, height: h }, 8 * s, PANEL)
					c.fillStyle = INK
					c.font = font(850, 30 * s)
					c.fillText(String(kmh), 12 * s, 30 * s)
					c.fillStyle = MUTED
					c.font = font(650, 10 * s)
					c.fillText("KM/H", 12 * s, 54 * s)
				},
				view,
			)
			const charge = own?.charge ?? 0
			const ready = charge >= DRIFT_READY
			const active = !!own?.drifting
			const boost = !!own?.boost
			p.drift.show(
				layout.buttons.drift!,
				`${charge.toFixed(1)}|${active}|${boost}|${highlight("drift")}|${s}`,
				(c, w, h) => {
					const rect = { x: 3, y: 3, width: w - 6, height: h - 6 }
					const lit = active || boost || ready
					frame(
						c,
						rect,
						11 * s,
						ready
							? "rgba(255, 214, 230, 0.95)"
							: lit
								? "rgba(255, 232, 241, 0.95)"
								: PANEL,
						lit ? ACCENT : EDGE,
					)
					if (state.focused === "drift") ring(c, rect, 11 * s)
					c.fillStyle = ready ? ACCENT : INK
					c.font = font(800, 15 * s)
					c.textAlign = "center"
					c.fillText(
						boost && !active ? "BOOST" : ready ? "RELEASE" : "DRIFT",
						w / 2,
						32 * s,
					)
					c.textAlign = "left"
					const bar = { x: 20 * s, y: 52 * s, width: w - 40 * s, height: 7 * s }
					c.fillStyle = "rgba(134, 120, 160, 0.18)"
					c.fillRect(bar.x, bar.y, bar.width, bar.height)
					c.fillStyle = ACCENT
					c.fillRect(
						bar.x,
						bar.y,
						(bar.width * Math.min(charge, DRIFT_FULL)) / DRIFT_FULL,
						bar.height,
					)
					c.fillStyle = INK
					c.fillRect(
						bar.x + (bar.width * DRIFT_READY) / DRIFT_FULL - 1,
						bar.y - 3 * s,
						2,
						bar.height + 6 * s,
					)
				},
				view,
			)
		} else {
			p.speed.hide()
			p.drift.hide()
		}

		const counting = race.phase === "countdown"
		const go = race.phase === "racing" && elapsed < TICK_HZ * 0.8
		if (counting || go) {
			const label = counting
				? String(Math.ceil((COUNTDOWN - race.tick) / TICK_HZ))
				: "GO"
			p.countdown.show(
				layout.countdown,
				`${label}|${s}`,
				(c, w, h) => {
					c.textAlign = "center"
					c.font = font(900, (label === "GO" ? 118 : 150) * s)
					c.shadowColor = "rgba(255, 255, 255, 0.95)"
					c.shadowBlur = 24 * s
					c.lineJoin = "round"
					c.lineWidth = 10 * s
					c.strokeStyle = "#ffffff"
					c.strokeText(label, w / 2, h / 2 + 6 * s)
					c.shadowBlur = 0
					c.fillStyle = ACCENT
					c.fillText(label, w / 2, h / 2 + 6 * s)
				},
				view,
			)
		} else p.countdown.hide()

		if (briefing) {
			const finished = race.phase === "finished"
			const order = standings(race)
			const winner = order[0]
			const place = order.findIndex((driver) => driver.id === state.player.id)
			const subtitle = finished
				? place >= 0
					? `You finished ${ORDINALS[place]} · ${formatTime(order[place]!.finished)}`
					: `Winner · ${winner?.bot ? "Bot" : "Driver"} ${(winner?.id ?? 0) + 1}`
				: matchMedia("(pointer: coarse)").matches
					? "Drag to steer. Drag farther to drift, then release when the meter is ready."
					: "Drag or use the arrow keys to steer. Hold Space to drift, then release when the meter is ready."
			const keys = [
				state.hovered,
				state.focused,
				state.pressed,
				layout.buttons.start ? "start" : "",
				s,
				finished,
				subtitle,
				state.player.status,
			].join("|")
			const b = layout.buttons
			p.card.show(
				layout.card,
				keys,
				(c, w, h) => {
					frame(
						c,
						{ x: 0, y: 0, width: w, height: h },
						13 * s,
						"rgba(255, 255, 255, 0.92)",
						EDGE,
					)
					c.textAlign = "center"
					c.fillStyle = INK
					c.font = font(820, 30 * s)
					c.fillText(
						finished ? "Race complete" : "Rooftop Circuit",
						w / 2,
						38 * s,
					)
					c.fillStyle = MUTED
					c.font = font(500, 13 * s)
					wrap(c, subtitle, w / 2, 68 * s, w - 48 * s, 17 * s)
					const local = (rect: Rect) => ({
						x: rect.x - layout.card.x,
						y: rect.y - layout.card.y,
						width: rect.width,
						height: rect.height,
					})
					const button = (name: HudButton, label: string, primary: boolean) => {
						const rect = b[name]
						if (!rect) return
						const r = local(rect)
						const hot = state.hovered === name || state.pressed === name
						frame(
							c,
							r,
							8 * s,
							primary ? (hot ? "#ffd6e7" : BLUSH) : hot ? HOVER : "#ffffff",
							primary ? ACCENT : EDGE,
						)
						if (state.focused === name) ring(c, r, 8 * s)
						c.fillStyle = INK
						c.font = font(primary ? 780 : 620, (primary ? 15 : 12) * s)
						c.fillText(label, r.x + r.width / 2, r.y + r.height / 2 + 1)
					}
					if (b.start)
						button("start", finished ? "Race again" : "Start race", true)
					else {
						c.fillStyle = MUTED
						c.font = font(550, 13 * s)
						c.fillText(
							state.player.status === "Connected"
								? "Waiting for the host"
								: state.player.status,
							w / 2,
							127 * s,
						)
					}
					button("invite", "Copy invite", false)
					button("newRoom", "New room", false)
					c.textAlign = "left"
				},
				view,
			)
		} else p.card.hide()

		if (state.toast) {
			p.toast.show(
				layout.toast,
				`${state.toast}|${s}`,
				(c, w, h) => {
					frame(
						c,
						{ x: 0, y: 0, width: w, height: h },
						h / 2,
						"rgba(255, 255, 255, 0.95)",
					)
					c.fillStyle = INK
					c.font = font(600, 12 * s)
					c.textAlign = "center"
					c.fillText(state.toast, w / 2, h / 2 + 1, w - 24 * s)
					c.textAlign = "left"
				},
				view,
			)
		} else p.toast.hide()
	}

	dispose(): void {
		this.group.removeFromParent()
		for (const panel of Object.values(this.panels)) panel.dispose()
	}
}

function wrap(
	context: CanvasRenderingContext2D,
	text: string,
	x: number,
	y: number,
	maxWidth: number,
	lineHeight: number,
): void {
	const lines: string[] = []
	let line = ""
	for (const word of text.split(" ")) {
		const next = line ? `${line} ${word}` : word
		if (line && context.measureText(next).width > maxWidth) {
			lines.push(line)
			line = word
		} else line = next
	}
	lines.push(line)
	lines.forEach((entry, index) =>
		context.fillText(entry, x, y + index * lineHeight),
	)
}
