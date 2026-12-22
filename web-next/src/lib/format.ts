/** 展示层格式化工具。 */

const UNITS = ["B", "KB", "MB", "GB", "TB", "PB"]

export function formatBytes(bytes: number | null | undefined, digits = 1): string {
  if (bytes == null || !Number.isFinite(bytes)) return "—"
  if (bytes === 0) return "0 B"
  const i = Math.min(Math.floor(Math.log(Math.abs(bytes)) / Math.log(1024)), UNITS.length - 1)
  const v = bytes / 1024 ** i
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(digits)} ${UNITS[i]}`
}

export function formatNumber(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—"
  return new Intl.NumberFormat("zh-CN").format(n)
}

export function formatPercent(n: number | null | undefined, digits = 1): string {
  if (n == null || !Number.isFinite(n)) return "—"
  return `${n.toFixed(digits)}%`
}

function toDate(v: string | number | null | undefined): Date | null {
  if (v == null || v === "") return null
  const d = typeof v === "number" ? new Date(v < 1e12 ? v * 1000 : v) : new Date(v)
  return Number.isNaN(d.getTime()) ? null : d
}

export function formatDateTime(v: string | number | null | undefined): string {
  const d = toDate(v)
  if (!d) return "—"
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d)
}

export function formatDate(v: string | number | null | undefined): string {
  const d = toDate(v)
  if (!d) return "—"
  return new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit" }).format(d)
}

export function formatRelative(v: string | number | null | undefined): string {
  const d = toDate(v)
  if (!d) return "—"
  const diff = d.getTime() - Date.now()
  const abs = Math.abs(diff)
  const rtf = new Intl.RelativeTimeFormat("zh-CN", { numeric: "auto" })
  const min = 60_000
  const hour = 60 * min
  const day = 24 * hour
  if (abs < min) return "刚刚"
  if (abs < hour) return rtf.format(Math.round(diff / min), "minute")
  if (abs < day) return rtf.format(Math.round(diff / hour), "hour")
  if (abs < 30 * day) return rtf.format(Math.round(diff / day), "day")
  return formatDate(v)
}

export const relativeTime = formatRelative

export function formatDuration(secs: number | null | undefined): string {
  if (secs == null || !Number.isFinite(secs)) return "—"
  const d = Math.floor(secs / 86400)
  const h = Math.floor((secs % 86400) / 3600)
  const m = Math.floor((secs % 3600) / 60)
  if (d > 0) return `${d} 天 ${h} 小时`
  if (h > 0) return `${h} 小时 ${m} 分`
  return `${m} 分钟`
}

export function formatEtag(etag: string | null | undefined): string {
  if (!etag) return "—"
  return etag.replace(/^"|"$/g, "").slice(0, 12)
}

export function basename(key: string): string {
  return key.split("/").filter(Boolean).pop() ?? key
}

export function extname(name: string): string {
  const base = basename(name)
  const i = base.lastIndexOf(".")
  return i > 0 ? base.slice(i + 1).toLowerCase() : ""
}

/** 把 "a/b/c" 拆成面包屑段。 */
export function prefixSegments(prefix: string): { label: string; prefix: string }[] {
  const parts = prefix.split("/").filter(Boolean)
  return parts.map((label, i) => ({ label, prefix: `${parts.slice(0, i + 1).join("/")}/` }))
}

export function joinKey(prefix: string, name: string): string {
  return `${prefix}${name}`
}

export function parentPrefix(prefix: string): string {
  const parts = prefix.split("/").filter(Boolean)
  parts.pop()
  return parts.length ? `${parts.join("/")}/` : ""
}

export async function copyToClipboard(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text)
    return
  }
  await new Promise<void>((resolve, reject) => {
    const ta = document.createElement("textarea")
    ta.value = text
    ta.style.position = "fixed"
    ta.style.opacity = "0"
    document.body.appendChild(ta)
    ta.select()
    try {
      document.execCommand("copy")
      resolve()
    } catch (e) {
      reject(e)
    } finally {
      ta.remove()
    }
  })
}
