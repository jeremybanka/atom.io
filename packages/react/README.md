<!-- Generated from README.mdx. Run pnpm readme:write to update. -->

<div align="center"><img alt="atom.io logo" src="https://raw.githubusercontent.com/jeremybanka/atom.io/main/apps/atom.io.fyi/public/favicon.png" width="160" height="160"></div>

<h1 align="center"><code>@atom.io/react</code></h1>

<p align="center"><a aria-label="NPM version" href="https://www.npmjs.com/package/@atom.io/react"><img alt="NPM Version" src="https://img.shields.io/npm/v/@atom.io/react?style=for-the-badge"></a><a aria-label="Dependencies 0" href="https://www.npmjs.com/package/@atom.io/react"><img alt="Dependencies 0" src="https://img.shields.io/badge/dependencies-0-0?style=for-the-badge"></a><a aria-label="Coverage" href="https://recoverage.cloud/"><img alt="Coverage" src="https://img.shields.io/endpoint?url=https%3A%2F%2Frecoverage.cloud%2Fshields%2F665Gbgm4N5b47w7qpruIa%2Freact"></a><a aria-label="Types" href="https://www.npmjs.com/package/@atom.io/react"><img alt="Types" src="https://img.shields.io/npm/types/@atom.io/react?style=for-the-badge"></a></p>

<h3 align="center">React bindings for atom.io.</h3>

<h3 align="center"><a href="https://atom.io.fyi/docs/react">📖 Read the docs at atom.io.fyi</a></h3>

Install this package alongside `atom.io` 0.54 and React 18 or 19. Read state with `useValue`, write it with `useSetter`, and control its history with `useTimeline`.

## Install

```sh
pnpm add atom.io @atom.io/react react
```

## Usage

```tsx
import { useSetter, useValue } from "@atom.io/react"
import { atom } from "atom.io"
import type { ReactNode } from "react"

const countAtom = atom<number>({ key: `count`, default: 0 })

export function Counter(): ReactNode {
	const count = useValue(countAtom)
	const setCount = useSetter(countAtom)
	return (
		<button
			type="button"
			onClick={() => {
				setCount((value) => value + 1)
			}}
		>
			Count: {count}
		</button>
	)
}
```

## Effects

Explore [twenty before-and-after effect examples](https://atom.io.fyi/docs/you-dont-need-use-effect), including React judgments and the atom.io ownership model. Move state synchronization into atoms, selectors, transactions, and Loadable states. Keep `useLayoutEffect` for work that requires committed layout before paint.

`useAtomicRef` publishes host changes after commit and clears the previous atom to `null` on unmount or retargeting. It skips cleanup writes to already-disposed members. Consumers must handle detachment; development StrictMode can detach and reattach a resource. Unchanged hosts are not republished, and the hook does not dispose atoms automatically.

## Bundle size

Package export sizes include complete runtime export surfaces.

Sizes are exact minified and level-9 gzip JavaScript byte counts. Declarations, source maps, CSS, and other assets are excluded. Peer dependencies stay external, and shared modules are counted once per bundle.

| Import           | Minified JS | Gzip JS |
| ---------------- | ----------: | ------: |
| `@atom.io/react` |     4,252 B | 1,855 B |

Report maintained with [tonnage](https://github.com/jeremybanka/tonnage).
