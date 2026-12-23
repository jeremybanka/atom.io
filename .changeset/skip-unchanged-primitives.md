---
"atom.io": patch
---

Pure selectors and selector families now skip subscriber callbacks when a dependency changes and the recomputed primitive is equal to the previous value under `Object.is`. Selectors still track changes to their dependencies. Objects and functions continue to notify even when their references stay the same.
