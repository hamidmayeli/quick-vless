import { useEffect, useState } from 'react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { Icon, type IconName } from './Icon'
import { SettingsModal } from './SettingsModal'
import styles from './Layout.module.css'

interface LayoutProps {
  onLogout: () => void
  username: string | null
  isSuperAdmin: boolean
}

interface NavItem {
  to: string
  label: string
  icon: IconName
  superAdminOnly?: boolean
  /** On phones, in the menu instead of the bottom bar. */
  inMenu?: boolean
}

const NAV_ITEMS: NavItem[] = [
  { to: '/users', label: 'Users', icon: 'users' },
  { to: '/usage', label: 'Usage', icon: 'chart' },
  { to: '/system', label: 'System', icon: 'server', superAdminOnly: true },
  { to: '/admins', label: 'Admins', icon: 'shield', superAdminOnly: true, inMenu: true },
  { to: '/profiles', label: 'Profiles', icon: 'layers', superAdminOnly: true, inMenu: true },
  { to: '/backup', label: 'Backup', icon: 'archive', superAdminOnly: true, inMenu: true },
]

function initials(name: string) {
  const parts = name.split(/[\s._@-]+/).filter(Boolean)
  const letters = parts.length > 1 ? parts[0][0] + parts[1][0] : name.slice(0, 2)
  return letters.toUpperCase()
}

export function Layout({ onLogout, username, isSuperAdmin }: LayoutProps) {
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setMenuOpen(false)
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [])

  function handleLogout() {
    setMenuOpen(false)
    onLogout()
    navigate('/login', { replace: true })
  }

  const items = NAV_ITEMS.filter((item) => !item.superAdminOnly || isSuperAdmin)
  // On phones these are in the menu: the bottom bar only has room for the main pages.
  const menuItems = items.filter((item) => item.inMenu)
  const menuHasCurrentPage = menuItems.some((item) => item.to === pathname)

  return (
    <div className={styles.shell}>
      {menuOpen && <button className={styles.menuBackdrop} onClick={() => setMenuOpen(false)} aria-label="Close menu" />}
      <nav className={styles.nav} aria-label="Primary">
        <div className={styles.bar}>
          <span className={styles.brand}>
            <span className={styles.logo} aria-hidden="true"><Icon name="zap" size={17} /></span>
            <span className={styles.brandText}>Easy Xray</span>
          </span>

          <div className={styles.links}>
            {items.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                className={({ isActive }) => `${styles.link} ${isActive ? styles.active : ''} ${item.inMenu ? styles.linkInMenu : ''}`}
                onClick={() => setMenuOpen(false)}
              >
                <Icon name={item.icon} />
                <span className={styles.linkLabel}>{item.label}</span>
              </NavLink>
            ))}
          </div>

          <button
            className={`${styles.menuToggle} ${menuHasCurrentPage ? styles.menuToggleActive : ''}`}
            type="button"
            aria-label={menuOpen ? 'Close menu' : 'Open menu'}
            aria-expanded={menuOpen}
            aria-controls="primary-menu"
            onClick={() => setMenuOpen((open) => !open)}
          >
            <Icon name={menuOpen ? 'x' : 'more'} size={20} />
          </button>

          <div id="primary-menu" className={`${styles.menuPanel} ${menuOpen ? styles.menuPanelOpen : ''}`}>
            {username && (
              <div className={styles.account}>
                <span className={styles.avatar} aria-hidden="true">{initials(username)}</span>
                <span className={styles.whoami} data-testid="signed-in-as">
                  <span className={styles.whoName}>{username}</span>
                  {isSuperAdmin && (
                    <>
                      <span className={styles.whoSeparator}>{' · '}</span>
                      <span className={styles.whoRole}>Super admin</span>
                    </>
                  )}
                </span>
              </div>
            )}
            {menuItems.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                className={({ isActive }) => `${styles.action} ${styles.menuLink} ${isActive ? styles.menuLinkActive : ''}`}
                onClick={() => setMenuOpen(false)}
              >
                <Icon name={item.icon} />
                <span className={styles.actionLabel}>{item.label}</span>
              </NavLink>
            ))}
            <button
              type="button"
              className={`${styles.action} ${settingsOpen ? styles.actionActive : ''}`}
              title="Settings"
              onClick={() => { setMenuOpen(false); setSettingsOpen(true) }}
            >
              <Icon name="settings" />
              <span className={styles.actionLabel}>Settings</span>
            </button>
            <button type="button" className={`${styles.action} ${styles.logout}`} title="Logout" onClick={handleLogout}>
              <Icon name="logout" />
              <span className={styles.actionLabel}>Logout</span>
            </button>
          </div>
        </div>
      </nav>
      <main className={styles.main}>
        <div className={`${styles.content} ${pathname === '/usage' || pathname === '/system' ? styles.contentWide : ''}`}>
          <Outlet />
        </div>
      </main>
      {settingsOpen && <SettingsModal isSuperAdmin={isSuperAdmin} onClose={() => setSettingsOpen(false)} />}
    </div>
  )
}
