import { ambienteLoja, chaveAmbiente, lerLocal, urlLoja } from './ambiente.ts'
import { isSupabaseConfigured } from './supabaseClient.ts'

const projeto = isSupabaseConfigured ? import.meta.env.VITE_SUPABASE_URL : 'local'
const prefixo = 'barca-pedido:' + projeto + ':'
const memoria = new Map<string, string>()

function ler(chave: string, sessao = false) {
  try {
    if (sessao) return ambienteLoja() === 'principal' ? window.sessionStorage.getItem(chave) ?? undefined : undefined
    return lerLocal(chave) ?? undefined
  } catch {
    return memoria.get(chaveAmbiente(chave))
  }
}

function salvar(chave: string, valor: string) {
  chave = chaveAmbiente(chave)
  memoria.set(chave, valor)
  try { window.localStorage.setItem(chave, valor) } catch { /* Somente memória nesta aba. */ }
}

// undefined indica ausência de link. null indica um link malformado.
export function tokenLink(): string | null | undefined {
  const query = new URLSearchParams(window.location?.search)
  const hash = new URLSearchParams(window.location?.hash?.slice(1))
  const valores = [...query.getAll('pedido'), ...hash.getAll('pedido')]
  if (!valores.length) return undefined
  return valores.length === 1 && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(valores[0])
    ? valores[0].toLowerCase() : null
}

export function limparLink() {
  if (tokenLink() === undefined || !window.history) return
  const url = new URL(window.location.href)
  url.searchParams.delete('pedido')
  const hash = new URLSearchParams(url.hash.slice(1))
  if (hash.has('pedido')) {
    hash.delete('pedido')
    url.hash = hash.toString()
  }
  window.history.replaceState(window.history.state, '', url.href)
}

export function acesso(barcaId = ler(prefixo + 'ultima')) {
  const id = ler(prefixo + barcaId + ':id') ?? ler('barca-pix', true)
  const token = ler(prefixo + barcaId + ':token') ?? ler('barca-token:' + projeto, true)
  return { id, token }
}

export function lembrarPedido(barcaId: string, id: string, token: string) {
  salvar(prefixo + 'ultima', barcaId)
  salvar(prefixo + barcaId + ':id', id)
  salvar(prefixo + barcaId + ':token', token)
}

export function tokenLocal(id: string) {
  return ler(prefixo + 'local:' + id)
}

export function revogarTokenLocal(id: string) {
  salvar(prefixo + 'local:' + id, crypto.randomUUID())
}

export function registrarLocal(barcaId: string, id: string) {
  const token = crypto.randomUUID()
  salvar(prefixo + 'local:' + id, token)
  lembrarPedido(barcaId, id, token)
}

export function linkPedido(barcaId: string, pedidoId?: string) {
  const { id, token } = acesso(barcaId)
  if (!token || (pedidoId && pedidoId !== id)) throw new Error('Link indisponível neste dispositivo.')
  const url = new URL(urlLoja(ambienteLoja()))
  url.searchParams.set('pedido', token)
  return url.href
}

export function esquecerPedido(barcaId: string) {
  const chaves = [prefixo + barcaId + ':id', prefixo + barcaId + ':token']
  if (ler(prefixo + 'ultima') === barcaId) chaves.push(prefixo + 'ultima')
  for (const chave of chaves) {
    memoria.delete(chaveAmbiente(chave))
    try {
      window.localStorage.removeItem(chaveAmbiente(chave))
      if (ambienteLoja() === 'principal') window.localStorage.removeItem(chave)
    } catch { /* Sem acesso ao armazenamento. */ }
  }
  if (ambienteLoja() !== 'principal') return
  try {
    window.sessionStorage.removeItem('barca-pix')
    window.sessionStorage.removeItem('barca-token:' + projeto)
  } catch { /* Sessão indisponível. */ }
}
