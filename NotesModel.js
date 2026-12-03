// Omaslots: pure helpers shared by the service and the panel. No QML here, so
// tests/notes-model.test.js can run them under plain node.

// How many slots show: 9 by default (one per Ctrl/Alt+1–9), adjustable from 5
// to 9 (slotCount in the widget's shell.json settings). Files for hidden slots
// stay on disk.
var MinSlots = 5
var MaxSlots = 9
var DefaultSlots = 9
var DotCount = DefaultSlots
// A scratchpad, not a vault: one slot holds at most ~1 MB of text.
var MaxNoteLength = 1000000

// ---------------------------------------------------------------- palette

// Slot colors from the active Omarchy theme. Themes name their colors
// (red, yellow, ...) or number them (color1 ...); either works. Anything the
// theme leaves out falls back to Tokyo Night, the theme the design was drawn on.
var DotColorKeys = [
  ["red", "color1"],
  ["yellow", "color3"],
  ["green", "color2"],
  ["blue", "color4"],
  ["magenta", "color5"],
  ["cyan", "color6"],
  ["orange"],
  ["bright_magenta", "color13"],
  ["bright_cyan", "color14"]
]
var DefaultDotColors = [
  "#f7768e", "#e0af68", "#9ece6a", "#7aa2f7", "#ad8ee6",
  "#449dab", "#eb927b", "#bb9af7", "#0db9d7"
]

// The panel's own surfaces, read from the same colors.toml. Each role lists the
// theme keys to try in order; the hex is only a fallback for a missing key.
var PaletteKeys = {
  background: [["background", "color0"], "#1a1b26"],
  darkerBackground: [["darker_background"], "#0e0e14"],
  lighterBackground: [["lighter_background"], "#24283b"],
  foreground: [["foreground", "color7"], "#a9b1d6"],
  dimForeground: [["dark_foreground", "color8"], "#565f89"],
  brightForeground: [["bright_foreground", "color15"], "#c0caf5"],
  accent: [["accent", "color4"], "#7aa2f7"],
  muted: [["muted", "color8"], "#414868"],
  selection: [["selection"], "#292e42"],
  success: [["green", "color2"], "#9ece6a"]
}

function themeTokens(raw) {
  var found = {}
  var lines = String(raw || "").split("\n")
  for (var i = 0; i < lines.length; i++) {
    var match = lines[i].match(/^\s*([A-Za-z0-9_-]+)\s*=\s*["']?(#[0-9A-Fa-f]{6})\b/)
    if (match) found[match[1]] = match[2]
  }
  return found
}

function pickToken(found, keys, fallback) {
  for (var k = 0; k < keys.length; k++) if (found[keys[k]]) return found[keys[k]]
  return fallback
}

function parseThemeColors(raw) {
  var found = themeTokens(raw)
  var colors = []
  for (var d = 0; d < DotColorKeys.length; d++) colors.push(pickToken(found, DotColorKeys[d], DefaultDotColors[d]))
  return colors
}

function parseThemePalette(raw) {
  var found = themeTokens(raw)
  var palette = {}
  for (var role in PaletteKeys) palette[role] = pickToken(found, PaletteKeys[role][0], PaletteKeys[role][1])
  return palette
}

var DefaultPalette = parseThemePalette("")

// ---------------------------------------------------------------- slots

// Shared clamp for the slot-count setting: below 5 is 5, above 9 is 9, and
// anything that isn't a whole number falls back to DefaultSlots (9).
function slotCount(value) {
  var n = typeof value === "string" && value.trim() !== "" ? Number(value) : value
  if (typeof n !== "number" || !isFinite(n) || Math.floor(n) !== n) return DefaultSlots
  return Math.max(MinSlots, Math.min(MaxSlots, n))
}

// IPC `slots <5-9|reset>`: a session-only preview of another slot count.
// Strict on purpose (it's typed by hand): only a whole number 5–9 or the word
// "reset". Returns { action: "set", count } | { action: "reset" } |
// { action: "error" }. Never written to shell.json.
function parseSlotsArg(value) {
  var s = String(value === undefined || value === null ? "" : value).trim().toLowerCase()
  if (s === "reset" || s === "default") return { action: "reset", count: 0 }
  if (!/^[0-9]$/.test(s)) return { action: "error", count: 0 }
  var n = parseInt(s, 10)
  if (n < MinSlots || n > MaxSlots) return { action: "error", count: 0 }
  return { action: "set", count: n }
}

// The slot count in effect: a session preview (5–9; 0 = none) wins over
// the shell.json setting.
function effectiveSlotCount(configured, preview) {
  var p = Number(preview) || 0
  return p >= MinSlots && p <= MaxSlots ? p : slotCount(configured)
}

// A slot index (0-based) kept inside the first `count` slots.
function clampDot(index, count) {
  var limit = count === undefined ? DotCount : slotCount(count)
  var n = parseInt(index, 10)
  if (isNaN(n)) return 0
  return Math.max(0, Math.min(limit - 1, n))
}

// Stops at the first non-space character, so a long note costs nothing.
function isEmptyNote(text) {
  return !/\S/.test(String(text === undefined || text === null ? "" : text))
}

// The first slot (0-based) among the first `count` that holds nothing, or -1.
function firstEmptySlot(notes, count) {
  var n = slotCount(count)
  for (var i = 0; i < n; i++) if (isEmptyNote(notes ? notes[i] : "")) return i
  return -1
}

// Ctrl+Shift+V. Empty clipboard: nothing. A free slot: fill the first one.
// Every slot full: insert at the caret in the current slot.
function pastePlan(notes, count, clip, current) {
  if (isEmptyNote(clip)) return { action: "none", slot: -1 }
  var empty = firstEmptySlot(notes, count)
  if (empty !== -1) return { action: "fill", slot: empty }
  return { action: "insert", slot: clampDot(current, count) }
}

// ---------------------------------------------------------------- editor sync

// The editor holds the text of exactly one slot, `editorSlot` (-1 before the
// first load). Whenever the selected slot is a different one, however it got
// selected (IPC `dot N`, Ctrl+N, a click, a paste into the first empty slot, the
// saved state loading late, or the slot count dropping), the editor must load
// the selected slot's text before anything else happens. Typing is always
// saved to `editorSlot`, never to the selected slot, so even a missed reload
// can't write one note's text over another.
//
// Returns { slot, text } to load, or null when the editor is already showing
// the selected slot (or the notes aren't read yet).
function editorLoad(editorSlot, selected, notes, ready) {
  if (!ready) return null
  var slot = parseInt(selected, 10)
  if (isNaN(slot) || slot < 0 || slot >= MaxSlots) return null
  if (editorSlot === slot) return null
  return { slot: slot, text: sanitizeNote(notes ? notes[slot] : "") }
}

// ---------------------------------------------------------------- reloads
//
// A note file changed on disk (FileView's watcher). That happens for three
// reasons, and only one of them may touch the text being edited:
//   1. our own write coming back (the watcher sees every save we make);
//   2. an OLDER write of ours coming back late, after newer typing has been
//      saved too (two quick saves, the first one's reload lands last);
//   3. another program edited the file.
// In 0.4.x, case 2 looked like case 3 once the newer save had cleared the
// "unsaved" flag, so the stale text replaced the editor's: the word typed in
// between ("bar") vanished. Now every write we make is remembered until its
// echo comes back, and an echo is never applied.
//
//   disk     the file's text as just read
//   current  what the editor / service holds now (always the newest)
//   dirty    there is typing newer than the last save
//   pending  our recent writes, oldest first: plain strings, or
//            { text, at } (at = when it was written, ms)
//   opts     optional { now, typedAt, quietMs, memoryMs }: when the last
//            keystroke reached the service, how long typing counts as
//            "still going", how long a write is remembered
//
// Returns { action, pending, recheck }:
//   "same"  disk already equals current: nothing to do
//   "echo"  one of our own writes (maybe an old one): ignore it
//   "keep"  someone else wrote, but there's newer typing (unsaved, or typed
//           within quietMs): keep the typing. recheck = true when nothing is
//           unsaved: read the file again once typing pauses, and take it then
//           if it still isn't ours
//   "take"  someone else wrote, nothing local is unsaved and nobody typed
//           for quietMs: show theirs
//
// 0.5.1 (B1): an echo no longer removes writes from the list. A save can
// make the watcher fire more than once (before 0.6.2: the atomic rename, then
// the chmod to 600), and reads can finish out of order, so an older write's second
// echo used to arrive after the list had forgotten it and was taken as an
// outside edit: the editor was patched back to an older text mid-typing,
// and the newer echo then patched it forward again with the caret left
// behind. Writes are now kept (bounded, and for memoryMs) and matched every
// time, and nothing is ever taken while the user is typing.
var MaxPendingWrites = 16
var TypingQuietMs = 1500
var OwnWriteMemoryMs = 30000

function writeText(entry) {
  return entry !== null && typeof entry === "object" ? entry.text : entry
}

// The writes still worth matching an echo against (strings never expire).
function pruneWrites(pending, now, memoryMs) {
  var list = Array.isArray(pending) ? pending : []
  var keep = memoryMs === undefined ? OwnWriteMemoryMs : memoryMs
  var out = []
  for (var i = 0; i < list.length; i++) {
    var e = list[i]
    if (e !== null && typeof e === "object" && now !== undefined && now - e.at > keep) continue
    out.push(e)
  }
  return out
}

function isOwnWrite(pending, text, now, memoryMs) {
  var list = pruneWrites(pending, now, memoryMs)
  for (var i = list.length - 1; i >= 0; i--) if (writeText(list[i]) === text) return true
  return false
}

function reloadDecision(disk, current, dirty, pending, opts) {
  var o = opts || {}
  var list = pruneWrites(pending, o.now, o.memoryMs)
  if (disk === current) return { action: "same", pending: list, recheck: false }
  if (isOwnWrite(list, disk)) return { action: "echo", pending: list, recheck: false }
  if (dirty) return { action: "keep", pending: list, recheck: false }
  var quiet = o.quietMs === undefined ? TypingQuietMs : o.quietMs
  if (o.now !== undefined && o.typedAt && o.now - o.typedAt < quiet)
    return { action: "keep", pending: list, recheck: true }
  return { action: "take", pending: list, recheck: false }
}

// Remember a write (bounded: a long burst of saves only keeps the newest
// few). `at` (ms) is optional; without it the entry never expires.
function rememberWrite(pending, text, at) {
  var list = Array.isArray(pending) ? pending.slice() : []
  var entry = at === undefined ? text : { text: text, at: at }
  if (list.length && writeText(list[list.length - 1]) === text) {
    list[list.length - 1] = entry
    return list
  }
  list.push(entry)
  while (list.length > MaxPendingWrites) list.shift()
  return list
}

// The panel's side of an outside change (the service bumped its revision).
//   fresh       the service's text for the editor's slot
//   editorText  what the editor holds now
//   info        { own: fresh is one of our writes or held texts,
//                 historyKnown: `own` was checked against the service's full
//                 write history (a 0.5.1 service; an older one still running
//                 until the shell restarts has none),
//                 typedAgoMs: since the last keystroke, unsaved: the service
//                 still has typing to save, quietMs }
// Returns "none" (already equal), "echo" (ours: never applied; the editor's
// text is handed back to the service), "keep" (typing is newer: leave the
// editor alone) or "apply" (a real outside edit).
// Within quietMs of a keystroke a change is applied only when it is known
// to differ from every recent write of ours; otherwise typing wins.
function outsideDecision(fresh, editorText, info) {
  var i = info || {}
  if (fresh === editorText) return "none"
  if (i.own) return "echo"
  var quiet = i.quietMs === undefined ? TypingQuietMs : i.quietMs
  var typing = i.typedAgoMs !== undefined && i.typedAgoMs < quiet
  if (typing && (i.unsaved || i.historyKnown === false)) return "keep"
  return "apply"
}

// Where a position (caret, selection end) lands after `patch` is applied,
// worked out from the positions at apply time. Before the change (or right
// at the start of a replaced range): unmoved. At or after its end, an
// insertion right at the caret included: shifted by the change, so typing
// continues after the new text, never before it (0.5.0 kept the caret in
// front of an insertion, so the next keys landed N characters back). Inside
// a replaced range: just after the replacement.
function mapPosition(pos, patch) {
  if (!patch) return pos
  if (pos < patch.start || (pos === patch.start && patch.end > patch.start)) return pos
  if (pos >= patch.end) return pos + patch.text.length - (patch.end - patch.start)
  return patch.start + patch.text.length
}

// The smallest single replacement that turns `before` into `after`:
// { start, end, text } (replace before[start, end) with text), or null when
// they're equal. An outside change is applied to the editor this way, so the
// caret stays put and Ctrl+Z can take it back, instead of `editor.text = …`,
// which empties the undo history.
function textPatch(before, after) {
  var a = String(before === undefined || before === null ? "" : before)
  var b = String(after === undefined || after === null ? "" : after)
  if (a === b) return null
  var max = Math.min(a.length, b.length)
  var head = 0
  while (head < max && a.charCodeAt(head) === b.charCodeAt(head)) head++
  // Never split a surrogate pair.
  if (head > 0 && head < a.length && /[\uDC00-\uDFFF]/.test(a.charAt(head))) head--
  var tail = 0
  while (tail < max - head && a.charCodeAt(a.length - 1 - tail) === b.charCodeAt(b.length - 1 - tail)) tail++
  if (tail > 0 && /[\uDC00-\uDFFF]/.test(a.charAt(a.length - tail))) tail--
  return { start: head, end: a.length - tail, text: b.slice(head, b.length - tail) }
}

// ---------------------------------------------------------------- incremental styling

// Which lines changed between two versions of a note, as one splice:
// { start, removeCount, insert: [new lines] }, or null when nothing did.
// The panel keeps one styled row per line and re-styles only this range, so
// a keystroke in a 500-line note touches one row, not the whole note.
function lineDiff(oldLines, newLines) {
  var a = oldLines || []
  var b = newLines || []
  var max = Math.min(a.length, b.length)
  var head = 0
  while (head < max && a[head] === b[head]) head++
  if (head === a.length && head === b.length) return null
  var tail = 0
  while (tail < max - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  return { start: head, removeCount: a.length - head - tail, insert: b.slice(head, b.length - tail) }
}

// The one splice that turns the panel's line rows into exactly newLines.
// prevLines is what the panel believes the rows hold; rowCount is how many
// rows the model really has. A diff is only trusted when the two agree and no
// full rebuild was asked for (theme / slot color / font change); otherwise
// every row is replaced: { start: 0, removeCount: rowCount, insert: all }.
// Applying the result to a rowCount-long list always leaves newLines.length
// rows, so stale lines from another slot can never survive below the text.
function lineRowsPlan(prevLines, rowCount, newLines, rebuild) {
  var b = newLines || []
  var a = prevLines || []
  var n = Math.max(0, rowCount | 0)
  if (rebuild || a.length !== n)
    return { start: 0, removeCount: n, insert: b.slice() }
  return lineDiff(a, b)
}

// ---------------------------------------------------------------- windowed styling (0.5.1)
//
// 0.5.0 built one rich-text row per line, all of them, so a 600-line note
// cost ~0.6 s to switch to and ~26 ms per key. Now only the lines in view
// (plus a margin) have a row. A fixed pool of rows is recycled: line L is
// always drawn by row L % capacity, so scrolling one line re-uses one row and
// a keystroke re-styles only the line it touched. Each row is placed at the
// editor's own y for its line, so wrapping always matches the editor.
//
// The per-line style cache keeps the old "one entry per line" rule
// (lineRowsPlan): cache.length === lines.length after every edit; null means
// "style this line when it's next in view".

// Where each line starts in the text (character offsets).
function lineStarts(lines) {
  var out = []
  var at = 0
  var ls = lines || []
  for (var i = 0; i < ls.length; i++) {
    out.push(at)
    at += ls[i].length + 1
  }
  return out
}

// The line holding character `pos` (binary search over lineStarts).
function lineIndexAt(starts, pos) {
  var lo = 0, hi = (starts ? starts.length : 0) - 1
  if (hi < 0) return 0
  while (lo < hi) {
    var mid = (lo + hi + 1) >> 1
    if (starts[mid] <= pos) lo = mid
    else hi = mid - 1
  }
  return lo
}

// The last line whose top is at or above `y`. topOf(i) is line i's top in
// pixels (non-decreasing); it's only called O(log count) times.
function lineAtY(count, topOf, y) {
  var n = Math.max(0, count | 0)
  if (n === 0) return 0
  var lo = 0, hi = n - 1
  while (lo < hi) {
    var mid = (lo + hi + 1) >> 1
    if (topOf(mid) <= y) lo = mid
    else hi = mid - 1
  }
  return lo
}

// How many rows the pool needs: every line is at least one lineHeight tall,
// so a view shows at most ceil(view / line) + 1 lines; plus the margins.
function windowCapacity(viewHeight, lineHeight, marginLines) {
  var l = Math.max(1, Number(lineHeight) || 1)
  var v = Math.max(0, Number(viewHeight) || 0)
  var m = Math.max(0, marginLines | 0)
  return Math.ceil(v / l) + 1 + 2 * m + 1
}

// Lines to draw: the visible ones (firstVisible..lastVisible) plus up to
// marginLines on each side, never more than `capacity` (the margins give way
// first), clamped to the note. { first, last }; last < first means none.
function windowRange(count, firstVisible, lastVisible, marginLines, capacity) {
  var n = Math.max(0, count | 0)
  var cap = Math.max(1, capacity | 0)
  if (n === 0) return { first: 0, last: -1 }
  var fv = Math.max(0, Math.min(n - 1, firstVisible | 0))
  var lv = Math.max(fv, Math.min(n - 1, lastVisible | 0))
  if (lv - fv + 1 > cap) lv = fv + cap - 1
  var m = Math.max(0, marginLines | 0)
  var first = Math.max(0, fv - m)
  var last = Math.min(n - 1, lv + m)
  while (last - first + 1 > cap) {
    if (fv - first >= last - lv && first < fv) first++
    else if (last > lv) last--
    else first++
  }
  return { first: first, last: last }
}

// Which line each pooled row shows: line L in [first, last] goes to row
// L % capacity, every other row is -1 (hidden). `changed` lists the rows
// whose line differs from `prev`, the only ones that need new content.
function windowPlan(prev, first, last, capacity) {
  var cap = Math.max(1, capacity | 0)
  var slots = []
  for (var k = 0; k < cap; k++) slots.push(-1)
  for (var line = Math.max(0, first); line <= last && line - first < cap; line++) slots[line % cap] = line
  var changed = []
  var p = prev || []
  for (var j = 0; j < cap; j++) if (p[j] !== slots[j]) changed.push(j)
  return { slots: slots, changed: changed }
}

// Keep the per-line style cache in step with an edit: the same splice as the
// lines (lineRowsPlan), with null for every new or changed line. A cache
// whose length doesn't match prevLines, or a rebuild, is replaced whole.
// Returns { cache, splice } (splice null when nothing changed).
function lineCachePlan(cache, prevLines, lines, rebuild) {
  var c = Array.isArray(cache) ? cache : []
  var d = lineRowsPlan(prevLines, c.length, lines, rebuild)
  if (!d) return { cache: c, splice: null }
  var out = c.slice(0, d.start)
  for (var i = 0; i < d.insert.length; i++) out.push(null)
  for (var j = d.start + d.removeCount; j < c.length; j++) out.push(c[j])
  return { cache: out, splice: d }
}

// The window's self-check, the windowed form of "rows == lines": every line
// in [first, last] is shown by row L % capacity holding exactly that line's
// text, and every other row is hidden.
function checkWindow(rowLines, rowSources, lines, first, last, capacity) {
  var cap = Math.max(1, capacity | 0)
  if (!rowLines || rowLines.length !== cap || !rowSources || rowSources.length !== cap) return false
  for (var k = 0; k < cap; k++) {
    var line = rowLines[k]
    if (line === -1) {
      if (first <= last && (k - first % cap + cap) % cap <= last - first) return false
      continue
    }
    if (line < first || line > last || line % cap !== k) return false
    if (rowSources[k] !== lines[line]) return false
  }
  return true
}

// ---------------------------------------------------------------- safe storage

// 0.6.3: every read, save, change check and editor launch goes through
// storage.pl (perl, shipped with Omarchy) in the plugin folder. It walks to
// the folder from / one checked component at a time (each a real directory
// of root or the user that nobody else can write; the folder itself the
// user's, mode exactly 700), then works only relative to the folder it
// entered, opens files without following links and checks the opened file
// itself. The file is one of a fixed set of plain names, missing or a
// regular file of the user (never a link, a folder, a FIFO or a device).
// See storage.pl's header. These functions only build its argv and read
// its answers.

// The only files the plugin ever touches, each directly inside its folder.
function isStorageName(name) {
  var s = String(name === undefined || name === null ? "" : name)
  if (s === "" || s === "." || s === ".." || s.indexOf("/") !== -1) return false
  return /^([1-9]\.md|state\.json)$/.test(s)
}

function noteFileNames(count) {
  var out = []
  for (var i = 1; i <= (count || MaxSlots); i++) out.push(i + ".md")
  return out
}

// storage.pl's own absolute path, from Qt.resolvedUrl("storage.pl")
// ("file:///…/storage.pl"). Anything but a local file URL gives "" (and
// then every storage command is refused).
function fileUrlToPath(url) {
  var s = String(url === undefined || url === null ? "" : url)
  if (s.indexOf("file:///") !== 0) return ""
  var p = s.slice("file://".length)
  try { p = decodeURIComponent(p) } catch (e) { return "" }
  return safeAbsolutePath(p) ? p : ""
}

function storageHelperOk(helper) {
  var s = String(helper === undefined || helper === null ? "" : helper)
  return safeAbsolutePath(s) && /\/storage\.pl$/.test(s)
}

// ["perl", "--", helper, mode, …]: perl stops reading its own options at
// "--", so nothing after it is taken as a perl switch.
function helperArgv(helper, mode, args) {
  return ["perl", "--", String(helper), mode].concat(args)
}

// Setup: each folder's missing parts are created (700) on the anchored walk;
// one that exists but fails the check is never repaired or followed: the
// refused path goes to stdout and the helper exits 1.
function setupCommand(helper, dirs) {
  var list = Array.isArray(dirs) ? dirs : [dirs]
  if (!storageHelperOk(helper) || !list.length) return null
  for (var i = 0; i < list.length; i++) if (!safeAbsolutePath(list[i])) return null
  return helperArgv(helper, "setup", list.map(String))
}

function listCommand(helper, mode, dir, names) {
  var list = Array.isArray(names) ? names : [names]
  if (!storageHelperOk(helper) || !safeAbsolutePath(dir) || !list.length) return null
  for (var i = 0; i < list.length; i++) if (!isStorageName(list[i])) return null
  return helperArgv(helper, mode, [String(dir)].concat(list.map(String)))
}

// Read: the text, mtime, size and identity of each file, from the opened file.
function readCommand(helper, dir, names) { return listCommand(helper, "read", dir, names) }

// Stat: the same facts without opening anything (change detection, ages).
function statCommand(helper, dir, names) { return listCommand(helper, "stat", dir, names) }

function emptyEntry(status) {
  return { status: status, text: "", mtime: 0, size: 0, ino: "" }
}

// One file of the helper's answer -> { status, text, mtime, size, ino }.
// "ok" and "missing" are the only statuses that allow reading or saving;
// anything else ("unsafe", "toolarge", unknown) is passed on as not safe.
function storageEntry(f) {
  if (!f || typeof f !== "object") return emptyEntry("unsafe")
  if (f.status === "missing") return emptyEntry("missing")
  if (f.status !== "ok") return emptyEntry(f.status === "toolarge" ? "toolarge" : "unsafe")
  return {
    status: "ok",
    text: typeof f.text === "string" ? f.text : "",
    mtime: Number(f.mtime) || 0,
    size: Number(f.size) || 0,
    ino: String(f.ino === undefined || f.ino === null ? "" : f.ino)
  }
}

// read/stat output -> { dirOk, files: { name: entry } }. Output that isn't
// the helper's JSON counts as an unsafe folder; a name it didn't report
// counts as unsafe.
function parseStorage(raw, names) {
  var out = { dirOk: false, files: {} }
  var list = names || []
  for (var i = 0; i < list.length; i++) out.files[list[i]] = emptyEntry("unsafe")
  var data = null
  try { data = JSON.parse(String(raw || "")) } catch (e) { return out }
  if (!data || typeof data !== "object" || data.dir !== "ok") return out
  out.dirOk = true
  var files = data.files && typeof data.files === "object" ? data.files : {}
  for (var j = 0; j < list.length; j++) {
    if (Object.prototype.hasOwnProperty.call(files, list[j])) out.files[list[j]] = storageEntry(files[list[j]])
  }
  return out
}

// write output (the new file's facts) -> entry, or null when there's none.
function parseWritten(raw) {
  var data = null
  try { data = JSON.parse(String(raw || "")) } catch (e) { return null }
  var f = storageEntry(data)
  return f.status === "ok" && f.ino !== "" ? f : null
}

// What a poll compares: a different value means the file changed (or was
// replaced, removed or turned unsafe) since it was last read or saved.
function fileFingerprint(f) {
  var e = f && typeof f === "object" ? f : emptyEntry("unsafe")
  if (e.status !== "ok") return String(e.status || "unsafe")
  return "ok " + e.ino + " " + e.mtime + " " + e.size
}

// UTF-8 bytes of a JS string (a lone surrogate counts as U+FFFD, 3 bytes).
function utf8Length(text) {
  var s = String(text === undefined || text === null ? "" : text)
  var n = 0
  for (var i = 0; i < s.length; i++) {
    var c = s.charCodeAt(i)
    if (c < 0x80) n += 1
    else if (c < 0x800) n += 2
    else if (c >= 0xD800 && c <= 0xDBFF && i + 1 < s.length
      && s.charCodeAt(i + 1) >= 0xDC00 && s.charCodeAt(i + 1) <= 0xDFFF) { n += 4; i++ }
    else n += 3
  }
  return n
}

// The save: the text arrives on stdin, never on the command line, and must
// be exactly the announced number of bytes (a cut-off stdin never replaces
// a note). storage.pl writes a 600 temp file inside the entered folder,
// checks it, re-checks the folder and entry, and renames it over the note
// (rename replaces a link itself and never follows it). On any failure only
// its own temp file is removed and the old note stays as it was.
function writeCommand(helper, dir, name, text) {
  if (!storageHelperOk(helper) || !safeAbsolutePath(dir) || !isStorageName(name)) return null
  return helperArgv(helper, "write", [String(dir), String(name), String(utf8Length(text))])
}

// "~/Documents/Omaslots" for the warning line.
function tildePath(p, home) {
  var s = String(p === undefined || p === null ? "" : p)
  var h = String(home || "")
  return h !== "" && h !== "/" && s.indexOf(h + "/") === 0 ? "~" + s.slice(h.length) : s
}

// ---------------------------------------------------------------- labels

// Note text shown in a tooltip or label: one line, no control characters, and
// markup-shaped text neutralized as a second line of defense (every sink is
// already Text.PlainText).
function plainLabel(text, maxLength) {
  var s = String(text === undefined || text === null ? "" : text)
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/</g, "‹")
    .replace(/>/g, "›")
    .trim()
  var limit = maxLength || 80
  // No trimEnd(): the shell's JS engine doesn't have it (0.5.1 fix).
  return s.length > limit ? s.slice(0, limit - 1).replace(/\s+$/, "") + "…" : s
}

// ---------------------------------------------------------------- age

var Minute = 60 * 1000
var Hour = 60 * Minute
var Day = 24 * Hour

// How old a note is, from its file's mtime: now, 2m, 3h, 2d.
function formatAge(deltaMs) {
  var d = Math.max(0, Number(deltaMs) || 0)
  if (d < Minute) return "now"
  if (d < Hour) return Math.floor(d / Minute) + "m"
  if (d < Day) return Math.floor(d / Hour) + "h"
  return Math.floor(d / Day) + "d"
}

// ---------------------------------------------------------------- text facts

function sanitizeNote(text) {
  var s = String(text === undefined || text === null ? "" : text)
  // Windows line endings would show up as stray characters in the editor.
  s = s.replace(/\r\n?/g, "\n")
  if (s.length > MaxNoteLength) s = s.slice(0, MaxNoteLength)
  return s
}

function wordCount(text) {
  var words = String(text || "").match(/\S+/g)
  return words ? words.length : 0
}

// A token is a word when it has something besides punctuation: letters,
// digits, CJK, emoji all count; a lone "—", "|" or "·" doesn't.
var WordPattern = /[^\s!-\/:-@\[-`{-~–—•·…]/

// Words a person would count: Markdown markers (#, -, [ ], >, **, `, link
// URLs) are dropped, and a token made only of punctuation doesn't count.
function visibleWordCount(text) {
  var lines = String(text || "").split("\n")
  var total = 0
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i]
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) continue
    line = line
      .replace(/^\s*#{1,6}\s+/, "")
      .replace(/^\s*>\s?/, "")
      .replace(ListPattern, "")
      .replace(/\[([^\]\n]*)\]\([^)\s]*\)/g, "$1")
      .replace(/\*\*|__|`|~~/g, " ")
    var words = line.match(/\S+/g) || []
    for (var w = 0; w < words.length; w++) {
      if (WordPattern.test(words[w])) total++
    }
  }
  return total
}

function charCount(text) {
  // Count characters the way a person would: an emoji is one, not two
  // (code points, not UTF-16 units). Counted without building an array of
  // every character, so a 30 KB note costs one regex pass.
  var s = String(text || "")
  var pairs = s.match(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g)
  return s.length - (pairs ? pairs.length : 0)
}

// The footer counter, for the whole note or the selection.
//   lines: a trailing newline doesn't start a counted line ("a\n" is 1 line,
//          "" is 0, "\n" is one empty line).
//   words: visibleWordCount (Markdown markers aren't words).
//   chars: code points, newlines and spaces included.
// U+2029 (what Qt hands back for a paragraph break in a selection) is a newline.
function countText(text) {
  var s = String(text === undefined || text === null ? "" : text).replace(/\r\n?/g, "\n")
    .split(String.fromCharCode(0x2029)).join("\n")
  if (s === "") return { lines: 0, words: 0, chars: 0 }
  var body = s.charAt(s.length - 1) === "\n" ? s.slice(0, -1) : s
  return {
    lines: body.split("\n").length,
    words: visibleWordCount(s),
    chars: charCount(s)
  }
}

// The footer's compact counter, terminal style: "7 ln · 20 wd · 117 ch" (or
// "sel 2 ln · 5 wd · 35 ch" for a selection). `template` is the translated
// string with %1 lines, %2 words, %3 chars; `format` turns a number into the
// language's digits (Commons.I18n.formatNumber). The units are abbreviations,
// so they never change with the count. Every placeholder is filled in one
// pass, so a digit can never be mistaken for a later placeholder.
function formatCounts(template, counts, format) {
  var c = counts || { lines: 0, words: 0, chars: 0 }
  var f = typeof format === "function" ? format : function(n) { return String(n) }
  var values = [c.lines, c.words, c.chars]
  return String(template || "").replace(/%([1-3])/g, function(all, d) {
    return String(f(Number(values[parseInt(d, 10) - 1]) || 0))
  })
}

// ---------------------------------------------------------------- paging

// PageUp / PageDown: how far one page goes, in pixels. One view's height less
// one line, in whole lines, so the line you were on stays in sight.
function pageStep(viewHeight, lineHeight) {
  var l = Math.max(1, Number(lineHeight) || 1)
  var v = Math.max(0, Number(viewHeight) || 0)
  return Math.max(l, Math.floor((v - l) / l) * l)
}

// Where PageUp (direction -1) or PageDown (+1) sends the caret. caretY and
// lineHeight describe the caret's line; contentHeight is the text's height.
// Returns { edge: "start" | "end" | "", y } where `y` is the middle of the
// target line (for positionAt) when edge is "".
function pageTarget(caretY, lineHeight, step, direction, contentHeight) {
  var l = Math.max(1, Number(lineHeight) || 1)
  var y = (Number(caretY) || 0) + l / 2 + (direction < 0 ? -1 : 1) * Math.max(0, Number(step) || 0)
  if (y < 0) return { edge: "start", y: 0 }
  var h = Math.max(0, Number(contentHeight) || 0)
  if (y >= h) return { edge: "end", y: h }
  return { edge: "", y: y }
}

// "Copy all": the note as plain text, without Markdown's inline markers.
// Headings lose their #, quotes their >, **bold** / *italic* / `code` /
// ~~strike~~ their markers, and [text](url) reads "text (url)". List
// markers, checkboxes and dividers stay: they read fine as plain text.
function plainText(text) {
  var lines = sanitizeNote(text).split("\n")
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i]
    if (isDividerLine(line)) continue
    line = line
      .replace(/^(\s*)#{1,6}\s+/, "$1")
      .replace(/^(\s*)>\s?/, "$1")
      .replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, "$1 ($2)")
      .replace(/`([^`\n]+)`/g, "$1")
      .replace(/\*\*([^*\n]+)\*\*|__([^_\n]+)__/g, function(all, a, b) { return a !== undefined ? a : b })
      .replace(/~~([^~\n]+)~~/g, "$1")
      .replace(/(^|[^\w*])\*([^*\s][^*\n]*)\*(?!\*)/g, "$1$2")
      .replace(/(^|[^\w_])_([^_\s][^_\n]*)_(?!\w)/g, "$1$2")
    lines[i] = line
  }
  return lines.join("\n")
}

// The first line that has something on it, without Markdown markers, for the
// slot tooltips and the bar tooltip. Walks the note line by line and stops at
// the first hit, so a 30 KB note isn't split up on every keystroke.
function previewLine(text, maxLength) {
  var limit = maxLength || 60
  var s = String(text || "")
  var at = 0
  while (at <= s.length) {
    var end = s.indexOf("\n", at)
    if (end === -1) end = s.length
    var line = s.slice(at, end)
      .replace(/^\s*(#{1,6}\s+|>\s?|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+)/, "")
      .replace(/\*\*|__|`/g, "")
      .trim()
    at = end + 1
    if (line === "" || /^([-*_])\1{2,}$/.test(line)) continue
    return line.length > limit ? line.slice(0, limit - 1).replace(/\s+$/, "") + "…" : line
  }
  return ""
}

// ---------------------------------------------------------------- lines

// Start and end (exclusive, before the newline) of the line holding `pos`.
function lineBounds(text, pos) {
  var s = String(text || "")
  var p = Math.max(0, Math.min(s.length, pos))
  var start = s.lastIndexOf("\n", p - 1) + 1
  var end = s.indexOf("\n", p)
  if (end === -1) end = s.length
  return { start: start, end: end }
}

var ListPattern = /^(\s*)([-*+]|\d+[.)])(\s+)(\[[ xX]\]\s+)?/

// What a line starts with if it's a list item: indentation, marker, and the
// checkbox if any. Null for an ordinary line.
function listPrefix(line) {
  var m = String(line || "").match(ListPattern)
  if (!m) return null
  return {
    indent: m[1],
    marker: m[2],
    spacing: m[3],
    checkbox: m[4] || "",
    length: m[0].length
  }
}

// Where the checkbox's three characters "[ ]" sit within its line, or null.
function checkboxRange(line) {
  var p = listPrefix(line)
  if (!p || p.checkbox === "") return null
  var start = p.indent.length + p.marker.length + p.spacing.length
  return { start: start, end: start + 3, checked: /\[[xX]\]/.test(p.checkbox) }
}

// An edit is { start, end, text }: replace text[start, end) with `text`.
// The panel applies edits through the editor so Ctrl+Z still undoes them.

// Flip the checkbox on the line holding `pos`. Null if the line has none.
function toggleCheckboxEdit(text, pos) {
  var b = lineBounds(text, pos)
  var range = checkboxRange(String(text).slice(b.start, b.end))
  if (!range) return null
  return { start: b.start + range.start + 1, end: b.start + range.start + 2, text: range.checked ? " " : "x" }
}

// Ctrl+L: make the line a checklist item, or turn a checklist item back into
// a plain line. An existing bullet becomes the checkbox's bullet.
function checklistLineEdit(text, pos) {
  var b = lineBounds(text, pos)
  var line = String(text).slice(b.start, b.end)
  var p = listPrefix(line)
  if (p && p.checkbox !== "") return { start: b.start + p.indent.length, end: b.start + p.length, text: "" }
  if (p) return { start: b.start + p.indent.length, end: b.start + p.length, text: "- [ ] " }
  var indent = line.match(/^\s*/)[0]
  return { start: b.start + indent.length, end: b.start + indent.length, text: "- [ ] " }
}

// Enter at the end of a list item starts the next one; Enter on an empty
// item ends the list. Null means "just insert a newline".
function returnEdit(text, pos) {
  var s = String(text)
  var b = lineBounds(s, pos)
  var line = s.slice(b.start, b.end)
  var p = listPrefix(line)
  if (!p) return null
  if (pos < b.start + p.length) return null
  if (line.slice(p.length).trim() === "") {
    // An empty item: drop its marker and stay on that line.
    return { start: b.start, end: b.end, text: "", cursor: b.start }
  }
  var marker = p.marker
  var num = marker.match(/^(\d+)([.)])$/)
  if (num) marker = (parseInt(num[1], 10) + 1) + num[2]
  var next = "\n" + p.indent + marker + p.spacing + (p.checkbox !== "" ? "[ ] " : "")
  return { start: pos, end: pos, text: next, cursor: pos + next.length }
}

// Tab / Shift+Tab: indent or outdent the line by two spaces.
function indentEdit(text, pos, outdent) {
  var b = lineBounds(text, pos)
  var line = String(text).slice(b.start, b.end)
  if (!outdent) return { start: b.start, end: b.start, text: "  " }
  var lead = line.match(/^ {1,2}|^\t/)
  if (!lead) return null
  return { start: b.start, end: b.start + lead[0].length, text: "" }
}

// A divider line: ---, *** or ___ (spaces between allowed), nothing else.
var DividerPattern = /^\s*([-*_])(\s*\1){2,}\s*$/

function isDividerLine(line) {
  return DividerPattern.test(String(line === undefined || line === null ? "" : line))
}

// What the panel draws over a divider line: a run of box-drawing "─"
// (U+2500), clipped to the page width, like a terminal separator.
var DividerRule = new Array(241).join(String.fromCharCode(0x2500))

// Where each divider line starts in `text`, for drawing the rules.
function dividerLines(text) {
  var lines = String(text || "").split("\n")
  var out = []
  var at = 0
  for (var i = 0; i < lines.length; i++) {
    if (isDividerLine(lines[i])) out.push(at)
    at += lines[i].length + 1
  }
  return out
}

// The symbol picker's line items ("- ", "- [ ] ", "1. "): give every line the
// selection touches this list marker (one line when nothing is selected).
// A line that already is a list item swaps its marker (and checkbox) for the
// new one, keeping its indent; blank lines in a multi-line selection are
// left alone. One edit, so a single Ctrl+Z undoes it.
function linePrefixEdit(text, selStart, selEnd, prefix) {
  var s = String(text || "")
  var a = Math.max(0, Math.min(s.length, Math.min(selStart, selEnd)))
  var z = Math.max(0, Math.min(s.length, Math.max(selStart, selEnd)))
  // A selection that ends right after a newline doesn't take the next line.
  if (z > a && s.charAt(z - 1) === "\n") z--
  var first = lineBounds(s, a).start
  var last = lineBounds(s, z).end
  var lines = s.slice(first, last).split("\n")
  var multi = lines.length > 1
  var caretShift = 0
  var contentStart = 0
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i]
    if (multi && line.trim() === "") continue
    var p = listPrefix(line)
    var indent = p ? p.indent : line.match(/^\s*/)[0]
    var oldLength = p ? p.length : indent.length
    var next = indent + prefix + line.slice(oldLength)
    if (i === 0) {
      caretShift = next.length - line.length
      contentStart = indent.length + prefix.length
    }
    lines[i] = next
  }
  var replacement = lines.join("\n")
  // One line: the caret keeps its place in the text (never inside the new
  // marker). Several: it lands at the end of the block.
  var cursor = multi ? first + replacement.length
    : Math.min(first + replacement.length, Math.max(first + contentStart, a + caretShift))
  return { start: first, end: last, text: replacement, cursor: cursor }
}

// The picker's divider: "---" on a line of its own, replacing any selection.
// Newlines are added only where needed; the caret lands on the line after it.
function dividerEdit(text, selStart, selEnd) {
  var s = String(text || "")
  var a = Math.max(0, Math.min(s.length, Math.min(selStart, selEnd)))
  var z = Math.max(0, Math.min(s.length, Math.max(selStart, selEnd)))
  var before = a > 0 && s.charAt(a - 1) !== "\n" ? "\n" : ""
  var after = s.charAt(z) === "\n" ? "" : "\n"
  var insert = before + "---" + after
  // Caret goes past the newline that follows the divider (inserted or not).
  var cursor = a + insert.length + (after === "" ? 1 : 0)
  return { start: a, end: z, text: insert, cursor: cursor }
}

// ---------------------------------------------------------------- styling

// The editor draws its typed text invisibly over a styled copy made here. Only
// color, weight, slant and strike change, never size, so the styled copy lines
// up with the caret character for character in a monospace font.
//
// Note text is untrusted (it's a file anyone could edit): every character is
// escaped before markup is added, so it can never become HTML of its own.
function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

// Omarchy's own marks (the logo is U+E900) live in the "omarchy" font. In any
// other font that range holds Nerd Font devicons, so runs of it are drawn in
// "omarchy" explicitly.
// (Built from char codes: a private-use character written straight into the
// source would be invisible.)
var OmarchyLogo = String.fromCharCode(0xE900)
var OmarchyGlyphRun = new RegExp("([" + String.fromCharCode(0xE900) + "-" + String.fromCharCode(0xE9FF) + "]+)")
var OmarchyFontFamily = "omarchy"

function hasOmarchyGlyph(text) {
  return OmarchyGlyphRun.test(String(text || ""))
}

function wrapSpan(text, style) {
  return style ? '<span style="' + style + '">' + escapeHtml(text) + "</span>" : escapeHtml(text)
}

function span(text, style) {
  if (text === "") return ""
  var parts = String(text).split(OmarchyGlyphRun)
  if (parts.length === 1) return wrapSpan(text, style)
  var out = ""
  // split() with a capture group: odd entries are the glyph runs.
  for (var i = 0; i < parts.length; i++) {
    if (parts[i] === "") continue
    out += wrapSpan(parts[i], i % 2 ? (style || "") + "font-family:" + OmarchyFontFamily + ";" : style)
  }
  return out
}

// Bold and italic change glyph widths in a proportional font, which would
// pull the styled copy away from the caret. With theme.proportional set,
// emphasis is shown with color instead (theme.strong, else theme.heading).
function boldStyle(theme) {
  return theme.proportional ? "color:" + (theme.strong || theme.heading) + ";" : "font-weight:bold;"
}

function italicStyle(theme) {
  return theme.proportional ? "" : "font-style:italic;"
}

// Inline Markdown inside one line: `code`, **bold**, *italic*/_italic_, and
// [links](url). Markers stay on screen (dimmed) so the caret never jumps.
function styleInline(line, theme, baseStyle) {
  var out = ""
  var base = baseStyle || ""
  var dim = "color:" + theme.dim + ";"
  var pattern = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*|__[^_\n]+__)|((?:^|[^\w*])\*[^*\s][^*\n]*\*(?!\*)|(?:^|[^\w_])_[^_\s][^_\n]*_(?!\w))|(\[[^\]\n]+\]\([^)\s]+\))/g
  var last = 0
  var m
  while ((m = pattern.exec(line)) !== null) {
    var whole = m[0]
    var at = m.index
    if (m[3]) {
      // The italic pattern may have eaten one leading character; keep it plain.
      var lead = whole.charAt(0) === "*" || whole.charAt(0) === "_" ? "" : whole.charAt(0)
      at += lead.length
      whole = whole.slice(lead.length)
      out += span(line.slice(last, at), base)
      out += span(whole.charAt(0), base + dim)
      out += span(whole.slice(1, -1), base + italicStyle(theme))
      out += span(whole.charAt(whole.length - 1), base + dim)
    } else {
      out += span(line.slice(last, at), base)
      if (m[1]) {
        out += span(whole, base + "color:" + theme.code + ";")
      } else if (m[2]) {
        out += span(whole.slice(0, 2), base + dim)
        out += span(whole.slice(2, -2), base + boldStyle(theme))
        out += span(whole.slice(-2), base + dim)
      } else if (m[4]) {
        var close = whole.indexOf("](")
        out += span("[", base + dim)
        out += span(whole.slice(1, close), base + "color:" + theme.link + ";text-decoration:underline;")
        out += span(whole.slice(close), base + dim)
      }
    }
    last = at + whole.length
  }
  out += span(line.slice(last), base)
  return out
}

function styleLine(line, theme) {
  var dim = "color:" + theme.dim + ";"

  // Divider: --- or *** or ___. The characters stay (invisible) so the line
  // keeps its height and the caret its place; the panel draws the rule over
  // them (see dividerLines).
  if (isDividerLine(line)) return span(line, "color:transparent;")

  // Heading: # Title
  var h = line.match(/^(\s*#{1,6}\s+)(.*)$/)
  if (h) {
    return span(h[1], "color:" + (theme.headingMarker || theme.dim) + ";")
      + styleInline(h[2], theme, "color:" + theme.heading + ";" + (theme.proportional ? "" : "font-weight:bold;"))
  }

  // Quote: > text
  var q = line.match(/^(\s*>\s?)(.*)$/)
  if (q) return span(q[1], "color:" + theme.marker + ";") + styleInline(q[2], theme, dim + italicStyle(theme))

  var p = listPrefix(line)
  if (p) {
    var rest = line.slice(p.length)
    var out = escapeHtml(p.indent) + span(p.marker, "color:" + theme.marker + ";" + (theme.proportional ? "" : "font-weight:bold;")) + escapeHtml(p.spacing)
    if (p.checkbox !== "") {
      var checked = /\[[xX]\]/.test(p.checkbox)
      out += span(p.checkbox.slice(0, 3), checked ? "color:" + (theme.done || theme.dim) + ";" : dim)
      out += escapeHtml(p.checkbox.slice(3))
      if (checked) return out + span(rest, dim + "text-decoration:line-through;")
    }
    return out + styleInline(rest, theme, "")
  }

  return styleInline(line, theme, "")
}

// theme: { text, dim, heading, marker, code, link } as "#rrggbb" strings, plus
// optional headingMarker (the "#"), done (a ticked "[x]"), strong (bold text
// in a proportional font) and proportional (true: no bold/italic, see above).
function styleMarkdown(text, theme) {
  var lines = String(text || "").split("\n")
  var html = []
  for (var i = 0; i < lines.length; i++) html.push(styleLine(lines[i], theme))
  // pre-wrap keeps spaces and wraps like the editor does. The trailing space
  // keeps a final empty line from collapsing.
  return '<div style="white-space:pre-wrap;color:' + theme.text + ';">' + html.join("<br>") + " </div>"
}

// One line of the note as its own small rich-text block (the panel draws one
// per line, stacked, so only edited lines are re-laid out). An empty line
// keeps one line's height with a single space, like styleMarkdown's ending.
function styleLineHtml(line, theme) {
  var s = String(line === undefined || line === null ? "" : line)
  return '<div style="white-space:pre-wrap;color:' + theme.text + ';">'
    + (s === "" ? " " : styleLine(s, theme)) + "</div>"
}

// ---------------------------------------------------------------- fonts / state

// Each slot is drawn in one of two fonts, toggled with the footer's font button:
//   mono  JetBrainsMono Nerd Font (the default: what 0.3.0 drew, since the
//         shell's Style.font.family is the "monospace" alias for it)
//   sans  the fontconfig "sans-serif" alias, a proportional font
var DefaultFontMode = "mono"
var FontFamilies = { mono: "JetBrainsMono Nerd Font", sans: "sans-serif" }

// The status line's action modules, Nerd Font code points drawn in
// FontFamilies.mono (each checked with `fc-list ':charset=<hex>' family`,
// which lists JetBrainsMono Nerd Font for all three). Chosen to read as
// terminal/statusbar verbs, and to share nothing with Tot's footer icons:
//   symbols  nf-fa-asterisk      U+F069  "special characters"
//   font     nf-fa-text_height   U+F034  "type size/face"
//   share    nf-fa-paper_plane   U+F1D8  "send it somewhere"
// Kept as numbers: a private-use character in the source would be invisible.
var FooterGlyphs = { symbols: 0xF069, font: 0xF034, share: 0xF1D8 }

// Header: "omaslots" +the slot's file name and place, statusbar style.
function slotFileName(slotNumber) {
  return Math.max(1, Math.min(MaxSlots, parseInt(slotNumber, 10) || 1)) + ".md"
}

function slotPosition(slotNumber, count) {
  return "[" + slotFileName(slotNumber).replace(".md", "") + "/" + slotCount(count) + "]"
}

function footerGlyph(name) {
  var code = FooterGlyphs[name]
  return code ? String.fromCharCode(code) : ""
}

function fontMode(value) {
  return value === "mono" || value === "sans" ? value : DefaultFontMode
}

function fontFamily(mode) {
  return FontFamilies[fontMode(mode)]
}

function defaultFonts() {
  var list = []
  for (var i = 0; i < MaxSlots; i++) list.push(DefaultFontMode)
  return list
}

// state.json -> { dot (0-based), fonts (one mode per slot, 0-based) }.
// Reads 0.3.0 files ({"dot":N}) and 0.4.0 files ({"dot":N,"fonts":{"4":"sans"}},
// slot numbers 1-based like "dot"). Anything unreadable falls back to slot 1
// and default fonts.
function parseState(raw) {
  var state = { dot: 0, fonts: defaultFonts() }
  var saved
  try {
    saved = JSON.parse(String(raw === undefined || raw === null ? "" : raw))
  } catch (e) {
    return state
  }
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return state
  state.dot = clampDot((parseInt(saved.dot, 10) || 1) - 1, MaxSlots)
  var fonts = saved.fonts
  if (fonts && typeof fonts === "object" && !Array.isArray(fonts)) {
    for (var key in fonts) {
      if (!/^[1-9]$/.test(key)) continue
      if (fonts[key] !== "mono" && fonts[key] !== "sans") continue
      state.fonts[parseInt(key, 10) - 1] = fonts[key]
    }
  }
  return state
}

// The other way round. Only slots off the default are written, so a user
// who never toggles keeps the exact 0.3.0 file ({"dot":N}).
function serializeState(dot, fonts) {
  var out = { dot: clampDot(dot, MaxSlots) + 1 }
  var map = {}
  var any = false
  for (var i = 0; i < MaxSlots; i++) {
    var mode = fontMode(fonts ? fonts[i] : undefined)
    if (mode === DefaultFontMode) continue
    map[String(i + 1)] = mode
    any = true
  }
  if (any) out.fonts = map
  return JSON.stringify(out) + "\n"
}

// ---------------------------------------------------------------- symbol picker

// The symbol picker. kind: "text" inserts at the caret (replacing a selection),
// "line" sets the line's list marker (linePrefixEdit), "divider" inserts a
// --- line (dividerEdit). Every id has an accessible name, "symbol.<id>", and
// every section a title, "picker.<id>", in i18n/en.json.
var SymbolSections = [
  { id: "smart", items: [
    { id: "smartBullet", label: "-", text: "- ", kind: "line" }
  ] },
  { id: "divider", items: [
    { id: "divider", label: "—·—", text: "---", kind: "divider" }
  ] },
  { id: "bullets", items: [
    { id: "bullet", label: "•", text: "•", kind: "text" },
    { id: "whiteBullet", label: "◦", text: "◦", kind: "text" },
    { id: "squareBullet", label: "▪", text: "▪", kind: "text" },
    { id: "triangleBullet", label: "‣", text: "‣", kind: "text" },
    { id: "enDash", label: "–", text: "–", kind: "text" }
  ] },
  { id: "checks", items: [
    { id: "check", label: "✓", text: "✓", kind: "text" },
    { id: "heavyCheck", label: "✔", text: "✔", kind: "text" },
    { id: "cross", label: "✗", text: "✗", kind: "text" },
    { id: "ballotBox", label: "☐", text: "☐", kind: "text" },
    { id: "ballotBoxChecked", label: "☑", text: "☑", kind: "text" },
    { id: "mdCheckbox", label: "[ ]", text: "- [ ] ", kind: "line" }
  ] },
  { id: "arrows", items: [
    { id: "arrowRight", label: "→", text: "→", kind: "text" },
    { id: "arrowLeft", label: "←", text: "←", kind: "text" },
    { id: "arrowUp", label: "↑", text: "↑", kind: "text" },
    { id: "arrowDown", label: "↓", text: "↓", kind: "text" },
    { id: "arrowBoth", label: "↔", text: "↔", kind: "text" },
    { id: "doubleArrow", label: "⇒", text: "⇒", kind: "text" },
    { id: "returnArrow", label: "↩", text: "↩", kind: "text" }
  ] },
  { id: "stars", items: [
    { id: "starBlack", label: "★", text: "★", kind: "text" },
    { id: "starWhite", label: "☆", text: "☆", kind: "text" },
    { id: "sparkle", label: "✦", text: "✦", kind: "text" },
    { id: "asterisk", label: "✱", text: "✱", kind: "text" }
  ] },
  { id: "emoji", items: [
    { id: "thumbsUp", label: "👍", text: "👍", kind: "text" },
    { id: "fire", label: "🔥", text: "🔥", kind: "text" },
    { id: "checkButton", label: "✅", text: "✅", kind: "text" },
    { id: "exclamation", label: "❗", text: "❗", kind: "text" },
    { id: "bulb", label: "💡", text: "💡", kind: "text" },
    { id: "pushpin", label: "📌", text: "📌", kind: "text" }
  ] },
  { id: "numbers", items: [
    { id: "circled1", label: "①", text: "①", kind: "text" },
    { id: "circled2", label: "②", text: "②", kind: "text" },
    { id: "circled3", label: "③", text: "③", kind: "text" },
    { id: "circled4", label: "④", text: "④", kind: "text" },
    { id: "circled5", label: "⑤", text: "⑤", kind: "text" },
    { id: "numbered", label: "1.", text: "1. ", kind: "line" }
  ] },
  // Linux keyboards: Super, not Command.
  { id: "keys", items: [
    { id: "keySuper", label: "❖", text: "❖", kind: "text" },
    { id: "keyCtrl", label: "⌃", text: "⌃", kind: "text" },
    { id: "keyCtrlText", label: "Ctrl", text: "Ctrl", kind: "text" },
    { id: "keyAlt", label: "⌥", text: "⌥", kind: "text" },
    { id: "keyAltText", label: "Alt", text: "Alt", kind: "text" },
    { id: "keyShift", label: "⇧", text: "⇧", kind: "text" },
    { id: "keyEnter", label: "⏎", text: "⏎", kind: "text" },
    { id: "keyReturn", label: "↵", text: "↵", kind: "text" },
    { id: "keyTab", label: "⇥", text: "⇥", kind: "text" },
    { id: "keyBackspace", label: "⌫", text: "⌫", kind: "text" },
    { id: "keyEsc", label: "⎋", text: "⎋", kind: "text" },
    { id: "omarchyLogo", label: OmarchyLogo, text: OmarchyLogo, kind: "text" }
  ] }
]

// Every item in reading order, each knowing its section and place in it.
function flatSymbols(sections) {
  var list = sections || SymbolSections
  var out = []
  for (var s = 0; s < list.length; s++) {
    for (var p = 0; p < list[s].items.length; p++) {
      var it = list[s].items[p]
      out.push({ index: out.length, section: s, pos: p, id: it.id, label: it.label, text: it.text, kind: it.kind })
    }
  }
  return out
}

// Arrow keys in the picker. left/right walk item by item (wrapping);
// up/down jump to the previous/next section, keeping the column when it can.
function symbolNav(sections, index, direction) {
  var list = sections || SymbolSections
  var flat = flatSymbols(list)
  if (flat.length === 0) return -1
  var i = Math.max(0, Math.min(flat.length - 1, parseInt(index, 10) || 0))
  if (direction === "left") return (i - 1 + flat.length) % flat.length
  if (direction === "right") return (i + 1) % flat.length
  if (direction === "home") return 0
  if (direction === "end") return flat.length - 1
  if (direction !== "up" && direction !== "down") return i
  var here = flat[i]
  var section = (here.section + (direction === "down" ? 1 : -1) + list.length) % list.length
  var pos = Math.min(here.pos, list[section].items.length - 1)
  for (var k = 0; k < flat.length; k++) if (flat[k].section === section && flat[k].pos === pos) return k
  return i
}

// ---------------------------------------------------------------- share

// The share menu, top to bottom. Each has a label "share.<id>" in en.json.
var ShareActions = ["copyPlain", "copyMarkdown", "save", "openEditor"]

function pad2(n) {
  return (n < 10 ? "0" : "") + n
}

// omaslots-<slot>-<YYYYMMDD-HHMMSS>, in local time. slotNumber is 1-based.
function exportBaseName(slotNumber, date) {
  var d = date || new Date()
  return "omaslots-" + Math.max(1, parseInt(slotNumber, 10) || 1) + "-"
    + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + "-"
    + pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds())
}

// A name in `existing` (file names in the folder) is never reused:
// base.md, then base-2.md, base-3.md, ...
function uniqueFileName(base, ext, existing) {
  var taken = {}
  var names = existing || []
  for (var i = 0; i < names.length; i++) taken[String(names[i])] = true
  var suffix = ext || ""
  if (!taken[base + suffix]) return base + suffix
  for (var n = 2; n < 10000; n++) if (!taken[base + "-" + n + suffix]) return base + "-" + n + suffix
  return ""
}

// `ls -1A` output -> names.
function parseNameList(raw) {
  var out = []
  var lines = String(raw || "").split("\n")
  for (var i = 0; i < lines.length; i++) if (lines[i] !== "") out.push(lines[i])
  return out
}

function safeAbsolutePath(p) {
  var s = String(p === undefined || p === null ? "" : p)
  return /^\//.test(s) && !/[\n\r\0]/.test(s) && !/(^|\/)\.\.(\/|$)/.test(s)
}

// The command that writes an export. The note text goes in on stdin, never
// on the command line; the folder and name are arguments, never pasted into
// the script. umask 077 makes the file 600, and noclobber (set -C) makes the
// write fail rather than replace a file that appeared in the meantime.
var SaveScript = 'umask 077\nmkdir -p -- "$1" && cd -- "$1" && set -C && cat > "./$2"'

function saveCommand(dir, name) {
  if (!safeAbsolutePath(dir)) return null
  if (!/^omaslots-\d+-\d{8}-\d{6}(-\d+)?\.md$/.test(String(name))) return null
  return ["sh", "-c", SaveScript, "sh", dir, name]
}

// "Open in editor": storage.pl open checks the folder (anchored walk) and
// the file (opened without following links, the opened file checked) as a
// read does, then runs omarchy-launch-editor on the slot's own file. An
// unsafe slot is refused. (The editor itself opens the file by path: see
// storage.pl.)
function editorCommand(helper, path) {
  var p = String(path === undefined || path === null ? "" : path)
  if (!storageHelperOk(helper) || !safeAbsolutePath(p) || !/\/[1-9]\.md$/.test(p)) return null
  var cut = p.lastIndexOf("/")
  if (cut < 1) return null
  return helperArgv(helper, "open", [p.slice(0, cut), p.slice(cut + 1)])
}

// Both copies go to wl-copy on stdin as plain UTF-8 text. ("Copy as
// Markdown" is the raw note; text/markdown alone would be refused by most
// apps' paste, which only ask for text/plain.)
var ClipboardCommand = ["wl-copy", "--type", "text/plain;charset=utf-8"]
