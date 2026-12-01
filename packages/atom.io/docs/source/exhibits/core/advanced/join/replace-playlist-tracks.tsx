import { useValue } from "@atom.io/react"
import { editRelations, findRelations } from "atom.io"

import { playlistTracks } from "./declare-playlist-tracks.ts"

editRelations(playlistTracks, (relations) => {
	relations.replaceRelations(`playlist::road-trip`, [
		`track::dreams`,
		`track::landslide`,
		`track::rhiannon`,
	])
})

const playlist = `playlist::road-trip`
const track = `track::dreams`
const tracksState = findRelations(playlistTracks, playlist).trackKeysOfPlaylist
const playlistsState = findRelations(playlistTracks, track).playlistKeysOfTrack

export default function PlaylistMembership(): React.JSX.Element {
	const tracks = useValue(tracksState)
	const playlists = useValue(playlistsState)
	const included = tracks.includes(track)
	const trackNames = tracks.map((key) => key.replace(`track::`, ``))
	const playlistNames = playlists.map((key) => key.replace(`playlist::`, ``))
	return (
		<section>
			<p>Road trip tracks: {trackNames.join(`, `)}</p>
			<p>Playlists with dreams: {playlistNames.join(`, `) || `none`}</p>
			<button
				type="button"
				onClick={() => {
					editRelations(playlistTracks, (relations) => {
						if (included) relations.delete(playlist, track)
						else relations.set({ playlist, track })
					})
				}}
			>
				{included ? `Remove dreams` : `Add dreams`}
			</button>
		</section>
	)
}
