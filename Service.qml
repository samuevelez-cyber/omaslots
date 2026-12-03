import QtQuick
import QtQml
import Quickshell
import Quickshell.Io
import qs.Commons
import "NotesModel.js" as NotesModel

// Owns the notes: reads and writes ~/Documents/Omaslots/1.md … 9.md (only
// ever through storage.pl, see NotesModel "safe storage"), remembers
// which slot was open last, tracks how old each note is, and follows the
// theme's colors. 9 slots show by default, one per Ctrl/Alt+1–9 (5–9 via the
// slotCount setting); the files of hidden slots are still loaded and never
// deleted.
Item {
  id: root

  property var shell: null
  property var manifest: null

  readonly property string home: Quickshell.env("HOME") || ""
  readonly property string notesDir: home + "/Documents/Omaslots"
  readonly property string stateHome: Quickshell.env("XDG_STATE_HOME") || (home + "/.local/state")
  readonly property string stateDir: stateHome + "/omarchy/omaslots"
  readonly property string statePath: stateDir + "/state.json"
  readonly property string themeColorsPath: stateHome + "/omarchy/current/theme/colors.toml"

  // Every file that can exist, shown or not.
  readonly property int maxSlots: NotesModel.MaxSlots
  // How many slots show right now (5–9): the shell.json setting, unless a
  // session-only preview (IPC `slots N`) is set. The preview is never written
  // anywhere and is gone after `slots reset` or a shell restart.
  property int configuredSlotCount: NotesModel.DefaultSlots
  property int previewSlotCount: 0
  readonly property int slotCount: NotesModel.effectiveSlotCount(configuredSlotCount, previewSlotCount)
  // Kept for anything still reading the 0.1.0 name.
  readonly property int dotCount: slotCount

  function blank(value) {
    var list = []
    for (var i = 0; i < maxSlots; i++) list.push(value)
    return list
  }

  // notes[i] is the text of slot i+1. Replaced (never mutated) so bindings see it.
  property var notes: blank("")
  // What each file held when last read or written, so a save only happens
  // when the text really changed (a needless write would reset its age).
  property var savedText: blank("")
  property var loaded: blank(false)
  property var dirty: blank(false)
  // Per slot: the texts this service wrote recently, { text, at }, newest
  // last (NotesModel.reloadDecision). Kept after their echo arrives (a save
  // echoes more than once), so an echo is never applied.
  property var pendingWrites: blank([])
  // Per slot: when typing last reached setNote (ms). Mutated in place:
  // nothing binds to it. A file change within TypingQuietMs of a keystroke
  // is never taken; it's re-read once typing pauses (recheckTimer).
  property var typedAt: blank(0)
  property var recheckSlots: blank(false)
  // Each file's mtime in ms (0 = no file yet). The source of a note's age.
  property var mtimes: blank(0)
  // Ticks so age labels move on (now → 1m → …) without re-reading files.
  property real now: Date.now()
  // Bumps when a note changes from outside the editor (another app saved the
  // file), so an open panel knows to pick the new text up.
  property int externalRevision: 0

  // The slot last picked; currentDot keeps it inside the shown slots.
  property int storedDot: 0
  // Each slot's font, "mono" (default) or "sans", 0-based. Saved in state.json.
  property var slotFonts: NotesModel.defaultFonts()
  readonly property int currentDot: NotesModel.clampDot(storedDot, slotCount)
  property var dotColors: NotesModel.DefaultDotColors
  // Panel surfaces (background, lifted editor, dim text, …) from the theme.
  property var themePalette: NotesModel.DefaultPalette
  readonly property color currentColor: dotColors[currentDot]

  // storage.pl, the one helper every read, save, poll and editor launch goes
  // through. "" (not a local file) refuses them all.
  readonly property string helperPath: NotesModel.fileUrlToPath(String(Qt.resolvedUrl("storage.pl")))

  // dirsChecked: setup has run. dirsReady: both folders passed the anchored
  // check (every folder from / down, the last one ours with mode 700). Only
  // dirsReady lets anything be read, written or opened.
  property bool dirsChecked: false
  property bool dirsReady: false
  property bool stateLoaded: false
  // The folder setup (or a later check) refused, shown in the panel's warning.
  property string setupProblem: ""
  // Per slot: the file is a link, not a regular file of ours, or too large.
  // Never read or written.
  property var unsafeSlots: blank(false)
  // Per slot: the last save was refused or failed (the text stays unsaved).
  property var writeFailed: blank(false)
  property bool stateUnsafe: false
  property bool stateWriteFailed: false
  // Per slot: the file as last read or saved (NotesModel.fileFingerprint;
  // "" = not read yet). A poll that sees something else re-reads the slot.
  property var seen: blank("")
  // Slots to re-read; readingSlots are the ones the running read answers for.
  property var readWanted: blank(false)
  property var readingSlots: blank(false)
  // One storage process (read or poll) at a time; each answer is used before
  // the next starts.
  property bool readPending: false
  property bool pollPending: false
  property bool pollWanted: false
  // Set by the panel: polls run more often while it's open.
  property bool panelOpen: false
  // Ready once every file is read AND the saved slot is known, so the editor's
  // first load lands on the remembered slot rather than slot 1.
  readonly property bool ready: dirsReady && stateLoaded && loaded.every(function(v) { return v })

  // What isn't private or safe right now ("" when all is well), for the
  // panel's one-line warning: a folder, or the one file at fault.
  readonly property string storageProblem: {
    if (setupProblem !== "") return setupProblem
    if (dirsChecked && !dirsReady) return NotesModel.tildePath(notesDir, home)
    for (var i = 0; i < maxSlots; i++)
      if (unsafeSlots[i] || writeFailed[i]) return NotesModel.tildePath(notePath(i), home)
    if (stateUnsafe || stateWriteFailed) return NotesModel.tildePath(statePath, home)
    return ""
  }

  // A slot the panel may edit and "Open in editor" may launch.
  function isSlotSafe(index) {
    return dirsReady && !unsafeSlots[NotesModel.clampDot(index, maxSlots)]
  }

  function noteText(index) { return notes[NotesModel.clampDot(index, maxSlots)] }
  function hasText(index) { return !NotesModel.isEmptyNote(notes[NotesModel.clampDot(index, maxSlots)]) }

  // Age of slot `index` in ms, or -1 when it's empty or its age isn't known yet.
  function ageOf(index) {
    var i = NotesModel.clampDot(index, maxSlots)
    if (!hasText(i) || !mtimes[i]) return -1
    return Math.max(0, now - mtimes[i])
  }

  // The bar widget hands over its shell.json settings. Only slotCount is read.
  function configure(settings) {
    var next = NotesModel.slotCount(settings ? settings.slotCount : undefined)
    if (next !== configuredSlotCount) configuredSlotCount = next
  }

  function replaced(list, index, value) {
    var next = list.slice()
    next[index] = value
    return next
  }

  // Called by the panel on every keystroke; writes a moment after typing stops.
  function setNote(index, text) {
    var i = NotesModel.clampDot(index, maxSlots)
    var clean = NotesModel.sanitizeNote(text)
    if (clean === notes[i]) return
    typedAt[i] = Date.now()
    notes = replaced(notes, i, clean)
    dirty = replaced(dirty, i, true)
    saveTimer.restart()
  }

  function fontOf(index) {
    return NotesModel.fontMode(slotFonts[NotesModel.clampDot(index, maxSlots)])
  }

  function setFont(index, mode) {
    var i = NotesModel.clampDot(index, maxSlots)
    var next = NotesModel.fontMode(mode)
    if (slotFonts[i] === next) return
    slotFonts = replaced(slotFonts, i, next)
    stateSaveTimer.restart()
  }

  // The file behind a slot, for "Open in editor".
  function notePath(index) {
    return notesDir + "/" + (NotesModel.clampDot(index, maxSlots) + 1) + ".md"
  }

  // The "Open in editor" command for a slot (storage.pl open re-checks the
  // folder and file before the launch), or null for an unsafe slot.
  function editorCommand(index) {
    if (!isSlotSafe(index)) return null
    return NotesModel.editorCommand(helperPath, notePath(index))
  }

  function selectDot(index) {
    var i = NotesModel.clampDot(index, slotCount)
    if (i === currentDot && i === storedDot) return
    storedDot = i
    stateSaveTimer.restart()
  }

  function flushNotes() {
    if (!dirsReady) return
    var wrote = false
    var times = mtimes.slice()
    var saved = savedText.slice()
    var echoes = pendingWrites.slice()
    var still = blank(false)
    for (var i = 0; i < maxSlots; i++) {
      if (!dirty[i]) continue
      // Typed and then undone back to what's on disk: leave the file (and its age) alone.
      if (notes[i] === saved[i]) continue
      // An unsafe slot is never written; a slot whose last write is still
      // running waits for it (writeFinished saves it again). Both stay unsaved.
      var writer = writers.objectAt(i)
      var cmd = NotesModel.writeCommand(helperPath, notesDir, (i + 1) + ".md", notes[i])
      if (unsafeSlots[i] || !writer || writer.busy || !cmd) { still[i] = true; continue }
      // Remembered before the write starts: its echo can't arrive earlier.
      echoes[i] = NotesModel.rememberWrite(echoes[i], notes[i], Date.now())
      writer.startWrite(cmd, notes[i], saved[i])
      writeWatchdog.restart()
      saved[i] = notes[i]
      times[i] = Date.now()
      wrote = true
    }
    dirty = still
    if (!wrote) return
    pendingWrites = echoes
    savedText = saved
    mtimes = times
    now = Date.now()
    mtimeRefresh.restart()
  }

  function flushState() {
    if (!dirsReady || !stateLoaded || stateUnsafe) return
    if (stateWriter.busy) { stateSaveTimer.restart(); return }
    var text = NotesModel.serializeState(storedDot, slotFonts)
    var cmd = NotesModel.writeCommand(helperPath, stateDir, "state.json", text)
    if (!cmd) return
    stateWriter.startWrite(cmd, text, "")
    writeWatchdog.restart()
  }

  // A note write ended. A failed one is not saved: the text goes back to
  // unsaved (dirty) so the next flush tries again, and the panel warns.
  function writeFinished(index, exitCode, text, before) {
    if (exitCode === 0) {
      if (writeFailed[index]) writeFailed = replaced(writeFailed, index, false)
    } else {
      console.warn("omaslots: slot " + (index + 1) + " was not saved (" + notePath(index) + ")")
      writeFailed = replaced(writeFailed, index, true)
      if (savedText[index] === text) savedText = replaced(savedText, index, before)
      if (notes[index] !== savedText[index]) dirty = replaced(dirty, index, true)
    }
    // Typing that waited for this write. (After a failure the next keystroke
    // or slot switch retries; no retry loop against a folder that stays bad.)
    if (exitCode === 0 && dirty[index]) saveTimer.restart()
    mtimeRefresh.restart()
  }

  function stateWriteFinished(exitCode) {
    stateWriteFailed = exitCode !== 0
    if (stateWriteFailed) console.warn("omaslots: state was not saved (" + statePath + ")")
  }

  // A note save landed: remember what the file is now, so the next poll
  // doesn't take our own save for an outside change. (If a poll sees it
  // first, the re-read is an echo and reloadDecision ignores it, as before.)
  function noteWritten(index, raw) {
    var f = NotesModel.parseWritten(raw)
    if (!f) return
    seen = replaced(seen, index, NotesModel.fileFingerprint(f))
    mtimes = replaced(mtimes, index, f.mtime)
  }

  // Writes that hang (stdin never closed) are stopped and count as failed.
  function stopStuckWrites() {
    var limit = Date.now() - 4500
    var again = false
    for (var i = 0; i < maxSlots; i++) {
      var w = writers.objectAt(i)
      if (!w || !w.busy) continue
      if (w.startedAt < limit) w.abort(); else again = true
    }
    if (stateWriter.busy) { if (stateWriter.startedAt < limit) stateWriter.abort(); else again = true }
    if (again) writeWatchdog.restart()
  }

  // Re-read slot `index` from disk. storage.pl checks the folder and file
  // again on every read (anchored walk, no-follow open, the opened file
  // checked): a link swapped in after the last check is never followed.
  function requestReload(index) {
    readWanted = replaced(readWanted, index, true)
    runRead()
  }

  function storageBusy() {
    return readPending || pollPending || notesReader.running || notesPoll.running
  }

  // The slots in readWanted, all in one `read`. Slot switching never reads:
  // it only shows what's already in memory.
  function runRead() {
    if (!dirsReady || storageBusy()) return   // picked up by storageIdle
    var wanted = readWanted
    var names = []
    for (var i = 0; i < maxSlots; i++) if (wanted[i] && !unsafeSlots[i]) names.push((i + 1) + ".md")
    readWanted = blank(false)
    if (!names.length) return
    var cmd = NotesModel.readCommand(helperPath, notesDir, names)
    if (!cmd) return
    readingSlots = wanted
    readPending = true
    notesReader.command = cmd
    notesReader.running = true
  }

  // A cheap `stat` of all nine files: ages, and which files changed since
  // they were last read or saved (those are re-read).
  function runPoll() {
    if (!dirsReady) return
    if (storageBusy()) { pollWanted = true; return }
    pollWanted = false
    pollPending = true
    notesPoll.running = true
  }

  // A read or poll finished: start what waited for it.
  function storageIdle() {
    if (!dirsReady || storageBusy()) return
    if (readWanted.some(function(v) { return v })) runRead()
    else if (pollWanted) runPoll()
  }

  function refuseNotesDir() {
    console.warn("omaslots: " + notesDir + " is no longer a private folder; notes are not read or saved")
    setupProblem = NotesModel.tildePath(notesDir, home)
    dirsReady = false
  }

  function takeRead(raw) {
    var names = NotesModel.noteFileNames(maxSlots)
    var wanted = readingSlots
    readingSlots = blank(false)
    readPending = false
    var result = NotesModel.parseStorage(raw, names)
    if (!result.dirOk) { refuseNotesDir(); return }
    var marks = seen.slice()
    var times = mtimes.slice()
    var take = []
    for (var i = 0; i < maxSlots; i++) {
      if (!wanted[i] || unsafeSlots[i]) continue
      var f = result.files[names[i]]
      marks[i] = NotesModel.fileFingerprint(f)
      if (f.status !== "ok" && f.status !== "missing") {
        console.warn("omaslots: " + notePath(i) + (f.status === "toolarge"
          ? " is too large; not reading or saving it"
          : " is a link or not a regular file of yours; not reading or saving it"))
        unsafeSlots = replaced(unsafeSlots, i, true)
        if (!loaded[i]) loaded = replaced(loaded, i, true)
        continue
      }
      times[i] = f.status === "ok" ? f.mtime : 0
      take.push(i)
    }
    seen = marks
    mtimes = times
    // A missing file reads as empty, as a failed load did before.
    for (var k = 0; k < take.length; k++) takeLoaded(take[k], result.files[names[take[k]]].text)
    Qt.callLater(storageIdle)
  }

  function takePoll(raw) {
    var names = NotesModel.noteFileNames(maxSlots)
    pollPending = false
    var result = NotesModel.parseStorage(raw, names)
    if (!result.dirOk) { refuseNotesDir(); return }
    var times = mtimes.slice()
    var wanted = readWanted.slice()
    var changed = false
    for (var i = 0; i < maxSlots; i++) {
      var f = result.files[names[i]]
      times[i] = f.status === "ok" ? f.mtime : 0
      // Not read yet (its first read is on the way), never read again, or
      // our own save still running (its result is recorded by noteWritten).
      if (unsafeSlots[i] || seen[i] === "") continue
      var w = writers.objectAt(i)
      if (w && w.busy) continue
      if (NotesModel.fileFingerprint(f) !== seen[i]) { wanted[i] = true; changed = true }
    }
    mtimes = times
    now = Date.now()
    if (changed) readWanted = wanted
    Qt.callLater(storageIdle)
  }

  // state.json is read once, at start.
  function takeState(raw) {
    var result = NotesModel.parseStorage(raw, ["state.json"])
    var f = result.files["state.json"]
    if (result.dirOk && f.status === "ok") {
      // {"dot":N} (0.3.0) or {"dot":N,"fonts":{"4":"sans"}}; see NotesModel.parseState.
      var saved = NotesModel.parseState(f.text)
      storedDot = saved.dot
      slotFonts = saved.fonts
    } else if (!(result.dirOk && f.status === "missing")) {
      console.warn("omaslots: " + statePath + " (or its folder) is a link or not private; state is not read or saved")
      stateUnsafe = true
    }
    stateLoaded = true
  }

  // Re-read file ages (on load, when a file changes, and when the panel
  // opens). The same poll notices outside changes.
  function refreshAges() {
    now = Date.now()
    if (dirsReady) runPoll()
  }

  // A file finished loading (at start, or after another program changed it).
  // Only a real outside edit, with no newer typing, ever replaces a note; our
  // own writes coming back (even late, out of order) are ignored. See
  // NotesModel.reloadDecision for the race this closes.
  function takeLoaded(index, text) {
    var clean = NotesModel.sanitizeNote(text)
    var first = !loaded[index]
    if (first) loaded = replaced(loaded, index, true)
    mtimeRefresh.restart()
    var plan = NotesModel.reloadDecision(clean, notes[index], dirty[index], pendingWrites[index],
      { now: Date.now(), typedAt: first ? 0 : typedAt[index] })
    pendingWrites = replaced(pendingWrites, index, plan.pending)
    if (plan.action === "echo") return
    if (plan.recheck) {
      // Typed a moment ago: not now. Read the file again once typing pauses.
      recheckSlots[index] = true
      recheckTimer.restart()
      return
    }
    if (savedText[index] !== clean) savedText = replaced(savedText, index, clean)
    if (plan.action !== "take") return
    notes = replaced(notes, index, clean)
    if (!first) externalRevision++
  }

  // True when `text` is one of this service's recent writes to slot `index`
  // (the panel's echo check asks before it touches the editor).
  function isOwnWrite(index, text) {
    var i = NotesModel.clampDot(index, maxSlots)
    return NotesModel.isOwnWrite(pendingWrites[i], text, Date.now())
  }

  function recheck() {
    var again = false
    for (var i = 0; i < maxSlots; i++) {
      if (!recheckSlots[i]) continue
      if (Date.now() - typedAt[i] < NotesModel.TypingQuietMs) { again = true; continue }
      recheckSlots[i] = false
      requestReload(i)
    }
    if (again) recheckTimer.restart()
  }

  // Notes and state are private: both folders must be real, owner-only (700)
  // directories of this user under folders only root or the user can change,
  // created only when absent and never repaired or followed (storage.pl
  // setup). Files are written 600 from the start by storage.pl write; no
  // mode is changed by path, and no FileView ever opens a note or state.json
  // (0.6.3: they open by path; storage.pl opens relative to the checked folder).

  Component.onCompleted: {
    if (helperPath === "") console.warn("omaslots: storage.pl not found as a local file; notes are not read or saved")
    dirsProcess.running = true
  }
  // A shell restart or reload shouldn't lose the last half-second of typing.
  Component.onDestruction: flushNotes()

  // Asked to open or close when the shell API isn't there to go through (the
  // bar widget listens for these).
  signal openRequested()
  signal closeRequested()
  signal toggleRequested()

  // Commands for keybindings and scripts:
  //   omarchy-shell s.omaslots open      open the panel
  //   omarchy-shell s.omaslots close     close it
  //   omarchy-shell s.omaslots toggle    open or close it
  //   omarchy-shell s.omaslots dot 3     select slot 3; the editor loads its text
  //   omarchy-shell s.omaslots get 3     print slot 3's text
  //   omarchy-shell s.omaslots slots 7   preview 7 slots this session (reset: back)
  ShellIpc {
    target: "s.omaslots"
    function open(): string {
      if (!(root.shell && typeof root.shell.summon === "function" && root.shell.summon("s.omaslots")))
        root.openRequested()
      return "open"
    }
    function close(): string {
      if (!(root.shell && typeof root.shell.hide === "function" && root.shell.hide("s.omaslots")))
        root.closeRequested()
      return "closed"
    }
    function dot(number: int): string {
      // What was typed in the old slot is saved first; the panel then reloads
      // the editor from the new slot (Panel.onDotChanged).
      root.flushNotes()
      root.selectDot(number - 1)
      return String(root.currentDot + 1)
    }
    function get(number: int): string { return root.noteText(number - 1) }
    function toggle(): string {
      root.toggleRequested()
      return "toggled"
    }
    // Session-only: overrides slotCount until `slots reset` or a shell
    // restart. Nothing is written to shell.json or state.json. Typing in the
    // current slot is saved first, in case the preview hides it.
    function slots(value: string): string {
      var plan = NotesModel.parseSlotsArg(value)
      if (plan.action === "error") return "usage: slots <5-9|reset> (now " + root.slotCount + ")"
      root.flushNotes()
      root.previewSlotCount = plan.action === "set" ? plan.count : 0
      return String(root.slotCount) + (root.previewSlotCount > 0 ? " (preview)" : "")
    }
  }

  Timer {
    id: saveTimer
    interval: 400
    onTriggered: root.flushNotes()
  }

  Timer {
    id: recheckTimer
    interval: NotesModel.TypingQuietMs
    onTriggered: root.recheck()
  }

  Timer {
    id: stateSaveTimer
    interval: 300
    onTriggered: root.flushState()
  }

  Timer {
    id: mtimeRefresh
    interval: 200
    onTriggered: root.refreshAges()
  }

  // Age labels only change by the minute.
  Timer {
    interval: 30000
    running: true
    repeat: true
    onTriggered: root.now = Date.now()
  }

  // Folder setup. Until it passes, nothing is read and every save is
  // refused; a failure is logged and shown in the panel.
  Process {
    id: dirsProcess
    command: NotesModel.setupCommand(root.helperPath, [root.notesDir, root.stateDir]) || ["false"]
    stdout: StdioCollector {
      // The folder it refused, if any.
      onStreamFinished: {
        var bad = text.split("\n")[0]
        if (bad !== "") root.setupProblem = NotesModel.tildePath(bad, root.home)
      }
    }
    onExited: function(exitCode) {
      root.dirsReady = exitCode === 0
      root.dirsChecked = true
      if (!root.dirsReady) {
        console.warn("omaslots: " + root.notesDir + " and " + root.stateDir
          + " must be real, owner-only (700) folders of yours; notes are not read or saved")
        return
      }
      // All nine notes in one read, and state.json once.
      root.readWanted = root.blank(true)
      root.runRead()
      stateReader.running = true
    }
  }

  // `storage.pl read` of the slots in readWanted (runRead sets the command):
  // every read re-checks the folder and opens and checks the file itself.
  Process {
    id: notesReader
    command: ["false"]
    stdout: StdioCollector {
      onStreamFinished: root.takeRead(text)
    }
    onExited: Qt.callLater(root.storageIdle)
  }

  // `storage.pl stat` of all nine files: ages and change detection, without
  // opening anything. Replaces the FileView watchers (they open by path).
  Process {
    id: notesPoll
    command: NotesModel.statCommand(root.helperPath, root.notesDir, NotesModel.noteFileNames(root.maxSlots)) || ["false"]
    stdout: StdioCollector {
      onStreamFinished: root.takePoll(text)
    }
    onExited: Qt.callLater(root.storageIdle)
  }

  // Every 1.5 s while the panel is open, every 5 s while it's closed. A tick
  // while a read or poll is still running is skipped (never two at a time).
  Timer {
    id: pollTimer
    interval: root.panelOpen ? 1500 : 5000
    running: root.dirsReady
    repeat: true
    onTriggered: if (!root.storageBusy()) root.runPoll()
  }

  Process {
    id: stateReader
    command: NotesModel.readCommand(root.helperPath, root.stateDir, ["state.json"]) || ["false"]
    stdout: StdioCollector {
      onStreamFinished: root.takeState(text)
    }
  }

  // The hardened save (storage.pl write), text on stdin. `busy` is one write
  // from start to its end (exit, or stopped by the watchdog). A successful
  // save prints the new file's facts (`reported`).
  component SafeWriter: Process {
    id: safeWriter
    signal reported(string out)
    property bool busy: false
    property real startedAt: 0
    property string payload: ""
    property string carried: ""
    property string previous: ""
    signal done(int exitCode, string text, string before)
    stdinEnabled: true
    function startWrite(cmd, text, before) {
      command = cmd
      payload = text
      carried = text
      previous = before
      startedAt = Date.now()
      busy = true
      stdinEnabled = true
      running = true
    }
    function finish(code) {
      if (!busy) return
      busy = false
      done(code, carried, previous)
    }
    function abort() {
      running = false
      finish(1)
    }
    onStarted: {
      write(payload)
      payload = ""
      stdinEnabled = false
    }
    onExited: function(exitCode) { finish(exitCode) }
    stdout: StdioCollector {
      onStreamFinished: if (text.trim() !== "") safeWriter.reported(text)
    }
    stderr: StdioCollector {
      onStreamFinished: if (text.trim() !== "") console.warn(text.trim())
    }
  }

  Instantiator {
    id: writers
    model: root.maxSlots
    delegate: SafeWriter {
      required property int index
      onDone: function(exitCode, text, before) { root.writeFinished(index, exitCode, text, before) }
      onReported: function(out) { root.noteWritten(index, out) }
    }
  }

  SafeWriter {
    id: stateWriter
    onDone: function(exitCode, text, before) { root.stateWriteFinished(exitCode) }
  }

  Timer {
    id: writeWatchdog
    interval: 5000
    onTriggered: root.stopStuckWrites()
  }

  // Slot colors and panel surfaces come from the theme's colors.toml. A theme
  // switch changes the shell's own colors first, which is the cue to re-read.
  FileView {
    id: themeFile
    path: root.themeColorsPath
    watchChanges: false
    printErrors: false
    onLoaded: {
      var raw = text()
      root.dotColors = NotesModel.parseThemeColors(raw)
      root.themePalette = NotesModel.parseThemePalette(raw)
    }
    onLoadFailed: {
      root.dotColors = NotesModel.DefaultDotColors
      root.themePalette = NotesModel.DefaultPalette
    }
  }

  Connections {
    target: Color
    function onAccentChanged() { themeReload.restart() }
    function onBackgroundChanged() { themeReload.restart() }
    function onForegroundChanged() { themeReload.restart() }
  }

  Timer {
    id: themeReload
    interval: 150
    onTriggered: themeFile.reload()
  }
}
