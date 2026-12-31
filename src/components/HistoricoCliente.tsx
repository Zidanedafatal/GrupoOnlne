import { useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { historicoCliente, type HistoricoCliente } from '../services/clientes'
import { dinheiro, telefone } from '../utils/cliente'
import { formatarQuantidade } from '../utils/barcaCalculations'
import { resumoCliente } from '../utils/historicoCliente'

const situacoes = {
  PAGO: 'Pago', CANCELADO: 'Cancelado', AGUARDANDO_PIX: 'Aguardando Pix',
  AGUARDANDO_CONFIRMACAO: 'Aguardando confirmação',
}

export function DetalhesCliente({ id, fechar }: { id: string, fechar: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [cliente, definir] = useState<HistoricoCliente>()
  const [erro, avisar] = useState('')
  useEffect(() => {
    const modal = dialog.current!
    modal.showModal()
    let ativo = true
    historicoCliente(id).then(c => { if (ativo) definir(c) })
      .catch(e => { if (ativo) avisar(e.message) })
    return () => { ativo = false; modal.close() }
  }, [id])

  return <dialog ref={dialog} aria-labelledby="titulo-cliente" onCancel={fechar} className="overflow-y-auto">
    <div className="linha mb-4">
      <h2 id="titulo-cliente">Dados e histórico</h2>
      <button onClick={fechar} aria-label="Fechar histórico"><X size={20}/></button>
    </div>
    {erro ? <p role="alert">{erro}</p> : cliente ? <Dados cliente={cliente}/> : <p role="status">Consultando histórico…</p>}
  </dialog>
}

function Dados({ cliente }: { cliente: HistoricoCliente }) {
  const { pedidos } = cliente
  const { total, pagos, ticket, ranking } = resumoCliente(pedidos)
  return <div className="grid min-w-0 gap-5">
    <section className="grid gap-1">
      <h3>{cliente.nome}</h3>
      <p>{telefone(cliente.whatsapp)}</p>
      <small className="mt-1">Endereço salvo</small>
      <p className="whitespace-pre-line text-sm">{cliente.enderecoPadrao || 'Nenhum endereço salvo.'}</p>
    </section>
    {!pedidos.length ? <p className="rounded-xl bg-slate-50 p-4">Este cliente ainda não fez pedidos. As compras aparecerão aqui.</p> : <>
      <section className="rounded-2xl bg-emerald-950 p-4 text-white">
        <p className="text-sm">Total gasto</p>
        <strong className="block mt-1 text-2xl">{dinheiro(total)}</strong>
        <dl className="mt-3 grid grid-cols-2 gap-3 border-t border-white/20 pt-3 text-sm">
          <div><dt>Pedidos</dt><dd className="font-semibold">{pedidos.length} · {pagos} {pagos === 1 ? 'pago' : 'pagos'}</dd></div>
          <div><dt>Ticket médio</dt><dd className="font-semibold">{dinheiro(ticket)}</dd></div>
        </dl>
        <p className="mt-2 text-xs text-emerald-100">Gasto e ticket consideram apenas pedidos pagos.</p>
      </section>
      {ranking.length > 0 && <section className="grid gap-3">
        <h3>O que mais comprou</h3>
        {ranking.map(p => <div key={p.nome}>
          <div className="linha text-sm"><b>{p.nome}</b><span className="shrink-0">{p.frequencia} {p.frequencia === 1 ? 'compra' : 'compras'}</span></div>
          <div className="mt-1 h-2 rounded-full bg-emerald-50">
            <div className="h-full rounded-full bg-emerald-600" style={{ width: p.frequencia / ranking[0].frequencia * 100 + '%' }}/>
          </div>
        </div>)}
      </section>}
      <section>
        <h3>Últimas compras</h3>
        {pedidos.slice(0,5).map(p => <article className="border-b border-slate-200 py-3 text-sm" key={p.id}>
          <div className="linha flex-wrap">
            <time dateTime={p.createdAt}>{new Date(p.createdAt).toLocaleDateString('pt-BR')}</time>
            <b>{dinheiro(p.total)}</b>
          </div>
          <span className={'selo my-2 ' + p.status}>{situacoes[p.status]}</span>
          <ul>{p.itens.map((i,k) => <li key={k}>{formatarQuantidade(i.quantidade,i.unidade)} · {i.nome}</li>)}</ul>
        </article>)}
      </section>
    </>}
  </div>
}
