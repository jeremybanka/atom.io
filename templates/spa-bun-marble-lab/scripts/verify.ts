import { isTrack, STARTER, summarizeRun } from "../src/track.ts"

const path = process.argv[2]
const track: unknown = path ? JSON.parse(await Bun.file(path).text()) : STARTER
if (!isTrack(track))
	throw new Error(`Expected a track with a name and up to 24 pieces`)
console.log(JSON.stringify(summarizeRun(track), null, 2))
