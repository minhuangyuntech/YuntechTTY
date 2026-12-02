/// <reference types="vite/client" />
import type { YtApi } from '@shared/api'

declare global {
  interface Window {
    api: YtApi
    ytMenu: { on(cb: (action: string) => void): () => void }
  }
}

export {}
