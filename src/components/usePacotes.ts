import { useState } from 'react'
import type { Pedido } from '../types'

export function usePacotes(pedido?: Pedido) {
  const [divisoes, definir] = useState<Record<string, number[] | undefined>>(() => carregar(pedido))
  const [limpa, avisar] = useState('')
  function carregar(p?: Pedido) {
    return Object.fromEntries((p?.itens ?? []).map(l => [l.itemBarcaId, l.divisaoSeparacao]))
  }
  function atualizar(id: string, partes?: number[]) {
    definir(atual => ({ ...atual, [id]: partes }))
    if (partes || divisoes[id]) avisar(partes ? '' : id)
  }
  function iniciar(p?: Pedido) {
    definir(carregar(p))
    avisar('')
  }
  return { divisoes, atualizar, iniciar, limpa }
}

