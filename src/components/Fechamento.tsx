import { dinheiro } from '../utils/cliente'

interface Props {
  subtotal: number
  entrega: number
  total: number
  totalAjustado?: number
  titulo?: string
  admin?: boolean
}

export function Fechamento({ subtotal, entrega, total, totalAjustado, titulo = 'Total com entrega', admin }: Props) {
  return <div className="box grid gap-1 text-sm">
    <div className="linha">{admin ? 'Itens' : 'Subtotal dos itens'}<span>{dinheiro(subtotal)}</span></div>
    <div className="linha">Entrega<span>{entrega ? dinheiro(entrega) : 'Grátis'}</span></div>
    {totalAjustado !== undefined && totalAjustado !== total &&
      <div className="linha">Ajuste<span>{dinheiro(totalAjustado - total)}</span></div>}
    <div className="linha flex-wrap border-t border-emerald-900/15 mt-1 pt-2">
      <b>{titulo}</b><strong className="verde">{dinheiro(totalAjustado ?? total)}</strong>
    </div>
    {!admin && <small>A entrega é fixa por pedido. O desconto da meta vale só para os itens.</small>}
  </div>
}
