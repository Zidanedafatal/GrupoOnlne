import type { Barca } from '../types/index.ts'
import { centavos, resumirPix } from './barcaCalculations.ts'

function resultado(receita: number, custo: number, pedidos: number, incompleto: boolean, estimado: boolean) {
  const lucro = receita - custo
  return { receita, custo, pedidos, lucro, margem: receita ? lucro / receita * 100 : 0, incompleto, estimado }
}

// Valores em centavos. Rateia ajustes do pedido sem incluir entrega no ranking.
export function apurar(b: Barca) {
  let receita = 0, custo = 0, pedidos = 0, incompleto = false, estimado = false
  const custos = new Map(b.custosPedido?.map(c => [c.pedidoId + ':' + c.itemBarcaId, c]))
  const produtos = new Map<string, { nome: string, lucro: number }>()
  for (const p of b.pedidos) {
    if (p.status !== 'PAGO') continue
    const resumo = resumirPix(p, b)
    const total = Math.round((p.valorFinal ?? p.valorPix ?? resumo.totalComDesconto) * 100)
    receita += total
    pedidos++
    const mercadorias = Math.max(0, total - Math.round((p.valorEntrega ?? 0) * 100))
    let saldo = mercadorias
    let base = resumo.linhas.reduce((s, l) => s + Math.round(l.subtotal * 100), 0)
    for (const l of resumo.linhas) {
      const peso = Math.round(l.subtotal * 100)
      const valor = base ? Math.round(saldo * peso / base) : 0
      saldo -= valor
      base -= peso
      const item = custos.get(p.id + ':' + l.itemBarcaId)
      if (item?.estimado) estimado = true
      if (!item || !item.quantidadeBasePreco || item.precoCusto == null) {
        incompleto = true
        continue
      }
      const gasto = centavos(l.quantidade, item.quantidadeBasePreco, item.precoCusto)
      custo += gasto
      const id = item.produtoId ?? l.itemBarcaId
      const produto = produtos.get(id) ?? { nome: l.nome, lucro: 0 }
      produto.lucro += valor - gasto
      produtos.set(id, produto)
    }
  }
  return { ...resultado(receita, custo, pedidos, incompleto, estimado), produtos, id: b.id, titulo: b.titulo,
    data: b.encerradaEm ?? b.updatedAt }
}

export type Apuracao = ReturnType<typeof apurar>

export function consolidar(barcas: Apuracao[]) {
  const produtos = new Map<string, { nome: string, lucro: number }>()
  let receita = 0, custo = 0, pedidos = 0
  for (const b of barcas) {
    receita += b.receita
    custo += b.custo
    pedidos += b.pedidos
    for (const [id, p] of b.produtos) {
      produtos.set(id, { nome: p.nome, lucro: p.lucro + (produtos.get(id)?.lucro ?? 0) })
    }
  }
  return { ...resultado(receita, custo, pedidos, barcas.some(b => b.incompleto), barcas.some(b => b.estimado)),
    ticket: pedidos ? receita / pedidos : 0,
    top: [...produtos.values()].filter(p => p.lucro > 0).sort((a,b) => b.lucro - a.lucro).slice(0,3) }
}
