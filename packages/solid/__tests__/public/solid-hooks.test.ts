/* oxlint-disable typescript/no-shadow */ // need host on both sides
import type { disposeState, Loadable, TimelineToken } from "atom.io"
import {
	atom,
	atomFamily,
	getState,
	inspectTimeline,
	mutableAtom,
	mutableAtomFamily,
	redo,
	resetState,
	scopeFamily,
	selector,
	selectorFamily,
	setState,
	Silo,
	timeline,
	undo,
} from "atom.io"
import type { Fn } from "atom.io/internal"
import { clearStore, IMPLICIT } from "atom.io/internal"
import { UList } from "atom.io/transceivers/u-list"
import type * as Solid1 from "solid-js-1"

vi.mock(`solid-js`, async () => import(`solid-js-1/dist/solid.js`))

const flush = async (): Promise<void> => {
	await Promise.resolve()
}

const waitForAsyncState = async (): Promise<void> => {
	await new Promise((resolve) => setImmediate(resolve))
	await flush()
}

const getByTestId = (host: HTMLElement, testId: string): HTMLElement => {
	const found = host.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
	if (!found) {
		throw new Error(`Could not find [data-testid="${testId}"]`)
	}
	return found
}

const queryByTestId = (host: HTMLElement, testId: string): HTMLElement | null =>
	host.querySelector<HTMLElement>(`[data-testid="${testId}"]`)

const createDisplay = (): HTMLDivElement => document.createElement(`div`)

const setDisplay = (
	element: HTMLElement,
	testId: string,
	textContent: string = testId,
): void => {
	element.dataset[`testid`] = testId
	element.textContent = textContent
}

const setContainerState = (container: HTMLElement, testId: string): void => {
	container.dataset[`testid`] = testId
}

const fillContainerWithIds = (
	container: HTMLElement,
	ids: readonly (number | string)[],
): void => {
	container.replaceChildren(
		...ids.map((id) => {
			const child = document.createElement(`div`)
			setDisplay(child, `${id}`)
			return child
		}),
	)
}

const createButton = (
	testId: string,
	onClick: () => void,
): HTMLButtonElement => {
	const button = document.createElement(`button`)
	button.type = `button`
	button.dataset[`testid`] = testId
	button.addEventListener(`click`, onClick)
	return button
}

const loadSolidIntegration = async () => {
	const Solid = (await import(`solid-js`)) as unknown as typeof Solid1
	const AS = await import(`@atom.io/solid`)
	return { AS, Solid }
}

const mountWithProvider = async (
	renderChildren: (
		ctx: Awaited<ReturnType<typeof loadSolidIntegration>> & {
			host: HTMLElement
		},
	) => void,
	store?: Silo[`store`],
) => {
	const integration = await loadSolidIntegration()
	const { AS, Solid } = integration
	const host = document.createElement(`div`)
	document.body.append(host)
	let dispose: () => void = () => {}
	Solid.createRoot((rootDispose) => {
		dispose = rootDispose
		AS.StoreProvider({
			...(store ? { store } : {}),
			children: (() => {
				renderChildren({ ...integration, host })
				return undefined
			}) as unknown as never,
		})
	})
	await flush()
	return { ...integration, host, dispose }
}

beforeEach(() => {
	clearStore(IMPLICIT.STORE)
	// eslint-disable-next-line no-console
	console.error = () => undefined
	vi.restoreAllMocks()
})

it(`binds transactions and member disposal to the provider store`, async () => {
	const silo = new Silo({
		name: `commands`,
		lifespan: `ephemeral`,
		isProduction: true,
	})
	const countAtoms = silo.atomFamily<number, string>({
		key: `count`,
		default: 0,
	})
	const addTransaction = silo.transaction<(amount: number) => number>({
		key: `add`,
		do: ({ get, set }, amount) => {
			set(countAtoms, `row`, (old) => old + amount)
			return get(countAtoms, `row`)
		},
	})
	let add!: (amount: number) => number
	let disposeMember!: typeof disposeState
	const mounted = await mountWithProvider(({ AS }) => {
		expect(AS.useStore()).toBe(silo.store)
		add = AS.useTransaction(addTransaction)
		disposeMember = AS.useDisposal()
	}, silo.store)
	try {
		expect(add(3)).toBe(3)
		const member = silo.findState(countAtoms, `row`)
		expect(silo.getState(member)).toBe(3)
		disposeMember(countAtoms, `row`)
		expect(silo.store.atoms.has(member.key)).toBe(false)
		expect(add(4)).toBe(4)
		disposeMember(member)
		expect(silo.store.atoms.has(member.key)).toBe(false)
	} finally {
		mounted.dispose()
	}
})

describe(`regular atom`, () => {
	const setters: Fn[] = []

	beforeEach(() => {
		setters.length = 0
	})

	const scenario = async () => {
		const letterAtom = atom<string>({
			key: `letter`,
			default: `A`,
		})
		const observed: string[] = []
		const mounted = await mountWithProvider(({ AS, Solid, host }) => {
			const Observer = () => {
				const value = AS.useGetter(letterAtom)
				Solid.createEffect(() => {
					observed.push(value())
				})
				return null
			}

			const Letter = () => {
				const setLetter = AS.useSetter(letterAtom)
				const letter = AS.useGetter(letterAtom)
				const root = document.createElement(`div`)
				const display = createDisplay()
				const button = createButton(`changeStateButton`, () => {
					setLetter(`B`)
				})
				root.append(display, button)
				Solid.createEffect(() => {
					const value = letter()
					setters.push(setLetter)
					setDisplay(display, value)
				})
				return root
			}

			Observer()
			host.append(Letter())
		})
		return { ...mounted, observed }
	}

	it(`accepts user input with externally managed state`, async () => {
		const { dispose, host, observed } = await scenario()
		getByTestId(host, `changeStateButton`).click()
		await flush()
		assert(getByTestId(host, `B`))
		expect(observed).toEqual([`A`, `B`])
		expect(setters.length).toBe(2)
		expect(setters[0]).toBe(setters[1])
		dispose()
		host.remove()
	})
})

describe(`mutable atom`, () => {
	const setters: Fn[] = []

	beforeEach(() => {
		setters.length = 0
	})

	const scenario = async () => {
		const lettersAtom = mutableAtom<UList<string>>({
			key: `letters`,
			class: UList,
		})
		const observed: string[] = []
		const mounted = await mountWithProvider(({ AS, Solid, host }) => {
			const Observer = () => {
				const value = AS.useGetter(lettersAtom)
				Solid.createEffect(() => {
					observed.push(value().has(`A`) ? `yes` : `no`)
				})
				return null
			}

			const Letter = () => {
				const setLetter = AS.useSetter(lettersAtom)
				const letters = AS.useGetter(lettersAtom)
				const root = document.createElement(`div`)
				const display = createDisplay()
				const button = createButton(`changeStateButton`, () => {
					setLetter((self) => self.add(`A`))
				})
				root.append(display, button)
				Solid.createEffect(() => {
					const value = letters()
					setters.push(setLetter)
					setDisplay(display, value.has(`A`) ? `yes` : `no`, ``)
				})
				return root
			}

			Observer()
			host.append(Letter())
		})
		return { ...mounted, observed }
	}

	it(`accepts user input with externally managed state`, async () => {
		const { dispose, host, observed } = await scenario()
		expect(observed).toEqual([`no`])
		getByTestId(host, `changeStateButton`).click()
		await flush()
		assert(getByTestId(host, `yes`))
		expect(observed).toEqual([`no`, `yes`])
		expect(setters.length).toBe(2)
		expect(setters[0]).toBe(setters[1])
		dispose()
		host.remove()
	})
})

describe(`timeline`, () => {
	const setters: Fn[] = []

	beforeEach(() => {
		setters.length = 0
	})

	const scenario = async () => {
		const letterAtom = atom<string>({
			key: `letter`,
			default: `A`,
		})
		const letterTimeline = timeline({
			key: `letter`,
			scope: [letterAtom],
		})
		const mounted = await mountWithProvider(({ AS, Solid, host }) => {
			const Observer = () => {
				const value = AS.useGetter(letterAtom)
				Solid.createEffect(() => {
					value()
				})
				return null
			}

			const Letter = () => {
				const setLetter = AS.useSetter(letterAtom)
				const letter = AS.useGetter(letterAtom)
				const letterTimelineControls = AS.useTimeline(letterTimeline)
				const root = document.createElement(`div`)
				const letterDisplay = createDisplay()
				const atDisplay = createDisplay()
				const lengthDisplay = createDisplay()
				root.append(
					letterDisplay,
					atDisplay,
					lengthDisplay,
					createButton(`changeStateButtonB`, () => {
						setLetter(`B`)
					}),
					createButton(`changeStateButtonC`, () => {
						setLetter(`C`)
					}),
					createButton(`undoButton`, () => {
						letterTimelineControls().undo()
					}),
					createButton(`redoButton`, () => {
						letterTimelineControls().redo()
					}),
				)
				Solid.createEffect(() => {
					const value = letter()
					const meta = letterTimelineControls()
					setters.push(setLetter)
					setDisplay(letterDisplay, value)
					setDisplay(atDisplay, `timelineAt`, `${meta.at}`)
					setDisplay(lengthDisplay, `timelineLength`, `${meta.length}`)
				})
				return root
			}

			Observer()
			host.append(Letter())
		})
		return { ...mounted, letterTimeline }
	}

	it(`displays metadata`, async () => {
		const { dispose, host, letterTimeline } = await scenario()
		getByTestId(host, `changeStateButtonB`).click()
		await flush()
		assert(getByTestId(host, `B`))
		const timelineAt = getByTestId(host, `timelineAt`)
		const timelineLength = getByTestId(host, `timelineLength`)
		expect(timelineAt.textContent).toEqual(`1`)
		expect(timelineLength.textContent).toEqual(`1`)
		getByTestId(host, `changeStateButtonC`).click()
		await flush()
		assert(getByTestId(host, `C`))
		expect(timelineAt.textContent).toEqual(`2`)
		undo(letterTimeline)
		await flush()
		expect(timelineAt.textContent).toEqual(`1`)
		expect(timelineLength.textContent).toEqual(`2`)
		redo(letterTimeline)
		await flush()
		expect(timelineAt.textContent).toEqual(`2`)
		expect(timelineLength.textContent).toEqual(`2`)
		getByTestId(host, `undoButton`).click()
		await flush()
		expect(timelineAt.textContent).toEqual(`1`)
		expect(timelineLength.textContent).toEqual(`2`)
		getByTestId(host, `redoButton`).click()
		await flush()
		expect(timelineAt.textContent).toEqual(`2`)
		expect(timelineLength.textContent).toEqual(`2`)
		dispose()
		host.remove()
	})

	it(`uses the provider store for all controls`, async () => {
		const implicit = (() => {
			const letterAtom = atom<string>({
				key: `letter`,
				default: `implicit-a`,
			})
			const letterTimeline = timeline({
				key: `letter`,
				scope: [letterAtom],
			})
			setState(letterAtom, `implicit-b`)
			return { letterAtom, letterTimeline }
		})()

		const silo = new Silo({
			name: `solid-use-timeline-provider-store`,
			lifespan: `ephemeral`,
			isProduction: false,
		})
		const siloState = (() => {
			const letterAtom = silo.atom<string>({
				key: `letter`,
				default: `silo-a`,
			})
			const letterTimeline = silo.timeline({
				key: `letter`,
				scope: [letterAtom],
			})
			silo.setState(letterAtom, `silo-b`)
			return { letterAtom, letterTimeline }
		})()

		const { dispose, host } = await mountWithProvider(({ AS, Solid, host }) => {
			const letter = AS.useGetter(siloState.letterAtom)
			const letterTimeline = AS.useTimeline(siloState.letterTimeline)
			const letterDisplay = createDisplay()
			const atDisplay = createDisplay()
			const lengthDisplay = createDisplay()
			host.append(
				letterDisplay,
				atDisplay,
				lengthDisplay,
				createButton(`undoButton`, () => {
					letterTimeline().undo()
				}),
				createButton(`redoButton`, () => {
					letterTimeline().redo()
				}),
				createButton(`clearButton`, () => {
					letterTimeline().clear()
				}),
			)
			Solid.createEffect(() => {
				const meta = letterTimeline()
				setDisplay(letterDisplay, `letter`, letter())
				setDisplay(atDisplay, `timelineAt`, `${meta.at}`)
				setDisplay(lengthDisplay, `timelineLength`, `${meta.length}`)
			})
		}, silo.store)

		getByTestId(host, `undoButton`).click()
		await flush()
		expect(getByTestId(host, `letter`).textContent).toBe(`silo-a`)
		expect(getByTestId(host, `timelineAt`).textContent).toBe(`0`)
		expect(silo.getState(siloState.letterAtom)).toBe(`silo-a`)
		expect(getState(implicit.letterAtom)).toBe(`implicit-b`)
		expect(inspectTimeline(implicit.letterTimeline)).toEqual({
			at: 1,
			length: 1,
		})

		getByTestId(host, `redoButton`).click()
		await flush()
		expect(getByTestId(host, `letter`).textContent).toBe(`silo-b`)
		expect(getByTestId(host, `timelineAt`).textContent).toBe(`1`)
		expect(silo.getState(siloState.letterAtom)).toBe(`silo-b`)
		expect(getState(implicit.letterAtom)).toBe(`implicit-b`)
		expect(inspectTimeline(implicit.letterTimeline)).toEqual({
			at: 1,
			length: 1,
		})

		getByTestId(host, `clearButton`).click()
		await flush()
		expect(getByTestId(host, `timelineAt`).textContent).toBe(`0`)
		expect(getByTestId(host, `timelineLength`).textContent).toBe(`0`)
		expect(getState(implicit.letterAtom)).toBe(`implicit-b`)
		expect(inspectTimeline(implicit.letterTimeline)).toEqual({
			at: 1,
			length: 1,
		})

		dispose()
		host.remove()
	})

	it(`switches keyed timeline-family members in the provider store`, async () => {
		const silo = new Silo({
			name: `solid-use-timeline-family-provider-store`,
			lifespan: `ephemeral`,
			isProduction: false,
		})
		const countAtoms = silo.atomFamily<number, string>({
			key: `count`,
			default: 0,
		})
		const countHistoryTimelines = silo.timelineFamily<string>({
			key: `countHistory`,
			scope: [scopeFamily(countAtoms, { timelineKey: (countKey) => countKey })],
		})
		const selectedKeyAtom = silo.atom<string>({
			key: `selectedKey`,
			default: `a`,
		})

		const { dispose, host } = await mountWithProvider(({ AS, Solid, host }) => {
			const selectedKey = AS.useGetter(selectedKeyAtom)
			const setSelectedKey = AS.useSetter(selectedKeyAtom)
			const atDisplay = createDisplay()
			let disposeTimeline: () => void = () => {}
			host.append(
				atDisplay,
				createButton(`incrementA`, () => {
					silo.setState(countAtoms, `a`, (current) => current + 1)
				}),
				createButton(`incrementB`, () => {
					silo.setState(countAtoms, `b`, (current) => current + 1)
				}),
				createButton(`switchTimeline`, () => {
					setSelectedKey((current) => (current === `a` ? `b` : `a`))
				}),
			)
			Solid.createEffect(() => {
				const key = selectedKey()
				disposeTimeline()
				Solid.createRoot((innerDispose) => {
					disposeTimeline = innerDispose
					const timelineMeta = AS.useTimeline(countHistoryTimelines, key)
					Solid.createEffect(() => {
						setDisplay(atDisplay, `timelineAt`, `${timelineMeta().at}`)
					})
				})
			})
			Solid.onCleanup(() => {
				disposeTimeline()
			})
		}, silo.store)

		getByTestId(host, `incrementA`).click()
		await flush()
		expect(getByTestId(host, `timelineAt`).textContent).toBe(`1`)
		getByTestId(host, `switchTimeline`).click()
		await flush()
		expect(getByTestId(host, `timelineAt`).textContent).toBe(`0`)
		getByTestId(host, `incrementB`).click()
		await flush()
		expect(getByTestId(host, `timelineAt`).textContent).toBe(`1`)

		dispose()
		host.remove()
	})

	it(`offers coordinated transaction travel at a timeline-family head`, async () => {
		const silo = new Silo({
			name: `solid-use-timeline-transaction-head`,
			lifespan: `ephemeral`,
			isProduction: false,
		})
		const countAtoms = silo.atomFamily<number, string>({
			key: `count`,
			default: 0,
		})
		const countHistoryTimelines = silo.timelineFamily<string>({
			key: `countHistory`,
			scope: [scopeFamily(countAtoms, { timelineKey: (countKey) => countKey })],
		})
		const setBothCountsTransaction = silo.transaction<(value: number) => void>({
			key: `setBothCounts`,
			do: ({ set }, value) => {
				set(countAtoms, `a`, value)
				set(countAtoms, `b`, value)
			},
		})
		silo.getState(countAtoms, `a`)
		silo.getState(countAtoms, `b`)
		silo.findTimeline(countHistoryTimelines, `a`)
		silo.findTimeline(countHistoryTimelines, `b`)
		silo.clearTimeline(countHistoryTimelines, `a`)
		silo.clearTimeline(countHistoryTimelines, `b`)

		const { dispose, host } = await mountWithProvider(({ AS, Solid, host }) => {
			const countB = AS.useGetter(countAtoms, `b`)
			const historyB = AS.useTimeline(countHistoryTimelines, `b`)
			const countBDisplay = createDisplay()
			const canUndoDisplay = createDisplay()
			const canRedoDisplay = createDisplay()
			host.append(
				countBDisplay,
				canUndoDisplay,
				canRedoDisplay,
				createButton(`batch`, () => {
					silo.runTransaction(setBothCountsTransaction)(1)
				}),
				createButton(`divergeA`, () => {
					silo.setState(countAtoms, `a`, 2)
				}),
				createButton(`undoTransaction`, () => {
					historyB().undoTransaction?.()
				}),
				createButton(`redoTransaction`, () => {
					historyB().redoTransaction?.()
				}),
			)
			Solid.createEffect(() => {
				const meta = historyB()
				setDisplay(countBDisplay, `countB`, `${countB()}`)
				setDisplay(
					canUndoDisplay,
					`canUndoTransaction`,
					String(meta.undoTransaction !== undefined),
				)
				setDisplay(
					canRedoDisplay,
					`canRedoTransaction`,
					String(meta.redoTransaction !== undefined),
				)
			})
		}, silo.store)

		expect(getByTestId(host, `canUndoTransaction`).textContent).toBe(`false`)
		getByTestId(host, `batch`).click()
		await flush()
		expect(getByTestId(host, `canUndoTransaction`).textContent).toBe(`true`)
		getByTestId(host, `divergeA`).click()
		getByTestId(host, `undoTransaction`).click()
		await flush()
		expect(silo.getState(countAtoms, `a`)).toBe(2)
		expect(getByTestId(host, `countB`).textContent).toBe(`0`)
		expect(getByTestId(host, `canUndoTransaction`).textContent).toBe(`false`)
		expect(getByTestId(host, `canRedoTransaction`).textContent).toBe(`true`)

		getByTestId(host, `redoTransaction`).click()
		await flush()
		expect(silo.getState(countAtoms, `a`)).toBe(2)
		expect(getByTestId(host, `countB`).textContent).toBe(`1`)
		expect(getByTestId(host, `canUndoTransaction`).textContent).toBe(`true`)
		expect(getByTestId(host, `canRedoTransaction`).textContent).toBe(`false`)

		dispose()
		host.remove()
	})
})

describe(`timeline (dynamic)`, () => {
	const scenario = async () => {
		const letterAtom = atom<string>({ key: `letter`, default: `A` })
		const numberAtom = atom<number>({ key: `number`, default: 1 })
		const letterTimeline = timeline({ key: `letter`, scope: [letterAtom] })
		const numberTimeline = timeline({ key: `number`, scope: [numberAtom] })
		const whichTimelineAtom = atom<string>({
			key: `whichTimeline`,
			default: `letter`,
		})
		const timelineSelector = selector<TimelineToken<unknown>>({
			key: `timeline`,
			get: ({ get }) => {
				const whichTimeline = get(whichTimelineAtom)
				return whichTimeline === `letter` ? letterTimeline : numberTimeline
			},
		})
		const mounted = await mountWithProvider(({ AS, Solid, host }) => {
			const Letter = () => {
				const setLetter = AS.useSetter(letterAtom)
				const setNumber = AS.useSetter(numberAtom)
				const setWhichTimeline = AS.useSetter(whichTimelineAtom)
				const letter = AS.useGetter(letterAtom)
				const number = AS.useGetter(numberAtom)
				const currentTimeline = AS.useGetter(timelineSelector)

				const root = document.createElement(`div`)
				const letterDisplay = createDisplay()
				const numberDisplay = createDisplay()
				const atDisplay = createDisplay()
				const lengthDisplay = createDisplay()
				let disposeTimeline: () => void = () => {}
				root.append(
					letterDisplay,
					numberDisplay,
					atDisplay,
					lengthDisplay,
					createButton(`changeLetterButtonB`, () => {
						setLetter(`B`)
					}),
					createButton(`changeNumberButton2`, () => {
						setNumber(2)
					}),
					createButton(`changeTimelineButton`, () => {
						setWhichTimeline((current) =>
							current === `number` ? `letter` : `number`,
						)
					}),
					createButton(`undoButton`, () => {
						const token = currentTimeline()
						undo(token)
					}),
					createButton(`redoButton`, () => {
						const token = currentTimeline()
						redo(token)
					}),
				)
				Solid.createEffect(() => {
					setDisplay(letterDisplay, `${letter()}`)
					setDisplay(numberDisplay, `${number()}`)
				})
				Solid.createEffect(() => {
					const token = currentTimeline()
					disposeTimeline()
					Solid.createRoot((innerDispose) => {
						disposeTimeline = innerDispose
						const tl = AS.useTimeline(token)
						Solid.createEffect(() => {
							const meta = tl()
							setDisplay(atDisplay, `timelineAt`, `${meta.at}`)
							setDisplay(lengthDisplay, `timelineLength`, `${meta.length}`)
						})
					})
				})
				Solid.onCleanup(() => {
					disposeTimeline()
				})
				return root
			}

			host.append(Letter())
		})
		return { ...mounted, letterTimeline }
	}

	it(`displays metadata`, async () => {
		const { dispose, host, letterTimeline } = await scenario()
		const timelineAt = getByTestId(host, `timelineAt`)
		const timelineLength = getByTestId(host, `timelineLength`)
		getByTestId(host, `changeLetterButtonB`).click()
		await flush()
		assert(getByTestId(host, `B`))
		expect(timelineAt.textContent).toEqual(`1`)
		expect(timelineLength.textContent).toEqual(`1`)
		getByTestId(host, `changeTimelineButton`).click()
		await flush()
		expect(timelineAt.textContent).toEqual(`0`)
		expect(timelineLength.textContent).toEqual(`0`)
		getByTestId(host, `changeNumberButton2`).click()
		await flush()
		assert(getByTestId(host, `2`))
		expect(timelineAt.textContent).toEqual(`1`)
		expect(timelineLength.textContent).toEqual(`1`)
		undo(letterTimeline)
		await flush()
		getByTestId(host, `changeTimelineButton`).click()
		await flush()
		expect(timelineAt.textContent).toEqual(`0`)
		expect(timelineLength.textContent).toEqual(`1`)
		dispose()
		host.remove()
	})
})

describe(`useLoadable`, () => {
	test.each([false, true])(
		`keeps retained family values separate when selecting accessors (fallback: %s)`,
		async (withFallback) => {
			const loads = new Map<
				number,
				ReturnType<typeof Promise.withResolvers<string>>
			>()
			const pageAtoms = atomFamily<Loadable<string>, number>({
				key: `page`,
				default: (page) => {
					const load = Promise.withResolvers<string>()
					loads.set(page, load)
					return load.promise
				},
			})
			const pageViewSelectors = selectorFamily<Loadable<string>, number>({
				key: `pageView`,
				get:
					(page) =>
					({ get }) =>
						get(pageAtoms, page),
			})
			let selectPage!: (page: number) => void
			const { host, dispose } = await mountWithProvider(
				({ AS, Solid, host }) => {
					const [selected, select] = Solid.createSignal(1)
					selectPage = select
					const a = withFallback
						? AS.useLoadable(pageViewSelectors, 1, `fallback`)
						: AS.useLoadable(pageViewSelectors, 1)
					const b = withFallback
						? AS.useLoadable(pageViewSelectors, 2, `fallback`)
						: AS.useLoadable(pageViewSelectors, 2)
					Solid.createEffect(() => {
						host.textContent = JSON.stringify(selected() === 1 ? a() : b())
					})
				},
			)
			try {
				loads.get(1)!.resolve(`A`)
				await waitForAsyncState()
				expect(host.textContent).toBe(
					JSON.stringify({ loading: false, value: `A` }),
				)

				selectPage(2)
				await flush()
				expect(host.textContent).toBe(
					JSON.stringify(
						withFallback ? { loading: true, value: `fallback` } : `LOADING`,
					),
				)
				loads.get(2)!.resolve(`B`)
				await waitForAsyncState()
				expect(host.textContent).toBe(
					JSON.stringify({ loading: false, value: `B` }),
				)

				resetState(pageAtoms, 1)
				selectPage(1)
				await flush()
				expect(host.textContent).toBe(
					JSON.stringify({ loading: true, value: `A` }),
				)
				loads.get(1)!.resolve(`A refreshed`)
				await waitForAsyncState()
				expect(host.textContent).toBe(
					JSON.stringify({ loading: false, value: `A refreshed` }),
				)
			} finally {
				dispose()
				host.remove()
			}
		},
	)

	test(`standalone, immediately available without a fallback`, async () => {
		const letterAtom = atom<Loadable<string>>({
			key: `letter`,
			default: `A`,
		})
		const { dispose, host } = await mountWithProvider(({ AS, Solid, host }) => {
			const Letter = () => {
				const letter = AS.useLoadable(letterAtom)
				const root = document.createElement(`div`)
				const child = createDisplay()
				root.append(child)
				Solid.createEffect(() => {
					const value = letter()
					if (value === `LOADING`) {
						setContainerState(root, `loading`)
						return
					}
					setContainerState(root, value.loading ? `loading` : `not-loading`)
					setDisplay(child, `${value.value}`)
				})
				return root
			}
			host.append(Letter())
		})
		assert(getByTestId(host, `not-loading`))
		assert(getByTestId(host, `A`))
		dispose()
		host.remove()
	})

	test(`standalone, without a fallback`, async () => {
		let loadLetter = (_: string): void => {
			throw new Error(`loadLetter not attached`)
		}
		const letterAtom = atom<Loadable<string>>({
			key: `letter`,
			default: () =>
				new Promise((resolve) => {
					loadLetter = (letter: string) => {
						resolve(letter)
					}
				}),
		})
		const { dispose, host } = await mountWithProvider(({ AS, Solid, host }) => {
			const Letter = () => {
				const letter = AS.useLoadable(letterAtom)
				const root = document.createElement(`div`)
				const child = document.createElement(`div`)
				root.append(child)
				Solid.createEffect(() => {
					const value = letter()
					if (value === `LOADING`) {
						setContainerState(root, `loading`)
						child.removeAttribute(`data-testid`)
						child.textContent = `Loading...`
						return
					}
					setContainerState(root, `not-loading`)
					setDisplay(child, `${value.value}`)
				})
				return root
			}
			host.append(Letter())
		})
		assert(getByTestId(host, `loading`))
		loadLetter(`A`)
		await waitForAsyncState()
		assert(getByTestId(host, `not-loading`))
		assert(getByTestId(host, `A`))
		dispose()
		host.remove()
	})

	test(`standalone, with a fallback`, async () => {
		let loadLetter = (_: string): void => {
			throw new Error(`loadLetter not attached`)
		}
		const letterAtom = atom<Loadable<string>>({
			key: `letter`,
			default: () =>
				new Promise((resolve) => {
					loadLetter = (letter: string) => {
						resolve(letter)
					}
				}),
		})
		const { dispose, host } = await mountWithProvider(({ AS, Solid, host }) => {
			const Letter = () => {
				const letter = AS.useLoadable(letterAtom, `Z`)
				const root = document.createElement(`div`)
				const child = createDisplay()
				root.append(child)
				Solid.createEffect(() => {
					const value = letter()
					setContainerState(root, value.loading ? `loading` : `not-loading`)
					setDisplay(child, `${value.value}`)
				})
				return root
			}
			host.append(Letter())
		})
		assert(getByTestId(host, `loading`))
		assert(getByTestId(host, `Z`))
		loadLetter(`A`)
		await waitForAsyncState()
		assert(getByTestId(host, `not-loading`))
		assert(getByTestId(host, `A`))
		dispose()
		host.remove()
	})

	test(`family, without a fallback`, async () => {
		const loadIndex: Record<number, () => void> = {}
		const indexAtoms = atomFamily<Loadable<number[]>, number>({
			key: `index`,
			default: (key) =>
				new Promise((resolve) => {
					loadIndex[key] = () => {
						resolve([1, 2, 3])
					}
				}),
		})
		const { dispose, host } = await mountWithProvider(({ AS, Solid, host }) => {
			const Letter = (): HTMLDivElement => {
				const ids = AS.useLoadable(indexAtoms, 0)
				const root = document.createElement(`div`)
				Solid.createEffect(() => {
					const value = ids()
					if (value === `LOADING`) {
						setContainerState(root, `loading`)
						root.textContent = `Loading...`
						return
					}
					setContainerState(root, `not-loading`)
					fillContainerWithIds(root, value.value)
				})
				return root
			}
			host.append(Letter())
		})
		assert(getByTestId(host, `loading`))
		loadIndex[0]()
		await waitForAsyncState()
		assert(getByTestId(host, `not-loading`))
		assert(getByTestId(host, `1`))
		assert(getByTestId(host, `2`))
		assert(getByTestId(host, `3`))
		dispose()
		host.remove()
	})

	test(`family, with a fallback`, async () => {
		const loadIndex: Record<number, () => void> = {}
		const indexAtoms = atomFamily<Loadable<number[]>, number>({
			key: `index`,
			default: (key) =>
				new Promise((resolve) => {
					loadIndex[key] = () => {
						resolve([1, 2, 3])
					}
				}),
		})
		const { dispose, host } = await mountWithProvider(({ AS, Solid, host }) => {
			const Letter = () => {
				const ids = AS.useLoadable(indexAtoms, 0, [4, 5, 6])
				const root = document.createElement(`div`)
				Solid.createEffect(() => {
					const value = ids()
					setContainerState(root, value.loading ? `loading` : `not-loading`)
					fillContainerWithIds(root, value.value)
				})
				return root
			}
			host.append(Letter())
		})
		assert(getByTestId(host, `loading`))
		loadIndex[0]()
		await waitForAsyncState()
		assert(getByTestId(host, `not-loading`))
		assert(getByTestId(host, `1`))
		assert(getByTestId(host, `2`))
		assert(getByTestId(host, `3`))
		dispose()
		host.remove()
	})

	test(`family, without a fallback, with an error`, async () => {
		const loadIndex: Record<number, () => void> = {}
		const failIndex: Record<number, () => void> = {}
		let throwImmediately = false
		let resolveImmediately = false
		const indexAtoms = atomFamily<Loadable<number[]>, number, Error>({
			key: `index`,
			default: (key) => {
				if (resolveImmediately) return [1, 2, 3]
				if (throwImmediately) throw new Error(`💥`)
				return new Promise((resolve, reject) => {
					loadIndex[key] = () => {
						resolve([1, 2, 3])
					}
					failIndex[key] = () => {
						reject(new Error(`💥`))
					}
				})
			},
			catch: [Error],
		})
		const { dispose, host } = await mountWithProvider(({ AS, Solid, host }) => {
			const Letter = () => {
				const ids = AS.useLoadable(indexAtoms, 0)
				const root = document.createElement(`div`)
				const error = createDisplay()
				root.append(error)
				Solid.createEffect(() => {
					const value = ids()
					if (value === `LOADING`) {
						setContainerState(root, `loading`)
						root.replaceChildren(error)
						error.removeAttribute(`data-testid`)
						error.textContent = `Loading...`
						return
					}
					setContainerState(root, value.loading ? `reloading` : `not-loading`)
					if (value.value instanceof Error) {
						root.replaceChildren(error)
						setDisplay(error, `error`, `Error...`)
						return
					}
					fillContainerWithIds(root, value.value)
					if (value.loading) setContainerState(root, `reloading`)
				})
				return root
			}
			host.append(Letter())
		})
		assert(getByTestId(host, `loading`))
		failIndex[0]()
		await waitForAsyncState()
		assert(getByTestId(host, `not-loading`))
		assert(getByTestId(host, `error`))
		resetState(indexAtoms, 0)
		await flush()
		assert(getByTestId(host, `reloading`))
		loadIndex[0]()
		await waitForAsyncState()
		assert(getByTestId(host, `not-loading`))
		expect(queryByTestId(host, `error`)).toBeNull()
		assert(getByTestId(host, `1`))
		assert(getByTestId(host, `2`))
		assert(getByTestId(host, `3`))
		throwImmediately = true
		resetState(indexAtoms, 0)
		await flush()
		assert(getByTestId(host, `not-loading`))
		assert(getByTestId(host, `error`))
		resolveImmediately = true
		throwImmediately = false
		resetState(indexAtoms, 0)
		await flush()
		assert(getByTestId(host, `not-loading`))
		expect(queryByTestId(host, `error`)).toBeNull()
		assert(getByTestId(host, `1`))
		assert(getByTestId(host, `2`))
		assert(getByTestId(host, `3`))
		dispose()
		host.remove()
	})

	test(`family, with a fallback, with an error`, async () => {
		const loadIndex: Record<number, () => void> = {}
		const failIndex: Record<number, () => void> = {}
		let throwImmediately = false
		let resolveImmediately = false
		const indexAtoms = atomFamily<Loadable<number[]>, number, Error>({
			key: `index`,
			default: (key) => {
				if (resolveImmediately) return [1, 2, 3]
				if (throwImmediately) throw new Error(`💥`)
				return new Promise((resolve, reject) => {
					loadIndex[key] = () => {
						resolve([1, 2, 3])
					}
					failIndex[key] = () => {
						reject(new Error(`💥`))
					}
				})
			},
			catch: [Error],
		})
		const { dispose, host } = await mountWithProvider(({ AS, Solid, host }) => {
			const Letter = () => {
				const ids = AS.useLoadable(indexAtoms, 0, [4, 5, 6])
				const root = document.createElement(`div`)
				const error = createDisplay()
				root.append(error)
				Solid.createEffect(() => {
					const value = ids()
					setContainerState(root, value.loading ? `loading` : `not-loading`)
					const children: HTMLElement[] = []
					if (value.error) {
						setDisplay(error, `error`, `${value.error.message}`)
						children.push(error)
					}
					for (const id of value.value as number[]) {
						const child = document.createElement(`div`)
						setDisplay(child, `${id}`)
						children.push(child)
					}
					root.replaceChildren(...children)
					setContainerState(root, value.loading ? `loading` : `not-loading`)
				})
				return root
			}
			host.append(Letter())
		})
		assert(getByTestId(host, `loading`))
		failIndex[0]()
		await waitForAsyncState()
		assert(getByTestId(host, `not-loading`))
		assert(getByTestId(host, `error`))
		assert(getByTestId(host, `4`))
		assert(getByTestId(host, `5`))
		assert(getByTestId(host, `6`))
		resetState(indexAtoms, 0)
		await flush()
		assert(getByTestId(host, `loading`))
		assert(getByTestId(host, `4`))
		assert(getByTestId(host, `5`))
		assert(getByTestId(host, `6`))
		loadIndex[0]()
		await waitForAsyncState()
		assert(getByTestId(host, `not-loading`))
		expect(queryByTestId(host, `error`)).toBeNull()
		assert(getByTestId(host, `1`))
		assert(getByTestId(host, `2`))
		assert(getByTestId(host, `3`))
		throwImmediately = true
		resetState(indexAtoms, 0)
		await flush()
		assert(getByTestId(host, `not-loading`))
		assert(getByTestId(host, `error`))
		assert(getByTestId(host, `4`))
		assert(getByTestId(host, `5`))
		assert(getByTestId(host, `6`))
		resolveImmediately = true
		throwImmediately = false
		resetState(indexAtoms, 0)
		await flush()
		assert(getByTestId(host, `not-loading`))
		expect(queryByTestId(host, `error`)).toBeNull()
		assert(getByTestId(host, `1`))
		assert(getByTestId(host, `2`))
		assert(getByTestId(host, `3`))
		dispose()
		host.remove()
	})

	test(`preserves loading wrapper identity after an error when fallback is present`, async () => {
		const failIndex: Record<number, () => void> = {}
		const uniqueRefs: unknown[] = []
		const indexAtoms = atomFamily<Loadable<number[]>, number, Error>({
			key: `index`,
			default: (key) =>
				new Promise((_, reject) => {
					failIndex[key] = () => {
						reject(new Error(`💥`))
					}
				}),
			catch: [Error],
		})
		const { dispose, host } = await mountWithProvider(({ AS, Solid, host }) => {
			const Letter = () => {
				const ids = AS.useLoadable(indexAtoms, 0, [4, 5, 6])
				const stableIds = Solid.createMemo(() => ids())
				const root = document.createElement(`div`)
				Solid.createEffect(() => {
					uniqueRefs.push(stableIds())
				})
				Solid.createEffect(() => {
					const value = ids()
					setContainerState(root, value.loading ? `loading` : `not-loading`)
					fillContainerWithIds(root, value.value)
				})
				return root
			}
			host.append(Letter())
		})
		expect(uniqueRefs).toHaveLength(1)
		failIndex[0]()
		await waitForAsyncState()
		expect(uniqueRefs).toHaveLength(2)
		resetState(indexAtoms, 0)
		await flush()
		expect(uniqueRefs).toHaveLength(3)
		resetState(indexAtoms, 0)
		await flush()
		expect(uniqueRefs).toHaveLength(3)
		assert(getByTestId(host, `loading`))
		assert(getByTestId(host, `4`))
		assert(getByTestId(host, `5`))
		assert(getByTestId(host, `6`))
		dispose()
		host.remove()
	})

	test(`referential identity`, async () => {
		const uniqueRefs: unknown[] = []
		const loaders: ((letter: string) => void)[] = []
		function loadLetter(...params: string[]) {
			for (const letter of params) {
				loaders.shift()?.(letter)
			}
		}
		const letterAtom = atom<Loadable<string>, Error>({
			key: `letter`,
			default: () =>
				new Promise<string>((resolve) => {
					loaders.push((letter: string) => {
						resolve(letter)
					})
				}),
			catch: [Error],
		})
		const { dispose, host } = await mountWithProvider(({ AS, Solid, host }) => {
			const Letter = () => {
				const letter = AS.useLoadable(letterAtom)
				const root = document.createElement(`div`)
				const child = createDisplay()
				const stableLetter = Solid.createMemo(() => letter())
				root.append(child)
				Solid.createEffect(() => {
					uniqueRefs.push(stableLetter())
				})
				Solid.createEffect(() => {
					const value = letter()
					if (value === `LOADING`) {
						setContainerState(root, `loading`)
						child.removeAttribute(`data-testid`)
						child.textContent = `Loading...`
						return
					}
					setContainerState(root, value.loading ? `loading` : `not-loading`)
					if (value.value instanceof Error) {
						setDisplay(child, `error`, value.value.message)
					} else {
						setDisplay(child, `${value.value}`)
					}
				})
				return root
			}
			host.append(Letter())
		})
		assert(getByTestId(host, `loading`))
		expect(uniqueRefs).toHaveLength(1)
		loadLetter(`A`)
		await waitForAsyncState()
		assert(getByTestId(host, `not-loading`))
		assert(getByTestId(host, `A`))
		expect(uniqueRefs).toHaveLength(2)
		resetState(letterAtom)
		resetState(letterAtom)
		await waitForAsyncState()
		assert(getByTestId(host, `loading`))
		assert(getByTestId(host, `A`))
		expect(uniqueRefs).toHaveLength(3)
		loadLetter(``, `C`)
		await waitForAsyncState()
		assert(getByTestId(host, `not-loading`))
		assert(getByTestId(host, `C`))
		expect(uniqueRefs).toHaveLength(4)
		setState(letterAtom, `D`)
		await waitForAsyncState()
		assert(getByTestId(host, `not-loading`))
		assert(getByTestId(host, `D`))
		expect(uniqueRefs).toHaveLength(4)
		dispose()
		host.remove()
	})
})

describe(`useJSON`, () => {
	it(`reads the json value of a mutable atom`, async () => {
		const numbersAtom = mutableAtom<UList<number>>({
			key: `numbers`,
			class: UList,
		})
		const { dispose, host } = await mountWithProvider(({ AS, Solid, host }) => {
			const Numbers = () => {
				const numbers = AS.useJSON(numbersAtom)
				const root = document.createElement(`div`)
				const display = createDisplay()
				root.append(display)
				Solid.createEffect(() => {
					setDisplay(display, JSON.stringify(numbers()))
				})
				return root
			}
			host.append(Numbers())
		})
		setState(numbersAtom, (current) => current.add(1).add(2))
		await flush()
		assert(getByTestId(host, `[1,2]`))
		dispose()
		host.remove()
	})

	it(`reads the json value of a mutable atom family member`, async () => {
		const numbersAtoms = mutableAtomFamily<UList<number>, string>({
			key: `numbers`,
			class: UList,
		})
		const { dispose, host } = await mountWithProvider(({ AS, Solid, host }) => {
			const Numbers = () => {
				const numbers = AS.useJSON(numbersAtoms, `family`)
				const root = document.createElement(`div`)
				const display = createDisplay()
				root.append(display)
				Solid.createEffect(() => {
					setDisplay(display, JSON.stringify(numbers()))
				})
				return root
			}
			host.append(Numbers())
		})
		setState(numbersAtoms, `family`, (current) => current.add(3).add(4))
		await flush()
		assert(getByTestId(host, `[3,4]`))
		dispose()
		host.remove()
	})
})
