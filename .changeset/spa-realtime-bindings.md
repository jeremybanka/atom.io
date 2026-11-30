---
"@atom.io/realtime": patch
"atom.io": patch
---

Add `@atom.io/realtime/spa` to subscribe to shared atoms, publish under a write lease, and bind realtime client services to a SPA component’s store and lifetime.

Prepare lease state in isolated stores for headless, React, and SPA clients. Rigid subscriptions now report an error when two stores try to share the same socket and subscription key.
