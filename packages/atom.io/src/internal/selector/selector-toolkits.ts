import type { ReaderToolkit, WriterToolkit } from "atom.io"

import type { Selector } from "../state-types.ts"
import type { Store } from "../store/index.ts"
import { clearSelectorDependencies } from "./clear-selector-dependencies.ts"
import { registerSelector } from "./register-selector.ts"

// A selector definition can be shared by several transaction layers. Keep the
// toolkit bound to the store that owns the computation, even across an await.
export function selectorToolkits(
	owner: Store,
	type: Selector<unknown, unknown>[`type`],
	key: string,
): {
	reader: (target: Store) => ReaderToolkit
	writer: (target: Store) => WriterToolkit
} {
	const create = (target: Store) => {
		const covered = new Set<string>()
		const writer = registerSelector(target, type, key, covered)
		const { get, find, json, relations } = writer
		return { covered, reader: { get, find, json, relations }, writer }
	}
	const local = create(owner)
	return {
		reader(target: Store): ReaderToolkit {
			clearSelectorDependencies(target, key)
			const tools = target === owner ? local : create(target)
			tools.covered.clear()
			return tools.reader
		},
		writer(target: Store): WriterToolkit {
			return target === owner ? local.writer : create(target).writer
		},
	}
}
