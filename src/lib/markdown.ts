import { Marked } from 'marked'
import DOMPurify from 'dompurify'
import hljs from 'highlight.js/lib/common'

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

export function highlight(code: string, lang?: string): string {
  const language = lang && hljs.getLanguage(lang) ? lang : undefined
  try {
    return language ? hljs.highlight(code, { language }).value : escapeHtml(code)
  } catch {
    return escapeHtml(code)
  }
}

const marked = new Marked({
  gfm: true,
  breaks: false,
  renderer: {
    code({ text, lang }) {
      const l = (lang ?? '').trim().split(/\s+/)[0]
      return (
        `<div class="code-block"><div class="code-head"><span>${escapeHtml(l || 'code')}</span>` +
        `<button type="button" class="code-copy">copy</button></div>` +
        `<pre><code class="hljs">${highlight(text, l)}</code></pre></div>`
      )
    },
  },
})

// Links open in the system browser (main process handles window.open).
DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') {
    node.setAttribute('target', '_blank')
    node.setAttribute('rel', 'noreferrer')
  }
})

export function renderMarkdown(text: string): string {
  const html = marked.parse(text, { async: false }) as string
  return DOMPurify.sanitize(html, { ADD_ATTR: ['target'] })
}
