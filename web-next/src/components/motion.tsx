/**
 * 动画原语：统一的缓动与弹簧，保证全站动效手感一致。
 */
import * as React from "react"
import { AnimatePresence, motion, type Transition, type Variants } from "motion/react"

export { AnimatePresence, motion }

export const EASE_OUT: [number, number, number, number] = [0.16, 1, 0.3, 1]
export const EASE_IN_OUT: [number, number, number, number] = [0.65, 0, 0.35, 1]

export const SPRING_SOFT: Transition = { type: "spring", stiffness: 320, damping: 32, mass: 0.9 }
export const SPRING_SNAPPY: Transition = { type: "spring", stiffness: 520, damping: 40, mass: 0.7 }
export const SPRING_GENTLE: Transition = { type: "spring", stiffness: 200, damping: 26, mass: 1 }

export const fadeUp: Variants = {
  hidden: { opacity: 0, y: 10 },
  show: { opacity: 1, y: 0, transition: { duration: 0.5, ease: EASE_OUT } },
  exit: { opacity: 0, y: -6, transition: { duration: 0.18, ease: "easeIn" } },
}

export function SlidingPill({
  layoutId,
  className,
  transition = SPRING_SNAPPY,
}: {
  layoutId: string
  className?: string
  transition?: Transition
}) {
  return (
    <motion.span
      layoutId={layoutId}
      transition={transition}
      className={className}
      initial={false}
      aria-hidden
    />
  )
}

export function AnimatedNumber({
  value,
  format,
  duration = 750,
  className,
}: {
  value: number
  format?: (n: number) => string
  duration?: number
  className?: string
}) {
  const [display, setDisplay] = React.useState(value)
  const prev = React.useRef(value)

  React.useEffect(() => {
    const from = prev.current
    const to = value
    prev.current = value
    if (from === to) return
    let raf = 0
    const start = performance.now()
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration)
      const eased = 1 - Math.pow(1 - t, 3)
      setDisplay(from + (to - from) * eased)
      if (t < 1) raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [value, duration])

  return <span className={className}>{format ? format(display) : Math.round(display)}</span>
}
