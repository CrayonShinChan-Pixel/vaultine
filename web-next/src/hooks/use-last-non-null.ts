import * as React from "react"

/**
 * 保留最后一次非空值。
 *
 * 受控弹层（对话框 / 抽屉 / 面板）关闭时，父组件通常会把目标对象立刻置空，
 * 但退场动画仍在播放（Base UI 会等动画结束才卸载弹层）。直接渲染 `null`
 * 会让标题、图片、按钮在退场过程中突然消失或跳变，看起来就是「闪一下」。
 * 用本 hook 的值渲染弹层内容，即可在退场期间保持画面稳定，
 * 下次打开新目标时再自然切换。
 */
export function useLastNonNull<T>(value: T | null | undefined): T | undefined {
  const ref = React.useRef<T | undefined>(value ?? undefined)
  if (value != null) ref.current = value
  return ref.current
}
