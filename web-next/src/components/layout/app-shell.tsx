import * as React from "react"
import { Toaster } from "@/components/ui/sonner"
import { TooltipProvider } from "@/components/ui/tooltip"
import { useUploads } from "@/context/uploads"
import { useRouter } from "@/lib/router"
import { BottomNav } from "./bottom-nav"
import { CommandPalette } from "./command-palette"
import { Sidebar } from "./sidebar"
import { TopBar } from "./top-bar"
import { UploadPanel } from "./upload-panel"

export function AppShell({ children }: { children: React.ReactNode }) {
  const [commandOpen, setCommandOpen] = React.useState(false)
  const [uploadsOpen, setUploadsOpen] = React.useState(true)
  const { activeCount } = useUploads()
  const { route } = useRouter()
  const mainRef = React.useRef<HTMLElement>(null)

  // ⌘K / Ctrl+K 打开命令面板
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault()
        setCommandOpen((o) => !o)
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  // 有新上传任务时自动展开面板
  React.useEffect(() => {
    if (activeCount > 0) setUploadsOpen(true)
  }, [activeCount])

  // 路由切换后内容区回到顶部（侧边栏与顶栏保持固定）
  React.useEffect(() => {
    mainRef.current?.scrollTo({ top: 0 })
  }, [route.path])

  return (
    <TooltipProvider delay={180}>
      <div className="flex h-svh overflow-hidden bg-background">
        <Sidebar onOpenCommand={() => setCommandOpen(true)} />

        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <TopBar onOpenCommand={() => setCommandOpen(true)} onOpenUploads={() => setUploadsOpen(true)} />
          <main
            ref={mainRef}
            className="page-wash mx-auto w-full max-w-[1280px] flex-1 overflow-y-auto overscroll-contain px-4 pt-5 pb-28 sm:px-6 sm:pt-6 md:px-8 md:pt-7 md:pb-12 lg:px-10 lg:pt-8"
          >
            {children}
          </main>
        </div>

        <BottomNav />
        <UploadPanel open={uploadsOpen} onOpenChange={setUploadsOpen} />
        <CommandPalette open={commandOpen} onOpenChange={setCommandOpen} />
        <Toaster position="top-center" richColors closeButton />
      </div>
    </TooltipProvider>
  )
}
