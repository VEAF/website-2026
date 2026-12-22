// What the page costs, measured from inside it (bench/README.md): load it on an open campaign map, then
// `await bench.run()`. Keep the window in front: a page in the background has no frames.
window.bench = (() => {
  const channel = new MessageChannel()
  const waiting = []
  channel.port1.onmessage = () => waiting.shift()?.()
  /** The next task: after the current one and its microtasks, and after a frame's style, layout and paint. */
  const nextTask = () => new Promise((done) => (waiting.push(done), channel.port2.postMessage(0)))
  const nextFrame = () => new Promise((done) => requestAnimationFrame(() => done(performance.now())))
  const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
  const map = () => document.querySelector('.campaign-map')
  const stats = (values) => {
    const v = [...values].sort((a, b) => a - b)
    const at = (q) => v[Math.min(v.length - 1, Math.floor(q * v.length))] ?? 0
    const r = (n) => Math.round(n * 10) / 10
    return { n: v.length, median: r(at(0.5)), p95: r(at(0.95)), max: r(v.at(-1) ?? 0) }
  }

  // the long tasks, as the browser counts them (over 50 ms)
  const long = []
  new PerformanceObserver((list) => list.getEntries().forEach((e) => long.push({ start: e.startTime, duration: e.duration }))).observe({ type: 'longtask' })

  // a live update: from its answer to the end of the task that draws it (scripts), then the frame that shows it
  // (style, layout and paint)
  const updates = []
  const send = XMLHttpRequest.prototype.send
  XMLHttpRequest.prototype.send = function (...args) {
    this.addEventListener('readystatechange', () => {
      if (this.readyState !== 4 || !/\/live(\?|$)/.test(this.responseURL)) return
      const start = performance.now()
      nextTask().then(async () => {
        const scripts = performance.now() - start
        const frame = await nextFrame()
        await nextTask()
        updates.push({ scripts, render: performance.now() - frame, nodes: mutated.splice(0).length })
      })
    })
    return send.apply(this, args)
  }
  // how many elements of the map an update adds
  const mutated = []
  new MutationObserver((list) => list.forEach((m) => mutated.push(...m.addedNodes))).observe(map(), { childList: true, subtree: true })

  async function live(count = 20) {
    updates.length = 0
    long.length = 0
    while (updates.length < count) await sleep(200)
    return {
      scripts: stats(updates.map((u) => u.scripts)),
      render: stats(updates.map((u) => u.render)),
      total: stats(updates.map((u) => u.scripts + u.render)),
      nodesAdded: stats(updates.map((u) => u.nodes)),
      longTasks: long.length,
    }
  }

  const mouse = (type, x, y, more = {}) =>
    (type === 'mousedown' ? map() : document).dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: 1, ...more }))

  /** Frames while `step` runs at each one: the time between two, and the main thread's work in each. */
  async function frames(count, step) {
    const gaps = []
    const work = []
    let last = await nextFrame()
    for (let i = 0; i < count; i++) {
      const before = performance.now()
      step(i)
      await nextTask()
      const busy = performance.now() - before
      const frame = await nextFrame()
      await nextTask()
      work.push(busy + performance.now() - frame)
      gaps.push(frame - last)
      last = frame
    }
    const average = gaps.reduce((s, g) => s + g, 0) / gaps.length
    return { fps: Math.round(1000 / average), gap: stats(gaps), work: stats(work) }
  }

  /** The tasks over 50 ms since `start`: how many, the longest, and all of them. */
  async function longSince(start) {
    await sleep(200) // the observer is told late
    const mine = long.filter((l) => l.start >= start).map((l) => Math.round(l.duration))
    return { n: mine.length, max: Math.max(0, ...mine), total: mine.reduce((s, d) => s + d, 0) }
  }

  async function pan() {
    const start = performance.now()
    const box = map().getBoundingClientRect()
    const x = box.left + box.width / 2
    const y = box.top + box.height / 2
    mouse('mousedown', x, y)
    const result = await frames(180, (i) => mouse('mousemove', x + 150 * Math.sin(i / 14), y + 80 * Math.sin(i / 9)))
    mouse('mouseup', x, y)
    await sleep(600)
    return { ...result, long: await longSince(start) }
  }

  /** In and out, by the control's buttons: the longest frame holds the rebuild at the new zoom. */
  async function zoom() {
    const out = []
    const start = performance.now()
    for (const button of ['in', 'in', 'out', 'out']) {
      document.querySelector(`.leaflet-control-zoom-${button}`).click()
      out.push(await frames(45, () => {}))
      await sleep(1000)
    }
    return { fps: Math.min(...out.map((o) => o.fps)), worstGap: Math.max(...out.map((o) => o.gap.max)), work: stats(out.map((o) => o.work.max)), long: await longSince(start) }
  }

  /** A filter of the radar, off and on again (the Radar panel's « Filtres » tab). */
  async function filter() {
    const tab = '[data-testid="scope-tab-filters"]'
    if (!document.querySelector(tab)) document.querySelector('[data-testid="rail-scope"]').click()
    await sleep(400)
    document.querySelector(tab).click()
    await sleep(200)
    const times = []
    for (let i = 0; i < 8; i++) {
      const start = performance.now()
      document.querySelector('[data-kind="helicopter"]').click()
      await nextTask()
      const scripts = performance.now() - start
      const frame = await nextFrame()
      await nextTask()
      times.push(scripts + performance.now() - frame)
      await sleep(350)
    }
    document.querySelector('[data-testid="rail-scope"]').click()
    await sleep(300)
    return stats(times)
  }

  /** The SITAC's player while it plays, at a speed of its time bar: 5 s of frames. */
  async function replay(speed = 1) {
    document.querySelector(`[data-testid="replay-speed-${speed}"]`).click()
    const toggle = document.querySelector('[data-testid="replay-toggle"]')
    toggle.click()
    await sleep(1000)
    const start = performance.now()
    const result = await frames(300, () => {})
    toggle.click()
    return { ...result, long: await longSince(start) }
  }

  const counts = () => ({
    nodes: document.querySelectorAll('*').length,
    markers: document.querySelectorAll('.leaflet-marker-icon').length,
    paths: document.querySelectorAll('.leaflet-pane path').length,
    heapMB: Math.round(performance.memory.usedJSHeapSize / 1e5) / 10,
  })

  /** The functions that cost the most over `seconds`, sampled (self time and total, in ms per second). */
  async function profile(seconds = 10, top = 25) {
    const profiler = new Profiler({ sampleInterval: 1, maxBufferSize: 200000 })
    await sleep(seconds * 1000)
    const trace = await profiler.stop()
    const self = {}
    const total = {}
    const name = (frame) => `${trace.frames[frame].name || '(anonymous)'}:${trace.frames[frame].line ?? ''}`
    trace.samples.forEach((s, i) => {
      if (s.stackId === undefined) return
      const ms = (trace.samples[i + 1]?.timestamp ?? s.timestamp) - s.timestamp
      let stack = trace.stacks[s.stackId]
      const leaf = s.marker ? `[${s.marker}]` : name(stack.frameId)
      self[leaf] = (self[leaf] ?? 0) + ms
      const seen = new Set()
      for (; stack; stack = trace.stacks[stack.parentId]) seen.add(name(stack.frameId))
      seen.forEach((n) => (total[n] = (total[n] ?? 0) + ms))
    })
    const best = (o) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, top).map(([n, ms]) => `${(ms / seconds).toFixed(1)} ${n}`)
    return { self: best(self), total: best(total) }
  }

  async function run() {
    const result = { hidden: document.hidden, size: [innerWidth, innerHeight], dpr: devicePixelRatio, ...counts() }
    result.live = await live()
    result.pan = await pan()
    result.zoom = await zoom()
    if (document.querySelector('[data-testid="rail-scope"]')) result.filter = await filter()
    return result
  }
  return { run, replay, live, pan, zoom, filter, counts, profile, frames, sleep }
})()
