import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Check, Ellipsis } from 'lucide-react'
import { cx } from '../lib/util'
import { inZoomUnits, uiZoom } from '../lib/uiZoom'

interface PopoverProps {
  open: boolean
  anchor: HTMLElement | null
  onClose: () => void
  align?: 'start' | 'end'
  className?: string
  children: ReactNode
}

/** A floating panel pinned to an anchor element, kept inside the screen. */
export function Popover({ open, anchor, onClose, align = 'start', className, children }: PopoverProps) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)

  useLayoutEffect(() => {
    if (!open || !anchor) {
      setPos(null)
      return
    }
    const place = () => {
      const panel = ref.current
      if (!panel) return
      const a = anchor.getBoundingClientRect()
      const p = panel.getBoundingClientRect()
      const vw = window.innerWidth
      const vh = window.visualViewport?.height ?? window.innerHeight
      let left = align === 'end' ? a.right - p.width : a.left
      left = Math.max(8, Math.min(left, vw - p.width - 8))
      let top = a.bottom + 6
      if (top + p.height > vh - 8) top = Math.max(8, a.top - p.height - 6)
      setPos(inZoomUnits({ left, top }, uiZoom()))
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [open, anchor, align])

  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node
      if (ref.current?.contains(target) || anchor?.contains(target)) return
      onClose()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }
    document.addEventListener('pointerdown', onDown, true)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('pointerdown', onDown, true)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [open, anchor, onClose])

  if (!open) return null
  return createPortal(
    <div
      ref={ref}
      className={cx('popover', className)}
      style={{ left: pos?.left ?? 0, top: pos?.top ?? 0, visibility: pos ? 'visible' : 'hidden' }}
      // Keep the caret in the document when a menu is clicked, except for text fields.
      onMouseDown={(e) => {
        if (!(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) e.preventDefault()
      }}
    >
      {children}
    </div>,
    document.body,
  )
}

interface TriggerProps {
  ref: (el: HTMLElement | null) => void
  open: boolean
  toggle: () => void
}

interface DropdownProps {
  button: (props: TriggerProps) => ReactNode
  children: (close: () => void) => ReactNode
  align?: 'start' | 'end'
  className?: string
}

/** A button that opens a popover. The children receive a function to close it. */
export function Dropdown({ button, children, align, className }: DropdownProps) {
  const [open, setOpen] = useState(false)
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const close = useCallback(() => setOpen(false), [])
  const toggle = useCallback(() => setOpen((o) => !o), [])
  return (
    <>
      {button({ ref: setAnchor, open, toggle })}
      <Popover open={open} anchor={anchor} onClose={close} align={align} className={className}>
        {children(close)}
      </Popover>
    </>
  )
}

interface MenuItemProps {
  icon?: ReactNode
  label: ReactNode
  hint?: string
  checked?: boolean
  danger?: boolean
  disabled?: boolean
  /** Makes the item a link that opens in a new tab; `onSelect` still runs, to close the menu. */
  href?: string
  onSelect: () => void
}

export function MenuItem({ icon, label, hint, checked, danger, disabled, href, onSelect }: MenuItemProps) {
  const inner = (
    <>
      {icon !== undefined && <span className="menu-icon">{icon}</span>}
      <span className="menu-label">{label}</span>
      {hint && <span className="menu-hint">{hint}</span>}
      {checked && <Check size={15} className="menu-check" />}
    </>
  )
  if (href) {
    return (
      <a className="menu-item" href={href} target="_blank" rel="noopener noreferrer" onClick={onSelect}>
        {inner}
      </a>
    )
  }
  return (
    <button type="button" className={cx('menu-item', danger && 'is-danger')} disabled={disabled} onClick={onSelect}>
      {inner}
    </button>
  )
}

export function MenuLabel({ children }: { children: ReactNode }) {
  return <div className="menu-heading">{children}</div>
}

export function MenuDivider() {
  return <div className="menu-divider" />
}

/** The ••• button at the end of a row, which opens its menu. */
export function MoreButton({ label, ...rest }: { label: string } & ComponentProps<'button'>) {
  return (
    <button type="button" className="row-btn" aria-label={label} title={label} {...rest}>
      <Ellipsis size={16} />
    </button>
  )
}
