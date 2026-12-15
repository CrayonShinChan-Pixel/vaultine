/**
 * 动画原语：统一的缓动与弹簧，保证全站动效手感一致。
 * 进入用 ease-out-expo（快起慢收），交互反馈用临界阻尼弹簧。
 */
import * as React from "react"
import { AnimatePresence, motion, type HTMLMotionProps, type Transition, type Variants } from "motion/react"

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

export const fade: Variants = {
  hidden: { opacity: 0 },
  show: { opacity: 1, transition: { duration: 0.35, ease: EASE_OUT } },
  exit: { opacity: 0, transition: { duration: 0.15 } },
}

export const scaleIn: Variants = {
  hidden: { opacity: 0, scale: 0.96 },
  show: { opacity: 1, scale: 1, transition: SPRING_SOFT },
  exit: { opacity: 0, scale: 0.98, transition: { duration: 0.15 } },
}

export const staggerContainer = (stagger = 0.045, delay = 0): Variants => ({
  hidden: {},
  show: { transition: { staggerChildren: stagger, delayChildren: delay } },
})

export const staggerItem: Variants = {
  hidden: { opacity: 0, y: 12 },
  show: { opacity: 1, y: 0, transition: { duration: 0.5, ease: EASE_OUT } },
  exit: { opacity: 0, transition: { duration: 0.12 } },
}

/** 页面切换容器：key 变化时淡出旧页、淡入新页。 */
export function PageTransition({
  pageKey,
  children,
  className,
}: {
  pageKey: string
  children: React.ReactNode
  className?: string
}) {
  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.div
        key={pageKey}
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0, transition: { duration: 0.32, ease: EASE_OUT } }}
        exit={{ opacity: 0, y: -4, transition: { duration: 0.14, ease: [0.4, 0, 1, 1] } }}
        className={className}
      >
        {children}
      </motion.div>
    </AnimatePresence>
  )
}

/** 错峰列表容器。 */
export function Stagger({
  children,
  className,
  stagger = 0.045,
  delay = 0,
  ...props
}: HTMLMotionProps<"div"> & { stagger?: number; delay?: number }) {
  return (
    <motion.div
      variants={staggerContainer(stagger, delay)}
      initial="hidden"
      animate="show"
      className={className}
      {...props}
    >
      {children}
    </motion.div>
  )
}

export function StaggerItem({
  children,
  className,
  ...props
}: HTMLMotionProps<"div"> & { children: React.ReactNode }) {
  return (
    <motion.div variants={staggerItem} className={className} {...props}>
      {children}
    </motion.div>
  )
}

/** 出现/消失时淡入淡出 + 轻微缩放。 */
export function Presence({
  open,
  children,
  className,
}: {
  open: boolean
  children: React.ReactNode
  className?: string
}) {
  return (
    <AnimatePresence initial={false}>
      {open ? (
        <motion.div
          initial={{ opacity: 0, scale: 0.97, y: 4 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.98, y: 2 }}
          transition={{ duration: 0.28, ease: EASE_OUT }}
          className={className}
        >
          {children}
        </motion.div>
      ) : null}
    </AnimatePresence>
  )
}

/** 数值滚动动画（统计卡片用）。 */
export function AnimatedNumber({
  value,
  format,
  duration = 900,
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
      const eased = 1 - Math.pow(1 - t, 4)
      setDisplay(from + (to - from) * eased)
      if (t < 1) raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [value, duration])

  return <span className={className}>{format ? format(display) : Math.round(display)}</span>
}

/** 共享布局的高亮滑块（导航指示器）。 */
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

/** 卡片按压/悬停反馈。 */
export const interactiveCard = {
  whileHover: { y: -2 },
  whileTap: { scale: 0.985 },
  transition: SPRING_SOFT,
} as const
