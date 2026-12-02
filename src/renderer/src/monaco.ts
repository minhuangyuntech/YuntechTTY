import * as monaco from 'monaco-editor'
import EditorWorker from 'monaco-editor/editor/editor.worker?worker'
import JsonWorker from 'monaco-editor/language/json/json.worker?worker'
import CssWorker from 'monaco-editor/language/css/css.worker?worker'
import HtmlWorker from 'monaco-editor/language/html/html.worker?worker'
import TsWorker from 'monaco-editor/language/typescript/ts.worker?worker'

;(self as unknown as { MonacoEnvironment: monaco.Environment }).MonacoEnvironment = {
  getWorker(_id: string, label: string): Worker {
    if (label === 'json') return new JsonWorker()
    if (label === 'css' || label === 'scss' || label === 'less') return new CssWorker()
    if (label === 'html' || label === 'handlebars' || label === 'razor') return new HtmlWorker()
    if (label === 'typescript' || label === 'javascript') return new TsWorker()
    return new EditorWorker()
  }
}

monaco.editor.defineTheme('yt-dark', {
  base: 'vs-dark',
  inherit: true,
  rules: [],
  colors: {
    'editor.background': '#14161b',
    'editorGutter.background': '#14161b',
    'editor.lineHighlightBackground': '#1d2128',
    'editorLineNumber.foreground': '#4b5361',
    'editorCursor.foreground': '#2dd4bf',
    'editor.selectionBackground': '#2dd4bf33'
  }
})
monaco.editor.defineTheme('yt-light', {
  base: 'vs',
  inherit: true,
  rules: [],
  colors: { 'editor.background': '#fbfbfc', 'editorCursor.foreground': '#0d9488' }
})

const EXTRA: Record<string, string> = {
  '.service': 'ini',
  '.timer': 'ini',
  '.socket': 'ini',
  '.conf': 'ini',
  '.cnf': 'ini',
  '.env': 'shell',
  '.bashrc': 'shell',
  '.zshrc': 'shell',
  '.profile': 'shell',
  '.bash_profile': 'shell',
  '.vimrc': 'plaintext',
  '.vue': 'html',
  '.svelte': 'html',
  '.jsonl': 'json',
  '.toml': 'ini'
}

export function languageFor(filename: string): string {
  const lower = filename.toLowerCase()
  const langs = monaco.languages.getLanguages()
  for (const l of langs) if (l.filenames?.some((f) => f.toLowerCase() === lower)) return l.id
  if (lower === 'makefile' || lower === 'gnumakefile') return 'makefile'
  if (lower.startsWith('dockerfile')) return 'dockerfile'
  const dot = lower.lastIndexOf('.')
  const ext = dot >= 0 ? lower.slice(dot) : ''
  if (EXTRA[ext]) return EXTRA[ext]
  if (EXTRA[lower]) return EXTRA[lower]
  for (const l of langs) if (ext && l.extensions?.includes(ext)) return l.id
  return 'plaintext'
}

export const LANGUAGES = (): { id: string; name: string }[] =>
  monaco.languages
    .getLanguages()
    .map((l) => ({ id: l.id, name: l.aliases?.[0] ?? l.id }))
    .sort((a, b) => a.name.localeCompare(b.name))

export { monaco }
