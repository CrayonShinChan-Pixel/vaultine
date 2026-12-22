import { CompassIcon, HomeIcon } from "lucide-react"
import { useNavigate } from "react-router-dom"

import { EmptyState } from "@/components/design"
import { Button } from "@/components/ui/button"

export function NotFoundPage() {
  const navigate = useNavigate()
  return (
    <div className="py-16">
      <EmptyState
        icon={<CompassIcon />}
        title="页面不存在"
        hint="你访问的页面可能已被移动或删除。"
        action={
          <Button className="h-9 rounded-[10px]" onClick={() => navigate("/")}>
            <HomeIcon className="size-4" />
            返回概览
          </Button>
        }
      />
    </div>
  )
}
