# @atom.io/spa

## 0.0.19

### Patch Changes

- 304b431: Preserve content written by a ref to an element with no JSX children when the surrounding expression runs again.

## 0.0.18

### Patch Changes

- bbedf58: Support Three.js 0.188 and its matching type declarations alongside 0.187 in SPA graphics integrations.

## 0.0.17

### Patch Changes

- aab21f2: Support resumability 0.0.4 as a peer dependency.

## 0.0.16

### Patch Changes

- 9309e94: Upgrade to Motion 15 and adapt SPA layout animations to its shared renderer. SPA consumers using the optional Motion integration must now install Motion 15.
- 6222a6f: Add an optional CapabilityBoundary for libraries to register the capabilities they need while preserving the application's inherited capability instances and options.
- 5d3a413: Breaking: the style prop now takes a typed object keyed by dashed CSS property names, including custom properties, instead of a CSS string. SPA writes and removes only the declarations the object owns, so declarations set by script survive reactive style changes, and server rendering serializes the object with the same validation the browser applies. The @atom.io/spa/style entry point and its style: bindings are removed, and CapabilityBinding.update now receives the declarations a style change replaced instead of the previous style string.

## 0.0.15

### Patch Changes

- b8bc610: Add an optional CSS presence capability for skipping initial entrance animations and retaining keyed DOM subtrees through CSS exits without the Motion peer.
- 9a934fe: Warn in development when a controlled field restores an edit and its controlling prop has stayed constant, including when a component wrapper always attaches a change handler.
- c2edf82: Add an HTML/Vite Storybook host that mounts SPA components, updates reactive props from Storybook Controls, and disposes the root when the story leaves the preview.
- 185e602: Add optional per-property inline style bindings for SPA DOM elements so reactive styles can coexist with script-owned declarations.
- ea319ff: Add a reactive mapChildren helper under @atom.io/spa/children for wrapping and indexing children while preserving keyed identity. Document how component libraries can reach their own mounted wrapper elements through refs.
- 8260e36: Export the ForwardableProps utility type so components can opt into accepting explicit undefined for their optional props when used with exactOptionalPropertyTypes.

## 0.0.14

### Patch Changes

- 06be148: Preserve native Transformer handles during scene reconciliation and document Stage ownership, cache rebuilding, and gesture cleanup during Vite edits.
- 697b75e: Refresh edited scene children under their mounted host during Vite development, preserving surrounding DOM, focus, and store state across edits and failed setups.
- bcf6695: Preserve host-installed Three scene objects when rebuilding JSX children and document Canvas, camera, controls, and resource ownership during Three scene edits in Vite.

## 0.0.13

### Patch Changes

- bea203f: Add an experimental Ecology Page view for local SPA development roots. Pass inspectEcologyPage from @atom.io/devtools/ecology as the inspectPage option to render or hydrate to explore the page's visual layers and trace live component subscriptions. Related states show live observer counts alongside the component trace. Range sliders, number fields, checkboxes, and radio buttons display their current state in the projection.

## 0.0.12

### Patch Changes

- 12791c0: Match the static BrandMark to the initial Three.js frame so the compact mark and splash keep their framing and shading when the animation loads.

## 0.0.11

### Patch Changes

- e16db40: Accept resumability 0.0.3 alongside 0.0.2 as an optional peer dependency.

## 0.0.10

### Patch Changes

- 0e5eb6a: Add the optional animated BrandMark component with @atom.io/spa/brand, @atom.io/spa/brand/css and @atom.io/spa/brand/model entrypoints. Add PointLight and line components to Three.js, plus renderWhen and onError Canvas props for skipping idle draws and handling renderer-creation failures. Add motion:layoutRoot for animations inside moving containers, fix hot updates dropping mount options, and reduce DOM/layout work.

## 0.0.9

### Patch Changes

- 9bcf94e: Restore controlled input values and checked states after edits, reapply select values after option changes, and preserve numerically equivalent number-input text. Make onChange follow edits for text/range inputs and textareas, bubble onFocus/onBlur through focusin/focusout, remove null reflected attributes, and focus newly mounted autoFocus elements.

  Restore radio groups across roots even when a change handler stops propagation.

  Keep debugger property-name drafts editable until blur before committing a rename, and preserve incomplete numeric edits such as a trailing decimal point.
- e0e4123: Refresh component-only JSX modules during Vite development by remounting affected DOM and scene roots against their original atom.io stores, preserving persistent atoms, families, and timeline history across edits. Release old subscriptions, listeners, refs, and cleanup callbacks, recover failed hot setups without losing the store, and retain independent Astro island stores. Reload state definitions and unsafe module boundaries, preserve authored source maps, and omit hot registration from production application bundles.
- 6bb2816: Skip parent scene synchronization for unchanged child lists, including sceneComponent wrappers, and combine child creation notifications during reconciliation. Konva and Three skip unchanged native child arrays and use set membership for removals; Konva restacks ordinary containers with one renumbering while preserving native Stage layer ordering.
- 8775063: Add the SPA Root boundary for subtree store, ID prefix, capability, and error handler overrides. DOM and scene children share the enclosing root's scheduler and borrow the selected store. Server rendering and hydration use the same scope rules.
- a24cc8f: Use atom.io Canonical values as SPA keys in DOM and scene trees. Components can read the original key through props.key and bind family hooks to it during setup. Changing a key replaces the instance in any position, and equal tuple keys preserve it. Null is now a key, undefined remains positional, and numeric keys compare separately from strings. Duplicate sibling keys now also throw in production DOM builds.

  Keep lazy key expressions in the same props object as data attributes. Capture this once per enclosing function across JSX attributes, nested arrows, and receiver tags, preserving the receivers of nested normal functions and methods. Reject direct await and yield expressions in lazy attributes with an error naming the attribute. Direct DOM component and root output track identity when a key property is present at mount, including an initial undefined value. Keyless direct spreads update data props without allocating a reactive child collection.
- e0e4123: Preserve Astro island props, slots, and prepared resources through repeated component hot updates and failed-edit recovery, while releasing the current view on unmount. Keep component hot registration stable when equivalent named and default exports are reordered.
- 515cede: Insert new DOM child records at their intended position so keyed list insertions and conditional sibling type changes leave existing rows attached, preserving scroll, focus, animations, and embedded content. Track prior record positions directly to avoid quadratic index lookup when retiring rows.
- 4ac9b5e: Accept SVG focusable attributes and preserve literal boolean values during rendering and hydration, narrow relatedTarget on DOM focus and mouse handlers, and type Konva mouse, pointer, touch, wheel, drag, transform, and pointer capture handlers with native events and node-specific currentTarget values. Allow transform completion without a native event when stopped programmatically. Reject misspelled Konva configuration and handler names and document the supported event families.
- f3ea3aa: Add onCommit for tracked measurements and other work that needs the updated DOM or scene. Callbacks run after refs and renderer writes within the same flush, clean up with their owner, and can schedule another round of updates before paint.

## 0.0.8

### Patch Changes

- ca99ce3: Keep scene frame callbacks on Motion's animation frame cadence when layout projection flushes rendering work, preventing state writes in onSceneFrame and Canvas onFrame from reentering the scene clock and freezing the page.

## 0.0.7

### Patch Changes

- 15e1af8: Add owned Canvas renderer options and factories, pre-draw setup and resize callbacks, and reactive fixed or clamped device pixel ratios with documented camera projection and cleanup behavior.
- 82996ba: Support declarative DOM Motion keyframes, normalized times, segment easing, and property-specific transition overrides while preserving native scene tuples, reduced motion, interruption, and presence cleanup. Normalize compatible numeric and CSS-unit keyframes and preserve finite negative delays for ordinary animations.
- 9a1493a: Add useDisposal() to bind atom.io state disposal to the current SPA root store. Document ambient UI state with executable menu and popover visibility examples, explicit family ownership, keyed removal, and isolation across toolbars and stores.
- 5bde2f5: Extend the optional Motion capability with motion:layout and motion:layoutId for HTML position/size projection and root- and group-scoped shared identities, with observed resizing, reduced motion, and deterministic cleanup. Use one motionCapability registration for animated properties, exits, and layout; layoutId enables projection implicitly. Coordinate measurement through generic capability update boundaries, document readiness-marker handoff and ownership, and refresh the base-runtime size budget and generated reports.
- 5bde2f5: Preserve authored opacity, visibility, pointer events, and transform origins during layout projection and resizing. Release shared renderer values when Motion bindings are removed so later layout updates restore authored styles.
- c8e41b3: Type Mesh constructor arguments for custom geometry and materials, retain application ownership of constructor-supplied resources, and document fixed constructor identity and disposal.

## 0.0.6

### Patch Changes

- dfffe53: Deliver Three.js pointer releases to an ancestor capture owner without cancelling valid drags, preserve hit-based click eligibility, and release capture even if a release handler throws.
- 934e565: Add an optional Floating UI capability that positions HTML overlays with CSS translate and composes with Motion transforms on the same element, including automatic position updates and cleanup through retained exits. Reactive inline style changes preserve positioning and Motion values, and pending overlays stay hidden against author !important visibility rules until their first position resolves.

  Refresh the debugger's generated serving-size documentation for the updated SPA runtime.
- 3281c91: Expose expression children to components through live property getters so declared text and array props receive their advertised values, preserve deliberately function-valued children and lexical expression context, and document the children prop contract.
- 48e8271: Preserve component and element defaults through nested prop spreads by reporting only properties present in a current source, while retaining lazy updates and explicit undefined overrides. Refresh the generated SPA and devtools browser bundle size reports.

## 0.0.5

### Patch Changes

- 90f634c: Avoid hydration mismatches when resumability is installed alongside ordinary async defaults: check the server view's state reads before hydration and mount against browser loading state when a read remains pending. Preserve DOM hydration for synchronous resumed values, including cached reads and mixed async/resumable views. Cancel private server preparation and renderer lifetimes with the request, releasing resources even when pending work ignores cancellation.
- ffbb22d: Simplify the SPA setup examples to a single counter, present Astro before Vite, and show only the setup each framework requires. Remove unrelated lifecycle helpers, slots, initial props, and custom stores from the Astro counter, and keep the point example focused on reactive state. Use ordinary .tsx component filenames throughout the SPA exhibits, debugger setup, and Astro starter. The Astro integration now compiles .tsx and .jsx files by default; applications using multiple JSX renderers must use include to select their SPA component directories.
- 90f634c: Recover from hydration mismatches by repairing affected DOM nodes and removing unexpected leftovers during the same hydration pass. Log one human-readable warning per root in development and production, including the affected host, expected/found nodes, and potential loss of focus or unsaved input in replaced nodes. Keep component setup, mount hooks, subscriptions, island lifetimes, and neighboring roots running. Honor explicit client ID prefixes during recovery and raise the audited client gzip budget to 4,300 bytes to include recovery and production diagnostics.
- 90f634c: Rework SPA documentation around the Astro starter, dedicated Astro and Vite guides, and focused rendering and hook examples. Move Astro request collection, streaming sidecar delivery, and ordinary browser harvesting into resumability so plain Astro constants and atom defaults use the same host without a special store bridge. Keep async JSX rendering and private-store lifetime binding in SPA, and attach seeds to each island’s HTML so shared cached reads hydrate in either order. Explain siloized islands with a focused example and document private-scope disposal on unmount, persisted islands, and shared page lifetimes. Remove the Resumption wrapper, deferred children, preparation callbacks, and preload lists from the starter and SPA guides while preserving explicit collection scopes and original producer errors. Use state.ts and a stock-counting workflow with persistent saves and conflict detection. Place “you don’t need useEffect” last in Patterns and refresh affected bundle measurements.
- 8b43951: Rename the public VNode type to SpaElement and Child to Children. Update type imports and annotations to the new names; JSX.Element aliases SpaElement, and Component returns Children. Children retains the same recursive union of renderable values, readonly arrays, and accessors, and SpaElement retains the same type and props fields. Update the documentation, examples, Astro starter, and SPA devtools; the devtools now require @atom.io/spa 0.0.5 or newer within the 0.0.x release line for these type exports.

## 0.0.4

### Patch Changes

- 00d0f4d: Rename `useValue` to `useGetter`. `useTimeline` now returns a stable `TimelineControls` object instead of an accessor returning `TimelineValue`: read metadata with `history.getCursor()` and `history.getLength()`, call `history.undo()`, `history.redo()`, and `history.clear()` directly, and retrieve captured transaction-group actions through `history.getTransaction().undo?.()` and `history.getTransaction().redo?.()`. These breaking API changes ship as a patch under the 0.0.x release policy.
- 72d951d: Update the SPA guide and executable examples for `useGetter`, direct timeline controls, and matching getter/setter bindings named after their atoms, such as `getPoint` and `setPoint` for `pointAtom`.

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
- 9565f6d: Keep inactive motion gestures at their native rest values when initial is false, preserving numeric scalar and tuple targets when gestures activate and reset.

## 0.0.1

### Patch Changes

- 138c640: Add Astro support for .spa.tsx and .spa.jsx components, native hydration directives, named slots, and persisted island prop updates. Default islands share atom.io's implicit store in the browser and a separate store per SSR request. Untouched initial islands hydrate server markup; delayed islands after state changes and islands introduced by ClientRouter navigation render from live browser state without overwriting edits. Explicit isolation and custom store factories remain available.

  Await asynchronous createStore and prepareStore callbacks before rendering or mounting. Expose the browser host, cancellation, island cleanup, and an application context for shared initialization and resumption decisions. Shared resources survive individual island removal; request resources are released after streaming and browser application resources on final page exit.
- 138c640: Brand named function expressions through their external variable bindings so compiled modules import successfully. Preserve explicit boolean values for enumerated SSR attributes and serialize form defaults as effective input values, checkbox state, and textarea text, with controlled values taking precedence.
- 138c640: Resolve a lone JSX spread through the lazy props merger so self-closing elements and components retain attributes, event handlers, refs, keys, and forwarded props. Preserve reactive updates and keyed component identity during rendering and hydration.
- 138c640: Introduce @atom.io/spa, an atom.io-powered JSX renderer whose components run once per mounted instance. Compiled JSX accessor calls subscribe individual DOM computations. Provide useValue, useSetter, useLoadable, useTimeline, useTransaction, useRef, useId, useStore, onMount, and onCleanup, including family/key overloads for state and timeline helpers.

  Support keyed DOM reconciliation, server rendering, strict hydration, element-specific HTML and SVG attributes, nullable callback refs, and native events with typed currentTarget values. Custom tags use generic HTMLElement types. The Vite compiler keeps SPA and atom.io in one development dependency graph so renderer entrypoints, hooks, and stores share their context.

  Ship MPL-2.0-or-later licensing, tsdown builds, built-package consumer checks, and 100% source coverage gates. Enforce a 3,400-byte ordinary-gzip budget for the complete browser runtime with atom.io external as a peer; application serving-size reports include atom.io and count shared code once.
