import type { CompraCliente } from '../services/clientes.ts'
import { normalizarNome } from './entradas.ts'

export function resumoCliente(pedidos: CompraCliente[]) {
  const pagos = pedidos.filter(p => p.status === 'PAGO')
  const centavos = pagos.reduce((s,p) => s + Math.round(p.total * 100), 0)
  const produtos = new Map<string, { nome: string, frequencia: number }>()
  for (const p of pagos) {
    // Uma ocorrência por pedido evita comparar diretamente gramas com unidades.
    const vistos = new Set<string>()
    for (const item of p.itens) {
      const chave = normalizarNome(item.nome)
      if (vistos.has(chave)) continue
      vistos.add(chave)
      const produto = produtos.get(chave) ?? { nome: item.nome, frequencia: 0 }
      produto.frequencia++
      produtos.set(chave, produto)
    }
  }
  const ranking = [...produtos.values()]
    .sort((a,b) => b.frequencia - a.frequencia || a.nome.localeCompare(b.nome,'pt-BR')).slice(0,5)
  return { total: centavos / 100, pagos: pagos.length, ticket: pagos.length ? centavos / 100 / pagos.length : 0, ranking }
}
