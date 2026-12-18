import { onCleanup, useGetter, type SpaElement } from "@atom.io/spa"

import { connectionAtom, createRoom, room, start, steer } from "./client.ts"
import { COURSE_LENGTH } from "./course.ts"
import {
	COUNTDOWN,
	DRIFT_FULL,
	DRIFT_READY,
	GRID,
	LAPS,
	standings,
	TICK_HZ,
} from "./race.ts"
import { RaceScene } from "./scene.tsx"
import { kartColorSelectors, lobbyAtom, raceAtom } from "./state.ts"

function DriverRow(props: {
	id: number
	order: number
	bot: boolean
	mine: boolean
	finished: number
}): SpaElement {
	const color = useGetter(kartColorSelectors, props.id)
	return (
		<li
			style={{ "--kart-color": color() }}
			data-kart={props.id}
			data-bot={props.bot}
		>
			<span class="rank">{String(props.order).padStart(2, "0")}</span>
			<i aria-hidden="true" />
			<span class="driver-name">
				{props.bot ? `Bot ${props.id + 1}` : `Driver ${props.id + 1}`}
			</span>
			<span class="driver-detail">
				{props.finished
					? formatTime(props.finished)
					: props.mine
						? "YOU"
						: props.bot
							? "CPU"
							: "LIVE"}
			</span>
		</li>
	)
}

function formatTime(ticks: number): string {
	const time = ticks / TICK_HZ
	return `${Math.floor(time / 60)}:${(time % 60).toFixed(2).padStart(5, "0")}`
}

export function RaceView(): SpaElement {
	const readRace = useGetter(raceAtom)
	const lobby = useGetter(lobbyAtom)
	const player = useGetter(connectionAtom)
	const driver = () =>
		readRace().drivers.find((entry) => entry.id === player().id)
	const rows = () => standings(readRace())
	const grid = () =>
		Array.from({ length: GRID }, (_, id) => ({
			id,
			online: lobby().seats.some((seat) => seat.id === id && seat.online),
		}))
	const humans = () => lobby().seats.filter((seat) => seat.online).length
	const canStart = () =>
		player().status === "Connected" && lobby().host === player().id
	const elapsed = () => Math.max(0, readRace().tick - COUNTDOWN)
	const lap = () =>
		Math.min(
			LAPS,
			Math.max(1, Math.floor((driver()?.distance ?? 0) / COURSE_LENGTH) + 1),
		)
	const briefing = () =>
		readRace().phase === "lobby" || readRace().phase === "finished"
	let grab: { id: number; x: number; drift: boolean } | undefined
	const release = () => {
		grab = undefined
		steer(0, false)
	}
	onCleanup(release)
	return (
		<div
			class="shell"
			data-phase={readRace().phase}
			data-round={readRace().round}
			data-tick={readRace().tick}
			data-own-lane={driver()?.lane ?? 0}
		>
			<header class="bar">
				<div class="brand">
					<span class="logomark" aria-hidden="true">
						↗
					</span>{" "}
					SWITCHBACK
				</div>
				<div class="connection" role="status">
					<i data-connected={player().status === "Connected"} />
					{player().status}
				</div>
				<button
					class="secondary"
					type="button"
					onClick={() => {
						void createRoom()
					}}
				>
					New room
				</button>
			</header>
			<main class="dashboard">
				<section
					class="stage"
					aria-label="Racing view"
					onPointerDown={(event) => {
						if (event.button !== 0 || grab || !(event.target instanceof Element))
							return
						if (event.target.closest("button:not(.drift)")) return
						const drift = !!event.target.closest(".drift")
						if (!drift && event.target.closest(".briefing")) return
						grab = { id: event.pointerId, x: event.clientX, drift }
						event.currentTarget.setPointerCapture(event.pointerId)
						steer(0, drift)
					}}
					onPointerMove={(event) => {
						if (grab?.id !== event.pointerId) return
						const distance = event.clientX - grab.x
						const range = Math.min(112, event.currentTarget.clientWidth * 0.22)
						const amount = Math.min(
							1,
							Math.max(0, (Math.abs(distance) - 4) / range),
						)
						if (amount >= 0.74) grab.drift = true
						steer(
							Math.sign(distance) * amount * (0.65 + 0.35 * amount),
							grab.drift,
						)
					}}
					onPointerUp={(event) => {
						if (grab?.id === event.pointerId) release()
					}}
					onPointerCancel={(event) => {
						if (grab?.id === event.pointerId) release()
					}}
					onLostPointerCapture={(event) => {
						if (grab?.id === event.pointerId) release()
					}}
				>
					<RaceScene />
					<div class="telemetry" aria-label="Race telemetry">
						<div>
							<span>Lap</span>
							<strong>
								{lap()}
								<small> / {LAPS}</small>
							</strong>
						</div>
						<div>
							<span>Time</span>
							<strong>{formatTime(driver()?.finished || elapsed())}</strong>
						</div>
					</div>
					{readRace().phase === "countdown" ? (
						<div class="countdown" aria-live="polite">
							{Math.ceil((COUNTDOWN - readRace().tick) / TICK_HZ)}
						</div>
					) : null}
					{briefing() ? (
						<section class="briefing">
							<h1>
								{readRace().phase === "finished"
									? "Race complete"
									: "Rooftop Circuit"}
							</h1>
							<p>
								{readRace().phase === "finished"
									? `Winner · ${rows()[0]?.bot ? "Bot" : "Driver"} ${(rows()[0]?.id ?? 0) + 1}`
									: "Drag to steer. Drag farther to drift, then release when the meter is ready."}
							</p>
							{canStart() ? (
								<button type="button" class="primary" onClick={start}>
									{readRace().phase === "finished" ? "Race again" : "Start race"}
								</button>
							) : (
								<span class="waiting">Waiting for the host</span>
							)}
						</section>
					) : null}
					<div class="driver-controls">
						<div class="instrument">
							<strong>{Math.round((driver()?.speed ?? 0) * 3.6)}</strong>
							<span>km/h</span>
						</div>
						<button
							class="drift"
							type="button"
							aria-label="Hold and drag to drift"
							data-active={driver()?.drifting || false}
							data-ready={(driver()?.charge ?? 0) >= DRIFT_READY}
							data-boost={!!driver()?.boost}
						>
							<span>
								{(driver()?.charge ?? 0) >= DRIFT_READY ? "RELEASE" : "DRIFT"}
							</span>
							<meter
								aria-label="Drift charge"
								min={0}
								max={DRIFT_FULL}
								low={DRIFT_READY}
								value={driver()?.charge ?? 0}
							/>
						</button>
					</div>
				</section>
				<aside class="race-sidebar">
					<section>
						<h2>
							{briefing() && readRace().phase === "lobby"
								? "Starting grid"
								: "Standings"}
						</h2>
						<ol class="drivers">
							{readRace().phase === "lobby"
								? grid().map(({ id, online }) => (
										<DriverRow
											key={id}
											id={id}
											order={id + 1}
											bot={!online}
											mine={id === player().id}
											finished={0}
										/>
									))
								: rows().map((entry, index) => (
										<DriverRow
											key={entry.id}
											id={entry.id}
											order={index + 1}
											bot={entry.bot}
											mine={entry.id === player().id}
											finished={entry.finished}
										/>
									))}
						</ol>
					</section>
					<section class="room-info">
						<h2>Room</h2>
						<div class="room-label">
							<strong>{room}</strong>
							<output aria-label="Connected drivers">
								{humans()} / {GRID} drivers
							</output>
						</div>
						<label>
							<span>Invite link</span>
							<input
								aria-label="Invite link"
								readOnly
								value={location.href}
								onFocus={(event) => {
									event.currentTarget.select()
								}}
							/>
						</label>
					</section>
				</aside>
			</main>
		</div>
	)
}
