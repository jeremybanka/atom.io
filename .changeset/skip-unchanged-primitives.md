---
"atom.io": patch
---

Pure selectors and selector families can opt into `skipUnchangedPrimitives` to skip subscriber callbacks when recomputation returns the same primitive according to `Object.is`. Dependencies still update and existing selectors keep their current notification behavior.
