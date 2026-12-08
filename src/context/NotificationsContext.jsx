import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { useAuth } from './AuthContext.jsx'
import { getLastRead, listEvents, markRead, subscribe } from '../lib/events.js'

const NotificationsContext = createContext(null)

export function NotificationsProvider({ children }) {
  const { user } = useAuth()
  const [events, setEvents] = useState([])
  const [lastRead, setLastRead] = useState(null)
  const [toasts, setToasts] = useState([])

  useEffect(() => {
    let alive = true
    listEvents().then((list) => alive && setEvents(list)).catch(() => {})
    getLastRead().then((value) => alive && setLastRead(value)).catch(() => {})

    const off = subscribe((event) => {
      setEvents((list) => (list.some((e) => e.id === event.id) ? list : [event, ...list]).slice(0, 50))
      if (event.by.id === user.id) return // no avisar de lo que hizo uno mismo
      setToasts((list) => [...list, event].slice(-3))
    })
    return () => {
      alive = false
      off()
    }
  }, [user.id])

  // Historial: solo lo que hicieron otras personas
  const items = useMemo(() => events.filter((e) => e.by.id !== user.id), [events, user.id])
  const unread = items.filter((e) => lastRead && e.at > lastRead).length

  const markAllRead = useCallback(async () => {
    try {
      setLastRead(await markRead())
    } catch {
      /* si falla, los avisos siguen como no leídos */
    }
  }, [])
  const dismissToast = useCallback((id) => setToasts((list) => list.filter((t) => t.id !== id)), [])

  return (
    <NotificationsContext.Provider value={{ items, unread, lastRead, toasts, markAllRead, dismissToast }}>
      {children}
    </NotificationsContext.Provider>
  )
}

export const useNotifications = () => useContext(NotificationsContext)
