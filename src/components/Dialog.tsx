import { useEffect, useRef, useState, type ReactNode } from 'react'
import { cx } from '../lib/util'

export type DialogRequest =
  | {
      kind: 'prompt'
      title: string
      label: string
      /** Optional explanation shown above the field. */
      body?: string
      initial?: string
      /** A password field: hidden while typing and passed on exactly as typed. */
      secret?: boolean
      confirm: string
      cancel?: string
      onSubmit: (value: string) => void
    }
  | {
      kind: 'confirm'
      title: string
      body: string
      confirm: string
      danger?: boolean
      onConfirm: () => void
    }
  | {
      kind: 'choose'
      title: string
      /** `depth` indents a folder under its parent; a `heading` is a label, not a choice. */
      options: { id: string; label: string; color?: string; current?: boolean; depth?: number; heading?: boolean }[]
      onChoose: (id: string) => void
    }

// Deeper folders stop moving right, so their names keep room.
const MAX_INDENT = 6

interface Props {
  request: DialogRequest | null
  onClose: () => void
}

function Shell({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div
      className="dialog-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="dialog" role="dialog" aria-modal="true" aria-label={title}>
        <h2 className="dialog-title">{title}</h2>
        {children}
      </div>
    </div>
  )
}

function PromptBody({ request, onClose }: { request: Extract<DialogRequest, { kind: 'prompt' }>; onClose: () => void }) {
  const [value, setValue] = useState(request.initial ?? '')
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    input.current?.focus()
    input.current?.select()
  }, [])
  const trimmed = value.trim()
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        if (!trimmed) return
        request.onSubmit(request.secret ? value : trimmed)
        onClose()
      }}
    >
      {request.body && <p className="dialog-body has-field">{request.body}</p>}
      <input
        ref={input}
        className="field"
        autoFocus
        type={request.secret ? 'password' : 'text'}
        autoComplete={request.secret ? 'current-password' : 'off'}
        value={value}
        aria-label={request.label}
        placeholder={request.label}
        maxLength={request.secret ? 200 : 80}
        onChange={(e) => setValue(e.target.value)}
      />
      <div className="dialog-actions">
        <button type="button" className="btn" onClick={onClose}>
          {request.cancel ?? 'Cancel'}
        </button>
        <button type="submit" className="btn is-primary" disabled={!trimmed}>
          {request.confirm}
        </button>
      </div>
    </form>
  )
}

export function Dialog({ request, onClose }: Props) {
  if (!request) return null

  if (request.kind === 'prompt') {
    return (
      <Shell title={request.title} onClose={onClose}>
        <PromptBody request={request} onClose={onClose} />
      </Shell>
    )
  }

  if (request.kind === 'confirm') {
    return (
      <Shell title={request.title} onClose={onClose}>
        <p className="dialog-body">{request.body}</p>
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={onClose} autoFocus>
            Cancel
          </button>
          <button
            type="button"
            className={cx('btn', request.danger ? 'is-danger' : 'is-primary')}
            onClick={() => {
              request.onConfirm()
              onClose()
            }}
          >
            {request.confirm}
          </button>
        </div>
      </Shell>
    )
  }

  return (
    <Shell title={request.title} onClose={onClose}>
      {!request.options.some((o) => !o.heading && !o.current) && <p className="dialog-body">No other folder to move it to.</p>}
      <div className="choose-list">
        {request.options.map((option) =>
          option.heading ? (
            <div key={option.id} className="menu-heading">
              {option.label}
            </div>
          ) : (
            <button
              key={option.id}
              type="button"
              className="menu-item"
              style={option.depth ? { paddingLeft: `${10 + Math.min(option.depth, MAX_INDENT) * 16}px` } : undefined}
              disabled={option.current}
              onClick={() => {
                request.onChoose(option.id)
                onClose()
              }}
            >
              <span className="dot" style={{ background: option.color }} />
              <span className="menu-label">{option.label}</span>
              {option.current && <span className="menu-hint">Current</span>}
            </button>
          ),
        )}
      </div>
      <div className="dialog-actions">
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
      </div>
    </Shell>
  )
}
