import { ActivityIcon, ArrowRightIcon, BellIcon, ChartLineIcon, ClockIcon, KeyRoundIcon, ServerIcon, WorkflowIcon } from "lucide-react"

import { PageHeader } from "@/components/design"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { EncryptionTab } from "./system/EncryptionTab"
import { HealthTab } from "./system/HealthTab"
import { JobsTab } from "./system/JobsTab"
import { LogsTab } from "./system/LogsTab"
import { MaintenanceTab } from "./system/MaintenanceTab"
import { MigrateTab } from "./system/MigrateTab"
import { MonitorTab } from "./system/MonitorTab"
import { SettingsTab } from "./system/SettingsTab"

export function SystemPage() {
  return (
    <div className="flex flex-col">
      <PageHeader eyebrow="运维" title="系统" subtitle="服务健康状态、运行参数与维护工具。" />

      <Tabs defaultValue="health" className="gap-3">
        <TabsList className="no-scrollbar max-w-full justify-start overflow-x-auto">
          <TabsTrigger value="health">
            <ActivityIcon />
            健康
          </TabsTrigger>
          <TabsTrigger value="monitor">
            <ChartLineIcon />
            监控
          </TabsTrigger>
          <TabsTrigger value="settings">
            <ServerIcon />
            设置
          </TabsTrigger>
          <TabsTrigger value="maintenance">
            <WorkflowIcon />
            维护
          </TabsTrigger>
          <TabsTrigger value="encryption">
            <KeyRoundIcon />
            加密
          </TabsTrigger>
          <TabsTrigger value="migrate">
            <ArrowRightIcon />
            迁移
          </TabsTrigger>
          <TabsTrigger value="jobs">
            <ClockIcon />
            任务
          </TabsTrigger>
          <TabsTrigger value="logs">
            <BellIcon />
            日志
          </TabsTrigger>
        </TabsList>

        <TabsContent value="health">
          <HealthTab />
        </TabsContent>
        <TabsContent value="monitor">
          <MonitorTab />
        </TabsContent>
        <TabsContent value="settings">
          <SettingsTab />
        </TabsContent>
        <TabsContent value="maintenance">
          <MaintenanceTab />
        </TabsContent>
        <TabsContent value="encryption">
          <EncryptionTab />
        </TabsContent>
        <TabsContent value="migrate">
          <MigrateTab />
        </TabsContent>
        <TabsContent value="jobs">
          <JobsTab />
        </TabsContent>
        <TabsContent value="logs">
          <LogsTab />
        </TabsContent>
      </Tabs>
    </div>
  )
}
