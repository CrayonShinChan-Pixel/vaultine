import * as React from "react"
import { AuthProvider, useAuth } from "@/context/auth"
import { UploadsProvider } from "@/context/uploads"
import { AppShell } from "@/components/layout/app-shell"
import { PageTransition } from "@/components/motion"
import { ThemeProvider } from "@/components/theme-provider"
import { RouterProvider, useRouter } from "@/lib/router"
import { LoginPage } from "@/pages/login"
import { NotFoundPage } from "@/pages/not-found"

// 路由级代码分割：首屏只加载登录与概览
const OverviewPage = React.lazy(() => import("@/pages/overview").then((m) => ({ default: m.OverviewPage })))
const BucketsPage = React.lazy(() => import("@/pages/buckets").then((m) => ({ default: m.BucketsPage })))
const BucketDetailPage = React.lazy(() => import("@/pages/bucket-detail").then((m) => ({ default: m.BucketDetailPage })))
const BucketSettingsPage = React.lazy(() =>
  import("@/pages/bucket-settings").then((m) => ({ default: m.BucketSettingsPage })),
)
const SearchPage = React.lazy(() => import("@/pages/search").then((m) => ({ default: m.SearchPage })))
const RecyclePage = React.lazy(() => import("@/pages/recycle").then((m) => ({ default: m.RecyclePage })))
const SharesPage = React.lazy(() => import("@/pages/shares").then((m) => ({ default: m.SharesPage })))
const KeysPage = React.lazy(() => import("@/pages/keys").then((m) => ({ default: m.KeysPage })))
const UsersPage = React.lazy(() => import("@/pages/users").then((m) => ({ default: m.UsersPage })))
const AuditPage = React.lazy(() => import("@/pages/audit").then((m) => ({ default: m.AuditPage })))
const SystemPage = React.lazy(() => import("@/pages/system").then((m) => ({ default: m.SystemPage })))
const DocsPage = React.lazy(() => import("@/pages/docs").then((m) => ({ default: m.DocsPage })))
const AccountPage = React.lazy(() => import("@/pages/account").then((m) => ({ default: m.AccountPage })))

function PageFallback() {
  return (
    <div className="flex flex-col gap-4" aria-busy="true">
      <div className="h-8 w-48 animate-shimmer rounded-lg bg-muted/50" />
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="h-28 animate-shimmer rounded-xl bg-muted/40" />
        ))}
      </div>
      <div className="h-64 animate-shimmer rounded-xl bg-muted/40" />
    </div>
  )
}

function Routes() {
  const { route } = useRouter()
  const [first, second, third] = route.segments

  let page: React.ReactNode
  if (!first) page = <OverviewPage />
  else if (first === "buckets" && second && third === "settings") page = <BucketSettingsPage bucket={second} />
  else if (first === "buckets" && second) page = <BucketDetailPage bucket={second} />
  else if (first === "buckets") page = <BucketsPage />
  else if (first === "search") page = <SearchPage />
  else if (first === "recycle") page = <RecyclePage />
  else if (first === "shares") page = <SharesPage />
  else if (first === "keys") page = <KeysPage />
  else if (first === "users") page = <UsersPage />
  else if (first === "audit") page = <AuditPage />
  else if (first === "system") page = <SystemPage />
  else if (first === "docs") page = <DocsPage />
  else if (first === "account") page = <AccountPage />
  else page = <NotFoundPage />

  return (
    <PageTransition pageKey={route.path} className="min-w-0">
      <React.Suspense fallback={<PageFallback />}>{page}</React.Suspense>
    </PageTransition>
  )
}

function BootScreen() {
  return (
    <div className="grid min-h-svh place-items-center bg-background">
      <div className="relative grid size-12 place-items-center">
        <span className="absolute inset-0 animate-ping rounded-full bg-brand/20" />
        <span className="size-3 animate-pulse rounded-full bg-brand" />
      </div>
    </div>
  )
}

function Root() {
  const { user, ready } = useAuth()
  if (!ready) return <BootScreen />
  if (!user) return <LoginPage />
  return (
    <AppShell>
      <Routes />
    </AppShell>
  )
}

export default function App() {
  return (
    <ThemeProvider>
      <RouterProvider>
        <AuthProvider>
          <UploadsProvider>
            <Root />
          </UploadsProvider>
        </AuthProvider>
      </RouterProvider>
    </ThemeProvider>
  )
}
