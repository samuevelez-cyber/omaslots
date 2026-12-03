import QtQuick
import Quickshell
import Quickshell.Io
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "NotesModel.js" as NotesModel

// The Omaslots flyout: a small tiled "terminal" in Omarchy's own
// colors. A workspace-style tab strip of slot numbers on top, a square
// editor pane edged in the slot's theme color, and a Waybar-style status
// line at the bottom. See README "Design" for the why of each choice.
Panel {
  id: root
  moduleName: "s.omaslots"
  manageIpc: false

  property var anchorItem: null
  property var hostWidget: null
  property var notesService: null
  readonly property var barIdentity: hostWidget || root

  readonly property bool ready: !!notesService && notesService.ready
  // The selected slot (0-based). The editor may briefly hold another slot's
  // text; see editorSlot.
  readonly property int dot: notesService ? notesService.currentDot : 0
  readonly property int slotCount: notesService ? notesService.slotCount : NotesModel.DefaultSlots
  readonly property color dotColor: notesService ? notesService.currentColor : Color.accent

  // The slot whose text is in the editor (-1 before the first load). Typing
  // is saved to this slot and only this slot. Whenever it differs from `dot`,
  // syncEditor() loads the selected slot (NotesModel.editorLoad).
  property int editorSlot: -1
  // 0.6.2: a slot whose folder or file isn't private/safe is never written,
  // so its editor is read-only. (A pre-0.6.2 service has no isSlotSafe.)
  readonly property bool slotSafe: !notesService || typeof notesService.isSlotSafe !== "function"
    || notesService.isSlotSafe(dot)
  readonly property bool editable: ready && slotSafe && editorSlot === dot && editorSlot >= 0
  // One line naming the folder or file that isn't private ("" when fine).
  readonly property string storageWarning: notesService && typeof notesService.storageProblem === "string"
    && notesService.storageProblem !== "" ? strings.t("storage.unsafe").arg(notesService.storageProblem) : ""
  readonly property bool storageBlocked: storageWarning !== "" && (!ready || !slotSafe)

  Commons.Translations { id: strings; directory: Qt.resolvedUrl("i18n") }

  // ---- Colors. Every one is a live theme token: colors.toml through the
  // service (slot colors and surfaces) or the shell's Color singleton
  // (popups, menu, tooltip). A theme switch repaints everything; the hex
  // values in NotesModel only fill in for a token a theme leaves out.
  readonly property var pal: notesService ? notesService.themePalette : NotesModel.DefaultPalette
  readonly property color panelBackground: Color.popups.background
  readonly property color foreground: Color.popups.text
  readonly property color dim: pal.dimForeground
  readonly property color bright: pal.brightForeground
  readonly property color accent: Color.accent
  readonly property color success: pal.success
  // The storage warning: the theme's red (slot 1's color).
  readonly property color warn: notesService ? notesService.dotColors[0] : Color.accent
  // The status line strip and hovered cells.
  readonly property color strip: pal.lighterBackground
  // Text drawn on a slot-color fill (the active tab, the slot module).
  readonly property color onColor: pal.background
  readonly property color menuBackground: Color.menu.background
  readonly property color menuText: Color.menu.text
  readonly property color menuBorder: Color.menu.border
  readonly property color menuSelectedBackground: Color.menu.selectedBackground
  readonly property color menuSelectedText: Color.menu.selectedText

  // ---- Motion: short, flat, Omarchy's own clock (0 with animations off).
  readonly property int fastMs: Style.duration(140)
  readonly property int slideMs: Style.duration(170)

  // ---- Type. The chrome is the shell's monospace alias (JetBrainsMono by
  // default, follows `omarchy font set`); icons need the Nerd Font itself.
  readonly property string fontFamily: Style.font.family
  readonly property string glyphFamily: NotesModel.FontFamilies.mono
  readonly property int editorFontSize: Style.font.subtitle
  readonly property int smallFontSize: Style.font.caption
  readonly property int stroke: Math.max(1, Style.space(2))
  readonly property int hairline: Style.spacing.hairline

  // ---- Fonts. Each slot is "mono" (default) or "sans", toggled with the
  // status line's font module and saved in state.json by the service. A
  // service from before 0.4.0 (still running until the shell restarts) has
  // no setFont: the choice then lives here until the restart.
  readonly property bool serviceHasFonts: !!notesService && typeof notesService.setFont === "function"
  property var localFonts: NotesModel.defaultFonts()
  readonly property int fontSlot: editorSlot >= 0 ? editorSlot : dot
  readonly property string editorFontMode: serviceHasFonts
    ? NotesModel.fontMode(notesService.slotFonts[fontSlot])
    : NotesModel.fontMode(localFonts[fontSlot])
  // The styled copy, the placeholder and the editor all use this one family,
  // so the caret lines up with what you see.
  readonly property string editorFamily: NotesModel.fontFamily(editorFontMode)

  // The status line's one-line message after a paste, copy, save or clear.
  // The text is built in a binding from the kind, so a language switch
  // re-renders it.
  property string flashKind: ""      // "", "pasted", "copied", "copiedPlain", "copiedMarkdown", "saved", "saveFailed", "cleared"
  property int flashNumber: 0
  property color flashColor: dotColor
  // The slot a paste just landed in: its tab is marked while the flash shows.
  property int flashSlot: -1
  readonly property string flashText: flashKind === "pasted"
    ? strings.t("footer.pastedTo").arg(Commons.I18n.formatNumber(flashNumber))
    : flashKind === "copied" ? strings.t("footer.copied")
    : flashKind === "copiedPlain" ? strings.t("footer.copiedPlain")
    : flashKind === "copiedMarkdown" ? strings.t("footer.copiedMarkdown")
    : flashKind === "saved" ? strings.t("footer.saved")
    : flashKind === "saveFailed" ? strings.t("footer.saveFailed")
    : flashKind === "cleared" ? strings.t("footer.cleared")
    : ""
  // What the flash showed last, kept through its fade-out.
  property string shownFlashText: ""
  onFlashTextChanged: if (flashText !== "") shownFlashText = flashText

  // ---- Counter: the whole note, or the selection while there is one.
  // Counted right away for short notes; a long one is counted a moment after
  // typing pauses, so a keystroke never waits for a 30 KB count.
  readonly property bool hasSelection: editor.selectionEnd > editor.selectionStart
  property var counts: ({ lines: 0, words: 0, chars: 0, selection: false })
  // Compact, terminal style: "7 ln  20 wd  117 ch" / "sel 2 ln  5 wd  35 ch".
  readonly property string countsText: NotesModel.formatCounts(
    strings.t(counts.selection ? "footer.selection" : "footer.counts"), counts,
    function(n) { return Commons.I18n.formatNumber(n) })
  readonly property int quickCountLimit: 8000

  function recount() {
    countTimer.stop()
    var sel = editor.selectionEnd > editor.selectionStart
    var c = NotesModel.countText(sel ? editor.text.slice(editor.selectionStart, editor.selectionEnd) : editor.text)
    counts = { lines: c.lines, words: c.words, chars: c.chars, selection: sel }
  }

  function scheduleCount() {
    if (editor.length <= quickCountLimit) recount()
    else countTimer.restart()
  }

  // Where the caret was in each slot, so switching back lands where you left off.
  property var cursorByDot: [0, 0, 0, 0, 0, 0, 0, 0, 0]
  // True while the editor's text is being replaced from the service, so that
  // change isn't written back as if it were typed.
  property bool syncingEditor: false

  // Texts this editor held long enough to have been saved (each lived at
  // least recentHoldMs), newest last. If the service hands one of those back
  // as an "outside" change, it's our own save echoing late, never applied.
  // (Belt and braces: a 0.5.0 service already filters echoes itself; this
  // also covers an older service still running until the shell restarts.)
  property var recentTexts: []
  property string lastTypedText: ""
  property real lastTypedAt: 0
  readonly property int recentHoldMs: 300

  readonly property var markdownTheme: ({
    text: String(foreground),
    dim: String(dim),
    heading: String(bright),
    headingMarker: String(dotColor),
    marker: String(dotColor),
    done: String(success),
    code: String(accent),
    link: String(accent),
    strong: String(bright),
    proportional: editorFontMode === "sans"
  })

  // ---- The styled copy, windowed (0.5.1). Only the lines in view plus a
  // margin have a row; a fixed pool of rows is recycled (line L is drawn by
  // row L % capacity), each row placed at the editor's own y for its line.
  // A keystroke re-styles only the line it touched, and a 600-line note
  // switches and types as fast as a short one. See NotesModel "windowed
  // styling" for the math (covered by tests/notes-model.test.js).
  //
  // Plain JS state, mutated in place on purpose (nothing binds to it, so a
  // keystroke never re-evaluates a binding per line):
  //   styledLines   editor.text's lines, as of the last text change
  //   styledStarts  where each line starts (NotesModel.lineStarts)
  //   lineCache     per line: { src, html, divider } or null (style when in view);
  //                 always exactly one entry per line (lineCachePlan)
  //   rowLines / rowSources / rowHtml / rowY / rowShown: what each pooled
  //                 row in windowModel shows, so only changes are written
  property var styledLines: [""]
  property var styledStarts: [0]
  property int styledLength: 0
  property var lineCache: [null]
  readonly property int windowMargin: 6
  property int windowCapacity: 0
  property var rowLines: []
  property var rowSources: []
  property var rowHtml: []
  property var rowY: []
  property var rowShown: []
  ListModel { id: windowModel }

  function styledEntry(line) {
    var e = lineCache[line]
    if (!e) {
      var src = styledLines[line]
      e = { src: src, html: NotesModel.styleLineHtml(src, markdownTheme), divider: NotesModel.isDividerLine(src) }
      lineCache[line] = e
    }
    return e
  }

  // Every text change lands here (typing, undo, paste, slot load, outside
  // change). `text` is editor.text, read once by the caller.
  function restyle(text, rebuild) {
    var lines = text.split("\n")
    var plan = NotesModel.lineCachePlan(lineCache, styledLines, lines, !!rebuild)
    lineCache = plan.cache
    if (lineCache.length !== lines.length) {
      console.warn("omaslots: line cache out of step (" + lineCache.length + " vs " + lines.length + "), rebuilding")
      lineCache = NotesModel.lineCachePlan([], [], lines, true).cache
    }
    styledLines = lines
    styledStarts = NotesModel.lineStarts(lines)
    styledLength = text.length
    updateWindow()
  }

  function restyleAll() {
    restyle(editor.text, true)
    // A font change re-lays the editor out after this binding ran: place
    // the rows again once it has.
    Qt.callLater(updateWindow)
  }

  // Theme, slot color or font changed: every line's colors change.
  onMarkdownThemeChanged: restyleAll()

  function resetPool(capacity) {
    var rows = []
    rowLines = []; rowSources = []; rowHtml = []; rowY = []; rowShown = []
    for (var k = 0; k < capacity; k++) {
      rows.push({ line: -1, html: "", divider: false, rowY: 0, shown: false })
      rowLines.push(-1); rowSources.push(null); rowHtml.push(""); rowY.push(0); rowShown.push(false)
    }
    windowModel.clear()
    windowModel.append(rows)
    windowCapacity = capacity
  }

  function lineTop(line) {
    return editor.positionToRectangle(Math.min(styledStarts[line], editor.length)).y
  }

  // Bring the pooled rows in line with the view: which lines are in it
  // (binary search on the editor's own line positions), which row draws
  // each, and only the rows whose line, style or y changed are written.
  function updateWindow() {
    var cap = NotesModel.windowCapacity(flick.height, editorMetrics.height, windowMargin)
    if (cap !== windowCapacity || windowModel.count !== cap) resetPool(cap)
    // Mid-change (the editor's text is newer than the lines): restyle()
    // follows right after and calls this again.
    if (styledLength !== editor.length) return
    var n = styledLines.length
    var top = flick.contentY - editor.y
    var topOf = function(i) { return root.lineTop(i) }
    var fv = NotesModel.lineAtY(n, topOf, top)
    var lv = NotesModel.lineAtY(n, topOf, top + flick.height)
    var range = NotesModel.windowRange(n, fv, lv, windowMargin, cap)
    if (!fillWindow(range, cap)) {
      console.warn("omaslots: styled window out of step, rebuilding")
      resetPool(cap)
      fillWindow(range, cap)
    }
  }

  function fillWindow(range, cap) {
    var plan = NotesModel.windowPlan(rowLines, range.first, range.last, cap)
    for (var k = 0; k < cap; k++) {
      var line = plan.slots[k]
      if (line < 0) {
        if (rowShown[k]) { windowModel.setProperty(k, "shown", false); rowShown[k] = false }
        // Its content stays (rowHtml / rowSources): shown again with the
        // same text, it needs no re-styling.
        rowLines[k] = -1
        continue
      }
      var e = styledEntry(line)
      if (rowLines[k] !== line) { windowModel.setProperty(k, "line", line); rowLines[k] = line }
      if (rowHtml[k] !== e.html) {
        windowModel.setProperty(k, "divider", e.divider)
        windowModel.setProperty(k, "html", e.html)
        rowHtml[k] = e.html
        rowSources[k] = e.src
      }
      var y = lineTop(line)
      if (rowY[k] !== y) { windowModel.setProperty(k, "rowY", y); rowY[k] = y }
      if (!rowShown[k]) { windowModel.setProperty(k, "shown", true); rowShown[k] = true }
    }
    return windowModel.count === cap
      && NotesModel.checkWindow(rowLines, rowSources, styledLines, range.first, range.last, cap)
  }

  // ---- Popups (symbols, share): drawn inside the panel, one at a time.
  property string popupKind: ""      // "", "symbols", "share"
  property int pickerIndex: 0
  property int shareIndex: 0
  // True while the pointer (not a key) moves the picker's selection: the
  // hovered cell is already in view, so the picker mustn't scroll under it.
  property bool pickerHovering: false
  // The editor's selection when a popup opened: focus moving to the popup
  // clears it, and an inserted symbol replaces it.
  property int savedSelStart: 0
  property int savedSelEnd: 0
  readonly property var symbolFlat: NotesModel.flatSymbols()
  readonly property var sectionOffsets: {
    var out = []
    var at = 0
    for (var s = 0; s < NotesModel.SymbolSections.length; s++) {
      out.push(at)
      at += NotesModel.SymbolSections[s].items.length
    }
    return out
  }
  readonly property var shareActions: NotesModel.ShareActions

  readonly property string downloadsDir: {
    var home = Quickshell.env("HOME") || ""
    return home !== "" ? home + "/Downloads" : ""
  }
  // { text, base, names, tried } while a save to Downloads is in flight.
  property var pendingSave: null
  property var pendingEditorCommand: null

  function open() {
    clearFlash()
    popupKind = ""
    if (notesService) notesService.refreshAges()
    syncEditor()
    controller.show()
  }

  function close() {
    popupKind = ""
    if (notesService) notesService.flushNotes()
    controller.hide()
  }

  function toggle() {
    if (opened) close()
    else open()
  }

  // The service checks for outside changes more often while the panel is open.
  onOpenedChanged: if (notesService && typeof notesService.panelOpen === "boolean") notesService.panelOpen = opened

  function switchPanel(direction) {
    if (bar && typeof bar.switchPanelFrom === "function")
      return bar.switchPanelFrom(barIdentity, direction)
    return false
  }

  // ---- slots

  // Make the editor show the selected slot. Safe to call any time: it does
  // nothing when the editor already holds that slot.
  function syncEditor() {
    if (!notesService) return
    var plan = NotesModel.editorLoad(editorSlot, dot, notesService.notes, ready)
    if (plan) loadSlot(plan.slot, plan.text)
  }

  function loadSlot(slot, text) {
    if (editorSlot >= 0) {
      var remembered = cursorByDot.slice()
      remembered[editorSlot] = editor.cursorPosition
      cursorByDot = remembered
      // Whatever was typed in the old slot goes to disk before its text
      // leaves the editor, however the switch was triggered.
      if (editorSlot !== slot && notesService) notesService.flushNotes()
    }
    syncingEditor = true
    editorSlot = slot
    editor.text = text
    editor.cursorPosition = Math.min(cursorByDot[slot] || 0, editor.length)
    syncingEditor = false
    recentTexts = []
    lastTypedText = editor.text
    // A slot load isn't typing: an outside change may apply right away.
    lastTypedAt = 0
    // Short notes are counted now; a long one a moment later, so the
    // switch itself never waits for a 30 KB count.
    scheduleCount()
    flick.contentY = 0
    Qt.callLater(ensureCaretVisible)
  }

  function selectDot(index) {
    if (!notesService) return
    var i = NotesModel.clampDot(index, slotCount)
    clearFlash()
    popupKind = ""
    if (i !== dot) {
      notesService.flushNotes()
      notesService.selectDot(i)
    }
    // onDotChanged normally does this already; calling it again is free.
    syncEditor()
  }

  function stepDot(delta) {
    var n = slotCount
    selectDot(((dot + delta) % n + n) % n)
  }

  // IPC `dot N`, Ctrl+N, a click, a paste, the saved state arriving, or the
  // slot count dropping below the selected slot: all land here.
  onDotChanged: syncEditor()
  onReadyChanged: syncEditor()
  onNotesServiceChanged: syncEditor()

  // ---- editing

  // Edits go through the editor itself so Ctrl+Z can undo them.
  function applyEdit(edit) {
    if (!edit) return false
    if (edit.end > edit.start) editor.remove(edit.start, edit.end)
    if (edit.text !== "") editor.insert(edit.start, edit.text)
    editor.cursorPosition = edit.cursor !== undefined ? edit.cursor : edit.start + edit.text.length
    return true
  }

  // A change made outside the editor (another app saved the file): applied
  // as the smallest replacement, so the caret stays where it was and Ctrl+Z
  // can take it back. Setting editor.text instead would wipe undo/redo.
  //
  // 0.5.1 (B1): the patch, the caret and the selection are all worked out
  // from the editor as it is at this moment (never a snapshot from before),
  // the caret only moves the way the text under it moved
  // (NotesModel.mapPosition), and the texts this editor held stay
  // remembered, so a late echo of one of them is still recognized.
  function applyOutside(fresh) {
    var before = editor.text
    var p = NotesModel.textPatch(before, fresh)
    if (!p) return
    var hadSelection = editor.selectionEnd > editor.selectionStart
    var backward = hadSelection && editor.cursorPosition === editor.selectionStart
    var selStart = hadSelection ? NotesModel.mapPosition(editor.selectionStart, p) : -1
    var caret = NotesModel.mapPosition(editor.cursorPosition, p)
    var selEnd = hadSelection ? NotesModel.mapPosition(editor.selectionEnd, p) : -1
    recentTexts = NotesModel.rememberWrite(recentTexts, before, Date.now())
    syncingEditor = true
    if (p.end > p.start) editor.remove(p.start, p.end)
    if (p.text !== "") editor.insert(p.start, p.text)
    if (editor.text !== fresh) editor.text = fresh
    syncingEditor = false
    var a = Math.min(selStart, editor.length)
    var z = Math.min(selEnd, editor.length)
    // select(from, to) leaves the caret at `to`: a backward selection stays backward.
    if (hadSelection && z > a) {
      if (backward) editor.select(z, a)
      else editor.select(a, z)
    } else {
      editor.cursorPosition = Math.min(caret, editor.length)
    }
    lastTypedText = editor.text
  }

  // Every keystroke, undo, paste or transform ends up here. Nothing in here
  // (or anything it triggers) moves the caret or changes the text: a
  // keystroke is never followed by a programmatic edit.
  function editorTextChanged() {
    var text = editor.text
    restyle(text, false)
    scheduleCount()
    if (syncingEditor || !notesService || !ready || editorSlot < 0) return
    var now = Date.now()
    if (lastTypedText !== text && now - lastTypedAt >= recentHoldMs)
      recentTexts = NotesModel.rememberWrite(recentTexts, lastTypedText, now)
    lastTypedText = text
    lastTypedAt = now
    // Always the editor's own slot, never whatever is selected now.
    notesService.setNote(editorSlot, text)
    if (flashKind === "cleared" && text.length > 0) clearFlash()
  }

  // Is `text` something this editor wrote or held (the service's write
  // history when it has one, plus the panel's own memory)?
  function isOwnText(text) {
    if (NotesModel.isOwnWrite(recentTexts, text, Date.now())) return true
    return !!notesService && typeof notesService.isOwnWrite === "function"
      && notesService.isOwnWrite(editorSlot, text)
  }

  function insertAtCaret(text) {
    if (editor.selectedText !== "") editor.remove(editor.selectionStart, editor.selectionEnd)
    editor.insert(editor.cursorPosition, text)
  }

  function toggleCheckboxAt(pos) {
    var keep = editor.cursorPosition
    if (applyEdit(NotesModel.toggleCheckboxEdit(editor.text, pos))) editor.cursorPosition = keep
  }

  // True when `pos` (an editor position) falls on a checkbox's "[ ]".
  // Uses the already-split lines (always editor.text's, see restyle), so the
  // hover cursor doesn't copy a 30 KB note on every keystroke.
  function checkboxAt(pos) {
    if (styledLength !== editor.length) return false
    var line = NotesModel.lineIndexAt(styledStarts, pos)
    var start = styledStarts[line]
    var range = NotesModel.checkboxRange(styledLines[line] || "")
    return !!range && pos >= start + range.start && pos <= start + range.end
  }

  function copyAll() {
    if (editor.text === "") return
    Quickshell.clipboardText = editor.text
    flash("copied", 0, dotColor, 600, -1)
  }

  function clearAll() {
    if (editor.text === "" || editorSlot !== dot) return
    // Removed through the editor, so Ctrl+Z brings it straight back.
    editor.remove(0, editor.length)
    flash("cleared", 0, dotColor, 2500, -1)
    editor.forceActiveFocus()
  }

  // Ctrl+Shift+V: the clipboard goes into the first empty slot, or, with every
  // slot full, in at the caret of this one. Never over a note.
  function pasteToSlot() {
    if (!notesService || !ready) return
    var clip = NotesModel.sanitizeNote(Quickshell.clipboardText)
    var plan = NotesModel.pastePlan(notesService.notes, slotCount, clip, dot)
    if (plan.action === "none") return
    if (plan.action === "fill") {
      selectDot(plan.slot)
      // Never paste into a slot the editor isn't showing.
      if (editorSlot !== plan.slot) return
      // An "empty" slot may still hold blank lines; the paste takes its place.
      if (editor.length > 0) editor.remove(0, editor.length)
      editor.insert(0, clip)
      editor.cursorPosition = editor.length
    } else {
      if (editorSlot !== plan.slot) return
      var room = NotesModel.MaxNoteLength - (editor.length - editor.selectedText.length)
      if (room <= 0) return
      insertAtCaret(clip.length > room ? clip.slice(0, room) : clip)
    }
    editor.forceActiveFocus()
    flash("pasted", plan.slot + 1, slotColor(plan.slot), 600, plan.slot)
  }

  function slotColor(index) {
    return notesService ? notesService.dotColors[index] : Color.accent
  }

  function flash(kind, number, color, duration, slot) {
    flashKind = kind
    flashNumber = number
    flashColor = color
    flashSlot = slot
    flashTimer.interval = duration
    flashTimer.restart()
  }

  function clearFlash() {
    flashTimer.stop()
    flashKind = ""
    flashSlot = -1
  }

  function ensureCaretVisible() {
    var r = editor.cursorRectangle
    var top = r.y + editor.y
    var bottom = top + r.height
    if (top < flick.contentY) flick.contentY = Math.max(0, top - Style.space(4))
    else if (bottom > flick.contentY + flick.height)
      flick.contentY = bottom - flick.height + Style.space(4)
  }

  // PageUp / PageDown: scroll one page and take the caret with it, keeping
  // its column. Shift extends the selection.
  function pageMove(direction, extend) {
    var r = editor.cursorRectangle
    var step = NotesModel.pageStep(flick.height, r.height)
    var maxY = Math.max(0, flick.contentHeight - flick.height)
    flick.contentY = Math.max(0, Math.min(maxY, flick.contentY + (direction < 0 ? -step : step)))
    var target = NotesModel.pageTarget(r.y, r.height, step, direction, editor.height)
    var pos = target.edge === "start" ? 0
      : target.edge === "end" ? editor.length
      : editor.positionAt(r.x, target.y)
    if (extend) editor.moveCursorSelection(pos, TextEdit.SelectCharacters)
    else editor.cursorPosition = pos
    ensureCaretVisible()
  }

  // A press on the page outside the text (its padding, or below the last
  // line): focus the editor and put the caret where it belongs. Below the
  // text goes to the end of the note; beside a line, to that line's end
  // (or start, from the left padding).
  function pageClick(item, x, y) {
    var p = item.mapToItem(editor, x, y)
    editor.forceActiveFocus()
    if (p.y >= editor.height) { editor.cursorPosition = editor.length; return }
    var cy = Math.max(0, Math.min(editor.height - 1, p.y))
    var cx = Math.max(0, Math.min(editor.width, p.x))
    editor.cursorPosition = editor.positionAt(cx, cy)
  }

  function slotAccessibleName(index, filled, age) {
    if (!filled) return strings.t("slot.accessibleEmpty").arg(index + 1)
    return strings.t("slot.accessibleFilled").arg(index + 1).arg(age >= 0 ? NotesModel.formatAge(age) : strings.t("slot.ageNow"))
  }

  function ageLabel(index) {
    if (!notesService || !notesService.hasText(index)) return strings.t("slot.empty")
    var age = notesService.ageOf(index)
    return age >= 0 ? NotesModel.formatAge(age) : strings.t("slot.ageNow")
  }

  // ---- font toggle

  function toggleFont() {
    if (fontSlot < 0) return
    var next = editorFontMode === "sans" ? "mono" : "sans"
    if (serviceHasFonts) {
      notesService.setFont(fontSlot, next)
    } else {
      var list = localFonts.slice()
      list[fontSlot] = next
      localFonts = list
    }
    editor.forceActiveFocus()
    Qt.callLater(ensureCaretVisible)
  }

  // ---- popups

  function openPopup(kind) {
    if (popupKind === kind) { closePopup(true); return }
    if (popupKind === "") {
      savedSelStart = Math.min(editor.selectionStart, editor.cursorPosition)
      savedSelEnd = Math.max(editor.selectionEnd, editor.cursorPosition)
      if (!root.hasSelection) savedSelStart = savedSelEnd = editor.cursorPosition
    }
    // Both popups open on their first item, by mouse or by key.
    shareIndex = 0
    if (kind === "symbols") {
      pickerIndex = 0
      pickerFlick.contentY = 0
      pickerHoverOrigin = null
    }
    popupKind = kind
    Qt.callLater(function() {
      if (root.popupKind === "symbols") symbolPopup.forceActiveFocus()
      else if (root.popupKind === "share") sharePopup.forceActiveFocus()
    })
  }

  // refocus: hand the keyboard back to the editor with its selection restored.
  function closePopup(refocus) {
    if (popupKind === "") return
    popupKind = ""
    if (!refocus) return
    editor.forceActiveFocus()
    var a = Math.min(savedSelStart, editor.length)
    var z = Math.min(savedSelEnd, editor.length)
    if (z > a) editor.select(a, z)
    else editor.cursorPosition = a
  }

  function insertSymbol(index) {
    var item = symbolFlat[index]
    if (!item) return
    popupKind = ""
    editor.forceActiveFocus()
    if (!editable) return
    var a = Math.min(savedSelStart, editor.length)
    var z = Math.min(savedSelEnd, editor.length)
    if (item.kind === "line") {
      applyEdit(NotesModel.linePrefixEdit(editor.text, a, z, item.text))
    } else if (item.kind === "divider") {
      applyEdit(NotesModel.dividerEdit(editor.text, a, z))
    } else {
      if (z > a) editor.remove(a, z)
      editor.insert(a, item.text)
      editor.cursorPosition = a + item.text.length
    }
  }

  // The pointer is over picker cell `index`: it becomes the selection (the
  // keys continue from there). No scroll: the hovered cell is in view.
  // Only real pointer motion counts: the first hover report after opening
  // (a pointer that was already resting where the picker appeared) just
  // records where it is, so the picker still opens on its first item.
  property var pickerHoverOrigin: null
  function hoverPick(index, sceneX, sceneY) {
    if (popupKind !== "symbols") return
    if (pickerHoverOrigin === null) { pickerHoverOrigin = { x: sceneX, y: sceneY }; return }
    if (Math.abs(sceneX - pickerHoverOrigin.x) < 1 && Math.abs(sceneY - pickerHoverOrigin.y) < 1) return
    if (pickerIndex === index) return
    pickerHovering = true
    pickerIndex = index
    pickerHovering = false
  }

  function revealInPicker(item) {
    var p = item.mapToItem(pickerColumn, 0, 0)
    if (p.y < pickerFlick.contentY) pickerFlick.contentY = Math.max(0, p.y)
    else if (p.y + item.height > pickerFlick.contentY + pickerFlick.height)
      pickerFlick.contentY = p.y + item.height - pickerFlick.height
  }

  // Keyboard ways to the status line's action modules. Checked first by the
  // editor and by both popups, so the same keys also close a popup that has focus.
  //   Ctrl+.        symbol picker (opens on its first item)
  //   Ctrl+Shift+F  font toggle for this slot
  //   Ctrl+Shift+S  share menu
  function buttonShortcut(event) {
    var ctrl = (event.modifiers & Qt.ControlModifier) !== 0
    var shift = (event.modifiers & Qt.ShiftModifier) !== 0
    var alt = (event.modifiers & Qt.AltModifier) !== 0
    if (!ctrl || alt) return false
    var key = event.key
    if (!shift && key === Qt.Key_Period) { openPopup("symbols"); return true }
    if (shift && key === Qt.Key_F) {
      closePopup(true)
      toggleFont()
      return true
    }
    if (shift && key === Qt.Key_S) { openPopup("share"); return true }
    return false
  }

  function pickerKey(event) {
    if (buttonShortcut(event)) return true
    var key = Util.readingKey(event)
    var dir = key === Qt.Key_Left ? "left" : key === Qt.Key_Right ? "right"
      : key === Qt.Key_Up ? "up" : key === Qt.Key_Down ? "down"
      : key === Qt.Key_Home ? "home" : key === Qt.Key_End ? "end" : ""
    if (dir !== "") {
      pickerIndex = NotesModel.symbolNav(NotesModel.SymbolSections, pickerIndex, dir)
      return true
    }
    if (key === Qt.Key_Return || key === Qt.Key_Enter || key === Qt.Key_Space) { insertSymbol(pickerIndex); return true }
    if (key === Qt.Key_Escape) { closePopup(true); return true }
    if (key === Qt.Key_Tab || key === Qt.Key_Backtab) return true
    return false
  }

  function shareKey(event) {
    if (buttonShortcut(event)) return true
    var key = event.key
    var n = shareActions.length
    if (key === Qt.Key_Up || key === Qt.Key_Backtab) { shareIndex = (shareIndex - 1 + n) % n; return true }
    if (key === Qt.Key_Down || key === Qt.Key_Tab) { shareIndex = (shareIndex + 1) % n; return true }
    if (key === Qt.Key_Home) { shareIndex = 0; return true }
    if (key === Qt.Key_End) { shareIndex = n - 1; return true }
    if (key === Qt.Key_Return || key === Qt.Key_Enter || key === Qt.Key_Space) { runShare(shareActions[shareIndex]); return true }
    if (key === Qt.Key_Escape) { closePopup(true); return true }
    return false
  }

  // ---- share

  function runShare(action) {
    if (action === "openEditor") { popupKind = ""; openInEditor(); return }
    closePopup(true)
    if (action === "copyPlain") copyWith(NotesModel.plainText(editor.text), "copiedPlain")
    else if (action === "copyMarkdown") copyWith(editor.text, "copiedMarkdown")
    else if (action === "save") saveToDownloads()
  }

  // wl-copy reads the text on stdin; it never goes on a command line.
  function copyWith(text, kind) {
    if (text === "" || clipProcess.running) return
    clipProcess.payload = text
    clipProcess.fallback = text
    clipProcess.doneKind = kind
    clipProcess.stdinEnabled = true
    clipProcess.running = true
    clipWatchdog.restart()
  }

  // Save: list ~/Downloads, pick a free name, write with noclobber (on a
  // clash with a file that appeared meanwhile, try the next name).
  function saveToDownloads() {
    if (editor.text === "" || downloadsDir === "" || listProcess.running || saveProcess.running) return
    pendingSave = {
      text: editor.text,
      base: NotesModel.exportBaseName(fontSlot + 1, new Date()),
      names: [],
      tried: []
    }
    listProcess.running = true
  }

  function trySave(names) {
    var job = pendingSave
    if (!job) return
    if (names) job.names = names
    var name = NotesModel.uniqueFileName(job.base, ".md", job.names.concat(job.tried))
    var cmd = name !== "" ? NotesModel.saveCommand(downloadsDir, name) : null
    if (!cmd) { saveFinished(false, true); return }
    job.tried.push(name)
    saveProcess.command = cmd
    saveProcess.payload = job.text
    saveProcess.stdinEnabled = true
    saveProcess.running = true
    saveWatchdog.restart()
  }

  function saveFinished(ok, final) {
    var job = pendingSave
    if (!job) return
    if (!ok && !final && job.tried.length < 4) { Qt.callLater(trySave); return }
    pendingSave = null
    flash(ok ? "saved" : "saveFailed", 0, ok ? dotColor : dim, 1500, -1)
  }

  // The slot's own file in the user's editor. Typing is saved first; the
  // launch waits a moment so the write has landed.
  function openInEditor() {
    if (!notesService || editorSlot < 0) return
    // An unsafe slot is refused here, and the launch itself re-checks the
    // folder and file (storage.pl open, via notesService.editorCommand).
    if (typeof notesService.isSlotSafe === "function" && !notesService.isSlotSafe(editorSlot)) return
    var cmd = typeof notesService.editorCommand === "function" ? notesService.editorCommand(editorSlot) : null
    if (!cmd) return
    notesService.flushNotes()
    pendingEditorCommand = cmd
    editorLaunch.restart()
    close()
  }

  function handleKey(event) {
    var ctrl = (event.modifiers & Qt.ControlModifier) !== 0
    var shift = (event.modifiers & Qt.ShiftModifier) !== 0
    var alt = (event.modifiers & Qt.AltModifier) !== 0
    var key = event.key

    // Esc closes an open popup first, the panel only after.
    if (key === Qt.Key_Escape) {
      if (popupKind !== "") closePopup(true)
      else root.close()
      return true
    }

    // Undo / redo, handled here so every layout gets the same keys:
    // Ctrl+Z undo; Ctrl+Shift+Z and Ctrl+Y redo. Every edit Omaslots makes
    // (list continuation, Ctrl+L, Tab, symbols, clear, paste, outside
    // changes) goes through the editor's own insert/remove, so all of them
    // are on the same undo stack and redo survives them.
    if (ctrl && !alt && (key === Qt.Key_Z || key === Qt.Key_Y)) {
      if (!editable) return true
      if (key === Qt.Key_Z && !shift) { if (editor.canUndo) editor.undo() }
      else if (editor.canRedo) editor.redo()
      return true
    }

    // Ctrl+1 … Ctrl+N (or Alt+1 … N): jump to a slot.
    if ((ctrl || alt) && key >= Qt.Key_1 && key < Qt.Key_1 + slotCount) {
      selectDot(key - Qt.Key_1); return true
    }
    // Ctrl+Tab / Ctrl+Shift+Tab, Ctrl+PgDn / Ctrl+PgUp: next / previous slot.
    if (ctrl && (key === Qt.Key_Tab || key === Qt.Key_Backtab)) {
      stepDot(shift || key === Qt.Key_Backtab ? -1 : 1); return true
    }
    if (ctrl && (key === Qt.Key_PageDown || key === Qt.Key_PageUp)) {
      stepDot(key === Qt.Key_PageDown ? 1 : -1); return true
    }
    // PgUp / PgDn (Shift to select): a page through the note.
    if (!ctrl && !alt && (key === Qt.Key_PageDown || key === Qt.Key_PageUp)) {
      pageMove(key === Qt.Key_PageDown ? 1 : -1, shift); return true
    }
    if (ctrl && shift && key === Qt.Key_V) { pasteToSlot(); return true }
    if (ctrl && shift && key === Qt.Key_C) { copyAll(); return true }
    if (ctrl && shift && key === Qt.Key_X) { clearAll(); return true }
    if (buttonShortcut(event)) return true
    if (ctrl && !shift && key === Qt.Key_L) {
      applyEdit(NotesModel.checklistLineEdit(editor.text, editor.cursorPosition)); return true
    }
    // Ctrl+Enter ticks the checkbox on the caret's line.
    if (ctrl && (key === Qt.Key_Return || key === Qt.Key_Enter)) {
      toggleCheckboxAt(editor.cursorPosition); return true
    }
    // Enter continues a list (and ends it on an empty item). Shift+Enter is a
    // plain line break.
    if (!ctrl && !shift && !alt && (key === Qt.Key_Return || key === Qt.Key_Enter)) {
      if (editor.selectedText !== "") return false
      return applyEdit(NotesModel.returnEdit(editor.text, editor.cursorPosition))
    }
    // Tab indents (lists by the line, other text at the caret); Shift+Tab outdents.
    if (!ctrl && (key === Qt.Key_Tab || key === Qt.Key_Backtab)) {
      var outdent = shift || key === Qt.Key_Backtab
      var b = NotesModel.lineBounds(editor.text, editor.cursorPosition)
      var isList = !!NotesModel.listPrefix(editor.text.slice(b.start, b.end))
      if (outdent || isList) {
        var keep = editor.cursorPosition
        var edit = NotesModel.indentEdit(editor.text, keep, outdent)
        if (edit) {
          applyEdit(edit)
          editor.cursorPosition = Math.max(b.start, keep + edit.text.length - (edit.end - edit.start))
        }
      } else {
        insertAtCaret("  ")
      }
      return true
    }
    return false
  }

  Connections {
    target: root.notesService
    // The editor's slot changed on disk from outside. The service has already
    // decided it's a real outside edit with no newer typing; the editor makes
    // sure it isn't one of its own saves echoing back (see recentTexts).
    function onExternalRevisionChanged() {
      if (!root.notesService || root.editorSlot < 0) return
      var slot = root.editorSlot
      var fresh = root.notesService.noteText(slot)
      var current = editor.text
      var dirtyList = root.notesService.dirty
      var decision = NotesModel.outsideDecision(fresh, current, {
        own: root.isOwnText(fresh),
        historyKnown: typeof root.notesService.isOwnWrite === "function",
        typedAgoMs: Date.now() - root.lastTypedAt,
        unsaved: !!dirtyList && !!dirtyList[slot]
      })
      if (decision === "none") return
      if (decision === "echo" || decision === "keep") {
        // Ours, or older than the typing: the editor is left alone and its
        // newer text goes back to the service (which saves it again).
        root.notesService.setNote(slot, current)
        return
      }
      root.applyOutside(fresh)
    }
    // Belt and braces next to onDotChanged: whichever fires first loads it.
    function onCurrentDotChanged() { root.syncEditor() }
  }

  // The service asked to open, close or toggle (IPC without a shell API to
  // route it). A service from before 0.5.0 has no toggleRequested.
  Connections {
    target: root.notesService
    ignoreUnknownSignals: true
    function onOpenRequested() { if (!root.opened) root.open() }
    function onCloseRequested() { if (root.opened) root.close() }
    function onToggleRequested() { root.toggle() }
  }

  Timer {
    id: countTimer
    interval: 150
    onTriggered: root.recount()
  }

  Timer {
    id: flashTimer
    interval: 600
    onTriggered: { root.flashKind = ""; root.flashSlot = -1 }
  }

  Timer {
    id: editorLaunch
    interval: 300
    onTriggered: {
      if (root.pendingEditorCommand) Quickshell.execDetached(root.pendingEditorCommand)
      root.pendingEditorCommand = null
    }
  }

  // Copy: wl-copy with the text on stdin. Closing stdin (stdinEnabled = false)
  // is what tells wl-copy the text is complete.
  Process {
    id: clipProcess
    property string payload: ""
    property string fallback: ""
    property string doneKind: ""
    command: NotesModel.ClipboardCommand
    stdinEnabled: true
    onStarted: {
      write(payload)
      payload = ""
      stdinEnabled = false
    }
    onExited: function(exitCode) {
      clipWatchdog.stop()
      fallback = ""
      if (exitCode === 0) root.flash(doneKind, 0, root.dotColor, 900, -1)
    }
  }

  // Safety net: wl-copy still waiting for its input after 2s means stdin
  // never closed. Stop it and copy through the shell's own clipboard instead
  // (the same path Ctrl+Shift+C uses), so the copy still happens.
  Timer {
    id: clipWatchdog
    interval: 2000
    onTriggered: {
      if (!clipProcess.running) return
      var text = clipProcess.fallback
      var kind = clipProcess.doneKind
      clipProcess.fallback = ""
      clipProcess.running = false
      if (text === "") return
      Quickshell.clipboardText = text
      root.flash(kind, 0, root.dotColor, 900, -1)
    }
  }

  // What's already in ~/Downloads (a missing folder is just an empty list).
  Process {
    id: listProcess
    command: ["ls", "-1A", "--", root.downloadsDir]
    stdout: StdioCollector {
      onStreamFinished: root.trySave(NotesModel.parseNameList(text))
    }
  }

  // The write itself: NotesModel.saveCommand (umask 077, noclobber), text on stdin.
  Process {
    id: saveProcess
    property string payload: ""
    stdinEnabled: true
    onStarted: {
      write(payload)
      payload = ""
      stdinEnabled = false
    }
    onExited: function(exitCode) {
      saveWatchdog.stop()
      root.saveFinished(exitCode === 0, false)
    }
  }

  // Same safety net for a save: a write that hasn't finished in 5s is
  // stopped and reported as failed (never retried, never overwriting).
  Timer {
    id: saveWatchdog
    interval: 5000
    onTriggered: {
      if (!saveProcess.running) return
      root.pendingSave = null
      saveProcess.running = false
      root.flash("saveFailed", 0, root.dim, 1500, -1)
    }
  }

  FontMetrics {
    id: editorMetrics
    font.family: root.editorFamily
    font.pixelSize: root.editorFontSize
  }

  component SmallText: Text {
    textFormat: Text.PlainText
    color: root.dim
    font.family: root.fontFamily
    font.pixelSize: root.smallFontSize
    font.features: { "tnum": 1 }
  }

  // The shell's tooltip, squared off: 1px theme border, monospace.
  // Always fully inside the panel: centered on the hovered item, then clamped
  // to the panel's inner edges (content.pad .. body.width - content.pad) and
  // never wider than that (it wraps instead). ownerLeft is the hovered item's
  // left edge in body coordinates; the default maps it, and callers whose
  // position is known (the tabs) pass it so the binding follows layout.
  component SharpTip: PanelToolTip {
    id: tip
    readonly property real minX: content.pad
    readonly property real maxX: body.width - content.pad
    property real ownerLeft: tip.parent && tip.visible ? tip.parent.mapToItem(body, 0, 0).x : 0
    readonly property real ownerWidth: tip.parent ? tip.parent.width : 0
    width: Math.min(implicitWidth, Math.max(0, maxX - minX))
    x: Math.max(minX, Math.min(maxX - width, ownerLeft + (ownerWidth - width) / 2)) - ownerLeft
    fontFamily: root.fontFamily
    background: Rectangle {
      color: Color.tooltip.background
      radius: 0
      border.width: root.hairline
      border.color: Color.tooltip.border
    }
  }

  // A thin vertical rule between status line modules.
  component Separator: Item {
    width: root.hairline
    height: parent ? parent.height : Style.space(20)
    Rectangle {
      anchors.centerIn: parent
      width: root.hairline
      height: Math.round(parent.height * 0.55)
      color: root.dim
      opacity: 0.6
    }
  }

  // A status line text module ("4.md", "mono"): flat, padded, optionally
  // filled with the slot color like a statusbar's highlighted block.
  component TextModule: Rectangle {
    id: module
    property string label: ""
    property color fill: "transparent"
    property color labelColor: root.dim
    property bool strong: false
    width: moduleText.implicitWidth + Style.space(14)
    height: parent ? parent.height : Style.space(20)
    radius: 0
    color: module.fill
    Behavior on color { ColorAnimation { duration: root.slideMs } }
    Accessible.ignored: true

    SmallText {
      id: moduleText
      anchors.centerIn: parent
      text: module.label
      color: module.labelColor
      font.bold: module.strong
      Accessible.ignored: true
      Behavior on color { ColorAnimation { duration: root.fastMs } }
    }
  }

  // A status line action module: one Nerd Font glyph (dim; brighter under
  // the pointer; the slot color while it's on or its popup is open, with a
  // 2px edge along the bottom like an active Waybar module). The glyph is
  // ignored by screen readers: the name comes from en.json.
  component ActionModule: Item {
    id: button
    property string glyph: ""
    property bool active: false      // a setting it stands for is on
    property bool toggle: false      // an on/off module (the font one)
    property bool popupOpen: false   // its popup is showing
    property string tip: ""
    property string accessibleName: ""
    property bool tipHidden: false   // pressed: no tooltip until the pointer leaves
    readonly property bool lit: button.active || button.popupOpen
    signal activated()

    width: Style.space(24)
    height: parent ? parent.height : Style.space(20)

    Accessible.role: Accessible.Button
    Accessible.name: button.accessibleName
    Accessible.description: button.tip
    Accessible.checkable: button.toggle
    Accessible.checked: button.toggle && button.active
    Accessible.onPressAction: button.activated()

    Rectangle {
      anchors.fill: parent
      radius: 0
      color: root.menuSelectedBackground
      opacity: button.popupOpen || buttonMouse.containsMouse ? 1 : 0
      Behavior on opacity { NumberAnimation { duration: root.fastMs; easing.type: Easing.OutCubic } }
    }

    Text {
      anchors.centerIn: parent
      textFormat: Text.PlainText
      text: button.glyph
      font.family: root.glyphFamily
      font.pixelSize: Style.font.bodySmall
      color: button.lit ? root.dotColor : buttonMouse.containsMouse ? root.bright : root.dim
      Accessible.ignored: true
      Behavior on color { ColorAnimation { duration: root.fastMs } }
    }

    Rectangle {
      anchors.bottom: parent.bottom
      width: parent.width
      height: root.stroke
      color: root.dotColor
      opacity: button.lit ? 1 : 0
      Behavior on opacity { NumberAnimation { duration: root.fastMs; easing.type: Easing.OutCubic } }
    }

    MouseArea {
      id: buttonMouse
      anchors.fill: parent
      hoverEnabled: true
      cursorShape: Qt.PointingHandCursor
      onPressed: button.tipHidden = true
      onExited: button.tipHidden = false
      onClicked: button.activated()
    }

    SharpTip {
      visible: buttonMouse.containsMouse && !button.popupOpen && !button.tipHidden
      text: button.tip
    }
  }

  KeyboardPanel {
    id: panel
    anchorItem: root.anchorItem
    owner: root.barIdentity
    bar: root.bar
    open: root.opened
    focusTarget: editor
    // 10px under the bar, 12px in from the screen edge.
    gap: Style.space(10)
    margin: Style.space(12)
    padding: 0
    // Square 2px border in Hyprland's active-border color (theme accent when
    // the theme has none), like a focused tiled window. One flat color.
    borderSpec: Border.flat(Border.hyprlandActiveSpec(Color.accent, root.stroke).color, root.stroke)
    contentWidth: panel.fittedContentWidth(Style.space(468))
    contentHeight: panel.fittedContentHeight(content.implicitHeight)

    // Open/close motion is KeyboardPanel's own (grow from the icon + fade,
    // Style.duration-aware). Inside, only state changes move: the active tab
    // slides, colors cross-fade, a flash fades. Popups just appear and go
    // (they're opened many times a day).
    Item {
      id: body
      width: parent.width
      height: content.implicitHeight

      // Square corners, whatever Hyprland's rounding says: the card this sits
      // in is the shell's, so square it from here.
      Component.onCompleted: {
        var card = body.parent ? body.parent.parent : null
        if (card && "radius" in card) card.radius = 0
      }

      Column {
        id: content
        width: parent.width
        topPadding: pad
        bottomPadding: 0
        spacing: Style.space(10)

        // Header and page sit inset; the status line runs edge to edge.
        readonly property real pad: Style.space(12)
        readonly property real innerWidth: width - pad * 2

        // Everything but the page: padding, header, status line and the gaps.
        readonly property real chromeHeight: topPadding + bottomPadding + header.height + footer.height + spacing * 2
        // The page is ~276px, but never so tall that the status line leaves
        // the screen: on a short screen (1280x800 logical) it gives way first.
        readonly property real pageHeight: {
          var wanted = Style.space(276)
          var room = panel.availableCardHeight > 0
            ? panel.availableCardHeight - panel.verticalContentInset - chromeHeight
            : wanted
          return Math.max(Style.space(96), Math.min(wanted, Math.floor(room)))
        }

        // ---- Header: a workspace-style tab strip of slot numbers, and a
        // quiet "omaslots [4/9] 2m" on the other side.
        Item {
          id: header
          width: content.width
          height: Style.space(20)

          Item {
            id: tabs
            readonly property real cell: Style.space(22)
            anchors.left: parent.left
            anchors.leftMargin: content.pad
            width: cell * root.slotCount
            height: parent.height

            // The active slot: one filled block in that slot's theme color.
            // It slides from tab to tab (and changes color on the way), so a
            // jump from 2 to 7 reads as movement, like Hyprland's workspaces.
            Rectangle {
              id: activeCell
              readonly property int place: Commons.I18n.rightToLeft ? root.slotCount - 1 - root.dot : root.dot
              x: place * tabs.cell
              width: tabs.cell
              height: tabs.height
              radius: 0
              color: root.dotColor
              Behavior on x { NumberAnimation { duration: root.slideMs; easing.type: Easing.OutCubic } }
              Behavior on color { ColorAnimation { duration: root.slideMs } }
            }

            Row {
              id: tabRow
              anchors.fill: parent

              Repeater {
                model: root.slotCount

                Item {
                  id: tab
                  required property int index
                  readonly property bool selected: index === root.dot
                  readonly property color tint: root.slotColor(index)
                  readonly property bool pasted: index === root.flashSlot
                  readonly property bool filled: pasted || (!!root.notesService && root.notesService.hasText(index))
                  readonly property real age: root.notesService ? root.notesService.ageOf(index) : -1
                  readonly property string preview: root.notesService
                    ? NotesModel.plainLabel(NotesModel.previewLine(root.notesService.notes[index], 50), 50) : ""
                  readonly property bool hovered: tabMouse.containsMouse
                  // Pressed: no tooltip until the pointer leaves the tab.
                  property bool tipHidden: false
                  width: tabs.cell
                  height: tabs.height

                  Accessible.role: Accessible.Button
                  Accessible.name: root.slotAccessibleName(tab.index, tab.filled, tab.pasted ? 0 : tab.age)
                  Accessible.description: tab.preview
                  Accessible.onPressAction: root.selectDot(tab.index)

                  // Hover: the theme's selected-row wash (never on the active tab).
                  Rectangle {
                    anchors.fill: parent
                    radius: 0
                    color: root.menuSelectedBackground
                    opacity: tab.hovered && !tab.selected ? 1 : 0
                    Behavior on opacity { NumberAnimation { duration: root.fastMs; easing.type: Easing.OutCubic } }
                  }

                  // The digit: background-colored on the active block,
                  // foreground when the slot holds text, dimmed when empty.
                  Text {
                    anchors.centerIn: parent
                    textFormat: Text.PlainText
                    text: Commons.I18n.formatNumber(tab.index + 1)
                    font.family: root.fontFamily
                    font.pixelSize: Style.font.bodySmall
                    font.bold: tab.selected
                    font.features: { "tnum": 1 }
                    color: tab.selected ? root.onColor
                      : tab.filled || tab.hovered ? root.foreground : root.dim
                    opacity: tab.selected || tab.filled || tab.hovered ? 1 : 0.55
                    Accessible.ignored: true
                    Behavior on color { ColorAnimation { duration: root.fastMs } }
                    Behavior on opacity { NumberAnimation { duration: root.fastMs } }
                  }

                  // A slot with text: a 2px edge in its own theme color.
                  Rectangle {
                    anchors.bottom: parent.bottom
                    anchors.horizontalCenter: parent.horizontalCenter
                    width: parent.width - Style.space(10)
                    height: root.stroke
                    radius: 0
                    color: tab.tint
                    opacity: tab.selected || !tab.filled ? 0 : tab.pasted ? 1 : 0.6
                    Behavior on opacity { NumberAnimation { duration: root.fastMs } }
                  }

                  MouseArea {
                    id: tabMouse
                    anchors.fill: parent
                    hoverEnabled: true
                    cursorShape: Qt.PointingHandCursor
                    onPressed: tab.tipHidden = true
                    onExited: tab.tipHidden = false
                    onClicked: {
                      root.selectDot(tab.index)
                      editor.forceActiveFocus()
                    }
                  }

                  // After the usual hover delay, below the tab (inside the
                  // panel, never over its top border). Centered on the tab,
                  // then clamped to the panel's inner edges (pad .. width -
                  // pad) and never wider than that, so tab 1's tooltip can't
                  // start left of the panel. Hidden from a press until the
                  // pointer leaves.
                  SharpTip {
                    visible: tabMouse.containsMouse && !tab.tipHidden
                    ownerLeft: tabs.x + tab.x
                    y: tab.height + Style.space(4)
                    text: tab.filled
                      ? strings.t("slot.tooltipFilled").arg(NotesModel.slotFileName(tab.index + 1))
                          .arg(root.ageLabel(tab.index))
                          .arg(tab.preview !== "" ? tab.preview : strings.t("slot.empty"))
                      : strings.t("slot.tooltip").arg(NotesModel.slotFileName(tab.index + 1)).arg(strings.t("slot.empty"))
                  }
                }
              }
            }
          }

          // "omaslots [4/9] 2m": the brand, where you are, how old it is.
          // Not translated (a name, a position and a unit); dim on purpose.
          Row {
            anchors.right: parent.right
            anchors.rightMargin: content.pad
            anchors.verticalCenter: parent.verticalCenter
            spacing: Style.space(6)
            Accessible.ignored: true

            SmallText {
              text: "omaslots"
              Accessible.ignored: true
            }
            SmallText {
              text: NotesModel.slotPosition(root.dot + 1, root.slotCount)
              color: root.foreground
              Accessible.ignored: true
            }
            SmallText {
              text: root.ageLabel(root.dot)
              Accessible.ignored: true
            }
          }
        }

        // ---- The page: a square pane edged in the slot's theme color, like
        // a focused tile. Same surface as the panel: no card, no lift.
        Item {
          id: pageFrame
          width: content.width
          height: content.pageHeight

          Rectangle {
            id: page
            x: content.pad
            width: content.innerWidth
            height: parent.height
            radius: 0
            color: root.panelBackground
            border.width: root.hairline
            border.color: root.dotColor
            Behavior on border.color { ColorAnimation { duration: root.slideMs } }

            // The whole page is the editor's: a press on its padding or below
            // the text (where the editor itself isn't) lands here, behind the
            // editor, and puts the caret on the nearest line end or the end of
            // the note. Presses on the text go to the editor as before.
            MouseArea {
              id: pageMouse
              anchors.fill: parent
              cursorShape: Qt.IBeamCursor
              onPressed: function(mouse) { root.pageClick(pageMouse, mouse.x, mouse.y) }
            }

            Flickable {
              id: flick
              anchors.fill: parent
              anchors.topMargin: Style.space(10)
              anchors.bottomMargin: Style.space(10)
              anchors.leftMargin: Style.space(12)
              anchors.rightMargin: Style.space(12)
              clip: true
              contentWidth: width
              contentHeight: Math.max(height, editor.implicitHeight)
              boundsBehavior: Flickable.StopAtBounds
              interactive: false

              // The styled window follows the view (scroll, resize).
              onContentYChanged: root.updateWindow()
              onHeightChanged: root.updateWindow()

              WheelHandler {
                onWheel: function(event) {
                  var step = event.angleDelta.y !== 0 ? event.angleDelta.y : event.pixelDelta.y
                  flick.contentY = Math.max(0, Math.min(flick.contentHeight - flick.height, flick.contentY - step))
                }
              }

              // The styled copy, one block per line in view (a recycled pool,
              // see root.updateWindow). The editor above it draws only the
              // caret and the selection, so what you see is this, kept in
              // step character for character (same font, same size, same
              // wrapping, same origin: each block sits at the editor's own y
              // for its line). RichText is safe here only because
              // styleLineHtml escapes every character of the note first
              // (escapeHtml, covered by tests/notes-model.test.js).
              Item {
                id: styled
                // An empty note shows only the hint below, never stale rows.
                visible: editor.length > 0
                x: editor.x + editor.leftPadding
                y: editor.y
                width: editor.width - editor.leftPadding - editor.rightPadding
                height: editor.height

                Repeater {
                  model: windowModel

                  Item {
                    id: styledLine
                    required property int line
                    required property string html
                    required property bool divider
                    required property real rowY
                    required property bool shown
                    visible: styledLine.shown
                    y: styledLine.rowY
                    width: styled.width
                    height: lineText.implicitHeight

                    Text {
                      id: lineText
                      width: parent.width
                      textFormat: Text.RichText
                      wrapMode: Text.Wrap
                      font.family: root.editorFamily
                      font.pixelSize: root.editorFontSize
                      text: styledLine.html
                      Accessible.ignored: true
                    }

                    // Dividers: the "---" stays (invisible) so the line keeps
                    // its height; a dim box-drawing rule is drawn over it,
                    // the way a terminal draws a separator.
                    Text {
                      visible: styledLine.divider
                      width: parent.width
                      height: editorMetrics.height
                      clip: true
                      textFormat: Text.PlainText
                      wrapMode: Text.NoWrap
                      text: NotesModel.DividerRule
                      font.family: NotesModel.FontFamilies.mono
                      font.pixelSize: root.editorFontSize
                      color: root.dim
                      Accessible.ignored: true
                    }
                  }
                }
              }

              // Placeholder and key hints, at exactly the text's origin.
              Text {
                visible: editor.length === 0
                x: styled.x
                y: editor.y + editor.topPadding
                width: styled.width
                textFormat: Text.PlainText
                wrapMode: Text.Wrap
                font.family: root.editorFamily
                font.pixelSize: root.editorFontSize
                color: root.storageBlocked ? root.warn : root.dim
                text: root.storageBlocked ? root.storageWarning
                  : !root.ready ? strings.t("editor.loading")
                  : strings.t("editor.placeholder").arg(root.dot + 1).arg(root.slotCount)
                Accessible.ignored: true
              }

              TextEdit {
                id: editor
                width: flick.width
                // Room for the proportional font's bar caret, drawn just
                // before its position (see cursorDelegate). The styled copy
                // and placeholder start at this same padding.
                leftPadding: root.stroke + Style.space(2)
                textFormat: TextEdit.PlainText
                wrapMode: TextEdit.Wrap
                font.family: root.editorFamily
                font.pixelSize: root.editorFontSize
                color: "transparent"
                selectedTextColor: "transparent"
                selectionColor: Qt.alpha(root.dotColor, 0.3)
                selectByMouse: true
                persistentSelection: false
                // Not editable until the selected slot's text is actually in it.
                readOnly: !root.editable
                focus: true

                Accessible.role: Accessible.EditableText
                Accessible.name: strings.t("editor.accessibleName").arg(root.dot + 1)

                // TextEdit puts this item's x at the caret position (the left
                // edge of the next glyph). Monospace: a terminal block cursor
                // over the next cell, translucent so the glyph shows through.
                // Proportional: a 2px bar just left of that edge.
                cursorDelegate: Item {
                  width: 0
                  Rectangle {
                    readonly property bool block: root.editorFontMode === "mono"
                    x: block ? 0 : -width
                    width: block ? Math.max(root.stroke, Math.round(editorMetrics.averageCharacterWidth)) : root.stroke
                    height: parent.height
                    radius: 0
                    color: block ? Qt.alpha(root.dotColor, 0.55) : root.dotColor
                    visible: editor.activeFocus && editor.cursorVisible
                  }
                }

                onTextChanged: root.editorTextChanged()
                // Re-wrapping (width or font) moves lines: place the rows again.
                onWidthChanged: Qt.callLater(root.updateWindow)
                onImplicitHeightChanged: Qt.callLater(root.updateWindow)
                onSelectionStartChanged: root.scheduleCount()
                onSelectionEndChanged: root.scheduleCount()
                onCursorRectangleChanged: root.ensureCaretVisible()

                Keys.onPressed: function(event) {
                  if (root.handleKey(event)) event.accepted = true
                }

                // Click a checkbox's [ ] to tick it.
                TapHandler {
                  acceptedButtons: Qt.LeftButton
                  onTapped: function(eventPoint) {
                    var pos = editor.positionAt(eventPoint.position.x, eventPoint.position.y)
                    if (root.checkboxAt(pos)) root.toggleCheckboxAt(pos)
                  }
                }

                HoverHandler {
                  id: editorHover
                  cursorShape: editorHover.hovered
                    && root.checkboxAt(editor.positionAt(editorHover.point.position.x, editorHover.point.position.y))
                    ? Qt.PointingHandCursor : Qt.IBeamCursor
                }
              }
            }

            // A thin square scroll thumb once the note is longer than the page.
            Rectangle {
              visible: flick.contentHeight > flick.height
              anchors.right: parent.right
              anchors.rightMargin: Style.space(3)
              y: flick.y + flick.height * (flick.contentY / flick.contentHeight)
              width: root.stroke
              height: Math.max(Style.space(20), flick.height * (flick.height / flick.contentHeight))
              radius: 0
              color: root.dotColor
              opacity: 0.45
            }
          }
        }

        // ---- Status line, Waybar style: edge to edge, flat modules with thin
        // separators. Left: the slot's file and font mode; middle: counts
        // (or a short flash); right: the action modules.
        Rectangle {
          id: footer
          width: content.width
          height: Style.space(22)
          radius: 0
          color: root.strip

          Row {
            id: leftModules
            anchors.left: parent.left
            height: parent.height

            TextModule {
              label: NotesModel.slotFileName(root.dot + 1)
              fill: root.dotColor
              labelColor: root.onColor
              strong: true
            }
            TextModule {
              label: root.editorFontMode
              labelColor: root.editorFontMode === "sans" ? root.foreground : root.dim
            }
            Separator {}
          }

          // Counts are never elided (the longest is ~35 characters and ~45
          // fit); only a flash message may be cut short.
          Item {
            id: countsModule
            anchors.left: leftModules.right
            anchors.leftMargin: Style.space(8)
            anchors.right: rightModules.left
            anchors.rightMargin: Style.space(8)
            height: parent.height

            // The storage warning, when there is one, takes the counts' place.
            SmallText {
              id: countsLine
              anchors.verticalCenter: parent.verticalCenter
              width: root.storageWarning !== "" ? parent.width : implicitWidth
              elide: Text.ElideRight
              text: root.storageWarning !== "" ? root.storageWarning : root.countsText
              color: root.storageWarning !== "" ? root.warn : root.counts.selection ? root.foreground : root.dim
              opacity: root.flashText !== "" ? 0 : 1
              Behavior on opacity { NumberAnimation { duration: root.fastMs; easing.type: Easing.OutCubic } }
            }

            SmallText {
              anchors.verticalCenter: parent.verticalCenter
              width: parent.width
              elide: Text.ElideRight
              text: root.shownFlashText
              color: root.flashColor
              opacity: root.flashText !== "" ? 1 : 0
              Behavior on opacity { NumberAnimation { duration: root.fastMs; easing.type: Easing.OutCubic } }
            }
          }

          Row {
            id: rightModules
            anchors.right: parent.right
            height: parent.height

            Separator {}
            ActionModule {
              id: symbolsButton
              glyph: NotesModel.footerGlyph("symbols")
              popupOpen: root.popupKind === "symbols"
              tip: strings.t("button.symbolsTip")
              accessibleName: strings.t("button.symbols")
              onActivated: root.openPopup("symbols")
            }
            Separator {}
            ActionModule {
              id: fontButton
              glyph: NotesModel.footerGlyph("font")
              toggle: true
              active: root.editorFontMode === "sans"
              tip: root.editorFontMode === "sans" ? strings.t("button.fontToMono") : strings.t("button.fontToSans")
              accessibleName: tip
              onActivated: root.toggleFont()
            }
            Separator {}
            ActionModule {
              id: shareButton
              glyph: NotesModel.footerGlyph("share")
              popupOpen: root.popupKind === "share"
              tip: strings.t("button.shareTip")
              accessibleName: strings.t("button.share")
              onActivated: root.openPopup("share")
            }
          }
        }
      }

      // A click anywhere outside an open popup closes it (and goes no further).
      MouseArea {
        anchors.fill: parent
        z: 10
        visible: root.popupKind !== ""
        onPressed: root.closePopup(true)
      }

      // ---- Symbol picker: anchored over its module, inside the panel.
      // Square, 1px menu border, the theme's menu colors.
      Rectangle {
        id: symbolPopup
        readonly property real pad: Style.space(6)
        readonly property real labelWidth: Style.space(58)
        readonly property real cellHeight: Style.space(22)
        visible: root.popupKind === "symbols"
        z: 20
        width: Math.min(content.innerWidth, Style.space(312))
        height: Math.min(pickerColumn.implicitHeight + pad * 2, footer.y - Style.space(4) - Style.space(8))
        x: Math.max(content.pad, content.pad + content.innerWidth - width)
        y: footer.y - Style.space(4) - height
        radius: 0
        color: root.menuBackground
        border.width: root.hairline
        border.color: root.menuBorder

        Accessible.role: Accessible.Grouping
        Accessible.name: strings.t("picker.accessibleName")
        Accessible.description: strings.t("picker.hint")

        Keys.onPressed: function(event) {
          if (root.pickerKey(event)) event.accepted = true
        }

        // Swallow clicks on the popup's own padding.
        MouseArea { anchors.fill: parent }

        Flickable {
          id: pickerFlick
          anchors.fill: parent
          anchors.margins: symbolPopup.pad
          clip: true
          contentWidth: width
          contentHeight: pickerColumn.implicitHeight
          boundsBehavior: Flickable.StopAtBounds
          interactive: contentHeight > height

          Column {
            id: pickerColumn
            width: pickerFlick.width
            spacing: Style.space(2)

            Repeater {
              model: NotesModel.SymbolSections

              Row {
                id: sectionRow
                required property var modelData
                required property int index
                spacing: Style.space(6)

                SmallText {
                  width: symbolPopup.labelWidth
                  height: symbolPopup.cellHeight
                  verticalAlignment: Text.AlignVCenter
                  elide: Text.ElideRight
                  text: strings.t("picker." + sectionRow.modelData.id)
                  Accessible.ignored: true
                }

                Flow {
                  width: pickerColumn.width - symbolPopup.labelWidth - sectionRow.spacing
                  spacing: Style.space(1)

                  Repeater {
                    model: sectionRow.modelData.items

                    Rectangle {
                      id: cell
                      required property var modelData
                      required property int index
                      readonly property int flatIndex: root.sectionOffsets[sectionRow.index] + cell.index
                      readonly property bool current: root.pickerIndex === cell.flatIndex
                      width: Math.max(symbolPopup.cellHeight, cellText.implicitWidth + Style.space(10))
                      height: symbolPopup.cellHeight
                      radius: 0
                      // Hovering a cell selects it, so the pointer and the
                      // keys always share one highlight.
                      color: cell.current ? root.menuSelectedBackground : "transparent"
                      border.width: cell.current ? root.hairline : 0
                      border.color: root.menuSelectedText

                      Accessible.role: Accessible.Button
                      Accessible.name: strings.t("symbol." + cell.modelData.id)
                      Accessible.focused: cell.current && symbolPopup.activeFocus
                      Accessible.onPressAction: root.insertSymbol(cell.flatIndex)

                      onCurrentChanged: if (cell.current && !root.pickerHovering) root.revealInPicker(cell)

                      Text {
                        id: cellText
                        anchors.centerIn: parent
                        textFormat: Text.PlainText
                        text: cell.modelData.label
                        // U+E900–E9FF (the Omarchy logo) only exists in the omarchy font.
                        font.family: NotesModel.hasOmarchyGlyph(cell.modelData.label)
                          ? NotesModel.OmarchyFontFamily : root.fontFamily
                        font.pixelSize: root.editorFontSize
                        color: cell.current ? root.menuSelectedText : root.menuText
                        Accessible.ignored: true
                      }

                      // Hover selects the cell under the pointer, like the
                      // share menu. A passive HoverHandler sees every hover
                      // move even inside the Flickable (where a MouseArea's
                      // enter alone was missed); the MouseArea's enter and
                      // move are kept as a second path, and it does clicks.
                      HoverHandler {
                        id: cellHover
                        onHoveredChanged: if (cellHover.hovered) cell.pick(cellHover.point.scenePosition)
                        onPointChanged: if (cellHover.hovered) cell.pick(cellHover.point.scenePosition)
                      }
                      function pick(p) { root.hoverPick(cell.flatIndex, p.x, p.y) }

                      MouseArea {
                        id: cellMouse
                        anchors.fill: parent
                        hoverEnabled: true
                        cursorShape: Qt.PointingHandCursor
                        onEntered: cell.pick(cellMouse.mapToItem(null, cellMouse.mouseX, cellMouse.mouseY))
                        onPositionChanged: function(mouse) { cell.pick(cellMouse.mapToItem(null, mouse.x, mouse.y)) }
                        onClicked: root.insertSymbol(cell.flatIndex)
                      }

                      SharpTip {
                        visible: cellHover.hovered || cellMouse.containsMouse
                        text: strings.t("symbol." + cell.modelData.id)
                      }
                    }
                  }
                }
              }
            }

            SmallText {
              width: pickerColumn.width
              topPadding: Style.space(3)
              text: strings.t("picker.hint")
              elide: Text.ElideRight
              Accessible.ignored: true
            }
          }
        }
      }

      // ---- Share menu: same frame, a short monospace list. The current row
      // gets the theme's selected-row colors and a 2px edge on its leading side.
      Rectangle {
        id: sharePopup
        readonly property real pad: Style.space(3)
        visible: root.popupKind === "share"
        z: 20
        width: Math.min(content.innerWidth, Style.space(216))
        height: shareColumn.implicitHeight + pad * 2
        x: content.pad + content.innerWidth - width
        y: footer.y - Style.space(4) - height
        radius: 0
        color: root.menuBackground
        border.width: root.hairline
        border.color: root.menuBorder

        Accessible.role: Accessible.PopupMenu
        Accessible.name: strings.t("share.accessibleName")

        Keys.onPressed: function(event) {
          if (root.shareKey(event)) event.accepted = true
        }

        MouseArea { anchors.fill: parent }

        Column {
          id: shareColumn
          x: sharePopup.pad
          y: sharePopup.pad
          width: sharePopup.width - sharePopup.pad * 2

          Repeater {
            model: root.shareActions

            Rectangle {
              id: shareRow
              required property string modelData
              required property int index
              readonly property bool current: root.shareIndex === shareRow.index
              width: shareColumn.width
              height: Style.space(24)
              radius: 0
              color: shareRow.current ? root.menuSelectedBackground : "transparent"

              Accessible.role: Accessible.MenuItem
              Accessible.name: strings.t("share." + shareRow.modelData)
              Accessible.focused: shareRow.current && sharePopup.activeFocus
              Accessible.onPressAction: root.runShare(shareRow.modelData)

              Rectangle {
                anchors.left: parent.left
                width: root.stroke
                height: parent.height
                color: root.menuSelectedText
                visible: shareRow.current
              }

              Text {
                anchors.left: parent.left
                anchors.leftMargin: Style.space(10)
                anchors.right: parent.right
                anchors.rightMargin: Style.space(8)
                anchors.verticalCenter: parent.verticalCenter
                textFormat: Text.PlainText
                elide: Text.ElideRight
                text: strings.t("share." + shareRow.modelData)
                font.family: root.fontFamily
                font.pixelSize: Style.font.bodySmall
                color: shareRow.current ? root.menuSelectedText : root.menuText
                Accessible.ignored: true
              }

              MouseArea {
                id: shareMouse
                anchors.fill: parent
                hoverEnabled: true
                cursorShape: Qt.PointingHandCursor
                onEntered: root.shareIndex = shareRow.index
                onClicked: root.runShare(shareRow.modelData)
              }
            }
          }
        }
      }
    }
  }
}
