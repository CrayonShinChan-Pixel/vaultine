import { CompassIcon, HomeIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { EmptyBlock } from "@/components/common/states"
import { useRouter } from "@/lib/router"

export function NotFoundPage() {
  const { navigate } = useRouter()
  return (
    <div className="py-16">
      <EmptyBlock
        icon={<CompassIcon />}
        title="页面不存在"
       
        action={
          <Button onClick={() => navigate("/")}>
            <HomeIcon className="size-4" />
            返回概览
          </Button>
        }
      />
    </div>
  )
}
