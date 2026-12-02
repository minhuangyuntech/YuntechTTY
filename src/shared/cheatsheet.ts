import type { CmdLang } from './cmd'

/** 離線速查表：沒有 API Key 也能使用。<…> 為需要自行替換的部分。 */
export interface CheatEntry {
  cmd: string
  desc: string
  cat: string
  /** 搜尋用的額外關鍵字 */
  tags?: string
}

export const LINUX_CHEATS: CheatEntry[] = [
  // 檔案與目錄
  { cat: '檔案與目錄', cmd: 'ls -lah', desc: '列出目前目錄所有檔案（含隱藏檔），顯示權限、大小（人類可讀）' },
  { cat: '檔案與目錄', cmd: 'ls -lt | head', desc: '依修改時間排序，顯示最新的檔案' },
  { cat: '檔案與目錄', cmd: 'tree -L 2', desc: '以樹狀顯示兩層目錄結構（需安裝 tree）' },
  { cat: '檔案與目錄', cmd: 'mkdir -p <路徑/多層/目錄>', desc: '建立多層目錄，已存在不報錯' },
  { cat: '檔案與目錄', cmd: 'cp -a <來源> <目的地>', desc: '複製檔案或資料夾，保留權限、時間與符號連結' },
  { cat: '檔案與目錄', cmd: 'mv -i <舊名> <新名>', desc: '移動或重新命名，覆寫前先詢問' },
  { cat: '檔案與目錄', cmd: 'rm -i <檔案>', desc: '刪除檔案，刪除前先確認', tags: '刪除' },
  { cat: '檔案與目錄', cmd: 'ln -s <目標> <連結名稱>', desc: '建立符號連結（捷徑）' },
  { cat: '檔案與目錄', cmd: 'realpath <檔案>', desc: '顯示檔案的絕對路徑' },
  { cat: '檔案與目錄', cmd: 'stat <檔案>', desc: '顯示檔案的詳細資訊（大小、權限、時間）' },
  // 搜尋
  { cat: '搜尋', cmd: "find . -name '*.py'", desc: '在目前目錄底下找出所有 .py 檔', tags: 'find 找檔案' },
  { cat: '搜尋', cmd: 'find . -type f -size +100M -exec ls -lh {} +', desc: '找出大於 100MB 的檔案', tags: '大檔案 空間' },
  { cat: '搜尋', cmd: 'find . -type f -mtime -1', desc: '找出 24 小時內修改過的檔案' },
  { cat: '搜尋', cmd: "grep -rn '<關鍵字>' .", desc: '在目前目錄遞迴搜尋文字，顯示檔名與行號', tags: 'grep 搜尋內容' },
  { cat: '搜尋', cmd: "grep -rn --include='*.py' '<關鍵字>' .", desc: '只在 .py 檔中搜尋文字' },
  { cat: '搜尋', cmd: 'which <指令>', desc: '顯示指令的實際路徑' },
  { cat: '搜尋', cmd: 'type <指令>', desc: '顯示指令是別名、內建指令或外部程式' },
  // 文字處理
  { cat: '文字處理', cmd: 'cat <檔案>', desc: '顯示檔案內容' },
  { cat: '文字處理', cmd: 'less <檔案>', desc: '分頁瀏覽檔案（/ 搜尋、q 離開）' },
  { cat: '文字處理', cmd: 'head -n 20 <檔案>', desc: '顯示前 20 行' },
  { cat: '文字處理', cmd: 'tail -f <記錄檔>', desc: '持續顯示檔案新增的內容（看 log 常用，Ctrl+C 結束）', tags: 'log 日誌' },
  { cat: '文字處理', cmd: 'wc -l <檔案>', desc: '計算行數' },
  { cat: '文字處理', cmd: 'sort <檔案> | uniq -c | sort -rn | head', desc: '統計重複行出現次數並排序' },
  { cat: '文字處理', cmd: "sed -i 's/<舊字串>/<新字串>/g' <檔案>", desc: '直接取代檔案中的文字（會修改原檔）', tags: '取代 replace' },
  { cat: '文字處理', cmd: "awk -F, '{print $1}' <檔案.csv>", desc: '取出 CSV 的第一欄' },
  { cat: '文字處理', cmd: 'diff -u <檔案1> <檔案2>', desc: '比較兩個檔案的差異' },
  { cat: '文字處理', cmd: 'jq . <檔案.json>', desc: '格式化顯示 JSON（需安裝 jq）' },
  // 權限
  { cat: '權限與擁有者', cmd: 'chmod +x <檔案>', desc: '讓檔案可以執行' },
  { cat: '權限與擁有者', cmd: 'chmod 644 <檔案>', desc: '擁有者可讀寫、其他人唯讀（一般檔案常用）' },
  { cat: '權限與擁有者', cmd: 'chmod 755 <目錄>', desc: '擁有者可讀寫執行、其他人可讀可進入（目錄常用）' },
  { cat: '權限與擁有者', cmd: 'sudo chown -R <使用者>:<群組> <目錄>', desc: '遞迴變更擁有者' },
  { cat: '權限與擁有者', cmd: 'id', desc: '顯示目前使用者的 UID 與所屬群組' },
  { cat: '權限與擁有者', cmd: 'sudo -l', desc: '查看自己可以用 sudo 執行哪些指令' },
  // 程序與資源
  { cat: '程序與資源', cmd: 'htop', desc: '互動式查看 CPU、記憶體與程序（沒有 htop 可用 top）' },
  { cat: '程序與資源', cmd: 'ps aux --sort=-%mem | head', desc: '列出最耗記憶體的程序' },
  { cat: '程序與資源', cmd: 'ps aux | grep <名稱>', desc: '尋找特定程序' },
  { cat: '程序與資源', cmd: 'kill <PID>', desc: '請程序正常結束（不行再用 kill -9）' },
  { cat: '程序與資源', cmd: 'free -h', desc: '查看記憶體使用量' },
  { cat: '程序與資源', cmd: 'uptime', desc: '開機時間與系統負載' },
  { cat: '程序與資源', cmd: 'nvidia-smi', desc: '查看 GPU 使用狀況（NVIDIA）', tags: 'gpu cuda' },
  { cat: '程序與資源', cmd: 'nohup <指令> > out.log 2>&1 &', desc: '在背景執行，登出後繼續（更建議用 tmux）' },
  // 磁碟
  { cat: '磁碟與空間', cmd: 'df -h', desc: '各分割區的使用量', tags: '空間 容量' },
  { cat: '磁碟與空間', cmd: 'du -sh * | sort -h', desc: '目前目錄下各項目的大小，由小到大', tags: '空間 容量' },
  { cat: '磁碟與空間', cmd: 'du -h --max-depth=1 <目錄> | sort -h', desc: '某目錄下一層各子目錄的大小' },
  { cat: '磁碟與空間', cmd: 'lsblk', desc: '列出磁碟與分割區' },
  // 網路
  { cat: '網路', cmd: 'ip -br addr', desc: '簡要列出網路介面與 IP 位址' },
  { cat: '網路', cmd: 'ss -tlnp', desc: '列出正在監聽的 TCP 連接埠與程式（加 sudo 才看得到所有程式）', tags: 'port netstat' },
  { cat: '網路', cmd: 'sudo lsof -i :<連接埠>', desc: '查看哪個程式占用某個連接埠', tags: 'port' },
  { cat: '網路', cmd: 'curl -I <網址>', desc: '只取得 HTTP 回應標頭' },
  { cat: '網路', cmd: 'curl -fsSL <網址> -o <檔名>', desc: '下載檔案' },
  { cat: '網路', cmd: 'ping -c 4 <主機>', desc: '測試連線（送 4 個封包）' },
  { cat: '網路', cmd: 'dig +short <網域>', desc: '查詢 DNS 解析結果' },
  // 壓縮
  { cat: '壓縮與封存', cmd: 'tar -czvf <封存.tar.gz> <資料夾>', desc: '把資料夾壓縮成 .tar.gz', tags: '壓縮 打包' },
  { cat: '壓縮與封存', cmd: "tar -czvf <封存.tar.gz> --exclude='node_modules' <資料夾>", desc: '壓縮時排除 node_modules' },
  { cat: '壓縮與封存', cmd: 'tar -xzvf <封存.tar.gz> -C <目的地>', desc: '解壓縮 .tar.gz 到指定目錄', tags: '解壓縮' },
  { cat: '壓縮與封存', cmd: 'tar -tzvf <封存.tar.gz>', desc: '列出 .tar.gz 內容但不解壓縮' },
  { cat: '壓縮與封存', cmd: 'zip -r <封存.zip> <資料夾>', desc: '壓縮成 zip' },
  { cat: '壓縮與封存', cmd: 'unzip <封存.zip> -d <目的地>', desc: '解壓縮 zip' },
  // 套件
  { cat: '套件管理', cmd: 'sudo apt update && sudo apt upgrade', desc: '更新套件清單並升級（Ubuntu／Debian）', tags: 'apt' },
  { cat: '套件管理', cmd: 'sudo apt install <套件>', desc: '安裝套件（Ubuntu／Debian）' },
  { cat: '套件管理', cmd: 'apt search <關鍵字>', desc: '搜尋套件（Ubuntu／Debian）' },
  { cat: '套件管理', cmd: 'sudo dnf install <套件>', desc: '安裝套件（RHEL／Rocky／Fedora）' },
  // 服務與日誌
  { cat: '服務與日誌', cmd: 'systemctl status <服務>', desc: '查看服務狀態', tags: 'service' },
  { cat: '服務與日誌', cmd: 'sudo systemctl restart <服務>', desc: '重新啟動服務' },
  { cat: '服務與日誌', cmd: 'sudo systemctl enable --now <服務>', desc: '立即啟動並設定開機自動啟動' },
  { cat: '服務與日誌', cmd: 'journalctl -u <服務> -n 100 --no-pager', desc: '查看服務最近 100 行日誌', tags: 'log' },
  { cat: '服務與日誌', cmd: 'journalctl -f', desc: '持續查看系統日誌' },
  { cat: '服務與日誌', cmd: 'crontab -e', desc: '編輯排程工作' },
  // SSH 與傳輸
  { cat: 'SSH 與傳輸', cmd: 'ssh-keygen -t ed25519 -C "<email>"', desc: '產生 SSH 金鑰' },
  { cat: 'SSH 與傳輸', cmd: 'rsync -avzP <來源>/ <使用者>@<主機>:<目的地>/', desc: '同步資料夾到另一台主機（可續傳）' },
  { cat: 'SSH 與傳輸', cmd: 'scp <檔案> <使用者>@<主機>:<路徑>', desc: '複製檔案到遠端' },
  // tmux
  { cat: 'tmux', cmd: 'tmux new -s <名稱>', desc: '建立具名的 tmux 工作階段' },
  { cat: 'tmux', cmd: 'tmux ls', desc: '列出 tmux 工作階段' },
  { cat: 'tmux', cmd: 'tmux attach -t <名稱>', desc: '接回 tmux 工作階段（離開用 Ctrl+B 再按 D）' },
  // Git
  { cat: 'Git', cmd: 'git status -sb', desc: '簡要查看目前分支與變更' },
  { cat: 'Git', cmd: 'git log --oneline --graph -20', desc: '以圖形查看最近 20 筆提交' },
  { cat: 'Git', cmd: 'git diff --stat', desc: '查看變更了哪些檔案' },
  { cat: 'Git', cmd: 'git switch -c <新分支>', desc: '建立並切換到新分支' },
  { cat: 'Git', cmd: 'git stash && git pull --rebase && git stash pop', desc: '暫存變更、同步遠端後再套回' }
]

export const PYTHON_CHEATS: CheatEntry[] = [
  // 環境
  { cat: '虛擬環境', cmd: 'python3 -m venv .venv && source .venv/bin/activate', desc: '建立並啟用虛擬環境', tags: 'venv' },
  { cat: '虛擬環境', cmd: 'deactivate', desc: '離開虛擬環境' },
  { cat: '虛擬環境', cmd: 'which python && python -V', desc: '確認目前使用的 Python 路徑與版本' },
  { cat: '虛擬環境', cmd: 'conda create -n <名稱> python=3.12 -y && conda activate <名稱>', desc: '建立並啟用 conda 環境', tags: 'conda anaconda' },
  { cat: '虛擬環境', cmd: 'conda env list', desc: '列出 conda 環境' },
  { cat: '虛擬環境', cmd: 'uv venv && source .venv/bin/activate', desc: '用 uv 快速建立虛擬環境', tags: 'uv' },
  // 套件
  { cat: '套件', cmd: 'pip install -r requirements.txt', desc: '依 requirements.txt 安裝套件', tags: 'pip' },
  { cat: '套件', cmd: 'pip install <套件>==<版本>', desc: '安裝指定版本' },
  { cat: '套件', cmd: 'pip list --outdated', desc: '列出可更新的套件' },
  { cat: '套件', cmd: 'pip freeze > requirements.txt', desc: '輸出目前環境的套件清單' },
  { cat: '套件', cmd: 'pip show <套件>', desc: '查看套件版本與安裝位置' },
  { cat: '套件', cmd: 'uv pip install -r requirements.txt', desc: '用 uv 快速安裝套件', tags: 'uv' },
  // 執行與除錯
  { cat: '執行與除錯', cmd: 'python3 <程式.py>', desc: '執行 Python 程式' },
  { cat: '執行與除錯', cmd: 'python3 -m pdb <程式.py>', desc: '以除錯器執行（n 下一行、c 繼續、p 變數 印出）', tags: 'debug' },
  { cat: '執行與除錯', cmd: 'python3 -X importtime -c "import <模組>"', desc: '分析 import 花費的時間' },
  { cat: '執行與除錯', cmd: 'python3 -m cProfile -s cumtime <程式.py> | head -30', desc: '效能分析，依累計時間排序', tags: 'profile' },
  { cat: '執行與除錯', cmd: 'python3 -m pytest -q', desc: '執行測試（需安裝 pytest）', tags: 'test' },
  { cat: '執行與除錯', cmd: 'nohup python3 <程式.py> > run.log 2>&1 &', desc: '在背景執行長時間的程式' },
  { cat: '執行與除錯', cmd: 'CUDA_VISIBLE_DEVICES=0 python3 <程式.py>', desc: '指定使用第 0 張 GPU', tags: 'gpu cuda pytorch' },
  { cat: '執行與除錯', cmd: 'python3 -c "import torch; print(torch.__version__, torch.cuda.is_available())"', desc: '檢查 PyTorch 版本與 GPU 是否可用', tags: 'pytorch gpu' },
  // 一行指令
  { cat: '常用一行指令', cmd: 'python3 -m http.server 8000', desc: '在目前目錄啟動簡易 HTTP 伺服器（可配合連接埠轉送）' },
  { cat: '常用一行指令', cmd: 'python3 -m json.tool <檔案.json>', desc: '格式化並檢查 JSON' },
  { cat: '常用一行指令', cmd: 'python3 -m timeit "<運算式>"', desc: '測量一段程式碼的執行時間' },
  { cat: '常用一行指令', cmd: 'python3 -c "import sys; print(sys.version); print(sys.executable)"', desc: '顯示 Python 版本與執行檔路徑' },
  { cat: '常用一行指令', cmd: "python3 -c \"import pandas as pd; df = pd.read_csv('<檔案.csv>'); print(df.describe())\"", desc: '快速查看 CSV 的統計摘要（需安裝 pandas）', tags: 'csv pandas' },
  { cat: '常用一行指令', cmd: 'python3 -m pip install --upgrade pip', desc: '更新 pip' },
  // Jupyter
  { cat: 'Jupyter', cmd: 'jupyter lab --no-browser --port 8888', desc: '在遠端啟動 JupyterLab，再用「工具」面板把 8888 埠轉送到本機', tags: 'notebook' },
  { cat: 'Jupyter', cmd: 'jupyter server list', desc: '列出執行中的 Jupyter 及其 token' },
  { cat: 'Jupyter', cmd: 'python3 -m ipykernel install --user --name <環境名稱>', desc: '把目前的虛擬環境加入 Jupyter 核心' }
]

export function cheatsFor(lang: CmdLang): CheatEntry[] {
  return lang === 'python' ? PYTHON_CHEATS : LINUX_CHEATS
}

export const SUGGEST_EXAMPLES: Record<CmdLang, string[]> = {
  linux: [
    '找出 /var/log 中超過 100MB 的檔案',
    '查看哪個程式占用 8080 連接埠',
    '把 project 資料夾壓縮成 tar.gz，排除 node_modules',
    '把目前目錄所有 .jpeg 改名為 .jpg',
    '每天凌晨 3 點自動備份 /srv/data'
  ],
  python: [
    '建立虛擬環境並安裝 requirements.txt',
    '讀取 data.csv 並計算每個欄位的平均值',
    '批次把資料夾裡的圖片縮成 50% 大小',
    '檢查 PyTorch 是否能使用 GPU',
    '用 requests 下載檔案並顯示進度'
  ]
}
