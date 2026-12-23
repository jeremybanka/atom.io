---
"atom.io": patch
---

Selectors now see earlier writes in the same transaction. Nested selectors first read during a transaction continue to update after it commits or rolls back.
