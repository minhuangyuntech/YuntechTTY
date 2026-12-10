# YuntechTTY

跨平台（Windows／macOS／Linux）的 SSH 工作台，用來取代 PuTTY：一個視窗裡就有 **SSH 終端機、SFTP 檔案管理員、程式碼編輯器、sudo 工具**，還可以在遠端執行並指揮 **Claude Code、OpenAI Codex CLI、pi** 等 AI 程式碼代理，不必離開自己的電腦。

![AI 代理分頁：在 tmux 中執行 Claude Code，下方是 AI 輸入框](docs/screenshots/agent.png)

## 功能

| 類別 | 內容 |
| --- | --- |
| **連線** | 儲存連線設定（類似 PuTTY Saved Sessions），支援群組與顏色標籤，以及 `user@host:port` 快速連線、從 `~/.ssh/config` 一鍵匯入。驗證方式有密碼、私鑰（OpenSSH／PPK v2）、SSH Agent／Pageant、keyboard-interactive（2FA）。可設定跳板主機（ProxyJump）與保活。斷線時可一鍵重新連線 |
| **安全** | 第一次連線會顯示主機金鑰指紋；金鑰變更時跳出紅色警告。已信任 OpenSSH `known_hosts` 的主機不會重複詢問。密碼一律以作業系統金鑰加密儲存（Windows DPAPI、macOS Keychain、Linux libsecret） |
| **終端機** | 使用 xterm.js（VS Code 同款），開啟 WebGL 加速並正確處理中文全形寬度。同一條連線可開多個分頁。支援搜尋、字體縮放、選取即複製、右鍵貼上，Ctrl+C 在有選取時複製、Ctrl+V 貼上。在 tmux（AI 代理分頁）中拖曳選取會自動複製到本機剪貼簿 |
| **檔案管理員** | 透過 SFTP 瀏覽遠端，支援拖放上傳（含整個資料夾）、下載（附進度）、新增、重新命名、刪除、權限與擁有者設定、複製路徑。可在任一資料夾開啟終端機或啟動 AI 代理 |
| **編輯器** | 使用 Monaco（VS Code 編輯器核心），雙擊遠端檔案即可編輯，Ctrl+S 存回遠端，提供語法高亮。UTF-8 與 Big5 會自動判斷，存檔時保留原編碼。也可以開啟本機檔案 |
| **AI 代理** | 自動偵測遠端的 `claude`、`codex`、`pi`、`gemini`，會一併讀取 nvm 與 `~/.local/bin` 等互動式 PATH。可一鍵安裝與登入，並可**在 tmux 中執行**，斷線後代理繼續工作，之後再接回 |
| **AI 輸入框** | 用一般文字框輸入（中文輸入法友善、可多行），再一次送進代理。提供 Esc、Ctrl+C、Shift+Tab 等常用按鍵與 `/` 指令。**貼上截圖會自動上傳到遠端並插入路徑**；編輯器中的選取內容可直接送給代理 |
| **sudo** | 一鍵開啟 root shell（`sudo -i`，自動填入密碼）。任何終端機出現 `[sudo] password` 提示（含中文版）時，會跳出「填入密碼」按鈕。另有「以 sudo 執行指令」視窗。編輯器與檔案管理員遇到權限不足時可改用 sudo，也可切換成 root 瀏覽模式 |
| **AI 翻譯與摘要** | 在終端機旁開啟「AI 助理」，**自動把代理的英文回覆翻成繁體中文**，也能翻譯選取的文字，或一鍵產生**工作階段摘要**（目標、已完成、目前狀態、待辦、需注意事項），並在摘要下方**追問**細節。直接讀取 Claude Code、Codex、pi 的工作階段紀錄，取得乾淨的回覆文字。在設定填入 **API Key** 即可使用（Anthropic Claude、**OpenRouter**，或 OpenAI 相容的 OpenAI、Gemini、Ollama），可**測試連線**並從**下拉選單選擇模型**；也可改用遠端已登入的 `claude -p` |
| **指令助手** | 左側新增「指令助手」面板（Ctrl+5），分 Linux／Python 兩種模式。**建議**：用中文描述需求，AI 依遠端環境（作業系統、Python 版本、可用工具）產生 1～3 個指令，附逐項說明與風險等級。**解釋**：說明指令或程式碼，或一鍵分析終端機最近的錯誤。**文件**：直接查詢遠端主機的 man、`--help`、pydoc，並可請 AI 整理成中文重點。**速查**：常用指令表，離線也能用。指令可「插入」終端機（不執行）或「執行」；危險指令會先跳出確認 |
| **連接埠轉送** | 本機 → 遠端（`ssh -L`），可儲存到連線設定並自動啟動；用來在本機瀏覽器開啟遠端 dev server，或完成 Codex 的 1455 埠登入 |
| **介面語言** | 支援**繁體中文、简体中文、日本語、English**，在「設定 → 外觀 → 語言」切換，立即生效、不必重新啟動；預設「跟隨系統」。AI 翻譯、摘要與指令助手的回覆也會改用所選語言 |
| **X11 轉送** | 遠端的圖形程式（gedit、MATLAB、RStudio、Spyder、xclock…）**直接顯示在本機桌面**，與 `ssh -X`、PuTTY 的 X11 forwarding 相同。可在連線設定開啟，讓終端機自動帶 `DISPLAY`；也能在「工具」面板直接啟動圖形程式並停止。Windows 可自動啟動 VcXsrv／Xming，macOS 可自動開啟 XQuartz。內建「診斷」逐項檢查本機 X 伺服器、遠端 sshd 與 xauth |

<p>
<img src="docs/screenshots/sudo-prompt.png" width="49%" alt="偵測到 sudo 密碼提示">
<img src="docs/screenshots/files-editor.png" width="49%" alt="檔案管理員與編輯器">
</p>

## 安裝與執行

需要 [Node.js](https://nodejs.org/) **22.12 以上**（請安裝 LTS 版本；Electron 45 不支援 Node 20）與 Git。

```bash
git clone git@github.com:minhuangyuntech/YuntechTTY.git
cd YuntechTTY
```

### 最簡單的方式：start.bat

在 Windows 上**雙擊 `start.bat`** 即可啟動：
- 第一次執行會自動 `npm install` 並建置，需要幾分鐘。
- 之後只有原始碼有變動時才會重新建置，平常幾秒內就會開啟。

| 指令 | 用途 |
| --- | --- |
| `start.bat` | 一般啟動（命令視窗會自動關閉，不影響程式） |
| `start.bat --dev` | 開發模式（修改原始碼後畫面自動更新） |
| `start.bat --rebuild` | 強制重新建置 |

> 若出現 `ERR_REQUIRE_ESM` 或「需要 22.12 以上」：表示 Node.js 太舊。請從 [nodejs.org](https://nodejs.org/) 安裝 LTS 版本，或執行 `winget install OpenJS.NodeJS.LTS`。安裝後重新開啟終端機，確認 `node --version` 已更新，再執行一次 `start.bat`。

macOS／Linux 請用 `./start.sh`（參數相同），或執行 `npm start`。

### 從原始碼執行（開發者）

```bash
npm install
npm run dev          # 開發模式（含熱重載）
```

### 打包成安裝檔

```bash
npm run dist:win         # Windows x64：release/<版本>/YuntechTTY-Setup-<版本>-x64.exe 與免安裝版 YuntechTTY-Portable-<版本>.exe
npm run dist:win:arm64   # Windows on ARM 安裝檔
npm run dist:mac         # macOS：.dmg（需在 macOS 上執行）
npm run dist:linux       # Linux：.AppImage 與 .deb
```

打包時會**直接沿用 `npm install` 已下載的 Electron**（`node_modules/electron/dist`），不必再從 GitHub 下載約 110 MB 的 Electron。只有跨架構打包（例如 arm64）才需要另外下載。

#### 打包時下載逾時（`Timeout awaiting 'request'`）

NSIS 安裝程式工具（數 MB）仍需要從 GitHub 下載一次，之後會放在快取中。若連 GitHub 很慢，可先設定鏡像站再打包：

```bat
:: 命令提示字元（cmd）
set ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/
set ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/
npm run dist:win
```

PowerShell 請改用 `$env:ELECTRON_MIRROR="…"` 的寫法。`npm install` 時若 Electron 下載失敗，再執行一次 `start.bat` 即可補下載。

GitHub Actions（`.github/workflows/build.yml`）會在每次 push、推送 `v*` 標籤，或在 Actions 頁面按「Run workflow」時執行：

- **check**：型別檢查、單元測試、建置。通過後就在 Windows、macOS、Linux 三台機器上同時**打包**，成品在該次執行頁面最下方的 Artifacts（`YuntechTTY-Windows`、`YuntechTTY-macOS`、`YuntechTTY-Linux`），需登入 GitHub 才能下載。
- **integration**：建立測試用 sshd，跑 SSH 整合測試與 E2E。它與打包分開，失敗時仍會產生安裝檔，但整次執行會標示為失敗。

macOS 版有兩個 .dmg：Apple 晶片（M1 以後）選 `arm64`，Intel Mac 選 `x64`。

> 安裝檔沒有程式碼簽章，也未經 Apple 公證。Windows 首次執行若出現 SmartScreen，請點「其他資訊 → 仍要執行」。macOS 第一次開啟會被擋下：按「完成」後到「系統設定 → 隱私權與安全性」，在下方按「強制打開」；或在終端機執行 `xattr -dr com.apple.quarantine /Applications/YuntechTTY.app`。

## 使用說明

### 連線
- 左側「連線」面板按 **＋** 新增，或在歡迎頁輸入 `user@host:port` 快速連線。
- **雙擊**連線設定即可登入；已連線時再雙擊，會在同一條連線上開新的終端機分頁。
- 右鍵選單有「另開一條新連線」「開啟 root shell」「中斷連線」「複製設定」等功能。
- 驗證方式選「自動」時，會依序嘗試 SSH Agent、`~/.ssh/id_ed25519`／`id_ecdsa`／`id_rsa`，最後才詢問密碼。
- PuTTY 的 **PPK v3** 金鑰請先用 PuTTYgen 選「Conversions → Export OpenSSH key」轉換。

### 終端機快捷鍵

| 快捷鍵 | 功能 |
| --- | --- |
| Ctrl+C（有選取時）／Ctrl+Shift+C | 複製 |
| Shift+拖曳（macOS 為 Option+拖曳） | 在 tmux、vim 等會攔截滑鼠的程式中，改由本程式選取文字 |
| Ctrl+V／Ctrl+Shift+V | 貼上（剪貼簿是圖片時，會上傳到遠端並貼上路徑） |
| Shift+Enter | 送出 ESC+Enter（Claude Code 等代理的「換行」） |
| Ctrl+Shift+F | 搜尋終端機內容 |
| Ctrl+＝／Ctrl+－／Ctrl+0 | 字體放大／縮小／還原 |
| Ctrl+Shift+T／Ctrl+Shift+W | 新終端機／關閉分頁 |
| Ctrl+Tab | 切換分頁 |
| Ctrl+1～5 | 切換「連線／檔案／AI 代理／工具／指令助手」面板 |
| Ctrl+滑鼠滾輪（游標在左側面板或 AI 助理上） | 左側面板／AI 助理文字放大／縮小 |

macOS 上請將 Ctrl 換成 ⌘（左側面板與 AI 助理的 Ctrl+滾輪除外，也可以用觸控板的雙指縮放）。左側面板、AI 助理、終端機、編輯器的文字大小都在「設定 → 外觀」調整。為了不影響終端機操作，Windows／Linux 版沒有原生選單列，因此 Ctrl+R、Alt 等按鍵都會直接送到遠端。

> **在 tmux 中複製**：AI 代理分頁的 tmux 開了滑鼠模式，拖曳時是 tmux 在選取，放開滑鼠後 tmux 會透過 OSC 52 把文字交給本程式，自動放進剪貼簿並顯示「已複製選取內容」。拖曳後的下一次 Ctrl+C 會當成複製，不會中斷代理；要中斷時再按一次即可。若程式攔截滑鼠但不會交回文字，按「複製」會提示改用 Shift+拖曳。可在「設定 → 終端機」關閉 OSC 52。

### 檔案與編輯器
- 從系統拖放檔案或資料夾到「檔案」面板即可上傳；拖到某個資料夾列上，會上傳到該資料夾裡。
- 雙擊檔案即在編輯器開啟。沒有權限時會詢問是否改用 sudo；以 sudo 存檔會**保留原檔案的擁有者與權限**。
- 面板上方的盾牌圖示是「root 瀏覽模式」：開啟後列目錄、開檔、刪除、上傳、下載都以 sudo 執行。
- 刪除時會拒絕 `/`、`/etc`、`/usr` 等系統目錄與家目錄本身，避免誤刪。

![權限不足時改用 sudo 儲存](docs/screenshots/sudo-save.png)

### AI 代理

1. 先在「檔案」面板切換到專案資料夾，再到「AI 代理」面板。工作目錄會自動帶入目前的資料夾。
2. 未安裝的代理可按「安裝」，會在新分頁執行官方安裝指令：
   - Claude Code：`curl -fsSL https://claude.ai/install.sh | bash`
   - Codex：`npm install -g @openai/codex`
   - pi：`curl -fsSL https://pi.dev/install.sh | sh` 或 `npm install -g --ignore-scripts @earendil-works/pi-coding-agent`
3. 第一次使用請按「登入」：
   - **Claude Code**：啟動後依畫面顯示的網址在本機瀏覽器登入，再把授權碼貼回（可用 AI 輸入框貼上）。
   - **Codex**：建議用「裝置碼登入」（`codex login --device-auth`，需先在 ChatGPT 安全設定啟用）；也可選「透過 1455 埠轉送登入」，程式會自動建立轉送。
   - **pi**：啟動後輸入 `/login`，或事先設定 `ANTHROPIC_API_KEY` 等環境變數。
4. 按「啟動」。勾選「在 tmux 中執行」時，代理會跑在名為 `yt-<代理>-<資料夾>` 的 tmux 工作階段。網路斷線或關掉程式，代理都會繼續工作；之後可按「重新連線」，或在面板下方的「tmux 工作階段」按「接回」。
5. 在分頁下方的 **AI 輸入框**打字，按 Ctrl+Enter 送出。輸入框內按 Enter 是換行。可貼上或拖放截圖。
6. 在編輯器選取程式碼後按「傳給 AI」（或 Ctrl+Shift+A），會把檔名、行號與程式碼加進 AI 輸入框。

> tmux 開啟了滑鼠模式：滾輪可捲動歷史輸出，按住 **Shift 拖曳**才能選取文字。

### AI 翻譯與摘要

<p>
<img src="docs/screenshots/ai-settings.png" width="49%" alt="AI 設定：測試連線並從下拉選單選擇模型">
<img src="docs/screenshots/ai-openrouter.png" width="49%" alt="OpenRouter：篩選免費模型並查看剩餘額度">
</p>
<p>
<img src="docs/screenshots/ai-translate.png" width="49%" alt="自動翻譯代理回覆">
<img src="docs/screenshots/ai-summary.png" width="49%" alt="AI 摘要">
</p>

1. 開啟「設定（Ctrl+,）→ AI 翻譯與摘要」，選擇服務並貼上 **API Key**：
   - 按 **「測試連線」**：驗證金鑰與網路，並載入可用的模型清單。這一步不呼叫模型，不會產生費用。驗證成功的新金鑰會自動儲存；若想先存再測，也可以按「儲存」。
   - 在 **「模型」下拉選單**選擇要用的模型。清單超過 15 個時會出現篩選框，可輸入 `claude`、`gpt`、`free` 等字詞，多個字詞以空白分隔。清單會記在本機，下次開啟不必重新載入；之後要更新清單，按 **「載入可用模型」**。清單裡沒有的模型，可選「自訂模型名稱…」直接輸入。
   - 最後按 **「測試翻譯」**，用所選模型實際翻譯一句話，確認可以使用。
   - **Anthropic Claude API**：到 [console.anthropic.com](https://console.anthropic.com/) 建立 API Key。預設模型為 `claude-haiku-5-5`，速度快、費用低，適合翻譯。
   - **OpenRouter**：到 [openrouter.ai/keys](https://openrouter.ai/keys) 建立 API Key（`sk-or-v1-…`），一把金鑰即可使用各家數百種模型。測試連線時會顯示金鑰名稱、已使用金額與剩餘額度。模型清單會列出每百萬 tokens 的輸入／輸出價格與上下文長度，免費模型標示「免費」（有每日次數限制）。模型清單不需金鑰，可以先載入、挑好模型再填金鑰。
   - **OpenAI 相容 API**：選擇服務商預設（OpenAI、Google Gemini、Ollama、LM Studio），會自動填入 Base URL，再填入 API Key 並載入模型。載入時會自動排除嵌入、語音、繪圖等無法對話的模型。本機的 **Ollama／LM Studio** 不需要金鑰。
   - **遠端 Claude Code（claude -p）**：不必填 API Key，直接使用遠端已登入的 Claude Code，會計入該帳號的用量。
   - 沒有在介面填寫時，會自動讀取環境變數 `ANTHROPIC_API_KEY`／`OPENROUTER_API_KEY`／`OPENAI_API_KEY`。
   - 以前用「OpenAI 相容 API」搭配 OpenRouter 網址的設定，更新後會自動改成「OpenRouter」服務，金鑰與模型會沿用。

2. 在終端機分頁右上角按 **✨（AI 助理）**，右側會出現「翻譯／摘要」面板：
   - **翻譯**：勾選「自動翻譯新的回覆為繁體中文」後，代理每次回覆都會自動翻譯並保留 Markdown 與程式碼。也可以按「翻譯最新回覆」，或先在終端機選取文字再按「翻譯選取文字」。卡片上可以切換顯示原文、複製譯文。
   - **摘要**：按「產生 AI 摘要」，會依工作階段紀錄整理「目標／已完成／目前狀態／待辦與下一步／需要你注意的事」。
   - **追問**：在摘要下方的輸入框輸入問題（Enter 送出、Shift+Enter 換行），例如「測試為什麼失敗？」。AI 會依最新的紀錄、摘要與先前的問答回答，可以連續追問；回答可複製，垃圾桶按鈕清除追問。
   - **文字大小**：在「設定 → 外觀 → AI 助理文字大小」調整，或把滑鼠移到 AI 助理上按住 Ctrl 捲動滾輪。
3. 「來源」預設是該代理的工作階段紀錄（Claude Code、Codex、pi）。其他程式可改選「終端機畫面內容」，tmux 分頁會連同捲動歷史一起擷取。
4. 勾選設定中的「新開的 AI 代理分頁自動開啟 AI 助理並翻譯回覆」，之後啟動代理時就會自動開始翻譯。

> 翻譯與摘要的內容會送到你選擇的 AI 服務。API Key 以作業系統金鑰加密，只在本機主程序使用，不會傳給介面程序或遠端主機。

### 指令助手（Linux／Python）

<p>
<img src="docs/screenshots/cmd-suggest.png" width="49%" alt="用中文產生指令">
<img src="docs/screenshots/cmd-doc.png" width="49%" alt="查詢遠端文件並由 AI 整理重點">
</p>

按左側的 💡 圖示或 Ctrl+5 開啟，也可以按終端機工具列上的 💡。右上角可以切換 **Linux／Python** 模式。指令會送到「目標終端機」，也就是目前的終端機分頁。

- **建議**：用中文描述想做的事（例如「查看哪個程式占用 8080 埠」「讀取 data.csv 計算平均」），按 Ctrl+Enter。
  - AI 會參考遠端主機的實際環境，例如 apt 或 dnf、是否有 conda、Python 版本，給出 1～3 個方案。
  - 每個方案都附逐項說明與風險標示（安全／需注意／危險），指令框可以先修改再使用。
  - **插入**：貼到終端機但不按 Enter，可以再檢查或替換 `<…>`。
  - **執行**：直接執行。刪除、覆寫、sudo、`curl | sh` 等指令會先跳出確認；危險程度除了參考 AI 的判斷，也會由程式內建規則再檢查一次。
  - Python 程式碼可以「以 python3 執行」，或「存成 .py」到遠端並在編輯器開啟。
- **解釋**：貼上指令或程式碼（也可以帶入終端機選取的文字），會逐段說明各參數與風險。「分析終端機最近的錯誤」會讀取終端機最近的輸出，找出原因並提供修正指令。
- **文件**：輸入指令名稱（如 `tar`、`git log`）或 Python 模組（如 `json.dumps`），會直接從遠端主機取得 man、`--help` 或 pydoc，內容和該主機安裝的版本一致。再按「AI 中文重點整理」，即可得到用途、常用選項與範例。
- **速查**：內建約 110 個常用 Linux／Python 指令，包含檔案、搜尋、權限、程序、磁碟、網路、壓縮、套件、服務、Git、venv／conda、pip、Jupyter 等。可以搜尋，雙擊即插入終端機，**不需要 API Key**。

「建議」與「解釋」使用「設定 → AI 翻譯與摘要」中的同一組 AI 服務與 API Key。

### sudo
- 「工具」面板 →「開啟 root shell（sudo -i）」會自動填入密碼。
- sudo 密碼依序取自：本次連線的快取 → 已儲存的 sudo 密碼 → 登入密碼（可在連線設定關閉）→ 詢問使用者。密碼錯誤時會自動改為詢問。
- 「以 sudo 執行指令」視窗適合 `apt update`、`systemctl restart nginx` 這類單一指令，會即時顯示輸出與結束代碼。需要互動的程式（vim、top）請改用 root shell 分頁。

### 連接埠轉送
在「工具」面板輸入「本機埠 → 遠端主機:遠端埠」。例如遠端的 Vite dev server 在 5173 埠，就填 `5173 → 127.0.0.1 : 5173`，再到本機開 `http://localhost:5173`。

![工具面板](docs/screenshots/tools.png)

### X11 轉送（在本機顯示遠端圖形程式）
1. **準備本機 X 伺服器**
   - **Windows**：安裝 VcXsrv（`winget install marha.VcXsrv`）。設定中的「需要時自動啟動本機 X 伺服器」預設開啟，遠端程式要顯示時會自動啟動 VcXsrv（找不到時改找 Xming）。也可以自己用 XLaunch 啟動，選「Multiple windows」。X410 等其他 X 伺服器也能用，只要監聽 `localhost:0.0`。
   - **macOS**：安裝 XQuartz（`brew install --cask xquartz`），第一次安裝後要登出再登入。需要時會自動開啟。
   - **Linux**：桌面本身就是 X 伺服器（Wayland 桌面透過 XWayland），不需另外安裝。
2. 開啟「設定 → X11 轉送」，按 **「測試本機 X 伺服器」**，看到「已連線到 …」就可以了。「本機 X 顯示」留空會自動判斷（Windows 為 `localhost:0.0`，其他系統讀 `$DISPLAY`）。
3. **在終端機使用**：在連線設定的「進階設定」勾選 **「X11 轉送」**（或在「工具 → X11 圖形程式」勾選），之後新開的終端機分頁會有 `DISPLAY`，直接輸入 `gedit`、`matlab &` 等指令即可。
   - **只有勾選之後新開的分頁才有效。** `DISPLAY` 在分頁開啟時就決定了，已開著的分頁無法事後補上。在這種分頁執行圖形程式出現「Can't open display」時，分頁上方會說明原因，並提供「開新的終端機分頁」或「啟用 X11 並開新分頁」按鈕。
   - `sudo -i`／`su` 的 root shell 與勾選前建立的 tmux 工作階段，也不會帶入 `DISPLAY`。
4. **不開終端機直接啟動**：在「工具 → X11 圖形程式」輸入指令按「啟動」，或按 `xeyes`／`xclock` 測試。清單會顯示程式的狀態與輸出，可隨時停止。這種方式不需要先在連線設定開啟 X11。
5. 沒有出現視窗時，按 **「診斷」**，會依序檢查：
   - 本機 X 伺服器是否在執行
   - 遠端 sshd 是否允許 X11 轉送（`X11Forwarding yes`）
   - 遠端是否安裝 `xauth`
   - 遠端程式實際連到本機畫面的端對端測試
   伺服器端的設定需要管理員權限，例如在 Ubuntu 上：`sudo apt install xauth`，並在 `/etc/ssh/sshd_config` 設定 `X11Forwarding yes`，再執行 `sudo systemctl reload ssh`。
6. Windows 測試時若出現「Authorization required」，請在 XLaunch 勾選「Disable access control」，或在設定中指定 X 伺服器使用的 Xauthority 檔案。

> 安全提醒：X11 轉送讓遠端程式可以操作你的本機畫面，包括讀取畫面內容與鍵盤輸入。只對信任的主機開啟。YuntechTTY 會像 OpenSSH 一樣，給遠端一組隨機的假 cookie，並拒絕 cookie 不符的連線；同一台主機上的其他使用者因此無法借用你的畫面。

<p>
<img src="docs/screenshots/x11-desktop.png" width="49%" alt="遠端的 xeyes 顯示在本機，工具面板的 X11 診斷全部通過">
<img src="docs/screenshots/x11-settings.png" width="49%" alt="設定：測試本機 X 伺服器">
</p>

## 安全性設計

- 所有 SSH 連線都在 Electron **主程序**處理。介面程序開啟 `contextIsolation` 與 `sandbox`，只能透過 preload 暴露的有限 API 以 ID 操作連線，**拿不到任何密碼**。
- 密碼、私鑰密碼片語、sudo 密碼只在勾選「記住」時，以 Electron `safeStorage`（作業系統金鑰）加密寫入；無法加密的系統只會保留在記憶體中。Linux 沒有 GNOME Keyring／KWallet 時，safeStorage 會改用寫死的金鑰（`basic_text`，等同明文），這種情況也視為無法加密。
- 主機金鑰會強制驗證（SHA256 指紋），自己的已知主機清單存在 `known_hosts.json`，也會唯讀參考 OpenSSH 的 `~/.ssh/known_hosts`。
- 執行 sudo 時使用 `sudo -S -p <自訂提示字串>`，**偵測到提示才送出密碼**，避免密碼被當成指令的輸入。
- 所有放進遠端指令的路徑都經過單引號跳脫（`shq()`）。
- X11 轉送給遠端的是每條連線隨機產生的假 cookie。遠端回連時先比對 cookie，不符就拒絕，相符才換成本機 X 伺服器真正的 cookie。本機的 Xauthority 金鑰不會送到遠端。
- AI 的 API Key 另存在 `secrets.json`，以 `safeStorage` 加密。介面只看得到「已儲存／使用環境變數／未設定」等狀態；API 請求由主程序以 Electron `net.fetch` 發出，會套用系統 Proxy 設定。
- 正式版的介面套用 CSP；外部連結一律用系統瀏覽器開啟。
- **縱深防禦**：主程序只接受主視窗內建頁面送來的 IPC。本機檔案只能讀寫使用者從對話框選過的路徑，上傳只接受拖放的檔案。網頁權限（相機、麥克風、定位等）一律拒絕。打包版以 Electron Fuses 關閉 `ELECTRON_RUN_AS_NODE`、`NODE_OPTIONS` 與 `--inspect`。
- **下載**：遠端回傳的檔名會先清理（`/`、`\`、`..`、控制字元、Windows 保留字），並確認目的地在下載資料夾內，防止路徑穿越。
- **貼上**：送進終端機前移除控制字元與 Unicode 雙向控制字元，避免 `ESC[201~` 提前結束 bracketed paste 而直接執行（pastejacking）。
- **AI 隱私**：送出前遮蔽這條連線的登入與 sudo 密碼、常見 API Key／Token、私鑰與 `password=…` 的值（可在設定關閉）；API Key 不會以 http 明文送到其他電腦。
- **遠端暫存**：貼上的截圖存放在 `~/.cache/yuntechtty/paste/`，資料夾 700、檔案 600，7 天後自動刪除；sudo 寫檔的暫存檔以獨占方式建立。
- 完整的檢視結果請見《YuntechTTY 隱私與資安檢視報告》（2026-12-04）。

設定檔位置：Windows `%APPDATA%\YuntechTTY`、macOS `~/Library/Application Support/YuntechTTY`、Linux `~/.config/YuntechTTY`。

## 更新

在已安裝的電腦上執行 `git pull`，再執行 `start.bat`（或 `./start.sh`）即可。啟動程式會發現套件清單更新而自動安裝，並重新建置。

如果 `git pull` 出現「Your local changes to the following files would be overwritten by merge: package-lock.json」，代表舊版啟動程式安裝套件時改寫了這個檔案。這不是你的修改，可直接捨棄後再更新：

```
git checkout -- package-lock.json
git pull
```

新版啟動程式安裝時不會再改寫 `package-lock.json`。

## 已知限制

- OpenSSH 預設每條連線最多 10 個通道（`MaxSessions`），終端機分頁、SFTP、背景指令都會占用。分頁很多時，請用右鍵「另開一條新連線」。
- root 瀏覽模式列目錄需要 GNU `find`（一般 Linux 都有；BusyBox 不支援）。
- sudoers 設有 `requiretty` 的舊系統，「以 sudo 執行指令」無法使用，請改用 root shell。
- X11 轉送沒有 OpenSSH `-X` 的「不受信任」模式（X SECURITY 擴充），行為與 `ssh -Y`、PuTTY 相同。
- 尚未支援：本機終端機、遠端轉送（-R）／SOCKS 代理、分割窗格。

## 開發

```
src/
  shared/    主程序與介面共用：型別、IPC API、shell 引號工具、內建代理定義
    i18n.ts   介面語言：t('繁體中文原文') 依目前語言查 locales/（zh-CN、ja、en）
  main/      Electron 主程序
    core/    不依賴 Electron 的核心（SSH 連線、終端機、SFTP、sudo、轉送、代理偵測），可直接用 Node 測試
    store.ts  設定與加密儲存；prompts.ts 主程序 → 介面對話框；ipc.ts IPC 處理
  preload/   contextBridge API
  renderer/  React 介面（zustand 狀態、xterm.js、Monaco）
tests/       整合測試（vitest）、E2E（Playwright 驅動 Electron）、測試 sshd 建置腳本
scripts/     start.mjs（start.bat／start.sh 的啟動邏輯）、i18n.mjs（檢查翻譯是否齊全）
```

```bash
npm run typecheck
bash tests/setup-test-sshd.sh                                   # 建立本機測試 sshd（Linux，需要 sudo）
YT_TEST_SSH=1 YT_TEST_KBD_PORT=2223 npm test                    # 77 項測試（含資安測試、X11 轉送、AI API、模型清單與連線測試、設定遷移、紀錄解析、指令風險判斷、遠端文件查詢與多語系）
node scripts/i18n.mjs                                           # 檢查每條介面文字在 zh-CN、ja、en 都有翻譯、參數一致
npm run build && xvfb-run -a npm run test:e2e                   # 完整 E2E，截圖輸出到 test-results/
```

新增或修改介面文字時，請用 `t('繁體中文原文')`（模組層的常數用 `tk()`，顯示時再 `t()`），再到 `src/shared/locales/` 的三個檔案補上譯文，最後執行 `node scripts/i18n.mjs` 確認沒有缺漏。

詳細架構請見 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

## 授權

MIT
