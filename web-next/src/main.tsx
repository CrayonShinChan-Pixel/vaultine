import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { MotionConfig } from "motion/react"

import "./index.css"
import App from "./App"
import { ErrorBoundary } from "@/components/ErrorBoundary"
import { Toaster } from "@/components/ui/sonner"
import { TooltipProvider } from "@/components/ui/tooltip"
import { consumeOidcRedirect } from "@/lib/auth"
import { initTheme } from "@/lib/theme"

consumeOidcRedirect()
initTheme()

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <MotionConfig reducedMotion="user">
      <TooltipProvider delay={300}>
        <ErrorBoundary>
          <App />
        </ErrorBoundary>
        <Toaster position="top-right" richColors closeButton />
      </TooltipProvider>
    </MotionConfig>
  </StrictMode>,
)
