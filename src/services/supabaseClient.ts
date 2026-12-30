import { ambienteLoja } from './ambiente.ts'

export function configurado(url?: string, chave?: string, modo?: string) {
  return modo !== 'test' && Boolean(url?.trim() && chave?.trim())
}

export const painel = () => /^\/admin\/?$/i.test(window.location?.pathname ?? '')

const url = import.meta.env?.VITE_SUPABASE_URL?.trim()
const chave = import.meta.env?.VITE_SUPABASE_ANON_KEY?.trim()
export const isSupabaseConfigured = configurado(url, chave, import.meta.env?.MODE)
export const supabase = isSupabaseConfigured ? (await import('@supabase/supabase-js')).createClient(url!, chave!, {
  auth: {
    storage: window.sessionStorage,
    detectSessionInUrl: false,
    // A vitrine usa apenas o token do pedido, inclusive quando aberta a partir do painel.
    persistSession: painel(),
    ...(ambienteLoja() === 'principal' ? {} : {
      storageKey: 'barca-auth:' + new URL(url!).host + ':' + ambienteLoja(),
    }),
  },
}) : null
