import { motion } from "motion/react"
import { useEffect, useRef, useState } from "react"
import { Outlet, useLocation } from "react-router-dom"

import { stats } from "@/lib/api"
import { AdminWaveBackground } from "@/components/AdminWaveBackground"
import { Sidebar } from "./Sidebar"
import { Topbar } from "./Topbar"
import { MobileNav } from "./MobileNav"
import { CommandPalette } from "./CommandPalette"
import { UploadPanel } from "./UploadPanel"
import { useUploads } from "@/context/uploads"

type Summary = {
  buckets: number
  objects: number
  total_bytes: number
  keys: number
}

export function AppShell() {
  const location = useLocation()
  const [summary, setSummary] = useState<Summary | null>(null)
  const [commandOpen, setCommandOpen] = useState(false)
  const [uploadsOpen, setUploadsOpen] = useState(true)
  const { activeCount } = useUploads()
  const mainRef = useRef<HTMLElement>(null)

  useEffect(() => {
    let alive = true
    const load = () =>
      stats
        .get()
        .then((data) => {
          if (alive) {
            setSummary({
              buckets: data.buckets,
              objects: data.objects,
              total_bytes: data.total_bytes,
              keys: data.access_keys,
            })
          }
        })
        .catch(() => {})
    void load()
    const timer = setInterval(() => {
      if (!document.hidden) void load()
    }, 15_000)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [])

  useEffect(() => {
    if (activeCount > 0) setUploadsOpen(true)
  }, [activeCount])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault()
        setCommandOpen((o) => !o)
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0, behavior: "auto" })
  }, [location.pathname, location.search])

  return (
    <div className="admin-shell relative flex h-dvh overflow-hidden bg-[var(--paper)] text-[var(--ink)]">
      <AdminWaveBackground />
      <div className="noise-overlay" />
      <Sidebar summary={summary} />
      <div className="relative z-10 flex min-w-0 flex-1 flex-col">
        <Topbar onOpenCommand={() => setCommandOpen(true)} onOpenUploads={() => setUploadsOpen(true)} />
        <main ref={mainRef} className="relative flex-1 overflow-x-hidden overflow-y-auto">
          <motion.div
            key={location.pathname}
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
          >
            <div className="mx-auto w-full max-w-[1480px] px-3 pt-3 pb-5 md:px-5 md:pt-4 md:pb-8 lg:px-6">
              <Outlet />
            </div>
          </motion.div>
        </main>
        <MobileNav />
      </div>
      <UploadPanel open={uploadsOpen} onOpenChange={setUploadsOpen} />
      <CommandPalette open={commandOpen} onOpenChange={setCommandOpen} onUploadClick={() => setUploadsOpen(true)} />
    </div>
  )
}
