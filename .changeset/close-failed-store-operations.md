---
"atom.io": patch
---

State updates now finish notifying subscribers and release queued writes when an effect, subscriber or selector throws. A single observer error still reaches the caller directly. Multiple observer errors are reported together in an `AggregateError`.
