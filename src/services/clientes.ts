import { ambienteLoja, chaveAmbiente } from './ambiente.ts'
import { exigirAdmin } from './authService.ts'
import { supabase } from './supabaseClient.ts'
import { doBanco } from './supabaseMapping.ts'

export type StatusCliente = 'pendente' | 'aprovado' | 'bloqueado'
export type Cliente = { id: string, nome: string, whatsapp: string, status: StatusCliente, enderecoPadrao?: string }
export type ContaCliente = Cliente & { sessao?: string }
export type AcaoCliente = 'listar' | 'aprovado' | 'bloqueado' | 'resetar'
export const chaveSessao = () => chaveAmbiente('cliente:' + (import.meta.env?.VITE_SUPABASE_URL ?? 'local'))
export const sessaoCliente = () => localStorage.getItem(chaveSessao())

export function normalizarWhatsApp(valor: string) {
  const d = valor.replace(/\D/g, '')
  const numero = d.length <= 11 ? '55' + d : d
  if (!/^55[1-9]\d{9,10}$/.test(numero)) throw new Error('Informe o WhatsApp com DDD.')
  return numero
}

// Somente para a demonstração sem Supabase.
type Registro = ContaCliente & { hash: string }
const chaveLocal = () => chaveAmbiente('clientes-demo')
const registros = (): Registro[] => JSON.parse(localStorage.getItem(chaveLocal()) ?? '[]')
const salvar = (lista: Registro[]) => localStorage.setItem(chaveLocal(), JSON.stringify(lista))
async function hashPin(pin: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pin))
  return Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2,'0')).join('')
}

export function clienteLocal() {
  if (typeof localStorage === 'undefined') return
  const token = sessaoCliente()
  return token ? registros().find(c => c.sessao === token && c.status === 'aprovado') : undefined
}

export function atualizarEnderecoLocal(endereco?: string) {
  if (typeof localStorage === 'undefined' || !endereco) return
  const lista = registros()
  const conta = lista.find(c => c.sessao && c.sessao === sessaoCliente() && c.status === 'aprovado')
  if (conta && endereco && endereco !== conta.enderecoPadrao) {
    conta.enderecoPadrao = endereco
    salvar(lista)
  }
}

export async function acessar(acao: 'cadastrar' | 'entrar' | 'status' | 'sair', sessao?: string,
  telefone?: string, pin?: string, nome?: string): Promise<ContaCliente | null> {
  if (supabase) {
    const { data, error } = await supabase.rpc('acesso_cliente', {
      p_ambiente: ambienteLoja(), acao, telefone, pin, nome_cliente: nome, sessao,
    })
    if (error) throw new Error(error.message)
    return doBanco(data)
  }
  const hash = pin && await hashPin(pin)
  const lista = registros()
  let c = lista.find(c => sessao ? c.sessao === sessao : c.whatsapp === telefone)
  if (acao === 'cadastrar' && nome && telefone && hash) {
    if (c) throw new Error('WhatsApp já cadastrado. Use Entrar.')
    c = { id: crypto.randomUUID(), nome, whatsapp: telefone, hash, status: 'pendente' }
    lista.push(c)
  }
  if (!c || (acao === 'entrar' && c.hash !== hash)) return null
  if (acao !== 'status') {
    c.sessao = acao === 'sair' || c.status === 'bloqueado' ? undefined : crypto.randomUUID()
    salvar(lista)
  }
  const { id, whatsapp, status, enderecoPadrao } = c
  return { id, nome: c.nome, whatsapp, status, enderecoPadrao, sessao: c.sessao }
}

export async function gerirClientes(acao: AcaoCliente = 'listar', cliente?: string, pin?: string): Promise<Cliente[]> {
  if (supabase) {
    const { data, error } = await supabase.rpc('gerir_clientes', { acao, cliente, pin })
    if (error) throw new Error(error.message)
    return doBanco(data)
  }
  await exigirAdmin()
  const lista = registros()
  if (acao !== 'listar') {
    const c = lista.find(c => c.id === cliente)
    if (!c) throw new Error('Cliente indisponível.')
    if (acao === 'resetar' && pin && /^\d{4}$/.test(pin)) c.hash = await hashPin(pin)
    else if (acao !== 'resetar') c.status = acao
    else throw new Error('Informe um PIN de 4 dígitos.')
    if (acao !== 'aprovado') delete c.sessao
    salvar(lista)
  }
  return lista.map(({ id, nome, whatsapp, status }) => ({ id, nome, whatsapp, status })).reverse()
}
