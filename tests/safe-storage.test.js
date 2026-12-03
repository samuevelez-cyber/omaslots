#!/usr/bin/env node

// 0.6.3 safe storage: storage.pl run for real with perl, attacked with
// links, FIFOs, loose or linked ancestor folders, and files or folders
// swapped in the middle of a read or save (OMASLOTS_TEST_PAUSE).
//
// /tmp is world-writable, so the helper rightly refuses anything under it.
// Every test tree is a mkdtemp folder under ~/.cache instead (created 700 if
// missing); if ~/.cache's own ancestors fail the rule, the tests are skipped
// with a message rather than loosening anything. Decoys stand in for "an
// unrelated file elsewhere" and must come out byte for byte the same. Every
// tree is removed at the end. "Open in editor" runs a fake
// omarchy-launch-editor from the tree (first in PATH) that only logs its
// arguments, so no real editor is ever started.

const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const vm = require("node:vm")
const { spawn, spawnSync } = require("node:child_process")

const m = {}
vm.createContext(m)
vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "NotesModel.js"), "utf8"), m, { filename: "NotesModel.js" })
const plain = (v) => JSON.parse(JSON.stringify(v))

const HELPER = path.resolve(__dirname, "..", "storage.pl")
const UID = process.getuid()

const perl = spawnSync("perl", ["-e", "print 1"], { encoding: "utf8" })
assert.equal(perl.stdout, "1", "perl runs (it is a hard dependency of Omarchy)")

// ---------------------------------------------------------------- test root

// The same rule storage.pl applies to every folder above the notes folder.
function ancestorProblem(dir) {
  let p = path.resolve(dir)
  for (;;) {
    let st
    try { st = fs.lstatSync(p) } catch (e) { return p + ": " + e.code }
    if (!st.isDirectory()) return p + ": not a real directory"
    if (st.uid !== 0 && st.uid !== UID) return p + ": owned by uid " + st.uid
    if (st.mode & 0o022) return p + ": writable by group or others"
    const up = path.dirname(p)
    if (up === p) return ""
    p = up
  }
}

const CACHE = path.join(os.homedir(), ".cache")
try { fs.lstatSync(CACHE) } catch (e) {
  if (e.code !== "ENOENT") throw e
  fs.mkdirSync(CACHE, { mode: 0o700 })
}
{
  const why = ancestorProblem(CACHE)
  if (why) {
    console.log("safe-storage: SKIPPED. The test folder " + CACHE + " fails storage.pl's ancestor rule ("
      + why + "), so no test tree can pass it. Nothing was loosened; fix that folder to run these tests.")
    process.exit(0)
  }
}

// ---------------------------------------------------------------- helpers

let BASE = ""

function envFor(extra) {
  const env = Object.assign({}, process.env)
  delete env.OMASLOTS_TEST_DENY_UID
  delete env.OMASLOTS_TEST_PAUSE
  env.PATH = path.join(BASE, "bin") + ":" + (process.env.PATH || "/usr/bin:/bin")
  env.OMASLOTS_FAKE_EDITOR_LOG = path.join(BASE, "editor.log")
  return Object.assign(env, extra || {})
}

function runCmd(cmd, input, extraEnv) {
  assert.ok(Array.isArray(cmd), "a command was built")
  return spawnSync(cmd[0], cmd.slice(1), {
    input: input === undefined ? "" : input, encoding: "utf8", env: envFor(extraEnv), timeout: 20000
  })
}
const helper = (args, input, extraEnv) => runCmd(["perl", "--", HELPER].concat(args), input, extraEnv)
const setup = (...dirs) => helper(["setup"].concat(dirs))
const read = (dir, names, env) => helper(["read", dir].concat(names), "", env)
const statOf = (dir, names, env) => helper(["stat", dir].concat(names), "", env)
const write = (dir, name, text, env) => helper(["write", dir, name, String(Buffer.byteLength(text, "utf8"))], text, env)
const openIn = (dir, name) => helper(["open", dir, name])
const json = (r) => JSON.parse(r.stdout)
const mode = (p) => fs.lstatSync(p).mode & 0o7777
const leftovers = (dir) => fs.readdirSync(dir).filter((n) => n.startsWith("."))
const editorLog = () => path.join(BASE, "editor.log")

function mkfifo(p) {
  const r = spawnSync("mkfifo", ["-m", "600", p])
  assert.equal(r.status, 0, "mkfifo available")
  return p
}

function privateDir(p, m0) {
  fs.mkdirSync(p, { mode: 0o700 })
  fs.chmodSync(p, m0 === undefined ? 0o700 : m0)
  return p
}

function note(p, text) {
  fs.writeFileSync(p, text, { mode: 0o600 })
  fs.chmodSync(p, 0o600)
  return p
}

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
function assertNoText(r, what) {
  assert.ok(!/DECOY|SWAPPED/.test(r.stdout), what + ": no decoy text emitted")
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Runs the helper with OMASLOTS_TEST_PAUSE=fifo; once it is waiting at the
// pause, runs `during` (the swap), then lets it continue.
async function pausedRun(args, input, fifo, during) {
  const child = spawn("perl", ["--", HELPER].concat(args), {
    env: envFor({ OMASLOTS_TEST_PAUSE: fifo }), stdio: ["pipe", "pipe", "pipe"]
  })
  let stdout = ""
  let stderr = ""
  let exited = false
  child.stdout.setEncoding("utf8")
  child.stdout.on("data", (d) => { stdout += d })
  child.stderr.setEncoding("utf8")
  child.stderr.on("data", (d) => { stderr += d })
  child.stdin.on("error", () => {})
  const done = new Promise((resolve) => child.on("close", (code) => { exited = true; resolve(code) }))
  child.stdin.end(input || "")
  let fd = -1
  const deadline = Date.now() + 15000
  while (fd < 0 && !exited) {
    try {
      fd = fs.openSync(fifo, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK)
    } catch (e) {
      if (e.code !== "ENXIO") throw e
      if (Date.now() > deadline) { child.kill(); throw new Error("the helper never reached the pause") }
      await sleep(10)
    }
  }
  const paused = fd >= 0
  if (paused) {
    try { during() } finally {
      fs.writeSync(fd, "go\n")
      fs.closeSync(fd)
    }
  }
  const status = await done
  return { status, stdout, stderr, paused }
}

const scenarios = []
function scenario(name, fn) { scenarios.push([name, fn]) }

// ---------------------------------------------------------------- scenarios

// (a) Normal setup, save, read, overwrite, stat.
scenario("a: setup/write/read/overwrite/stat round trip, UTF-8, 600 files, 700 dirs, no temp files", (base) => {
  const notes = path.join(base, "Documents", "Omaslots")
  const state = path.join(base, "state", "omarchy", "omaslots")
  let r = runCmd(plain(m.setupCommand(HELPER, [notes, state])))
  assert.equal(r.status, 0, r.stderr)
  assert.equal(mode(notes), 0o700)
  assert.equal(mode(state), 0o700)

  const names = plain(m.noteFileNames(9))
  r = runCmd(plain(m.readCommand(HELPER, notes, names)))
  assert.equal(r.status, 0, r.stderr)
  let out = json(r)
  assert.equal(out.dir, "ok")
  for (const n of names) assert.equal(out.files[n].status, "missing", "a missing note is fine: " + n)

  const body = "# note $(touch " + path.join(base, "pwned") + ") `id` 'q' \"q\" 👍 é ü 中文\nline 2\n"
  r = runCmd(plain(m.writeCommand(HELPER, notes, "1.md", body)), body)
  assert.equal(r.status, 0, r.stderr)
  const wrote = plain(m.parseWritten(r.stdout))
  assert.ok(wrote, "a save reports the new file")
  const p1 = path.join(notes, "1.md")
  assert.equal(fs.readFileSync(p1, "utf8"), body, "written byte for byte")
  assert.equal(mode(p1), 0o600)
  assert.ok(!fs.existsSync(path.join(base, "pwned")), "note text never runs")

  r = read(notes, ["1.md"])
  assert.equal(r.status, 0, r.stderr)
  const got = plain(m.parseStorage(r.stdout, ["1.md"])).files["1.md"]
  const st = fs.lstatSync(p1)
  assert.equal(got.status, "ok")
  assert.equal(got.text, body, "read back exactly, UTF-8 intact")
  assert.equal(got.size, Buffer.byteLength(body, "utf8"))
  assert.equal(got.ino, st.dev + ":" + st.ino)
  assert.ok(Math.abs(got.mtime - Math.floor(st.mtimeMs)) < 1000, "mtime in ms")
  assert.equal(m.fileFingerprint(got), m.fileFingerprint(wrote), "the save reports what a read then sees")

  r = statOf(notes, ["1.md", "2.md"])
  assert.equal(r.status, 0, r.stderr)
  assert.equal(json(r).files["1.md"].text, undefined, "stat never carries text")
  const polled = plain(m.parseStorage(r.stdout, ["1.md", "2.md"]))
  assert.equal(m.fileFingerprint(polled.files["1.md"]), m.fileFingerprint(got), "stat and read agree")
  assert.equal(polled.files["2.md"].status, "missing")

  r = write(notes, "1.md", "second")
  assert.equal(r.status, 0, r.stderr)
  assert.equal(fs.readFileSync(p1, "utf8"), "second", "overwrite")
  assert.equal(mode(p1), 0o600)
  const again = plain(m.parseStorage(statOf(notes, ["1.md"]).stdout, ["1.md"])).files["1.md"]
  assert.notEqual(m.fileFingerprint(again), m.fileFingerprint(got), "an overwrite is seen as a change")
  assert.equal(json(read(notes, ["1.md"])).files["1.md"].text, "second")

  r = write(notes, "2.md", "")
  assert.equal(r.status, 0, "an empty note saves: " + r.stderr)
  assert.equal(fs.readFileSync(path.join(notes, "2.md"), "utf8"), "")
  assert.equal(json(read(notes, ["2.md"])).files["2.md"].text, "")

  // Invalid UTF-8 shows as U+FFFD, as before.
  fs.writeFileSync(path.join(notes, "3.md"), Buffer.from([0x61, 0xff, 0x62]), { mode: 0o600 })
  assert.equal(json(read(notes, ["3.md"])).files["3.md"].text, "a�b")
  // Too large: reported, never cut short.
  note(path.join(notes, "4.md"), "a".repeat(4 * 1024 * 1024 + 1))
  const big = json(read(notes, ["4.md"])).files["4.md"]
  assert.equal(big.status, "toolarge")
  assert.equal(big.text, undefined)

  r = write(state, "state.json", '{"dot":3}')
  assert.equal(r.status, 0, r.stderr)
  assert.equal(mode(path.join(state, "state.json")), 0o600)
  assert.equal(json(read(state, ["state.json"])).files["state.json"].text, '{"dot":3}')

  assert.equal(mode(notes), 0o700, "dir stays 700")
  assert.equal(mode(state), 0o700)
  assert.deepEqual(leftovers(notes), [], "no temp files left behind")
  assert.deepEqual(leftovers(state), [])
  // An existing private folder is accepted as is (with or without a trailing /).
  assert.equal(setup(notes, state).status, 0)
  assert.equal(setup(notes + "/").status, 0)
})

// (b) A note that is a symlink to a decoy.
scenario("b: symlinked note is not read, written or opened", (base) => {
  const notes = path.join(base, "notes")
  assert.equal(setup(notes).status, 0)
  const target = decoy(base, "decoy.txt")
  fs.symlinkSync(target, path.join(notes, "3.md"))

  let r = read(notes, ["3.md"])
  assert.equal(r.status, 0)
  assert.equal(json(r).files["3.md"].status, "unsafe", "not loaded")
  assert.equal(json(r).files["3.md"].text, undefined)
  assertNoText(r, "read")
  assert.equal(json(statOf(notes, ["3.md"])).files["3.md"].status, "unsafe", "stat says so too")
  r = write(notes, "3.md", "ATTACK")
  assert.notEqual(r.status, 0, "write refused")
  assert.ok(fs.lstatSync(path.join(notes, "3.md")).isSymbolicLink(), "the link itself is left alone")
  r = runCmd(plain(m.editorCommand(HELPER, path.join(notes, "3.md"))))
  assert.notEqual(r.status, 0, "open refused")
  assert.ok(/not opening/.test(r.stderr))
  assert.ok(!fs.existsSync(editorLog()), "the editor never ran")
  assertUntouched(target, "symlinked note")
  assert.deepEqual(leftovers(notes), [])

  // A real note opens (in the fake editor), by its absolute path.
  assert.equal(write(notes, "2.md", "hello").status, 0)
  r = openIn(notes, "2.md")
  assert.equal(r.status, 0, r.stderr)
  assert.equal(fs.readFileSync(editorLog(), "utf8"), path.join(notes, "2.md") + "\n")
})

// (c) A dangling symlink.
scenario("c: dangling symlink: its target is never created", (base) => {
  const notes = path.join(base, "notes")
  assert.equal(setup(notes).status, 0)
  const target = path.join(base, "would-be-created.txt")
  fs.symlinkSync(target, path.join(notes, "4.md"))
  assert.equal(json(read(notes, ["4.md"])).files["4.md"].status, "unsafe")
  assert.notEqual(write(notes, "4.md", "ATTACK").status, 0)
  assert.notEqual(openIn(notes, "4.md").status, 0)
  assert.ok(!fs.existsSync(target), "dangling target not created")
  assert.deepEqual(leftovers(notes), [])
})

// (d) Symlinked folders and a symlinked state.json.
scenario("d: symlinked notes/state folders and symlinked state.json are refused", (base) => {
  for (const kind of ["notes", "state"]) {
    const decoyDir = privateDir(path.join(base, kind + "-decoy"))
    const inside = decoy(decoyDir, "1.md")
    const link = path.join(base, kind)
    fs.symlinkSync(decoyDir, link)
    const before = fs.readdirSync(decoyDir).sort()

    const s = setup(link)
    assert.notEqual(s.status, 0, kind + ": setup rejects a linked folder")
    assert.equal(s.stdout.trim(), link, kind + ": setup names it")
    let r = read(link, ["1.md"])
    assert.equal(r.status, 1, kind + ": read rejects it")
    assert.equal(json(r).dir, "unsafe")
    assertNoText(r, kind)
    assert.equal(json(statOf(link, ["1.md"])).dir, "unsafe")
    assert.notEqual(write(link, "1.md", "ATTACK").status, 0, kind + ": writer rejects it")
    assert.notEqual(write(link, "state.json", "{}").status, 0)
    assert.notEqual(openIn(link, "1.md").status, 0, kind + ": open rejects it")
    assert.deepEqual(fs.readdirSync(decoyDir).sort(), before, kind + ": decoy folder contents unchanged")
    assert.equal(mode(decoyDir), 0o700, kind + ": decoy folder mode unchanged")
    assertUntouched(inside, kind + " folder link")
  }
  assert.ok(!fs.existsSync(editorLog()), "the editor never ran")
  // A real, private state folder with state.json linked to a decoy.
  const state = path.join(base, "realstate")
  assert.equal(setup(state).status, 0)
  const target = decoy(base, "decoy.json")
  fs.symlinkSync(target, path.join(state, "state.json"))
  const r = read(state, ["state.json"])
  assert.equal(json(r).files["state.json"].status, "unsafe")
  assertNoText(r, "state.json")
  assert.notEqual(write(state, "state.json", '{"dot":1}').status, 0)
  assertUntouched(target, "symlinked state.json")
})

// (e) The folder itself with the wrong mode.
scenario("e: a final folder that isn't exactly 700 is refused and not repaired", (base) => {
  const notes = privateDir(path.join(base, "notes"), 0o755)
  fs.writeFileSync(path.join(notes, "1.md"), "old", { mode: 0o644 })
  fs.chmodSync(path.join(notes, "1.md"), 0o644)
  assert.notEqual(setup(notes).status, 0, "setup fails")
  const r = read(notes, ["1.md"])
  assert.equal(json(r).dir, "unsafe", "nothing is read")
  assert.ok(!/old/.test(r.stdout))
  assert.notEqual(write(notes, "1.md", "new").status, 0, "nothing is written")
  assert.equal(mode(notes), 0o755, "folder mode not repaired")
  assert.equal(fs.readFileSync(path.join(notes, "1.md"), "utf8"), "old")
  assert.equal(mode(path.join(notes, "1.md")), 0o644, "file mode untouched")
  assert.deepEqual(leftovers(notes), [])
  for (const bad of [0o750, 0o711, 0o1700, 0o500]) {
    fs.chmodSync(notes, bad)
    assert.notEqual(setup(notes).status, 0, "mode " + bad.toString(8) + " rejected")
    assert.equal(json(read(notes, ["1.md"])).dir, "unsafe")
    assert.equal(mode(notes), bad, "mode " + bad.toString(8) + " left as it was")
  }
  fs.chmodSync(notes, 0o700)
  const notDir = path.join(base, "file")
  fs.writeFileSync(notDir, "x")
  assert.notEqual(setup(notDir).status, 0, "a file is not a folder")
  assert.equal(fs.readFileSync(notDir, "utf8"), "x")
  assert.equal(m.setupCommand(HELPER, ["relative/dir"]), null, "relative folders are refused by the command builder")
  assert.notEqual(helper(["setup", "relative/dir"]).status, 0, "and by the helper itself")
  assert.ok(!fs.existsSync(path.join(process.cwd(), "relative")), "nothing created relative to the cwd")
  assert.notEqual(setup(path.join(base, "x") + "/./notes").status, 0, "'.' parts are refused")
  assert.notEqual(setup(base + "/x/../notes2").status, 0, "'..' parts are refused")
  assert.ok(!fs.existsSync(path.join(base, "x")) && !fs.existsSync(path.join(base, "notes2")))
})

// (f) Bad names, FIFOs and folders as targets.
scenario("f: bad names, a FIFO and a folder as the target are refused", (base) => {
  const notes = path.join(base, "notes")
  assert.equal(setup(notes).status, 0)
  const outside = decoy(base, "x.md")
  for (const name of ["../x.md", "a/b.md", "..", ".", "", "/etc/passwd", "10.md", "1.md\n", ".1.md"]) {
    assert.notEqual(write(notes, name, "ATTACK").status, 0, "writer refuses name " + JSON.stringify(name))
    const r = read(notes, [name])
    assert.notEqual(r.status, 0, "reader refuses name " + JSON.stringify(name))
    assert.equal(r.stdout, "", "and prints nothing")
    assert.equal(m.writeCommand(HELPER, notes, name, ""), null, "writeCommand refuses " + JSON.stringify(name))
    assert.equal(m.readCommand(HELPER, notes, [name]), null, "readCommand refuses " + JSON.stringify(name))
  }
  assert.notEqual(openIn(notes, "state.json").status, 0, "open is for notes only")
  assertUntouched(outside, "../x.md")
  assert.deepEqual(fs.readdirSync(notes), [], "nothing created")

  const fifo = mkfifo(path.join(notes, "5.md"))
  let r = read(notes, ["5.md"])
  assert.equal(r.status, 0, "a FIFO never blocks the reader")
  assert.equal(json(r).files["5.md"].status, "unsafe", "FIFO not read")
  assert.notEqual(write(notes, "5.md", "ATTACK").status, 0, "FIFO not written")
  assert.notEqual(openIn(notes, "5.md").status, 0, "FIFO not opened")
  assert.ok(fs.lstatSync(fifo).isFIFO(), "FIFO left in place")

  const sub = path.join(notes, "6.md")
  fs.mkdirSync(sub)
  assert.equal(json(read(notes, ["6.md"])).files["6.md"].status, "unsafe", "folder not read")
  assert.notEqual(write(notes, "6.md", "ATTACK").status, 0, "folder not written")
  assert.deepEqual(fs.readdirSync(sub), [])
  assert.notEqual(openIn(notes, "6.md").status, 0, "open refuses a folder")
  assert.ok(!fs.existsSync(editorLog()), "the editor never ran")
  assert.deepEqual(leftovers(notes), [])
})

// (g) A failed save leaves the previous note intact.
scenario("g: a failed save leaves the previous content intact", (base) => {
  const notes = path.join(base, "notes")
  assert.equal(setup(notes).status, 0)
  const p7 = path.join(notes, "7.md")
  assert.equal(write(notes, "7.md", "keep me").status, 0)
  let r = helper(["write", notes, "7.md", "999"], "trunc")
  assert.notEqual(r.status, 0, "short stdin refused")
  assert.ok(/not saved/.test(r.stderr), "a short message")
  assert.equal(fs.readFileSync(p7, "utf8"), "keep me")
  r = helper(["write", notes, "7.md", "2"], "trunc")
  assert.notEqual(r.status, 0, "longer stdin than announced refused")
  assert.equal(fs.readFileSync(p7, "utf8"), "keep me")
  assert.deepEqual(leftovers(notes), [], "no temp file left")
  // The folder turns unsafe between setup and the save.
  fs.chmodSync(notes, 0o755)
  r = write(notes, "7.md", "new text")
  assert.notEqual(r.status, 0)
  assert.ok(/not saved/.test(r.stderr))
  fs.chmodSync(notes, 0o700)
  assert.equal(fs.readFileSync(p7, "utf8"), "keep me")
  assert.equal(mode(p7), 0o600)
  for (const size of ["x", "", "-1", "1e3"]) {
    assert.notEqual(helper(["write", notes, "7.md", size], "a").status, 0, "bad size " + JSON.stringify(size))
  }
  assert.notEqual(helper(["write", notes, "7.md"], "a").status, 0, "missing size")
  assert.equal(fs.readFileSync(p7, "utf8"), "keep me")
  assert.deepEqual(leftovers(notes), [])
})

// (h) The folders above the notes folder.
scenario("h: loose, /tmp, not-owned (test hook) and linked ancestors are refused", (base) => {
  for (const bad of [0o775, 0o757]) {
    const anc = privateDir(path.join(base, "anc-" + bad.toString(8)))
    const notes = path.join(anc, "notes")
    assert.equal(setup(notes).status, 0, "fine while the ancestor is private")
    note(path.join(notes, "1.md"), "kept")
    fs.chmodSync(anc, bad)
    let r = setup(notes)
    assert.notEqual(r.status, 0, bad.toString(8) + ": setup refuses")
    assert.equal(r.stdout.trim(), anc, bad.toString(8) + ": and names the loose ancestor")
    r = read(notes, ["1.md"])
    assert.equal(r.status, 1)
    assert.equal(json(r).dir, "unsafe", bad.toString(8) + ": read refuses")
    assert.ok(!/kept/.test(r.stdout))
    assert.equal(json(statOf(notes, ["1.md"])).dir, "unsafe", bad.toString(8) + ": stat refuses")
    assert.notEqual(write(notes, "1.md", "ATTACK").status, 0, bad.toString(8) + ": write refuses")
    assert.notEqual(openIn(notes, "1.md").status, 0, bad.toString(8) + ": open refuses")
    assert.equal(fs.readFileSync(path.join(notes, "1.md"), "utf8"), "kept")
    assert.notEqual(setup(path.join(anc, "fresh", "notes")).status, 0)
    assert.ok(!fs.existsSync(path.join(anc, "fresh")), "nothing is created under a loose ancestor")
    assert.equal(mode(anc), bad, "the ancestor is not repaired")
    fs.chmodSync(anc, 0o700)
  }

  // /tmp: sticky and world-writable, so refused.
  const tmpBase = fs.mkdtempSync(path.join("/tmp", "omaslots-tmp-"))
  try {
    const notes = path.join(tmpBase, "notes")
    const r = setup(notes)
    assert.notEqual(r.status, 0, "a folder under /tmp is refused")
    if (fs.lstatSync("/tmp").mode & 0o022) assert.equal(r.stdout.trim(), "/tmp", "because of /tmp itself")
    assert.ok(!fs.existsSync(notes), "and not created")
    privateDir(notes)
    assert.equal(json(read(notes, ["1.md"])).dir, "unsafe", "an existing 700 folder under /tmp is refused too")
    assert.notEqual(write(notes, "1.md", "x").status, 0)
    assert.ok(!fs.existsSync(path.join(notes, "1.md")))
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true })
  }

  // OMASLOTS_TEST_DENY_UID: our own folders count as someone else's.
  {
    const notes = path.join(base, "deny", "notes")
    assert.equal(setup(notes).status, 0)
    note(path.join(notes, "1.md"), "kept")
    const deny = { OMASLOTS_TEST_DENY_UID: String(UID) }
    let r = read(notes, ["1.md"], deny)
    assert.equal(r.status, 1)
    assert.equal(json(r).dir, "unsafe", "a not-owned ancestor is refused")
    assert.ok(!/kept/.test(r.stdout))
    assert.notEqual(helper(["setup", notes], "", deny).status, 0)
    assert.notEqual(write(notes, "1.md", "x", deny).status, 0)
    assert.equal(fs.readFileSync(path.join(notes, "1.md"), "utf8"), "kept")
    // The hook only ever adds refusals: another uid changes nothing.
    r = read(notes, ["1.md"], { OMASLOTS_TEST_DENY_UID: String(UID === 65534 ? 65533 : 65534) })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(json(r).files["1.md"].text, "kept")
    assert.equal(read(notes, ["1.md"], { OMASLOTS_TEST_DENY_UID: "not-a-number" }).status, 0)
  }

  // A symlinked ancestor.
  {
    const real = privateDir(path.join(base, "real"))
    const realNotes = path.join(real, "notes")
    assert.equal(setup(realNotes).status, 0)
    note(path.join(realNotes, "1.md"), "kept")
    const link = path.join(base, "linked")
    fs.symlinkSync(real, link)
    const viaLink = path.join(link, "notes")
    const r = setup(viaLink)
    assert.notEqual(r.status, 0)
    assert.equal(r.stdout.trim(), link, "setup names the linked ancestor")
    assert.equal(json(read(viaLink, ["1.md"])).dir, "unsafe")
    assert.notEqual(write(viaLink, "1.md", "ATTACK").status, 0)
    assert.equal(fs.readFileSync(path.join(realNotes, "1.md"), "utf8"), "kept")
    assert.notEqual(setup(path.join(link, "x", "notes")).status, 0)
    assert.ok(!fs.existsSync(path.join(real, "x")), "nothing created through the link")
  }
})

// (i) The file swapped between the check and the open.
scenario("i: a note swapped after its check is refused (link, or another file)", async (base) => {
  const notes = path.join(base, "notes")
  assert.equal(setup(notes).status, 0)
  const fifo = mkfifo(path.join(base, "pause"))
  const target = decoy(base, "decoy.txt")
  const p1 = path.join(notes, "1.md")

  note(p1, "original")
  let r = await pausedRun(["read", notes, "1.md"], "", fifo, () => {
    fs.unlinkSync(p1)
    fs.symlinkSync(target, p1)
  })
  assert.ok(r.paused, "the read paused")
  assert.equal(r.status, 0, r.stderr)
  assert.equal(json(r).files["1.md"].status, "unsafe", "a link swapped in is not opened")
  assert.equal(json(r).files["1.md"].text, undefined)
  assertNoText(r, "link swap")
  assertUntouched(target, "link swap")

  fs.unlinkSync(p1)
  note(p1, "original")
  r = await pausedRun(["read", notes, "1.md"], "", fifo, () => {
    const other = note(path.join(notes, "other"), "SWAPPED IN")
    fs.renameSync(other, p1)
  })
  assert.ok(r.paused)
  assert.equal(r.status, 0, r.stderr)
  assert.equal(json(r).files["1.md"].status, "unsafe", "another file (new inode) fails the dev/ino match")
  assertNoText(r, "file swap")

  // A save whose target turns into a link while it waits.
  fs.unlinkSync(p1)
  note(p1, "original")
  r = await pausedRun(["write", notes, "1.md", "6"], "ATTACK", fifo, () => {
    fs.unlinkSync(p1)
    fs.symlinkSync(target, p1)
  })
  assert.ok(r.paused)
  assert.notEqual(r.status, 0, "the re-check before the rename refuses")
  assert.ok(fs.lstatSync(p1).isSymbolicLink(), "the link is left as it is")
  assertUntouched(target, "write link swap")
  assert.deepEqual(leftovers(notes), [], "its temp file is removed")
})

// (j) The notes folder swapped during a save.
scenario("j: the notes folder swapped for a link during a paused save", async (base) => {
  const notes = path.join(base, "notes")
  assert.equal(setup(notes).status, 0)
  note(path.join(notes, "1.md"), "old")
  const fifo = mkfifo(path.join(base, "pause"))
  const decoyDir = privateDir(path.join(base, "decoy-dir"))
  const inside = decoy(decoyDir, "1.md")
  const before = fs.readdirSync(decoyDir).sort()
  const moved = path.join(base, "moved")
  const r = await pausedRun(["write", notes, "1.md", "8"], "new text", fifo, () => {
    fs.renameSync(notes, moved)
    fs.symlinkSync(decoyDir, notes)
  })
  assert.ok(r.paused)
  assertUntouched(inside, "folder swap")
  assert.deepEqual(fs.readdirSync(decoyDir).sort(), before, "nothing added to the decoy folder")
  const landed = fs.readFileSync(path.join(moved, "1.md"), "utf8")
  if (r.status === 0) assert.equal(landed, "new text", "the save landed in the original (moved) folder")
  else assert.equal(landed, "old", "or it was refused and the note kept")
  assert.deepEqual(leftovers(moved), [])
  assert.equal(json(read(notes, ["1.md"])).dir, "unsafe", "the link is refused from then on")
})

// (k) Setup creates what is missing, refuses what exists and is wrong.
scenario("k: setup creates missing parts 700 and refuses an existing bad one", (base) => {
  const deep = path.join(base, "a", "b", "c", "notes")
  let r = setup(deep)
  assert.equal(r.status, 0, r.stderr)
  for (const p of ["a", "a/b", "a/b/c", "a/b/c/notes"]) assert.equal(mode(path.join(base, p)), 0o700, p + " created 700")

  // An existing 755 parent of ours is fine (nobody else can write it).
  const open755 = privateDir(path.join(base, "open"), 0o755)
  assert.equal(setup(path.join(open755, "notes")).status, 0)
  assert.equal(mode(open755), 0o755, "left as it was")

  // Existing and wrong: never repaired, nothing created below.
  const loose = privateDir(path.join(base, "loose"), 0o775)
  r = setup(path.join(loose, "x", "notes"))
  assert.notEqual(r.status, 0)
  assert.equal(r.stdout.trim(), loose)
  assert.ok(/writable by group or others/.test(r.stderr), "a reason on stderr")
  assert.equal(mode(loose), 0o775)
  assert.ok(!fs.existsSync(path.join(loose, "x")))

  const asFile = path.join(base, "file")
  fs.writeFileSync(asFile, "x")
  r = setup(path.join(asFile, "notes"))
  assert.notEqual(r.status, 0)
  assert.equal(r.stdout.trim(), asFile)
  assert.equal(fs.readFileSync(asFile, "utf8"), "x")

  const final755 = privateDir(path.join(base, "final"), 0o755)
  r = setup(final755)
  assert.notEqual(r.status, 0)
  assert.equal(r.stdout.trim(), final755)
  assert.equal(mode(final755), 0o755, "the folder itself is not repaired")

  // Several folders: the first bad one stops setup.
  r = setup(path.join(base, "ok1"), final755, path.join(base, "never"))
  assert.notEqual(r.status, 0)
  assert.equal(mode(path.join(base, "ok1")), 0o700)
  assert.ok(!fs.existsSync(path.join(base, "never")))
})

// ---------------------------------------------------------------- run

async function main() {
  let passed = 0
  for (const [name, fn] of scenarios) {
    const base = fs.mkdtempSync(path.join(CACHE, "omaslots-test-"))
    BASE = base
    try {
      privateDir(path.join(base, "bin"))
      const fake = path.join(base, "bin", "omarchy-launch-editor")
      fs.writeFileSync(fake, '#!/bin/sh\nprintf "%s\\n" "$@" > "$OMASLOTS_FAKE_EDITOR_LOG"\n', { mode: 0o700 })
      fs.chmodSync(fake, 0o700)
      await fn(base)
      passed++
      console.log("  ok   " + name)
    } finally {
      fs.rmSync(base, { recursive: true, force: true })
    }
  }
  console.log("safe-storage: " + passed + " scenarios passed")
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
