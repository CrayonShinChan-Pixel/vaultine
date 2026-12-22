/**
 * 全局上传队列：小文件直传、大文件分片（支持断点续传），并发受控，跨页面可见。
 * 任务元数据持久化到 localStorage：刷新/重开页面后恢复未完成任务（需重新选择
 * 本地文件以继续上传，已上传的分片会自动续传）。
 */
import * as React from "react"
import { uploadObject, type ResumeRecord, type UploadResult } from "@/lib/api"
import { useAuth } from "@/lib/auth"

export type UploadStatus = "queued" | "uploading" | "done" | "error" | "canceled" | "paused"

export interface UploadTask {
  id: string
  bucket: string
  prefix: string
  key: string
  file: File | null
  fileName: string
  fileSize: number
  fileType: string
  /** 相对路径（文件夹上传时保留目录结构） */
  relativePath?: string
  progress: number
  status: UploadStatus
  error?: string
  result?: UploadResult
  resume?: ResumeRecord
  createdAt: number
  startedAt?: number
  finishedAt?: number
}

export interface UploadInput {
  file: File
  relativePath?: string
}

interface UploadsValue {
  tasks: UploadTask[]
  activeCount: number
  pausedCount: number
  enqueue: (
    bucket: string,
    prefix: string,
    files: File[] | FileList | UploadInput[],
    resume?: ResumeRecord,
  ) => void
  cancel: (id: string) => void
  retry: (id: string) => void
  resumeWithFile: (id: string, file: File) => void
  remove: (id: string) => void
  clearFinished: () => void
  onCompleted: (cb: (task: UploadTask) => void) => () => void
}

const UploadsContext = React.createContext<UploadsValue | null>(null)

const CONCURRENCY = 3

let seq = 0
const nextId = () => `up-${Date.now().toString(36)}-${(seq += 1)}`

interface PersistedTask {
  id: string
  bucket: string
  prefix: string
  key: string
  fileName: string
  fileSize: number
  fileType?: string
  relativePath?: string
  progress: number
  status: UploadStatus
  error?: string
  resume?: ResumeRecord
  createdAt: number
  startedAt?: number
  finishedAt?: number
}

function loadPersisted(storageKey: string): UploadTask[] {
  try {
    const raw = JSON.parse(localStorage.getItem(storageKey) ?? "[]")
    if (!Array.isArray(raw)) return []
    const now = Date.now()
    return raw
      .filter(
        (r): r is PersistedTask =>
          !!r &&
          typeof r.id === "string" &&
          typeof r.bucket === "string" &&
          typeof r.key === "string" &&
          typeof r.fileName === "string" &&
          typeof r.fileSize === "number",
      )
      // Drop stale finished entries older than 2 days to keep storage small.
      .filter((r) => !(r.finishedAt && now - r.finishedAt > 2 * 24 * 3600 * 1000))
      .slice(0, 30)
      .map((r) => ({
        id: r.id,
        bucket: r.bucket,
        prefix: r.prefix ?? "",
        key: r.key,
        file: null,
        fileName: r.fileName,
        fileSize: r.fileSize,
        fileType: r.fileType ?? "",
        relativePath: r.relativePath,
        progress: r.progress ?? 0,
        // Interrupted in-flight tasks come back paused and ask for the file.
        status:
          r.status === "uploading" || r.status === "queued"
            ? "paused"
            : (r.status ?? "paused"),
        error: r.error,
        resume: r.resume,
        createdAt: r.createdAt ?? now,
        startedAt: r.startedAt,
        finishedAt: r.finishedAt,
      }))
  } catch {
    return []
  }
}

function persistTasks(storageKey: string, tasks: UploadTask[]) {
  try {
    const data: PersistedTask[] = tasks.slice(0, 30).map((t) => ({
      id: t.id,
      bucket: t.bucket,
      prefix: t.prefix,
      key: t.key,
      fileName: t.fileName,
      fileSize: t.fileSize,
      fileType: t.fileType,
      relativePath: t.relativePath,
      progress: t.progress,
      status: t.status,
      error: t.error,
      resume: t.resume,
      createdAt: t.createdAt,
      startedAt: t.startedAt,
      finishedAt: t.finishedAt,
    }))
    localStorage.setItem(storageKey, JSON.stringify(data))
  } catch {
    // 配额满时忽略
  }
}

function inputFile(item: File | UploadInput): { file: File; relativePath?: string } {
  if (item instanceof File) {
    const rel = (item as File & { webkitRelativePath?: string }).webkitRelativePath
    return { file: item, relativePath: rel || undefined }
  }
  return { file: item.file, relativePath: item.relativePath }
}

function normalizeRelative(rel: string | undefined, fileName: string): string {
  const raw = (rel ?? "").replace(/\\/g, "/").replace(/^\/+/, "")
  if (!raw) return fileName
  return raw
    .split("/")
    .filter((seg) => seg && seg !== "." && seg !== "..")
    .join("/")
}

export function UploadsProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth()
  const storageKey = `vaultine.upload-queue:${user?.username ?? "anonymous"}`
  const [tasks, setTasks] = React.useState<UploadTask[]>(() => loadPersisted(storageKey))
  const controllers = React.useRef(new Map<string, AbortController>())
  const listeners = React.useRef(new Set<(t: UploadTask) => void>())
  const running = React.useRef(new Set<string>())
  const tasksRef = React.useRef(tasks)
  tasksRef.current = tasks
  const storageKeyRef = React.useRef(storageKey)
  storageKeyRef.current = storageKey

  const patch = React.useCallback((id: string, next: Partial<UploadTask>) => {
    setTasks((prev) => prev.map((t) => (t.id === id ? { ...t, ...next } : t)))
  }, [])

  // Debounced persistence: progress ticks don't need a write per percent.
  React.useEffect(() => {
    const timer = window.setTimeout(() => persistTasks(storageKey, tasks), 300)
    return () => window.clearTimeout(timer)
  }, [storageKey, tasks])

  React.useEffect(() => {
    const flush = () => persistTasks(storageKeyRef.current, tasksRef.current)
    window.addEventListener("beforeunload", flush)
    return () => {
      window.removeEventListener("beforeunload", flush)
      flush()
    }
  }, [])

  const run = React.useCallback(
    async (task: UploadTask) => {
      if (!task.file) {
        patch(task.id, { status: "paused" })
        return
      }
      const ctrl = new AbortController()
      controllers.current.set(task.id, ctrl)
      running.current.add(task.id)
      patch(task.id, { status: "uploading", error: undefined, startedAt: Date.now(), progress: 0 })

      try {
        const result = await uploadObject(task.bucket, task.key, task.file, (pct) => patch(task.id, { progress: pct }), {
          resume: task.resume,
          signal: ctrl.signal,
        })
        const done: UploadTask = { ...task, status: "done", progress: 100, result, finishedAt: Date.now() }
        patch(task.id, { status: "done", progress: 100, result, finishedAt: Date.now() })
        listeners.current.forEach((cb) => cb(done))
      } catch (e) {
        if ((e as Error)?.name === "AbortError") {
          patch(task.id, { status: "canceled", finishedAt: Date.now() })
        } else {
          patch(task.id, {
            status: "error",
            error: e instanceof Error ? e.message : String(e),
            finishedAt: Date.now(),
          })
        }
      } finally {
        controllers.current.delete(task.id)
        running.current.delete(task.id)
      }
    },
    [patch],
  )

  React.useEffect(() => {
    if (running.current.size >= CONCURRENCY) return
    const next = tasks.find((t) => t.status === "queued" && t.file && !running.current.has(t.id))
    if (!next) return
    void run(next)
  }, [tasks, run])

  const enqueue = React.useCallback(
    (bucket: string, prefix: string, files: File[] | FileList | UploadInput[], resume?: ResumeRecord) => {
      const list = Array.from(files as ArrayLike<File | UploadInput>)
      const created: UploadTask[] = list.map((item) => {
        const { file, relativePath } = inputFile(item)
        const rel = normalizeRelative(relativePath, file.name)
        const key = resume ? resume.key : `${prefix}${rel}`
        return {
          id: nextId(),
          bucket,
          prefix,
          key,
          file,
          fileName: file.name,
          fileSize: file.size,
          fileType: file.type,
          relativePath: rel,
          progress: 0,
          status: "queued",
          resume,
          createdAt: Date.now(),
        }
      })
      setTasks((prev) => [...created, ...prev])
    },
    [],
  )

  const cancel = React.useCallback((id: string) => {
    const ctrl = controllers.current.get(id)
    if (ctrl) {
      ctrl.abort()
      return
    }
    setTasks((prev) =>
      prev.map((t) =>
        t.id === id && (t.status === "queued" || t.status === "paused")
          ? { ...t, status: "canceled", finishedAt: Date.now() }
          : t,
      ),
    )
  }, [])

  const retry = React.useCallback((id: string) => {
    setTasks((prev) =>
      prev.map((t) =>
        t.id === id && t.file
          ? { ...t, status: "queued", progress: 0, error: undefined, finishedAt: undefined }
          : t,
      ),
    )
  }, [])

  const resumeWithFile = React.useCallback(
    (id: string, file: File) => {
      patch(id, {
        file,
        fileName: file.name,
        fileSize: file.size,
        fileType: file.type,
        progress: 0,
        status: "queued",
        error: undefined,
        finishedAt: undefined,
      })
    },
    [patch],
  )

  const remove = React.useCallback((id: string) => {
    controllers.current.get(id)?.abort()
    setTasks((prev) => prev.filter((t) => t.id !== id))
  }, [])

  const clearFinished = React.useCallback(() => {
    setTasks((prev) =>
      prev.filter(
        (t) =>
          t.status === "uploading" || t.status === "queued" || t.status === "paused",
      ),
    )
  }, [])

  const onCompleted = React.useCallback((cb: (t: UploadTask) => void) => {
    listeners.current.add(cb)
    return () => {
      listeners.current.delete(cb)
    }
  }, [])

  const activeCount = tasks.filter((t) => t.status === "uploading" || t.status === "queued").length
  const pausedCount = tasks.filter((t) => t.status === "paused").length

  const value = React.useMemo<UploadsValue>(
    () => ({
      tasks,
      activeCount,
      pausedCount,
      enqueue,
      cancel,
      retry,
      resumeWithFile,
      remove,
      clearFinished,
      onCompleted,
    }),
    [tasks, activeCount, pausedCount, enqueue, cancel, retry, resumeWithFile, remove, clearFinished, onCompleted],
  )

  return <UploadsContext.Provider value={value}>{children}</UploadsContext.Provider>
}

export function useUploads(): UploadsValue {
  const ctx = React.useContext(UploadsContext)
  if (!ctx) throw new Error("useUploads must be used within UploadsProvider")
  return ctx
}

/** 订阅当前桶的上传完成事件。 */
export function useUploadCompleted(bucket: string | undefined, cb: () => void) {
  const { onCompleted } = useUploads()
  const ref = React.useRef(cb)
  ref.current = cb
  React.useEffect(() => {
    if (!bucket) return
    return onCompleted((t) => {
      if (t.bucket === bucket) ref.current()
    })
  }, [bucket, onCompleted])
}
