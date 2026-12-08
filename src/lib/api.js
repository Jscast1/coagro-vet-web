// ============================================================
// CAPA DE DATOS DE COAGRO VET (Supabase)
// Todas las pantallas usan estas funciones. Leer es directo; escribir pasa por funciones de la
// base de datos que validan el rol, los horarios y las reglas (ver supabase/01-schema.sql).
// ============================================================

import { supabase } from './supabase.js'
import { addDays } from './dates.js'
import { verifyAdminPassword } from './auth.js'

const friendly = (msg = '') =>
  /failed to fetch|networkerror|load failed/i.test(msg)
    ? 'No hay conexión con el servidor. Revisa tu internet'
    : msg

function check(error, fallback = 'No se pudo completar la acción') {
  if (error) throw new Error(friendly(error.message) || fallback)
}

const iso = (v) => (v ? new Date(v).toISOString() : null)

// Trae todas las filas de una consulta, de 1000 en 1000 (el servidor limita cada respuesta).
// build() debe devolver una consulta nueva y con orden estable.
async function fetchAll(build) {
  const size = 1000
  let rows = []
  for (let from = 0; ; from += size) {
    const { data, error } = await build().range(from, from + size - 1)
    check(error)
    rows = rows.concat(data)
    if (data.length < size) break
  }
  return rows
}

const toMin = (t) => {
  const [h, m] = t.split(':').map(Number)
  return h * 60 + m
}
const toHHMM = (n) =>
  `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`

const normalize = (s = '') =>
  s.toString().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()
const normDni = (s = '') => s.replace(/[^0-9a-z]/gi, '').toUpperCase()
const onlyDigits = (s = '') => s.replace(/\D/g, '')

// ---------- de la base de datos a lo que esperan las pantallas ----------

const mapOwner = (r) => ({
  id: r.id, name: r.name, dni: r.dni, phone: r.phone, email: r.email, address: r.address,
  createdAt: iso(r.created_at),
})

const mapPet = (r) => ({
  id: r.id, ownerId: r.owner_id, name: r.name, species: r.species, breed: r.breed, sex: r.sex,
  ageValue: r.age_value, ageUnit: r.age_unit, ageInMonths: r.age_in_months,
  ageRecordedAt: r.age_recorded_at, temperament: r.temperament, vaccinated: r.vaccinated,
  health: r.health, createdAt: iso(r.created_at),
})

const APPT = '*, owner:owners(name, phone), pet:pets(name, species)'

const mapAppointment = (r) => ({
  id: r.id, date: r.date, time: r.time, duration: r.duration, status: r.status,
  ownerId: r.owner_id, petId: r.pet_id, services: r.services ?? [], notes: r.notes ?? '',
  createdAt: iso(r.created_at), createdBy: { id: r.created_by, name: r.created_by_name },
  history: r.history ?? [],
  client: r.owner?.name ?? 'Cliente eliminado',
  phone: r.owner?.phone ?? '',
  patient: r.pet?.name ?? 'Mascota eliminada',
  species: r.pet?.species ?? '',
  service: (r.services ?? []).map((s) => s.name).join(', '),
})

// ------------------------------------------------------------
// AGENDA
// ------------------------------------------------------------

// Citas de un día. date = 'YYYY-MM-DD'
export async function getAppointmentsByDate(date) {
  const { data, error } = await supabase.from('appointments').select(APPT).eq('date', date).is('hidden_at', null).order('time')
  check(error, 'No se pudieron cargar las citas')
  return data.map(mapAppointment)
}

// Citas de un mes agrupadas por día. month = 'YYYY-MM'
export async function getAppointmentsByMonth(month) {
  const [y, m] = month.split('-').map(Number)
  const last = String(new Date(y, m, 0).getDate()).padStart(2, '0')
  const rows = await fetchAll(() =>
    supabase.from('appointments').select(APPT)
      .gte('date', `${month}-01`).lte('date', `${month}-${last}`).is('hidden_at', null)
      .order('date').order('time').order('id')
  )
  const result = {}
  rows.forEach((r) => {
    ;(result[r.date] ||= []).push(mapAppointment(r))
  })
  return result
}

// Completa o cancela una cita. status: completada | cancelada
export async function updateAppointmentStatus(id, status) {
  const { data, error } = await supabase.rpc('set_appointment_status', { p_id: id, p_status: status })
  check(error, 'No se pudo actualizar la cita')
  return { id, status, history: data }
}

// Quita una cita CANCELADA de la agenda y del calendario. No se borra: sigue en informes y expedientes.
export async function hideAppointment(id) {
  const { error } = await supabase.rpc('hide_appointment', { p_id: id })
  check(error, 'No se pudo quitar la cita de la agenda')
}


// ------------------------------------------------------------
// AGENDAR CITA
// ------------------------------------------------------------

// Horarios de un día para una duración dada (minutos). Las citas canceladas no ocupan horario.
// La base de datos vuelve a validar al guardar, por si dos personas eligen la misma hora.
export async function getAvailableSlots(date, duration) {
  const [y, m, d] = date.split('-').map(Number)
  if (new Date(y, m - 1, d).getDay() === 0) return [] // domingo cerrado

  const { data, error } = await supabase
    .from('appointments').select('time, duration').eq('date', date).neq('status', 'cancelada')
  check(error, 'No se pudo consultar la disponibilidad')

  const now = new Date()
  const open = 8 * 60
  const close = 17 * 60
  const slots = []
  for (let start = open; start + duration <= close; start += 30) {
    const overlaps = data.some((a) => start < toMin(a.time) + a.duration && toMin(a.time) < start + duration)
    const isPast = new Date(y, m - 1, d, Math.floor(start / 60), start % 60) <= now
    slots.push({ time: toHHMM(start), available: !overlaps && !isPast })
  }
  return slots
}

// Busca un cliente por su número de identidad (para evitar duplicados)
export async function findOwnerByDni(dni) {
  const { data, error } = await supabase.rpc('find_owner_by_dni', { p_dni: dni })
  check(error)
  return data ? mapOwner(data) : null
}

// Crea la cita. Si el cliente es nuevo, crea también su expediente (dueño + mascota).
export async function createAppointment(payload) {
  const { data: id, error } = await supabase.rpc('create_appointment', { payload })
  check(error, 'No se pudo guardar la cita')
  const { data, error: error2 } = await supabase.from('appointments').select(APPT).eq('id', id).single()
  check(error2)
  return mapAppointment(data)
}

// ------------------------------------------------------------
// CLIENTES Y EXPEDIENTES
// ------------------------------------------------------------

// Busca clientes por nombre, número de identidad, teléfono o nombre de mascota.
// Cada cliente trae todas sus mascotas. Sin texto devuelve todos.
// (Con miles de clientes conviene pasar este filtro al servidor.)
export async function searchOwners(query = '') {
  const rows = await fetchAll(() =>
    supabase.from('owners').select('*, pets(*)').order('name').order('id')
  )
  const list = rows.map(({ pets, ...o }) => ({ ...mapOwner(o), pets: (pets ?? []).map(mapPet) }))

  const q = normalize(query)
  const qDigits = onlyDigits(query)
  const qDni = normDni(query)
  const found = !q
    ? list
    : list.filter(
        (o) =>
          normalize(o.name).includes(q) ||
          o.pets.some((p) => normalize(p.name).includes(q)) ||
          (qDni.length >= 3 && normDni(o.dni).includes(qDni)) ||
          (qDigits.length >= 3 && onlyDigits(o.phone).includes(qDigits))
      )
  return found.sort((a, b) => a.name.localeCompare(b.name, 'es'))
}

// Expediente completo de una mascota: datos, dueño, historial de citas y servicios brindados.
export async function getPetRecord(petId) {
  const { data: row, error } = await supabase.from('pets').select('*, owner:owners(*)').eq('id', petId).maybeSingle()
  check(error)
  if (!row) throw new Error('No se encontró el expediente')

  const { data: apts, error: error2 } = await supabase.from('appointments').select('*').eq('pet_id', petId)
  check(error2)

  const appointments = apts
    .map(mapAppointment)
    .sort((a, b) => `${b.date} ${b.time}`.localeCompare(`${a.date} ${a.time}`))

  // Servicios brindados = los de citas completadas
  const counts = {}
  appointments
    .filter((a) => a.status === 'completada')
    .forEach((a) =>
      a.services.forEach((s) => {
        if (!counts[s.name]) counts[s.name] = { name: s.name, count: 0, last: a.date }
        counts[s.name].count += 1
      })
    )

  const { owner, ...petRow } = row
  return { pet: mapPet(petRow), owner: owner ? mapOwner(owner) : null, appointments, services: Object.values(counts) }
}

// ------------------------------------------------------------
// ELIMINAR CLIENTES Y EXPEDIENTES (solo administrador)
// Reglas: no se puede eliminar si hay citas agendadas. Las citas ya completadas o canceladas
// se conservan para los informes, pero sin nombres. La base de datos aplica estas reglas.
// ------------------------------------------------------------

async function countRows(table, column, id, status) {
  let query = supabase.from(table).select('id', { count: 'exact', head: true }).eq(column, id)
  if (status) query = query.eq('status', status)
  const { count, error } = await query
  check(error)
  return count ?? 0
}

// Cuánto afecta eliminar. type: 'owner' | 'pet'
export async function getDeletionImpact(type, id) {
  if (type === 'owner') {
    return {
      pets: await countRows('pets', 'owner_id', id),
      appointments: await countRows('appointments', 'owner_id', id),
      scheduled: await countRows('appointments', 'owner_id', id, 'agendada'),
    }
  }
  return {
    pets: 1,
    appointments: await countRows('appointments', 'pet_id', id),
    scheduled: await countRows('appointments', 'pet_id', id, 'agendada'),
  }
}

export async function deleteOwner(id, adminPassword) {
  await verifyAdminPassword(adminPassword)
  const { error } = await supabase.rpc('delete_owner', { p_id: id })
  check(error)
}

export async function deletePet(id, adminPassword) {
  await verifyAdminPassword(adminPassword)
  const { error } = await supabase.rpc('delete_pet', { p_id: id })
  check(error)
}

// ------------------------------------------------------------
// CATÁLOGO DE SERVICIOS
// Crear, editar, activar y eliminar: solo administrador (lo exige la base de datos).
// ------------------------------------------------------------

// Servicios con la cantidad de citas que los han usado.
// Por defecto solo los activos (lo que ven agendar e información); el admin pide todos.
export async function getServices({ includeInactive = false } = {}) {
  const [list, uses] = await Promise.all([
    supabase.from('services').select('*').order('name'),
    supabase.rpc('get_service_uses'),
  ])
  check(list.error)
  check(uses.error)
  const usage = Object.fromEntries((uses.data ?? []).map((u) => [u.id, Number(u.uses)]))
  const all = list.data.map((s) => ({
    id: s.id, name: s.name, description: s.description, icon: s.icon, active: s.active, uses: usage[s.id] ?? 0,
  }))
  return includeInactive ? all : all.filter((s) => s.active)
}

// data: { name, description, icon }
export async function createService(data) {
  const { data: service, error } = await supabase.rpc('create_service', {
    p_name: data.name, p_description: data.description, p_icon: data.icon,
  })
  check(error)
  return service
}

export async function updateService(id, data) {
  const { data: service, error } = await supabase.rpc('update_service', {
    p_id: id, p_name: data.name, p_description: data.description, p_icon: data.icon,
  })
  check(error)
  return service
}

export async function setServiceActive(id, active) {
  const { error } = await supabase.rpc('set_service_active', { p_id: id, p_active: active })
  check(error)
}

// Solo se elimina si nunca se usó en una cita; si no, hay que desactivarlo.
export async function deleteService(id) {
  const { error } = await supabase.rpc('delete_service', { p_id: id })
  check(error)
}

// ------------------------------------------------------------
// INFORMES (ADMINISTRADOR)
// ------------------------------------------------------------

const dayStart = (day) => new Date(`${day}T00:00:00`).toISOString()

// Resumen de la empresa entre dos fechas (YYYY-MM-DD, ambas incluidas).
// Todo se calcula por la fecha de la cita.
export async function getReport(from, to) {
  const rows = await fetchAll(() =>
    supabase.from('appointments').select(APPT)
      .gte('date', from).lte('date', to)
      .order('date').order('time').order('id')
  )
  const list = rows.map(mapAppointment)
  const count = (status) => list.filter((a) => a.status === status).length
  const cancelada = count('cancelada')

  const created = async (table) => {
    const { count: n, error } = await supabase
      .from(table).select('id', { count: 'exact', head: true })
      .gte('created_at', dayStart(from)).lt('created_at', dayStart(addDays(to, 1)))
    check(error)
    return n ?? 0
  }
  const [newOwners, newPets] = await Promise.all([created('owners'), created('pets')])

  // Servicios solicitados (las citas canceladas no cuentan)
  const serviceCount = {}
  list
    .filter((a) => a.status !== 'cancelada')
    .forEach((a) =>
      a.services.forEach((s) => {
        serviceCount[s.name] = (serviceCount[s.name] ?? 0) + 1
      })
    )

  // Citas por día, incluyendo los días sin citas
  const days = {}
  for (let d = from; d <= to; d = addDays(d, 1)) {
    days[d] = { date: d, agendada: 0, completada: 0, cancelada: 0 }
  }
  list.forEach((a) => {
    if (days[a.date]) days[a.date][a.status] += 1
  })

  // Actividad del personal: quién agendó, completó y canceló
  const field = { agendada: 'agendadas', completada: 'completadas', cancelada: 'canceladas' }
  const staff = {}
  list.forEach((a) =>
    (a.history ?? []).forEach((h) => {
      const key = h.by.id ?? h.by.name
      if (!staff[key]) staff[key] = { name: h.by.name, agendadas: 0, completadas: 0, canceladas: 0 }
      if (field[h.action]) staff[key][field[h.action]] += 1
    })
  )

  return {
    totals: {
      total: list.length,
      agendada: count('agendada'),
      completada: count('completada'),
      cancelada,
      cancelRate: list.length ? Math.round((cancelada / list.length) * 100) : 0,
      newOwners,
      newPets,
    },
    services: Object.entries(serviceCount)
      .map(([name, total]) => ({ name, count: total }))
      .sort((a, b) => b.count - a.count),
    days: Object.values(days),
    staff: Object.values(staff).sort((a, b) => a.name.localeCompare(b.name, 'es')),
    appointments: [...list].sort((a, b) => `${b.date} ${b.time}`.localeCompare(`${a.date} ${a.time}`)),
  }
}

// Inicios y cierres de sesión del personal entre dos fechas (el más reciente primero).
export async function getAccessLog(from, to) {
  const rows = await fetchAll(() =>
    supabase.from('login_log').select('*')
      .gte('login_at', dayStart(from)).lt('login_at', dayStart(addDays(to, 1)))
      .order('login_at', { ascending: false }).order('id')
  )
  return rows.map((r) => ({
    id: r.id, userId: r.user_id, name: r.name, role: r.role,
    loginAt: iso(r.login_at), logoutAt: iso(r.logout_at),
  }))
}
