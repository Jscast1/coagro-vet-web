// ============================================================
// AUTENTICACIÓN Y CUENTAS (Supabase)
// Las contraseñas las guarda Supabase cifradas: nadie puede verlas, ni el administrador.
// Crear, editar y quitar empleados lo hace la función "admin-users" (usa una clave secreta
// que solo existe en el servidor).
// ============================================================

import { createProbeClient, emailFor, supabase } from './supabase.js'

const LOGIN_KEY = 'coagrovet:loginId'
const iso = (v) => (v ? new Date(v).toISOString() : null)
const toSession = (p, loginId) => ({ id: p.id, name: p.name, role: p.role, loginId })

async function loadProfile(userId) {
  const { data } = await supabase.from('profiles').select('id, name, role, username').eq('id', userId).maybeSingle()
  return data
}

// Recupera la sesión al abrir o recargar la página. Devuelve null si no hay sesión válida.
export async function restoreSession() {
  try {
    const { data } = await supabase.auth.getSession()
    if (!data.session) return null
    const profile = await loadProfile(data.session.user.id)
    if (!profile) {
      await supabase.auth.signOut()
      return null
    }
    return toSession(profile, sessionStorage.getItem(LOGIN_KEY))
  } catch {
    return null
  }
}

// El rol (admin o empleado) lo determina la cuenta.
export async function login(username, password) {
  const { data, error } = await supabase.auth.signInWithPassword({ email: emailFor(username), password })
  if (error || !data.user) {
    if (error?.status === 429) throw new Error('Demasiados intentos. Espera un momento')
    throw new Error('Usuario o contraseña incorrectos')
  }
  const profile = await loadProfile(data.user.id)
  if (!profile) {
    await supabase.auth.signOut()
    throw new Error('Usuario o contraseña incorrectos')
  }
  const { data: loginId } = await supabase.rpc('log_login')
  if (loginId) sessionStorage.setItem(LOGIN_KEY, loginId)
  return toSession(profile, loginId)
}

export async function logout() {
  const loginId = sessionStorage.getItem(LOGIN_KEY)
  try {
    if (loginId) await supabase.rpc('log_logout', { p_id: loginId })
  } catch {
    /* si falla el registro, igual se cierra la sesión */
  }
  sessionStorage.removeItem(LOGIN_KEY)
  await supabase.auth.signOut()
}

// Comprueba la contraseña del administrador que tiene la sesión abierta
// (para acciones delicadas, como eliminar clientes). Supabase limita los intentos fallidos.
export async function verifyAdminPassword(password) {
  const { data } = await supabase.auth.getUser()
  const email = data?.user?.email
  if (!email) throw new Error('Tu sesión ya no es válida')
  const { error } = await createProbeClient().auth.signInWithPassword({ email, password })
  if (error) {
    throw new Error(error.status === 429 ? 'Demasiados intentos. Espera un momento' : 'Contraseña incorrecta')
  }
}

// Datos de la cuenta con la que se inició sesión.
export async function getMyProfile() {
  const { data: auth } = await supabase.auth.getSession()
  if (!auth.session) throw new Error('Tu sesión ya no es válida')
  const { data, error } = await supabase.from('profiles').select('*').eq('id', auth.session.user.id).single()
  if (error || !data) throw new Error('No se encontró tu cuenta')

  let sessionSince = null
  const loginId = sessionStorage.getItem(LOGIN_KEY)
  if (loginId) {
    const { data: log } = await supabase.from('login_log').select('login_at').eq('id', loginId).maybeSingle()
    sessionSince = iso(log?.login_at)
  }
  return {
    id: data.id, name: data.name, role: data.role, username: data.username,
    dni: data.dni, phone: data.phone, email: data.email,
    createdAt: iso(data.created_at), createdBy: data.created_by, sessionSince,
  }
}

// ------------------------------------------------------------
// CUENTAS DE EMPLEADOS (solo administrador)
// ------------------------------------------------------------

async function callAdminFunction(action, id, data) {
  const { data: res, error } = await supabase.functions.invoke('admin-users', { body: { action, id, data } })
  if (error) throw new Error('No se pudo conectar con el servidor. Intenta de nuevo')
  if (res?.error) throw new Error(res.error)
  return res
}

export async function getEmployees() {
  const { data, error } = await supabase.rpc('get_employees')
  if (error) throw new Error(error.message)
  return data
}

// data: { name, username, dni, phone, email, password }
export async function createEmployee(data) {
  const res = await callAdminFunction('create', null, data)
  return res.employee
}

// Si password viene vacía, se conserva la actual. Con password, la contraseña se restablece.
export async function updateEmployee(id, data) {
  const res = await callAdminFunction('update', id, data)
  return res.employee
}

export async function deleteEmployee(id) {
  await callAdminFunction('delete', id)
}
