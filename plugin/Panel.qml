import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import Quickshell
import Quickshell.Io
import qs.Commons
import qs.Ui
import "Model.js" as Model

Panel {
  id: root
  moduleName: "stt"
  ipcTarget: "stt"
  manageIpc: false

  property string cursorId: ""
  property bool cursorActive: false

  readonly property color foreground: bar && bar.foreground !== undefined ? bar.foreground : Color.foreground
  readonly property color urgent: bar && bar.urgent !== undefined ? bar.urgent : Color.urgent
  readonly property color dim: Qt.darker(foreground, 1.55)
  readonly property string fontFamily: bar ? bar.fontFamily : Style.font.family
  readonly property color hoverFill: bar ? Style.hoverFillFor(bar.foreground, Color.accent) : "transparent"
  readonly property color selectedFill: bar ? Style.selectedFillFor(bar.foreground, Color.accent) : "transparent"

  readonly property var current: stt.current
  readonly property string glyph: current.present ? Model.glyphs.mic : Model.glyphs.micOff

  readonly property var cursorOrder: {
    var order = []
    for (var i = 0; i < stt.providers.length; i++) order.push("provider:" + i)
    order.push("default")
    for (var j = 0; j < stt.choices.length; j++) order.push("choice:" + j)
    return order
  }

  function micLine() {
    if (!current.present && !current.isDefault) return current.device + " is not plugged in; recording from the default source"
    return "Records from " + current.name + (current.isDefault ? " (default source)" : "")
  }

  function tooltip() {
    var header = !stt.reachable ? "stt (server not running)" : "stt" + (stt.provider !== null ? ": " + stt.provider.label : "")
    var lines = [header, micLine()]
    if (stt.reachable && stt.gpuSummary !== null) lines.push("GPU memory: " + stt.gpuSummary.text)
    return lines.join("\n")
  }

  function setCursor(id) {
    cursorActive = true
    cursorId = id
  }

  function moveCursor(dy) {
    cursorActive = true
    var i = Math.max(0, cursorOrder.indexOf(cursorId))
    cursorId = cursorOrder[Math.max(0, Math.min(cursorOrder.length - 1, i + (dy > 0 ? 1 : -1)))]
  }

  function activate(id) {
    if (id.indexOf("provider:") === 0) {
      var provider = stt.providers[Number(id.slice("provider:".length))]
      if (provider) stt.useProvider(provider)
    } else if (id === "default") stt.useMic("")
    else if (id.indexOf("choice:") === 0) {
      var choice = stt.choices[Number(id.slice("choice:".length))]
      if (choice) stt.useMic(choice.device)
    }
  }

  implicitWidth: button.implicitWidth
  implicitHeight: button.implicitHeight

  onOpenedChanged: if (opened) {
    cursorActive = false
    cursorId = cursorOrder[0]
    stt.refresh()
    Qt.callLater(function() { keyCatcher.forceActiveFocus() })
  }
  onCursorOrderChanged: if (cursorOrder.indexOf(cursorId) === -1) cursorId = cursorOrder[0]

  Service {
    id: stt
    watching: root.opened
  }

  IpcHandler {
    target: root.ipcTarget
    function open(): void { root.open() }
    function close(): void { root.close() }
    function toggle(): void { root.toggle() }
    function status(): string { return root.tooltip() }
  }

  // The mic glyph, in the urgent color when the chosen mic is not plugged in; the tooltip names the mic.
  BarIconButton {
    id: button
    anchors.fill: parent
    bar: root.bar
    text: root.glyph
    active: !root.current.present
    dimmed: stt.busy || !stt.reachable
    tooltipText: root.tooltip()
    onPressed: function(buttonCode) { root.toggle() }
  }

  KeyboardPanel {
    id: panel
    anchorItem: button
    owner: root
    bar: root.bar
    open: root.opened
    focusTarget: keyCatcher
    contentWidth: panel.fittedContentWidth(Style.space(380))
    contentHeight: panel.fittedContentHeight(column.implicitHeight, Style.space(600))

    PanelKeyCatcher {
      id: keyCatcher
      anchors.fill: parent
      onMoveRequested: function(dx, dy) {
        if (dy === 0) return
        if (!root.cursorActive) { root.cursorActive = true; return }
        root.moveCursor(dy)
      }
      onActivateRequested: if (root.cursorActive) root.activate(root.cursorId)
      onCloseRequested: root.close()
      onTabRequested: function(direction) { root.switchPanel(direction) }

      Flickable {
        id: panelFlick
        anchors.fill: parent
        contentWidth: width
        contentHeight: column.implicitHeight
        clip: true
        boundsBehavior: Flickable.StopAtBounds
        flickableDirection: Flickable.VerticalFlick
        interactive: contentHeight > height
        ScrollBar.vertical: ScrollBar { policy: ScrollBar.AsNeeded }

        Column {
          id: column
          width: panelFlick.width
          spacing: Style.space(4)

          // Server offline notice, switch progress, or last error.
          Text {
            textFormat: Text.PlainText
            visible: text !== ""
            width: parent.width
            text: stt.statusText
            color: stt.statusIsError ? root.urgent : root.dim
            font.family: root.fontFamily
            font.pixelSize: Style.font.bodySmall
            wrapMode: Text.WrapAnywhere
          }

          PanelSectionHeader {
            text: "PROVIDER"
            foreground: root.foreground
            fontFamily: root.fontFamily
          }

          Repeater {
            model: stt.providers.length

            ActionRow {
              required property int index
              readonly property var provider: stt.providers[index] || ({})
              rowId: "provider:" + index
              icon: provider.current ? Model.glyphs.check : ""
              title: provider.label || ""
              subtitle: provider.name || ""
            }
          }

          PanelSeparator { foreground: root.foreground }

          PanelSectionHeader {
            text: "GPU MEMORY"
            foreground: root.foreground
            fontFamily: root.fontFamily
          }

          GpuMeter {}

          PanelSeparator { foreground: root.foreground }

          PanelSectionHeader {
            text: "MICROPHONE"
            foreground: root.foreground
            fontFamily: root.fontFamily
          }

          Text {
            textFormat: Text.PlainText
            visible: text !== ""
            width: parent.width
            text: !root.current.present && !root.current.isDefault ? root.current.device + " is not plugged in" : ""
            color: root.urgent
            font.family: root.fontFamily
            font.pixelSize: Style.font.bodySmall
            wrapMode: Text.WrapAnywhere
          }

          ActionRow {
            rowId: "default"
            icon: root.current.isDefault ? Model.glyphs.check : ""
            title: "Default source"
            subtitle: Model.selection("", stt.choices, stt.defaultDevice).name
          }

          Repeater {
            model: stt.choices.length

            ActionRow {
              required property int index
              readonly property var choice: stt.choices[index] || ({})
              rowId: "choice:" + index
              icon: !root.current.isDefault && choice.device === root.current.device ? Model.glyphs.check : ""
              title: choice.name || ""
              subtitle: choice.device || ""
            }
          }
        }
      }
    }
  }

  // The GPU's used memory as a bar and "used / total GiB (percent)", or why it is unknown.
  component GpuMeter: Item {
    id: gpuMeter
    readonly property var summary: stt.gpuSummary

    width: parent ? parent.width : 0
    implicitHeight: gpuLayout.implicitHeight + Style.spacing.xl

    ColumnLayout {
      id: gpuLayout
      anchors.left: parent.left
      anchors.right: parent.right
      anchors.verticalCenter: parent.verticalCenter
      anchors.leftMargin: Style.space(36)
      anchors.rightMargin: Style.space(10)
      spacing: Style.space(4)

      Text {
        textFormat: Text.PlainText
        Layout.fillWidth: true
        text: gpuMeter.summary !== null ? gpuMeter.summary.text : "Unknown (nvidia-smi cannot be read)"
        color: gpuMeter.summary !== null ? root.foreground : root.dim
        font.family: root.fontFamily
        font.pixelSize: Style.font.body
        elide: Text.ElideRight
      }

      Rectangle {
        Layout.fillWidth: true
        visible: gpuMeter.summary !== null
        implicitHeight: Style.space(6)
        radius: height / 2
        color: Qt.rgba(root.foreground.r, root.foreground.g, root.foreground.b, 0.15)

        Rectangle {
          anchors.left: parent.left
          anchors.top: parent.top
          anchors.bottom: parent.bottom
          width: parent.width * (gpuMeter.summary !== null ? gpuMeter.summary.ratio : 0)
          radius: parent.radius
          color: stt.fallback !== "" ? root.urgent : root.foreground
          Behavior on width { NumberAnimation { duration: 200 } }
        }
      }
    }
  }

  component ActionRow: CursorSurface {
    id: actionRow
    property string rowId: ""
    property string icon: ""
    property string title: ""
    property string subtitle: ""

    width: parent ? parent.width : 0
    hasCursor: root.cursorActive && root.cursorId === rowId
    foreground: root.foreground
    fill: root.hoverFill
    currentFill: root.selectedFill
    implicitHeight: actionLayout.implicitHeight + Style.spacing.xl

    RowLayout {
      id: actionLayout
      anchors.left: parent.left
      anchors.right: parent.right
      anchors.verticalCenter: parent.verticalCenter
      anchors.leftMargin: Style.space(6)
      anchors.rightMargin: Style.space(10)
      spacing: Style.space(8)

      Text {
        text: actionRow.icon
        color: root.foreground
        font.family: root.fontFamily
        font.pixelSize: Style.font.body
        Layout.preferredWidth: Style.space(22)
        horizontalAlignment: Text.AlignHCenter
      }

      ColumnLayout {
        Layout.fillWidth: true
        spacing: Style.space(1)

        Text {
          textFormat: Text.PlainText
          Layout.fillWidth: true
          text: actionRow.title
          color: root.foreground
          font.family: root.fontFamily
          font.pixelSize: Style.font.body
          elide: Text.ElideRight
        }

        Text {
          textFormat: Text.PlainText
          Layout.fillWidth: true
          visible: text !== ""
          text: actionRow.subtitle
          color: root.dim
          font.family: root.fontFamily
          font.pixelSize: Style.font.caption
          elide: Text.ElideMiddle
        }
      }
    }

    MouseArea {
      anchors.fill: parent
      hoverEnabled: true
      cursorShape: Qt.PointingHandCursor
      onEntered: root.setCursor(actionRow.rowId)
      onClicked: root.activate(actionRow.rowId)
    }
  }
}
