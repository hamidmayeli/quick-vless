import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { Icon } from '@/components/Icon'
import ui from '@/styles/ui.module.css'
import styles from './LoginPage.module.css'

interface LoginPageProps {
  onLogin: (username: string, password: string) => Promise<void>
}

export function LoginPage({ onLogin }: LoginPageProps) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const navigate = useNavigate()

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setLoading(true)
    try {
      await onLogin(username, password)
      navigate('/users', { replace: true })
    } catch {
      setError('Invalid username or password')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className={styles.page}>
      <form className={styles.card} onSubmit={handleSubmit}>
        <div className={styles.logo} aria-hidden="true"><Icon name="zap" size={24} /></div>
        <div className={styles.heading}>
          <h1 className={styles.title}>Easy Xray</h1>
          <p className={styles.subtitle}>Sign in to manage your users</p>
        </div>
        <p className={ui.alertInfo}>
          <Icon name="info" size={16} />
          <span className={ui.alertBody}>First time signing in? Use the username you were given and choose your password.</span>
        </p>
        {error && (
          <p className={ui.alertError} role="alert">
            <Icon name="alertCircle" size={16} />
            <span className={ui.alertBody}>{error}</span>
          </p>
        )}
        <label className={ui.field}>
          Username
          <input
            className={ui.input}
            type="text"
            name="username"
            autoComplete="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoFocus
            required
          />
        </label>
        <label className={ui.field}>
          Password
          <input
            className={ui.input}
            type="password"
            name="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        </label>
        <button className={`${ui.btnPrimary} ${styles.submit}`} type="submit" disabled={loading}>
          {loading && <span className={ui.spinner} aria-hidden="true" />}
          {loading ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </div>
  )
}
