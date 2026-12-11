import { useEffect, useLayoutEffect, useRef } from "react"
import { Terminal } from "@xterm/xterm"
import { FitAddon } from "@xterm/addon-fit"
import { WebglAddon } from "@xterm/addon-webgl"
import { SearchAddon } from "@xterm/addon-search"
import { WebLinksAddon } from "@xterm/addon-web-links"
import "@xterm/xterm/css/xterm.css"

const HOST_PORT = 7757
const FONT_FAMILY = "'JetBrains Mono Variable', ui-monospace, monospace"

// A dark palette tuned for long agent sessions: readable dim text, calm colours.
const THEME = {
  background: "#181818",
  foreground: "#d4d4d4",
  cursor: "#4da3f0",
  cursorAccent: "#181818",
  selectionBackground: "#264f78",
  black: "#1e1e1e",
  red: "#f2645a",
  green: "#4cc26a",
  yellow: "#e0a43c",
  blue: "#4da3f0",
  magenta: "#c586c0",
  cyan: "#4ec9b0",
  white: "#cccccc",
  brightBlack: "#7d7d80",
  brightRed: "#ff8a80",
  brightGreen: "#7ad98f",
  brightYellow: "#f2c46b",
  brightBlue: "#7bbcf5",
  brightMagenta: "#d7a6d3",
  brightCyan: "#7fdcc8",
  brightWhite: "#f0f0f0",
}

const FIND_DECORATIONS = {
  matchBackground: "#4a3d1a",
  matchOverviewRuler: "#e0a43c",
  activeMatchBackground: "#7a5a12",
  activeMatchColorOverviewRuler: "#f2c46b",
}

export interface TerminalApi {
  restart: () => void
  find: (query: string, backwards?: boolean) => boolean
  clearFind: () => void
  scrollToBottom: () => void
  focus: () => void
}

export function TerminalView({
  sessionId = "main",
  focused = true,
  fontSize = 12,
  onReady,
  onStatus,
  onActivity,
  onScrollState,
  onFindRequest,
}: {
  sessionId?: string
  focused?: boolean
  fontSize?: number
  onReady?: (api: TerminalApi) => void
  onStatus?: (connected: boolean) => void
  onActivity?: () => void
  onScrollState?: (atBottom: boolean) => void
  onFindRequest?: () => void
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const onReadyRef = useRef(onReady)
  const onStatusRef = useRef(onStatus)
  const onActivityRef = useRef(onActivity)
  const onScrollRef = useRef(onScrollState)
  const onFindRef = useRef(onFindRequest)
  const focusedRef = useRef(focused)
  const fontRef = useRef(fontSize)
  const termRef = useRef<Terminal | null>(null)
  const refitRef = useRef<(force?: boolean) => void>(() => {})
  useLayoutEffect(() => {
    onReadyRef.current = onReady
    onStatusRef.current = onStatus
    onActivityRef.current = onActivity
    onScrollRef.current = onScrollState
    onFindRef.current = onFindRequest
    focusedRef.current = focused
  })
  // With several terminals on screen, only the selected one takes the keyboard.
  useEffect(() => {
    if (focused) termRef.current?.focus()
  }, [focused])
  useEffect(() => {
    fontRef.current = fontSize
    const term = termRef.current
    if (!term || term.options.fontSize === fontSize) return
    term.options.fontSize = fontSize
    refitRef.current(true)
  }, [fontSize])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const term = new Terminal({
      fontFamily: FONT_FAMILY,
      fontSize: fontRef.current,
      lineHeight: 1.2,
      cursorBlink: true,
      scrollback: 10000,
      allowProposedApi: true,
      // ConPTY (what node-pty uses on Windows) hard-wraps and redraws regions
      // itself; tell xterm so it does not double-wrap and leave stale lines.
      windowsPty: { backend: "conpty" },
      theme: THEME,
    })
    const fit = new FitAddon()
    const search = new SearchAddon()
    term.loadAddon(fit)
    term.loadAddon(search)
    term.loadAddon(
      new WebLinksAddon((event, uri) => {
        event.preventDefault()
        window.open(uri, "_blank", "noopener,noreferrer")
      }),
    )
    term.open(container)

    // Ctrl+Shift+F finds, Ctrl+Shift+C copies the selection, Ctrl+Shift+V pastes.
    // Everything else (including plain Ctrl+C) goes to the program.
    term.attachCustomKeyEventHandler((e) => {
      if (e.type !== "keydown" || !e.ctrlKey || !e.shiftKey) return true
      const key = e.key.toLowerCase()
      if (key === "f") {
        onFindRef.current?.()
        return false
      }
      if (key === "c" && term.hasSelection()) {
        void navigator.clipboard?.writeText(term.getSelection())
        return false
      }
      if (key === "v") {
        void navigator.clipboard?.readText().then((text) => text && term.paste(text))
        return false
      }
      return true
    })

    let atBottom = true
    const reportScroll = () => {
      const buf = term.buffer.active
      const now = buf.viewportY >= buf.baseY
      if (now !== atBottom) {
        atBottom = now
        onScrollRef.current?.(now)
      }
    }
    term.onScroll(reportScroll)
    term.onWriteParsed(reportScroll)

    let webgl: WebglAddon | null = null
    try {
      webgl = new WebglAddon()
      webgl.onContextLoss(() => {
        // Drop to the DOM renderer and repaint everything it had on screen.
        webgl?.dispose()
        webgl = null
        term.refresh(0, term.rows - 1)
      })
      term.loadAddon(webgl)
    } catch {
      webgl = null
    }
    termRef.current = term
    if (focusedRef.current) term.focus()

    let ws: WebSocket | null = null
    let disposed = false
    let attempts = 0
    let reconnectTimer: number | undefined
    let sendTimer: number | undefined
    let settleTimer: number | undefined
    let frame = 0
    let lastCols = 0
    let lastRows = 0
    // Until the web font has loaded, xterm measures cells with a fallback font;
    // sizing the PTY from those metrics and then again makes the TUI redraw
    // twice and leaves torn rows. Hold PTY resizes until the real metrics exist.
    let fontReady = false

    const send = (msg: object) => {
      if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg))
    }

    const repaint = () => {
      if (disposed) return
      try {
        webgl?.clearTextureAtlas()
      } catch {
        // the addon may be mid-dispose after a context loss
      }
      term.refresh(0, term.rows - 1)
    }

    const refit = (force = false) => {
      if (disposed) return
      // A hidden or collapsed container has no size; fitting it would shrink
      // the PTY to the minimum and scramble the TUI.
      if (container.clientWidth < 20 || container.clientHeight < 20) return
      try {
        fit.fit()
      } catch {
        return
      }
      repaint()
      if (!fontReady) return
      const changed = term.cols !== lastCols || term.rows !== lastRows
      if (!changed && !force) return
      lastCols = term.cols
      lastRows = term.rows
      window.clearTimeout(sendTimer)
      sendTimer = window.setTimeout(() => {
        send({ type: "resize", cols: term.cols, rows: term.rows })
        // The program redraws after SIGWINCH; repaint once more when it has.
        window.clearTimeout(settleTimer)
        settleTimer = window.setTimeout(repaint, 250)
      }, 60)
    }

    const scheduleRefit = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => refit())
    }

    // The PTY lives in the standalone worker host. Connect straight to it and
    // keep retrying, so a dev-server restart (or starting the worker late) just
    // reconnects and replays instead of losing the session.
    const connect = () => {
      if (disposed) return
      // Loopback IPv4 explicitly: "localhost" can resolve to ::1 first on
      // Windows, which would miss the host bound on 127.0.0.1.
      ws = new WebSocket(`ws://127.0.0.1:${HOST_PORT}/?session=${encodeURIComponent(sessionId)}`)
      ws.onopen = () => {
        attempts = 0
        lastCols = 0
        lastRows = 0
        // The host replays this terminal's recent output on every connect;
        // start from a clean screen so a reconnect does not duplicate it.
        term.reset()
        onStatusRef.current?.(true)
        refit(true)
        if (focusedRef.current) term.focus()
      }
      ws.onmessage = (event) => {
        if (typeof event.data !== "string") return
        term.write(event.data)
        onActivityRef.current?.()
      }
      ws.onclose = (event) => {
        onStatusRef.current?.(false)
        if (disposed) return
        // The terminal was closed or never existed: stop retrying.
        if (event.code === 4000 || event.code === 4004) {
          term.write("\r\n\x1b[90m[this terminal was closed]\x1b[0m\r\n")
          return
        }
        attempts += 1
        // Back off while the host is down (it may be restarting after a crash).
        reconnectTimer = window.setTimeout(connect, Math.min(10000, 1000 * 2 ** Math.min(attempts, 4)))
      }
      ws.onerror = () => {
        try {
          ws?.close()
        } catch {
          // ignore
        }
      }
    }

    term.onData((data) => send({ type: "input", data }))
    refitRef.current = (force) => refit(force)
    onReadyRef.current?.({
      restart: () => send({ type: "restart", cols: term.cols, rows: term.rows }),
      find: (query, backwards) =>
        query
          ? backwards
            ? search.findPrevious(query, { decorations: FIND_DECORATIONS })
            : search.findNext(query, { decorations: FIND_DECORATIONS })
          : false,
      clearFind: () => {
        search.clearDecorations()
        term.clearSelection()
      },
      scrollToBottom: () => term.scrollToBottom(),
      focus: () => term.focus(),
    })
    connect()

    const onFontReady = () => {
      if (disposed || fontReady) return
      fontReady = true
      // Re-measure the cell size now that the real font is available.
      term.options.fontFamily = "monospace"
      term.options.fontFamily = FONT_FAMILY
      refit(true)
    }
    refit()
    if (document.fonts?.load) {
      document.fonts
        .load(`${fontRef.current}px 'JetBrains Mono Variable'`)
        .then(onFontReady, onFontReady)
    } else {
      onFontReady()
    }
    const fontTimer = window.setTimeout(onFontReady, 2500)
    const timers = [
      window.setTimeout(() => refit(), 120),
      window.setTimeout(() => refit(), 500),
    ]
    const observer = new ResizeObserver(scheduleRefit)
    observer.observe(container)

    // Returning from another tab or app: re-fit, force a full repaint (clears the
    // stale WebGL buffer that backgrounding can leave), and refocus so keys reach
    // the PTY again instead of scrolling the page.
    const onRegainView = () => {
      if (document.hidden) return
      requestAnimationFrame(() => {
        refit()
        repaint()
        if (focusedRef.current) term.focus()
      })
    }
    const focusTerm = () => term.focus()
    window.addEventListener("resize", scheduleRefit)
    document.addEventListener("visibilitychange", onRegainView)
    window.addEventListener("focus", onRegainView)
    container.addEventListener("mousedown", focusTerm)

    return () => {
      disposed = true
      timers.forEach((id) => window.clearTimeout(id))
      window.clearTimeout(fontTimer)
      cancelAnimationFrame(frame)
      window.clearTimeout(sendTimer)
      window.clearTimeout(settleTimer)
      window.clearTimeout(reconnectTimer)
      observer.disconnect()
      window.removeEventListener("resize", scheduleRefit)
      document.removeEventListener("visibilitychange", onRegainView)
      window.removeEventListener("focus", onRegainView)
      container.removeEventListener("mousedown", focusTerm)
      if (ws) {
        ws.onclose = null
        ws.close()
      }
      term.dispose()
    }
  }, [sessionId])

  return <div ref={containerRef} className="h-full w-full overflow-hidden" />
}
