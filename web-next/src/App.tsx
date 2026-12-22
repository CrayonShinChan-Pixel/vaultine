import * as React from "react"
import { HashRouter, Navigate, Outlet, Route, Routes } from "react-router-dom"

import { AppShell } from "@/components/layout/AppShell"
import { AuthProvider, useAuth } from "@/lib/auth"
import { UploadsProvider } from "@/context/uploads"
import { LoginPage } from "@/pages/LoginPage"
import { NotFoundPage } from "@/pages/NotFoundPage"

const loadOverview = () => import("@/pages/OverviewPage").then((m) => ({ default: m.OverviewPage }))
const loadBuckets = () => import("@/pages/BucketsPage").then((m) => ({ default: m.BucketsPage }))
const loadBucketDetail = () => import("@/pages/BucketDetailPage").then((m) => ({ default: m.BucketDetailPage }))
const loadBucketSettings = () =>
  import("@/pages/BucketSettingsPage").then((m) => ({ default: m.BucketSettingsPage }))
const loadSearch = () => import("@/pages/SearchPage").then((m) => ({ default: m.SearchPage }))
const loadRecycle = () => import("@/pages/RecyclePage").then((m) => ({ default: m.RecyclePage }))
const loadShares = () => import("@/pages/SharesPage").then((m) => ({ default: m.SharesPage }))
const loadKeys = () => import("@/pages/KeysPage").then((m) => ({ default: m.KeysPage }))
const loadUsers = () => import("@/pages/UsersPage").then((m) => ({ default: m.UsersPage }))
const loadAudit = () => import("@/pages/AuditPage").then((m) => ({ default: m.AuditPage }))
const loadSystem = () => import("@/pages/SystemPage").then((m) => ({ default: m.SystemPage }))
const loadDocs = () => import("@/pages/DocsPage").then((m) => ({ default: m.DocsPage }))
const loadAccount = () => import("@/pages/AccountPage").then((m) => ({ default: m.AccountPage }))

const OverviewPage = React.lazy(loadOverview)
const BucketsPage = React.lazy(loadBuckets)
const BucketDetailPage = React.lazy(loadBucketDetail)
const BucketSettingsPage = React.lazy(loadBucketSettings)
const SearchPage = React.lazy(loadSearch)
const RecyclePage = React.lazy(loadRecycle)
const SharesPage = React.lazy(loadShares)
const KeysPage = React.lazy(loadKeys)
const UsersPage = React.lazy(loadUsers)
const AuditPage = React.lazy(loadAudit)
const SystemPage = React.lazy(loadSystem)
const DocsPage = React.lazy(loadDocs)
const AccountPage = React.lazy(loadAccount)

const PREFETCH_PAGES = [
  loadOverview,
  loadBuckets,
  loadBucketDetail,
  loadBucketSettings,
  loadSearch,
  loadRecycle,
  loadShares,
  loadKeys,
  loadUsers,
  loadAudit,
  loadSystem,
  loadDocs,
  loadAccount,
]

function PageFallback() {
  return (
    <div className="flex flex-col gap-4" aria-busy="true">
      <div className="h-8 w-48 animate-pulse rounded-lg bg-[var(--surface-3)]" />
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="h-28 animate-pulse rounded-2xl bg-[var(--surface-3)]" />
        ))}
      </div>
      <div className="h-64 animate-pulse rounded-2xl bg-[var(--surface-3)]" />
    </div>
  )
}

function BootScreen() {
  return (
    <div className="grid min-h-dvh place-items-center bg-[var(--paper)]">
      <div className="relative grid size-12 place-items-center">
        <span className="absolute inset-0 animate-ping rounded-full bg-[var(--brand)]/20" />
        <span className="size-3 animate-pulse rounded-full bg-[var(--brand)]" />
      </div>
    </div>
  )
}

function RequireAuth() {
  const { user, ready } = useAuth()
  if (!ready) return <BootScreen />
  if (!user) return <Navigate replace to="/login" />
  return <Outlet />
}

function RequireAdmin() {
  const { user } = useAuth()
  if (user?.role !== "admin") return <Navigate replace to="/" />
  return <Outlet />
}

function Lazy({ children }: { children: React.ReactNode }) {
  return <React.Suspense fallback={<PageFallback />}>{children}</React.Suspense>
}

export default function App() {
  // 首屏渲染完成后利用空闲时间预取页面 chunk，避免首次切换路由时等待动态加载。
  React.useEffect(() => {
    const prefetch = () => {
      for (const load of PREFETCH_PAGES) {
        void load().catch(() => {})
      }
    }
    const idle = (window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number
      cancelIdleCallback?: (id: number) => void
    }).requestIdleCallback
    if (idle) {
      const id = idle(prefetch, { timeout: 1500 })
      return () => (window as Window & { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback?.(id)
    }
    const timer = window.setTimeout(prefetch, 600)
    return () => window.clearTimeout(timer)
  }, [])

  return (
    <AuthProvider>
      <HashRouter>
        <Routes>
          <Route element={<LoginPage />} path="/login" />
          <Route element={<RequireAuth />}>
            <Route element={<UploadsProvider><AppShell /></UploadsProvider>}>
              <Route element={<Lazy><OverviewPage /></Lazy>} index />
              <Route element={<Lazy><BucketsPage /></Lazy>} path="/buckets" />
              <Route element={<Lazy><BucketSettingsPage /></Lazy>} path="/buckets/:bucket/settings" />
              <Route element={<Lazy><BucketDetailPage /></Lazy>} path="/buckets/:bucket" />
              <Route element={<Lazy><SearchPage /></Lazy>} path="/search" />
              <Route element={<Lazy><RecyclePage /></Lazy>} path="/recycle" />
              <Route element={<Lazy><SharesPage /></Lazy>} path="/shares" />
              <Route element={<Lazy><KeysPage /></Lazy>} path="/keys" />
              <Route element={<Lazy><AccountPage /></Lazy>} path="/account" />
              <Route element={<Lazy><DocsPage /></Lazy>} path="/docs" />
              <Route element={<RequireAdmin />}>
                <Route element={<Lazy><UsersPage /></Lazy>} path="/users" />
                <Route element={<Lazy><AuditPage /></Lazy>} path="/audit" />
                <Route element={<Navigate replace to="/system/health" />} path="/system" />
                <Route element={<Lazy><SystemPage /></Lazy>} path="/system/:section" />
              </Route>
              <Route element={<NotFoundPage />} path="*" />
            </Route>
          </Route>
          <Route element={<Navigate replace to="/" />} path="*" />
        </Routes>
      </HashRouter>
    </AuthProvider>
  )
}
