import { useSyncExternalStore } from "react"

const THEME_KEY = "vaultine-theme"
const listeners = new Set<() => void>()

function notify() {
  listeners.forEach((listener) => listener())
}

export function currentTheme(): "light" | "dark" {
  return document.documentElement.classList.contains("dark") ? "dark" : "light"
}

export function applyTheme(theme: "light" | "dark") {
  const root = document.documentElement

  root.classList.toggle("dark", theme === "dark")
  root.classList.toggle("light", theme === "light")
  root.setAttribute("data-theme", theme)
  try {
    localStorage.setItem(THEME_KEY, theme)
  } catch {
    // ignore storage errors
  }
  notify()
}

export function toggleTheme() {
  applyTheme(currentTheme() === "dark" ? "light" : "dark")
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useThemeMode() {
  const theme = useSyncExternalStore(subscribe, currentTheme, () => "light")
  return { theme, toggle: toggleTheme, setTheme: applyTheme }
}

export function initTheme() {
  let stored: string | null = null
  try {
    stored = localStorage.getItem(THEME_KEY)
  } catch {
    // ignore storage errors
  }
  const dark = stored === "dark"
  const root = document.documentElement
  root.classList.toggle("dark", dark)
  root.classList.toggle("light", !dark)
  root.setAttribute("data-theme", dark ? "dark" : "light")
}
