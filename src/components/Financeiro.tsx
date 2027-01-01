import { useMemo, useState } from 'react'
import type { ResumoBarcaEncerrada } from '../types'
import { useResultados } from './useResultados'
import { dinheiro } from '../utils/cliente'
import { consolidar, type Apuracao } from '../utils/financeiro'

const reais = (n: number) => dinheiro(n / 100)
const percentual = (n: number) => n.toLocaleString('pt-BR', { maximumFractionDigits: 2 }) + '%'
const mes = new Intl.DateTimeFormat('pt-BR', { month: '2-digit', year: 'numeric', timeZone: 'America/Sao_Paulo' })

export function Lucro({ valor, falha }: { valor?: Apuracao, falha: boolean }) {
  if (!valor) return <small>{falha ? 'Lucro indisponível' : 'Calculando lucro…'}</small>
  if (valor.incompleto) return <small>Lucro e margem indisponíveis por falta de custo no estoque.</small>
  return <p>Lucro líquido{valor.estimado && ' estimado'} <b>{reais(valor.lucro)}</b> · Margem <b>{percentual(valor.margem)}</b></p>
}

export function Financeiro({ lista }: { lista: ResumoBarcaEncerrada[] }) {
  const [filtro, selecionar] = useState(0)
  const [atual] = useState(() => mes.format(new Date()))
  const periodo = useMemo(() => {
    const ordenadas = [...lista].sort((a,b) => Date.parse(b.encerradaEm) - Date.parse(a.encerradaEm))
    return filtro === 0 ? ordenadas.slice(0,7) : filtro === 1
    ? ordenadas.filter(b => mes.format(new Date(b.encerradaEm)) === atual) : ordenadas
  }, [lista, filtro, atual])
  return <section className="grid gap-4">
    <h2>Financeiro</h2>
    <small>Pedidos pagos de barcas encerradas. Faturamento inclui entrega. Lucro líquido = faturamento menos o custo dos produtos registrado no pedido. Outras despesas não são descontadas.</small>
    <div className="flex flex-wrap gap-2">
      {['Últimas 7 barcas', 'Este mês', 'Tudo'].map((nome,i) =>
        <button key={nome} aria-pressed={i === filtro} onClick={() => selecionar(i)}>{nome}</button>)}
    </div>
    {periodo.length ? <Painel key={filtro} lista={periodo}/> : <p>Nenhuma barca encerrada neste período.</p>}
  </section>
}

function Painel({ lista }: { lista: ResumoBarcaEncerrada[] }) {
  const { dados, falha } = useResultados(lista)
  if (falha) return <p role="alert">Não foi possível carregar o financeiro.</p>
  const barcas = lista.map(b => dados[b.id])
  if (barcas.some(b => !b)) return <p role="status">Calculando resultados…</p>
  const r = consolidar(barcas)
  const maximo = Math.max(1, ...barcas.filter(b => !b.incompleto).map(b => Math.abs(b.lucro)))
  const cards = {
    Faturamento: reais(r.receita), 'Custo dos produtos': r.incompleto ? '—' : reais(r.custo),
    'Lucro líquido': r.incompleto ? '—' : reais(r.lucro), 'Margem': r.incompleto ? '—' : percentual(r.margem),
    'Total de pedidos': r.pedidos, 'Ticket médio': reais(r.ticket),
  }
  return <>
    {r.estimado && !r.incompleto && <p className="aviso">O período inclui custos estimados na migração de pedidos antigos.</p>}
    {r.incompleto && <p className="aviso">Há produtos sem custo correspondente. Totais de custo, lucro, margem e ranking indisponíveis.</p>}
    <dl className="grid grid-cols-2 gap-2 md:grid-cols-3">
      {Object.entries(cards).map(([nome, valor]) => <div className="indicador min-w-0" key={nome}>
        <dt className="text-sm">{nome}</dt><dd><strong>{valor}</strong></dd>
      </div>)}
    </dl>
    <h3>Lucro e margem por barca</h3>
    {barcas.map(b => <article key={b.id} className="produto grid gap-2">
      <b>{b.titulo} · {new Date(b.data).toLocaleDateString('pt-BR')}</b>
      <Lucro valor={b} falha={false}/>
      {!b.incompleto && <div className="rounded-full bg-slate-100">
        <div className={'h-2 rounded-full ' + (b.lucro < 0 ? 'bg-red-600' : 'bg-emerald-700')}
          style={{ width: Math.abs(b.lucro) / maximo * 100 + '%' }}/>
      </div>}
    </article>)}
    {!r.incompleto && <section className="produto grid gap-3">
      <h3>Top 3 produtos por lucro</h3>
      {r.top.map((p,i) => <p key={i} className="flex justify-between gap-2"><span>{i+1}. {p.nome}</span><b>{reais(p.lucro)}</b></p>)}
      {!r.top.length && <small>Nenhum produto com lucro no período.</small>}
    </section>}
  </>
}
