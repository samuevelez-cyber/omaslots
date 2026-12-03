#!/usr/bin/env node

// 0.6.2 safe storage: the setup, check, write and open scripts exported from
// NotesModel.js, run for real with sh, attacked with links, FIFOs and loose
// folders. Everything happens in mkdtemp folders under /tmp; decoys stand in
// for "an unrelated file elsewhere" and must come out byte for byte the same.

const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const vm = require("node:vm")
const { spawnSync } = require("node:child_process")

const m = {}
vm.createContext(m)
vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "NotesModel.js"), "utf8"), m, { filename: "NotesModel.js" })
const plain = (v) => JSON.parse(JSON.stringify(v))

const run = (cmd, input) => spawnSync(cmd[0], cmd.slice(1), { input: input === undefined ? "" : input, encoding: "utf8" })
const setup = (...dirs) => run(plain(m.setupCommand(dirs)))
const check = (dir, names) => run(plain(m.checkCommand(dir, names)))
// The writer, with the raw script so hostile names reach sh too.
const write = (dir, name, text) => run(["sh", "-c", m.WriteScript, "sh", dir, name, String(m.utf8Length(text))], text)
const mode = (p) => fs.lstatSync(p).mode & 0o777
const leftovers = (dir) => fs.readdirSync(dir).filter((n) => n.startsWith("."))

// A decoy outside the notes folder: content, mode and mtime must not change.
function decoy(base, name) {
  const p = path.join(base, name)
  fs.writeFileSync(p, "DECOY CONTENT, do not touch\n", { mode: 0o644 })
  fs.chmodSync(p, 0o644)
  const t = new Date("2020-01-01T00:00:00Z")
  fs.utimesSync(p, t, t)
  return p
}
function assertUntouched(p, what) {
  assert.equal(fs.readFileSync(p, "utf8"), "DECOY CONTENT, do not touch\n", what + ": decoy content unchanged")
  assert.equal(mode(p), 0o644, what + ": decoy mode unchanged")
  assert.equal(fs.statSync(p).mtimeMs, new Date("2020-01-01T00:00:00Z").getTime(), what + ": decoy never written")
}

let passed = 0
function scenario(name, fn) {
  const base = fs.mkdtempSync(path.join("/tmp", "omaslots-safe-"))
  try {
    fn(base)
    passed++
    console.log("  ok   " + name)
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
}

// (a) Normal create, save, overwrite, load.
scenario("a: create/save/overwrite/load, 600 files, 700 dir, no temp files", (base) => {
  const notes = path.join(base, "Documents", "Omaslots")
  const state = path.join(base, "state", "omarchy", "omaslots")
  let r = setup(notes, state)
  assert.equal(r.status, 0, r.stderr)
  assert.equal(mode(notes), 0o700)
  assert.equal(mode(state), 0o700)
  r = check(notes, plain(m.noteFileNames(9)))
  assert.equal(r.status, 0)
  assert.equal(plain(m.parseCheck(r.stdout, ["1.md"])).status["1.md"], "missing", "a missing note is fine")

  const body = "# note $(touch " + path.join(base, "pwned") + ") `id` 'q' \"q\" 👍 é\n"
  r = write(notes, "1.md", body)
  assert.equal(r.status, 0, r.stderr)
  assert.equal(fs.readFileSync(path.join(notes, "1.md"), "utf8"), body, "written byte for byte")
  assert.equal(mode(path.join(notes, "1.md")), 0o600)
  assert.ok(!fs.existsSync(path.join(base, "pwned")), "note text never runs")

  r = write(notes, "1.md", "second")
  assert.equal(r.status, 0, r.stderr)
  assert.equal(fs.readFileSync(path.join(notes, "1.md"), "utf8"), "second", "overwrite")
  assert.equal(mode(path.join(notes, "1.md")), 0o600)
  r = write(notes, "2.md", "")
  assert.equal(r.status, 0, "an empty note saves: " + r.stderr)
  assert.equal(fs.readFileSync(path.join(notes, "2.md"), "utf8"), "")

  r = write(state, "state.json", '{"dot":3}')
  assert.equal(r.status, 0, r.stderr)
  assert.equal(mode(path.join(state, "state.json")), 0o600)

  r = check(notes, ["1.md", "2.md"])
  const c = plain(m.parseCheck(r.stdout, ["1.md", "2.md"]))
  assert.ok(c.dirOk && c.status["1.md"] === "ok" && c.status["2.md"] === "ok", "load allowed")
  assert.equal(mode(notes), 0o700, "dir stays 700")
  assert.equal(mode(state), 0o700)
  assert.deepEqual(leftovers(notes), [], "no temp files left behind")
  assert.deepEqual(leftovers(state), [])
  // An existing private folder is accepted as is.
  assert.equal(setup(notes, state).status, 0)
})

// (b) A note that is a symlink to a decoy.
scenario("b: symlinked note is not written, chmodded, read or opened", (base) => {
  const notes = path.join(base, "notes")
  assert.equal(setup(notes).status, 0)
  const target = decoy(base, "decoy.txt")
  fs.symlinkSync(target, path.join(notes, "3.md"))

  const c = plain(m.parseCheck(check(notes, ["3.md"]).stdout, ["3.md"]))
  assert.equal(c.status["3.md"], "unsafe", "not loaded")
  const r = write(notes, "3.md", "ATTACK")
  assert.notEqual(r.status, 0, "write refused")
  assert.ok(fs.lstatSync(path.join(notes, "3.md")).isSymbolicLink(), "the link itself is left alone")
  // Open in editor: refused before omarchy-launch-editor runs.
  const o = run(plain(m.editorCommand(path.join(notes, "3.md"))))
  assert.notEqual(o.status, 0, "open refused")
  assert.ok(/not opening/.test(o.stderr))
  assertUntouched(target, "symlinked note")
  assert.deepEqual(leftovers(notes), [])
})

// (c) A dangling symlink.
scenario("c: dangling symlink: its target is never created", (base) => {
  const notes = path.join(base, "notes")
  assert.equal(setup(notes).status, 0)
  const target = path.join(base, "would-be-created.txt")
  fs.symlinkSync(target, path.join(notes, "4.md"))
  assert.equal(plain(m.parseCheck(check(notes, ["4.md"]).stdout, ["4.md"])).status["4.md"], "unsafe")
  assert.notEqual(write(notes, "4.md", "ATTACK").status, 0)
  assert.ok(!fs.existsSync(target), "dangling target not created")
  assert.deepEqual(leftovers(notes), [])
})

// (d) Symlinked folders and a symlinked state.json.
scenario("d: symlinked notes/state folders and symlinked state.json are refused", (base) => {
  for (const kind of ["notes", "state"]) {
    const decoyDir = path.join(base, kind + "-decoy")
    fs.mkdirSync(decoyDir, { mode: 0o700 })
    fs.chmodSync(decoyDir, 0o700)
    const inside = decoy(decoyDir, "1.md")
    const link = path.join(base, kind)
    fs.symlinkSync(decoyDir, link)
    const before = fs.readdirSync(decoyDir).sort()

    const s = setup(link)
    assert.notEqual(s.status, 0, kind + ": setup rejects a linked folder")
    assert.equal(s.stdout.trim(), link, kind + ": setup names it")
    assert.equal(check(link, ["1.md"]).stdout.trim(), "dir unsafe", kind + ": check rejects it")
    assert.notEqual(write(link, "1.md", "ATTACK").status, 0, kind + ": writer rejects it")
    assert.notEqual(write(link, "state.json", "{}").status, 0)
    assert.notEqual(run(plain(m.editorCommand(link + "/1.md"))).status, 0, kind + ": open rejects it")
    assert.deepEqual(fs.readdirSync(decoyDir).sort(), before, kind + ": decoy folder contents unchanged")
    assert.equal(mode(decoyDir), 0o700, kind + ": decoy folder mode unchanged")
    assertUntouched(inside, kind + " folder link")
  }
  // A real, private state folder with state.json linked to a decoy.
  const state = path.join(base, "realstate")
  assert.equal(setup(state).status, 0)
  const target = decoy(base, "decoy.json")
  fs.symlinkSync(target, path.join(state, "state.json"))
  assert.equal(plain(m.parseCheck(check(state, ["state.json"]).stdout, ["state.json"])).status["state.json"], "unsafe")
  assert.notEqual(write(state, "state.json", '{"dot":1}').status, 0)
  assertUntouched(target, "symlinked state.json")
})

// (e) A folder with the wrong mode, or not ours to trust.
scenario("e: 755 folder is rejected and left untouched", (base) => {
  const notes = path.join(base, "notes")
  fs.mkdirSync(notes)
  fs.chmodSync(notes, 0o755)
  fs.writeFileSync(path.join(notes, "1.md"), "old", { mode: 0o644 })
  fs.chmodSync(path.join(notes, "1.md"), 0o644)
  assert.notEqual(setup(notes).status, 0, "setup fails")
  assert.equal(check(notes, ["1.md"]).stdout.trim(), "dir unsafe", "nothing is read")
  assert.notEqual(write(notes, "1.md", "new").status, 0, "nothing is written")
  assert.equal(mode(notes), 0o755, "folder mode not repaired")
  assert.equal(fs.readFileSync(path.join(notes, "1.md"), "utf8"), "old")
  assert.equal(mode(path.join(notes, "1.md")), 0o644, "file mode untouched")
  assert.deepEqual(leftovers(notes), [])
  // Other wrong modes, and a file where the folder should be.
  for (const bad of [0o750, 0o711, 0o1700]) {
    fs.chmodSync(notes, bad)
    assert.notEqual(setup(notes).status, 0, "mode " + bad.toString(8) + " rejected")
  }
  const notDir = path.join(base, "file")
  fs.writeFileSync(notDir, "x")
  assert.notEqual(setup(notDir).status, 0, "a file is not a folder")
  assert.equal(fs.readFileSync(notDir, "utf8"), "x")
  assert.equal(m.setupCommand(["relative/dir"]), null, "relative folders are refused by the command builder")
  assert.notEqual(run(["sh", "-c", m.SetupScript, "sh", "relative/dir"]).status, 0, "and by the script itself")
})

// (f) Bad names, FIFOs and folders as targets.
scenario("f: names with / or .., a FIFO and a folder target are rejected", (base) => {
  const notes = path.join(base, "notes")
  assert.equal(setup(notes).status, 0)
  const outside = decoy(base, "x.md")
  for (const name of ["../x.md", "a/b.md", "..", ".", "", "/etc/passwd"]) {
    assert.notEqual(write(notes, name, "ATTACK").status, 0, "writer refuses name " + JSON.stringify(name))
    assert.equal(m.writeCommand(notes, name, ""), null, "writeCommand refuses " + JSON.stringify(name))
    assert.equal(m.checkCommand(notes, [name]), null, "checkCommand refuses " + JSON.stringify(name))
  }
  assertUntouched(outside, "../x.md")

  const fifo = path.join(notes, "5.md")
  const mk = spawnSync("mkfifo", ["-m", "600", fifo])
  assert.equal(mk.status, 0, "mkfifo available")
  assert.equal(plain(m.parseCheck(check(notes, ["5.md"]).stdout, ["5.md"])).status["5.md"], "unsafe", "FIFO not read")
  assert.notEqual(write(notes, "5.md", "ATTACK").status, 0, "FIFO not written")
  assert.ok(fs.lstatSync(fifo).isFIFO(), "FIFO left in place")

  const sub = path.join(notes, "6.md")
  fs.mkdirSync(sub)
  assert.equal(plain(m.parseCheck(check(notes, ["6.md"]).stdout, ["6.md"])).status["6.md"], "unsafe", "folder not read")
  assert.notEqual(write(notes, "6.md", "ATTACK").status, 0, "folder not written")
  assert.deepEqual(fs.readdirSync(sub), [])
  assert.notEqual(run(plain(m.editorCommand(sub))).status, 0, "open refuses a folder")
  assert.deepEqual(leftovers(notes), [])
})

// (g) A failed save leaves the previous note intact.
scenario("g: a failed save leaves the previous content intact", (base) => {
  const notes = path.join(base, "notes")
  assert.equal(setup(notes).status, 0)
  assert.equal(write(notes, "7.md", "keep me").status, 0)
  // Stdin cut short: fewer bytes than announced.
  let r = run(["sh", "-c", m.WriteScript, "sh", notes, "7.md", "999"], "trunc")
  assert.notEqual(r.status, 0, "short stdin refused")
  assert.equal(fs.readFileSync(path.join(notes, "7.md"), "utf8"), "keep me")
  assert.deepEqual(leftovers(notes), [], "its temp file is removed")
  // The folder turns unsafe between setup and the save.
  fs.chmodSync(notes, 0o755)
  r = write(notes, "7.md", "new text")
  assert.notEqual(r.status, 0)
  assert.ok(/not saved/.test(r.stderr), "a short message")
  fs.chmodSync(notes, 0o700)
  assert.equal(fs.readFileSync(path.join(notes, "7.md"), "utf8"), "keep me")
  assert.equal(mode(path.join(notes, "7.md")), 0o600)
  // Bad size argument.
  assert.notEqual(run(["sh", "-c", m.WriteScript, "sh", notes, "7.md", "x"], "a").status, 0)
  assert.equal(fs.readFileSync(path.join(notes, "7.md"), "utf8"), "keep me")
  assert.deepEqual(leftovers(notes), [])
})

console.log("safe-storage: " + passed + " scenarios passed")
