import type { CmdLang } from './cmd'
import { tk } from './i18n'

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
  { cat: tk('檔案與目錄'), cmd: 'ls -lah', desc: tk('列出目前目錄所有檔案（含隱藏檔），顯示權限、大小（人類可讀）') },
  { cat: tk('檔案與目錄'), cmd: 'ls -lt | head', desc: tk('依修改時間排序，顯示最新的檔案') },
  { cat: tk('檔案與目錄'), cmd: 'tree -L 2', desc: tk('以樹狀顯示兩層目錄結構（需安裝 tree）') },
  { cat: tk('檔案與目錄'), cmd: tk('mkdir -p <路徑/多層/目錄>'), desc: tk('建立多層目錄，已存在不報錯') },
  { cat: tk('檔案與目錄'), cmd: tk('cp -a <來源> <目的地>'), desc: tk('複製檔案或資料夾，保留權限、時間與符號連結') },
  { cat: tk('檔案與目錄'), cmd: tk('mv -i <舊名> <新名>'), desc: tk('移動或重新命名，覆寫前先詢問') },
  { cat: tk('檔案與目錄'), cmd: tk('rm -i <檔案>'), desc: tk('刪除檔案，刪除前先確認'), tags: tk('刪除') },
  { cat: tk('檔案與目錄'), cmd: tk('ln -s <目標> <連結名稱>'), desc: tk('建立符號連結（捷徑）') },
  { cat: tk('檔案與目錄'), cmd: tk('realpath <檔案>'), desc: tk('顯示檔案的絕對路徑') },
  { cat: tk('檔案與目錄'), cmd: tk('stat <檔案>'), desc: tk('顯示檔案的詳細資訊（大小、權限、時間）') },
  // 搜尋
  { cat: tk('搜尋'), cmd: "find . -name '*.py'", desc: tk('在目前目錄底下找出所有 .py 檔'), tags: tk('find 找檔案') },
  { cat: tk('搜尋'), cmd: 'find . -type f -size +100M -exec ls -lh {} +', desc: tk('找出大於 100MB 的檔案'), tags: tk('大檔案 空間') },
  { cat: tk('搜尋'), cmd: 'find . -type f -mtime -1', desc: tk('找出 24 小時內修改過的檔案') },
  { cat: tk('搜尋'), cmd: tk('grep -rn \'<關鍵字>\' .'), desc: tk('在目前目錄遞迴搜尋文字，顯示檔名與行號'), tags: tk('grep 搜尋內容') },
  { cat: tk('搜尋'), cmd: tk('grep -rn --include=\'*.py\' \'<關鍵字>\' .'), desc: tk('只在 .py 檔中搜尋文字') },
  { cat: tk('搜尋'), cmd: tk('which <指令>'), desc: tk('顯示指令的實際路徑') },
  { cat: tk('搜尋'), cmd: tk('type <指令>'), desc: tk('顯示指令是別名、內建指令或外部程式') },
  // 文字處理
  { cat: tk('文字處理'), cmd: tk('cat <檔案>'), desc: tk('顯示檔案內容') },
  { cat: tk('文字處理'), cmd: tk('less <檔案>'), desc: tk('分頁瀏覽檔案（/ 搜尋、q 離開）') },
  { cat: tk('文字處理'), cmd: tk('head -n 20 <檔案>'), desc: tk('顯示前 20 行') },
  { cat: tk('文字處理'), cmd: tk('tail -f <記錄檔>'), desc: tk('持續顯示檔案新增的內容（看 log 常用，Ctrl+C 結束）'), tags: tk('log 日誌') },
  { cat: tk('文字處理'), cmd: tk('wc -l <檔案>'), desc: tk('計算行數') },
  { cat: tk('文字處理'), cmd: tk('sort <檔案> | uniq -c | sort -rn | head'), desc: tk('統計重複行出現次數並排序') },
  { cat: tk('文字處理'), cmd: tk('sed -i \'s/<舊字串>/<新字串>/g\' <檔案>'), desc: tk('直接取代檔案中的文字（會修改原檔）'), tags: tk('取代 replace') },
  { cat: tk('文字處理'), cmd: tk('awk -F, \'{print $1}\' <檔案.csv>'), desc: tk('取出 CSV 的第一欄') },
  { cat: tk('文字處理'), cmd: tk('diff -u <檔案1> <檔案2>'), desc: tk('比較兩個檔案的差異') },
  { cat: tk('文字處理'), cmd: tk('jq . <檔案.json>'), desc: tk('格式化顯示 JSON（需安裝 jq）') },
  // 權限
  { cat: tk('權限與擁有者'), cmd: tk('chmod +x <檔案>'), desc: tk('讓檔案可以執行') },
  { cat: tk('權限與擁有者'), cmd: tk('chmod 644 <檔案>'), desc: tk('擁有者可讀寫、其他人唯讀（一般檔案常用）') },
  { cat: tk('權限與擁有者'), cmd: tk('chmod 755 <目錄>'), desc: tk('擁有者可讀寫執行、其他人可讀可進入（目錄常用）') },
  { cat: tk('權限與擁有者'), cmd: tk('sudo chown -R <使用者>:<群組> <目錄>'), desc: tk('遞迴變更擁有者') },
  { cat: tk('權限與擁有者'), cmd: 'id', desc: tk('顯示目前使用者的 UID 與所屬群組') },
  { cat: tk('權限與擁有者'), cmd: 'sudo -l', desc: tk('查看自己可以用 sudo 執行哪些指令') },
  // 程序與資源
  { cat: tk('程序與資源'), cmd: 'htop', desc: tk('互動式查看 CPU、記憶體與程序（沒有 htop 可用 top）') },
  { cat: tk('程序與資源'), cmd: 'ps aux --sort=-%mem | head', desc: tk('列出最耗記憶體的程序') },
  { cat: tk('程序與資源'), cmd: tk('ps aux | grep <名稱>'), desc: tk('尋找特定程序') },
  { cat: tk('程序與資源'), cmd: 'kill <PID>', desc: tk('請程序正常結束（不行再用 kill -9）') },
  { cat: tk('程序與資源'), cmd: 'free -h', desc: tk('查看記憶體使用量') },
  { cat: tk('程序與資源'), cmd: 'uptime', desc: tk('開機時間與系統負載') },
  { cat: tk('程序與資源'), cmd: 'nvidia-smi', desc: tk('查看 GPU 使用狀況（NVIDIA）'), tags: 'gpu cuda' },
  { cat: tk('程序與資源'), cmd: tk('nohup <指令> > out.log 2>&1 &'), desc: tk('在背景執行，登出後繼續（更建議用 tmux）') },
  // 磁碟
  { cat: tk('磁碟與空間'), cmd: 'df -h', desc: tk('各分割區的使用量'), tags: tk('空間 容量') },
  { cat: tk('磁碟與空間'), cmd: 'du -sh * | sort -h', desc: tk('目前目錄下各項目的大小，由小到大'), tags: tk('空間 容量') },
  { cat: tk('磁碟與空間'), cmd: tk('du -h --max-depth=1 <目錄> | sort -h'), desc: tk('某目錄下一層各子目錄的大小') },
  { cat: tk('磁碟與空間'), cmd: 'lsblk', desc: tk('列出磁碟與分割區') },
  // 網路
  { cat: tk('網路'), cmd: 'ip -br addr', desc: tk('簡要列出網路介面與 IP 位址') },
  { cat: tk('網路'), cmd: 'ss -tlnp', desc: tk('列出正在監聽的 TCP 連接埠與程式（加 sudo 才看得到所有程式）'), tags: 'port netstat' },
  { cat: tk('網路'), cmd: tk('sudo lsof -i :<連接埠>'), desc: tk('查看哪個程式占用某個連接埠'), tags: 'port' },
  { cat: tk('網路'), cmd: tk('curl -I <網址>'), desc: tk('只取得 HTTP 回應標頭') },
  { cat: tk('網路'), cmd: tk('curl -fsSL <網址> -o <檔名>'), desc: tk('下載檔案') },
  { cat: tk('網路'), cmd: tk('ping -c 4 <主機>'), desc: tk('測試連線（送 4 個封包）') },
  { cat: tk('網路'), cmd: tk('dig +short <網域>'), desc: tk('查詢 DNS 解析結果') },
  // 壓縮
  { cat: tk('壓縮與封存'), cmd: tk('tar -czvf <封存.tar.gz> <資料夾>'), desc: tk('把資料夾壓縮成 .tar.gz'), tags: tk('壓縮 打包') },
  { cat: tk('壓縮與封存'), cmd: tk('tar -czvf <封存.tar.gz> --exclude=\'node_modules\' <資料夾>'), desc: tk('壓縮時排除 node_modules') },
  { cat: tk('壓縮與封存'), cmd: tk('tar -xzvf <封存.tar.gz> -C <目的地>'), desc: tk('解壓縮 .tar.gz 到指定目錄'), tags: tk('解壓縮') },
  { cat: tk('壓縮與封存'), cmd: tk('tar -tzvf <封存.tar.gz>'), desc: tk('列出 .tar.gz 內容但不解壓縮') },
  { cat: tk('壓縮與封存'), cmd: tk('zip -r <封存.zip> <資料夾>'), desc: tk('壓縮成 zip') },
  { cat: tk('壓縮與封存'), cmd: tk('unzip <封存.zip> -d <目的地>'), desc: tk('解壓縮 zip') },
  // 套件
  { cat: tk('套件管理'), cmd: 'sudo apt update && sudo apt upgrade', desc: tk('更新套件清單並升級（Ubuntu／Debian）'), tags: 'apt' },
  { cat: tk('套件管理'), cmd: tk('sudo apt install <套件>'), desc: tk('安裝套件（Ubuntu／Debian）') },
  { cat: tk('套件管理'), cmd: tk('apt search <關鍵字>'), desc: tk('搜尋套件（Ubuntu／Debian）') },
  { cat: tk('套件管理'), cmd: tk('sudo dnf install <套件>'), desc: tk('安裝套件（RHEL／Rocky／Fedora）') },
  // 服務與日誌
  { cat: tk('服務與日誌'), cmd: tk('systemctl status <服務>'), desc: tk('查看服務狀態'), tags: 'service' },
  { cat: tk('服務與日誌'), cmd: tk('sudo systemctl restart <服務>'), desc: tk('重新啟動服務') },
  { cat: tk('服務與日誌'), cmd: tk('sudo systemctl enable --now <服務>'), desc: tk('立即啟動並設定開機自動啟動') },
  { cat: tk('服務與日誌'), cmd: tk('journalctl -u <服務> -n 100 --no-pager'), desc: tk('查看服務最近 100 行日誌'), tags: 'log' },
  { cat: tk('服務與日誌'), cmd: 'journalctl -f', desc: tk('持續查看系統日誌') },
  { cat: tk('服務與日誌'), cmd: 'crontab -e', desc: tk('編輯排程工作') },
  // SSH 與傳輸
  { cat: tk('SSH 與傳輸'), cmd: 'ssh-keygen -t ed25519 -C "<email>"', desc: tk('產生 SSH 金鑰') },
  { cat: tk('SSH 與傳輸'), cmd: tk('rsync -avzP <來源>/ <使用者>@<主機>:<目的地>/'), desc: tk('同步資料夾到另一台主機（可續傳）') },
  { cat: tk('SSH 與傳輸'), cmd: tk('scp <檔案> <使用者>@<主機>:<路徑>'), desc: tk('複製檔案到遠端') },
  // tmux
  { cat: 'tmux', cmd: tk('tmux new -s <名稱>'), desc: tk('建立具名的 tmux 工作階段') },
  { cat: 'tmux', cmd: 'tmux ls', desc: tk('列出 tmux 工作階段') },
  { cat: 'tmux', cmd: tk('tmux attach -t <名稱>'), desc: tk('接回 tmux 工作階段（離開用 Ctrl+B 再按 D）') },
  // Git
  { cat: 'Git', cmd: 'git status -sb', desc: tk('簡要查看目前分支與變更') },
  { cat: 'Git', cmd: 'git log --oneline --graph -20', desc: tk('以圖形查看最近 20 筆提交') },
  { cat: 'Git', cmd: 'git diff --stat', desc: tk('查看變更了哪些檔案') },
  { cat: 'Git', cmd: tk('git switch -c <新分支>'), desc: tk('建立並切換到新分支') },
  { cat: 'Git', cmd: 'git stash && git pull --rebase && git stash pop', desc: tk('暫存變更、同步遠端後再套回') }
]

export const PYTHON_CHEATS: CheatEntry[] = [
  // 環境
  { cat: tk('虛擬環境'), cmd: 'python3 -m venv .venv && source .venv/bin/activate', desc: tk('建立並啟用虛擬環境'), tags: 'venv' },
  { cat: tk('虛擬環境'), cmd: 'deactivate', desc: tk('離開虛擬環境') },
  { cat: tk('虛擬環境'), cmd: 'which python && python -V', desc: tk('確認目前使用的 Python 路徑與版本') },
  { cat: tk('虛擬環境'), cmd: tk('conda create -n <名稱> python=3.12 -y && conda activate <名稱>'), desc: tk('建立並啟用 conda 環境'), tags: 'conda anaconda' },
  { cat: tk('虛擬環境'), cmd: 'conda env list', desc: tk('列出 conda 環境') },
  { cat: tk('虛擬環境'), cmd: 'uv venv && source .venv/bin/activate', desc: tk('用 uv 快速建立虛擬環境'), tags: 'uv' },
  // 套件
  { cat: tk('套件'), cmd: 'pip install -r requirements.txt', desc: tk('依 requirements.txt 安裝套件'), tags: 'pip' },
  { cat: tk('套件'), cmd: tk('pip install <套件>==<版本>'), desc: tk('安裝指定版本') },
  { cat: tk('套件'), cmd: 'pip list --outdated', desc: tk('列出可更新的套件') },
  { cat: tk('套件'), cmd: 'pip freeze > requirements.txt', desc: tk('輸出目前環境的套件清單') },
  { cat: tk('套件'), cmd: tk('pip show <套件>'), desc: tk('查看套件版本與安裝位置') },
  { cat: tk('套件'), cmd: 'uv pip install -r requirements.txt', desc: tk('用 uv 快速安裝套件'), tags: 'uv' },
  // 執行與除錯
  { cat: tk('執行與除錯'), cmd: tk('python3 <程式.py>'), desc: tk('執行 Python 程式') },
  { cat: tk('執行與除錯'), cmd: tk('python3 -m pdb <程式.py>'), desc: tk('以除錯器執行（n 下一行、c 繼續、p 變數 印出）'), tags: 'debug' },
  { cat: tk('執行與除錯'), cmd: tk('python3 -X importtime -c "import <模組>"'), desc: tk('分析 import 花費的時間') },
  { cat: tk('執行與除錯'), cmd: tk('python3 -m cProfile -s cumtime <程式.py> | head -30'), desc: tk('效能分析，依累計時間排序'), tags: 'profile' },
  { cat: tk('執行與除錯'), cmd: 'python3 -m pytest -q', desc: tk('執行測試（需安裝 pytest）'), tags: 'test' },
  { cat: tk('執行與除錯'), cmd: tk('nohup python3 <程式.py> > run.log 2>&1 &'), desc: tk('在背景執行長時間的程式') },
  { cat: tk('執行與除錯'), cmd: tk('CUDA_VISIBLE_DEVICES=0 python3 <程式.py>'), desc: tk('指定使用第 0 張 GPU'), tags: 'gpu cuda pytorch' },
  { cat: tk('執行與除錯'), cmd: 'python3 -c "import torch; print(torch.__version__, torch.cuda.is_available())"', desc: tk('檢查 PyTorch 版本與 GPU 是否可用'), tags: 'pytorch gpu' },
  // 一行指令
  { cat: tk('常用一行指令'), cmd: 'python3 -m http.server 8000', desc: tk('在目前目錄啟動簡易 HTTP 伺服器（可配合連接埠轉送）') },
  { cat: tk('常用一行指令'), cmd: tk('python3 -m json.tool <檔案.json>'), desc: tk('格式化並檢查 JSON') },
  { cat: tk('常用一行指令'), cmd: tk('python3 -m timeit "<運算式>"'), desc: tk('測量一段程式碼的執行時間') },
  { cat: tk('常用一行指令'), cmd: 'python3 -c "import sys; print(sys.version); print(sys.executable)"', desc: tk('顯示 Python 版本與執行檔路徑') },
  { cat: tk('常用一行指令'), cmd: tk('python3 -c "import pandas as pd; df = pd.read_csv(\'<檔案.csv>\'); print(df.describe())"'), desc: tk('快速查看 CSV 的統計摘要（需安裝 pandas）'), tags: 'csv pandas' },
  { cat: tk('常用一行指令'), cmd: 'python3 -m pip install --upgrade pip', desc: tk('更新 pip') },
  // Jupyter
  { cat: 'Jupyter', cmd: 'jupyter lab --no-browser --port 8888', desc: tk('在遠端啟動 JupyterLab，再用「工具」面板把 8888 埠轉送到本機'), tags: 'notebook' },
  { cat: 'Jupyter', cmd: 'jupyter server list', desc: tk('列出執行中的 Jupyter 及其 token') },
  { cat: 'Jupyter', cmd: tk('python3 -m ipykernel install --user --name <環境名稱>'), desc: tk('把目前的虛擬環境加入 Jupyter 核心') }
]

export function cheatsFor(lang: CmdLang): CheatEntry[] {
  return lang === 'python' ? PYTHON_CHEATS : LINUX_CHEATS
}

export const SUGGEST_EXAMPLES: Record<CmdLang, string[]> = {
  linux: [
    tk('找出 /var/log 中超過 100MB 的檔案'),
    tk('查看哪個程式占用 8080 連接埠'),
    tk('把 project 資料夾壓縮成 tar.gz，排除 node_modules'),
    tk('把目前目錄所有 .jpeg 改名為 .jpg'),
    tk('每天凌晨 3 點自動備份 /srv/data')
  ],
  python: [
    tk('建立虛擬環境並安裝 requirements.txt'),
    tk('讀取 data.csv 並計算每個欄位的平均值'),
    tk('批次把資料夾裡的圖片縮成 50% 大小'),
    tk('檢查 PyTorch 是否能使用 GPU'),
    tk('用 requests 下載檔案並顯示進度')
  ]
}
