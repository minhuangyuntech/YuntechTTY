import { useEffect, type RefObject } from 'react'
import { clampUiFont, UI_FONT } from '@shared/agents'
import { saveSettings, useStore } from './store'

/** 可以用 Ctrl+滾輪調整的文字大小設定 */
export type UiFontKey = 'sideFontSize' | 'aiFontSize'

/** 依文字大小算出 CSS 變數 --fs（13px = 1），給區塊的 style 使用 */
export function fsStyle(size: number): React.CSSProperties {
  return { '--fs': clampUiFont(size) / UI_FONT.base } as React.CSSProperties
}

/**
 * 滑鼠在區塊上時，按住 Ctrl 捲動滾輪調整文字大小（觸控板縮放手勢也會帶 ctrlKey）。
 * 每累積 50 單位的 deltaY 調整 1px，並存到設定。
 * 需要 passive: false 才能阻止預設行為，所以不用 React 的 onWheel。
 * `active` 在區塊重新掛載（例如面板從關閉變成開啟）時要跟著改變，才會重新綁定。
 */
export function useCtrlWheelFont(ref: RefObject<HTMLElement | null>, key: UiFontKey, active: unknown = true): void {
  useEffect(() => {
    const el = ref.current
    if (!el) return
    let acc = 0
    const onWheel = (e: WheelEvent): void => {
      if (!e.ctrlKey || e.deltaY === 0) return
      e.preventDefault()
      acc += e.deltaY
      if (Math.abs(acc) < 50) return
      const step = acc < 0 ? 1 : -1
      acc = 0
      const cur = clampUiFont(useStore.getState().settings[key])
      const next = clampUiFont(cur + step)
      if (next === cur) return
      // 先更新畫面，再存檔；連續捲動時下一次讀到的就是新值
      useStore.setState((st) => ({ settings: { ...st.settings, [key]: next } }))
      void saveSettings({ [key]: next })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [ref, key, active])
}
