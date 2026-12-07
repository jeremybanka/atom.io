---
"@atom.io/devtools": minor
---

Breaking: @atom.io/spa is now a runtime dependency of devtools instead of a peer. SPA applications on any SPA version can mount AtomIODevtools and Ecology, as React applications do: the component renders one host element through the application's SPA, and devtools mounts its own root over the inspected store with its own SPA. The components now return a plain host element descriptor instead of SpaElement and no longer run in the application's SPA scope. Applications without SPA no longer install it themselves, and an application on a different SPA version bundles two SPA copies. Devtools now uses SPA style objects internally.
