import * as React from "react"
import { ArrowRightIcon, BoxesIcon, FileIcon, SearchIcon, UploadIcon } from "lucide-react"
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from "@/components/ui/command"
import { useAuth } from "@/lib/auth"
import { buckets as bucketApi, search as searchApi, type Bucket, type SearchItem } from "@/lib/api"
import { formatBytes } from "@/lib/format"
import { useNavigate } from "react-router-dom"
import { flatNav } from "./nav"

/** ⌘K 命令面板：页面跳转、桶直达、对象搜索。 */
export function CommandPalette({
  open,
  onOpenChange,
  onUploadClick,
}: {
  open: boolean
  onOpenChange: (o: boolean) => void
  onUploadClick?: () => void
}) {
  const navigate = useNavigate()
  const { isAdmin } = useAuth()
  const [buckets, setBuckets] = React.useState<Bucket[]>([])
  const [results, setResults] = React.useState<SearchItem[]>([])
  const [query, setQuery] = React.useState("")

  const navItems = React.useMemo(() => flatNav(isAdmin), [isAdmin])

  React.useEffect(() => {
    if (!open) return
    let alive = true
    bucketApi
      .list()
      .then((list) => {
        if (alive) setBuckets(list)
      })
      .catch(() => {
        if (alive) setBuckets([])
      })
    return () => {
      alive = false
    }
  }, [open])

  React.useEffect(() => {
    if (!open) return
    const q = query.trim()
    if (q.length < 2) {
      setResults([])
      return
    }
    let alive = true
    const timer = window.setTimeout(() => {
      searchApi
        .objects({ q, limit: 8 })
        .then((r) => {
          if (alive) setResults(r.items)
        })
        .catch(() => {
          if (alive) setResults([])
        })
    }, 260)
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [query, open])

  const go = React.useCallback(
    (to: string) => {
      onOpenChange(false)
      window.setTimeout(() => navigate(to), 60)
    },
    [navigate, onOpenChange],
  )

  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      title="命令面板"
      description="搜索页面、存储桶或对象"
      className="sm:max-w-xl"
    >
      <CommandInput value={query} onValueChange={setQuery} placeholder="搜索页面、存储桶或对象…" />
      <CommandList className="max-h-[60vh]">
        <CommandEmpty>
          <div className="flex flex-col items-center gap-2 py-2 text-muted-foreground">
            <SearchIcon className="size-5 opacity-50" />
            <span>没有匹配的结果</span>
          </div>
        </CommandEmpty>

        {query.trim().length < 2 ? (
          <>
            <CommandGroup heading="页面">
              {navItems.map((item) => {
                const Icon = item.icon
                return (
                  <CommandItem key={item.to} value={`page ${item.title} ${item.to}`} onSelect={() => go(item.to)}>
                    <Icon className="text-muted-foreground" />
                    <span>{item.title}</span>
                    <CommandShortcut>
                      <ArrowRightIcon className="size-3 opacity-50" />
                    </CommandShortcut>
                  </CommandItem>
                )
              })}
            </CommandGroup>

            {buckets.length > 0 ? (
              <>
                <CommandSeparator />
                <CommandGroup heading="存储桶">
                  {buckets.slice(0, 12).map((b) => (
                    <CommandItem
                      key={b.name}
                      value={`bucket ${b.name}`}
                      onSelect={() => go(`/buckets/${encodeURIComponent(b.name)}`)}
                    >
                      <BoxesIcon className="text-muted-foreground" />
                      <span className="truncate">{b.name}</span>
                      <CommandShortcut className="tracking-normal">
                        {b.object_count} 对象 · {formatBytes(b.total_bytes)}
                      </CommandShortcut>
                    </CommandItem>
                  ))}
                </CommandGroup>
              </>
            ) : null}

            {onUploadClick ? (
              <>
                <CommandSeparator />
                <CommandGroup heading="操作">
                  <CommandItem
                    value="action upload 上传文件"
                    onSelect={() => {
                      onOpenChange(false)
                      onUploadClick()
                    }}
                  >
                    <UploadIcon className="text-muted-foreground" />
                    <span>上传文件到当前目录</span>
                  </CommandItem>
                </CommandGroup>
              </>
            ) : null}
          </>
        ) : null}

        {results.length > 0 ? (
          <>
            <CommandSeparator />
            <CommandGroup heading="对象">
              {results.map((item) => (
                <CommandItem
                  key={`${item.bucket}/${item.key}`}
                  value={`object ${item.bucket} ${item.key}`}
                  onSelect={() => go(`/buckets/${encodeURIComponent(item.bucket)}?key=${encodeURIComponent(item.key)}`)}
                >
                  <FileIcon className="text-muted-foreground" />
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate">{item.key}</span>
                    <span className="truncate text-[11px] text-muted-foreground">{item.bucket}</span>
                  </div>
                  <CommandShortcut className="tracking-normal">{formatBytes(item.size)}</CommandShortcut>
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        ) : null}
      </CommandList>
    </CommandDialog>
  )
}
