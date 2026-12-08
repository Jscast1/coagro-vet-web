import { createClient } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY

if (!url || !key) {
  throw new Error(
    'Faltan VITE_SUPABASE_URL y VITE_SUPABASE_PUBLISHABLE_KEY. Revisa el archivo .env.local y las variables de entorno de Vercel.'
  )
}

// El personal entra con "usuario"; Supabase pide un correo, así que se genera uno interno.
// Debe ser el MISMO dominio que usa la función admin-users.
export const EMAIL_DOMAIN = 'coagrovet.app'
export const emailFor = (username) => `${username.trim().toLowerCase()}@${EMAIL_DOMAIN}`

// La sesión se guarda por pestaña (sessionStorage): así se pueden probar dos usuarios a la vez
// abriendo dos pestañas. Para que la sesión se recuerde al cerrar el navegador (recomendado en
// producción), quita la línea "storage" y se usará localStorage.
export const supabase = createClient(url, key, {
  auth: {
    storage: window.sessionStorage,
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: false,
  },
})

// Cliente temporal, sin guardar sesión. Sirve para comprobar una contraseña sin tocar la sesión actual.
export const createProbeClient = () =>
  createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
