import { useState, type FormEvent } from 'react'
import type { Barca, ResumoAtiva, UnidadeMedida } from '../types'
import { caminhoBarca, linkBarca } from '../services/ambiente'
import { adicionarEncomenda, liberarPagamentos } from '../services/storageService'

const quantidade = (v = 0) => v.toLocaleString('pt-BR', { maximumFractionDigits: 3 })
const progresso = (b: ResumoAtiva) => (b.totalReservado ?? 0) / (b.metaTotal || 1)
const fracao = (b: ResumoAtiva) => quantidade(b.totalReservado) + ' / ' + quantidade(b.metaTotal)



export function Barcas({ b, painel }: { b: Barca, painel?: {
  ambiente: string, aba: number, criar: () => void, atualizar: (b: Barca) => void
} }) {
  const [aviso, informar] = useState('')
  const [ocupado, bloquear] = useState(false)
  const abertas = b.barcasAbertas ?? [b]
  const lista = painel ? [...abertas, ...(b.barcasFechadas ?? [])] : abertas
  const mostrar = painel || abertas.length > 1 || (b.status === 'FECHADA' && abertas.length > 0)
  const reserva = b.pagamentosLiberados === false
  if (!mostrar && b.tipo !== 'meta') return null

  async function liberar() {
    if (!painel || !confirm('Liberar pagamentos de ' + b.titulo + ' para todos os clientes?')) return
    bloquear(true)
    try {
      painel.atualizar(await liberarPagamentos(b.id))
      informar('Pagamentos liberados.')
    } catch (erro) {
      informar(erro instanceof Error ? erro.message : 'Erro ao liberar pagamentos.')
    } finally { bloquear(false) }
  }

  return <section aria-label="Barcas" className="grid min-w-0 gap-3 my-4">
    {mostrar && <>
      <div className="linha flex-wrap gap-2">
        <b>{painel ? 'Suas barcas' : 'Barcas rolando agora'}</b>
        {painel && <button className="acao" onClick={painel.criar}>+ Nova barca</button>}
      </div>
      <div className="grid gap-2" style={{gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,9rem),1fr))'}}>
        {lista.map(i => <a key={i.id} href={caminhoBarca(i.id,painel?.aba)}
          aria-current={i.id === b.id ? 'page' : undefined}
          className={'grid min-w-0 gap-1 rounded-2xl border p-3 wrap-anywhere text-sm ' +
            (i.id === b.id ? 'bg-emerald-50 border-emerald-600 text-emerald-950' : 'bg-white border-slate-200 text-slate-700')}>
          <strong>{i.titulo}</strong>
          <small>{i.status === 'FECHADA' && 'Fechada · '}{i.tipo === 'meta'
            ? painel ? '🎯 Meta ' + fracao(i) : '🎯 Por meta — ' + Math.floor(progresso(i)*100) + '%'
            : 'Prazo' + (i.encerramentoEm ? ' · ' + new Date(i.encerramentoEm).toLocaleDateString('pt-BR') : '')}</small>
        </a>)}
      </div>
    </>}
    {b.tipo === 'meta' && <div className="produto grid gap-2 min-w-0">
      <strong>{reserva ? 'Só sai quando bater a meta de ' + quantidade(b.metaTotal) : 'Pagamentos liberados'}</strong>
      <progress aria-label="Reservado" className="w-full accent-emerald-700" max={1} value={Math.min(1,progresso(b))}/>
      <small>Reservado · {fracao(b)}</small>
      {reserva && painel && <button className={progresso(b)>=1 ? 'acao' : 'alternativa'} disabled={ocupado} onClick={liberar}>
        Liberar pagamentos</button>}
    </div>}
    {painel && <button className="alternativa" onClick={async () => {
      const url = linkBarca(painel.ambiente,b.id)
      try { await navigator.clipboard.writeText(url); informar('Link copiado!') }
      catch { prompt('Copie o link desta barca',url) }
    }}>Copiar link desta barca</button>}
    {aviso && <small role="status">{aviso}</small>}
  </section>
}

export function Encomenda({ barca, atualizar }: {barca: Barca, atualizar: (b: Barca) => void}) {
  const [erro, avisar] = useState('')
  const [ocupado, bloquear] = useState(false)
  async function incluir(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = e.currentTarget
    const d = new FormData(form)
    bloquear(true)
    avisar('')
    try {
      atualizar(await adicionarEncomenda(barca.id, String(d.get('nome')).trim(), d.get('unidade') as UnidadeMedida,
        Number(d.get('preco')), Number(d.get('passo'))))
      form.reset()
    } catch (e) { avisar(e instanceof Error ? e.message : 'Confira os dados.') }
    finally { bloquear(false) }
  }
  return <form className="produto campos" onSubmit={incluir}>
    <h2 className="col-span-full">Produto sob encomenda</h2>
    <small className="col-span-full">Não movimenta o estoque permanente.</small>
    <label>Nome<input name="nome" required/></label>
    <label>Unidade<select name="unidade">{['un','kg','g','l','ml','cx','pct'].map(u=><option key={u}>{u}</option>)}</select></label>
    <label>Preço por unidade (R$)<input type="number" name="preco" min="0" step="0.01" required/></label>
    <label>Passo<input type="number" name="passo" min="0.001" step="0.001" defaultValue="1" required/></label>
    {erro && <p role="alert">{erro}</p>}
    <button className="acao col-span-full" disabled={ocupado}>Adicionar encomenda</button>
  </form>
}
