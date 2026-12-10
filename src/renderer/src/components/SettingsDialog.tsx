import { useEffect, useState } from 'react'
import { Trash2, X } from 'lucide-react'
import type { Settings } from '@shared/types'
import { api, dialogs, saveSettings, useStore } from '../store'
import { AiSettingsSection } from './AiSettings'
import { X11SettingsSection } from './X11Panel'
import { getLang, LANGS, t, type LangSetting } from '@shared/i18n'
import { clampUiFont, UI_FONT } from '@shared/agents'

export function SettingsDialog(): React.JSX.Element | null {
  const open = useStore((s) => s.settingsOpen)
  const settings = useStore((s) => s.settings)
  const version = useStore((s) => s.appVersion)
  const [hosts, setHosts] = useState<{ id: string; keyType: string; fingerprint: string; addedAt: number }[]>([])
  const [info, setInfo] = useState<{ userData: string; encryptionAvailable: boolean } | null>(null)

  useEffect(() => {
    if (!open) return
    api.app.knownHosts().then(setHosts)
    api.app.info().then(setInfo)
  }, [open])

  if (!open) return null
  const close = (): void => useStore.setState({ settingsOpen: false })
  const s = <K extends keyof Settings>(k: K, v: Settings[K]): void => void saveSettings({ [k]: v } as Partial<Settings>)

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal settings-modal" onKeyDown={(e) => e.key === 'Escape' && close()}>
        <div className="modal-head">
          <h3>{t('設定')}</h3>
          <button className="icon-btn" onClick={close}>
            <X size={16} />
          </button>
        </div>
        <div className="modal-body form settings-body">
          <h4>{t('外觀')}</h4>
          <label>
            {t('語言')}
            {getLang() !== 'en' && ' / Language'}
            <select value={settings.lang} onChange={(e) => s('lang', e.target.value as LangSetting)}>
              <option value="auto">{t('跟隨系統')}</option>
              {LANGS.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t('主題')}
            <select value={settings.theme} onChange={(e) => s('theme', e.target.value as Settings['theme'])}>
              <option value="dark">{t('深色')}</option>
              <option value="light">{t('淺色')}</option>
            </select>
          </label>
          <div className="row2">
            <label className="grow">
              {t('左側面板文字大小')}
              <input
                type="number"
                min={UI_FONT.min}
                max={UI_FONT.max}
                value={settings.sideFontSize}
                onChange={(e) => s('sideFontSize', Number(e.target.value) || UI_FONT.base)}
                onBlur={(e) => s('sideFontSize', clampUiFont(Number(e.target.value)))}
              />
            </label>
            <label className="grow">
              {t('AI 助理文字大小')}
              <input
                type="number"
                min={UI_FONT.min}
                max={UI_FONT.max}
                value={settings.aiFontSize}
                onChange={(e) => s('aiFontSize', Number(e.target.value) || UI_FONT.base)}
                onBlur={(e) => s('aiFontSize', clampUiFont(Number(e.target.value)))}
              />
            </label>
          </div>
          <div className="row2">
            <label className="grow">
              {t('終端機字體大小')}
              <input type="number" min={8} max={32} value={settings.termFontSize} onChange={(e) => s('termFontSize', Number(e.target.value) || 14)} />
            </label>
            <label className="grow">
              {t('編輯器字體大小')}
              <input type="number" min={8} max={32} value={settings.editorFontSize} onChange={(e) => s('editorFontSize', Number(e.target.value) || 14)} />
            </label>
          </div>
          <div className="muted small">{t('左側面板與 AI 助理也可以把滑鼠移到上面，按住 Ctrl 捲動滾輪調整。')}</div>

          <h4>{t('終端機')}</h4>
          <label>
            {t('字型')}
            <input value={settings.termFontFamily} onChange={(e) => s('termFontFamily', e.target.value)} spellCheck={false} />
          </label>
          <div className="row2">
            <label className="grow">
              {t('捲動緩衝行數')}
              <input type="number" min={1000} max={200000} step={1000} value={settings.termScrollback} onChange={(e) => s('termScrollback', Number(e.target.value) || 10000)} />
            </label>
            <label className="grow">
              {t('游標')}
              <select value={settings.termCursorStyle} onChange={(e) => s('termCursorStyle', e.target.value as Settings['termCursorStyle'])}>
                <option value="block">{t('方塊')}</option>
                <option value="bar">{t('直線')}</option>
                <option value="underline">{t('底線')}</option>
              </select>
            </label>
          </div>
          <label className="check">
            <input type="checkbox" checked={settings.termCursorBlink} onChange={(e) => s('termCursorBlink', e.target.checked)} /> {t('游標閃爍')}
          </label>
          <label className="check">
            <input type="checkbox" checked={settings.copyOnSelect} onChange={(e) => s('copyOnSelect', e.target.checked)} /> {t('選取即複製（PuTTY 風格）')}
          </label>
          <label className="check">
            <input type="checkbox" checked={settings.rightClickPaste} onChange={(e) => s('rightClickPaste', e.target.checked)} /> {t('右鍵：有選取時複製、否則貼上')}
          </label>
          <label className="check">
            <input type="checkbox" checked={settings.osc52Clipboard} onChange={(e) => s('osc52Clipboard', e.target.checked)} />{' '}
            {t('允許遠端程式寫入剪貼簿（OSC 52；tmux 拖曳選取靠它複製）')}
          </label>
          <label>
            {t('Shift+Enter 送出')}
            <select value={settings.shiftEnter} onChange={(e) => s('shiftEnter', e.target.value as Settings['shiftEnter'])}>
              <option value="esc-cr">{t('ESC+Enter（Claude Code 等代理的換行，建議）')}</option>
              <option value="lf">LF（Ctrl+J）</option>
              <option value="cr">{t('一般 Enter')}</option>
            </select>
          </label>

          <h4>{t('編輯器')}</h4>
          <label>
            {t('非 UTF-8 檔案的備用編碼')}
            <select value={settings.fallbackEncoding} onChange={(e) => s('fallbackEncoding', e.target.value)}>
              <option value="big5">{t('Big5（繁體中文）')}</option>
              <option value="gbk">{t('GBK（簡體中文）')}</option>
              <option value="shift_jis">{t('Shift-JIS（日文）')}</option>
              <option value="latin1">Latin-1</option>
            </select>
          </label>
          <label className="check">
            <input type="checkbox" checked={settings.editorWordWrap} onChange={(e) => s('editorWordWrap', e.target.checked)} /> {t('自動換行')}
          </label>
          <label className="check">
            <input type="checkbox" checked={settings.editorMinimap} onChange={(e) => s('editorMinimap', e.target.checked)} /> {t('顯示縮圖地圖')}
          </label>

          <h4>{t('AI 代理與 sudo')}</h4>
          <label className="check">
            <input type="checkbox" checked={settings.agentUseTmux} onChange={(e) => s('agentUseTmux', e.target.checked)} /> {t('預設在 tmux 中啟動 AI 代理')}
          </label>
          <label className="check">
            <input type="checkbox" checked={settings.sudoAutoFillRoot} onChange={(e) => s('sudoAutoFillRoot', e.target.checked)} /> {t('開啟 root shell 時自動填入 sudo 密碼')}
          </label>

          <AiSettingsSection />

          <X11SettingsSection />

          <h4>{t('已知主機（主機金鑰指紋）')}</h4>
          {hosts.length === 0 && <div className="muted small">{t('尚無記錄。')}</div>}
          <div className="known-hosts">
            {hosts.map((h) => (
              <div key={h.id} className="kh-row">
                <span className="kh-host">{h.id}</span>
                <code className="kh-fp" title={h.fingerprint}>
                  {h.keyType} {h.fingerprint}
                </code>
                <button
                  className="icon-btn danger"
                  title={t('移除（下次連線會重新詢問）')}
                  onClick={async () => {
                    if (!(await dialogs.confirm({ title: t('移除已知主機'), message: t('移除 {id} 的金鑰記錄？', { id: h.id }), okLabel: t('移除') }))) return
                    await api.app.removeKnownHost(h.id)
                    setHosts(await api.app.knownHosts())
                  }}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            ))}
          </div>

          <h4>{t('關於')}</h4>
          <div className="muted small about">
            YuntechTTY v{version}
            <br />
            {t('設定資料夾：{userData}', { userData: info?.userData })}
            <br />
            {t('密碼加密：{v}', { v: info?.encryptionAvailable ? t('已啟用（作業系統金鑰）') : t('無法使用（不會儲存密碼）') })}
            <br />
            {t('快捷鍵：Ctrl+Shift+T 新終端機・Ctrl+Shift+W 關閉分頁・Ctrl+Tab 切換分頁・Ctrl+1~5 切換面板・Ctrl+Shift+F 搜尋終端機・Ctrl+=/− 字體大小')}
          </div>
        </div>
        <div className="modal-foot">
          <button className="btn btn-primary" onClick={close}>
            {t('完成')}
          </button>
        </div>
      </div>
    </div>
  )
}
