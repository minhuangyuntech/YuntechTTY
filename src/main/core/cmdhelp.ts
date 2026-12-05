import { cleanDocText, validDocQuery, type CmdLang } from '@shared/cmd'
import { shq } from '@shared/shell'
import type { CommandDoc } from '@shared/types'
import type { SshConnection } from './connection'
import { YtError } from './errors'
import { interactivePath } from './remote-env'
import { t } from '@shared/i18n'

const MAX_DOC = 400_000

async function withPath(conn: SshConnection): Promise<string> {
  const p = await interactivePath(conn)
  return `${p ? `PATH=${shq(p)}:"$PATH"; ` : ''}export PATH; `
}

/**
 * 在遠端查詢指令或 Python 模組的說明文件，與該主機實際安裝的版本一致。
 * Linux：man page → --help → shell 內建指令說明；Python：pydoc。
 */
export async function commandHelp(conn: SshConnection, query: string, lang: CmdLang): Promise<CommandDoc> {
  const q = query.trim()
  if (!validDocQuery(q, lang))
    throw new YtError('INVALID', lang === 'python' ? t('請輸入模組或函式名稱，例如 json、os.path、subprocess.run') : t('請輸入指令名稱，例如 tar、find、git log'))
  const env = await withPath(conn)
  if (lang === 'python') {
    const r = await conn.exec(
      `${env}PY=$(command -v python3 || command -v python); [ -z "$PY" ] && { echo "__YT_NOPY__"; exit 0; }; PAGER=cat "$PY" -m pydoc ${shq(q)} 2>&1 | head -c ${MAX_DOC}`,
      { timeoutMs: 30000, maxBytes: MAX_DOC + 1024 }
    )
    const text = cleanDocText(r.stdout.toString('utf8'))
    if (text.startsWith('__YT_NOPY__')) throw new YtError('ENOENT', t('遠端找不到 python3'))
    if (/^No Python documentation found/m.test(text)) throw new YtError('ENOENT', t('找不到「{q}」的 Python 文件，請確認名稱（例如 os.path、json.dumps）', { q }))
    return { query: q, source: 'pydoc', text: text.trim() }
  }
  const [name, sub] = q.split(' ')
  const page = sub ? `${name}-${sub}` : name
  // man 有時只是精簡版系統的提示（This system has been minimized），要視為沒有 man page
  const script = [
    env,
    `out=$(MANPAGER=cat MANWIDTH=100 man ${shq(page)} 2>/dev/null | head -c ${MAX_DOC})`,
    `case "$out" in *"has been minimized"*|"") out="";; *) printf '__YT_SRC__man\\n%s' "$out"; exit 0;; esac`,
    `T=; command -v timeout >/dev/null 2>&1 && T='timeout 8'`,
    `if command -v ${shq(name)} >/dev/null 2>&1 && [ "$(type ${shq(name)} 2>/dev/null | grep -c builtin)" = 0 ]; then`,
    // 子指令（git log、docker run…）多半用 -h 顯示用法；--help 常會改開 man
    `  out=$(PAGER=cat GIT_PAGER=cat $T ${shq(name)} ${sub ? shq(sub) + ' -h' : '--help'} </dev/null 2>&1 | head -c ${MAX_DOC})`,
    `  [ -n "$out" ] && { printf '__YT_SRC__help\\n%s' "$out"; exit 0; }`,
    `fi`,
    `out=$(bash -c ${shq(`help ${name}`)} 2>/dev/null)`,
    `[ -n "$out" ] && { printf '__YT_SRC__builtin\\n%s' "$out"; exit 0; }`,
    `echo "__YT_NONE__"`
  ].join('\n')
  const r = await conn.exec(`sh -c ${shq(script)}`, { timeoutMs: 30000, maxBytes: MAX_DOC + 1024 })
  const out = r.stdout.toString('utf8')
  const m = /^__YT_SRC__(\w+)\n/.exec(out)
  if (!m) throw new YtError('ENOENT', t('遠端找不到「{q}」的說明文件（沒有 man page，也不支援 --help）', { q }))
  return { query: q, source: m[1] as CommandDoc['source'], text: cleanDocText(out.slice(m[0].length)).trim() }
}

/** 收集遠端環境資訊，讓 AI 依實際環境給建議 */
export async function commandContext(conn: SshConnection): Promise<string> {
  const env = await withPath(conn)
  const script = `${env}
. /etc/os-release 2>/dev/null
echo "作業系統：\${PRETTY_NAME:-$(uname -s)}（核心 $(uname -r)，$(uname -m)）"
echo "Shell：\${SHELL:-未知}"
echo "使用者：$(id -un)（uid $(id -u)）"
PY=$(command -v python3 || command -v python)
[ -n "$PY" ] && echo "Python：$("$PY" -V 2>&1)（$PY）" || echo "Python：未安裝"
t=""
for c in pip3 pip conda mamba uv poetry docker podman systemctl apt dnf yum pacman zypper apk git node npm nvidia-smi tmux rsync jq; do command -v "$c" >/dev/null 2>&1 && t="$t $c"; done
echo "可用工具：$t"
[ -n "\${VIRTUAL_ENV:-}" ] && echo "虛擬環境：$VIRTUAL_ENV"
[ -n "\${CONDA_DEFAULT_ENV:-}" ] && echo "conda 環境：$CONDA_DEFAULT_ENV"
true`
  const r = await conn.execText(`sh -c ${shq(script)}`, 15000)
  return r.stdout.trim()
}
