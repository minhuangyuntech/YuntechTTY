# YuntechTTY 架構說明

## 技術選型

| 需求 | 選擇 | 理由 |
| --- | --- | --- |
| 跨平台桌面殼 | **Electron** | Windows／macOS／Linux 用同一套程式碼。VS Code、Tabby 都證明它適合做終端機類工具 |
| SSH／SFTP／轉送 | **ssh2**（純 JavaScript） | 不需編譯原生模組，Windows 使用者 `npm install` 就能跑；原生加速模組是選用的 |
| 終端機模擬 | **xterm.js** + WebGL、Unicode 11、搜尋、連結外掛 | VS Code 同款，能正確繪製 Claude Code、Codex、pi 等 TUI 與中文全形字 |
| 編輯器 | **Monaco** | VS Code 編輯器核心，支援上百種語法。worker 由 Vite 打包，離線可用 |
| 介面 | React 19 + zustand | 元件化、狀態集中，學生好上手 |
| 建置／打包 | electron-vite + electron-builder | 主程序、preload、介面分開建置，一鍵產出 NSIS、免安裝版、DMG、AppImage、deb |

曾考慮過 Tauri（Rust）。它的安裝檔小，但 Rust 的 SSH 函式庫與 Windows 建置鏈（MSVC）門檻較高，第一版以穩定與可維護為優先。

## 程序與模組

```
┌──────────────────────── Electron 主程序（Node.js）────────────────────────┐
│ index.ts      視窗、選單（僅 macOS）、關閉前確認                         │
│ ipc.ts        IPC handler；錯誤統一轉成 "[CODE] 訊息"                    │
│ store.ts      profiles.json / settings.json / known_hosts.json + safeStorage │
│ prompts.ts    PromptBroker：主程序 → 介面的對話框（主機金鑰、密碼、2FA） │
│ core/ （不依賴 Electron，可直接以 Node 測試）                             │
│   manager.ts     Core：管理所有連線、終端機、轉送、傳輸                   │
│   connection.ts  SshConnection：驗證流程、exec、SFTP、sudoExec、跳板      │
│   terminal.ts    TerminalSession：批次傳送、流量控制、密碼提示偵測        │
│   files.ts       列目錄（SFTP／sudo find）、讀寫（含 sudo）、刪除保護     │
│   transfer.ts    上傳／下載（資料夾遞迴、進度、覆寫確認）                 │
│   remote-env.ts  偵測互動式 PATH、AI 代理、tmux                           │
│   forward.ts     本機連接埠轉送                                           │
│   x11.ts         X11 轉送：cookie 驗證與替換、本機 X 伺服器、Xauthority   │
│   hostkeys.ts    指紋計算、OpenSSH known_hosts（含 hashed）比對           │
│   encoding.ts    UTF-8／BOM／UTF-16／Big5 解碼與編碼                      │
└──────────────────────────────────▲─────────────────────────────────────────┘
                                   │ contextBridge（preload/index.ts，sandbox）
┌──────────────────────────────────┴──── 介面程序（React）───────────────────┐
│ store.ts 全域狀態與動作；termRegistry.ts 終端機資料分派                    │
│ components/ TerminalView、Composer、EditorView、FilesPanel、AgentsPanel、  │
│             ToolsPanel、SessionsPanel、各種對話框                          │
└────────────────────────────────────────────────────────────────────────────┘
```

共用型別放在 `src/shared/`：`types.ts` 是資料結構，`api.ts` 是 preload API 介面，`shell.ts` 提供 `shq()` 單引號跳脫與 tmux／代理指令組裝，`agents.ts` 是內建代理定義與預設設定。

## 連線與驗證

`SshConnection.connect()` 會先自行建立 TCP（15 秒逾時）；設有跳板時，改用跳板連線的 `forwardOut` 串流，再交給 ssh2。

驗證使用 ssh2 的 `authHandler`：
1. 第一次先送 `none`，取得伺服器允許的驗證方式（和 OpenSSH 一樣），避免在伺服器只接受金鑰時還詢問密碼。
2. 接著依序嘗試：SSH Agent（Windows 為 OpenSSH agent 命名管道或 Pageant）→ 指定的私鑰 → 自動模式下的預設私鑰 → 密碼（最多 3 次）→ keyboard-interactive。
3. 私鑰加密時會詢問密碼片語；PPK v3 會提示改用 PuTTYgen 轉換。
4. keyboard-interactive 只有一個隱藏的「Password」提示時，會自動代入密碼；其他提示（例如 OTP）則跳出對話框。
5. 驗證成功後，使用者輸入的登入密碼會留在記憶體，作為 sudo 的預設候選。

主機金鑰驗證由 `hostVerifier` 進行非同步確認：先比對自己的 `known_hosts.json`，再唯讀比對 OpenSSH `known_hosts`（支援 `|1|` 雜湊與萬用字元），都沒有記錄才詢問使用者；金鑰變更時以紅色警告呈現。

## 終端機資料流

```
遠端 PTY ──ssh2 channel──▶ TerminalSession ──(每 4ms 或 64KB 批次)──▶ webContents.send('term:data')
                              │  └ 未確認位元組 > 4MB 時 channel.pause()      │
                              └ StringDecoder + 去 ANSI → 偵測 sudo／密碼提示   ▼
                                                                    termRegistry → xterm.write(cb → ack)
```

- 終端機 ID 由介面產生，並先註冊處理器再開啟，避免遺失第一批輸出。
- 流量控制：介面在 `xterm.write` 的回呼中 ack，主程序在未 ack 量降到 512KB 以下時才 resume，大量輸出（例如 `cat` 大檔）不會讓介面卡死。
- 初始指令（`sudo -i`、啟動代理）會等 shell 輸出停頓 150ms（最多 2.5 秒）後才送出，畫面上看起來就像使用者自己輸入的。
- **複製**：一般情況由 xterm 的選取處理（Ctrl+C 有選取時複製、工具列按鈕）。tmux 開滑鼠模式（代理分頁）或其他攔截滑鼠的程式中，拖曳不會產生 xterm 的選取：
  - `term.parser.registerOscHandler(52)` 接收遠端以 OSC 52 寫入的剪貼簿內容（`shared/text.ts` 的 `parseOsc52()`：只接受寫入、不回應讀取要求，上限 1 MB，並移除控制字元），寫入本機剪貼簿並顯示提示；可在設定關閉（`osc52Clipboard`）。
  - 在 `mouseTrackingMode` 不是 none 時偵測拖曳（mousedown／mouseup 位移超過 4px 且沒有 xterm 選取）。拖曳後 15 秒內、沒有按其他鍵時的第一次 Ctrl+C（macOS ⌘C）視為複製，不送出中斷；工具列的「複製」在沒有選取時改用最近兩分鐘內 OSC 52 交回的內容，都沒有時提示按住 Shift（macOS 為 Option，`macOptionClickForcesSelection`）拖曳。

## sudo 設計

| 情境 | 作法 |
| --- | --- |
| root shell | 開新 shell 並送出 `sudo -i`，偵測到提示時自動填入 |
| 任意終端機出現提示 | 以正規式比對最後一行：`[sudo] … :`（含中文版「的密碼：」）與一般 `password:`，顯示提示列，由使用者按鈕填入 |
| 填入後是否成功 | 3 秒內看到 `Sorry, try again` 或再次出現提示就判定失敗：清除快取，下次改為詢問 |
| sudo 執行指令、檔案操作 | `sudo -S -p __YTTY_SUDO_PROMPT__ -- sh -c '<cmd>'`，在 stderr 看到自訂提示字串才寫入密碼；成功後快取密碼 |
| 以 sudo 寫檔 | 以一般身分透過 SFTP 寫到 `/tmp/.yuntechtty-*`（0600），再 `sudo sh -c 'cat tmp > target'`，**保留目標檔的擁有者與權限**，最後刪除暫存檔 |
| root 瀏覽 | `sudo find DIR -mindepth 1 -maxdepth 1 -printf …\0` 解析成檔案清單 |

密碼來源依序為：本次快取 → 已儲存的 sudo 密碼 → 登入密碼（可關閉）→ 詢問使用者（可勾選加密儲存）。

## AI 代理

**為什麼要在互動 shell 中啟動？** `ssh exec` 是非互動 shell，不會載入 `.bashrc` 裡的 nvm、`~/.local/bin` 等設定，用 npm 或官方安裝程式裝的 `claude`、`codex`、`pi` 常會找不到。因此：

- **偵測**：先用 `$SHELL -lic` 印出互動式 PATH（8 秒逾時，避免 rc 檔自動開 tmux 而卡住），再加上常見目錄（`~/.local/bin`、`~/.npm-global/bin`、`~/.nvm/versions/node/*/bin`、`~/.bun/bin`…），以 `command -v` 尋找。
- **啟動**：開一個一般的互動終端機，再把指令打進去，PATH 就與使用者平常登入時一致。

tmux 模式的指令（`shared/shell.ts` 的 `buildAgentCommand`）：

```sh
tmux has-session -t '=yt-claude-proj' 2>/dev/null && tmux attach -t '=yt-claude-proj' || \
tmux new-session -s 'yt-claude-proj' -c '/path/proj' \; set-option mouse on \; set-option history-limit 50000 \; send-keys 'claude' Enter
```

同一行指令也是分頁的「重新開啟指令」：斷線後按「重新連線」，若工作階段還在就接回，不在就重新建立。`=` 前綴讓 tmux 做精確比對，避免名稱前綴相同時接錯。

**AI 輸入框**用一般 `<textarea>`，中文輸入法組字時不會誤送。送出時呼叫 `xterm.paste()`，代理有開 bracketed paste 時會自動包上 `ESC[200~ … ESC[201~`，多行文字就不會被逐行執行；80ms 後再送出 `\r`。貼上或拖放圖片時，會由主程序寫到遠端 `~/.cache/yuntechtty/paste/`，再把路徑插入輸入框，代理就能讀取截圖。

## AI 翻譯與摘要

```
介面 AiPanel ──ai:transcript──▶ Core.readTranscript ──ssh exec──▶ 遠端 ~/.claude/projects/…/*.jsonl
     │                                     （每 4 秒增量讀取：只傳回上次位置之後的完整行）
     └──ai:run(reqId)──▶ AiService ──net.fetch（SSE 串流）──▶ Anthropic／OpenRouter／OpenAI 相容 API
                              └── remote-cli：Core.runRemoteAi ──ssh exec──▶ 遠端 claude -p（stdin 傳入內容）
                 ◀──ai:delta(reqId, 片段)──
```

- **取得乾淨的回覆文字**：TUI 畫面有框線、動畫與重繪，很難直接擷取。因此改讀代理自己寫的 JSONL 工作階段紀錄（`core/transcripts.ts`）。
  - 尋找紀錄檔：Claude Code 依工作目錄編碼的資料夾名稱比對；Codex、pi 則比對檔案開頭記錄的 `cwd`。
  - 已知工作目錄卻找不到符合的紀錄時，回傳「沒有紀錄」，不會誤讀其他專案。
  - 解析採寬鬆的通用規則：`message.role`、`payload.type=message`／`agent_message`，以及 `content` 陣列中的 `text`、`output_text`。會排除工具呼叫、子代理（sidechain）與 `<system-reminder>` 這類系統注入內容，相同內容的重複紀錄會合併。
- **增量讀取**：游標記錄檔案路徑與位元組位置，每次只讀新的完整行；最後不完整的一行留到下次讀。換到新的紀錄檔時，只翻譯最近一則，避免一次翻譯大量舊內容。
- **畫面來源**：非代理分頁使用 xterm 緩衝內容；tmux 分頁則用 `tmux capture-pane -p -J`，連同捲動歷史一起擷取。
- **提示詞**（`core/ai.ts`）：
  - 翻譯：要求台灣繁體中文用語，保留 Markdown、程式碼、路徑、指令與錯誤訊息原文，只輸出譯文。
  - 摘要：固定「目標／已完成／目前狀態／待辦與下一步／需要你注意或決定的事」五段，並要求不得捏造。
  - 追問（task `ask`）：只根據提供的內容回答、找不到就說找不到，先給結論再補依據。
  - 長內容會截斷：翻譯保留開頭，摘要與追問保留最近的內容。
- **追問**（`AiPanel` 摘要分頁下方的輸入框）：每次送出都重新讀取紀錄（代理可能還在工作），組成「【工作階段紀錄】（最近 8 萬字元）＋【摘要】＋【先前的問答】（最近 6 則，每則回答最多 4000 字元）＋【問題】」一次送出，所有服務（含遠端 `claude -p`）都能用同一種格式。問答只存在該分頁的記憶體中。
- **服務**：`anthropic`（Messages API）、`openrouter`、`openai`（OpenAI 相容 `/chat/completions`），以及 `remote-cli`（遠端 `claude -p`）。OpenRouter 走 OpenAI 相容的路徑，另外附上 `HTTP-Referer` 與 `X-OpenRouter-Title`（相容舊名 `X-Title`）識別標頭。
- **API Key**：每個服務各存一把，放在 `secrets.json`，以 `safeStorage` 加密；無法加密時只留在記憶體。沒有設定時會讀取環境變數 `ANTHROPIC_API_KEY`／`OPENROUTER_API_KEY`／`OPENAI_API_KEY`。舊版以「OpenAI 相容 + openrouter.ai 網址」設定的使用者，啟動時會自動遷移到 `openrouter`，金鑰與模型一併搬過去。
- **測試連線與模型清單**（`ai:testConnection`、`ai:listModels`）：
  - 可帶入輸入框中尚未儲存的金鑰（`AiProbeOverride`），金鑰只在主程序使用；介面在測試成功後才呼叫 `ai:setKey` 儲存。
  - 不呼叫模型、不消耗 tokens，逾時 20 秒。
  - Anthropic：`GET /v1/models?limit=1000`（依 `has_more`／`after_id` 分頁），保留 API 由新到舊的順序，並顯示 `display_name`。
  - OpenRouter：模型清單 `GET /models` 不需金鑰，因此另以 `GET /key` 驗證金鑰，並顯示金鑰名稱、`usage` 與 `limit_remaining`。每個模型附上下文長度，價格由「每 token 美元字串」換算成每百萬 tokens；`-1`（Auto Router 等變動價格）不顯示價格。
  - OpenAI 相容：`GET /models`，並以規則排除嵌入、語音、轉錄、繪圖、即時語音等無法對話的模型。
  - 網路錯誤、逾時、非 JSON 回應（Base URL 填錯時常見）都會轉成中文說明。
  - 介面把清單依「服務 + Base URL」快取在 `localStorage`，下拉選單永遠保留目前設定的模型（即使不在清單或被篩選掉）。
- **錯誤處理**：401／403、404、429 都會轉成中文說明（金鑰錯誤、模型或端點不存在、額度不足）。本機的 Ollama、LM Studio 不需要金鑰。

## 指令助手

- **介面**：`components/CommandPanel.tsx` 是側邊面板，分四個分頁（建議、解釋、文件、速查）以及 Linux／Python 兩種模式。指令會透過 `termRegistry.pasteToTerminal()` 送進目前的終端機：使用 xterm 的 bracketed paste，多行內容不會被逐行執行；按「執行」時再補送 Enter。
- **建議**（AI task `suggest`）：
  - 送出前先以 `Core.commandContext()` 取得遠端環境摘要，包括作業系統、Shell、使用者、Python 版本，以及 pip、conda、uv、docker、systemctl、apt、dnf 等工具是否存在。這份摘要會快取 10 分鐘，並使用互動式 PATH，所以 conda、nvm 等設定也偵測得到。
  - 要求模型只輸出 JSON（`commands[]`：title、command、kind、explanation、risk、sudo）。`shared/cmd.ts` 的 `parseSuggestions()` 能容忍程式碼框與多餘文字；解析失敗時改為以 Markdown 顯示原文。
- **風險判斷**：`assessRisk()` 以規則比對兩級風險。
  - **danger**：`rm -rf /`、`~`、`*`，`mkfs`，`dd of=/dev/…`，fork bomb 等。
  - **caution**：`rm -r`、`find -delete`、sudo、`curl | sh`、`git reset --hard`、`>` 覆寫、停止服務、移除套件等。
  - 最終風險取 AI 判斷與規則判斷中較高者。只要不是 safe，執行前一律跳出確認。
- **文件**（`core/cmdhelp.ts`）：查詢名稱先用白名單正規式驗證，並一律經過 `shq()` 跳脫。
  - Linux 依序嘗試：`man`（排除精簡版系統的「This system has been minimized」提示）→ `--help`（子指令用 `-h`，加 8 秒 timeout）→ `bash -c 'help …'`（shell 內建指令）。
  - Python 使用 `python3 -m pydoc`。
  - 最後移除 man 的倒退鍵粗體與 ANSI 控制碼。
- **其他 AI task**：`explain`、`doc`、`error` 的提示詞都在 `core/ai.ts`，輸出為 Markdown；回覆中的程式碼區塊附有「插入終端機／複製」按鈕。
- **速查**：`shared/cheatsheet.ts` 是離線資料，`<…>` 為需要自行替換的部分。

## X11 轉送

```
遠端 xeyes ──X 協定──▶ sshd（DISPLAY=localhost:10.0，xauth 中是假 cookie）
                          │ 開一條 x11 channel 回來
                          ▼
         SshConnection.x11（X11Forwarder）
           1. 讀取 setup 封包（12 位元組標頭 + 驗證名稱 + 驗證資料，大小端都支援）
           2. cookie 必須是這條連線發出的假 cookie（timingSafeEqual），不符就回覆 X 協定的「Failed」並關閉
           3. 換成本機 Xauthority 中的真 cookie（找不到就不帶驗證）
           4. 連到本機 X 伺服器（unix socket 或 TCP 6000+n），雙向 pipe
                          ▼
         本機 X 伺服器（Linux 桌面、XQuartz、VcXsrv／Xming／X410）
```

- **要求 X11**：`shell()`／`exec()` 帶上 ssh2 的 `x11: { cookie, protocol: 'MIT-MAGIC-COOKIE-1', screen }`。sshd 會呼叫 xauth 把假 cookie 寫進遠端的 `~/.Xauthority`，並設定 `DISPLAY`。ssh2 只會轉交「有要求過 X11 的連線」的回連，其餘自動拒絕。
- **伺服器拒絕**：`X11Forwarding no` 或沒有 xauth 時，x11-req 會失敗。此時終端機照樣開啟，只是沒有 X11；連線記下 `x11Refused`，介面提示原因，之後的分頁也不再要求。在工具面板切換開關會清除這個狀態，讓修好設定的使用者可以重試。
- **分頁層級**：X11 是在開啟 shell channel 時要求的，`DISPLAY` 由 sshd 在 shell 啟動時設定，所以只有之後新開的分頁有效。`TerminalSession` 會記住自己是否有 X11，並在輸出中比對「Can't open display」這類訊息（Xlib、GTK、Qt、Firefox、tkinter）。比對到時送出 `term:notice`，分為 `x11-off`（分頁開啟時沒有 X11）與 `x11-fail`（有 X11 仍失敗，常見於 sudo -i 或舊的 tmux），介面據此在分頁上方說明原因並提供處理按鈕。在連線設定勾選 X11 時，已連線的工作階段也會立即套用。
- **本機顯示**：`parseDisplay()` 支援 `:0`（`/tmp/.X11-unix/X0`，Linux 另試抽象 socket）、`localhost:0.0`（TCP 6000）、`host:n`、XQuartz 的 launchd socket 路徑。Windows 預設 `localhost:0.0`。
- **Xauthority**：直接解析二進位檔（不需要本機 xauth 指令），比對規則與 xauth 相同，優先順序為本機主機名稱 > 萬用 > IP。
- **自動啟動**：連不上本機 X 伺服器（ECONNREFUSED／ENOENT）且設定允許時，Windows 會在 Program Files 尋找 VcXsrv（`:0 -multiwindow -clipboard -wgl`）或 Xming，macOS 則執行 `open -a XQuartz`，最多等 15 秒。同時有多條回連時只會啟動一次。
- **測試本機 X 伺服器**（`probeXServer`）：實際做一次 X 協定握手，回報廠商字串與螢幕大小；被拒絕時顯示伺服器給的原因（例如 Authorization required）。
- **直接啟動圖形程式**（`Core.launchX11App`）：
  - 以 `exec sh -c '…'` 在獨立的 exec channel 執行，不占用一般指令的同時執行數上限。
  - 第一行輸出 `$$`。sshd 會讓 session 的子程序成為行程群組領頭，停止時就能對整個群組送 `kill -TERM -- -PID`。
  - 保留最後 4 KB 的輸出；結束碼 127（找不到指令）與「cannot open display」會附上提示。
- **診斷**（`Core.diagnoseX11`）依序檢查：
  - 本機握手
  - 以 x11 exec 讀 `$DISPLAY`
  - 失敗時再讀 `command -v xauth` 與 sshd_config 中的 X11 設定
  - 端對端測試：依序嘗試 xdpyinfo、xset、python tkinter

## 介面語言（i18n）

- **原文即鍵**：原始碼中的繁體中文就是翻譯的鍵。`shared/i18n.ts` 的 `t('已連線到 {host}', { host })` 依目前語言查 `shared/locales/{zh-CN,ja,en}.ts`，找不到時顯示原文；參數一律用 `{名稱}`。
- **模組層常數**（選單、代理定義、速查表、風險規則）載入時語言還沒決定，所以用 `tk()` 只做標記，顯示時再 `t()`，切換語言才會跟著變。
- **語言設定**：`Settings.lang` 為 `auto`／`zh-TW`／`zh-CN`／`ja`／`en`。`resolveLang()` 在 `auto` 時依 `app.getLocale()` 與 `navigator.languages` 挑選（zh-CN／SG／Hans → 簡體，其他 zh → 繁體，都不符合時英文）。
- **兩個程序各自套用**：主程序在啟動與 `settings:set` 時 `setLang()`，錯誤訊息、對話框與 macOS 選單（`onLangChange` 重建）跟著換；介面在 `applyLang()` 設定語言與 `<html lang>`（讓中日文字形與字型正確），`App` 訂閱 `settings.lang` 讓整個介面重新繪製，開著的分頁不受影響。
- **AI 回覆語言**：`core/ai.ts` 的 `systemPrompt(task, lang)` 在繁體中文時沿用原本的提示詞；其他語言改用英文說明並要求以該語言回覆，Markdown 標題用 `tIn(lang, …)` 翻譯。
- **檢查**：`scripts/i18n.mjs` 以 Babel 掃描所有 `t()`／`tk()`／`tIn()` 的原文，列出各語言缺少的翻譯與參數不符的項目；`tests/i18n.test.ts` 會執行它。簡體中文由 OpenCC（tw2sp）轉換後套用大陸用語（檔案→文件、連線→连接、設定→设置、終端機→终端、指令→命令…）。

## 文字大小

- 終端機（`termFontSize`）、編輯器（`editorFontSize`）、左側面板（`sideFontSize`）、AI 助理（`aiFontSize`）的文字大小都在「設定 → 外觀」；後兩者預設 13。
- 左側面板以 CSS 變數 `--fs` 縮放：`styles.css` 中所有 `font-size` 都寫成 `calc(Npx * var(--fs, 1))`，`App.tsx` 的 `SidePanel` 在 `<aside class="side">` 上設定 `--fs = sideFontSize / 13`。變數只往下繼承，所以只有左側面板（含其中的右鍵選單）會改變，其他地方的 `--fs` 都是預設值 1。檔案列高度、大小與時間欄寬也跟著 `--fs` 縮放，避免文字被裁切。AI 助理用同一個方法：`TerminalView` 在 `.ai-dock` 上設定 `--fs = aiFontSize / 13`，面板寬度也跟著放大（上限為視窗寬度的 55%）。
- 滑鼠在左側面板或 AI 助理上按住 Ctrl 捲動滾輪（或觸控板縮放）時，每累積 50 單位的 `deltaY` 調整 1px（`renderer/src/fontScale.ts` 的 `useCtrlWheelFont`），範圍由 `shared/agents.ts` 的 `UI_FONT`／`clampUiFont()` 限制在 10～24。

## 安全性重點

- 介面程序開啟 `sandbox: true`、`contextIsolation: true`、`nodeIntegration: false`；正式版加上 CSP；`will-navigate` 一律阻擋；外部連結只允許 http(s)，並以系統瀏覽器開啟。
- Windows／Linux 不設原生選單，避免 Ctrl+C、Ctrl+R、Alt 等加速鍵攔截終端機輸入（例如 Ctrl+R 若觸發重新載入，會讓介面狀態全部消失）。
- 所有遠端指令中的使用者字串都經過 `shq()`；刪除操作拒絕系統目錄與家目錄本身。
- X11：每條連線各用一組隨機假 cookie，回連時驗證，拒絕的次數會顯示在工具面板。本機真正的 cookie 只在本機使用。
- **IPC 來源驗證**：`ipc.ts` 的 `handle()`／`onMsg()` 只接受主視窗主框架、網址為內建頁面（`isAppUrl`）的要求。
- **本機路徑**：`local:read`／`local:write` 只接受從「開啟／另存新檔」對話框取得的路徑（主程序記錄的 `grantedLocal`）。上傳只接受拖放的 `File` 物件，路徑由 preload 以 `webUtils.getPathForFile` 取得，介面無法自行指定。
- **權限**：`setPermissionRequestHandler`／`setPermissionCheckHandler` 只允許剪貼簿；`web-contents-created` 全域禁止 `<webview>` 與新視窗。
- **下載路徑**：`transfer.ts` 的 `safeLocalName()` 清理遠端檔名，`insideDir()` 確認目的地在下載資料夾內。
- **貼上**：`shared/text.ts` 的 `sanitizePaste()` 移除控制字元與雙向控制字元；`termRegistry.safePaste()` 與終端機的 paste 事件（capture 階段）都經過它，AI 建議的指令在解析時就清理。
- **AI 遮蔽**：`core/ai.ts` 的 `redactSecrets()` 遮蔽連線已知的密碼（`SshConnection.knownSecrets()`）、常見金鑰格式、私鑰區塊、`password=…` 的值與網址中的密碼；`baseOf()` 拒絕以 http 把金鑰送到非本機位址。
- **safeStorage**：Linux 的 `basic_text` 後端視為無法加密，啟動時把舊版存下的密碼移到記憶體並從磁碟刪除。注意：同步 API 將在 Electron 46 移除，升級前需改為非同步 API。
- **Electron Fuses**（`electron-builder.config.cjs`）：關閉 RunAsNode、NODE_OPTIONS、`--inspect`，開啟 asar 完整性驗證與只從 asar 載入。以 Playwright 測試打包版時可設 `YT_NO_FUSES=1`。

## 打包與啟動

- `electron-builder.config.cjs` 的 `electronDist` hook：打包本機同平台、同架構時，直接使用 `node_modules/electron/dist`，避免再從 GitHub 下載 Electron 而逾時；`afterPack` 會移除隨附的 `default_app.asar`。
- `start.bat`／`start.sh` 呼叫 `scripts/start.mjs`，啟動前依序處理：
  1. 檢查 Node 版本。
  2. 缺少相依套件，或 `package-lock.json` 比上次安裝新（例如 git pull 帶來更新）時，執行 `npm install --no-save`：照 lockfile 安裝但不改寫它，避免不同版本的 npm 留下本機修改、讓下次 git pull 失敗。Electron 執行檔不見時補下載。
  3. 原始碼比建置結果新時才重新建置。
  4. 以 detached 方式啟動程式，命令視窗關閉也不影響。
- **macOS 簽章**：沒有 Apple 憑證時 `mac.identity` 設為 `'-'`（ad-hoc 簽章）並關閉 hardened runtime。Electron Fuses 會改動 Electron 執行檔，若不重新簽章，Apple 晶片的 Mac 會以「已損毀」拒絕執行；hardened runtime 搭配 ad-hoc 簽章則會因程式庫驗證而無法啟動。設定 `CSC_LINK`／`CSC_NAME` 時改用正式憑證並開啟 hardened runtime。未經公證，使用者第一次開啟需在「隱私權與安全性」按「強制打開」。
- **在 Linux 打包 Windows 版**：需要 wine（含 32 位元），因為 NSIS 解除安裝程式要實際執行一次安裝程式才能產生。dmg 只能在 macOS 上製作。
- **GitHub Actions**（`.github/workflows/build.yml`）：
  - `check`：型別檢查、單元測試（未設 `YT_TEST_SSH`，需要 sshd 的項目略過）、建置。
  - `package`：只等 `check`，在 Windows、macOS、Linux 上打包並上傳 Artifacts。
  - `integration`：建立測試 sshd，跑整合測試與 E2E；失敗時印出測試帳號的 shell 設定檔、登入 shell 耗時與 sudo 設定。與打包分開，避免 CI 環境差異擋下安裝檔。

## 測試

- `tests/i18n.test.ts`：語言選擇（跟隨系統的對應規則）、`t()` 切換與參數代入、三種語言的翻譯齊全度、AI 提示詞的回覆語言、風險說明跟著語言。
- `tests/cmd.test.ts`：指令風險規則（危險、需注意、安全各組範例）、AI JSON 解析（含程式碼框，以及規則把 AI 誤標為安全的危險指令提高等級）、文件查詢名稱驗證（拒絕 `ls; rm -rf /`、`$(reboot)`），以及速查表格式檢查。
- `tests/security.test.ts`：惡意檔名與 SFTP 目錄清單的路徑穿越、貼上控制字元與 AI 建議指令清理、機密遮蔽、http 金鑰拒絕、sudo 歷史過濾、IPC 來源判斷、OSC 52 解析（中文、讀取要求、格式錯誤、控制字元、過大內容）。
- `tests/x11.test.ts`：
  - DISPLAY 解析（含 Windows、XQuartz 路徑）與 Xauthority 比對
  - setup 封包替換：大小端、分段送達、尾端資料保留、錯誤 cookie 拒絕
  - 自動啟動的程式搜尋
  - 以真正的 Xvfb（`-auth` 開啟存取控制）測試握手、cookie 替換，以及轉送器拒絕陌生連線
- `tests/store.test.ts`：模擬 `safeStorage`，驗證舊版 OpenRouter 設定自動遷移（設定與加密金鑰）以及 `OPENROUTER_API_KEY` 環境變數。
- `tests/ai.test.ts`：以假的 HTTP 伺服器驗證 Anthropic、OpenAI 與 OpenRouter 的 SSE 串流（含事件被切成兩段送達）、OpenRouter 識別標頭、標頭與請求內容、錯誤訊息；模型清單（Anthropic 分頁、OpenAI 排除非對話模型、OpenRouter 價格換算）、連線測試（OpenRouter `/key` 額度、模型不在清單的提醒、錯誤金鑰、非 JSON、無法連線）；以及三家代理紀錄格式的解析與增量讀取。
- `tests/core.test.ts`（vitest）：對真實 sshd 執行 26 項整合測試，涵蓋：
  - 驗證：密碼、加密私鑰、重試、取消、主機金鑰變更、跳板、keyboard-interactive
  - 終端機：初始指令、resize、sudo 提示偵測與填入、root shell
  - sudoExec 與串流執行
  - 檔案：Big5 讀寫、EACCES 改用 sudo（並驗證保留 root 644）、各項檔案操作與刪除保護、資料夾上下傳、sudo 下載
  - AI 代理與 tmux：PATH 偵測、tmux 啟動與接回
  - 連接埠轉送、圖片上傳、斷線事件
  - 遠端文件查詢（精簡版系統改用 --help、shell 內建指令、pydoc、查無資料與不合法名稱）、遠端環境摘要
  - 遠端紀錄的增量讀取與 cwd 比對（含前綴相同的目錄不得誤判）、tmux 畫面擷取、遠端 `claude -p`
  - X11（另需 Xvfb）：
    - 終端機取得 DISPLAY，xdpyinfo 經 sshd 與轉送器連到本機 Xvfb
    - 沒有 X11 的分頁執行 xclock 時送出 `x11-off`；有 X11 但移除 DISPLAY 時送出 `x11-fail`
    - 遠端用 Python 送錯誤 cookie，確認被拒絕
    - 直接啟動 xeyes、確認視窗出現在 Xvfb，並停止
    - 找不到程式時的提示
    - 診斷全部通過
    - `X11Forwarding no` 的伺服器：終端機仍可開啟，診斷說明原因
- `tests/e2e.mjs`：Playwright 驅動 Electron（可指定打包後的執行檔），走完建立連線 → 主機金鑰 → 終端機中文 → 複製（一般 shell 的 Ctrl+C 與工具列按鈕、無選取時 Ctrl+C 仍中斷；tmux 滑鼠模式拖曳經 OSC 52 複製、之後的 Ctrl+C 不中斷、Shift+拖曳）→ sudo 填入 → 編輯存檔 → sudo 存檔 → 代理偵測與啟動 → AI 輸入框 → root shell → sudo 執行 → 轉送 → X11（測試本機 X 伺服器、在沒有 X11 的分頁執行 xclock 出現說明列並一鍵啟用 X11 開新分頁、新分頁取得 DISPLAY、從工具面板啟動 xeyes、診斷、以 `import -window root` 擷取整個 X 畫面、停止）→ 斷線後重新連線並接回 tmux → 在設定中輸入錯誤與正確的 API Key 並測試連線、從下拉選單選模型、測試翻譯 → OpenRouter（免金鑰載入模型、篩選免費模型、測試連線顯示額度、翻譯並檢查識別標頭）→ 自動翻譯 Claude Code 新回覆 → AI 摘要 → 追問兩個問題（檢查送出內容含紀錄、摘要與前一則問答）→ AI 助理文字大小（設定、Ctrl+滾輪、面板加寬）→ 指令助手（產生指令並插入終端機、危險指令確認、解釋、遠端 man／--help 查詢與 AI 整理、Python pydoc、速查插入）→ 介面語言切換 → 左側面板文字大小 → 設定與淺色主題（AI 部分使用測試程式內建的假 Anthropic 與 OpenRouter API），每一步都會截圖。
- `tests/setup-test-sshd.sh`：在 Ubuntu 建立測試帳號、兩個 sshd、假代理與加密金鑰，並安裝 xauth、x11-apps、x11-utils、Xvfb；CI 也使用它。
  - 2222：密碼／金鑰，允許 X11 轉送
  - 2223：僅 keyboard-interactive，不允許 X11 轉送

## 未來規劃

- 本機終端機（node-pty）、分割窗格、廣播輸入
- 遠端轉送（-R）、SOCKS 動態轉送；X11 的「不受信任」模式（X SECURITY 擴充）
- 同一主機自動開第二條連線，突破 MaxSessions 限制
- 代理工作階段清單（顯示目前模型、token 用量等，需各代理提供 API）
