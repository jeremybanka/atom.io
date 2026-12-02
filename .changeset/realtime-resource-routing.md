---
"@atom.io/realtime": patch
"atom.io": patch
---

Add transport-independent resource membership with authorization, revocation, reference-counted joins, and restoration after reconnect. Support Durable Object WebSocket hibernation and SQLite-backed Mosaic checkpoint retention for bounded Domains. Idle WebSocket peers resume their authorized memberships, and bounded SQLite checkpoint admission reserves staging space for reclamation.
