import { instrucaoSeparacao } from '../utils/barcaCalculations'
import { Observacao } from './Observacao'
import { localizador } from '../utils/localizador'
import { useState } from 'react'
import { CopiarLista } from './CopiarLista'
import { ChevronDown, MapPin, ClipboardList, MessageCircle, ShoppingBag, ShoppingCart } from 'lucide-react'
import type { AcaoChecklist, Barca } from '../types'
import { atualizarChecklist } from '../services/storageService'
import { formatarQuantidade, resumirRodada, textoListaCompras, textoListaSeparacao } from '../utils/barcaCalculations'
import { dinheiro } from '../utils/cliente'

export function ListaCompras({ barca, atualizar, abrirEnderecos }: { barca: Barca, atualizar: (b: Barca) => void, abrirEnderecos?: () => void }) {
  const [aberto, alternar] = useState(() => window.matchMedia('(min-width: 768px)').matches)
  const arquivo = barca.status === 'ENCERRADA'
  const [incluir, filtrar] = useState<boolean | 'todos'>(false)
  const [incluirTotal, incluirValores] = useState(false)
  const [mostrarLista, mostrar] = useState(false)
  const [erro, avisar] = useState('')
  const rodada = resumirRodada(barca, incluir)
  const { produtos, pedidos, separados, comprados } = rodada
  const separacao = mostrarLista ? textoListaSeparacao(rodada, incluirTotal) : ''
  const texto = textoListaCompras(barca.titulo, rodada)

  async function marcar(acao: AcaoChecklist) {
    try {
      atualizar(await atualizarChecklist(barca.id, acao))
      avisar('')
    } catch (e) {
      avisar(e instanceof Error ? e.message : 'Não foi possível salvar a marcação.')
    }
  }

  return <section className="rodada">
    <h2>Lista de compras e separação</h2>
    <div className="grid gap-2 my-4 sm:grid-cols-3" role="group" aria-label="Pedidos incluídos">
      <button className="flex-1" aria-pressed={!incluir} onClick={() => filtrar(false)}>Apenas pagos</button>
      <button className="flex-1" aria-pressed={incluir === true} onClick={() => filtrar(true)}>Pagos + Aguardando confirmação</button>
      <button aria-pressed={incluir === 'todos'} onClick={() => filtrar('todos')}>Toda a lista (com anotados)</button>
    </div>
    <dl className="resumo-rodada">
      <div><dt>Clientes</dt><dd>{rodada.clientes}</dd></div>
      <div><dt>Produtos</dt><dd>{produtos.length}</dd></div>
      <div><dt>Total estimado</dt><dd>{dinheiro(rodada.total)}</dd></div>
    </dl>
    <small>Estimativa de compras somente dos produtos, sem entrega.</small>
    {erro && <p className="aviso" role="alert">{erro}</p>}
    {!pedidos.length ? <p className="produto mt-5">Nenhum pedido neste filtro.</p> :
      <div className="grid gap-6 mt-6 items-start lg:grid-cols-2">
        <section className="min-w-0">
          <h3><button className="w-full" aria-expanded={aberto} onClick={() => alternar(!aberto)}>
            <span className={(aberto ? 'flex' : 'hidden md:flex') + ' items-center gap-2'}><ShoppingCart/>O que comprar hoje</span>
            {!aberto && <span className="sr-only md:hidden">O que comprar hoje</span>}
            <span className={aberto ? 'hidden md:inline ml-auto' : 'md:ml-auto'}>{produtos.length} {produtos.length === 1 ? 'produto' : 'produtos'} · {dinheiro(rodada.total)}</span>
            <ChevronDown className={aberto ? 'rotate-180' : ''}/>
          </button></h3>
          <div hidden={!aberto}>
          <small aria-live="polite">{comprados} de {produtos.length} {produtos.length === 1 ? 'produto' : 'produtos'} no carrinho</small>
          <progress aria-label="Compras" max={produtos.length} value={comprados}/>
          <div className="produto my-4">
            {produtos.map(i => <label className="marcacao" key={i.itemBarcaId}>
              <input type="checkbox" disabled={arquivo} checked={i.comprado} onChange={e => marcar({
                tipo: 'compra', id: i.itemBarcaId, quantidade: i.quantidade, incluir, marcado: e.target.checked,
              })}/>
              <span className="flex-1">
                <span className="conteudo"><b>{formatarQuantidade(i.quantidade, i.unidade)}</b> {i.nome}</span>
                <span className={'selo ' + (i.atingiuMeta ? '' : 'AGUARDANDO_PIX')}>
                  {i.atingiuMeta ? 'Meta batida' : 'Meta em andamento'}
                </span>
              </span>
              <span className="font-semibold">{dinheiro(i.valorTotal)}</span>
            </label>)}
          </div>
          <CopiarLista key={texto} texto={texto}/>
          </div>
        </section>
        <section className="min-w-0">
          <h3><ShoppingBag/>Separação por cliente</h3>
          <small aria-live="polite">{separados} de {pedidos.length} {pedidos.length === 1 ? 'pedido separado' : 'pedidos separados'}</small>
          <progress aria-label="Separação" max={pedidos.length} value={separados}/>
          <button className="acao w-full mt-4" aria-expanded={mostrarLista} onClick={() => mostrar(!mostrarLista)}>
            <ClipboardList size={18}/>{mostrarLista ? 'Fechar lista de separação' : 'Gerar lista de separação'}
          </button>
          {abrirEnderecos && <button className="acao w-full mt-2" onClick={abrirEnderecos}>
            <MapPin size={18}/>Gerar lista de endereços
          </button>}
          {mostrarLista && <div className="produto mt-3 grid gap-3">
            <label className="marcacao">
              <input type="checkbox" checked={incluirTotal} onChange={e => incluirValores(e.target.checked)}/>
              Incluir total com entrega por cliente
            </label>
            <CopiarLista key={separacao} texto={separacao} tipo="separacao"/>
          </div>}
          {pedidos.map(p => {
            const mensagem = 'Olá ' + p.nomeCliente + ', seu ' + localizador(p) + ' da ' + barca.titulo + ' já está separado e pronto!'
            return <article className="produto mt-4" key={p.id}>
              <div className="linha flex-wrap">
                <h4 className="font-bold text-lg">{p.nomeCliente}</h4>
                <span className={'selo ' + p.status}>{p.status === 'PAGO' ? 'Pago' : p.status === 'AGUARDANDO_PIX' ? 'Anotado' : 'Aguardando confirmação'}</span>
              </div>
              <small>{localizador(p)}</small>
              <Observacao valor={p.observacao}/>
              {p.itens.map(i => <label className="marcacao" key={i.id}>
                <input type="checkbox" disabled={arquivo} checked={i.embalado} onChange={e => marcar({
                  tipo: 'embalar', id: i.id, incluir, marcado: e.target.checked,
                })}/>
                <span className="conteudo"><b>{i.quantidade}</b> {i.nome}{instrucaoSeparacao(i)}</span>
              </label>)}
              {p.separado && <p className="verde font-bold" role="status">Pedido separado!</p>}
              {!arquivo && <a className="alternativa mt-3" href={'https://wa.me/' + p.whatsapp + '?text=' + encodeURIComponent(mensagem)}
                target="_blank" rel="noopener noreferrer"><MessageCircle size={18}/>Avisar no WhatsApp</a>}
            </article>
          })}
        </section>
      </div>}
    {!arquivo && <button className="perigo mt-6" disabled={!barca.checklist} onClick={() => {
      if (confirm('Limpar as marcações de compras e separação de todos os filtros?')) void marcar({ tipo: 'limpar' })
    }}>Limpar marcações de checklist</button>}
  </section>
}
