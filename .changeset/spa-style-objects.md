---
"@atom.io/spa": patch
---

Breaking: the style prop now takes a typed object keyed by dashed CSS property names, including custom properties, instead of a CSS string. SPA writes and removes only the declarations the object owns, so declarations set by script survive reactive style changes, and server rendering serializes the object with the same validation the browser applies. The @atom.io/spa/style entry point and its style: bindings are removed, and CapabilityBinding.update now receives the declarations a style change replaced instead of the previous style string.
