import { useState } from 'react'
import { ajustarPendencia, definirPagamento } from '../services/storageService'
import { calcularAjuste, type ModoAjuste, type Pendencia } from '../utils/pendencias'
import { normalizarNome } from '../utils/entradas'
import { dinheiro } from '../utils/cliente'
import { formatarQuantidade } from '../utils/barcaCalculations'
import { fusoPedidos } from '../utils/localizador'

export function Pendencias({ lista, atualizar }: { lista: Pendencia[], atualizar: () => Promise<void> }) {
  const [busca, pesquisar] = useState('')
  const resultado = lista.filter(p => normalizarNome(p.nomeCliente).includes(normalizarNome(busca)))
  const total = resultado.reduce((s, p) => s + Math.round(p.valorFinal * 100), 0) / 100
  return <section className="grid gap-4">
    <div className="indicador">
      <h2>Total a receber{busca.trim() && ' na busca'}</h2>
      <strong>{dinheiro(total)}</strong>
      <small>{resultado.length} de {lista.length} pedidos em aberto · todas as barcas</small>
    </div>
    <label>Buscar cliente<input type="search" value={busca} onChange={e => pesquisar(e.target.value)}/></label>
    {!resultado.length && <p>{lista.length ? 'Nenhum cliente encontrado.' : 'Nenhuma pendência.'}</p>}
    <div className="grid items-start gap-4 md:grid-cols-2">
      {resultado.map(p => <Cobranca key={p.id} pedido={p} atualizar={atualizar}/>)}
    </div>
  </section>
}

function Cobranca({ pedido: p, atualizar }: { pedido: Pendencia, atualizar: () => Promise<void> }) {
  const [aberto, abrir] = useState(false)
  const [modo, escolher] = useState<ModoAjuste>('percentual')
  const [valor, digitar] = useState('')
  const [nota, anotar] = useState(p.observacaoPendencia ?? '')
  const [erro, avisar] = useState('')
  const [ocupado, bloquear] = useState(false)
  let previa
  try {
    previa = calcularAjuste(p.valorOriginal, modo, valor)
  } catch {
    previa = null
  }

  async function executar(acao: 'pagar' | 'restaurar' | 'ajustar') {
    if (acao === 'pagar' && !confirm('Confirmar recebimento de ' + dinheiro(p.valorFinal) + ' de ' + p.nomeCliente + '?')) return
    bloquear(true)
    avisar('')
    try {
      if (acao === 'pagar') await definirPagamento(p.id, 'pago')
      else {
        const ajuste = calcularAjuste(p.valorOriginal, acao === 'restaurar' ? 'original' : modo, valor)
        await ajustarPendencia(p.id, ajuste.valorFinal, nota)
      }
      abrir(false)
      digitar('')
      await atualizar()
    } catch (e) {
      avisar(e instanceof Error ? e.message : 'Falha ao atualizar a pendência.')
    } finally {
      bloquear(false)
    }
  }

  const adiado = p.statusPagamento === 'pagar_depois'
  return <article className={'produto grid min-w-0 gap-3' + (adiado ? ' adiado' : '')}>
    <div className="linha flex-wrap">
      <h3>{p.nomeCliente}</h3>
      <span className={'selo ' + (adiado ? 'PAGAR_DEPOIS' : 'pendente')}>{adiado ? 'Pagar depois' : 'Pendente'}</span>
    </div>
    <small>{p.barca} · {new Date(p.createdAt).toLocaleString('pt-BR', { timeZone: fusoPedidos })}</small>
    <ul className="text-sm">{p.itens.map((i, n) => <li key={n}>{formatarQuantidade(i.quantidade, i.unidade)} · {i.nome}</li>)}</ul>
    <div className="box grid gap-1">
      <div className="linha flex-wrap">Original <span>{dinheiro(p.valorOriginal)}</span></div>
      {p.jurosAplicado > 0 && <b className="text-amber-800">Acréscimo +{dinheiro(p.jurosAplicado)}</b>}
      <div className="linha flex-wrap verde">Valor atual <b>{dinheiro(p.valorFinal)}</b></div>
    </div>
    {p.observacaoPendencia && <p className="text-sm">{p.observacaoPendencia}</p>}
    <button disabled={ocupado} aria-expanded={aberto} onClick={() => abrir(!aberto)}>Redefinir valor / Juros</button>
    {aberto && <form className="grid min-w-0 gap-3" onSubmit={e => { e.preventDefault(); void executar('ajustar') }}>
      <label>Como calcular?
        <select className="block mt-1 p-3 w-full" value={modo} onChange={e => {
          escolher(e.target.value as ModoAjuste)
          digitar('')
        }}>
          <option value="percentual">Porcentagem (%)</option>
          <option value="fixo">Acréscimo fixo (R$)</option>
          <option value="final">Novo valor final (R$)</option>
        </select>
      </label>
      <label>{modo === 'percentual' ? 'Percentual sobre o original' : modo === 'fixo' ? 'Somar ao original (R$)' : 'Novo total (R$)'}
        <input required inputMode="decimal" value={valor} onChange={e => digitar(e.target.value)}/>
      </label>
      {previa && <b className="verde">Novo total · {dinheiro(previa.valorFinal)}</b>}
      <label>Observação opcional<input value={nota} onChange={e => anotar(e.target.value)}/></label>
      <button disabled={ocupado} className="acao">Salvar valor</button>
      <button disabled={ocupado} type="button" onClick={() => executar('restaurar')}>
        Continuar com o mesmo valor ({dinheiro(p.valorOriginal)})
      </button>
    </form>}
    {erro && <p role="alert">{erro}</p>}
    <button className="acao" disabled={ocupado} onClick={() => executar('pagar')}>Marcar como pago</button>
  </article>
}
