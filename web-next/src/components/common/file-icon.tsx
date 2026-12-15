import { ArchiveIcon, AudioLinesIcon, BracesIcon, FileCodeIcon, FileIcon, FileSpreadsheetIcon, FileTextIcon, FilmIcon, FolderIcon, ImageIcon, PackageIcon, PresentationIcon } from "lucide-react"
import { extname } from "@/lib/format"
import { cn } from "@/lib/utils"

export type FileKind = "image" | "video" | "audio" | "pdf" | "text" | "code" | "sheet" | "slides" | "archive" | "json" | "file"

export function fileKind(name: string, contentType?: string): FileKind {
  const ext = extname(name)
  const ct = (contentType ?? "").toLowerCase()
  if (ct.startsWith("image/")) return "image"
  if (ct.startsWith("video/")) return "video"
  if (ct.startsWith("audio/")) return "audio"
  if (ct === "application/pdf" || ext === "pdf") return "pdf"
  if (ct === "application/json" || ext === "json") return "json"
  if (["csv", "xls", "xlsx", "tsv", "parquet"].includes(ext)) return "sheet"
  if (["ppt", "pptx", "key"].includes(ext)) return "slides"
  if (["zip", "tar", "gz", "bz2", "7z", "rar", "tgz"].includes(ext)) return "archive"
  if (["js", "ts", "tsx", "jsx", "py", "go", "rs", "java", "c", "cpp", "h", "sh", "rb", "php", "sql"].includes(ext)) {
    return "code"
  }
  if (ct.startsWith("text/") || ["txt", "md", "log", "yaml", "yml", "toml", "ini", "xml", "html", "css"].includes(ext)) {
    return "text"
  }
  return "file"
}

const ICONS: Record<FileKind, typeof FileIcon> = {
  image: ImageIcon,
  video: FilmIcon,
  audio: AudioLinesIcon,
  pdf: FileTextIcon,
  text: FileTextIcon,
  code: FileCodeIcon,
  sheet: FileSpreadsheetIcon,
  slides: PresentationIcon,
  archive: ArchiveIcon,
  json: BracesIcon,
  file: FileIcon,
}

const TINTS: Record<FileKind, string> = {
  image: "text-[oklch(0.62_0.16_150)] bg-[oklch(0.62_0.16_150/0.12)]",
  video: "text-[oklch(0.62_0.18_15)] bg-[oklch(0.62_0.18_15/0.12)]",
  audio: "text-[oklch(0.66_0.13_195)] bg-[oklch(0.66_0.13_195/0.12)]",
  pdf: "text-[oklch(0.6_0.2_25)] bg-[oklch(0.6_0.2_25/0.12)]",
  text: "text-muted-foreground bg-muted",
  code: "text-[oklch(0.58_0.16_282)] bg-[oklch(0.58_0.16_282/0.12)]",
  sheet: "text-[oklch(0.6_0.15_150)] bg-[oklch(0.6_0.15_150/0.12)]",
  slides: "text-[oklch(0.68_0.15_60)] bg-[oklch(0.68_0.15_60/0.12)]",
  archive: "text-[oklch(0.66_0.14_78)] bg-[oklch(0.66_0.14_78/0.12)]",
  json: "text-[oklch(0.62_0.14_240)] bg-[oklch(0.62_0.14_240/0.12)]",
  file: "text-muted-foreground bg-muted",
}

export function FileIconBadge({
  name,
  contentType,
  size = "md",
  className,
}: {
  name: string
  contentType?: string
  size?: "sm" | "md" | "lg"
  className?: string
}) {
  const kind = fileKind(name, contentType)
  const Icon = ICONS[kind]
  const dims = size === "sm" ? "size-7 rounded-md" : size === "lg" ? "size-11 rounded-xl" : "size-9 rounded-lg"
  const iconSize = size === "sm" ? "size-3.5" : size === "lg" ? "size-5" : "size-4"
  return (
    <span className={cn("grid shrink-0 place-items-center transition-transform", dims, TINTS[kind], className)}>
      <Icon className={iconSize} />
    </span>
  )
}

export function FolderIconBadge({ size = "md", className }: { size?: "sm" | "md" | "lg"; className?: string }) {
  const dims = size === "sm" ? "size-7 rounded-md" : size === "lg" ? "size-11 rounded-xl" : "size-9 rounded-lg"
  const iconSize = size === "sm" ? "size-3.5" : size === "lg" ? "size-5" : "size-4"
  return (
    <span
      className={cn(
        "grid shrink-0 place-items-center bg-[oklch(0.66_0.14_78/0.14)] text-[oklch(0.66_0.14_78)]",
        dims,
        className,
      )}
    >
      <FolderIcon className={iconSize} />
    </span>
  )
}

export function PackageIconBadge({ className }: { className?: string }) {
  return (
    <span className={cn("grid size-9 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground", className)}>
      <PackageIcon className="size-4" />
    </span>
  )
}
