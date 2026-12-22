import type * as React from "react"
import { Navigate, useParams } from "react-router-dom"

import { PageHeader } from "@/components/design"
import { EncryptionTab } from "./system/EncryptionTab"
import { HealthTab } from "./system/HealthTab"
import { JobsTab } from "./system/JobsTab"
import { LogsTab } from "./system/LogsTab"
import { MaintenanceTab } from "./system/MaintenanceTab"
import { MigrateTab } from "./system/MigrateTab"
import { MonitorTab } from "./system/MonitorTab"
import { SettingsTab } from "./system/SettingsTab"

interface SystemSection {
  title: string
  subtitle: string
  Component: React.ComponentType
}

const SECTIONS: Record<string, SystemSection> = {
  health: {
    title: "健康",
    subtitle: "服务健康状态、PostgreSQL / Redis 依赖、磁盘占用与版本更新。",
    Component: HealthTab,
  },
  monitor: {
    title: "监控",
    subtitle: "请求量、错误率与延迟趋势，以及最近窗口的 QPS 与运行统计。",
    Component: MonitorTab,
  },
  settings: {
    title: "设置",
    subtitle: "存储、备份策略与告警规则、OIDC、LDAP 等系统运行参数。",
    Component: SettingsTab,
  },
  maintenance: {
    title: "维护",
    subtitle: "服务只读/维护模式、巡检与备份操作、备份校验与配置导入导出。",
    Component: MaintenanceTab,
  },
  encryption: {
    title: "加密",
    subtitle: "SSE 主密钥状态、版本与密钥轮换管理。",
    Component: EncryptionTab,
  },
  migrate: {
    title: "迁移",
    subtitle: "创建与查看跨桶或外部对象迁移任务。",
    Component: MigrateTab,
  },
  jobs: {
    title: "任务",
    subtitle: "批量任务进度、取消/重试与通知重试队列统计。",
    Component: JobsTab,
  },
  logs: {
    title: "日志",
    subtitle: "服务运行日志按级别筛选与分页查看。",
    Component: LogsTab,
  },
}

/** 系统分类下的独立页面路由（/system/:section）。 */
export function SystemPage() {
  const { section = "health" } = useParams()
  const meta = SECTIONS[section]
  if (!meta) return <Navigate replace to="/system/health" />
  const Component = meta.Component
  return (
    <div className="flex flex-col">
      <PageHeader eyebrow="系统" title={meta.title} subtitle={meta.subtitle} />
      <div key={section}>
        <Component />
      </div>
    </div>
  )
}
