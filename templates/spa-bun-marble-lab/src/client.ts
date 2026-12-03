import { isTrack, type Track } from "./track.ts"

export async function request(url: string, track?: Track): Promise<Response> {
	const result = await fetch(
		url,
		track
			? {
					method: `POST`,
					headers: { "content-type": `application/json` },
					body: JSON.stringify(track),
				}
			: undefined,
	)
	if (!result.ok)
		throw new Error(
			result.status === 404
				? `Track not found`
				: `Request failed (${result.status})`,
		)
	return result
}

export function trackId(value: string): string {
	const url = new URL(value.trim(), location.href)
	const id = url.searchParams.get(`track`) ?? value.trim()
	if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id))
		throw new Error(`Enter a saved track link or ID`)
	return id
}

export async function readTrack(id: string): Promise<Track> {
	const track: unknown = await (
		await request(`/api/tracks/${encodeURIComponent(id)}`)
	).json()
	if (!isTrack(track)) throw new Error(`The saved track is invalid`)
	return track
}

export function shareUrl(id: string): string {
	const url = new URL(location.href)
	url.searchParams.set(`track`, id)
	return url.href
}

export function downloadReplay(blob: Blob): void {
	const url = URL.createObjectURL(blob)
	const anchor = document.createElement(`a`)
	anchor.href = url
	anchor.download = `marble-replay.html`
	anchor.click()
	setTimeout(() => {
		URL.revokeObjectURL(url)
	}, 1_000)
}
