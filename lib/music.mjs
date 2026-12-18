// Optional dsh-whale-music integration. The source plugin owns media capture and lyric lookup; this adapter only
// keeps the newest snapshot and projects the current lyric for the widget's existing authenticated read route.
export function createMusicIntegration(events) {
  let available = false
  let media = null
  let lyrics = null
  let settings = {}

  events.on('dsh-whale-music/event', (event) => {
    if (!event || typeof event !== 'object') return
    if (event.t === 'unavailable') {
      available = false
      media = null
      lyrics = null
      settings = {}
      return
    }
    if (event.t === 'state') {
      available = true
      media = event.media || null
      settings = event.settings || {}
    } else if (event.t === 'lyrics') {
      lyrics = event.lyrics || null
    }
  })
  // The source answers with its current state and lyrics. It also publishes once on its own startup, so either plugin
  // can load first without a dependency or a startup delay.
  events.emit('dsh-whale-music/resync', {})

  function payload(now = Date.now()) {
    const lines = lyrics && Array.isArray(lyrics.lines) ? lyrics.lines : []
    if (!available || !media || media.status !== 'Playing' || media.noPos || settings.lyrics === false || !lines.length || lyrics.instrumental || lyrics.nameOnly) {
      return { ok: true, available: false }
    }
    const offset = Number(settings.offsets && settings.offsets[media.proc]) || 0
    const pos = Math.max(0, Number(media.pos) || 0) + (media.still ? 0 : Math.max(0, now - Number(media.at) || 0)) + offset
    let index = -1
    for (let i = 0; i < lines.length && Number(lines[i].t) <= pos; i++) index = i
    const line = index >= 0 ? lines[index] : null
    const text = line && String(line.text || '').trim()
    if (!text) return { ok: true, available: false }
    const title = String(media.title || '').trim()
    const artist = String(media.artist || '').trim()
    return {
      ok: true,
      available: true,
      key: [media.app, title, artist, index, text].join('\u0000'),
      title,
      artist,
      text,
      translation: settings.translation === false ? '' : String(line.tr || '').trim(),
      index,
      lineAt: Number(line.t) || 0,
      nextAt: index + 1 < lines.length ? Number(lines[index + 1].t) || 0 : 0,
    }
  }

  return { payload }
}
