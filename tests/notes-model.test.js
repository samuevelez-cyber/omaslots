#!/usr/bin/env node

const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const vm = require("node:vm")

const source = fs.readFileSync(path.join(__dirname, "..", "NotesModel.js"), "utf8")
const m = {}
vm.createContext(m)
vm.runInContext(source, m, { filename: "NotesModel.js" })

// Values from the vm context have their own Array/Object prototypes.
const plain = (v) => JSON.parse(JSON.stringify(v))

function apply(text, edit) {
  return text.slice(0, edit.start) + edit.text + text.slice(edit.end)
}

// ---- Palette.
const D = plain(m.DefaultDotColors)
assert.deepEqual(D, ["#f7768e", "#e0af68", "#9ece6a", "#7aa2f7", "#ad8ee6", "#449dab", "#eb927b", "#bb9af7", "#0db9d7"],
  "Tokyo Night fallbacks, slot 5 is theme magenta")
assert.deepEqual(plain(
  m.parseThemeColors('red = "#111111"\nyellow = "#222222"\ngreen = "#333333"\nblue = "#444444"\nmagenta = "#555555"\n' +
    'cyan = "#666666"\norange = "#777777"\nbright_magenta = "#888888"\nbright_cyan = "#999999"\n')),
  ["#111111", "#222222", "#333333", "#444444", "#555555", "#666666", "#777777", "#888888", "#999999"])
assert.deepEqual(plain(
  m.parseThemeColors('color1 = "#aaaaaa"\ncolor4 = "#bbbbbb"\ncolor6 = "#cccccc"\n')),
  ["#aaaaaa", D[1], D[2], "#bbbbbb", D[4], "#cccccc", D[6], D[7], D[8]],
  "numbered themes work and missing colors fall back")
assert.deepEqual(plain(m.parseThemeColors("")), D)

// Panel surfaces come from theme tokens; hex only when a token is missing.
let pal = plain(m.parseThemePalette('background = "#000001"\nlighter_background = "#000002"\ndark_foreground = "#000003"\naccent = "#000004"\n'))
assert.equal(pal.background, "#000001")
assert.equal(pal.lighterBackground, "#000002")
assert.equal(pal.dimForeground, "#000003")
assert.equal(pal.accent, "#000004")
assert.equal(pal.muted, "#414868", "missing muted falls back to Tokyo Night")
assert.equal(pal.brightForeground, "#c0caf5")
assert.deepEqual(plain(m.parseThemePalette("")), plain(m.DefaultPalette))

// ---- Slot count and clamping.
assert.equal(m.slotCount(4), 5, "below 5 becomes 5")
assert.equal(m.slotCount(10), 9, "above 9 becomes 9")
assert.equal(m.slotCount(7), 7)
assert.equal(m.slotCount(5), 5)
assert.equal(m.slotCount(9), 9)
assert.equal(m.slotCount("7"), 7, "a numeric string from JSON still works")
assert.equal(m.DefaultSlots, 9, "9 slots by default (Ctrl/Alt+1–9)")
assert.equal(m.slotCount(6.5), 9, "non-integers fall back to the default, 9")
assert.equal(m.slotCount("lots"), 9, "invalid falls back to the default, 9")
assert.equal(m.slotCount(undefined), 9)
assert.equal(m.slotCount(null), 9)
assert.equal(m.slotCount(NaN), 9)
assert.equal(m.slotCount(true), 9)

assert.equal(m.clampDot(9), 8, "default count is 9")
assert.equal(m.clampDot(12), 8, "default count is 9: past the end clamps to slot 9")
assert.equal(m.clampDot(-1), 0)
assert.equal(m.clampDot("2"), 2)
assert.equal(m.clampDot("nope"), 0)
assert.equal(m.clampDot(8, 9), 8)
assert.equal(m.clampDot(8, 7), 6)
assert.equal(m.clampDot(8, 4), 4, "count is clamped first: 4 -> 5 slots")
assert.equal(m.clampDot(20, 10), 8, "count is clamped first: 10 -> 9 slots")
assert.equal(m.clampDot(3, "bad"), 3, "invalid count -> 9 slots (the default)")
assert.equal(m.clampDot(8, "bad"), 8, "invalid count -> 9 slots, so slot 9 stays reachable")

// ---- First empty slot and Ctrl+Shift+V planning.
assert.equal(m.firstEmptySlot(["a", "b", "", "d", ""], 5), 2)
assert.equal(m.firstEmptySlot(["a", "  \n\t", "", "d", ""], 5), 1, "whitespace-only counts as empty")
assert.equal(m.firstEmptySlot(["a", "b", "c", "d", "e"], 5), -1)
assert.equal(m.firstEmptySlot(["a", "b", "c", "d", "e", "", ""], 5), -1, "hidden slots aren't used")
assert.equal(m.firstEmptySlot(["a", "b", "c", "d", "e", "f", ""], 7), 6)
assert.equal(m.firstEmptySlot([], 5), 0)

const full = ["a", "b", "c", "d", "e"]
assert.deepEqual(plain(m.pastePlan(["a", "b", "", "d", ""], 5, "https://omarchy.org/docs", 3)), { action: "fill", slot: 2 })
assert.deepEqual(plain(m.pastePlan(full, 5, "clip", 3)), { action: "insert", slot: 3 }, "all full: insert into current")
assert.deepEqual(plain(m.pastePlan(["", "", "", "", ""], 5, "   \n", 0)), { action: "none", slot: -1 }, "blank clipboard does nothing")
assert.deepEqual(plain(m.pastePlan(full, 5, "", 0)), { action: "none", slot: -1 })

// ---- Editor ↔ slot sync (regression: `omarchy-shell s.omaslots dot 4` moved
// the header and bar icon to slot 4 while the editor kept slot 1's text, and
// the next keystroke would have saved slot 1's text into slot 4).
//
// This mirrors Panel.qml's wiring: syncEditor() runs on dot/ready changes and
// loads whatever NotesModel.editorLoad returns; typing saves to editorSlot.
// The QML-only part (that onDotChanged / onReadyChanged / the service's
// onCurrentDotChanged actually call syncEditor) isn't reachable from node;
// it's checked by hand: `omarchy-shell s.omaslots dot N` then read the editor.
function makePanel(notes) {
  const p = { notes: notes.slice(), editorSlot: -1, editorText: "", dot: 0, ready: false }
  p.sync = () => {
    const plan = m.editorLoad(p.editorSlot, p.dot, p.notes, p.ready)
    if (plan) { p.editorSlot = plan.slot; p.editorText = plan.text }
  }
  p.select = (i, count) => { p.dot = m.clampDot(i, count); p.sync() }
  p.type = (text) => { p.editorText = text; p.notes[p.editorSlot] = text }
  return p
}
const seeded = ["one", "two", "", "four", "", "", "", "", ""]

// Not ready: nothing loads, nothing can be typed into the wrong slot.
assert.equal(m.editorLoad(-1, 0, seeded, false), null)
// Ready, editor empty: load the current (remembered) slot, not slot 1.
assert.deepEqual(plain(m.editorLoad(-1, 3, seeded, true)), { slot: 3, text: "four" }, "first load uses the current dot")
assert.equal(m.editorLoad(3, 3, seeded, true), null, "already showing it: no reload (keeps undo)")
assert.equal(m.editorLoad(0, -1, seeded, true), null)
assert.equal(m.editorLoad(0, 12, seeded, true), null)
assert.deepEqual(plain(m.editorLoad(0, "2", seeded, true)), { slot: 2, text: "" })
assert.deepEqual(plain(m.editorLoad(0, 1, ["a", "x\r\ny"], true)), { slot: 1, text: "x\ny" }, "loaded text is sanitized")

let panel = makePanel(seeded)
panel.dot = 3            // state.json said slot 4, loaded before the files
panel.sync()
assert.equal(panel.editorSlot, -1, "nothing loads before ready")
panel.ready = true; panel.sync()
assert.equal(panel.editorText, "four", "remembered slot loads once ready")

panel = makePanel(seeded); panel.ready = true; panel.sync()
assert.equal(panel.editorText, "one")
panel.select(4 - 1, 5)   // IPC: dot 4
assert.equal(panel.editorSlot, 3, "dot 4 moves the editor to slot 4")
assert.equal(panel.editorText, "four", "dot 4 loads slot 4's text")
panel.type("four, edited")
assert.equal(panel.notes[0], "one", "slot 1 is never overwritten by a slot switch")
assert.equal(panel.notes[3], "four, edited")

// Paste into the first empty slot: select it, the editor follows, then fill.
panel = makePanel(seeded); panel.ready = true; panel.sync()
const plan = m.pastePlan(panel.notes, 5, "https://omarchy.org/docs", panel.dot)
assert.deepEqual(plain(plan), { action: "fill", slot: 2 })
panel.select(plan.slot, 5)
assert.equal(panel.editorSlot, 2, "first-empty paste: editor holds slot 3 before the paste lands")
panel.type("https://omarchy.org/docs")
assert.equal(panel.notes[2], "https://omarchy.org/docs")
assert.equal(panel.notes[0], "one")

// Slot count drops below the selected slot: the editor follows the clamp.
panel = makePanel(seeded); panel.ready = true
panel.select(8, 9); assert.equal(panel.editorSlot, 8)
panel.select(panel.dot, 5); assert.equal(panel.editorSlot, 4, "count 9 → 5 moves the editor to slot 5")

// ---- Safe storage (0.6.3). The path-based chmod helper is gone: files are
// written 600 from the start by storage.pl. The helper itself is run and
// attacked in tests/safe-storage.test.js; here, the argv builders' guards.
const H = "/usr/share/omarchy/plugins/omaslots/storage.pl"
assert.equal(m.privateFileCommand, undefined, "no path-based chmod helper is left")
for (const gone of ["StorageChecks", "SetupScript", "CheckScript", "WriteScript", "OpenScript", "checkCommand", "parseCheck", "parseMtimes"])
  assert.equal(m[gone], undefined, "0.6.2 sh storage code is gone: " + gone)
assert.deepEqual(plain(m.writeCommand(H, "/home/u/Documents/Omaslots", "4.md", "héllo")),
  ["perl", "--", H, "write", "/home/u/Documents/Omaslots", "4.md", "6"], "size is UTF-8 bytes")
assert.equal(m.writeCommand(H, "relative", "1.md", ""), null, "relative folders are refused")
assert.equal(m.writeCommand(H, "/home/u/../etc", "1.md", ""), null, "no .. segments")
for (const bad of ["", ".", "..", "../1.md", "a/1.md", "10.md", "0.md", "x.json", "-rf.md"])
  assert.equal(m.writeCommand(H, "/home/u/Documents/Omaslots", bad, ""), null, "name refused: " + bad)
for (const badHelper of ["", "storage.pl", "/tmp/other.pl", "/a/../storage.pl", null])
  assert.equal(m.writeCommand(badHelper, "/home/u/Documents/Omaslots", "1.md", ""), null, "helper refused: " + badHelper)
assert.deepEqual(plain(m.setupCommand(H, ["/home/u/Documents/Omaslots", "/home/u/.local/state/omarchy/omaslots"])),
  ["perl", "--", H, "setup", "/home/u/Documents/Omaslots", "/home/u/.local/state/omarchy/omaslots"])
assert.equal(m.setupCommand(H, ["relative/dir"]), null)
assert.equal(m.setupCommand(H, []), null)
assert.deepEqual(plain(m.readCommand(H, "/home/u/Documents/Omaslots", ["1.md", "2.md"])),
  ["perl", "--", H, "read", "/home/u/Documents/Omaslots", "1.md", "2.md"])
assert.deepEqual(plain(m.statCommand(H, "/s", ["state.json"])), ["perl", "--", H, "stat", "/s", "state.json"])
assert.equal(m.readCommand(H, "/s", []), null)
assert.equal(m.readCommand(H, "/s", ["../x"]), null)
assert.equal(m.fileUrlToPath("file:///home/u/.local/share/omarchy/plugins/s.omaslots/storage.pl"),
  "/home/u/.local/share/omarchy/plugins/s.omaslots/storage.pl")
assert.equal(m.fileUrlToPath("file:///home/u/my%20plugins/storage.pl"), "/home/u/my plugins/storage.pl")
assert.equal(m.fileUrlToPath("qrc:/storage.pl"), "")
assert.equal(m.fileUrlToPath("file://host/storage.pl"), "")
assert.equal(m.fileUrlToPath("file:///a/%0a/storage.pl"), "", "no control characters")
// The helper's answers.
{
  const raw = JSON.stringify({ dir: "ok", files: {
    "1.md": { status: "ok", text: "héllo", mtime: 1700000000123, size: 6, ino: "45:99" },
    "2.md": { status: "missing" }, "3.md": { status: "unsafe" }, "4.md": { status: "toolarge" } } }) + "\n"
  const r = plain(m.parseStorage(raw, ["1.md", "2.md", "3.md", "4.md", "5.md"]))
  assert.equal(r.dirOk, true)
  assert.deepEqual(r.files["1.md"], { status: "ok", text: "héllo", mtime: 1700000000123, size: 6, ino: "45:99" })
  assert.equal(r.files["2.md"].status, "missing")
  assert.equal(r.files["3.md"].status, "unsafe")
  assert.equal(r.files["4.md"].status, "toolarge")
  assert.equal(r.files["5.md"].status, "unsafe", "a name the helper didn't report is unsafe")
  assert.equal(m.fileFingerprint(r.files["1.md"]), "ok 45:99 1700000000123 6")
  assert.equal(m.fileFingerprint(r.files["2.md"]), "missing")
  assert.notEqual(m.fileFingerprint(r.files["1.md"]), m.fileFingerprint(Object.assign({}, r.files["1.md"], { ino: "45:100" })))
  for (const bad of ["", "dir unsafe", "{", JSON.stringify({ dir: "unsafe", files: {} })]) {
    const b = plain(m.parseStorage(bad, ["1.md"]))
    assert.equal(b.dirOk, false, "not ok: " + bad)
    assert.equal(b.files["1.md"].status, "unsafe")
  }
  assert.deepEqual(plain(m.parseWritten('{"ino":"1:2","mtime":5,"size":3,"status":"ok"}\n')),
    { status: "ok", text: "", mtime: 5, size: 3, ino: "1:2" })
  assert.equal(m.parseWritten(""), null)
}
assert.equal(m.utf8Length("a€👍"), 1 + 3 + 4)
assert.equal(m.tildePath("/home/u/Documents/Omaslots", "/home/u"), "~/Documents/Omaslots")
assert.equal(m.tildePath("/home/uu/x", "/home/u"), "/home/uu/x")

// ---- Labels: one line, no markup.
assert.equal(m.plainLabel('<img src="https://example.invalid/t.png">'), '‹img src="https://example.invalid/t.png"›')
assert.equal(m.plainLabel("a\nb\tc"), "a b c")
assert.equal(m.plainLabel("x".repeat(100), 10).length, 10)
assert.equal(m.plainLabel(null), "")
assert.ok(!/[<>]/.test(m.plainLabel(m.previewLine("# <b>bold</b> <script>"))), "tooltip preview carries no markup")

// ---- Age labels and fill mix.
const MIN = 60 * 1000, HOUR = 60 * MIN, DAY = 24 * HOUR
assert.equal(m.formatAge(0), "now")
assert.equal(m.formatAge(59 * 1000), "now")
assert.equal(m.formatAge(MIN), "1m")
assert.equal(m.formatAge(2 * MIN + 30 * 1000), "2m")
assert.equal(m.formatAge(59 * MIN), "59m")
assert.equal(m.formatAge(HOUR), "1h")
assert.equal(m.formatAge(3 * HOUR + 59 * MIN), "3h")
assert.equal(m.formatAge(DAY - 1), "23h")
assert.equal(m.formatAge(DAY), "1d")
assert.equal(m.formatAge(2 * DAY + HOUR), "2d")
assert.equal(m.formatAge(-5000), "now", "clock skew never shows a negative age")

// 0.5.0: tabs aren't filled squares any more, so nothing fades with age.
assert.equal(typeof m.fillMix, "undefined", "the old age fade is gone")


// ---- Text facts.
assert.equal(m.sanitizeNote("a\r\nb\rc"), "a\nb\nc")
assert.equal(m.sanitizeNote(null), "")
assert.equal(m.wordCount("  hello   big\nworld "), 3)
assert.equal(m.wordCount(""), 0)
assert.equal(m.charCount("héllo 👋"), 7, "an emoji counts as one character")
assert.equal(m.visibleWordCount("# Scratch — deploy checklist"), 3, "heading marker and dash aren't words")
assert.equal(m.visibleWordCount("- [x] bump version\n- [ ] wait for CI"), 5, "list markers and checkboxes aren't words")
assert.equal(m.visibleWordCount("**bold** and `code` > [link](https://x.y/z)"), 4)
assert.equal(m.visibleWordCount("> quoted text\n---\n"), 2)
assert.equal(m.visibleWordCount(""), 0)
assert.equal(m.previewLine("\n\n# Groceries\n- milk"), "Groceries")
assert.equal(m.previewLine("---\n- [ ] call **Ana**"), "call Ana")
assert.equal(m.previewLine("   \n"), "")
assert.equal(m.previewLine("x".repeat(100), 10).length, 10)

// ---- B3 (0.5.1): the shell's JS engine has no String.prototype.trimEnd /
// trimStart. Run the model in a context without them, with a long first line
// (the slot tooltip / bar tooltip path that threw in the journal).
{
  const bare = {}
  vm.createContext(bare)
  vm.runInContext("delete String.prototype.trimEnd; delete String.prototype.trimStart;" +
    "delete String.prototype.trimRight; delete String.prototype.trimLeft", bare)
  vm.runInContext(source, bare, { filename: "NotesModel.js" })
  const long = "Groceries for the week and some other things to remember      before friday " + "x".repeat(80)
  const tip = bare.plainLabel(bare.previewLine(long + "\nsecond line", 50), 50)
  assert.equal(tip.length, 50 - (long.slice(0, 49).length - long.slice(0, 49).replace(/\s+$/, "").length))
  assert.ok(/…$/.test(tip) && !/\s…$/.test(tip), "cut at the limit, no space before the ellipsis: " + JSON.stringify(tip))
  const spaced = bare.previewLine("word ".repeat(30), 11)
  assert.equal(spaced, "word word…", "trailing spaces before the cut are dropped")
  assert.equal(bare.plainLabel("a b c d e f g h i j k l m n o p", 8), "a b c d…")
  assert.equal(bare.plainLabel("short", 50), "short")
  for (const f of ["NotesModel.js", "Panel.qml", "Service.qml", "BarWidget.qml"]) {
    const src = fs.readFileSync(path.join(__dirname, "..", f), "utf8")
    assert.ok(!/\.(trimEnd|trimStart|trimLeft|trimRight|replaceAll|matchAll|at|findLast|findLastIndex)\(/.test(src),
      f + " uses no string/array API the shell's JS engine lacks")
  }
}

// ---- Lists and checkboxes.
assert.equal(m.listPrefix("plain"), null)
assert.equal(m.listPrefix("  - [ ] task").length, 8)
assert.equal(m.listPrefix("1. one").marker, "1.")
assert.deepEqual(plain(m.checkboxRange("- [x] done")), { start: 2, end: 5, checked: true })
assert.equal(m.checkboxRange("- no box"), null)

let t = "intro\n- [ ] milk\n- [x] eggs"
assert.equal(apply(t, m.toggleCheckboxEdit(t, 9)), "intro\n- [x] milk\n- [x] eggs")
assert.equal(apply(t, m.toggleCheckboxEdit(t, t.length)), "intro\n- [ ] milk\n- [ ] eggs")
assert.equal(m.toggleCheckboxEdit(t, 2), null, "no checkbox on the intro line")

assert.equal(apply("buy milk", m.checklistLineEdit("buy milk", 3)), "- [ ] buy milk")
assert.equal(apply("  - buy", m.checklistLineEdit("  - buy", 5)), "  - [ ] buy", "a bullet becomes a checkbox")
assert.equal(apply("- [ ] buy", m.checklistLineEdit("- [ ] buy", 0)), "buy", "Ctrl+L again removes it")

// Enter continues lists.
t = "- [x] milk"
let e = m.returnEdit(t, t.length)
assert.equal(apply(t, e), "- [x] milk\n- [ ] ", "the next item gets an empty checkbox")
assert.equal(e.cursor, apply(t, e).length)
t = "  3. third"
assert.equal(apply(t, m.returnEdit(t, t.length)), "  3. third\n  4. ")
t = "a\n- "
e = m.returnEdit(t, t.length)
assert.equal(apply(t, e), "a\n", "Enter on an empty item ends the list")
assert.equal(e.cursor, 2)
assert.equal(m.returnEdit("plain", 5), null)
assert.equal(m.returnEdit("- item", 1), null, "Enter inside the marker is an ordinary newline")

assert.equal(apply("- a", m.indentEdit("- a", 2, false)), "  - a")
assert.equal(apply("  - a", m.indentEdit("  - a", 2, true)), "- a")
assert.equal(m.indentEdit("- a", 0, true), null)

// ---- Styling never lets note text become markup.
const theme = { text: "#ffffff", dim: "#888888", heading: "#ff0000", marker: "#00ff00", code: "#0000ff", link: "#00ffff" }
function visible(html) {
  return html.replace(/<br>/g, "\n").replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&")
}

const hostile = '<img src="https://example.invalid/t.png"> & <b>x</b> \' "'
let html = m.styleMarkdown(hostile, theme)
assert.ok(!/<img/i.test(html), "an <img> tag in a note is escaped")
assert.ok(!/<b>/.test(html), "a <b> tag in a note is escaped")
assert.ok(html.indexOf("&lt;img") !== -1)

// The styled copy must show exactly the typed characters, or the caret drifts.
const samples = [
  "# Title with **bold** and `code`",
  "- [ ] task with *italic* and _under_",
  "- [x] done thing",
  "> a quote with [link](https://example.com)",
  "---",
  "1. first\n   2. nested",
  "snake_case_names and 2*3*4 math",
  "**unclosed and *also",
  "  \ttabs   and spaces  ",
  "",
  "end\n\n",
  hostile
]
for (const s of samples) {
  const out = visible(m.styleMarkdown(s, theme))
  assert.equal(out, s + " ", "styled text keeps every character: " + JSON.stringify(s))
}

html = m.styleMarkdown("**hi**", theme)
assert.ok(html.indexOf("font-weight:bold;\">hi<") !== -1, "bold text is bold")
html = m.styleMarkdown("- [x] done", theme)
assert.ok(html.indexOf("line-through") !== -1, "checked items are struck through")
html = m.styleMarkdown("snake_case_name", theme)
assert.ok(html.indexOf("italic") === -1, "underscores inside words are not italics")

// ================================================================ 0.4.0

// Special characters by code, so none sits invisibly in this file.
const ch = (code) => String.fromCodePoint(code)
const LOGO = ch(0xE900)      // the Omarchy logo in the "omarchy" font
const LOGO2 = ch(0xE901)
const PARA = ch(0x2029)      // Qt's paragraph separator

// ---- Counter (footer): lines · words · chars.
assert.deepEqual(plain(m.countText("")), { lines: 0, words: 0, chars: 0 }, "empty")
assert.deepEqual(plain(m.countText(null)), { lines: 0, words: 0, chars: 0 })
assert.deepEqual(plain(m.countText("hello")), { lines: 1, words: 1, chars: 5 })
assert.deepEqual(plain(m.countText("hello\n")), { lines: 1, words: 1, chars: 6 }, "a trailing newline isn't a new line")
assert.deepEqual(plain(m.countText("a\n\nb")), { lines: 3, words: 2, chars: 4 }, "blank lines count")
assert.deepEqual(plain(m.countText("a\n\n")), { lines: 2, words: 1, chars: 3 })
assert.deepEqual(plain(m.countText("\n")), { lines: 1, words: 0, chars: 1 }, "one empty line")
assert.deepEqual(plain(m.countText("one    two  \t three")), { lines: 1, words: 3, chars: 19 }, "multiple spaces")
assert.deepEqual(plain(m.countText("👍🏽 café 🔥")), { lines: 1, words: 3, chars: 9 },
  "code points, not UTF-16 units (👍🏽 is 2 code points, 4 units)")
assert.equal("👍🏽 café 🔥".length, 12, "sanity: JS length counts UTF-16 units")
assert.deepEqual(plain(m.countText("日本語 テキスト")), { lines: 1, words: 2, chars: 8 }, "CJK words count")
assert.equal(m.countText("a" + PARA + "b").lines, 2, "Qt's paragraph separator in a selection is a newline")
assert.equal(m.countText("a\r\nb").chars, 3, "CRLF counts as one newline")
assert.equal(m.countText("# Title — x\n- [ ] task").words, 3, "markdown markers and lone dashes aren't words")
assert.equal(m.countText("---").words, 0)
assert.equal(m.visibleWordCount("👍 🔥 ✅"), 3, "emoji-only tokens are words")

// ---- Copy all: plain text without inline Markdown.
assert.equal(m.plainText("# Title\n> quote **bold** and *it* `code` [site](https://x.y) ~~old~~"),
  "Title\nquote bold and it code site (https://x.y) old")
assert.equal(m.plainText("- [ ] task\n---\n1. one"), "- [ ] task\n---\n1. one", "lists, boxes and dividers stay")
assert.equal(m.plainText("snake_case_name 2*3*4"), "snake_case_name 2*3*4", "no false italics")
assert.equal(m.plainText("a\r\nb"), "a\nb")

// ---- state.json: { dot, fonts }, backward compatible with {"dot":N}.
let st = plain(m.parseState('{"dot":3}\n'))
assert.equal(st.dot, 2, "0.3.0 file: dot read")
assert.deepEqual(st.fonts, Array(9).fill("mono"), "0.3.0 file: every slot keeps the default font")
st = plain(m.parseState('{"dot":1,"fonts":{"4":"sans","2":"mono"}}'))
assert.equal(st.dot, 0)
assert.equal(st.fonts[3], "sans")
assert.equal(st.fonts[1], "mono")
assert.equal(st.fonts[0], "mono")
st = plain(m.parseState('{"dot":12,"fonts":{"0":"sans","10":"sans","x":"sans","5":"comic","6":"SANS","7":["sans"]}}'))
assert.equal(st.dot, 8, "dot clamped to 9 slots")
assert.deepEqual(st.fonts, Array(9).fill("mono"), "bad keys and values ignored")
for (const bad of ["", "nope", "null", "[]", '"dot"', "42", '{"fonts":[1,2]}', undefined]) {
  st = plain(m.parseState(bad))
  assert.equal(st.dot, 0, "unreadable state -> slot 1: " + bad)
  assert.equal(st.fonts.length, 9)
}
assert.equal(m.serializeState(0, m.defaultFonts()), '{"dot":1}\n', "never toggled: byte-for-byte the 0.3.0 format")
const fonts = plain(m.defaultFonts()); fonts[3] = "sans"
assert.equal(m.serializeState(4, fonts), '{"dot":5,"fonts":{"4":"sans"}}\n')
assert.equal(m.serializeState(99, ["bogus"]), '{"dot":9}\n', "garbage modes are the default")
// Round trip.
st = plain(m.parseState(m.serializeState(6, fonts)))
assert.equal(st.dot, 6)
assert.deepEqual(st.fonts, fonts)
assert.equal(m.fontFamily("sans"), "sans-serif")
assert.equal(m.fontFamily("mono"), "JetBrainsMono Nerd Font")
assert.equal(m.fontFamily(undefined), "JetBrainsMono Nerd Font", "default is the 0.3.0 monospace look")

// ---- Symbol table: shape, required contents, i18n names.
const catalog = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "i18n", "en.json"), "utf8"))
const flat = plain(m.flatSymbols())
const ids = new Set()
for (const s of plain(m.SymbolSections)) {
  assert.ok(("picker." + s.id) in catalog, "section title in en.json: " + s.id)
  assert.ok(s.items.length > 0)
}
for (const it of flat) {
  assert.ok(!ids.has(it.id), "unique symbol id: " + it.id); ids.add(it.id)
  assert.ok(["text", "line", "divider"].includes(it.kind), it.id)
  assert.ok(typeof it.label === "string" && it.label !== "" && typeof it.text === "string" && it.text !== "", it.id)
  assert.ok(("symbol." + it.id) in catalog, "accessible name in en.json: " + it.id)
}
const texts = flat.map((it) => it.text)
for (const want of ["•", "◦", "▪", "‣", "–", "✓", "✔", "✗", "☐", "☑", "- [ ] ", "→", "←", "↑", "↓", "↔", "⇒", "↩",
  "★", "☆", "✦", "✱", "👍", "🔥", "✅", "❗", "💡", "📌", "①", "②", "③", "④", "⑤", "1. ",
  "❖", "⌃", "Ctrl", "⌥", "Alt", "⇧", "⏎", "↵", "⇥", "⌫", "⎋", LOGO, "- ", "---"]) {
  assert.ok(texts.includes(want), "picker has " + JSON.stringify(want))
}
assert.ok(!texts.includes("⌘"), "no Apple Command key")
assert.equal(flat.find((it) => it.id === "omarchyLogo").text, LOGO)
assert.ok(m.hasOmarchyGlyph(LOGO) && m.hasOmarchyGlyph("x" + ch(0xE9FF) + "y"), "U+E900–E9FF is the omarchy range")
assert.ok(!m.hasOmarchyGlyph(ch(0xE8FF) + ch(0xEA00) + " x"), "neighbours outside it aren't")
assert.equal(flat.find((it) => it.id === "divider").kind, "divider")
assert.equal(flat.find((it) => it.id === "smartBullet").kind, "line")

// Keyboard navigation.
const S = plain(m.SymbolSections)
const last = flat.length - 1
assert.equal(m.symbolNav(S, 0, "left"), last, "left wraps")
assert.equal(m.symbolNav(S, last, "right"), 0, "right wraps")
assert.equal(m.symbolNav(S, 3, "right"), 4)
assert.equal(m.symbolNav(S, 0, "end"), last)
assert.equal(m.symbolNav(S, 9, "home"), 0)
const bulletsStart = flat.findIndex((it) => it.id === "bullet")
const checksStart = flat.findIndex((it) => it.id === "check")
assert.equal(m.symbolNav(S, bulletsStart + 2, "down"), checksStart + 2, "down keeps the column")
assert.equal(m.symbolNav(S, checksStart + 2, "up"), bulletsStart + 2, "up keeps the column")
assert.equal(m.symbolNav(S, bulletsStart + 4, "up"), flat.findIndex((it) => it.id === "divider"), "short section: column clamps")
assert.equal(m.symbolNav(S, 0, "up"), flat.findIndex((it) => it.section === S.length - 1 && it.pos === 0), "up from the top wraps")
assert.equal(m.symbolNav(S, 2, "sideways"), 2)

// ---- Smart bullets and other line items.
let le = m.linePrefixEdit("buy milk", 3, 3, "- ")
assert.equal(apply("buy milk", le), "- buy milk")
assert.equal(le.cursor, 5, "caret keeps its place in the text")
le = m.linePrefixEdit("a\n  eggs\nc", 4, 4, "- ")
assert.equal(apply("a\n  eggs\nc", le), "a\n  - eggs\nc", "indent kept")
assert.equal(apply("* old", m.linePrefixEdit("* old", 5, 5, "- [ ] ")), "- [ ] old", "existing marker swapped")
assert.equal(apply("- [x] done", m.linePrefixEdit("- [x] done", 0, 0, "1. ")), "1. done", "checkbox swapped too")
t = "one\n\ntwo\nthree"
le = m.linePrefixEdit(t, 0, t.length, "- ")
assert.equal(apply(t, le), "- one\n\n- two\n- three", "every selected line; blank lines left alone")
assert.equal(le.cursor, apply(t, le).length)
t = "one\ntwo\n"
assert.equal(apply(t, m.linePrefixEdit(t, 0, 4, "- ")), "- one\ntwo\n", "selection ending after a newline stops there")
assert.equal(m.linePrefixEdit("", 0, 0, "- ").text, "- ")

// ---- Divider insertion.
function divide(text, a, b) {
  const d = m.dividerEdit(text, a, b === undefined ? a : b)
  const out = apply(text, d)
  return [out, d.cursor]
}
assert.deepEqual(divide("", 0), ["---\n", 4])
assert.deepEqual(divide("abc", 3), ["abc\n---\n", 8], "end of a line: newline before and after")
assert.deepEqual(divide("ab\ncd", 3), ["ab\n---\ncd", 7], "start of a line: newline after only")
assert.deepEqual(divide("abcd", 2), ["ab\n---\ncd", 7], "middle of a line: splits it")
assert.deepEqual(divide("ab\n", 3), ["ab\n---\n", 7])
assert.deepEqual(divide("ab\n\ncd", 3), ["ab\n---\ncd", 7], "an empty line: uses it, no extra newline")
assert.deepEqual(divide("x SELECTED y", 2, 10), ["x \n---\n y", 7], "replaces the selection")
for (const [out] of [divide("", 0), divide("abc", 3), divide("abcd", 2)]) {
  assert.ok(out.split("\n").includes("---"), "--- is on a line of its own")
}

// ---- Dividers in the styled copy: invisible characters (line height and
// caret kept), the panel draws a rule at each dividerLines() offset.
assert.deepEqual(plain(m.dividerLines("a\n---\nb\n***\n- - -\n--\n___ ")), [2, 8, 12, 21])
assert.deepEqual(plain(m.dividerLines("")), [])
assert.deepEqual(plain(m.dividerLines("---")), [0])
html = m.styleMarkdown("text\n---\nmore", theme)
assert.ok(html.indexOf('<span style="color:transparent;">---</span>') !== -1, "divider text is transparent, not removed")
assert.ok(!/<hr/i.test(html), "no <hr>: it would change the line height")
assert.equal(visible(html), "text\n---\nmore ", "divider keeps its characters for the caret")
assert.ok(m.styleMarkdown("--", theme).indexOf("transparent") === -1, "two dashes are not a divider")

// ---- Omarchy logo runs are drawn in the omarchy font.
html = m.styleMarkdown("hi " + LOGO + LOGO2 + " there **" + LOGO + "**", theme)
assert.ok(html.indexOf('<span style="font-family:omarchy;">' + LOGO + LOGO2 + "</span>") !== -1, "plain run in omarchy font")
assert.ok(html.indexOf('<span style="font-weight:bold;font-family:omarchy;">' + LOGO + "</span>") !== -1, "keeps outer style")
assert.equal(visible(html), "hi " + LOGO + LOGO2 + " there **" + LOGO + "** ")
assert.ok(m.styleMarkdown(ch(0xE8FF), theme).indexOf("omarchy") === -1, "outside the range: untouched")

// ---- Proportional font: no bold/italic (they'd change widths), colors instead.
const ptheme = Object.assign({}, theme, { proportional: true, strong: "#abcdef" })
for (const s of ["# Head **b** *i*", "> quote _x_", "- item **b**", "1. x"]) {
  html = m.styleMarkdown(s, ptheme)
  assert.ok(!/font-weight|font-style/.test(html), "proportional: no width-changing styles: " + s)
  assert.equal(visible(html), s + " ")
}
assert.ok(m.styleMarkdown("**b**", ptheme).indexOf("color:#abcdef;\">b<") !== -1, "bold shows as a color")
assert.ok(m.styleMarkdown("**b**", theme).indexOf("font-weight:bold") !== -1, "monospace keeps real bold")

// The styled copy still keeps every character with the new rules.
for (const s of samples.concat(["a " + LOGO + " b", "x\n---\ny", "***", "👍🏽 ✓ ❖"])) {
  assert.equal(visible(m.styleMarkdown(s, ptheme)), s + " ", "proportional keeps chars: " + JSON.stringify(s))
}

// ---- Save to Downloads: names, never overwriting.
const when = new Date(2026, 11, 2, 9, 5, 7)
assert.equal(m.exportBaseName(4, when), "omaslots-4-20261202-090507")
assert.equal(m.exportBaseName("x", when), "omaslots-1-20261202-090507")
assert.equal(m.uniqueFileName("omaslots-4-20261202-090507", ".md", []), "omaslots-4-20261202-090507.md")
assert.equal(m.uniqueFileName("n", ".md", ["n.md"]), "n-2.md", "taken -> -2")
assert.equal(m.uniqueFileName("n", ".md", ["n.md", "n-2.md", "n-3.md"]), "n-4.md", "-2, -3 taken -> -4")
assert.equal(m.uniqueFileName("n", ".md", ["n-2.md"]), "n.md", "only the base matters first")
assert.equal(m.uniqueFileName("n", ".md", ["N.md", "n.MD", "n.md.bak"]), "n.md", "exact names only")
assert.deepEqual(plain(m.parseNameList("a.md\nomaslots-1.md\n\n")), ["a.md", "omaslots-1.md"])

assert.deepEqual(plain(m.saveCommand("/home/u/Downloads", "omaslots-4-20261202-090507-2.md")),
  ["sh", "-c", m.SaveScript, "sh", "/home/u/Downloads", "omaslots-4-20261202-090507-2.md"])
assert.equal(m.saveCommand("Downloads", "omaslots-4-20261202-090507.md"), null, "relative dir refused")
assert.equal(m.saveCommand("/home/u/../etc", "omaslots-4-20261202-090507.md"), null)
assert.equal(m.saveCommand("/home/u/Downloads", "../x.md"), null, "odd names refused")
assert.equal(m.saveCommand("/home/u/Downloads", "omaslots-4-20261202-090507.md; rm -rf ~"), null)
assert.equal(m.saveCommand("/home/u/Downloads", "notes-4-20261202-090507.md"), null, "only omaslots-<slot>-<ts> names")
assert.equal(m.saveCommand("/home/u/Downloads", "omaslots-4-20261202.md"), null, "timestamp must be complete")
assert.ok(m.saveCommand("/home/u/Downloads", m.exportBaseName(9, when) + ".md"), "exportBaseName output passes the save check")
assert.ok(m.SaveScript.indexOf("set -C") !== -1 && m.SaveScript.indexOf("umask 077") !== -1)

// The save command, run for real in a temp dir: note text on stdin (hostile
// shell text stays text), mode 600, and an existing file is never replaced.
{
  const os = require("node:os")
  const { spawnSync } = require("node:child_process")
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omaslots-save-"))
  try {
    const target = path.join(dir, "Downloads")   // doesn't exist yet: created
    const name = m.uniqueFileName(m.exportBaseName(3, when), ".md", [])
    const body = "# note $(touch " + path.join(dir, "pwned") + ") `id` \"q\" 'q' 👍\n"
    const cmd = plain(m.saveCommand(target, name))
    let r = spawnSync(cmd[0], cmd.slice(1), { input: body })
    assert.equal(r.status, 0, String(r.stderr))
    const file = path.join(target, name)
    assert.equal(fs.readFileSync(file, "utf8"), body, "text written byte for byte")
    assert.equal(fs.statSync(file).mode & 0o777, 0o600, "export is mode 600")
    assert.ok(!fs.existsSync(path.join(dir, "pwned")), "note text never runs")
    // Same name again: refused, original intact.
    r = spawnSync(cmd[0], cmd.slice(1), { input: "OVERWRITE" })
    assert.notEqual(r.status, 0, "an existing file is never overwritten")
    assert.equal(fs.readFileSync(file, "utf8"), body)
    // The panel then lists the folder and picks the next free name.
    const next = m.uniqueFileName(m.exportBaseName(3, when), ".md", fs.readdirSync(target))
    assert.equal(next, "omaslots-3-20261202-090507-2.md")
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

// ---- Share menu labels.
assert.deepEqual(plain(m.ShareActions), ["copyPlain", "copyMarkdown", "save", "openEditor"])
for (const id of plain(m.ShareActions)) assert.ok(("share." + id) in catalog, "share label in en.json: " + id)

// ---- Open in editor.
// 0.6.3: storage.pl open re-checks the folder and file first (tests/safe-storage.test.js).
assert.deepEqual(plain(m.editorCommand(H, "/home/u/Documents/Omaslots/4.md")),
  ["perl", "--", H, "open", "/home/u/Documents/Omaslots", "4.md"])
assert.equal(m.editorCommand(H, "/home/u/Documents/Omaslots/../x/4.md"), null)
assert.equal(m.editorCommand(H, "/home/u/notes.txt"), null)
assert.equal(m.editorCommand(H, "4.md"), null)
assert.equal(m.editorCommand(H, "/4.md"), null)
assert.equal(m.editorCommand("", "/home/u/Documents/Omaslots/4.md"), null)
assert.deepEqual(plain(m.ClipboardCommand), ["wl-copy", "--type", "text/plain;charset=utf-8"])

// ================================================================ 0.4.1

// ---- Compact footer counts, from the real en.json templates.
const fc = (key, counts, fmt) => m.formatCounts(catalog[key], counts, fmt)
// 0.5.0: status-line style, modules separated by two spaces.
assert.equal(fc("footer.counts", { lines: 7, words: 20, chars: 117 }), "7 ln  20 wd  117 ch")
assert.equal(fc("footer.selection", { lines: 2, words: 5, chars: 35 }), "sel 2 ln  5 wd  35 ch")
assert.equal(fc("footer.counts", { lines: 1, words: 1, chars: 1 }), "1 ln  1 wd  1 ch", "abbreviations: no plural forms")
assert.equal(fc("footer.counts", { lines: 0, words: 0, chars: 0 }), "0 ln  0 wd  0 ch")
assert.equal(fc("footer.counts", m.countText("# Hi there\n- [ ] milk\n")), "2 ln  3 wd  22 ch", "fed straight from countText")
assert.equal(fc("footer.counts", { lines: 12, words: 3, chars: 1234 }, (n) => String(n).replace(/\B(?=(\d{3})+$)/g, ".")),
  "12 ln  3 wd  1.234 ch", "numbers go through the language's formatter")
assert.equal(m.formatCounts("%1|%2|%3", { lines: 11, words: 2, chars: 3 }), "11|2|3", "a digit is never re-read as a placeholder")
assert.equal(m.formatCounts("%3 %1", { lines: 1, words: 2, chars: 3 }), "3 1", "translations may reorder")
assert.equal(m.formatCounts("%1 ln", null), "0 ln")
assert.equal(m.formatCounts(undefined, { lines: 1 }), "")
assert.equal(typeof catalog["count.lines"], "undefined", "old long-form plural keys are gone")
// Never elided: the longest realistic counter stays well under the ~50
// characters the footer fits next to its buttons.
assert.ok(fc("footer.selection", { lines: 99999, words: 999999, chars: 1000000 }).length <= 40)

// ---- PageUp / PageDown.
assert.equal(m.pageStep(240, 20), 220, "one page less one line")
assert.equal(m.pageStep(250, 20), 220, "whole lines only")
assert.equal(m.pageStep(10, 20), 20, "a tiny view still moves a line")
assert.equal(m.pageStep(0, 0), 1)
assert.equal(m.pageStep("x", undefined), 1)
// Caret on line 3 (y 40), lines 20px, page 220px, text 1000px tall.
assert.deepEqual(plain(m.pageTarget(40, 20, 220, 1, 1000)), { edge: "", y: 270 }, "PgDn: middle of the line a page down")
assert.deepEqual(plain(m.pageTarget(400, 20, 220, -1, 1000)), { edge: "", y: 190 }, "PgUp: middle of the line a page up")
assert.deepEqual(plain(m.pageTarget(40, 20, 220, -1, 1000)), { edge: "start", y: 0 }, "PgUp near the top: start of the note")
assert.deepEqual(plain(m.pageTarget(900, 20, 220, 1, 1000)), { edge: "end", y: 1000 }, "PgDn near the bottom: end of the note")
assert.deepEqual(plain(m.pageTarget(0, 20, 220, 1, 20)), { edge: "end", y: 20 }, "one-line note: PgDn goes to its end")
// Paging down then up returns to the same line.
const down = m.pageTarget(100, 20, 220, 1, 1000)
assert.equal(m.pageTarget(down.y - 10, 20, 220, -1, 1000).y, 110)

// ---- Status line action glyphs (0.5.0): Nerd Font code points, distinct,
// and none of the 0.4.x icons (keyboard, font "A", share).
assert.equal(m.footerGlyph("symbols"), ch(0xF069), "nf-fa-asterisk")
assert.equal(m.footerGlyph("font"), ch(0xF034), "nf-fa-text_height")
assert.equal(m.footerGlyph("share"), ch(0xF1D8), "nf-fa-paper_plane")
assert.equal(m.footerGlyph("nope"), "")
assert.equal(new Set(["symbols", "font", "share"].map(m.footerGlyph)).size, 3)
for (const old of [0xF11C, 0xF031, 0xF1E0]) {
  assert.ok(!["symbols", "font", "share"].map(m.footerGlyph).includes(ch(old)), "0.4.x glyph retired: " + old.toString(16))
}
assert.equal(typeof m.PromptCursor, "undefined", "the block-cursor wordmark is gone")
// Each footer button's accessible name and tooltip still come from en.json.
for (const k of ["button.symbols", "button.symbolsTip", "button.fontToSans", "button.fontToMono", "button.share", "button.shareTip"]) {
  assert.ok(typeof catalog[k] === "string" && catalog[k] !== "", "en.json has " + k)
}

// ================================================================ 0.5.0

// ---- IPC `slots <5-9|reset>`: session-only preview of the slot count.
assert.deepEqual(plain(m.parseSlotsArg("7")), { action: "set", count: 7 })
assert.deepEqual(plain(m.parseSlotsArg(" 9 ")), { action: "set", count: 9 })
assert.deepEqual(plain(m.parseSlotsArg("5")), { action: "set", count: 5 })
assert.deepEqual(plain(m.parseSlotsArg("reset")), { action: "reset", count: 0 })
assert.deepEqual(plain(m.parseSlotsArg("RESET")), { action: "reset", count: 0 })
for (const bad of ["4", "10", "0", "-6", "6.5", "seven", "", null, undefined, "7; rm -rf ~", "07"]) {
  assert.equal(m.parseSlotsArg(bad).action, "error", "rejected: " + JSON.stringify(bad))
}
assert.equal(m.effectiveSlotCount(5, 0), 5, "no preview: the shell.json value")
assert.equal(m.effectiveSlotCount(5, 8), 8, "a preview wins")
assert.equal(m.effectiveSlotCount(9, 6), 6)
assert.equal(m.effectiveSlotCount("7", 0), 7)
assert.equal(m.effectiveSlotCount(7, 3), 7, "an out-of-range preview is ignored")
assert.equal(m.effectiveSlotCount(undefined, undefined), 9, "no setting, no preview: the default, 9")
assert.equal(m.effectiveSlotCount(undefined, 5), 5, "a preview below the default still wins")

// ---- H1: a reload never overwrites newer typing.
let r = m.reloadDecision("foo bar", "foo bar", false, ["foo bar"])
assert.equal(r.action, "same")
assert.deepEqual(plain(r.pending), ["foo bar"], "0.5.1: writes are kept after an echo (a save echoes more than once)")
r = m.reloadDecision("foo", "foo bar", false, ["foo", "foo bar"])
assert.equal(r.action, "echo", "an older write of ours coming back late is ignored")
assert.deepEqual(plain(r.pending), ["foo", "foo bar"], "…and every write is still recognized")
r = m.reloadDecision("from vim", "foo", true, ["foo"])
assert.equal(r.action, "keep", "an outside edit never replaces unsaved typing")
r = m.reloadDecision("from vim", "foo", false, [])
assert.equal(r.action, "take", "an outside edit with nothing unsaved is shown")
r = m.reloadDecision("a", "abc", false, ["a", "ab", "a"])
assert.equal(r.action, "echo")
assert.equal(m.reloadDecision("x", "y", false, null).action, "take")
// B1: a second echo of the same write (rename, then chmod) is still an echo.
r = m.reloadDecision("v1", "v2", false, ["v1", "v2"])
assert.equal(m.reloadDecision("v1", "v2", false, r.pending).action, "echo", "second echo of an older write")
// B1 (c): typed within the quiet period, saved, someone else's text: kept, re-checked later.
r = m.reloadDecision("from vim", "foo", false, [], { now: 10000, typedAt: 9000 })
assert.equal(r.action, "keep")
assert.equal(r.recheck, true, "read again once typing pauses")
r = m.reloadDecision("from vim", "foo", false, [], { now: 10000, typedAt: 10000 - m.TypingQuietMs })
assert.equal(r.action, "take", "after a pause it's taken")
// Timed writes expire; plain strings never do.
assert.equal(m.isOwnWrite([{ text: "old", at: 0 }], "old", m.OwnWriteMemoryMs + 1), false)
assert.equal(m.isOwnWrite([{ text: "old", at: 0 }], "old", 5), true)
assert.equal(m.isOwnWrite(["old"], "old", 1e12), true)

let pw = []
for (let i = 0; i < 40; i++) pw = m.rememberWrite(pw, "v" + i)
assert.equal(pw.length, m.MaxPendingWrites, "remembered writes are bounded")
assert.equal(pw[pw.length - 1], "v39")
assert.deepEqual(plain(m.rememberWrite(["a"], "a")), ["a"], "the same text twice is remembered once")
assert.deepEqual(plain(m.rememberWrite([{ text: "a", at: 1 }], "a", 9)), [{ text: "a", at: 9 }], "…with the newer time")

// Outside changes in the panel.
assert.equal(m.outsideDecision("a", "a", {}), "none")
assert.equal(m.outsideDecision("old", "new", { own: true }), "echo", "our own text is never applied")
assert.equal(m.outsideDecision("vim", "new", { own: false, typedAgoMs: 100, unsaved: true }), "keep")
assert.equal(m.outsideDecision("vim", "new", { own: false, typedAgoMs: 100, unsaved: false }), "apply",
  "a text that is none of ours is applied")
assert.equal(m.outsideDecision("vim", "new", { own: false, typedAgoMs: 5000, unsaved: true }), "apply")
assert.equal(m.outsideDecision("vim", "new", { own: false, historyKnown: false, typedAgoMs: 100 }), "keep",
  "with a 0.5.0 service still running (no write history), nothing is applied mid-typing")
assert.equal(m.outsideDecision("vim", "new", { own: false, historyKnown: false, typedAgoMs: 5000 }), "apply")

// Caret mapping at apply time.
const P = (start, end, text) => ({ start, end, text })
assert.equal(m.mapPosition(3, P(5, 5, "xy")), 3, "before an insertion: unmoved")
assert.equal(m.mapPosition(5, P(5, 5, "xy")), 7, "insertion right at the caret: the caret ends after it")
assert.equal(m.mapPosition(9, P(5, 7, "")), 7, "after a deletion: shifted back")
assert.equal(m.mapPosition(6, P(5, 8, "Q")), 6, "inside a replaced range: just after the replacement")
assert.equal(m.mapPosition(5, P(5, 8, "Q")), 5, "at the start of a replaced range: unmoved")
assert.equal(m.mapPosition(4, null), 4)

// The 0.4.0 "bar vanished" sequence, replayed against a small model of the
// service: type, save, type, save, then the FIRST save's reload lands last.
function serviceModel() {
  const s = { notes: "", saved: "", dirty: false, pending: [], disk: "", shownToEditor: [] }
  s.type = (text) => { s.notes = text; s.dirty = true }
  s.flush = () => {
    if (!s.dirty) return null
    s.dirty = false
    if (s.notes === s.saved) return null
    s.pending = m.rememberWrite(s.pending, s.notes)
    s.saved = s.notes
    s.disk = s.notes
    return s.notes            // what this write put on disk (its echo)
  }
  s.reload = (diskText) => {
    const plan = m.reloadDecision(diskText, s.notes, s.dirty, s.pending)
    s.pending = plan.pending
    if (plan.recheck) return "keep"
    if (plan.action === "echo") return plan.action
    s.saved = diskText
    if (plan.action === "take") { s.notes = diskText; s.shownToEditor.push(diskText) }
    return plan.action
  }
  return s
}
let svc = serviceModel()
svc.type("foo")
const echo1 = svc.flush()
svc.type("foo bar")
const echo2 = svc.flush()
assert.equal(svc.reload(echo1), "echo", "stale echo of the first save")
assert.equal(svc.notes, "foo bar", "the just-typed word survives")
assert.deepEqual(svc.shownToEditor, [], "the editor is never told to reload")
assert.equal(svc.reload(echo2), "same")
assert.equal(svc.notes, "foo bar")
// Echo arriving while there is newer unsaved typing.
svc = serviceModel()
svc.type("one")
const e1 = svc.flush()
svc.type("one two")
assert.equal(svc.reload(e1), "echo")
assert.equal(svc.notes, "one two")
assert.equal(svc.flush(), "one two", "the newer text is still saved")
// A real outside edit still comes through when nothing is pending.
svc = serviceModel()
svc.type("draft")
const e3 = svc.flush()
assert.equal(svc.reload(e3), "same")
assert.equal(svc.reload("edited in nvim"), "take")
assert.equal(svc.notes, "edited in nvim")

// ---- B1 (0.5.1): typing + own-save echoes, end to end.
// A model of the editor, the panel's handlers and the service, built from
// the same NotesModel functions the QML calls (Panel.editorTextChanged /
// onExternalRevisionChanged / applyOutside, Service.setNote / flushNotes /
// takeLoaded / recheck). The file watcher is modelled the way it behaves:
// every save notifies at least twice (the atomic rename, then the chmod to
// 600), and a read can finish late, after a newer save, with the old text.
function typingRig(opts) {
  const o = opts || {}
  const decide = o.decide || ((disk, cur, dirty, pending, extra) => m.reloadDecision(disk, cur, dirty, pending, extra))
  const rig = { t: 1000, applied: 0, takes: 0, log: [] }
  const ed = rig.ed = { text: o.base || "", caret: (o.base || "").length, recent: [], lastText: o.base || "", lastAt: 0 }
  const svc = rig.svc = { notes: ed.text, dirty: false, pending: [], saved: ed.text, typedAt: 0, recheck: false }
  rig.disk = ed.text
  rig.reads = []                     // notifications whose read hasn't been delivered yet
  function editorChanged() {         // Panel.editorTextChanged (not syncing)
    if (ed.lastText !== ed.text && rig.t - ed.lastAt >= 300) ed.recent = m.rememberWrite(ed.recent, ed.lastText, rig.t)
    ed.lastText = ed.text
    ed.lastAt = rig.t
    setNote(ed.text)
  }
  function setNote(text) {           // Service.setNote
    if (text === svc.notes) return
    svc.typedAt = rig.t
    svc.notes = text
    svc.dirty = true
  }
  rig.key = (c) => {
    ed.text = ed.text.slice(0, ed.caret) + c + ed.text.slice(ed.caret)
    ed.caret += c.length
    editorChanged()
  }
  rig.flush = () => {                // Service.flushNotes
    if (!svc.dirty) return
    svc.dirty = false
    if (svc.notes === svc.saved) return
    svc.pending = m.rememberWrite(svc.pending, svc.notes, rig.t)
    svc.saved = svc.notes
    rig.disk = svc.notes
    rig.reads.push({ text: svc.notes })   // rename: reads what was written
    rig.reads.push({ live: true })        // chmod: reads whatever is there when it runs
  }
  rig.snapshotLive = (i) => { if (rig.reads[i].live) rig.reads[i] = { text: rig.disk } }  // a read that started now
  rig.deliver = (i) => {             // a storage.pl read -> Service.takeLoaded
    const r = rig.reads.splice(i, 1)[0]
    const disk = r.live ? rig.disk : r.text
    const plan = decide(disk, svc.notes, svc.dirty, svc.pending, { now: rig.t, typedAt: svc.typedAt })
    svc.pending = plan.pending
    if (plan.action === "echo") return
    if (plan.recheck) { svc.recheck = true; return }
    svc.saved = disk
    if (plan.action !== "take") return
    svc.notes = disk
    rig.takes++
    externalRevision()
  }
  rig.tick = (ms) => {
    rig.t += ms
    if (svc.recheck && rig.t - svc.typedAt >= m.TypingQuietMs) { svc.recheck = false; rig.reads.push({ live: true }) }
  }
  rig.foreign = (text) => { rig.disk = text; rig.reads.push({ live: true }) }
  function externalRevision() {     // Panel.onExternalRevisionChanged
    const fresh = svc.notes
    // o.oldService: a 0.5.0 service (no isOwnWrite) under a 0.5.1 panel.
    const d = m.outsideDecision(fresh, ed.text, {
      own: m.isOwnWrite(ed.recent, fresh, rig.t) || (!o.oldService && m.isOwnWrite(svc.pending, fresh, rig.t)),
      historyKnown: !o.oldService,
      typedAgoMs: rig.t - ed.lastAt, unsaved: svc.dirty
    })
    if (d === "none") return
    if (d === "echo" || d === "keep") { setNote(ed.text); return }
    applyOutside(fresh)
  }
  function applyOutside(fresh) {     // Panel.applyOutside
    const p = m.textPatch(ed.text, fresh)
    if (!p) return
    const caret = m.mapPosition(ed.caret, p)
    ed.recent = m.rememberWrite(ed.recent, ed.text, rig.t)
    ed.text = ed.text.slice(0, p.start) + p.text + ed.text.slice(p.end)
    ed.caret = Math.min(caret, ed.text.length)
    ed.lastText = ed.text
    rig.applied++
    rig.log.push(fresh)
  }
  rig.settle = () => {               // typing stopped: save, let every read land
    for (let k = 0; k < 20; k++) {
      rig.tick(500)
      rig.flush()
      while (rig.reads.length) rig.deliver(0)
    }
  }
  return rig
}

// The 0.5.0 rule, kept here only to show the replay below reproduces B1.
function reloadDecision050(disk, current, dirty, pending) {
  const list = Array.isArray(pending) ? pending.map((e) => m.writeText(e)) : []
  if (disk === current) return { action: "same", pending: [] }
  const hit = list.lastIndexOf(disk)
  if (hit !== -1) return { action: "echo", pending: list.slice(hit + 1) }
  if (dirty) return { action: "keep", pending: list }
  return { action: "take", pending: [] }
}

// Replay: "fox " saved; its first echo lands; "ju" typed and saved; then the
// first save's SECOND read (started before the newer save) lands with the old
// text; "m" is typed while the newer save's echoes arrive out of order and
// late, then "ps".
function replayB1(decide) {
  const rig = typingRig({ base: "the quick brown ", decide })
  for (const c of "fox ") { rig.key(c); rig.tick(30) }
  rig.tick(400); rig.flush()             // save "…fox " (2 notifications)
  rig.deliver(0)                         // rename echo of "…fox "
  rig.snapshotLive(0)                    // the chmod read starts now, reads "…fox "
  for (const c of "ju") { rig.key(c); rig.tick(30) }
  rig.tick(400); rig.flush()             // save "…fox ju"
  rig.deliver(0)                         // the stale "…fox " read lands, late
  rig.key("m"); rig.tick(5)
  rig.deliver(rig.reads.length - 1)      // out of order: chmod echo of "…fox ju" first
  rig.deliver(0)
  for (const c of "ps") { rig.key(c); rig.tick(30) }
  rig.settle()
  return rig
}
{
  // Under the 0.5.0 service rule the stale read is taken as an outside edit
  // (only the panel's own memory stopped it from reaching the editor here;
  // that memory missed texts held < 300 ms and was wiped by every applied
  // change, see applyOutside).
  const old = replayB1(reloadDecision050)
  assert.ok(old.takes > 0, "the replay reproduces 0.5.0's misread of its own save as an outside edit")
  const fixed = replayB1()
  assert.equal(fixed.takes, 0, "0.5.1: the service recognizes every echo of its own saves")
  assert.equal(fixed.ed.text, "the quick brown fox jumps", "0.5.1: the typed text survives late, out-of-order echoes")
  assert.equal(fixed.ed.caret, fixed.ed.text.length, "the caret stayed at the end of the typing")
  assert.equal(fixed.applied, 0, "no echo was ever applied to the editor")
  assert.equal(fixed.svc.notes, fixed.ed.text)
  assert.equal(fixed.disk, fixed.ed.text, "and the file ends up with it")
}

// Property: random interleavings of keystrokes (at the end or mid-note),
// saves, notifications delivered late / out of order / read at any moment,
// pauses. With no other program writing, the editor must end up with exactly
// what was typed, the caret right after the last key, and nothing applied.
// mulberry32: a small PRNG that stays exact in doubles.
function prng(seed) {
  let a = seed >>> 0
  return (n) => {
    a = (a + 0x6D2B79F5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return (((t ^ (t >>> 14)) >>> 0) % n)
  }
}

function randomTyping(decide, runs, check, oldService) {
  const rnd = prng(20261202)
  const alphabet = "abcdefghij klmnop\n"
  let oldTakes = 0
  for (let run = 0; run < runs; run++) {
    const base = run % 3 === 0 ? "" : "line one\nline two\n"
    const rig = typingRig({ base, decide, oldService })
    let expected = base
    let caret = base.length
    if (run % 5 === 1) { caret = rnd(base.length + 1); rig.ed.caret = caret }   // typing mid-note
    const keys = 5 + rnd(25)
    for (let k = 0; k < keys; ) {
      const op = rnd(10)
      if (op < 5) {
        const c = alphabet[rnd(alphabet.length)]
        rig.key(c)
        expected = expected.slice(0, caret) + c + expected.slice(caret)
        caret++
        k++
        rig.tick(rnd(4) === 0 ? 0 : 5 + rnd(60))
      } else if (op === 5) rig.flush()
      else if (op === 6 && rig.reads.length) rig.deliver(rnd(rig.reads.length))
      else if (op === 7 && rig.reads.length) rig.snapshotLive(rnd(rig.reads.length))
      else if (op === 8) rig.tick(100 + rnd(700))
      else rig.tick(rnd(20))
      if (!check) continue
      assert.equal(rig.ed.text, expected, "run " + run + ": the editor holds exactly what was typed so far")
      assert.equal(rig.ed.caret, caret, "run " + run + ": the caret never moved by itself")
    }
    rig.settle()
    oldTakes += rig.takes
    if (!check) continue
    assert.equal(rig.ed.text, expected, "run " + run + ": final text")
    if (oldService) continue        // the old service may still misread; the panel must hold
    assert.equal(rig.takes, 0, "run " + run + ": no own save taken as an outside edit")
    assert.equal(rig.applied, 0, "run " + run + ": no own echo applied")
    assert.equal(rig.disk, expected, "run " + run + ": saved")
  }
  return oldTakes
}
randomTyping(undefined, 3000, true)
// Until the shell restarts, the 0.5.0 service keeps running under the 0.5.1
// panel: the panel alone must still never let an echo move the text or caret.
randomTyping(reloadDecision050, 3000, true, true)
{
  // The smallest form of it: the old rule loses the "b".
  const r = typingRig({ base: "", decide: reloadDecision050 })
  r.key("a"); r.flush(); r.snapshotLive(1); r.key("b"); r.flush(); r.deliver(0); r.deliver(0)
  assert.equal(r.takes, 1)
  const f = typingRig({ base: "" })
  f.key("a"); f.flush(); f.snapshotLive(1); f.key("b"); f.flush(); f.deliver(0); f.deliver(0)
  assert.equal(f.takes, 0)
  assert.equal(f.ed.text, "ab")
}
assert.ok(randomTyping(reloadDecision050, 3000, false) > 0,
  "the generator reaches the interleavings that broke 0.5.0 (its rule misfires on them)")

// A real outside edit still comes through: during typing it waits (and
// typing wins, as before); after a pause it's applied, caret mapped.
{
  const rig = typingRig({ base: "draft" })
  rig.settle()
  rig.ed.caret = 2
  rig.foreign("draft from vim")
  rig.deliver(0)
  assert.equal(rig.ed.text, "draft from vim", "a quiet editor shows the outside edit")
  assert.equal(rig.ed.caret, 2, "caret before the change stays put")
  assert.equal(rig.applied, 1)
  const busy = typingRig({ base: "abc" })
  busy.settle()
  busy.key("d"); busy.tick(10); busy.flush(); busy.tick(10)
  busy.foreign("written elsewhere")
  busy.deliver(busy.reads.length - 1)
  assert.equal(busy.ed.text, "abcd", "never applied while typing")
  busy.tick(m.TypingQuietMs)       // the service re-reads once typing pauses
  while (busy.reads.length) busy.deliver(0)
  assert.equal(busy.ed.text, "written elsewhere", "…and applied after the pause")
}

// ---- Outside changes are applied as the smallest patch (keeps undo + caret).
function patched(a, b) {
  const p = m.textPatch(a, b)
  return p ? a.slice(0, p.start) + p.text + a.slice(p.end) : a
}
for (const [a, b] of [["hello world", "hello brave world"], ["abc", ""], ["", "abc"], ["aaaa", "aaa"],
                      ["x\ny\nz", "x\nY\nz"], ["same", "same"], ["a👋b", "a👍b"], ["👋", "👋👋"]]) {
  assert.equal(patched(a, b), b, "patch " + JSON.stringify(a) + " -> " + JSON.stringify(b))
}
assert.equal(m.textPatch("same", "same"), null)
assert.deepEqual(plain(m.textPatch("hello world", "hello brave world")), { start: 6, end: 6, text: "brave " })
let tp = m.textPatch("a👋b", "a👍b")
assert.ok(!/^[\uDC00-\uDFFF]/.test(tp.text) && !/[\uD800-\uDBFF]$/.test(tp.text), "a patch never splits an emoji")

// ---- H2: incremental styling, one row per line.
function spliced(a, d) {
  if (!d) return a.slice()
  const out = a.slice()
  out.splice(d.start, d.removeCount, ...d.insert)
  return out
}
const lineCases = [
  [["a", "b", "c"], ["a", "B", "c"]],
  [["a", "b", "c"], ["a", "b", "x", "c"]],
  [["a", "b", "c"], ["a", "c"]],
  [[""], ["", ""]],
  [["a"], ["a"]],
  [[], ["a", "b"]],
  [["x", "x", "x"], ["x", "x"]],
  [["a", "b"], ["c", "d", "e"]]
]
for (const [a, b] of lineCases) assert.deepEqual(spliced(a, m.lineDiff(a, b)), b, "lineDiff " + JSON.stringify([a, b]))
assert.equal(m.lineDiff(["a", "b"], ["a", "b"]), null)
assert.deepEqual(plain(m.lineDiff(["a", "b", "c"], ["a", "B", "c"])), { start: 1, removeCount: 1, insert: ["B"] },
  "a keystroke re-styles one line")

// F1 regression: the line rows always equal the editor's lines, exactly.
// Simulates the panel's ListModel through slot switches (which also rebuild,
// because the slot color is in the markdown theme), typing, clear, undo,
// deleting lines and external reloads. Before 0.5.0's fix a rebuild reset the
// remembered lines but not the rows, so old slots' lines piled up below.
{
  const rows = []            // the ListModel
  let remembered = []        // styledLines
  function restyle(text, rebuild) {
    const lines = text.split("\n")
    const d = m.lineRowsPlan(remembered, rows.length, lines, rebuild)
    remembered = lines
    if (d) rows.splice(d.start, d.removeCount, ...d.insert)
    assert.deepEqual(rows, lines, "rows equal the text after " + JSON.stringify(text.slice(0, 30)) + (rebuild ? " (rebuild)" : ""))
  }
  const slot4 = "Shopping: milk, eggs\n- [ ] call Ana\n- [x] pay rent\n\n## Later\nnotes"
  const slot1 = "fghgfh"
  restyle(slot4, false)
  restyle(slot4, true)          // theme change
  restyle(slot1, false)         // slot switch: text...
  restyle(slot1, true)          // ...then its color
  restyle("", true)             // switch to an empty slot (color first)
  restyle("", false)
  assert.deepEqual(rows, [""], "an empty slot has one empty row")
  restyle(slot4, true)
  restyle(slot4, false)
  restyle(slot4 + "\nnew line", false)              // typing a new line
  restyle(slot4, false)                             // undo
  restyle("Shopping: milk, eggs\nnotes", false)     // delete lines
  restyle("", false)                                // clear
  restyle("external\nreload\nfrom disk", false)     // outside change
  // Out-of-step rows (whatever the cause) are replaced, never kept.
  rows.push("ghost")
  restyle("external\nreload\nfrom disk", false)
  rows.length = 0
  restyle("a\nb", false)
  // Random walk: many edits and rebuilds, the invariant holds every step.
  let seed = 7
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n }
  const pool = ["", "a", "b", "- [ ] x", "## h", "---"]
  let cur = ""
  for (let k = 0; k < 400; k++) {
    const ls = cur.split("\n")
    const op = rnd(5)
    if (op === 0) ls.splice(rnd(ls.length + 1), 0, pool[rnd(pool.length)])
    else if (op === 1 && ls.length > 1) ls.splice(rnd(ls.length), 1 + rnd(3))
    else if (op === 2) ls[rnd(ls.length)] = pool[rnd(pool.length)]
    else if (op === 3) ls.length = 1 + rnd(2)
    cur = ls.join("\n")
    restyle(cur, rnd(4) === 0)
  }
}

// ---- B2 (0.5.1): windowed styling. Only the lines in view (+ margin) have a
// row; rows are recycled (line L -> row L % capacity).
assert.deepEqual(plain(m.lineStarts(["ab", "", "cde"])), [0, 3, 4])
assert.deepEqual(plain(m.lineStarts([""])), [0])
for (const [pos, line] of [[0, 0], [2, 0], [3, 1], [4, 2], [7, 2], [99, 2]])
  assert.equal(m.lineIndexAt([0, 3, 4], pos), line, "lineIndexAt " + pos)
assert.equal(m.lineIndexAt([], 5), 0)
{
  // 100 lines, 20 px each: visible range from contentY / view height.
  const top20 = (i) => i * 20
  assert.equal(m.lineAtY(100, top20, 0), 0)
  assert.equal(m.lineAtY(100, top20, 19), 0)
  assert.equal(m.lineAtY(100, top20, 20), 1)
  assert.equal(m.lineAtY(100, top20, 1005), 50)
  assert.equal(m.lineAtY(100, top20, 1e9), 99, "past the end: the last line")
  assert.equal(m.lineAtY(100, top20, -50), 0)
  assert.equal(m.lineAtY(0, top20, 10), 0)
  // Wrapped lines (variable heights) still binary-search right, in O(log n) calls.
  const heights = []; for (let i = 0; i < 600; i++) heights.push(i % 9 === 0 ? 60 : 20)
  const tops = [0]; for (let i = 1; i < 600; i++) tops.push(tops[i - 1] + heights[i - 1])
  let calls = 0
  const topOf = (i) => { calls++; return tops[i] }
  for (const y of [0, 59, 60, 61, 5000, 9999, tops[599] + 5]) {
    calls = 0
    const L = m.lineAtY(600, topOf, y)
    assert.ok(tops[L] <= y && (L === 599 || tops[L + 1] > y), "lineAtY with wrapped lines at y=" + y)
    assert.ok(calls <= 11, "binary search: " + calls + " calls")
  }
  // Capacity: view 276 px, 20 px lines, 6 lines of margin each side.
  const cap = m.windowCapacity(276, 20, 6)
  assert.equal(cap, 14 + 1 + 12 + 1)
  assert.equal(m.windowCapacity(0, 0, 0), 2)
  // Range: margins, clamped at both ends, never more than capacity.
  assert.deepEqual(plain(m.windowRange(600, 100, 113, 6, cap)), { first: 94, last: 119 })
  assert.deepEqual(plain(m.windowRange(600, 0, 13, 6, cap)), { first: 0, last: 19 }, "top: no margin above")
  assert.deepEqual(plain(m.windowRange(600, 590, 599, 6, cap)), { first: 584, last: 599 }, "bottom")
  assert.deepEqual(plain(m.windowRange(5, 0, 4, 6, cap)), { first: 0, last: 4 }, "a short note: every line")
  assert.deepEqual(plain(m.windowRange(0, 0, 0, 6, cap)), { first: 0, last: -1 })
  const tight = m.windowRange(600, 100, 120, 6, 25)
  assert.ok(tight.last - tight.first + 1 <= 25 && tight.first <= 100 && tight.last >= 120, "margins give way first")
  const over = m.windowRange(600, 100, 200, 6, 25)
  assert.deepEqual(plain(over), { first: 100, last: 124 }, "never more rows than the pool")
  // Recycling plan.
  let plan = m.windowPlan([], 94, 119, cap)
  assert.equal(plan.slots.length, cap)
  for (let L = 94; L <= 119; L++) assert.equal(plan.slots[L % cap], L)
  assert.equal(plan.slots.filter((x) => x === -1).length, cap - 26)
  let next = m.windowPlan(plan.slots, 95, 120, cap)
  assert.deepEqual(plain(next.changed), [94 % cap, 120 % cap].sort((a, b) => a - b), "scroll one line: one row freed, one reused")
  const full = m.windowPlan([], 10, 10 + cap - 1, cap)
  const fullNext = m.windowPlan(full.slots, 11, 11 + cap, cap)
  assert.deepEqual(plain(fullNext.changed), [10 % cap], "a full pool scrolled one line re-uses exactly one row")
  assert.deepEqual(plain(m.windowPlan(plan.slots, 94, 119, cap).changed), [], "nothing moved: nothing changes")
  // Self-check.
  const lines600 = []; for (let i = 0; i < 600; i++) lines600.push("line " + i)
  const src = plan.slots.map((L) => (L === -1 ? null : lines600[L]))
  assert.ok(m.checkWindow(plan.slots, src, lines600, 94, 119, cap))
  const bad = src.slice(); bad[100 % cap] = "stale"
  assert.ok(!m.checkWindow(plan.slots, bad, lines600, 94, 119, cap), "a row showing old text fails the check")
  const missing = plan.slots.slice(); missing[100 % cap] = -1
  assert.ok(!m.checkWindow(missing, src, lines600, 94, 119, cap), "a line in range with no row fails the check")
  const extra = plan.slots.slice(); const freeRow = extra.indexOf(-1); extra[freeRow] = 5
  assert.ok(!m.checkWindow(extra, src, lines600, 94, 119, cap), "a row outside the range fails the check")
  assert.ok(!m.checkWindow(plan.slots.slice(1), src, lines600, 94, 119, cap), "wrong pool size fails the check")
}

// The style cache keeps one entry per line, and an edit invalidates only the
// lines it touched.
{
  const a = ["l0", "l1", "l2", "l3"]
  const cache = a.map((s) => ({ src: s }))
  let r = m.lineCachePlan(cache, a, ["l0", "l1!", "l2", "l3"], false)
  assert.equal(r.cache.length, 4)
  assert.deepEqual(r.cache.map((e) => e && e.src), ["l0", null, "l2", "l3"], "edit at line 1: only line 1 is re-styled")
  r = m.lineCachePlan(cache, a, ["l0", "l1", "new", "l2", "l3"], false)
  assert.deepEqual(r.cache.map((e) => e && e.src), ["l0", "l1", null, "l2", "l3"], "inserted line: the rest shift, still styled")
  r = m.lineCachePlan(cache, a, ["l0", "l3"], false)
  assert.deepEqual(r.cache.map((e) => e && e.src), ["l0", "l3"])
  r = m.lineCachePlan(cache, a, a, false)
  assert.equal(r.splice, null)
  r = m.lineCachePlan(cache.slice(1), a, a, false)
  assert.deepEqual(r.cache, [null, null, null, null], "a cache out of step is replaced whole")
  r = m.lineCachePlan(cache, a, a, true)
  assert.deepEqual(r.cache, [null, null, null, null], "a rebuild (theme / font) re-styles everything")
}

// The panel's window loop, modelled (Panel.updateWindow / fillWindow): a
// 600-line note with wrapped lines, slot loads, typing at line N, scrolling,
// and a theme rebuild. After every step the rows pass the self-check, each
// shown row holds exactly its line's text, and the styling work stays
// proportional to the view, never to the note.
{
  const lh = 20, view = 276, margin = 6
  const pane = { lines: [""], cache: [null], rows: [], srcs: [], html: [], cap: 0, contentY: 0, styled: 0, writes: 0 }
  const heightOf = (s) => lh * Math.max(1, Math.ceil(s.length / 60))
  function topsOf(lines) { const t = [0]; for (let i = 1; i < lines.length; i++) t.push(t[i - 1] + heightOf(lines[i - 1])); return t }
  function update() {
    const cap = m.windowCapacity(view, lh, margin)
    if (cap !== pane.cap) { pane.cap = cap; pane.rows = Array(cap).fill(-1); pane.srcs = Array(cap).fill(null); pane.html = Array(cap).fill("") }
    const tops = topsOf(pane.lines)
    const topOf = (i) => tops[i]
    const n = pane.lines.length
    const r = m.windowRange(n, m.lineAtY(n, topOf, pane.contentY), m.lineAtY(n, topOf, pane.contentY + view), margin, cap)
    const plan = m.windowPlan(pane.rows, r.first, r.last, cap)
    for (let k = 0; k < cap; k++) {
      const L = plan.slots[k]
      pane.rows[k] = L
      if (L < 0) continue
      let e = pane.cache[L]
      if (!e) { const s = pane.lines[L]; e = pane.cache[L] = { src: s, html: "<p>" + s + "|" + pane.theme + "</p>" }; pane.styled++ }
      if (pane.html[k] !== e.html) { pane.html[k] = e.html; pane.srcs[k] = e.src; pane.writes++ }
    }
    assert.ok(m.checkWindow(pane.rows, pane.srcs, pane.lines, r.first, r.last, cap), "window self-check")
    for (let L = r.first; L <= r.last; L++) {
      const k = L % cap
      assert.equal(pane.html[k], "<p>" + pane.lines[L] + "|" + pane.theme + "</p>", "row shows line " + L + " exactly")
    }
    const visFirst = m.lineAtY(n, topOf, pane.contentY), visLast = m.lineAtY(n, topOf, pane.contentY + view)
    assert.ok(r.first <= visFirst && r.last >= visLast, "every visible line has a row")
    return r
  }
  function setText(text, rebuild) {
    const lines = text.split("\n")
    pane.cache = m.lineCachePlan(pane.cache, pane.lines, lines, rebuild).cache
    pane.lines = lines
    assert.equal(pane.cache.length, lines.length, "one cache entry per line")
    return update()
  }
  pane.theme = "a"
  const big = []; for (let i = 0; i < 600; i++) big.push(i % 11 === 0 ? "a long wrapped line ".repeat(6) + i : "line " + i)
  let text = big.join("\n")
  pane.styled = 0
  setText(text, false)                       // slot load
  setText(text, true)                        // its slot color
  const cap = pane.cap
  assert.ok(pane.styled <= 2 * cap, "a slot switch styles at most the window twice, not 600 lines: " + pane.styled)
  // Typing at line 5 (in view): exactly one line re-styled per key.
  for (let k = 0; k < 20; k++) {
    const ls = text.split("\n"); ls[5] += "x"; text = ls.join("\n")
    pane.styled = 0; pane.writes = 0
    setText(text, false)
    assert.equal(pane.styled, 1, "a keystroke re-styles one line")
    assert.equal(pane.writes, 1, "…and rewrites one row")
  }
  // Enter in the middle of the view: one new line, the rows below shift
  // (re-used, only re-placed), still one styled line.
  { const ls = text.split("\n"); ls.splice(6, 0, ""); text = ls.join("\n") }
  pane.styled = 0
  setText(text, false)
  assert.ok(pane.styled <= 2, "a new line styles itself (+ the line entering the margin): " + pane.styled)
  // Scrolling through the whole note: each step only styles lines entering the window.
  let total = 0
  for (pane.contentY = 0; pane.contentY < 20000; pane.contentY += 37) { pane.styled = 0; update(); total += pane.styled; assert.ok(pane.styled <= 4) }
  // Editing far below the view touches nothing visible.
  pane.contentY = 0; update()
  { const ls = text.split("\n"); ls[500] += "!"; text = ls.join("\n") }
  pane.styled = 0; pane.writes = 0
  setText(text, false)
  assert.equal(pane.styled, 0, "an edit outside the window styles nothing now")
  assert.equal(pane.writes, 0)
  // Theme change: the window (only) is re-styled.
  pane.theme = "b"; pane.styled = 0
  setText(text, true)
  assert.ok(pane.styled > 0 && pane.styled <= cap, "a theme change re-styles the window only: " + pane.styled)
  // Random walk: edits, deletions, scrolls, rebuilds, shrinking to one line.
  const rnd = prng(42)
  for (let step = 0; step < 400; step++) {
    const ls = text.split("\n")
    const op = rnd(6)
    if (op === 0) ls.splice(rnd(ls.length + 1), 0, "ins " + step)
    else if (op === 1 && ls.length > 1) ls.splice(rnd(ls.length), 1 + rnd(5))
    else if (op === 2) ls[rnd(ls.length)] += "y"
    else if (op === 3) pane.contentY = rnd(30000)
    else if (op === 4 && rnd(10) === 0) ls.length = 1
    text = ls.join("\n")
    setText(text, rnd(8) === 0)
  }
}

// Each line's own block shows exactly that line's characters (an empty line
// keeps a space for its height), and escapes markup.
for (const s of samples.join("\n").split("\n")) {
  const out = visible(m.styleLineHtml(s, theme))
  assert.equal(out, s === "" ? " " : s, "line block keeps every character: " + JSON.stringify(s))
}
assert.ok(!/<img/i.test(m.styleLineHtml(hostile, theme)), "a line block escapes tags too")
assert.ok(m.styleLineHtml("- [x] done", theme).indexOf("line-through") !== -1)
assert.ok(m.isDividerLine("---") && m.DividerRule.length === 240 && /^─+$/.test(m.DividerRule))

// Performance budget for a 500+ line / 30 KB note: one keystroke's work
// (split, diff, re-style the changed line, tab previews, emptiness) stays far
// under a frame. Counting the whole note is debounced in the panel, but it's
// still checked to stay cheap.
const bigLines = []
for (let i = 0; i < 600; i++) {
  bigLines.push(i % 25 === 0 ? "## Section " + i
    : i % 7 === 0 ? "- [ ] task **number** " + i + " with `code`"
    : i % 13 === 0 ? "---"
    : "plain line " + i + " with some words in it, and a few more of them ok")
}
const big = bigLines.join("\n")
assert.ok(big.length > 30000 && bigLines.length > 500, "fixture is a big note: " + big.length + " chars")
let prev = big.split("\n")
const t0 = process.hrtime.bigint()
const rounds = 200
let text = big
for (let k = 0; k < rounds; k++) {
  const pos = 15000 + k
  text = text.slice(0, pos) + "x" + text.slice(pos)
  const lines = text.split("\n")
  const d = m.lineDiff(prev, lines)
  assert.ok(d && d.insert.length === 1 && d.removeCount === 1, "one line changed per keystroke")
  m.styleLineHtml(d.insert[0], theme)
  m.previewLine(text, 50)
  m.isEmptyNote(text)
  prev = lines
}
const perKey = Number(process.hrtime.bigint() - t0) / 1e6 / rounds
assert.ok(perKey < 4, "keystroke work on a 30 KB note: " + perKey.toFixed(3) + " ms")

// 0.5.1: the panel's windowed per-key path (Panel.restyle + updateWindow's
// JS side) and a slot switch's styling, on the same note. The pool is the
// size a 276 px page needs.
{
  const winCap = m.windowCapacity(276, 20, 6)
  let wtext = big, wlines = big.split("\n"), wcache = wlines.map(() => null)
  let rowsNow = []
  const tw = process.hrtime.bigint()
  for (let k = 0; k < rounds; k++) {
    const pos = 15000 + k
    wtext = wtext.slice(0, pos) + "x" + wtext.slice(pos)
    const lines = wtext.split("\n")
    wcache = m.lineCachePlan(wcache, wlines, lines, false).cache
    wlines = lines
    const starts = m.lineStarts(lines)
    const caretLine = m.lineIndexAt(starts, pos)
    const r = m.windowRange(lines.length, caretLine - 5, caretLine + 8, 6, winCap)
    const plan = m.windowPlan(rowsNow, r.first, r.last, winCap)
    rowsNow = plan.slots
    for (const L of plan.slots) if (L >= 0 && !wcache[L]) wcache[L] = { html: m.styleLineHtml(lines[L], theme) }
    m.previewLine(wtext, 50)
  }
  const perKeyWin = Number(process.hrtime.bigint() - tw) / 1e6 / rounds
  assert.ok(perKeyWin < 4, "windowed keystroke work on a 30 KB note: " + perKeyWin.toFixed(3) + " ms")
  const ts = process.hrtime.bigint()
  for (let k = 0; k < 20; k++) {
    const lines = big.split("\n")
    const c = m.lineCachePlan([], [], lines, true).cache
    for (let L = 0; L < winCap; L++) c[L] = { html: m.styleLineHtml(lines[L], theme) }
  }
  const switchMs = Number(process.hrtime.bigint() - ts) / 1e6 / 20
  assert.ok(switchMs < 15, "a slot switch styles only the window: " + switchMs.toFixed(2) + " ms")
}
const t1 = process.hrtime.bigint()
const bigCount = m.countText(big)
const countMs = Number(process.hrtime.bigint() - t1) / 1e6
assert.equal(bigCount.lines, 600)
assert.ok(countMs < 60, "full count of a 30 KB note: " + countMs.toFixed(2) + " ms")

assert.equal(m.isEmptyNote("   \n\t "), true)
assert.equal(m.isEmptyNote(" x "), false)
assert.equal(m.isEmptyNote(undefined), true)

// ---- Header labels.
assert.equal(m.slotFileName(4), "4.md")
assert.equal(m.slotFileName("x"), "1.md")
assert.equal(m.slotFileName(12), "9.md")
assert.equal(m.slotPosition(4, 9), "[4/9]")
assert.equal(m.slotPosition(1, 3), "[1/5]", "count is clamped like the setting")
assert.ok(typeof catalog["slot.tooltipFilled"] === "string" && catalog["slot.tooltipFilled"].indexOf("%3") !== -1)

// ---- Design guards on the QML itself (D1, D3, D5, D6, H3, H4).
const panelSrc = fs.readFileSync(path.join(__dirname, "..", "Panel.qml"), "utf8")
const serviceSrc = fs.readFileSync(path.join(__dirname, "..", "Service.qml"), "utf8")
assert.ok(!/#[0-9a-fA-F]{6}\b/.test(panelSrc), "no hard-coded hex colors in the panel: theme tokens only")
assert.ok(!/radius:\s*(?!0\b)[0-9]/.test(panelSrc), "every corner in the panel is square")
assert.ok(!/radius:\s*Style\.cornerRadius/.test(panelSrc), "no rounded shell radius either")
for (const m2 of panelSrc.matchAll(/duration:\s*([^\s;}]+)/g)) {
  assert.ok(/^root\.(fastMs|slideMs)$/.test(m2[1]), "animation durations go through Style.duration: " + m2[1])
}
assert.ok(/Style\.duration\(140\)/.test(panelSrc) && /Style\.duration\(170\)/.test(panelSrc))
assert.ok(!/Easing\.(OutBack|OutElastic|OutBounce|InOut|In[A-Z])/.test(panelSrc), "nothing bouncy, no ease-in")
assert.ok(/Color\.menu\.selectedBackground/.test(panelSrc) && /Color\.menu\.selectedText/.test(panelSrc), "popups use the theme's menu colors")
assert.ok(/function slots\(value: string\): string/.test(serviceSrc), "IPC slots exists")
assert.ok(/function toggle\(\): string/.test(serviceSrc), "IPC toggle exists")
for (const ipc of ["open", "close", "dot", "get"]) assert.ok(new RegExp("function " + ipc + "\\(").test(serviceSrc), "IPC kept: " + ipc)
assert.ok(!/shell\.json/.test(serviceSrc.slice(serviceSrc.indexOf("function slots"), serviceSrc.indexOf("function slots") + 600).replace(/\/\/.*$/gm, "")),
  "slots never touches shell.json")
assert.ok(/Qt\.Key_Y/.test(panelSrc) && /editor\.redo\(\)/.test(panelSrc) && /editor\.undo\(\)/.test(panelSrc), "undo/redo keys")
assert.ok(!/editor\.text\s*=\s*fresh\s*\n\s*editor\.cursorPosition = Math\.min\(keep/.test(panelSrc), "outside changes no longer reset the editor wholesale")
assert.ok(/notesService\.flushNotes\(\)/.test(panelSrc.slice(panelSrc.indexOf("function loadSlot"), panelSrc.indexOf("function selectDot"))),
  "switching slots flushes the pending save first")

// ---- Data paths and privacy (Service.qml). 0.6.3: the notes and state
// folders must be verified private (anchored walk from /, created 700 only
// when absent, never repaired), and notes and state.json are read, polled,
// written and opened only through storage.pl: no FileView ever opens them.
// (Setup itself runs for real in tests/safe-storage.test.js, case k.)
assert.ok(/readonly property string notesDir: home \+ "\/Documents\/Omaslots"/.test(serviceSrc), "notes dir path")
assert.ok(/readonly property string stateDir: stateHome \+ "\/omarchy\/omaslots"/.test(serviceSrc), "state dir path")
assert.ok(/command: NotesModel\.setupCommand\(root\.helperPath, \[root\.notesDir, root\.stateDir\]\)/.test(serviceSrc),
  "both folders go through storage.pl setup")
assert.ok(/helperPath: NotesModel\.fileUrlToPath\(String\(Qt\.resolvedUrl\("storage\.pl"\)\)\)/.test(serviceSrc),
  "the helper is the plugin's own storage.pl")
assert.ok(fs.existsSync(path.join(__dirname, "..", "storage.pl")), "storage.pl ships in the plugin root")
assert.ok(!/makePrivate|privateFileCommand|chmod/.test(serviceSrc), "nothing is chmodded by path")
assert.ok(!/onSaved:|setText\(|atomicWrites/.test(serviceSrc), "no FileView writes anything")
assert.ok(!/dirsChecked \?/.test(serviceSrc), "dirsChecked alone never enables a file path")
{
  const views = serviceSrc.match(/\bFileView \{[\s\S]*?\n  \}/g) || []
  assert.equal(views.length, 1, "one FileView left: the theme colors")
  assert.ok(/path: root\.themeColorsPath/.test(views[0]) && !/watchChanges: true/.test(views[0]), "and it is the theme file, unwatched")
}
assert.ok(!/slotPaths|stateReadPath|onFileChanged|"stat", "-c"/.test(serviceSrc), "no path-based reads, watchers or stat -c left")
assert.ok(/NotesModel\.readCommand\(helperPath, notesDir, names\)/.test(serviceSrc), "notes are read by storage.pl read")
assert.ok(/NotesModel\.statCommand\(root\.helperPath, root\.notesDir/.test(serviceSrc), "changes are polled by storage.pl stat")
assert.ok(/NotesModel\.readCommand\(root\.helperPath, root\.stateDir, \["state\.json"\]\)/.test(serviceSrc), "state is read by storage.pl read")
assert.ok(/interval: root\.panelOpen \? 1500 : 5000/.test(serviceSrc), "poll: 1.5 s open, 5 s closed")
assert.ok(/onOpenedChanged: .*notesService\.panelOpen = opened/.test(panelSrc), "the panel tells the service when it is open")
assert.ok(/notesService\.editorCommand\(editorSlot\)/.test(panelSrc), "Open in editor goes through storage.pl open")
assert.ok(/readonly property bool ready: dirsReady &&/.test(serviceSrc))
{
  // Slot switching stays memory-only: selectDot reads nothing from disk.
  const sel = serviceSrc.slice(serviceSrc.indexOf("function selectDot"), serviceSrc.indexOf("function flushNotes"))
  assert.ok(sel.length > 0 && !/runRead|requestReload|readCommand/.test(sel), "selectDot reads nothing from disk")
}

console.log("notes-model: all assertions passed")
