import assert from "node:assert/strict"

import { usePullAtom, usePush } from "@atom.io/realtime/spa"
import { renderToString } from "@atom.io/spa/server"
import { atom } from "atom.io"

const countAtom = atom<number>({ default: 4, key: `count` })
const html = renderToString(() => {
	const count = usePullAtom(null, countAtom)
	const { push } = usePush(null, countAtom)
	assert.equal(push(5), false)
	return count
})
assert.match(html, />4</)
