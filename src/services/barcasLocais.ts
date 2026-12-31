import { chaveAmbiente, lerLocal } from './ambiente.ts'
import { acesso, esquecerPedido, revogarTokenLocal } from './acessoPedido.ts'
import type { Barca } from '../types/index.ts'

export const STORAGE_KEY = 'barca-saas-frios-v3'
export const PARALELAS = STORAGE_KEY + '-paralelas'
export function paralelas(): Barca[] {
  return JSON.parse(lerLocal(PARALELAS) ?? '[]')
}
export function outras(id: string) {
  let principal: Barca | null
  try { principal = JSON.parse(lerLocal(STORAGE_KEY) ?? 'null') }
  catch (cause) { throw new Error('Dados locais inválidos. O conteúdo original foi preservado.', { cause }) }
  return [...(principal ? [principal] : []), ...paralelas()].filter(b => b.id !== id)
}

export function gravarAtiva(barca: Barca) {
  const principal = JSON.parse(lerLocal(STORAGE_KEY) ?? 'null')
  const atual = { ...barca, gramasLivres: true }
  delete atual.barcasAbertas
  delete atual.barcasFechadas
  delete atual.totalReservado
  if (!principal || principal.id === barca.id) {
    window.localStorage.setItem(chaveAmbiente(STORAGE_KEY), JSON.stringify(atual))
  } else {
    window.localStorage.setItem(chaveAmbiente(PARALELAS), JSON.stringify([...paralelas().filter(b => b.id !== barca.id), atual]))
  }
}

export const HISTORICO = STORAGE_KEY + '-historico'
export function historico(): Barca[] {
  return JSON.parse(lerLocal(HISTORICO) ?? '[]')
}

export function barcasLocais() {
  const arquivos = historico()
  return [...outras(''), ...arquivos]
}

export function desvincularClienteLocal(cliente: string) {
  const arquivos = historico()
  for (const b of [...outras(''), ...arquivos]) {
    const vinculados = b.pedidos.filter(p => p.clienteId === cliente)
    if (!vinculados.length) continue
    for (const p of vinculados) {
      delete p.clienteId
      if (acesso(b.id).id === p.id) esquecerPedido(b.id)
      revogarTokenLocal(p.id)
    }
    if (b.status !== 'ENCERRADA') gravarAtiva(b)
  }
  window.localStorage.setItem(chaveAmbiente(HISTORICO), JSON.stringify(arquivos))
}
