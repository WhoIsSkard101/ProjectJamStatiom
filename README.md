# Pocket Jam Station

A jamming station for an Android phone: load samples onto pads, play them live,
and grow loops into ideas and ideas into songs. This is the **web prototype
(PWA)** from step 2 of the plan: it runs in Chrome on the Pixel and installs to
the home screen. If latency feels too high when playing live (step 3), the
audio engine is the part to move to native Android; the UI and project format
can stay.

Three rules hold everywhere:

- Every pad plays and is controlled independently of the others.
- Tempo matching is by **repitch**, never time-stretch.
- The app doesn't record samples; you load files in.

## What's in this version

| Area | Done |
| --- | --- |
| Main screen | Full screen landscape, layouts of 3 / 4 / 6 / 8 pads, layout button with a mini-map picker, ghost slots that come to life when tapped, menu button on the left, grab tab above the bottom edge. No edge swipes. |
| Pads | Tap = one-shot, hold = plays only while held (release knob applies when you let go), loop toggle on every pad (tap a looping pad again to stop it), PS1-style round eject button to load a file, controls button. Multi-touch: each finger plays its own pad. |
| Loading | Android's file browser via the eject button; MP3, WAV, AAC, FLAC, OGG decoded by the phone. The original file is never changed; a copy is kept in the app library. |
| Pad controls pop-up | Waveform with orange start/end handles (tap the waveform to hear from that point), 1176-style loop-length buttons 4 / 2 / 1 / ½ / ¼ bars (locks from the start handle using the pad's BPM), One-shot/Loop and Free/Sync/Glide switches, knobs for attack, release, pitch, filter, delay (+ level). Drag a knob up/down; double-tap to reset. No reverb. |
| Tempo | Per-pad BPM (type it, TAP it, or GUESS from the selection length) and a project BPM. Free / Sync / Glide; glide length in bars is a setting. Speed and pitch move together. The pitch knob shifts pitch *without* changing speed (grainy delay-line shifter; artifacts are part of the sound), or can be set to vinyl mode. |
| Master panel | Record (everything coming out of the app), Play (loops the take), Overdub (own button, off by default, layers onto the loop with latency compensation), big Stop All, master volume, project BPM with tap, orange-needle VU meter. Save the take as a stereo WAV, or load a WAV/MP3 back in as the take. |
| Left menu | Project: save/load on the phone, new, export/import a single `.pjs` file. Samples: what the eject button opens (phone files or app library), browser of loaded samples and the library. Audio: pitch-knob behaviour, glide length, hold time, latency mode, reported output latency, overdub compensation. Themes: Black 76, Silver 76, Grey Console. Plugins: insert chain with two built-ins and loading of user plugins (see [PLUGINS.md](PLUGINS.md)). |
| Saving | The jam is autosaved, so reopening the app puts it back as you left it. Saved projects hold pads, samples, settings, per-pad BPMs and modes. |
| Offline | Service worker caches the app, so it works with no signal once loaded. |

Not yet: stems export (marked "later" in the plan).

### Choices made where the plan left a question open

- **Tap vs hold:** a press shorter than the hold time (220 ms, adjustable) is a tap and plays the one-shot out; a longer press plays only while held.
- **How a pad gets its BPM:** all three: guessed on load (assumes the sample is a whole number of bars), typed, or tapped.
- **Glide length:** a setting (1, 2, 4 or 8 bars), default 4.
- **Pitch knob:** a level knob was added beside the five in the plan, since pads otherwise can't be balanced against each other.
- **Plugins** sit on the pad bus, before the looper records, so a take isn't processed twice.

## Run it

No build step; it's plain HTML, CSS and JavaScript modules.

```sh
npm start        # serves on http://localhost:8080
npm test         # unit tests for tempo maths, WAV and project files
```

On a computer, keys 1–8 play pads and Space is Stop All.

## Getting it onto the Pixel

The audio engine needs a secure page (HTTPS or `localhost`), so a plain
`http://192.168…` address from your computer won't work on the phone. Any of these do:

1. **Host it** on any static HTTPS host (GitHub Pages, Netlify, Cloudflare Pages)
   by uploading this folder as-is. Open the URL in Chrome on the Pixel, then
   ⋮ → **Add to Home screen** / **Install app**. It then opens full screen in landscape.
2. **USB from your computer:** run `npm start`, connect the phone with USB
   debugging on, run `adb reverse tcp:8080 tcp:8080`, and open
   `http://localhost:8080` in Chrome on the phone.

Then press **POWER ON**, tap a ghost pad, and pick a sample.

### Latency check (step 3 of the plan)

Menu → AUDIO shows the latency the phone reports. Keep the audio buffer on
LOWEST for live playing; if it crackles, try BALANCED. If tapping still feels
late, that's the signal to move the audio engine to native Android (Oboe/AAudio).

Check the exact Pixel model: Settings → About phone.

## Layout of the code

```
index.html, css/style.css     the screen and the Black 76 / PS1 look
js/main.js                    app controller: wiring, loading, projects
js/audio/engine.js            pad channels: voices, repitch, glide, envelope, filter, delay
js/audio/worklets.js          pitch shifter and recorder (AudioWorklet)
js/audio/looper.js            master looper: record, play, overdub
js/tempo.js                   tempo maths (repitch rates, bars, BPM guess, tap tempo)
js/ui/*.js                    pads, pad controls, master panel, menu, knobs, waveform, VU
js/plugins.js, plugins/       plugin chain and built-in plugins
js/storage.js, projectfile.js on-phone storage and the .pjs file format
sw.js, manifest.webmanifest   offline + install
```

The Orbitron font is included under the SIL Open Font License (`fonts/OFL-Orbitron.txt`).
