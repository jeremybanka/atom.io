---
"@atom.io/devtools": minor
---

Breaking: devtools bundles its own @atom.io/spa instead of requiring it as a peer. SPA applications on any SPA version can mount AtomIODevtools and Ecology, as React applications do: the component renders one host element through the application's SPA, and devtools mounts its own root over the inspected store. The components now return a plain host element descriptor instead of SpaElement and no longer run in the application's SPA scope. Applications no longer install SPA for devtools, and SPA applications bundle devtools' SPA separately from their own.
