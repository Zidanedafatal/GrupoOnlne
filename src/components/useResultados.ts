import { useEffect, useState } from 'react'
import { lerBarcaEncerrada } from '../services/storageService'
import type { Barca, ResumoBarcaEncerrada } from '../types'
import { apurar, type Apuracao } from '../utils/financeiro'

export function useResultados(lista?: ResumoBarcaEncerrada[]) {
  const [dados, definir] = useState<Record<string, Apuracao>>({})
  const [falha, avisar] = useState(false)
  useEffect(() => {
    if (!lista?.length) return
    let ativo = true
    async function carregar(barcas: ResumoBarcaEncerrada[]) {
      avisar(false)
      // Limita as consultas simultâneas e descarta os detalhes após o cálculo.
      for (let i = 0; ativo && i < barcas.length; i += 4) {
        const lote = await Promise.all(barcas.slice(i, i + 4).map(async b => {
          const resultado = apurar(await lerBarcaEncerrada(b.id))
          return [b.id, resultado] as const
        }))
        if (ativo) definir(d => ({ ...d, ...Object.fromEntries(lote) }))
      }
    }
    carregar(lista).catch(() => { if (ativo) avisar(true) })
    return () => { ativo = false }
  }, [lista])
  function atualizar(b: Barca) {
    definir(d => ({ ...d, [b.id]: apurar(b) }))
  }
  return { dados, falha, atualizar }
}

