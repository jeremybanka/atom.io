# @atom.io/devtools

## 0.4.0

### Minor Changes

- 1916e1f: The optional React integration now requires @atom.io/react 0.4.

## 0.3.0

### Minor Changes

- 5d3a413: Breaking: devtools bundles the SPA it renders with, and @atom.io/spa becomes an optional peer. That peer now names the SPA versions whose applications can host the AtomIODevtools and Ecology components (0.0.10 or later), not the SPA devtools runs on, so applications on any supported SPA version can mount the latest devtools, as React applications do. Each component renders one host element through the application's SPA, and devtools mounts its own root over the inspected store. The components now return a plain host element descriptor instead of SpaElement and no longer run in the application's SPA scope. Applications without SPA no longer install it for devtools, and SPA applications bundle devtools' SPA separately from their own.

### Patch Changes

- 9309e94: Upgrade to Motion 15 and adapt SPA layout animations to its shared renderer. SPA consumers using the optional Motion integration must now install Motion 15.

## 0.2.3

### Patch Changes

- 0a04c9d: Support `@atom.io/react` 0.3 alongside 0.2.1 in the React Devtools integration.

## 0.2.2

### Patch Changes

- aa84da2: Focus the Ecology graph and press Shift+R to toggle a slow orbit around the current camera target.
- bea203f: Add an experimental Ecology Page view for local SPA development roots. Pass inspectEcologyPage from @atom.io/devtools/ecology as the inspectPage option to render or hydrate to explore the page's visual layers and trace live component subscriptions. Related states show live observer counts alongside the component trace. Range sliders, number fields, checkboxes, and radio buttons display their current state in the projection.
- b4d56b0: Show the live observer count on Ecology state cards when the defining core supports subscription notifications. Open the eye in a state’s editor row to evaluate it and attach an experimental devtools observer, then close the eye to release it.

## 0.2.1

### Patch Changes

- e7a5fbe: Show transactions, timelines, and expandable timeline families in local and remote Ecology. Press Enter or use the caret to open history in the editor and the 3D graph. Transaction outcomes extend below their node, with timeline events above for past steps and below for future steps. History flyouts and their connecting lines animate on expansion, collapse, and cursor changes. Icon controls undo and redo timeline steps when the store allows control. Give atoms, selectors, transactions, and timelines distinct hue ranges. Dashed lines connect transaction outcomes to affected states. Dotted lines connect timelines to their scopes and timeline events to affected states and matching retained outcomes. History cards keep their routes while clustered around their parent. Hover or select an individual history entry to highlight it in both the graph and editor. Transaction outcomes use compact summaries with write counts and show the state changes first when opened. Compare array, object, map, and set snapshots side by side with changed entries highlighted and scrollable previews for large values. Align shifted array items, keep distant edits reachable, and show when large comparisons can miss changes. Preserve Map and Set iteration order, distinguish object keys by reference, and reveal meaningful differences in nested values, long text, and transaction metadata. Search by primitive type or key and see empty timeline families as soon as they are registered. Timeline events now open as compact rows with scoped before and after diffs, a clear current position, and a preview of the next undo range. Preview each timeline change at a glance, with inline diffs for short values and summaries for larger changes. Follow retained transaction outcomes from the event heading in either timeline view.
- 8238146: Show color-matched atom, selector, and family icons in the Ecology node editor and on 3D graph cards.
- 5cc6630: Ship the standalone Devtools browser viewer and atom-io-devtools CLI for authenticated control of running Node applications over WebSockets.

## 0.2.0

### Minor Changes

- 0d76b55: Require atom.io 0.54.14 or newer in the 0.54 series for the new introspection APIs. The remote panel and store owner must use the same devtools protocol version.

### Patch Changes

- 801ed80: Fix Reset view in Ecology so it restores the default camera framing. Remove Fit and manual Refresh from the toolbar. Ecology continues to update automatically as the store changes.
- 0d76b55: Inspect multiple local and remote stores in the SPA debugger with a responsive store popover that groups targets under Local and Remote. Remote stores support browser MessagePort and custom transports for state, transactions, timelines, and the observed dependency graph. Connections send one initial snapshot and then incremental updates. Exposure is off by default, with explicit inspection and control modes and a separate opt-in for production. Development-only recipes for imperative and React mounting keep the debugger and its assets out of production browser builds.

## 0.1.2

### Patch Changes

- 7906f1b: Add contextual controls to expand or collapse the selected family and clear the selection directly from the Ecology graph. Animate the space shared by the map and editor when the editor content changes in narrow layouts, keeping the floor grid visible through the transition.

  Show miniature layout previews in the debugger snap palette and add left and right two-thirds layouts to the palette and bottom-edge drag zones.

## 0.1.1

### Patch Changes

- 0e097d2: Keep a muted completion check on resolved Loadables in Ecology until they load again or fail. Add reset buttons for writable states and replace editor action text with centered, labeled icons. Make expanded families easier to follow in 3D with thicker connections that highlight when you select the family or one of its members. Show a full-row preview when dragging an array member to reorder it.

## 0.1.0

### Minor Changes

- 3fa983c: Rename @atom.io/spa-devtools to @atom.io/devtools and retire @atom.io/react-devtools. React apps can migrate to the shared debugger’s React adapter. Ecology is the first and default tab and provides the debugger’s search. Remove the Ecology row details disclosure, fix JSON value recasting, and drag array items into order or move them with Alt+Up and Alt+Down.

### Patch Changes

- 17c5e05: Embed the live 3D Ecology explorer through @atom.io/devtools/ecology. The Ecology component and mountEcology render the graph, search, and state editor inline against an explicit store.

## 0.0.0

- Initial publish under the new package name.

The history below was published as `@atom.io/spa-devtools`.

## 0.2.1

### Patch Changes

- 12791c0: Match the static BrandMark to the initial Three.js frame so the compact mark and splash keep their framing and shading when the animation loads.

## 0.2.0

### Minor Changes

- a6e49ba: Add passive cache inspection and batched store observation to atom.io/introspection. Ecology now updates its graph and editor as the application evaluates, writes or resolves state. Changed cards flash briefly and respect reduced motion. This release of spa-devtools requires atom.io 0.54.11 or newer within the 0.54 series. Ecology cards show richer cached-value previews, caught-error indicators, and timed feedback for Futures that resolve or change fate.

### Patch Changes

- ca14db4: Animate Ecology’s dependency arrows when the camera-facing routing solver changes ports, keeping arrowheads attached to their cards and respecting reduced motion.
- 3b699b6: Make the Devtools window backgrounds slightly translucent so the page behind the debugger shows through.

## 0.1.0

### Minor Changes

- 42ec161: Require @atom.io/spa >=0.0.10 <0.1.0. Add mountAtomIODevtools and the optional @atom.io/spa-devtools/react adapter, following the inspected application store with idempotent cleanup. Extend window controls with resizing, snap layouts, saved positions and a draggable minimized logo. Refine compact light/dark editors and bundle Theia fonts.

### Patch Changes

- 0e5eb6a: Add ranked search across atoms, selectors, transactions, timelines and ecology using captured metadata, cached primitive values and existing history without evaluating dormant state or moving undo/redo. Expose bounded ecology snapshots and observed-root tracing, and preserve live editor drafts while searching and navigating.
- 43279be: Add an Ecology tab with an orbitable Three.js dependency graph, including expandable families, stable node colors and upstream/downstream selection highlighting. Pair cached-value cards with a responsive inline editor, linked hover states and transitions that respect reduced motion. Generate uncached values explicitly, retain compact graph context while filtering, and provide search and help dialogs.

## 0.0.8

### Patch Changes

- 9bcf94e: Restore controlled input values and checked states after edits, reapply select values after option changes, and preserve numerically equivalent number-input text. Make onChange follow edits for text/range inputs and textareas, bubble onFocus/onBlur through focusin/focusout, remove null reflected attributes, and focus newly mounted autoFocus elements.

  Restore radio groups across roots even when a change handler stops propagation.

  Keep debugger property-name drafts editable until blur before committing a rename, and preserve incomplete numeric edits such as a trailing decimal point.
- e0e4123: Refresh component-only JSX modules during Vite development by remounting affected DOM and scene roots against their original atom.io stores, preserving persistent atoms, families, and timeline history across edits. Release old subscriptions, listeners, refs, and cleanup callbacks, recover failed hot setups without losing the store, and retain independent Astro island stores. Reload state definitions and unsafe module boundaries, preserve authored source maps, and omit hot registration from production application bundles.
- 8775063: Add the SPA Root boundary for subtree store, ID prefix, capability, and error handler overrides. DOM and scene children share the enclosing root's scheduler and borrow the selected store. Server rendering and hydration use the same scope rules.
- a24cc8f: Use atom.io Canonical values as SPA keys in DOM and scene trees. Components can read the original key through props.key and bind family hooks to it during setup. Changing a key replaces the instance in any position, and equal tuple keys preserve it. Null is now a key, undefined remains positional, and numeric keys compare separately from strings. Duplicate sibling keys now also throw in production DOM builds.

  Keep lazy key expressions in the same props object as data attributes. Capture this once per enclosing function across JSX attributes, nested arrows, and receiver tags, preserving the receivers of nested normal functions and methods. Reject direct await and yield expressions in lazy attributes with an error naming the attribute. Direct DOM component and root output track identity when a key property is present at mount, including an initial undefined value. Keyless direct spreads update data props without allocating a reactive child collection.
- 515cede: Insert new DOM child records at their intended position so keyed list insertions and conditional sibling type changes leave existing rows attached, preserving scroll, focus, animations, and embedded content. Track prior record positions directly to avoid quadratic index lookup when retiring rows.
- f3ea3aa: Add onCommit for tracked measurements and other work that needs the updated DOM or scene. Callbacks run after refs and renderer writes within the same flush, clean up with their owner, and can schedule another round of updates before paint.

## 0.0.7

### Patch Changes

- 5bde2f5: Extend the optional Motion capability with motion:layout and motion:layoutId for HTML position/size projection and root- and group-scoped shared identities, with observed resizing, reduced motion, and deterministic cleanup. Use one motionCapability registration for animated properties, exits, and layout; layoutId enables projection implicitly. Coordinate measurement through generic capability update boundaries, document readiness-marker handoff and ownership, and refresh the base-runtime size budget and generated reports.

## 0.0.6

### Patch Changes

- 934e565: Add an optional Floating UI capability that positions HTML overlays with CSS translate and composes with Motion transforms on the same element, including automatic position updates and cleanup through retained exits. Reactive inline style changes preserve positioning and Motion values, and pending overlays stay hidden against author !important visibility rules until their first position resolves.

  Refresh the debugger's generated serving-size documentation for the updated SPA runtime.
- 48e8271: Preserve component and element defaults through nested prop spreads by reporting only properties present in a current source, while retaining lazy updates and explicit undefined overrides. Refresh the generated SPA and devtools browser bundle size reports.

## 0.0.5

### Patch Changes

- ffbb22d: Simplify the SPA setup examples to a single counter, present Astro before Vite, and show only the setup each framework requires. Remove unrelated lifecycle helpers, slots, initial props, and custom stores from the Astro counter, and keep the point example focused on reactive state. Use ordinary .tsx component filenames throughout the SPA exhibits, debugger setup, and Astro starter. The Astro integration now compiles .tsx and .jsx files by default; applications using multiple JSX renderers must use include to select their SPA component directories.
- 90f634c: Rework SPA documentation around the Astro starter, dedicated Astro and Vite guides, and focused rendering and hook examples. Move Astro request collection, streaming sidecar delivery, and ordinary browser harvesting into resumability so plain Astro constants and atom defaults use the same host without a special store bridge. Keep async JSX rendering and private-store lifetime binding in SPA, and attach seeds to each island’s HTML so shared cached reads hydrate in either order. Explain siloized islands with a focused example and document private-scope disposal on unmount, persisted islands, and shared page lifetimes. Remove the Resumption wrapper, deferred children, preparation callbacks, and preload lists from the starter and SPA guides while preserving explicit collection scopes and original producer errors. Use state.ts and a stock-counting workflow with persistent saves and conflict detection. Place “you don’t need useEffect” last in Patterns and refresh affected bundle measurements.
- 8b43951: Rename the public VNode type to SpaElement and Child to Children. Update type imports and annotations to the new names; JSX.Element aliases SpaElement, and Component returns Children. Children retains the same recursive union of renderable values, readonly arrays, and accessors, and SpaElement retains the same type and props fields. Update the documentation, examples, Astro starter, and SPA devtools; the devtools now require @atom.io/spa 0.0.5 or newer within the 0.0.x release line for these type exports.

## 0.0.4

### Patch Changes

- 72d951d: Adapt the debugger to SPA's `useGetter` and direct timeline controls, with atom-based getter/setter binding names. Require `@atom.io/spa >=0.0.4 <0.2.0`; earlier releases lack these hook APIs.

## 0.0.3

### Patch Changes

- b1aa735: Support declarative `motion:exit` across DOM, Konva, and Three.js with retained subtree ownership, nested exit coordination, keyed re-entry, reduced-motion completion, and suspended interaction and reactive work during exits. Keep renderer infrastructure running until animation completion and preserve immediate root disposal. Preserve numeric tween momentum on interrupted re-entry and repeated toggles with a braking and return curve. Add runnable motion examples under the SPA package with recorded visual traces and sequence exports, shared by a thin website host. Document exit semantics and update published bundle measurements for the small base lifecycle hooks; the retention coordinator remains behind the optional Motion entrypoint. Separate retained Three.js resource ownership from active Mesh attachment slots, and cancel pending and active Konva drags during logical removal, restoring draggable settings on re-entry.
- b7becbd: Let each selector own its root subscriptions and release them when its actual subscriber map becomes empty. Keep shared selectors active until their last consumer unsubscribes, and notify subscribers of readonly and writable held selectors when their source atoms change. Preserve dynamic dependency tracking and settled transaction notifications.

  SPA now requires atom.io ^0.54.4 for state subscription cleanup during Astro bootstrap.

  Refresh the generated browser bundle size reports after the selector notification fixes.

## 0.0.2

### Patch Changes

- 9565f6d: Replace Babel in the JSX compiler with Oxc's native parser and source-preserving transforms, retaining reactive props, lazy children, live spreads, and Astro component detection. Refresh the debugger bundle measurements for the new compiler output.
- 1f43188: Add optional Konva, Three.js, and Motion entrypoints to SPA, with root-scoped motion:* attributes for spring and tween animations, hover and tap states, shared scene ownership, and resource cleanup. Graphics and animation engines remain optional peers and are excluded from base application bundles. Three.js now supports raycast pointer events, bubbling, capture, click detection, and motion hover/tap bindings. Preserve borrowed Mesh resources and complete native transform baselines when motion bindings are removed.

## 0.0.1

### Patch Changes

- 138c640: Introduce @atom.io/spa-devtools with the AtomIODevtools component and a separate CSS export. Inspect and edit state in the selected store, browse state and timeline families, review transaction logs, and control undo/redo. Preserve the compact row layout, light and dark themes, draggable panel, minimized control, and saved panel settings. Validate JSON edits before opening write operations and release inspector-owned state and subscriptions on cleanup.

  Ship MPL-2.0-or-later licensing, tsdown output with packaged CSS, built-package consumer checks, 100% source coverage gates, and application serving-size reports that include SPA and atom.io.
