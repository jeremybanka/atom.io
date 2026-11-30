---
"@atom.io/react": minor
"@atom.io/solid": minor
---

Rename `useO` to `useValue` in React and `useGetter` in Solid. Rename `useI` to `useSetter` and `useTL` to `useTimeline` in both packages. The old exports have been removed. Add `useStore`, `useTransaction`, and `useDisposal` to access the current store, run typed transactions, and dispose family members in that store.
