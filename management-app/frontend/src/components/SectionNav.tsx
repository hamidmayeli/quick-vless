import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { Icon } from './Icon'
import styles from './SectionNav.module.css'

export interface SectionNavItem { id: string; label: string }

/** Drawer on the right edge that jumps to sections of the page. Only its handle shows until opened. */
export function SectionNav({ items }: { items: readonly SectionNavItem[] }) {
  const [open, setOpen] = useState(false)
  const navRef = useRef<HTMLElement>(null)
  const handleRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    function handlePointerDown(event: PointerEvent) {
      if (!navRef.current?.contains(event.target as Node)) setOpen(false)
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      if (navRef.current?.contains(document.activeElement)) handleRef.current?.focus()
      setOpen(false)
    }
    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [open])

  // Scrolls by hand so jumping around doesn't fill the history and break the back button.
  function goTo(event: MouseEvent, id: string) {
    const target = document.getElementById(id)
    if (!target || event.ctrlKey || event.metaKey || event.shiftKey) return
    event.preventDefault()
    setOpen(false)
    target.focus({ preventScroll: true })
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    target.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' })
  }

  return (
    <nav ref={navRef} className={`${styles.drawer} ${open ? styles.open : ''}`} aria-label="Page sections">
      <button
        ref={handleRef}
        type="button"
        className={styles.handle}
        aria-label={open ? 'Hide page sections' : 'Show page sections'}
        aria-expanded={open}
        aria-controls="section-nav-panel"
        onClick={() => setOpen((current) => !current)}
      >
        <Icon name="chevronLeft" size={18} className={styles.chevron} />
      </button>
      <ul id="section-nav-panel" className={styles.panel}>
        {items.map((item) => (
          <li key={item.id}>
            <a className={styles.link} href={`#${item.id}`} onClick={(event) => goTo(event, item.id)}>{item.label}</a>
          </li>
        ))}
      </ul>
    </nav>
  )
}
