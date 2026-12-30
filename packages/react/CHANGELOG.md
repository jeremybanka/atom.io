# @atom.io/react

## 0.4.0

### Minor Changes

- 1916e1f: The React and Solid bindings now require atom.io 0.54. Applications using atom.io 0.53 should upgrade the SDK before upgrading their bindings.

## 0.3.1

### Patch Changes

- aab21f2: Move the You don't need useEffect guide to `/docs/you-dont-need-use-effect`, redirect its previous URL, and update the link in the React package README.

## 0.3.0

### Minor Changes

- 0a04c9d: Rename `useO` to `useValue` in React and `useGetter` in Solid. Rename `useI` to `useSetter` and `useTL` to `useTimeline` in both packages. The old exports have been removed. Add `useStore`, `useTransaction`, and `useDisposal` to access the current store, run typed transactions, and dispose family members in that store.

## 0.2.1

### Patch Changes

- 4349006: Scope React `useLoadable` retention to the selected state in its store. Switching family keys or tokens uses that member's previous settled value during refresh, or the current fallback or `"LOADING"` if it has none. Preserve same-member refresh and caught-error retry behavior, support `null` fallbacks, and document retention and error handling, including the fixed-member accessor behavior in Solid and SPA.

## 0.2.0

### Minor Changes

- a51693d: **Breaking:** `useAtomicRef` now publishes `null` to its previous atom when the component unmounts or its target state or store changes. Consumers must handle detachment rather than rely on a retained DOM node; atom effects can use this transition to release attached resources. Host changes are published after commit, while unchanged hosts are not republished. Cleanup skips members that have already been disposed. The hook does not automatically dispose atoms.

### Patch Changes

- a51693d: Add the standalone “against useEffect” guide with twenty paired React and atom.io exhibits, React judgments, and state ownership guidance, explicitly preserving `useLayoutEffect` for layout work. Link the guide from the React package docs and include it in the agent documentation corpus.

## 0.1.0

### Minor Changes

- bb1d8de: Release the standalone React bindings at 0.1.0. Replace imports from `atom.io/react` with `@atom.io/react`; the exports and behavior are unchanged. Install alongside React 18 or 19 and `atom.io` matching `^0.53.3 || ^0.54.0`.

  Generate the package README from MDX with shared branding, package badges, source-backed installation and usage examples, and JavaScript bundle reports.

  Own the integration's behavior tests and consumer fixtures in this package, with a 100% public coverage threshold and an independent Recoverage history. Check packed bindings against frozen React 18 and 19 environments using both the released and coordinated SDK.
