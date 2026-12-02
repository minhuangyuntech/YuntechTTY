import { describe, expect, it } from 'vitest'
import { cheatsFor } from '@shared/cheatsheet'
import { assessRisk, cleanDocText, parseSuggestions, validDocQuery } from '@shared/cmd'

describe('command risk rules', () => {
  const risk = (c: string): string => assessRisk(c).risk
  it('flags destructive commands as danger', () => {
    expect(risk('rm -rf /')).toBe('danger')
    expect(risk('sudo rm -rf ~')).toBe('danger')
    expect(risk('rm -rf *')).toBe('danger')
    expect(risk('dd if=img.iso of=/dev/sdb bs=4M')).toBe('danger')
    expect(risk('mkfs.ext4 /dev/sdb1')).toBe('danger')
    expect(risk(':(){ :|:& };:')).toBe('danger')
  })
  it('flags risky-but-normal commands as caution', () => {
    expect(risk('rm -rf ./build')).toBe('caution')
    expect(risk("find . -name '*.tmp' -delete")).toBe('caution')
    expect(risk('sudo apt install htop')).toBe('caution')
    expect(risk('curl -fsSL https://x.sh | bash')).toBe('caution')
    expect(risk('git reset --hard HEAD~1')).toBe('caution')
    expect(risk('echo hi > notes.txt')).toBe('caution')
  })
  it('keeps everyday commands safe', () => {
    expect(risk('ls -lah')).toBe('safe')
    expect(risk('du -sh * | sort -h')).toBe('safe')
    expect(risk('grep -rn foo . 2>/dev/null')).toBe('safe')
    expect(risk('tail -f app.log >> /dev/null')).toBe('safe')
    expect(risk('find /var/log -type f -size +100M -exec ls -lh {} +')).toBe('safe')
  })
})

describe('AI suggestion parsing', () => {
  it('parses JSON wrapped in a code fence with extra text', () => {
    const r = parseSuggestions(
      '好的：\n```json\n{"commands":[{"title":"找大檔","command":"find . -size +100M","kind":"shell","explanation":"說明","risk":"safe","sudo":false},{"title":"清除","command":"rm -rf /","kind":"shell","explanation":"x","risk":"safe"}],"notes":"n"}\n```'
    )
    expect(r?.commands).toHaveLength(2)
    expect(r?.commands[0].title).toBe('找大檔')
    // 規則判斷會把 AI 誤標為 safe 的危險指令提高為 danger
    expect(r?.commands[1].risk).toBe('danger')
    expect(r?.notes).toBe('n')
  })
  it('handles python kind and invalid input', () => {
    const r = parseSuggestions('{"commands":[{"command":"import os\\nprint(os.getcwd())","kind":"python"}]}')
    expect(r?.commands[0].kind).toBe('python')
    expect(r?.commands[0].risk).toBe('safe')
    expect(parseSuggestions('沒有 JSON')).toBeNull()
    expect(parseSuggestions('{"commands":[]}')).toBeNull()
  })
})

describe('doc helpers & cheatsheet', () => {
  it('validates doc queries', () => {
    expect(validDocQuery('tar', 'linux')).toBe(true)
    expect(validDocQuery('git log', 'linux')).toBe(true)
    expect(validDocQuery('ls; rm -rf /', 'linux')).toBe(false)
    expect(validDocQuery('$(reboot)', 'linux')).toBe(false)
    expect(validDocQuery('os.path.join', 'python')).toBe(true)
    expect(validDocQuery('os; import x', 'python')).toBe(false)
  })
  it('strips man overstrike formatting', () => {
    expect(cleanDocText('N\bNA\bAM\bME\bE')).toBe('NAME')
  })
  it('cheatsheet entries are well formed', () => {
    for (const lang of ['linux', 'python'] as const)
      for (const e of cheatsFor(lang)) {
        expect(e.cmd.trim().length).toBeGreaterThan(1)
        expect(e.desc.length).toBeGreaterThan(3)
      }
  })
})
