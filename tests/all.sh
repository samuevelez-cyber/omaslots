#!/bin/bash

set -euo pipefail

ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)

node "$ROOT/tests/notes-model.test.js"
node "$ROOT/tests/safe-storage.test.js"

# Every strings.t("key") used in QML exists in i18n/en.json, and the catalog parses.
node -e '
const fs = require("fs"), path = require("path"), root = process.argv[1]
const cat = JSON.parse(fs.readFileSync(path.join(root, "i18n/en.json"), "utf8"))
let missing = []
for (const f of ["Panel.qml", "BarWidget.qml", "Service.qml"]) {
  const src = fs.readFileSync(path.join(root, f), "utf8")
  for (const m of src.matchAll(/strings\.tn?\("([^"]+)"/g)) {
    // "symbol." + id: a dynamic key. Its prefix must exist; the ids
    // themselves are checked against en.json in notes-model.test.js.
    const ok = m[1].endsWith(".") ? Object.keys(cat).some((k) => k.startsWith(m[1])) : m[1] in cat
    if (!ok) missing.push(f + ": " + m[1])
  }
}
if (missing.length) { console.error("missing i18n keys:\n" + missing.join("\n")); process.exit(1) }
console.log("i18n: all keys present")
' "$ROOT"

# plugins.md: no home-made open/close slide, and no bare animation durations.
if grep -nE "Translate *\{|Behavior on slide|duration: *[0-9]" "$ROOT"/*.qml; then
  echo "custom panel motion or bare duration found (use KeyboardPanel / Style.duration)" >&2
  exit 1
fi

if command -v omarchy >/dev/null 2>&1; then
  omarchy plugin validate "$ROOT"
else
  echo "skipping plugin validation (omarchy not found)"
fi

QMLLINT=$(command -v qmllint || echo /usr/lib/qt6/bin/qmllint)
SHELL_DIR=${OMARCHY_PATH:-/usr/share/omarchy}/shell
if [[ -x $QMLLINT && -d $SHELL_DIR ]]; then
  "$QMLLINT" -I "$SHELL_DIR" "$ROOT/Service.qml" "$ROOT/BarWidget.qml" "$ROOT/Panel.qml" 2>&1 \
    | grep -iE "error|syntax" && exit 1 || true
else
  echo "skipping qmllint"
fi

echo "all tests passed"
