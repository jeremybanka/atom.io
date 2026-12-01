---
"@atom.io/realtime": patch
"atom.io.fyi": patch
"atom.io": patch
---

Add validated, authorized commands with bounded process-local duplicate handling, correlated submission receipts, and explicit protocol admission helpers. Support a separate wire schema for transformed command results and preserve the server's settled value. Preserve guarded socket identity across reconnect and prevent removed listeners from receiving queued validation results.
