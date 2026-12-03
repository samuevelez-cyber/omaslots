import QtQuick
import Quickshell
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "NotesModel.js" as NotesModel

BarWidget {
  id: root
  moduleName: "s.omaslots"

  // nf-fa-sticky_note
  readonly property string notesGlyph: ""

  readonly property var notesService: bar && bar.shell
    ? bar.shell.serviceFor(moduleName)
    : null

  readonly property bool opened: panelLoader.item
    ? panelLoader.item.opened === true
    : false
  readonly property bool popoutSwitchClosing: panelLoader.item
    ? panelLoader.item.popoutSwitchClosing === true
    : false
  readonly property real openPanelIndicatorWidth: Style.bar.iconCanvas
  readonly property real openPanelIndicatorHeight: Style.bar.iconCanvas

  Commons.Translations { id: strings; directory: Qt.resolvedUrl("i18n") }

  // The bar's tooltip sink is plain text; plainLabel also flattens the note
  // preview to one line and neutralizes anything markup-shaped.
  readonly property string tooltip: {
    if (!notesService) return "Omaslots"
    var dot = notesService.currentDot
    var preview = NotesModel.plainLabel(NotesModel.previewLine(notesService.notes[dot], 40), 40)
    return preview !== ""
      ? strings.t("bar.tooltip").arg(dot + 1).arg(preview)
      : strings.t("bar.tooltipEmpty").arg(dot + 1)
  }

  function syncService() {
    if (notesService && typeof notesService.configure === "function")
      notesService.configure(settings)
    injectPanel()
  }

  function injectPanel() {
    var target = panelLoader.item
    if (!target) return
    if ("bar" in target) target.bar = root.bar
    if ("settings" in target) target.settings = root.settings
    if ("anchorItem" in target) target.anchorItem = iconButton
    if ("hostWidget" in target) target.hostWidget = root
    if ("notesService" in target) target.notesService = root.notesService
  }

  function open() { if (panelLoader.item) panelLoader.item.open() }
  function close() { if (panelLoader.item) panelLoader.item.close() }
  function toggle() { if (panelLoader.item) panelLoader.item.toggle() }
  function closeForPopoutSwitch() { if (panelLoader.item) panelLoader.item.closeForPopoutSwitch() }

  implicitWidth: iconButton.implicitWidth
  implicitHeight: iconButton.implicitHeight

  onBarChanged: Qt.callLater(syncService)
  onSettingsChanged: Qt.callLater(syncService)
  onNotesServiceChanged: Qt.callLater(syncService)
  Component.onCompleted: Qt.callLater(syncService)

  Loader {
    id: panelLoader
    active: true
    source: Qt.resolvedUrl("Panel.qml")
    visible: false
    onLoaded: {
      root.injectPanel()
      Qt.callLater(root.syncService)
    }
  }

  // The icon takes the color of the slot you're on (the bar draws the 2px
  // open-panel underline under it while the panel is open).
  WidgetButton {
    id: iconButton
    anchors.fill: parent
    bar: root.bar
    text: root.notesGlyph
    active: !!root.notesService
    activeColor: root.notesService ? root.notesService.currentColor : Color.accent
    tooltipText: root.tooltip
    onPressed: function(buttonCode) { root.toggle() }
  }
}
