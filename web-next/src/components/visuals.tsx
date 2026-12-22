import * as React from "react"
import { useEffect, useMemo, useRef } from "react"
import { animate, motion, useInView } from "motion/react"
import { cn } from "@/lib/utils"

export function Sparkline({
  data,
  color = "var(--brand)",
  height = 44,
  fill = true,
  strokeWidth = 1.7,
  className,
}: {
  data: number[]
  color?: string
  height?: number
  fill?: boolean
  strokeWidth?: number
  className?: string
}) {
  const { line, area, id } = useMemo(() => {
    const w = 160
    const h = 48
    const pts = data.length ? data : [0, 0]
    const min = Math.min(...pts)
    const max = Math.max(...pts)
    const span = max - min || 1
    const stepX = w / Math.max(1, pts.length - 1)
    const coords = pts.map((v, i) => [i * stepX, h - 4 - ((v - min) / span) * (h - 10)] as const)
    let d = `M ${coords[0][0]},${coords[0][1]}`
    for (let i = 0; i < coords.length - 1; i++) {
      const [x0, y0] = coords[i]
      const [x1, y1] = coords[i + 1]
      const cx = (x0 + x1) / 2
      d += ` C ${cx},${y0} ${cx},${y1} ${x1},${y1}`
    }
    const a = `${d} L ${w},${h} L 0,${h} Z`
    return { line: d, area: a, id: `spark-${Math.random().toString(36).slice(2, 8)}` }
  }, [data])

  return (
    <svg
      viewBox="0 0 160 48"
      preserveAspectRatio="none"
      style={{ height, width: "100%", overflow: "visible" }}
      className={className}
    >
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.24" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      {fill && <path d={area} fill={`url(#${id})`} />}
      <motion.path
        d={line}
        fill="none"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
        initial={{ pathLength: 0, opacity: 0 }}
        animate={{ pathLength: 1, opacity: 1 }}
        transition={{ duration: 1.1, ease: [0.16, 1, 0.3, 1] }}
      />
    </svg>
  )
}

export function RingGauge({
  value,
  size = 68,
  stroke = 6,
  color = "var(--brand)",
  track = "var(--line)",
  children,
}: {
  value: number
  size?: number
  stroke?: number
  color?: string
  track?: string
  children?: React.ReactNode
}) {
  const r = (size - stroke) / 2
  const c = 2 * Math.PI * r
  const clamped = Math.max(0, Math.min(100, value))
  return (
    <div className="relative inline-flex items-center justify-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={track} strokeWidth={stroke} />
        <motion.circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={color}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={c}
          initial={{ strokeDashoffset: c }}
          animate={{ strokeDashoffset: c - (clamped / 100) * c }}
          transition={{ duration: 1.05, ease: [0.16, 1, 0.3, 1] }}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">{children}</div>
    </div>
  )
}

export function StatusDot({
  tone = "brand",
  pulse = false,
  size = 7,
  className,
}: {
  tone?: "brand" | "amber" | "rose" | "sky" | "muted" | "violet"
  pulse?: boolean
  size?: number
  className?: string
}) {
  const colors: Record<string, string> = {
    brand: "var(--brand)",
    amber: "var(--amber)",
    rose: "var(--rose)",
    sky: "var(--sky)",
    muted: "var(--ink-3)",
    violet: "var(--violet)",
  }
  return (
    <span
      className={cn("relative inline-flex shrink-0 rounded-full", pulse && "pulse-ring", className)}
      style={{ width: size, height: size, background: colors[tone], color: colors[tone] }}
    />
  )
}

export function Reveal({
  children,
  delay = 0,
  y = 14,
  className,
  once = true,
}: {
  children: React.ReactNode
  delay?: number
  y?: number
  className?: string
  once?: boolean
}) {
  const ref = useRef<HTMLDivElement>(null)
  const inView = useInView(ref, { once, margin: "-40px" })
  return (
    <motion.div
      ref={ref}
      className={className}
      initial={{ opacity: 0, y }}
      animate={inView ? { opacity: 1, y: 0 } : { opacity: 0, y }}
      transition={{ duration: 0.5, delay, ease: [0.16, 1, 0.3, 1] }}
    >
      {children}
    </motion.div>
  )
}

export function Stagger({
  children,
  className,
  delay = 0,
  gap = 0.05,
}: {
  children: React.ReactNode
  className?: string
  delay?: number
  gap?: number
}) {
  return (
    <motion.div
      className={className}
      initial="hidden"
      animate="show"
      variants={{
        hidden: {},
        show: { transition: { staggerChildren: gap, delayChildren: delay } },
      }}
    >
      {Array.isArray(children)
        ? children.map((child, i) => (
            <motion.div
              key={i}
              variants={{
                hidden: { opacity: 0, y: 14 },
                show: { opacity: 1, y: 0, transition: { duration: 0.45, ease: [0.16, 1, 0.3, 1] } },
              }}
            >
              {child}
            </motion.div>
          ))
        : children}
    </motion.div>
  )
}

export function AnimatedNumber({
  value,
  format,
  duration = 0.8,
  className,
}: {
  value: number
  format?: (n: number) => string
  duration?: number
  className?: string
}) {
  const display = useAnimatedNumber(value, duration)
  return <span className={cn("tabular-nums", className)}>{format ? format(display) : Math.round(display)}</span>
}

export function useAnimatedNumber(value: number, duration = 0.8) {
  const [display, setDisplay] = React.useState(value)
  const prevRef = useRef(value)
  useEffect(() => {
    const from = Number.isFinite(prevRef.current) ? prevRef.current : 0
    const to = Number.isFinite(value) ? value : 0
    prevRef.current = to
    const controls = animate(from, to, {
      duration,
      ease: [0.16, 1, 0.3, 1],
      onUpdate: (v) => setDisplay(v),
    })
    return () => controls.stop()
  }, [value, duration])
  return display
}
