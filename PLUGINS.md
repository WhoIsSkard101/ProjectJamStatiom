# Pocket Jam Station plugin format — `pjs-plugin/1`

Plugins are modules in the app's own format. Phones can't run desktop VSTs and
Android has no plugin standard shared between apps, so the app defines its own.
Anyone can write one by following this page.

A plugin is a single JavaScript ES module file whose **default export** is an
object like this:

```js
export default {
  format: 'pjs-plugin/1',     // required, exactly this string
  id: 'my-plugin',            // required, unique, no spaces
  name: 'MY PLUGIN',          // required, shown in the app (keep it short, it's set in the blocky font)
  author: 'Your name',        // optional
  version: '1.0.0',           // optional
  params: [                   // optional: each param gets a knob in the Plugins menu
    { id: 'amount', label: 'AMOUNT', min: 0, max: 1, default: 0.5 },
  ],
  create(ctx) {               // required: build your audio graph
    // ctx is the app's Web Audio AudioContext.
    const input = ctx.createGain();
    const output = ctx.createGain();
    input.connect(output);
    return {
      input,                  // AudioNode the app feeds
      output,                 // AudioNode the app takes the sound from
      setParam(id, value) {}, // called with each param's starting value, then whenever a knob moves
      dispose() {},           // optional: called when the plugin is removed
    };
  },
};
```

## Where plugins sit

Plugins are inserts on the **pad bus**: every pad goes through the chain, in
the order shown in the menu, before the master looper records it. The looper's
playback is not sent through plugins again, so a recorded take isn't processed
twice.

## Loading a plugin

Menu → **PLUGINS** → **LOAD PLUGIN FILE (.JS)** and pick the file. It is checked
against this format, stored on the phone, and listed under AVAILABLE. Tap **ADD**
to put it in the chain; **ON/BYPASS** and **REMOVE** control it there.

A plugin is code that runs inside the app with the same access as the app, so
only load plugin files you trust.

## Examples

See [`plugins/tape-saturator.js`](plugins/tape-saturator.js) and
[`plugins/lofi-crusher.js`](plugins/lofi-crusher.js), which ship with the app
and use this exact format. Plugins may also use `ctx.audioWorklet.addModule()`
for custom DSP.
