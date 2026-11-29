# The Integration Pipeline

Complete presentational demo: [`webcola-demo/json-demo.html`](https://github.com/sidprasad/spytial-core/blob/main/webcola-demo/json-demo.html).

This page pulls out the browser-side calls from that demo. It starts at the browser boundary, where the host has already produced two values:

- serialized data, usually JSON
- a layout spec

The browser-side code turns those into a rendered diagram.

## 1. Put a renderer on the page

Add the custom element that will receive the final layout:

```html
<style>
  webcola-cnd-graph { width: 100%; max-width: 800px; height: 600px; }
</style>
<webcola-cnd-graph id="graph-container"></webcola-cnd-graph>
```

Size it with CSS, as you would a `<div>`. `width` and `height` attributes on the tag are not read.
Here the graph fills its parent up to 800px wide and has a fixed 600px height.
See the [Height and width FAQ](sizing-faq.md) for embedded containers and responsive layouts.

The default **Automatic** mode routes edges together after the initial node layout settles, with the node boxes held fixed. It assigns more cost to shallow crossings than to near-perpendicular ones. A detour must improve crossings or shared segments enough to justify its extra bends and distance. The same added distance costs more on a short edge. Drag updates use lightweight routing. The Routing dropdown also offers `taut` for individual obstacle-avoiding paths and `grid` for orthogonal routing. Set `layoutFormat` to select a mode explicitly. The old `legacy` value warns and falls back to `taut`.

The two drawings use the same 12 node rectangles, 22 edges, and scale. The earlier Automatic router charged every crossing equally and sent `Config → Checks` around `Types`. With the revised score, that arrow stays straight and `Lexer → Tests` takes a different route around `Emit`. Rings mark crossings on the highlighted arrow. [Spytial-GDL source](examples/routing/build-dependencies.gdl ':ignore')

![Previous Automatic gives Config to Checks four bends over 327 pixels. Revised Automatic draws it straight in 171 pixels. Crossings in the whole graph fall from 13 to 12.](examples/routing/build-dependencies.svg)

For higher-quality orthogonal routing, import the opt-in libavoid router: `import 'spytial-core/routers/libavoid'` (npm; also install the optional peer `libavoid-js`). It registers an `Orthogonal (libavoid)` mode and upgrades `grid` in place. The WASM loads asynchronously — wait for it before rendering, or the first layout still routes with the built-in grid and the Routing dropdown misses the libavoid entry: `await libavoidReady`. If your bundler does not serve `libavoid.wasm` next to the libavoid-js module, call `registerLibavoidRouting({ wasmUrl })` right after the import instead.

On a script-tag page, load the entry as a module from an ESM CDN that resolves dependencies — the routing registry is shared, so it plugs into the classic-script core bundle:

```html
<script type="module">
  import { libavoidReady } from 'https://esm.sh/spytial-core/routers/libavoid';
  await libavoidReady; // then create / re-render diagrams
</script>
```

License note: libavoid-js is LGPL-2.1-or-later. spytial-core does not redistribute it — the npm entry keeps it external as an optional peer dependency, and on the CDN path the CDN serves libavoid-js directly from its own npm mirror.

Load the browser bundle:

```html
<script src="../dist/browser/spytial-core-complete.global.js"></script>
```

In a published integration, the script can come from a CDN instead of `../dist`.

## 2. Build an `IDataInstance`

If the host emits JSON, adapt it into the data interface:

```javascript
const dataInstance = new CndCore.JSONDataInstance(jsonText);
```

`JSONDataInstance` is the adapter. The rest of the pipeline only needs the `IDataInstance` interface.

## 3. Parse the layout spec

Turn the Spytial spec into a `LayoutSpec`:

```javascript
const layoutSpec = CndCore.parseLayoutSpec(cndSpec);
```

The `cndSpec` string can come from decorators, attributes, macros, a method on the value, a config file, or a textarea.

## 4. Initialize an `IEvaluator`

Selectors in the layout spec are evaluated against the data instance:

```javascript
const evaluator = new CndCore.SGraphQueryEvaluator();
evaluator.initialize({ sourceData: dataInstance });
```

The concrete evaluator can vary. The layout step only needs an `IEvaluator`.

## 5. Generate an `InstanceLayout`

The data, spec, and evaluator meet in `LayoutInstance`:

```javascript
const layoutResult = new CndCore.LayoutInstance(layoutSpec, evaluator)
  .generateLayout(dataInstance);

const instanceLayout = layoutResult.layout;
```

`instanceLayout` contains the nodes, edges, groups, constraints, and metadata needed by the renderer.

## 6. Render

Pass the layout to the custom element:

```javascript
const graph = document.getElementById("graph-container");
await graph.renderLayout(instanceLayout);
```

That is the browser-side path.

## Complete Browser Path

Put together:

```javascript
async function loadGraph(jsonText, cndSpec) {
  const dataInstance = new CndCore.JSONDataInstance(jsonText); // IDataInstance

  const evaluator = new CndCore.SGraphQueryEvaluator();        // IEvaluator
  evaluator.initialize({ sourceData: dataInstance });

  const layoutSpec = CndCore.parseLayoutSpec(cndSpec);         // LayoutSpec
  const layoutResult = new CndCore.LayoutInstance(layoutSpec, evaluator)
    .generateLayout(dataInstance);

  const graph = document.getElementById("graph-container");
  await graph.renderLayout(layoutResult.layout);               // InstanceLayout
}
```

For a complete presentational demo around these calls, see [`webcola-demo/json-demo.html`](https://github.com/sidprasad/spytial-core/blob/main/webcola-demo/json-demo.html).

## Alloy Variant

The Alloy demo uses the same interface-level path. Only the data-adapter step changes:

```javascript
const parsed = CndCore.AlloyInstance.parseAlloyXML(alloyXml);
const dataInstance = new CndCore.AlloyDataInstance(
  parsed.instances[currentInstanceIndex]
);
```

After that, `dataInstance` is still an `IDataInstance`, so the evaluator, layout, and render steps are the same. The complete Alloy version is [`webcola-demo/alloy-demo.html`](https://github.com/sidprasad/spytial-core/blob/main/webcola-demo/alloy-demo.html).

## Where to go next

- [Quick Start](quickstart.md) — a smaller browser-only page using the same calls.
- [New Language Integration](new-language-integration.md) — what a host has to decide before it can produce `jsonText` and `cndSpec`.
