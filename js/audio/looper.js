// The master looper: records everything coming out of the app, loops it
// back, and overdubs new layers on top.

export class Looper {
  constructor(engine) {
    this.engine = engine;
    this.ctx = engine.ctx;
    this.take = null; // AudioBuffer
    this.state = 'empty'; // 'empty' | 'recording' | 'stopped' | 'playing'
    this.overdub = false;
    this.layers = 0;
    this.source = null;
    this.loopT0 = 0; // context time at which loop position 0 played
    this.onChange = () => {};

    this.output = this.ctx.createGain();
    this.output.connect(engine.mixBus);

    this.recChunks = [];
    this.recStopped = null;
    engine.mixRecorder.port.onmessage = (e) => this.onRecMessage(e.data);

    this.odPending = null;
    this.odStopped = null;
    this.commitTimer = null;
    engine.overdubRecorder.port.onmessage = (e) => this.onOverdubMessage(e.data);
  }

  get duration() {
    return this.take ? this.take.duration : 0;
  }

  emit() {
    this.onChange(this);
  }

  // ---- Record -------------------------------------------------------------

  async toggleRecord() {
    if (this.state === 'recording') {
      await this.finishRecording();
      this.play();
      return;
    }
    // Recording again replaces the take.
    await this.setOverdub(false);
    this.stopPlayback();
    this.recChunks = [];
    this.state = 'recording';
    this.recStartedAt = this.ctx.currentTime;
    this.engine.mixRecorder.port.postMessage({ cmd: 'start' });
    this.emit();
  }

  onRecMessage(msg) {
    if (msg.type === 'data') this.recChunks.push(msg);
    else if (msg.type === 'stopped') this.recStopped?.();
  }

  async finishRecording() {
    if (this.state !== 'recording') return;
    await new Promise((resolve) => {
      this.recStopped = resolve;
      this.engine.mixRecorder.port.postMessage({ cmd: 'stop' });
    });
    this.recStopped = null;
    const total = this.recChunks.reduce((n, c) => n + c.l.length, 0);
    if (total < this.ctx.sampleRate * 0.05) {
      this.take = null;
      this.state = 'empty';
    } else {
      const buf = this.ctx.createBuffer(2, total, this.ctx.sampleRate);
      const L = buf.getChannelData(0);
      const R = buf.getChannelData(1);
      let o = 0;
      for (const c of this.recChunks) {
        L.set(c.l, o);
        R.set(c.r, o);
        o += c.l.length;
      }
      this.take = buf;
      this.layers = 1;
      this.state = 'stopped';
    }
    this.recChunks = [];
    this.emit();
  }

  // ---- Play ---------------------------------------------------------------

  async togglePlay() {
    if (this.state === 'recording') {
      await this.finishRecording();
      this.play();
    } else if (this.state === 'playing') {
      await this.setOverdub(false);
      this.stopPlayback();
      this.emit();
    } else if (this.take) {
      this.play();
    }
  }

  play() {
    if (!this.take) return;
    this.stopPlayback();
    const t = this.ctx.currentTime + 0.005;
    this.startSource(t, 0);
    this.loopT0 = t;
    this.state = 'playing';
    this.emit();
    if (this.overdub) this.beginOverdubCapture();
  }

  startSource(when, offset) {
    const src = this.ctx.createBufferSource();
    src.buffer = this.take;
    src.loop = true;
    src.connect(this.output);
    src.start(when, offset);
    this.source = src;
  }

  stopPlayback() {
    if (this.source) {
      try {
        this.source.stop();
      } catch {}
      this.source.disconnect();
      this.source = null;
    }
    if (this.state === 'playing') this.state = this.take ? 'stopped' : 'empty';
  }

  /** Loop position (0..1) for the UI. */
  progress() {
    if (this.state === 'recording') return null;
    if (this.state !== 'playing' || !this.take) return 0;
    const d = this.take.duration;
    return (((this.ctx.currentTime - this.loopT0) % d) + d) % d / d;
  }

  recordingSeconds() {
    return this.state === 'recording' ? this.ctx.currentTime - this.recStartedAt : 0;
  }

  // ---- Overdub ------------------------------------------------------------

  async toggleOverdub() {
    await this.setOverdub(!this.overdub);
  }

  async setOverdub(on) {
    if (on === this.overdub) return;
    this.overdub = on;
    if (on) {
      if (this.state === 'playing') this.beginOverdubCapture();
    } else {
      await this.endOverdubCapture();
    }
    this.emit();
  }

  compensationFrames() {
    const s = this.engine.settings;
    const sec = s.overdubCompAuto ? (this.ctx.outputLatency || 0) + (this.ctx.baseLatency || 0) : (s.overdubCompMs || 0) / 1000;
    return Math.round(sec * this.ctx.sampleRate);
  }

  beginOverdubCapture() {
    if (this.odPending || !this.take) return;
    const n = this.take.length;
    this.odPending = [new Float32Array(n), new Float32Array(n)];
    this.odDirty = false;
    this.odCounted = false; // a layer is counted once per overdub pass that has sound
    this.engine.overdubRecorder.port.postMessage({ cmd: 'start' });
    this.scheduleCommit();
  }

  async endOverdubCapture() {
    clearTimeout(this.commitTimer);
    this.commitTimer = null;
    if (!this.odPending) return;
    await new Promise((resolve) => {
      this.odStopped = resolve;
      this.engine.overdubRecorder.port.postMessage({ cmd: 'stop' });
    });
    this.odStopped = null;
    this.commit();
    this.odPending = null;
  }

  onOverdubMessage(msg) {
    if (msg.type === 'stopped') {
      this.odStopped?.();
      return;
    }
    if (msg.type !== 'data' || !this.odPending || !this.take) return;
    const n = this.take.length;
    const sr = this.ctx.sampleRate;
    // Where in the loop this chunk lands. The player hears the loop late by the
    // output latency and plays along with that, so shift the layer earlier.
    const loopStartFrame = Math.round(this.loopT0 * sr);
    let pos = (msg.frame - loopStartFrame - this.compensationFrames()) % n;
    if (pos < 0) pos += n;
    const [PL, PR] = this.odPending;
    const len = msg.l.length;
    let silent = true;
    for (let i = 0; i < len; i++) {
      const p = (pos + i) % n;
      const l = msg.l[i];
      const r = msg.r[i];
      if (l !== 0 || r !== 0) silent = false;
      PL[p] += l;
      PR[p] += r;
    }
    if (!silent) this.odDirty = true;
  }

  /** Commit pending overdub audio at every loop wrap, so the new layer is heard on the next pass. */
  scheduleCommit() {
    clearTimeout(this.commitTimer);
    if (!this.take || this.state !== 'playing') return;
    const d = this.take.duration;
    const pos = (((this.ctx.currentTime - this.loopT0) % d) + d) % d;
    const untilWrap = d - pos;
    this.commitTimer = setTimeout(() => {
      this.commit();
      this.scheduleCommit();
    }, Math.max(50, (untilWrap + 0.05) * 1000));
  }

  commit() {
    if (!this.odPending || !this.odDirty || !this.take) return;
    const n = this.take.length;
    const next = this.ctx.createBuffer(2, n, this.ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const out = next.getChannelData(c);
      out.set(this.take.getChannelData(c));
      const add = this.odPending[c];
      for (let i = 0; i < n; i++) out[i] += add[i];
      add.fill(0);
    }
    this.odDirty = false;
    this.take = next;
    if (!this.odCounted) {
      this.layers++;
      this.odCounted = true;
    }
    if (this.state === 'playing') {
      // Swap to the new buffer at the same loop position, sample-accurately.
      const old = this.source;
      const when = this.ctx.currentTime + 0.03;
      const d = next.duration;
      const offset = (((when - this.loopT0) % d) + d) % d;
      this.startSource(when, offset);
      try {
        old.stop(when);
      } catch {}
      setTimeout(() => old.disconnect(), 200);
    }
    this.emit();
  }

  // ---- Stop all / load / clear ------------------------------------------

  async stopAll() {
    if (this.state === 'recording') await this.finishRecording();
    await this.setOverdub(false);
    this.stopPlayback();
    this.emit();
  }

  async clear() {
    await this.stopAll();
    this.take = null;
    this.layers = 0;
    this.state = 'empty';
    this.emit();
  }

  /** Load a stereo master (or any audio file) as the take. */
  async loadTake(bytes) {
    await this.stopAll();
    const decoded = await this.engine.decode(bytes);
    const buf = this.ctx.createBuffer(2, decoded.length, decoded.sampleRate);
    buf.copyToChannel(decoded.getChannelData(0), 0);
    buf.copyToChannel(decoded.getChannelData(Math.min(1, decoded.numberOfChannels - 1)), 1);
    this.take = buf;
    this.layers = 1;
    this.state = 'stopped';
    this.emit();
  }

  /** The take as channel arrays, for WAV export. */
  takeChannels() {
    if (!this.take) return null;
    const ch = [];
    for (let c = 0; c < this.take.numberOfChannels; c++) ch.push(this.take.getChannelData(c));
    if (ch.length === 1) ch.push(ch[0]);
    return ch;
  }
}
