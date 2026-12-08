import { createContext, useContext, useEffect, useState } from 'react'
import { login, logout, restoreSession } from '../lib/auth.js'
import { supabase } from '../lib/supabase.js'

const AuthContext = createContext(null)

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    restoreSession()
      .then(setUser)
      .finally(() => setLoading(false))

    // Si la sesión se cierra por otro lado (token vencido o cuenta eliminada), se sale de inmediato.
    const { data } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT') setUser(null)
    })
    return () => data.subscription.unsubscribe()
  }, [])

  async function signIn(username, password) {
    setUser(await login(username, password))
  }

  async function signOut() {
    await logout()
    setUser(null)
  }

  if (loading) {
    return (
      <div className="grid min-h-full place-items-center bg-surface text-sm text-muted" aria-busy="true">
        Cargando…
      </div>
    )
  }

  return <AuthContext.Provider value={{ user, signIn, signOut }}>{children}</AuthContext.Provider>
}

export const useAuth = () => useContext(AuthContext)
