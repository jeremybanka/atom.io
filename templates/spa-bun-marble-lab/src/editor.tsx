import type { SpaElement } from "@atom.io/spa"
import {
	onCleanup,
	onMount,
	useGetter,
	useSetter,
	useTimeline,
	useTransaction,
} from "@atom.io/spa"

import {
	downloadReplay,
	readTrack,
	request,
	shareUrl,
	trackId,
} from "./client.ts"
import { PIECES } from "./pieces.ts"
import { Playback } from "./playback.tsx"
import {
	appendPieceTransaction,
	courseSelector,
	documentStatusAtom,
	loadTrackTransaction,
	movePieceTransaction,
	playbackAtom,
	railTintSelectors,
	removePieceTransaction,
	selectedPieceAtom,
	trackIdsAtom,
	trackNameAtom,
	trackPieceAtoms,
	trackSelector,
	trackTimeline,
} from "./state.ts"
import {
	MAX_PIECES,
	PIECE_KINDS,
	type PieceKind,
	TICKS_PER_SECOND,
} from "./track.ts"
import { Viewport } from "./viewport.tsx"

function PalettePiece(props: { kind: PieceKind }): SpaElement {
	const tint = useGetter(railTintSelectors, props.kind)
	const ids = useGetter(trackIdsAtom)
	const append = useTransaction(appendPieceTransaction)
	return (
		<button
			type="button"
			class="palette-piece"
			aria-label={`Add ${PIECES[props.kind].name}`}
			disabled={ids().length >= MAX_PIECES}
			style={`--piece-tint: ${tint()}`}
			onClick={() => {
				append(props.kind)
			}}
		>
			<span class="piece-mark" aria-hidden="true">
				{PIECES[props.kind].mark}
			</span>
			<span>{PIECES[props.kind].name}</span>
		</button>
	)
}

function CoursePiece(props: { id: number; number: number }): SpaElement {
	const kind = useGetter(trackPieceAtoms, props.id)
	const selected = useGetter(selectedPieceAtom)
	const select = useSetter(selectedPieceAtom)
	return (
		<li>
			<button
				type="button"
				class="course-piece"
				aria-pressed={selected() === props.id}
				onClick={() => {
					select(props.id)
				}}
			>
				<span class="piece-index">{String(props.number).padStart(2, `0`)}</span>
				<span class={`piece-dot piece-${kind()}`} aria-hidden="true" />
				<span>{PIECES[kind()].name}</span>
				<span class="item-chevron" aria-hidden="true">
					›
				</span>
			</button>
		</li>
	)
}

export default function Editor(): SpaElement {
	const ids = useGetter(trackIdsAtom)
	const selected = useGetter(selectedPieceAtom)
	const name = useGetter(trackNameAtom)
	const setName = useSetter(trackNameAtom)
	const track = useGetter(trackSelector)
	const course = useGetter(courseSelector)
	const playback = useGetter(playbackAtom)
	const setPlayback = useSetter(playbackAtom)
	const history = useTimeline(trackTimeline)
	const move = useTransaction(movePieceTransaction)
	const remove = useTransaction(removePieceTransaction)
	const load = useTransaction(loadTrackTransaction)
	const status = useGetter(documentStatusAtom)
	const setStatus = useSetter(documentStatusAtom)
	const index = () => ids().indexOf(selected() ?? -1)
	const checksum = () => {
		const checked = status().verified
		return checked?.course === course() ? checked.checksum : null
	}

	const undo = () => {
		if (history.getCursor() === 0) return
		history.undo()
		setPlayback({ tick: 0, playing: false })
	}
	const redo = () => {
		if (history.getCursor() >= history.getLength()) return
		history.redo()
		setPlayback({ tick: 0, playing: false })
	}
	onMount(() => {
		const keys = (event: KeyboardEvent) => {
			if (
				event.target instanceof HTMLElement &&
				(event.target.matches(`input, textarea, select`) ||
					event.target.isContentEditable)
			)
				return
			if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === `z`) {
				event.preventDefault()
				if (event.shiftKey) redo()
				else undo()
			}
		}
		window.addEventListener(`keydown`, keys)
		onCleanup(() => {
			window.removeEventListener(`keydown`, keys)
		})
	})

	async function perform(
		message: string,
		action: () => Promise<void>,
	): Promise<void> {
		if (status().busy) return
		setStatus((old) => ({ ...old, busy: true, message }))
		try {
			await action()
		} catch (error) {
			setStatus((old) => ({
				...old,
				message: error instanceof Error ? error.message : `Request failed`,
			}))
		} finally {
			setStatus((old) => ({ ...old, busy: false }))
		}
	}

	const save = () => {
		void perform(`Saving…`, async () => {
			const { id } = (await (await request(`/api/tracks`, track())).json()) as {
				id: string
			}
			const link = shareUrl(id)
			window.history.replaceState(null, ``, link)
			setStatus((old) => ({ ...old, link, message: `Track saved` }))
		})
	}
	const open = (form: HTMLFormElement) => {
		void perform(`Opening…`, async () => {
			const id = trackId(String(new FormData(form).get(`track`) ?? ``))
			load(await readTrack(id))
			const link = shareUrl(id)
			window.history.replaceState(null, ``, link)
			setStatus((old) => ({
				...old,
				link,
				verified: null,
				message: `Saved track opened`,
			}))
			form.reset()
		})
	}
	const copy = () => {
		void perform(`Copying…`, async () => {
			const link = status().link
			if (link) await navigator.clipboard.writeText(link)
			setStatus((old) => ({ ...old, message: `Link copied` }))
		})
	}
	const verify = () => {
		void perform(`Checking replay…`, async () => {
			const checked = course()
			const { checksum } = (await (
				await request(`/api/replay`, track())
			).json()) as { checksum: string }
			setStatus((old) => ({
				...old,
				verified: { course: checked, checksum },
				message:
					checked === course()
						? `Replay verified`
						: `Track changed during verification`,
			}))
		})
	}
	const download = () => {
		void perform(`Building replay…`, async () => {
			downloadReplay(await (await request(`/api/export`, track())).blob())
			setStatus((old) => ({ ...old, message: `Offline replay downloaded` }))
		})
	}

	return (
		<div class="shell">
			<header class="app-bar">
				<div class="brand">
					<span class="brand-mark" aria-hidden="true" /> Marble Lab
				</div>
				<label class="track-name">
					<span class="sr-only">Track name</span>
					<input
						value={name()}
						maxLength={80}
						onChange={(event) => {
							const value = event.currentTarget.value.trim()
							if (value) setName(value)
							else event.currentTarget.value = name()
						}}
					/>
				</label>
				<div class="header-actions">
					<div
						class="history-controls"
						aria-label="Track history"
						data-history={history.getCursor()}
					>
						<button
							type="button"
							aria-label="Undo"
							title="Undo"
							disabled={history.getCursor() === 0}
							onClick={undo}
						>
							↶
						</button>
						<button
							type="button"
							aria-label="Redo"
							title="Redo"
							disabled={history.getCursor() >= history.getLength()}
							onClick={redo}
						>
							↷
						</button>
					</div>
					<button
						type="button"
						class="button"
						disabled={status().busy}
						onClick={save}
					>
						Save track
					</button>
					<button
						type="button"
						class="button primary"
						disabled={status().busy || !ids().length}
						onClick={download}
					>
						Download replay
					</button>
				</div>
			</header>

			<div class="workspace">
				<aside class="library" aria-label="Track builder">
					<section class="palette">
						<h2>Track pieces</h2>
						<div class="palette-grid">
							{PIECE_KINDS.map((kind) => (
								<PalettePiece key={kind} kind={kind} />
							))}
						</div>
					</section>
					<section class="course-list">
						<div class="channel-heading">
							<h2>Course order</h2>
							<output aria-label="Piece count">
								{ids().length} / {MAX_PIECES}
							</output>
						</div>
						<ol>
							{ids().map((id, order) => (
								<CoursePiece key={id} id={id} number={order + 1} />
							))}
						</ol>
						{ids().length ? null : (
							<p class="empty-list">Add a piece to start a course.</p>
						)}
					</section>
				</aside>

				<main class="stage">
					<div class="stage-header">
						<h1>Track preview</h1>
						<span class="run-state" data-playing={playback().playing}>
							<i aria-hidden="true" />
							{playback().playing ? `Playing` : `Paused`}
						</span>
					</div>
					<Viewport />
					<Playback />
				</main>

				<aside class="inspector" aria-label="Track details">
					<section>
						<h2>Selected piece</h2>
						{index() < 0 ? (
							<p class="muted">
								Select a piece to change its position in the course.
							</p>
						) : (
							<div class="selection">
								<p>
									Piece {index() + 1} <span>of {ids().length}</span>
								</p>
								<div class="selection-actions">
									<button
										type="button"
										class="button"
										aria-label="Move piece earlier"
										title="Move earlier"
										disabled={index() <= 0}
										onClick={() => {
											move(selected()!, -1)
										}}
									>
										↑
									</button>
									<button
										type="button"
										class="button"
										aria-label="Move piece later"
										title="Move later"
										disabled={index() >= ids().length - 1}
										onClick={() => {
											move(selected()!, 1)
										}}
									>
										↓
									</button>
									<button
										type="button"
										class="button"
										onClick={() => {
											remove(selected()!)
										}}
									>
										Remove
									</button>
								</div>
							</div>
						)}
					</section>
					<section>
						<h2>Run check</h2>
						<dl class="run-stats">
							<div>
								<dt>Duration</dt>
								<dd>{(course().ticks / TICKS_PER_SECOND).toFixed(2)} s</dd>
							</div>
							<div>
								<dt>Steps</dt>
								<dd>{course().ticks}</dd>
							</div>
							{checksum() ? (
								<div>
									<dt>Checksum</dt>
									<dd>{checksum()}</dd>
								</div>
							) : null}
						</dl>
						<button
							type="button"
							class="button wide"
							disabled={status().busy || !ids().length}
							onClick={verify}
						>
							Verify replay
						</button>
					</section>
					<section>
						<h2>Saved tracks</h2>
						<form
							class="open-form"
							onSubmit={(event) => {
								event.preventDefault()
								open(event.currentTarget)
							}}
						>
							<label class="sr-only" for="track-link">
								Saved track link or ID
							</label>
							<input
								id="track-link"
								name="track"
								placeholder="Paste a track link"
								required
							/>
							<button type="submit" class="button" disabled={status().busy}>
								Open
							</button>
						</form>
						{status().link ? (
							<button
								type="button"
								class="button wide copy-link"
								disabled={status().busy}
								onClick={copy}
							>
								Copy share link
							</button>
						) : null}
						<p class="notice" role="status">
							{status().message}
						</p>
					</section>
				</aside>
			</div>
		</div>
	)
}
