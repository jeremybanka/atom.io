<!-- Generated from README.mdx. Run pnpm readme:write to update. -->

<div align="center"><img alt="atom.io logo" src="https://raw.githubusercontent.com/jeremybanka/atom.io/main/apps/atom.io.fyi/public/favicon.png" width="160" height="160"></div>

<h1 align="center"><code>atom.io</code></h1>

```sh
npm i atom.io

```

<p align="center"><a aria-label="NPM version" href="https://www.npmjs.com/package/atom.io"><img alt="NPM Version" src="https://img.shields.io/npm/v/atom.io?style=for-the-badge"></a><a aria-label="Dependencies 0" href="https://www.npmjs.com/package/atom.io"><img alt="Dependencies 0" src="https://img.shields.io/badge/dependencies-0-0?style=for-the-badge"></a><a aria-label="Coverage" href="https://recoverage.cloud/"><img alt="Coverage" src="https://img.shields.io/endpoint?url=https%3A%2F%2Frecoverage.cloud%2Fshields%2F665Gbgm4N5b47w7qpruIa%2Fatom.io"></a><a aria-label="Types" href="https://www.npmjs.com/package/atom.io"><img alt="Types" src="https://img.shields.io/npm/types/atom.io?style=for-the-badge"></a></p>

<h3 align="center">Versatile state engine for TypeScript applications.</h3>

<h3 align="center"><a href="https://atom.io.fyi">📖 Read the docs at atom.io.fyi</a></h3>

<h4 align="center"><i>Or read them right from your hard drive.</i></h4>

## Bundle size

Package export sizes include complete runtime export surfaces.

Usage example sizes bundle their entry files and tree-shake unused exports.

Sizes are exact minified and level-9 gzip JavaScript byte counts. Declarations, source maps, CSS, and other assets are excluded. Peer dependencies stay external, and shared modules are counted once per bundle.

### Package exports

| Import                            | Minified JS |  Gzip JS |
| --------------------------------- | ----------: | -------: |
| `atom.io`                         |    84,493 B | 23,336 B |
| `atom.io/experiments/realms`      |    74,023 B | 20,743 B |
| `atom.io/foundations/canonical`   |       500 B |    302 B |
| `atom.io/foundations/entries`     |       243 B |    177 B |
| `atom.io/foundations/enumeration` |       214 B |    183 B |
| `atom.io/foundations/future`      |       697 B |    377 B |
| `atom.io/foundations/json`        |       602 B |    377 B |
| `atom.io/foundations/junction`    |     9,349 B |  2,531 B |
| `atom.io/foundations/overlays`    |     3,991 B |  1,033 B |
| `atom.io/foundations/subject`     |       593 B |    316 B |
| `atom.io/foundations/type-utils`  |       604 B |    371 B |
| `atom.io/internal`                |    85,355 B | 23,852 B |
| `atom.io/introspection`           |    61,780 B | 17,236 B |
| `atom.io/testing`                 |    17,536 B |  5,033 B |
| `atom.io/transceivers/o-list`     |     7,337 B |  2,122 B |
| `atom.io/transceivers/u-list`     |     2,144 B |    896 B |
| `atom.io/web`                     |       757 B |    418 B |

### Usage examples

| Recipe                     | Entry                                      | Minified JS |  Gzip JS |
| -------------------------- | ------------------------------------------ | ----------: | -------: |
| Core (for example, an LSP) | `tonnage-recipes/core.ts`                  |    49,142 B | 13,945 B |
| React app                  | `tonnage-recipes/react-app.ts`             |    60,179 B | 17,730 B |
| Realtime React client      | `tonnage-recipes/realtime-react-client.ts` |   109,086 B | 32,341 B |
| Realtime server            | `tonnage-recipes/realtime-server.ts`       |   108,620 B | 30,988 B |

Report maintained with [tonnage](https://github.com/jeremybanka/tonnage).

🤖 Are you a robot? Great news! `atom.io` ships easy-to-grep documentation right
alongside its SDK. After installing, start with `node_modules/atom.io/AGENTS.md`.
It points to official sources in `node_modules/atom.io/docs/agent/` containing
concepts, setup guides, and best-practices, backed up by source-linked examples.
It's the exact same content on atom.io.fyi, just without the angle-brackets.
