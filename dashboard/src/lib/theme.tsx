import { flushSync } from "react-dom"
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react"

export type ThemeId = "system" | "dark" | "light" | "dark-dimmed" | "high-contrast" | "solarized-light"

export interface ThemeOption {
  id: ThemeId
  label: string
  dark: boolean | "system"
}

// eslint-disable-next-line react-refresh/only-export-components
export const THEMES: ThemeOption[] = [
  { id: "system", label: "System", dark: "system" },
  { id: "dark", label: "Dark", dark: true },
  { id: "light", label: "Light", dark: false },
  { id: "dark-dimmed", label: "Dark dimmed", dark: true },
  { id: "high-contrast", label: "High contrast", dark: true },
  { id: "solarized-light", label: "Solarized light", dark: false },
]

const STORAGE_KEY = "contrib-console-theme"

interface ThemeContextValue {
  theme: ThemeId
  setTheme: (id: ThemeId) => void
  themes: ThemeOption[]
  resolvedDark: boolean
}

const ThemeContext = createContext<ThemeContextValue | null>(null)

function readStored(): ThemeId {
  try {
    const v = localStorage.getItem(STORAGE_KEY) as ThemeId | null
    if (v && THEMES.some((t) => t.id === v)) return v
  } catch {
    return "dark"
  }
  return "dark"
}

function prefersDark(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<ThemeId>(readStored)
  const [systemDark, setSystemDark] = useState(prefersDark)

  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)")
    const onChange = () => setSystemDark(mq.matches)
    mq.addEventListener("change", onChange)
    return () => mq.removeEventListener("change", onChange)
  }, [])

  const option = THEMES.find((t) => t.id === theme) ?? THEMES[1]
  const resolvedDark = option.dark === "system" ? systemDark : option.dark

  useEffect(() => {
    const root = document.documentElement
    root.classList.toggle("dark", resolvedDark)
    if (theme === "system" || theme === "dark" || theme === "light") root.removeAttribute("data-theme")
    else root.setAttribute("data-theme", theme)
  }, [theme, resolvedDark])

  const setTheme = useCallback((id: ThemeId) => {
    const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown }
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches
    if (doc.startViewTransition && !reduce) doc.startViewTransition(() => flushSync(() => setThemeState(id)))
    else setThemeState(id)
    try {
      localStorage.setItem(STORAGE_KEY, id)
    } catch {
      return
    }
  }, [])

  const value = useMemo(() => ({ theme, setTheme, themes: THEMES, resolvedDark }), [theme, setTheme, resolvedDark])
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
}

// eslint-disable-next-line react-refresh/only-export-components
export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext)
  if (!ctx) throw new Error("useTheme must be used inside ThemeProvider")
  return ctx
}
