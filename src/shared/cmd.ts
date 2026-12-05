import { sanitizePaste } from './text'
import { t, tk } from './i18n'
// 指令助手共用邏輯：AI 建議結果解析、指令風險判斷

export type CmdLang = 'linux' | 'python'
export type CmdRisk = 'safe' | 'caution' | 'danger'

export interface CmdSuggestion {
  title: string
  command: string
  kind: 'shell' | 'python'
  explanation: string
  risk: CmdRisk
  sudo: boolean
}

export interface CmdSuggestResult {
  commands: CmdSuggestion[]
  notes: string
}

const RISK_ORDER: CmdRisk[] = ['safe', 'caution', 'danger']

export function maxRisk(a: CmdRisk, b: CmdRisk): CmdRisk {
  return RISK_ORDER[Math.max(RISK_ORDER.indexOf(a), RISK_ORDER.indexOf(b))]
}

const DANGER: [RegExp, string][] = [
  [/\brm\s+(-[a-zA-Z]*\s+)*-[a-zA-Z]*[rR][a-zA-Z]*\s+(-[a-zA-Z]+\s+)*(\/|\/\*|~\/?|\$HOME\/?|\*|\.\/?\*?)(\s|$|;|&)/, tk('遞迴刪除根目錄、家目錄或整個目前目錄')],
  [/\bmkfs(\.\w+)?\b/, tk('格式化檔案系統，會清除整個磁碟分割區')],
  [/\bdd\b[^|;&]*\bof=\/dev\//, tk('直接寫入磁碟裝置，可能毀損整顆硬碟')],
  [/>\s*\/dev\/(sd|nvme|vd|hd|mmcblk)\w*/, tk('直接覆寫磁碟裝置')],
  [/:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/, tk('fork bomb，會耗盡系統資源')],
  [/\bchmod\s+(-[a-zA-Z]*R[a-zA-Z]*\s+)\S+\s+\/(\s|$)/, tk('遞迴變更根目錄權限')],
  [/\bchown\s+(-[a-zA-Z]*R[a-zA-Z]*\s+)\S+\s+\/(\s|$)/, tk('遞迴變更根目錄擁有者')],
  [/\bwipefs\b|\bshred\b/, tk('抹除資料')],
  [/\bkill\s+-9\s+-1\b/, tk('結束所有程序')]
]

const CAUTION: [RegExp, string][] = [
  [/\brm\s+(-[a-zA-Z]*\s+)*-[a-zA-Z]*[rRf]/, tk('刪除檔案（加了 -r 或 -f，無法復原）')],
  [/\bfind\b.*\s-delete\b|\bfind\b.*-exec\s+rm\b/, tk('會刪除找到的檔案')],
  [/\b(shutdown|reboot|halt|poweroff)\b|\binit\s+[06]\b/, tk('關機或重新開機')],
  [/(curl|wget)\b[^|]*\|\s*(sudo\s+)?(ba|z)?sh\b/, tk('直接執行網路下載的腳本')],
  [/\bsudo\b|\bsu\s+-?\s*$|\bsu\s+root\b/, tk('以 root 權限執行')],
  [/\bgit\s+(push\b.*(--force|-f\b)|reset\s+--hard|clean\s+-[a-zA-Z]*f)/, tk('會覆寫或丟棄 Git 歷史／未提交的變更')],
  [/\b(drop|truncate)\s+(database|table)\b/i, tk('刪除資料庫或資料表')],
  [/\bkillall\b|\bpkill\b|\bkill\s+-9\b/, tk('強制結束程序')],
  [/\bchmod\s+(-R\s+)?0?777\b/, tk('開放所有人讀寫執行')],
  [/\b(systemctl|service)\s+(stop|disable|mask|restart)\b/, tk('停止或重啟系統服務')],
  [/(^|[^>0-9&])>\s*(?!\/dev\/null)[^\s>&|]/, tk('用 > 會覆寫目標檔案內容')],
  [/\bmv\s+(-[a-zA-Z]+\s+)*\S+\s+\/(etc|usr|bin|lib|boot)\b/, tk('移動檔案到系統目錄')],
  [/\b(apt(-get)?|dnf|yum|pacman|zypper)\s+(remove|purge|autoremove|-R)/, tk('移除系統套件')],
  [/\bpip3?\s+install\b(?!.*(--user|-r\s|venv))/, tk('pip 安裝套件；建議在虛擬環境中執行，避免影響系統 Python')]
]

/** 以規則判斷指令風險（與 AI 回報的風險取較高者） */
export function assessRisk(command: string): { risk: CmdRisk; reasons: string[] } {
  const reasons: string[] = []
  let risk: CmdRisk = 'safe'
  for (const [re, why] of DANGER)
    if (re.test(command)) {
      risk = 'danger'
      reasons.push(t(why))
    }
  for (const [re, why] of CAUTION)
    if (re.test(command)) {
      risk = maxRisk(risk, 'caution')
      if (!reasons.includes(t(why))) reasons.push(t(why))
    }
  return { risk, reasons }
}

function normRisk(v: unknown): CmdRisk {
  return v === 'danger' || v === 'caution' ? v : 'safe'
}

/** 解析 AI 回傳的 JSON（容忍 ```json 程式碼框與前後多餘文字）。失敗時回傳 null。 */
export function parseSuggestions(text: string): CmdSuggestResult | null {
  let s = text.trim()
  const fence = /```(?:json)?\s*([\s\S]*?)```/.exec(s)
  if (fence) s = fence[1].trim()
  const start = s.indexOf('{')
  const end = s.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  let obj: unknown
  try {
    obj = JSON.parse(s.slice(start, end + 1))
  } catch {
    return null
  }
  const o = obj as { commands?: unknown; notes?: unknown }
  if (!Array.isArray(o.commands)) return null
  const commands: CmdSuggestion[] = []
  for (const raw of o.commands) {
    const c = raw as Record<string, unknown>
    // AI 輸出可能被遠端內容誘導：移除控制字元與雙向控制字元，畫面顯示的就是實際會送出的
    const command = typeof c.command === 'string' ? sanitizePaste(c.command).trim() : ''
    if (!command) continue
    const kind = c.kind === 'python' ? 'python' : 'shell'
    const rule = kind === 'shell' ? assessRisk(command).risk : 'safe'
    commands.push({
      title: typeof c.title === 'string' ? c.title : '',
      command,
      kind,
      explanation: typeof c.explanation === 'string' ? c.explanation : '',
      risk: maxRisk(normRisk(c.risk), rule),
      sudo: c.sudo === true || /\bsudo\b/.test(command)
    })
  }
  if (!commands.length) return null
  return { commands, notes: typeof o.notes === 'string' ? o.notes : '' }
}

/** 文件查詢名稱驗證：Linux 指令（最多 2 段，如 "git log"）或 Python 模組／函式（如 os.path.join） */
export function validDocQuery(q: string, lang: CmdLang): boolean {
  const t = q.trim()
  if (lang === 'python') return /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/.test(t)
  return /^[A-Za-z0-9._+-]+( [A-Za-z0-9._+-]+)?$/.test(t)
}

/** 移除 man page 的倒退鍵粗體／底線與 ANSI 控制碼 */
export function cleanDocText(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/.\x08/g, '').replace(/\x1b\[[0-9;]*m/g, '').replace(/\n{3,}/g, '\n\n')
}
