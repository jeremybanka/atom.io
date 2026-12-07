---
"@atom.io/devtools": minor
---

Breaking: devtools bundles the SPA it renders with, and @atom.io/spa becomes an optional peer. That peer now names the SPA versions whose applications can host the AtomIODevtools and Ecology components (0.0.10 or later), not the SPA devtools runs on, so applications on any supported SPA version can mount the latest devtools, as React applications do. Each component renders one host element through the application's SPA, and devtools mounts its own root over the inspected store. The components now return a plain host element descriptor instead of SpaElement and no longer run in the application's SPA scope. Applications without SPA no longer install it for devtools, and SPA applications bundle devtools' SPA separately from their own.
