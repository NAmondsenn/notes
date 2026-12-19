import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react'
import { getSchema, type JSONContent } from '@tiptap/core'
import { Node as PMNode, type Schema } from '@tiptap/pm/model'
import { Bookmark, ChevronRight, PanelLeft, Printer } from 'lucide-react'
import { ASSET_PREFIX } from '../lib/assets'
import { store } from '../lib/db'
import { folderPath, subtreeIds } from '../lib/folders'
import type { Library } from '../lib/library'
import type { NoteMeta, Notebook } from '../lib/types'
import { extensions } from '../editor/extensions'
import { isDark } from '../lib/color'
import { readKeyFacts, safeColor, safeFont, type KeyFactItem } from '../editor/keyFacts'
import { DemoTopButton } from './DemoSignIn'

let schema: Schema | null = null

/** A stored note's key facts. A freshly imported note is still HTML and can't have any yet. */
function factsOf(content: JSONContent | string | undefined): KeyFactItem[] {
  if (!content || typeof content === 'string') return []
  schema ??= getSchema(extensions)
  return readKeyFacts(PMNode.fromJSON(schema, content))
}

interface NoteFacts {
  note: NoteMeta
  /** The subfolder it is in, when it isn't straight in the subject. */
  folder: string | null
  facts: KeyFactItem[]
}

/** Every key fact in a subject, its subfolders included, note by note in the order they were written. */
export function KeyFactsView({
  folder,
  lib,
  onToggleSidebar,
  onOpenFact,
  tidalSlot,
}: {
  folder: Notebook
  lib: Library
  onToggleSidebar: () => void
  /** Takes the place in the top bar for Tidal's button. */
  tidalSlot?: (el: HTMLElement | null) => void
  /** Opens a note at one of its facts, by its place in the note. */
  onOpenFact: (noteId: string, index: number) => void
}) {
  const notes = useMemo(() => {
    const ids = new Set(subtreeIds(lib.notebooks, folder.id))
    return lib.notes.filter((n) => n.trashedAt == null && ids.has(n.notebookId)).sort((a, b) => a.createdAt - b.createdAt)
  }, [lib.notebooks, lib.notes, folder.id])
  // Read again whenever one of these notes is saved, here or on another device.
  const stamp = notes.map((n) => `${n.id}:${n.updatedAt}`).join(',')

  const [groups, setGroups] = useState<NoteFacts[] | null>(null)
  const [failed, setFailed] = useState(0)

  useEffect(() => {
    let alive = true
    void (async () => {
      const found: NoteFacts[] = []
      let bad = 0
      for (const note of notes) {
        try {
          const facts = factsOf((await store.getDoc(note.id))?.content)
          if (!facts.length) continue
          const path = folderPath(lib.notebooks, note.notebookId).slice(1)
          found.push({ note, folder: path.length ? path.map((nb) => nb.name).join(' / ') : null, facts })
        } catch (err) {
          console.error(err)
          bad++
        }
      }
      if (!alive) return
      setGroups(found)
      setFailed(bad)
    })()
    return () => {
      alive = false
    }
    // `stamp` stands for the notes and their versions.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stamp, folder.id])

  const total = groups?.reduce((sum, g) => sum + g.facts.length, 0) ?? 0

  return (
    <div className="main">
      <header className="topbar">
        <button type="button" className="icon-btn" aria-label="Show or hide sidebar" onClick={onToggleSidebar}>
          <PanelLeft size={18} />
        </button>
        <div className="crumbs">
          <span className="dot" style={{ background: folder.color }} />
          <span className="crumb-nb">{folder.name}</span>
          <ChevronRight size={14} className="crumb-sep" />
          <span className="crumb-title">Key facts</span>
        </div>
        <DemoTopButton />
        <div className="topbar-tidal" ref={tidalSlot} />
        <span className="status">
          {groups && (
            <span className="status-words">
              {total} {total === 1 ? 'fact' : 'facts'}
            </span>
          )}
        </span>
        <button type="button" className="icon-btn" aria-label="Print or save as PDF" title="Print or save as PDF" onClick={() => window.print()}>
          <Printer size={18} />
        </button>
      </header>
      <div className="workspace">
        <div className="canvas">
          <article className="kf-sheet">
            <h1 className="kf-title">{folder.name} key facts</h1>
            {groups == null ? null : groups.length === 0 ? (
              <div className="kf-empty">
                <Bookmark size={22} />
                <p>
                  Nothing marked yet. In any note in {folder.name}, select a key term, a fact or a picture and press{' '}
                  <strong>Key fact</strong> on the toolbar ({SHORTCUT}). It shows up here, with a dot beside it in the note.
                </p>
              </div>
            ) : (
              groups.map((group) => (
                <section key={group.note.id} className="kf-note">
                  <h2>
                    <button type="button" className="kf-note-title" onClick={() => onOpenFact(group.note.id, -1)}>
                      {group.note.title.trim() || 'Untitled'}
                    </button>
                    <span className="kf-note-meta">
                      {group.folder && <>{group.folder} · </>}
                      {new Date(group.note.createdAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}
                    </span>
                  </h2>
                  <ul className="kf-list">
                    {group.facts.map((fact, index) => (
                      <Fragment key={index}>
                        {fact.heading && fact.heading !== group.facts[index - 1]?.heading && (
                          <li className="kf-heading">{fact.heading}</li>
                        )}
                        <li className={fact.content[0]?.type === 'bulletList' || fact.content[0]?.type === 'orderedList' ? 'kf-item starts-list' : 'kf-item'}>
                          <KeyFactsBlock fact={fact} onOpen={() => onOpenFact(group.note.id, index)} />
                        </li>
                      </Fragment>
                    ))}
                  </ul>
                </section>
              ))
            )}
            {failed > 0 && (
              <p className="kf-failed">
                {failed} {failed === 1 ? 'note' : 'notes'} could not be read. Reloading usually fixes it.
              </p>
            )}
          </article>
        </div>
      </div>
    </div>
  )
}

const SHORTCUT = /Mac|iPhone|iPad/.test(navigator.platform) ? '⇧⌘K' : 'Ctrl+Shift+K'

const TAGS: Record<string, string> = {
  bold: 'strong',
  italic: 'em',
  underline: 'u',
  strike: 's',
  code: 'code',
  subscript: 'sub',
  superscript: 'sup',
}

/** One fact, shown the way it looks in the note: its lines, bullets and pictures in their places. */
export function KeyFactsBlock({ fact, onOpen }: { fact: KeyFactItem; onOpen: () => void }) {
  return (
    <button type="button" className="kf-fact" title="Show in the note" onClick={onOpen}>
      <Nodes nodes={fact.content} />
    </button>
  )
}

function Nodes({ nodes }: { nodes: JSONContent[] }) {
  return (
    <>
      {nodes.map((node, i) => (
        <Node key={i} node={node} />
      ))}
    </>
  )
}

function alignOf(node: JSONContent): { textAlign: 'center' | 'right' | 'justify' } | undefined {
  const a = node.attrs?.textAlign
  return a === 'center' || a === 'right' || a === 'justify' ? { textAlign: a } : undefined
}

function Node({ node }: { node: JSONContent }) {
  const kids = node.content ? <Nodes nodes={node.content} /> : null
  switch (node.type) {
    case 'text': {
      let out: ReactNode = node.text
      for (const mark of node.marks ?? []) {
        const Tag = TAGS[mark.type] as 'strong' | undefined
        if (Tag) out = <Tag>{out}</Tag>
        else if (mark.type === 'highlight') {
          const color = safeColor(mark.attrs?.color)
          if (color) out = <mark className="kf-mark" style={{ backgroundColor: color, color: isDark(color) ? '#ffffff' : '#1d1d1b' }}>{out}</mark>
        } else if (mark.type === 'textStyle') {
          const color = safeColor(mark.attrs?.color)
          const fontFamily = safeFont(mark.attrs?.fontFamily)
          if (color || fontFamily) {
            out = (
              <span className="kf-colour" style={{ color: color ?? undefined, fontFamily: fontFamily ?? undefined }}>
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
    case 'hardBreak':
      return <br />
    case 'mathInline':
      return <>{String(node.attrs?.tex ?? '')}</>
    case 'mathBlock':
      return <div className="kf-math">{String(node.attrs?.tex ?? '')}</div>
    case 'image': {
      const src = String(node.attrs?.src ?? '')
      return src.startsWith(ASSET_PREFIX) ? (
        <span className="kf-missing">Picture still on its way to this device</span>
      ) : (
        <img src={src} alt="" loading="lazy" />
      )
    }
    case 'heading':
      return <div className="kf-h" style={alignOf(node)}>{kids}</div>
    case 'blockquote':
      return <blockquote className="kf-quote">{kids}</blockquote>
    case 'horizontalRule':
      return <hr />
    case 'paragraph':
      return <div style={alignOf(node)}>{kids}</div>
    case 'bulletList':
      return <ul>{kids}</ul>
    case 'orderedList':
      return <ol start={typeof node.attrs?.start === 'number' ? node.attrs.start : undefined}>{kids}</ol>
    case 'taskList':
      return <ul className="kf-tasks">{kids}</ul>
    case 'taskItem':
      return (
        <li className={node.attrs?.checked ? 'kf-task is-done' : 'kf-task'}>
          <span className="kf-box" aria-hidden="true">
            {node.attrs?.checked ? '\u2713' : ''}
          </span>
          <div className="kf-task-body">{kids}</div>
        </li>
      )
    case 'listItem':
      return <li className={node.attrs?.bare ? 'kf-bare' : undefined}>{kids}</li>
    case 'codeBlock':
      return <pre>{kids}</pre>
    default:
      // Paragraphs, quotes and anything else: a block with its content.
      return <div>{kids}</div>
  }
}
