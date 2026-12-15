import { CheckCircle2Icon, ChevronDownIcon, ChevronUpIcon, CircleAlertIcon, FileIcon, Loader2Icon, XIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"
import { AnimatePresence, motion } from "@/components/motion"
import { useUploads, type UploadTask } from "@/context/uploads"
import { formatBytes } from "@/lib/format"
import { cn } from "@/lib/utils"

/** 悬浮上传队列面板。 */
export function UploadPanel({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (o: boolean) => void
}) {
  const { tasks, activeCount, clearFinished, cancel, retry, remove } = useUploads()
  const doneCount = tasks.filter((t) => t.status === "done").length
  const errorCount = tasks.filter((t) => t.status === "error").length

  if (tasks.length === 0) return null

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-20 z-40 flex justify-center px-3 md:right-6 md:bottom-6 md:left-auto md:justify-end md:px-0">
      <motion.div
        layout
        initial={{ opacity: 0, y: 24, scale: 0.96 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ type: "spring", stiffness: 380, damping: 32 }}
        className="pointer-events-auto w-full max-w-sm overflow-hidden rounded-2xl border border-border/80 bg-popover shadow-float"
      >
        <button
          type="button"
          onClick={() => onOpenChange(!open)}
          className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left outline-none transition-colors hover:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <span className="grid size-6 place-items-center rounded-full bg-brand-soft text-brand">
            {activeCount > 0 ? <Loader2Icon className="size-3.5 animate-spin" /> : <CheckCircle2Icon className="size-3.5" />}
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium">
              {activeCount > 0 ? `正在上传 ${activeCount} 个文件` : "上传完成"}
            </p>
            <p className="truncate text-[11px] text-muted-foreground">
              {doneCount} 成功{errorCount > 0 ? ` · ${errorCount} 失败` : ""} · 共 {tasks.length} 个
            </p>
          </div>
          {activeCount === 0 ? (
            <Button
              variant="ghost"
              size="xs"
              onClick={(e) => {
                e.stopPropagation()
                clearFinished()
              }}
            >
              清除
            </Button>
          ) : null}
          {open ? <ChevronDownIcon className="size-4 text-muted-foreground" /> : <ChevronUpIcon className="size-4 text-muted-foreground" />}
        </button>

        <AnimatePresence initial={false}>
          {open ? (
            <motion.div
              key="list"
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.32, ease: [0.16, 1, 0.3, 1] }}
              className="overflow-hidden border-t border-border/70"
            >
              <div className="max-h-[46vh] divide-y divide-border/60 overflow-y-auto">
                <AnimatePresence initial={false}>
                  {tasks.map((task) => (
                    <motion.div
                      key={task.id}
                      layout
                      initial={{ opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, height: 0 }}
                      transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
                    >
                      <UploadRow task={task} onCancel={cancel} onRetry={retry} onRemove={remove} />
                    </motion.div>
                  ))}
                </AnimatePresence>
              </div>
            </motion.div>
          ) : null}
        </AnimatePresence>
      </motion.div>
    </div>
  )
}

function UploadRow({
  task,
  onCancel,
  onRetry,
  onRemove,
}: {
  task: UploadTask
  onCancel: (id: string) => void
  onRetry: (id: string) => void
  onRemove: (id: string) => void
}) {
  const active = task.status === "uploading" || task.status === "queued"

  return (
    <div className="flex items-center gap-3 px-3.5 py-2.5">
      <span
        className={cn(
          "grid size-8 shrink-0 place-items-center rounded-lg",
          task.status === "error" ? "bg-destructive/10 text-destructive" : "bg-muted text-muted-foreground",
        )}
      >
        {task.status === "error" ? <CircleAlertIcon className="size-4" /> : <FileIcon className="size-4" />}
      </span>

      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-2">
          <p className="truncate text-sm">{task.file.name}</p>
          <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
            {task.status === "error" ? "失败" : `${Math.round(task.progress)}%`}
          </span>
        </div>
        <p className="truncate text-[11px] text-muted-foreground">
          {task.bucket}/{task.key}
        </p>
        {active ? (
          <Progress value={task.progress} className="mt-1.5 [&>[data-slot=progress-track]]:h-1" />
        ) : null}
        {task.status === "error" && task.error ? (
          <p className="mt-1 truncate text-[11px] text-destructive">{task.error}</p>
        ) : null}
        {task.status === "done" ? (
          <p className="mt-0.5 text-[11px] text-muted-foreground">{formatBytes(task.file.size)} · 已完成</p>
        ) : null}
      </div>

      {active ? (
        <Button variant="ghost" size="icon-xs" onClick={() => onCancel(task.id)} aria-label="取消">
          <XIcon className="size-3.5" />
        </Button>
      ) : task.status === "error" ? (
        <Button variant="ghost" size="xs" onClick={() => onRetry(task.id)}>
          重试
        </Button>
      ) : (
        <Button variant="ghost" size="icon-xs" onClick={() => onRemove(task.id)} aria-label="移除">
          <XIcon className="size-3.5" />
        </Button>
      )}
    </div>
  )
}
