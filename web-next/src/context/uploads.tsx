/**
 * 全局上传队列：小文件直传、大文件分片（支持断点续传），并发受控，跨页面可见。
 */
import * as React from "react"
import { uploadObject, type ResumeRecord, type UploadResult } from "@/lib/api"

export type UploadStatus = "queued" | "uploading" | "done" | "error" | "canceled"

export interface UploadTask {
  id: string
  bucket: string
  prefix: string
  key: string
  file: File
  progress: number
  status: UploadStatus
  error?: string
  result?: UploadResult
  resume?: ResumeRecord
  startedAt?: number
  finishedAt?: number
}

interface UploadsValue {
  tasks: UploadTask[]
  activeCount: number
  enqueue: (bucket: string, prefix: string, files: File[] | FileList, resume?: ResumeRecord) => void
  cancel: (id: string) => void
  retry: (id: string) => void
  remove: (id: string) => void
  clearFinished: () => void
  /** 订阅「某个桶有上传完成」，用于刷新对象列表。 */
  onCompleted: (cb: (task: UploadTask) => void) => () => void
}

const UploadsContext = React.createContext<UploadsValue | null>(null)

const CONCURRENCY = 3

let seq = 0
const nextId = () => `up-${Date.now().toString(36)}-${(seq += 1)}`

export function UploadsProvider({ children }: { children: React.ReactNode }) {
  const [tasks, setTasks] = React.useState<UploadTask[]>([])
  const controllers = React.useRef(new Map<string, AbortController>())
  const listeners = React.useRef(new Set<(t: UploadTask) => void>())
  const running = React.useRef(new Set<string>())
  const tasksRef = React.useRef<UploadTask[]>([])
  tasksRef.current = tasks

  const patch = React.useCallback((id: string, next: Partial<UploadTask>) => {
    setTasks((prev) => prev.map((t) => (t.id === id ? { ...t, ...next } : t)))
  }, [])

  const run = React.useCallback(
    async (task: UploadTask) => {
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

  // 调度：保持最多 CONCURRENCY 个任务在传
  React.useEffect(() => {
    if (running.current.size >= CONCURRENCY) return
    const next = tasks.find((t) => t.status === "queued" && !running.current.has(t.id))
    if (!next) return
    void run(next)
  }, [tasks, run])

  const enqueue = React.useCallback(
    (bucket: string, prefix: string, files: File[] | FileList, resume?: ResumeRecord) => {
      const list = Array.from(files)
      const created: UploadTask[] = list.map((file) => ({
        id: nextId(),
        bucket,
        prefix,
        key: resume ? resume.key : `${prefix}${file.name}`,
        file,
        progress: 0,
        status: "queued",
        resume,
      }))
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
    setTasks((prev) => prev.map((t) => (t.id === id && t.status === "queued" ? { ...t, status: "canceled" } : t)))
  }, [])

  const retry = React.useCallback((id: string) => {
    setTasks((prev) => prev.map((t) => (t.id === id ? { ...t, status: "queued", progress: 0, error: undefined } : t)))
  }, [])

  const remove = React.useCallback((id: string) => {
    controllers.current.get(id)?.abort()
    setTasks((prev) => prev.filter((t) => t.id !== id))
  }, [])

  const clearFinished = React.useCallback(() => {
    setTasks((prev) => prev.filter((t) => t.status === "uploading" || t.status === "queued"))
  }, [])

  const onCompleted = React.useCallback((cb: (t: UploadTask) => void) => {
    listeners.current.add(cb)
    return () => {
      listeners.current.delete(cb)
    }
  }, [])

  const activeCount = tasks.filter((t) => t.status === "uploading" || t.status === "queued").length

  const value = React.useMemo<UploadsValue>(
    () => ({ tasks, activeCount, enqueue, cancel, retry, remove, clearFinished, onCompleted }),
    [tasks, activeCount, enqueue, cancel, retry, remove, clearFinished, onCompleted],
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
