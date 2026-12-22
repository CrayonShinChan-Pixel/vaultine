import { useEffect, useRef } from "react"

import { useThemeMode } from "@/lib/theme"

// 暗色后台动态波浪粒子背景：轻量 Canvas 点阵波场 + CSS 柔光。
// 只在暗色主题挂载，页面不可见或系统减少动态效果时停止动画。
export function AdminWaveBackground() {
  const { theme } = useThemeMode()
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  useEffect(() => {
    if (theme !== "dark") return
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext("2d")
    if (!ctx) return

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches
    let raf = 0
    let width = 0
    let height = 0
    let dpr = 1
    let visible = !document.hidden

    const resize = () => {
      const rect = canvas.getBoundingClientRect()
      width = Math.max(1, rect.width)
      height = Math.max(1, rect.height)
      dpr = Math.min(window.devicePixelRatio || 1, 1.5)
      canvas.width = Math.round(width * dpr)
      canvas.height = Math.round(height * dpr)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }

    const draw = (timestamp: number) => {
      ctx.clearRect(0, 0, width, height)
      if (width < 10 || height < 10) return
      const t = reducedMotion ? 16 : timestamp / 1000
      const baseHue = (((t * 10) % 360) + 360) % 360
      const cols = Math.max(26, Math.min(48, Math.floor(width / 32)))
      const rows = Math.max(9, Math.min(16, Math.floor(height / 60)))
      const rowXs = new Float32Array(cols)
      const rowYs = new Float32Array(cols)

      const layers = [
        {
          base: 0.16,
          span: 0.76,
          amp: 0.022,
          alpha: 0.24,
          hueOffset: 0,
          speed: 0.3,
          phase: 1.7,
          radius: 0.95,
        },
        {
          base: 0.08,
          span: 0.86,
          amp: 0.038,
          alpha: 0.4,
          hueOffset: 64,
          speed: 0.42,
          phase: 0,
          radius: 1.3,
        },
      ]

      for (const layer of layers) {
        for (let row = 0; row < rows; row++) {
          const depth = row / (rows - 1)
          const baseY = height * (layer.base + depth * layer.span)
          const amp = height * layer.amp * (0.35 + depth * 0.95)
          const phase = t * layer.speed * (0.75 + depth * 0.35) + depth * 5.4 + layer.phase

          for (let col = 0; col < cols; col++) {
            const nx = cols > 1 ? col / (cols - 1) : 0.5
            const x = nx * width
            const sx = nx * 2 - 1
            const y =
              baseY +
              Math.sin(sx * 2.4 + phase) * amp +
              Math.sin(sx * 5.1 - phase * 0.55 + depth * 2.6) * amp * 0.42
            rowXs[col] = x
            rowYs[col] = y

            const crest = 0.5 + 0.5 * Math.sin(sx * 3.1 + phase * 1.15 + depth * 2.1)
            const alpha = layer.alpha * (0.16 + depth * 0.84) * (0.35 + crest * 0.9)
            if (alpha < 0.008) continue
            const radius = layer.radius * (0.55 + depth * 0.9)
            const hue = (baseHue + layer.hueOffset + nx * 110 + depth * 18) % 360
            ctx.fillStyle = `hsla(${hue.toFixed(1)}, 90%, 71%, ${alpha.toFixed(3)})`
            ctx.beginPath()
            ctx.arc(x, y, radius, 0, Math.PI * 2)
            ctx.fill()
          }

          ctx.beginPath()
          ctx.moveTo(rowXs[0], rowYs[0])
          for (let col = 1; col < cols; col++) {
            ctx.lineTo(rowXs[col], rowYs[col])
          }
          ctx.strokeStyle = `hsla(${((baseHue + layer.hueOffset + 22) % 360).toFixed(1)}, 88%, 71%, ${(
            layer.alpha *
            0.16 *
            (0.25 + depth * 0.75)
          ).toFixed(3)})`
          ctx.lineWidth = 0.7
          ctx.stroke()
        }
      }
    }

    let lastFrame = 0
    const frame = (timestamp: number) => {
      if (!visible) return
      // 波浪背景属于装饰层，限制到约 30fps，避免和路由切换/滚动抢主线程。
      if (timestamp - lastFrame >= 32) {
        lastFrame = timestamp
        draw(timestamp)
      }
      if (!reducedMotion && visible) raf = requestAnimationFrame(frame)
    }

    const start = () => {
      cancelAnimationFrame(raf)
      if (!visible) return
      if (reducedMotion) {
        draw(0)
        return
      }
      raf = requestAnimationFrame(frame)
    }

    resize()
    if (reducedMotion) draw(0)
    else start()

    const observer = new ResizeObserver(() => {
      resize()
      if (reducedMotion) draw(0)
    })
    observer.observe(canvas)

    const onVisibilityChange = () => {
      visible = !document.hidden
      if (visible) start()
      else cancelAnimationFrame(raf)
    }
    document.addEventListener("visibilitychange", onVisibilityChange)

    return () => {
      cancelAnimationFrame(raf)
      observer.disconnect()
      document.removeEventListener("visibilitychange", onVisibilityChange)
    }
  }, [theme])

  if (theme !== "dark") return null

  return (
    <div aria-hidden="true" className="admin-wave-wallpaper pointer-events-none absolute inset-0 z-0 overflow-hidden">
      <div className="admin-wave-glow admin-wave-glow-a" />
      <div className="admin-wave-glow admin-wave-glow-b" />
      <div className="admin-wave-glow admin-wave-glow-c" />
      <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" />
    </div>
  )
}
