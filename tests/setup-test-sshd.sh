#!/usr/bin/env bash
# 在 Linux（Ubuntu/Debian）上建立整合測試／E2E 用的本機 sshd 環境。需要 sudo。
#   - 測試帳號 ytuser / ytpass123（屬於 sudo 群組，sudo 需要密碼）
#   - sshd：127.0.0.1:2222（密碼＋金鑰）與 127.0.0.1:2223（僅 keyboard-interactive）
#   - 假的 claude（~/.local/bin）與 codex（只在互動 shell 的 PATH 中），用來測試代理偵測
#   - 加密私鑰 tests/.keys/id_ed25519（密碼片語 keypass）
#   - 遠端 127.0.0.1:18080 的 HTTP 伺服器，用來測試連接埠轉送
#   - X11：2222 允許 X11 轉送、2223 不允許；安裝 xauth 與 xeyes、xdpyinfo 等測試程式
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
KEYDIR="$HERE/.keys"

command -v sshd >/dev/null 2>&1 || [ -x /usr/sbin/sshd ] || { sudo apt-get update -qq && sudo apt-get install -y -qq openssh-server tmux; }
command -v tmux >/dev/null 2>&1 || sudo apt-get install -y -qq tmux
if ! command -v xauth >/dev/null 2>&1 || ! command -v xeyes >/dev/null 2>&1 || ! command -v xdpyinfo >/dev/null 2>&1 || ! command -v Xvfb >/dev/null 2>&1; then
  sudo apt-get install -y -qq xauth x11-apps x11-utils xvfb || { sudo apt-get update -qq && sudo apt-get install -y -qq xauth x11-apps x11-utils xvfb; }
fi

id ytuser >/dev/null 2>&1 || sudo useradd -m -s /bin/bash -G sudo ytuser
echo 'ytuser:ytpass123' | sudo chpasswd

sudo mkdir -p /run/sshd /etc/ssh/yt
[ -f /etc/ssh/yt/host_ed25519 ] || sudo ssh-keygen -q -t ed25519 -N '' -f /etc/ssh/yt/host_ed25519
sudo tee /etc/ssh/yt/sshd_config >/dev/null <<'CFG'
Port 2222
ListenAddress 127.0.0.1
HostKey /etc/ssh/yt/host_ed25519
PasswordAuthentication yes
KbdInteractiveAuthentication no
PubkeyAuthentication yes
UsePAM yes
Subsystem sftp internal-sftp
PidFile /run/sshd-yt.pid
AllowTcpForwarding yes
MaxSessions 20
X11Forwarding yes
X11UseLocalhost yes
CFG
sudo sed -e 's/^Port 2222/Port 2223/' -e 's/^PasswordAuthentication yes/PasswordAuthentication no/' \
  -e 's/^KbdInteractiveAuthentication no/KbdInteractiveAuthentication yes/' -e 's#/run/sshd-yt.pid#/run/sshd-yt2.pid#' \
  -e 's/^X11Forwarding yes/X11Forwarding no/' \
  /etc/ssh/yt/sshd_config | sudo tee /etc/ssh/yt/sshd_kbd_config >/dev/null
for cfg in sshd_config sshd_kbd_config; do
  pidf=$(grep PidFile /etc/ssh/yt/$cfg | awk '{print $2}')
  [ -f "$pidf" ] && sudo kill "$(cat "$pidf")" 2>/dev/null || true
  sudo /usr/sbin/sshd -f /etc/ssh/yt/$cfg
done

sudo -u ytuser bash -c '
set -e
mkdir -p ~/.local/bin ~/fakenvm/bin ~/proj/demo ~/.ssh
chmod 700 ~/.ssh
printf "#!/bin/sh\necho fake codex\n" > ~/fakenvm/bin/codex
chmod +x ~/fakenvm/bin/codex
grep -q fakenvm ~/.bashrc || echo "export PATH=\"\$HOME/fakenvm/bin:\$PATH\"" >> ~/.bashrc
grep -q "local/bin" ~/.profile || echo "PATH=\"\$HOME/.local/bin:\$PATH\"" >> ~/.profile
'

# 假的 Claude Code：-p 模式把 stdin 加上前綴輸出；互動模式則進入 bash
sudo -u ytuser tee /home/ytuser/.local/bin/claude >/dev/null <<'FAKE'
#!/bin/sh
if [ "$1" = "-p" ]; then input=$(cat); printf 'FAKE-CLAUDE-P:%s\n' "$input"; exit 0; fi
echo "fake claude $*"; exec bash
FAKE
sudo chmod 755 /home/ytuser/.local/bin/claude

mkdir -p "$KEYDIR"
[ -f "$KEYDIR/id_ed25519" ] || ssh-keygen -q -t ed25519 -N 'keypass' -f "$KEYDIR/id_ed25519"
sudo bash -c "grep -qF '$(cat "$KEYDIR/id_ed25519.pub")' /home/ytuser/.ssh/authorized_keys 2>/dev/null || cat '$KEYDIR/id_ed25519.pub' >> /home/ytuser/.ssh/authorized_keys"
sudo chown ytuser:ytuser /home/ytuser/.ssh/authorized_keys && sudo chmod 600 /home/ytuser/.ssh/authorized_keys

sudo bash -c 'echo "root secret" > /root/secret.txt; chmod 600 /root/secret.txt; printf "key=value\n" > /etc/yt-test.conf; chmod 644 /etc/yt-test.conf'
if ! curl -s -o /dev/null --noproxy '*' http://127.0.0.1:18080/; then
  # 用 exec 並導開所有輸出，背景程式才不會占住呼叫端的管線
  (cd /tmp && exec nohup python3 -m http.server 18080 --bind 127.0.0.1 </dev/null >/tmp/yt-http.log 2>&1) >/dev/null 2>&1 &
  sleep 1
fi

echo "測試環境就緒。執行："
echo "  YT_TEST_SSH=1 YT_TEST_KBD_PORT=2223 YT_TEST_KEY=$KEYDIR/id_ed25519 npm test"
echo "  npm run build && xvfb-run -a npm run test:e2e"
