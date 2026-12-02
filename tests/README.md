# 測試

| 指令 | 說明 |
| --- | --- |
| `npm run typecheck` | 主程序、preload、介面的 TypeScript 型別檢查 |
| `npm test` | 單元測試；設定 `YT_TEST_SSH=1` 時另外執行對真實 sshd 的整合測試 |
| `npm run test:e2e` | 以 Playwright 啟動 Electron 跑完整 UI 流程並截圖（需先 `npm run build`） |

## 建立測試用 sshd（Ubuntu／Debian，需要 sudo）

```bash
bash tests/setup-test-sshd.sh
YT_TEST_SSH=1 YT_TEST_KBD_PORT=2223 npm test
npm run build && xvfb-run -a npm run test:e2e
```

腳本會建立 `ytuser`（密碼 `ytpass123`，sudo 需要密碼）、127.0.0.1:2222 與 2223（僅 keyboard-interactive）兩個 sshd、假的 `claude`／`codex` 指令，以及加密私鑰 `tests/.keys/id_ed25519`（密碼片語 `keypass`）。**請只在測試用的機器或容器中執行。**

E2E 可透過環境變數 `YT_E2E_EXE=<打包後的執行檔>` 直接測試發行版本；截圖輸出到 `test-results/`（可用 `YT_SHOTS` 改變位置）。
