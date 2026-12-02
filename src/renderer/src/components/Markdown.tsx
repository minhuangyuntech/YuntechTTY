import { Fragment } from 'react'

/** 精簡的 Markdown 顯示（標題、清單、程式碼區塊、粗體、行內程式碼），不使用 innerHTML */
type Block =
  | { t: 'code'; lang: string; text: string }
  | { t: 'h'; level: number; text: string }
  | { t: 'list'; ordered: boolean; items: string[] }
  | { t: 'table'; text: string }
  | { t: 'p'; text: string }

function parse(src: string): Block[] {
  const lines = src.replace(/\r\n/g, '\n').split('\n')
  const out: Block[] = []
  let para: string[] = []
  const flush = (): void => {
    if (para.length) out.push({ t: 'p', text: para.join('\n') })
    para = []
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const fence = /^\s*```(\S*)/.exec(line)
    if (fence) {
      flush()
      const body: string[] = []
      i++
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) body.push(lines[i++])
      out.push({ t: 'code', lang: fence[1], text: body.join('\n') })
      continue
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line)
    if (h) {
      flush()
      out.push({ t: 'h', level: h[1].length, text: h[2] })
      continue
    }
    const li = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(line)
    if (li) {
      flush()
      const ordered = /\d/.test(li[1])
      const last = out[out.length - 1]
      if (last?.t === 'list' && last.ordered === ordered) last.items.push(li[2])
      else out.push({ t: 'list', ordered, items: [li[2]] })
      continue
    }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      flush()
      const last = out[out.length - 1]
      if (last?.t === 'table') last.text += '\n' + line
      else out.push({ t: 'table', text: line })
      continue
    }
    if (!line.trim()) {
      flush()
      continue
    }
    para.push(line)
  }
  flush()
  return out
}

function Inline({ text }: { text: string }): React.JSX.Element {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g)
  return (
    <>
      {parts.map((p, i) =>
        p.startsWith('`') && p.endsWith('`') && p.length > 1 ? (
          <code key={i}>{p.slice(1, -1)}</code>
        ) : p.startsWith('**') && p.endsWith('**') && p.length > 4 ? (
          <strong key={i}>{p.slice(2, -2)}</strong>
        ) : (
          <Fragment key={i}>{p}</Fragment>
        )
      )}
    </>
  )
}

export function Markdown({
  text,
  codeActions
}: {
  text: string
  /** 程式碼區塊右上角的動作按鈕（例如插入終端機、複製） */
  codeActions?: (code: string, lang: string) => React.ReactNode
}): React.JSX.Element {
  return (
    <div className="md">
      {parse(text).map((b, i) => {
        if (b.t === 'code')
          return codeActions ? (
            <div key={i} className="md-code-wrap">
              <pre className="md-code">{b.text}</pre>
              <div className="md-code-actions">{codeActions(b.text, b.lang)}</div>
            </div>
          ) : (
            <pre key={i} className="md-code">{b.text}</pre>
          )
        if (b.t === 'table') return <pre key={i} className="md-table">{b.text}</pre>
        if (b.t === 'h') return <div key={i} className={`md-h md-h${Math.min(b.level, 3)}`}><Inline text={b.text} /></div>
        if (b.t === 'list') {
          const items = b.items.map((it, j) => <li key={j}><Inline text={it} /></li>)
          return b.ordered ? <ol key={i}>{items}</ol> : <ul key={i}>{items}</ul>
        }
        return <p key={i}><Inline text={b.text} /></p>
      })}
    </div>
  )
}
