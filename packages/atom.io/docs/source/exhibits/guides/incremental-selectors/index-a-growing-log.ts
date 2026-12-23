import { atom, selector } from "atom.io"

export type Line = { readonly text: string }
export type LogIndex = { search: (word: string) => Line[] }

const wordsIn = (line: Line) => new Set(line.text.toLowerCase().match(/\S+/g))

export function createLogIndex(): (lines: readonly Line[]) => LogIndex {
	// Private and mutable. `indexed` is the log that `postings` describes.
	let indexed: readonly Line[] = []
	const postings = new Map<string, number[]>()

	function moveTo(lines: readonly Line[]): void {
		if (lines === indexed) return

		// Find where the two logs diverge.
		let shared = 0
		while (shared < lines.length && lines[shared] === indexed[shared]) shared++

		// Take out the lines this log doesn't have, newest first.
		for (let i = indexed.length - 1; i >= shared; i--) {
			for (const word of wordsIn(indexed[i])) {
				const found = postings.get(word)!
				found.pop()
				if (found.length === 0) postings.delete(word)
			}
		}

		// Add the lines it does have.
		for (let i = shared; i < lines.length; i++) {
			for (const word of wordsIn(lines[i])) {
				const found = postings.get(word)
				if (found) found.push(i)
				else postings.set(word, [i])
			}
		}
		indexed = lines
	}

	return (lines) => ({
		search(word) {
			moveTo(lines)
			return (postings.get(word.toLowerCase()) ?? []).map((i) => lines[i])
		},
	})
}

export const logAtom = atom<readonly Line[]>({ key: `log`, default: [] })

const indexOf = createLogIndex()

export const logIndexSelector = selector<LogIndex>({
	key: `logIndex`,
	get: ({ get }) => indexOf(get(logAtom)),
})
