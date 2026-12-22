import * as React from "react"

/**
 * 保留最后一次非空值，供受控弹层在退场动画期间保持内容稳定。
 */
export function useLastNonNull<T>(value: T | null | undefined): T | undefined {
  const ref = React.useRef<T | undefined>(value ?? undefined)
  if (value != null) ref.current = value
  return ref.current
}
