import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { createMusicIntegration } from '../lib/music.mjs'

function hostHarness() {
  const listeners = new Map()
  const emitted = []
  const events = {
    on(name, listener) { listeners.set(name, listener) },
    emit(name, value) { emitted.push({ name, value }) },
  }
  const music = createMusicIntegration(events)
  return {
    music,
    emitted,
    send(event) { listeners.get('dsh-whale-music/event')(event) },
  }
}

function playingState(now) {
  return {
    t: 'state',
    media: {
      app: 'com.spotify.client', proc: 'Spotify', title: 'Song', artist: 'Artist', album: 'Album',
      status: 'Playing', pos: 4000, at: now - 2000, dur: 20000, noPos: false, still: false,
    },
    settings: { lyrics: true, translation: true, offsets: {} },
  }
}

const lyricsEvent = {
  t: 'lyrics',
  lyrics: {
    instrumental: false,
    lines: [
      { t: 0, text: 'first', tr: '第一行' },
      { t: 5000, text: 'second', tr: '第二行' },
      { t: 10000, text: 'third', tr: '第三行' },
    ],
  },
}

test('music adapter requests a snapshot without requiring a load order', () => {
  const harness = hostHarness()
  assert.equal(harness.emitted[0].name, 'dsh-whale-music/resync')
  assert.deepEqual(harness.music.payload(), { ok: true, available: false })
})

test('music adapter selects and translates the current line from the live position', () => {
  const now = Date.now()
  const harness = hostHarness()
  harness.send(playingState(now))
  harness.send(lyricsEvent)
  const line = harness.music.payload(now)
  assert.equal(line.available, true)
  assert.equal(line.text, 'second')
  assert.equal(line.translation, '第二行')
  assert.equal(line.index, 1)
  assert.equal(line.nextAt, 10000)
  assert.equal(line.title, 'Song')
  assert.equal(harness.music.payload(now + 100).key, line.key)
})

test('music adapter honors offsets and translation settings', () => {
  const now = Date.now()
  const harness = hostHarness()
  const state = playingState(now)
  state.settings.offsets.Spotify = 4500
  state.settings.translation = false
  harness.send(state)
  harness.send(lyricsEvent)
  const line = harness.music.payload(now)
  assert.equal(line.text, 'third')
  assert.equal(line.translation, '')
})

test('music adapter hides paused, lyricless, and unavailable states', () => {
  const now = Date.now()
  const harness = hostHarness()
  const state = playingState(now)
  state.media.status = 'Paused'
  harness.send(state)
  harness.send(lyricsEvent)
  assert.equal(harness.music.payload(now).available, false)
  harness.send(playingState(now))
  harness.send({ t: 'lyrics', lyrics: null })
  assert.equal(harness.music.payload(now).available, false)
  harness.send(lyricsEvent)
  assert.equal(harness.music.payload(now).available, true)
  harness.send({ t: 'unavailable' })
  assert.equal(harness.music.payload(now).available, false)
})

function frontendHarness() {
  const listeners = new Map()
  const attributes = new Set()
  const ownershipEvents = []
  const context = {
    bubbleOn: true,
    bubbleShown: false,
    bubbleScene: null,
    drag: null,
    menuOpen: false,
    whaleSysItem: null,
    whaleSysQueue: [],
    document: {
      hidden: false,
      documentElement: {
        hasAttribute(name) { return attributes.has(name) },
        toggleAttribute(name, on) { if (on) attributes.add(name); else attributes.delete(name) },
      },
      dispatchEvent(event) { ownershipEvents.push(event.type) },
    },
    CustomEvent: class CustomEvent { constructor(type) { this.type = type } },
    Date,
    clearTimeout() {},
    setTimeout() { return 1 },
    fetch() { return new Promise(() => {}) },
    applyDefaultFrame() { context.frames++ },
    applyBubbleLines(lines) { context.rendered = lines; context.renders++ },
    sceneOpen(kind, render) {
      context.bubbleScene = { kind }
      context.bubbleShown = true
      render()
      context.musicIdleOwnership()
    },
    hideBubble() {
      context.bubbleScene = null
      context.bubbleShown = false
      context.musicIdleOwnership()
    },
    root: {
      addEventListener(name, listener) { listeners.set(name, listener) },
    },
    frames: 0,
    renders: 0,
    rendered: null,
    ownershipEvents,
  }
  const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
  const source = fs.readFileSync(path.join(root, 'assets', 'whale-widget.js'), 'utf8')
  const start = source.indexOf('// ===== 空闲歌词：')
  const end = source.indexOf('\nfunction pollLastTurn()', start)
  assert.ok(start >= 0 && end > start)
  vm.createContext(context)
  vm.runInContext(source.slice(start, end), context)
  return { context, listeners }
}

function lyric(key = 'one', text = '第一句') {
  return { available: true, key, title: 'Song', artist: 'Artist', text, translation: '翻译' }
}

test('idle lyric opens once and updates only when the song or line changes', () => {
  const { context } = frontendHarness()
  context.musicIdleData = lyric()
  context.musicIdleSync()
  assert.equal(context.bubbleScene.kind, 'music')
  assert.equal(context.rendered[1].t, '第一句')
  assert.equal(context.renders, 1)
  assert.equal(context.document.documentElement.hasAttribute('data-dshw-music-active'), true)
  assert.equal(context.ownershipEvents.length, 1)
  context.musicIdleSync()
  assert.equal(context.renders, 1)
  assert.equal(context.ownershipEvents.length, 1)
  context.musicIdleData = lyric('two', '第二句')
  context.musicIdleSync()
  assert.equal(context.rendered[1].t, '第二句')
  assert.equal(context.renders, 2)
})

test('idle lyric yields to other bubbles, hover, menus, and dragging', () => {
  const { context, listeners } = frontendHarness()
  context.musicIdleData = lyric()
  context.bubbleScene = { kind: 'custom' }
  context.bubbleShown = true
  context.musicIdleSync()
  assert.equal(context.bubbleScene.kind, 'custom')
  context.bubbleScene = null
  context.bubbleShown = false
  context.musicIdleSync()
  assert.equal(context.bubbleScene.kind, 'music')
  listeners.get('pointerenter')()
  assert.equal(context.bubbleShown, false)
  assert.equal(context.document.documentElement.hasAttribute('data-dshw-music-active'), false)
  listeners.get('pointerleave')()
  context.musicIdleSync()
  assert.equal(context.bubbleShown, false)
  context.musicIdleHoldUntil = 0
  context.musicIdleSync()
  assert.equal(context.bubbleScene.kind, 'music')
  listeners.get('pointerdown')()
  assert.equal(context.bubbleShown, false)
  context.musicIdleHoldUntil = 0
  context.menuOpen = true
  context.musicIdleSync()
  assert.equal(context.bubbleShown, false)
  context.menuOpen = false
  context.drag = { active: true }
  context.musicIdleSync()
  assert.equal(context.bubbleShown, false)
})

test('idle lyric closes when music becomes unavailable and respects the bubble switch', () => {
  const { context } = frontendHarness()
  context.musicIdleData = lyric()
  context.musicIdleSync()
  assert.equal(context.bubbleShown, true)
  context.musicIdleData = { available: false }
  context.musicIdleSync()
  assert.equal(context.bubbleShown, false)
  context.musicIdleData = lyric()
  context.bubbleOn = false
  context.musicIdleSync()
  assert.equal(context.bubbleShown, false)
})
