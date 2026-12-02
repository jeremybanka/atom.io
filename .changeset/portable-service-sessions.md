---
"@atom.io/realtime": patch
"atom.io": patch
---

Track authenticated sessions across socket replacement, negotiate protocol versions before connecting services, and enforce configurable service and schema validation limits. Registries bound registered sessions globally and per actor. Connection-scoped authentication keeps its existing uncapped behavior unless the host opts into a registry.
