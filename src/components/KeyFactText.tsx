import type { CSSProperties, ReactNode } from 'react'
import type { JSONContent } from '@tiptap/core'
import { isDark } from '../lib/color'
import { safeColor, safeFont, safeLength } from '../editor/keyFacts'

const TAGS: Record<string, string> = {
  bold: 'strong',
  italic: 'em',
  underline: 'u',
  strike: 's',
  code: 'code',
  subscript: 'sub',
  superscript: 'sup',
}

/**
 * A run of a key fact's text with the formatting it keeps. `sized` is for a fact laid out like the
 * note (KeyFactPage), which keeps font sizes and the note's highlight ink.
 */
export function TextRun({ node, sized = false }: { node: JSONContent; sized?: boolean }) {
  let out: ReactNode = node.text
  for (const mark of node.marks ?? []) {
    const Tag = TAGS[mark.type] as 'strong' | undefined
    if (Tag) out = <Tag>{out}</Tag>
    else if (mark.type === 'highlight') {
      const color = safeColor(mark.attrs?.color)
      if (color) {
        const ink = isDark(color) ? '#ffffff' : '#1d1d1b'
        // In the note's layout the highlight takes the note's colour rule, which reads its ink from --mark-ink.
        const style: CSSProperties = sized ? ({ backgroundColor: color, color: ink, '--mark-ink': ink } as CSSProperties) : { backgroundColor: color, color: ink }
        out = (
          <mark className="kf-mark" style={style}>
            {out}
          </mark>
        )
      }
    } else if (mark.type === 'textStyle') {
      const color = safeColor(mark.attrs?.color)
      const fontFamily = safeFont(mark.attrs?.fontFamily)
      const fontSize = sized ? safeLength(mark.attrs?.fontSize) : null
      if (color || fontFamily || fontSize) {
        out = (
          <span className="kf-colour" style={{ color: color ?? undefined, fontFamily: fontFamily ?? undefined, fontSize: fontSize ?? undefined }}>
            {out}
          </span>
        )
      }
    } else if (mark.type === 'link') {
      // Not an anchor: the whole fact is a button.
      out = <span className="kf-link">{out}</span>
    }
  }
  return <>{out}</>
}
