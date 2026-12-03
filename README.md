# Omaslots

Nine numbered scratchpad slots in the Omarchy bar: open with a click or a key, jot or paste, close.

![Omaslots screenshot](preview.png)

Inspired by Tot (https://tot.rocks), the dots-and-text scratchpad for Mac. Omaslots is an independent project, not affiliated with or endorsed by Tot's makers.

## Install

```bash
omarchy plugin add https://github.com/samuevelez-cyber/omaslots.git --enable --yes
```

No extra packages are needed. Everything it calls ships with Omarchy: `wl-copy`
(copying), `omarchy-launch-editor` (Open in editor), the JetBrainsMono Nerd
Font (panel text and icons), and standard `sh`, `mkdir`, `mktemp`, `mv`,
`stat` and `ls`.

If the icon doesn't show up in your bar, place it with
`omarchy bar put s.omaslots`.

## Use

- **Open and close**: click the bar icon. The icon takes the color of the
  slot you're on, and its tooltip previews that slot's first line. Esc closes
  the panel.
- **Slots**: numbered tabs across the top, 9 by default. Jump with Ctrl+1…9
  or Alt+1…9, cycle with Ctrl+Tab / Ctrl+Shift+Tab (or Ctrl+PgDn / Ctrl+PgUp),
  or click a tab. The active slot is a solid block in its theme color; slots
  with text are bright, empty ones are dim. Hover a tab to see its file, age
  and first line. The header shows `omaslots [4/9] 2m`: where you are and
  how long ago the note was saved.
- **Editor**: plain Markdown, lightly styled as you type (headings, bold,
  italic, code, links, quotes, lists, checkboxes, `---` dividers). Enter
  continues a list, Tab / Shift+Tab indent, Ctrl+L makes a checkbox, a click
  or Ctrl+Enter ticks it. Ctrl+Z / Ctrl+Shift+Z (or Ctrl+Y) undo and redo,
  including changes made in another app.
- **Paste into a free slot**: Ctrl+Shift+V puts the clipboard in the first
  empty slot and jumps there; if every slot is full it pastes at the caret.
  It never overwrites a note. Ctrl+V is a normal paste. Note that Omarchy's
  Super+V sends Ctrl+Shift+V when a terminal is behind the panel.
- **Status line**: the slot's file (`4.md`), its font, and counts
  (`7 ln  20 wd  117 ch`, or the selection's counts when text is selected).
  Words skip Markdown markers; an emoji counts as one character.
- **Symbol picker** (asterisk icon or Ctrl+.): bullets, checks, arrows, stars,
  a few emoji, numbers, key symbols and the Omarchy logo, plus "Smart" (a
  `- ` list marker) and "Divider". Arrow keys or the pointer move, Enter or a
  click inserts, Esc closes the picker.
- **Font toggle** (text-height icon or Ctrl+Shift+F): switches the current
  slot between monospace and your system's proportional font. Each slot
  remembers its own.
- **Share** (paper-plane icon or Ctrl+Shift+S):
  - *Copy all (plain text)* copies the note without Markdown markers.
  - *Copy as Markdown* copies it exactly as written.
  - *Save to Downloads* writes `~/Downloads/omaslots-<slot>-<YYYYMMDD-HHMMSS>.md`
    (mode 600, never over an existing file: `-2`, `-3`… is added instead).
  - *Open in editor* saves and opens the slot's own `.md` file with
    `omarchy-launch-editor`.
- **Other keys**: Ctrl+Shift+C copies the whole note, Ctrl+Shift+X clears it
  (Ctrl+Z brings it back), PgUp / PgDn page through a long note.
- **Theme**: every color comes from the current Omarchy theme and follows a
  theme switch without a restart.

### Settings

The number of slots (5 to 9, default 9) is set on the widget's entry in the
shell configuration:

```json
{ "id": "s.omaslots", "slotCount": 5 }
```

Lower values become 5, higher become 9, anything else falls back to 9.
Hiding slots never deletes their files; they come back when you raise the
count.

## Shortcuts (optional)

The plugin doesn't change any keybindings. To open and close it from
anywhere, add a line like this to `~/.config/hypr/bindings.lua`:

```lua
o.bind("SUPER + ALT + N", "Notes panel", "omarchy-shell shell toggle s.omaslots")
```

The panel can also be scripted:

```bash
omarchy-shell s.omaslots open      # open the panel
omarchy-shell s.omaslots close     # close it
omarchy-shell s.omaslots toggle    # open or close it
omarchy-shell s.omaslots dot 3     # switch to slot 3
omarchy-shell s.omaslots get 3     # print slot 3's text
omarchy-shell s.omaslots slots 7   # show 7 slots for this session only
omarchy-shell s.omaslots slots reset
```

`dot` saves what you were typing before switching. `slots` is a preview: it
is never written anywhere and ends with `slots reset` or a shell restart.

## Data

- Notes: `~/Documents/Omaslots/1.md` to `9.md`, plain Markdown you can
  open in any editor. Saving is automatic, and an edit made in another app
  shows up in the panel straight away.
- State: `~/.local/state/omarchy/omaslots/state.json` (or under
  `$XDG_STATE_HOME`) remembers the last slot and each slot's font.
- Both folders are created owner-only (mode 700) when missing, and every
  file the plugin writes is owner-only (mode 600) from the start: a save goes
  to a private temp file in the same folder, which then replaces the note.
- If a folder exists but isn't a real folder of yours with mode 700, or a
  note is a link or not a regular file, the plugin doesn't read or save it
  and the panel shows a warning naming it (fix a folder with `chmod 700`).

Nothing leaves your computer: the plugin makes no network connections. The
only ways text leaves the notes folder are the ones you choose in the Share
menu: copying to the clipboard (via `wl-copy`, text passed on standard input),
saving a copy to `~/Downloads`, or opening the note in your editor.

## Update

```bash
omarchy plugin update s.omaslots
```

## Uninstall

```bash
omarchy plugin remove s.omaslots
```

Optionally remove the saved state:

```bash
rm -r ~/.local/state/omarchy/omaslots
```

**Warning:** `rm -r ~/Documents/Omaslots` permanently deletes all your
notes. Only run it if you no longer want them.

## Development

```bash
bash tests/all.sh
```

Then run `omarchy restart shell` to try your changes: hot reloads update the
panel and bar icon but keep the old service running.

## Changelog

- **0.6.2**: security fix. Omaslots now refuses to read or save unless the
  notes and state folders are real, owner-only folders of yours, and it
  never follows symlinks: a linked note or folder is left untouched.

## License

MIT, see [LICENSE](LICENSE).
