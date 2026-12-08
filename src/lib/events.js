// ============================================================
// AVISOS ENTRE EL PERSONAL (Supabase Realtime)
// Cada vez que alguien agenda, completa o cancela una cita, la base de datos guarda un aviso
// y Supabase lo envía en tiempo real a todos los que tengan sesión abierta.
//
// Cuando los clientes agenden desde su casa, el mismo aviso se crea con
//   source = 'client' y by_name = 'Un cliente'; la campana y los toasts funcionan sin cambios.
// ============================================================

import { supabase } from './supabase.js'
import { formatShortDate, formatTime } from './dates.js'

const iso = (v) => (v ? new Date(v).toISOString() : null)

const mapEvent = (r) => ({
  id: r.id,
  type: r.type,
  by: { id: r.by_id, name: r.by_name },
  source: r.source,
  appointmentId: r.appointment_id,
  patient: r.patient,
  client: r.client,
  date: r.date,
  time: r.time,
  at: iso(r.at),
})

// Más recientes primero
export async function listEvents(limit = 50) {
  const { data, error } = await supabase.from('events').select('*').order('at', { ascending: false }).limit(limit)
  if (error) throw new Error(error.message)
  return data.map(mapEvent)
}

// Un solo canal compartido por toda la aplicación
const listeners = new Set()
let channel = null

function ensureChannel() {
  if (channel) return
  channel = supabase
    .channel('coagrovet-events')
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'events' }, (payload) => {
      const event = mapEvent(payload.new)
      listeners.forEach((fn) => fn(event))
    })
    .subscribe()
}

// Recibe cada aviso nuevo. Devuelve la función para cancelar la suscripción.
export function subscribe(fn) {
  listeners.add(fn)
  ensureChannel()
  return () => {
    listeners.delete(fn)
    if (listeners.size === 0 && channel) {
      supabase.removeChannel(channel)
      channel = null
    }
  }
}

// Cuándo fue la última vez que esta cuenta marcó los avisos como leídos (se guarda en el servidor,
// así que es el mismo en la PC y en el celular).
export async function getLastRead() {
  const { data: auth } = await supabase.auth.getSession()
  if (!auth.session) return null
  const { data } = await supabase.from('profiles').select('events_read_at').eq('id', auth.session.user.id).single()
  return iso(data?.events_read_at)
}

export async function markRead() {
  const { data, error } = await supabase.rpc('mark_notifications_read')
  if (error) throw new Error(error.message)
  return iso(data)
}

const VERBS = {
  agendada: 'agendó una cita para',
  completada: 'completó la cita de',
  cancelada: 'canceló la cita de',
}

export function describeEvent(event) {
  return {
    title: `${event.by.name} ${VERBS[event.type]} ${event.patient}`,
    detail: `${formatShortDate(event.date)} · ${formatTime(event.time)} · Dueño: ${event.client}`,
  }
}
