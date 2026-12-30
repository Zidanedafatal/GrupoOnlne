import { ambienteLoja, chaveAmbiente } from './ambiente.ts'
import { supabase } from './supabaseClient.ts'

export interface Sessao {
  ambiente: string
  email: string
  role: 'gestor' | 'ceo'
  perfil: 'ADMIN'
}

const chave = 'barca-admin'
function contaLocal(email?: string): Sessao {
  if (email === 'gestor@barca.com' || email === 'ceo@barca.com') {
    return { ambiente: ambienteLoja(), email, role: email === 'ceo@barca.com' ? 'ceo' : 'gestor', perfil: 'ADMIN' }
  }
  const ambiente = ambienteLoja()
  return { ambiente, role: ambiente === 'principal' ? 'ceo' : 'gestor', email: ambiente === 'principal' ? 'admin@barca.com' : 'teste@barca.com', perfil: 'ADMIN' }
}

async function sessaoGestor(email?: string): Promise<Sessao | null> {
  if (!supabase || !email) return null
  const { data, error } = await supabase.rpc('meu_ambiente')
  if (error) throw new Error(error.message)
  if (!data || data !== ambienteLoja()) return null
  const { data: role, error: falha } = await supabase.rpc('meu_papel')
  if (falha) throw new Error(falha.message)
  if (role !== 'ceo' && role !== 'gestor') return null
  return { email, role, ambiente: data, perfil: 'ADMIN' }
}

export async function login(email: string, senha: string): Promise<Sessao> {
  if (supabase) {
    const { data, error } = await supabase.auth.signInWithPassword({ email: email.trim(), password: senha })
    if (error) throw new Error('Não foi possível entrar. Verifique e-mail e senha.')
    const sessao = await sessaoGestor(data.user.email)
    if (sessao) return sessao
    await logout()
    throw new Error('Conta sem acesso de gestor neste ambiente.')
  }
  const conta = contaLocal(email.trim().toLowerCase())
  if (email.trim().toLowerCase() !== conta.email || senha !== 'admin123') {
    throw new Error('E-mail ou senha incorretos.')
  }
  window.sessionStorage.setItem(chaveAmbiente(chave), conta.email)
  return { ...conta }
}

export async function logout(): Promise<void> {
  if (supabase) {
    const { error } = await supabase.auth.signOut({ scope: 'local' })
    if (error) throw new Error(error.message)
    return
  }
  window.sessionStorage.removeItem(chaveAmbiente(chave))
}

export async function getSession(): Promise<Sessao | null> {
  if (supabase) {
    const { data, error } = await supabase.auth.getSession()
    if (error) throw new Error(error.message)
    return sessaoGestor(data.session?.user.email)
  }
  const conta = contaLocal(window.sessionStorage.getItem(chaveAmbiente(chave)) ?? undefined)
  return window.sessionStorage.getItem(chaveAmbiente(chave)) === conta.email ? { ...conta } : null
}

export async function exigirAdmin() {
  if (!(await getSession())) throw new Error('Entre com a conta do gestor.')
}
