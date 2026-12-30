import type { Pedido } from '../types'

export const fusoPedidos = 'America/Sao_Paulo'
const calendario = new Intl.DateTimeFormat('sv-SE', {
  timeZone: fusoPedidos, year: 'numeric', month: '2-digit', day: '2-digit',
})

export function diaPedido(iso: string) {
  return calendario.format(new Date(iso))
}

export function localizador(p: Pick<Pedido, 'numeroPedido' | 'dataPedido' | 'createdAt'>) {
  const dia = (p.dataPedido ?? diaPedido(p.createdAt)).split('-').reverse().join('/')
  return (p.numeroPedido ? 'Pedido #' + p.numeroPedido : 'Pedido') + ' · ' + dia
}

// Migração do histórico local. Cancelamentos não liberam números.
export function numerarPedidos(pedidos: Pedido[]) {
  const ultimos = new Map<string, number>()
  const pendentes: Pedido[] = []
  for (const p of pedidos) {
    p.dataPedido ??= diaPedido(p.createdAt)
    if (!p.numeroPedido) pendentes.push(p)
    else ultimos.set(p.dataPedido, Math.max(ultimos.get(p.dataPedido) ?? 0, p.numeroPedido))
  }
  pendentes.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id.localeCompare(b.id))
  for (const p of pendentes) {
    const dia = p.dataPedido!
    p.numeroPedido = (ultimos.get(dia) ?? 0) + 1
    ultimos.set(dia, p.numeroPedido)
  }
  for (const p of pedidos) {
    p.numeroPedidoDia = p.numeroPedido
    p.codigoPedido = p.dataPedido!.replaceAll('-', '') + '-' + p.numeroPedido
  }
}
