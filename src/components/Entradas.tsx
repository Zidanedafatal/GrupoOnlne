import { useEffect, useRef, useState } from 'react'
import { ChevronDown, Plus, Search } from 'lucide-react'
import { avaliar, mercadorias, listarEntradas, solicitar, type MercadoriaComSaldo } from '../services/entradas'
import { MedidasEstoque, type CamposMedida } from './MedidasEstoque'
import { quantidadeDecimal, somarQuantidade, normalizarNome, semelhante, type Mercadoria, type ProdutoEstoque, type Entrada, type Precos } from '../utils/entradas'
import { formatarQuantidade } from '../utils/barcaCalculations'

function useEntradas(revisao: string | ProdutoEstoque[]) {
  const [lista, definir] = useState<Entrada[]>([])
  const [erro, avisar] = useState('')
  const [versao, alterar] = useState(0)
  useEffect(() => {
    let ativo = true
    listarEntradas().then(d => { if (ativo) definir(d) })
      .catch(e => { if (ativo) avisar(e.message) })
    return () => { ativo = false }
  }, [versao, revisao])
  return { lista, erro, avisar, recarregar: () => alterar(v => v + 1) }
}

const base = (i: Mercadoria) => formatarQuantidade(i.quantidadeBasePreco, i.unidade)

export function SolicitarEntrada({ revisao }: { revisao: string }) {
  const { lista, erro, avisar, recarregar } = useEntradas(revisao)
  const [nome, digitar] = useState('')
  const [item, escolher] = useState<Mercadoria>()
  const [enviando, bloquear] = useState(false)
  const [sucesso, confirmar] = useState(false)
  const [itens, definir] = useState<MercadoriaComSaldo[]>([])
  const [busca, buscar] = useState('')
  const [aberto, abrir] = useState(false)
  const campoNome = useRef<HTMLInputElement>(null)
  const termo = normalizarNome(busca)
  const filtrados = itens.filter(i => normalizarNome(i.nome).includes(termo))
  useEffect(() => { if (aberto) campoNome.current?.focus() }, [aberto])
  const [carregado, marcarCarregado] = useState(false)
  useEffect(() => {
    let ativo = true
    mercadorias().then(dados => {
      if (ativo) { definir(dados); marcarCarregado(true) }
    }).catch(e => { if (ativo) avisar(e.message) })
    return () => { ativo = false }
  }, [lista, avisar])
  const opcoes = itens.filter(i => semelhante(i.nome, nome))
  const repetido = opcoes.some(i => normalizarNome(i.nome) === normalizarNome(nome))
  return <div className="grid min-w-0 gap-3">
    <section className="produto min-w-0">
      <div className="linha flex-wrap">
        <h2>Estoque atual</h2>
        <button type="button" className="acao" aria-expanded={aberto} aria-controls="nova-entrada" onClick={() => abrir(!aberto)}>
          <Plus size={16}/> Nova entrada
        </button>
      </div>
      <label className="relative mt-3 block">
        <Search aria-hidden size={17} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"/>
        <input type="search" aria-label="Buscar item" placeholder="Buscar item..." style={{ paddingLeft: 38 }}
          value={busca} onChange={e => buscar(e.target.value)}/>
      </label>
      {carregado && !!itens.length && !filtrados.length && <small>Nenhum item encontrado.</small>}
      {!carregado && !erro && <p role="status">Carregando estoque…</p>}
      {carregado && !itens.length && <small>Nenhuma mercadoria cadastrada.</small>}
      {erro && !aberto && <p role="alert">{erro}</p>}
      <ul className="mt-3 max-h-64 divide-y divide-slate-100 overflow-y-auto md:max-h-96">
        {filtrados.map(i => {
          const baixo = i.estoqueAtual <= i.quantidadeBasePreco
          return <li key={i.id} className="linha py-3 pr-1 text-sm">
            <div className="min-w-0">
              <b>{i.nome}</b>
              <small className="block">{i.estoqueAtual == null ? 'Saldo indisponível' : formatarQuantidade(i.estoqueAtual, i.unidade)}</small>
            </div>
            {i.estoqueAtual != null && <span className={'shrink-0 rounded-full px-2 py-1 text-xs font-semibold ' +
              (baixo ? 'bg-red-50 text-red-800' : 'bg-emerald-50 text-emerald-800')}>
              {baixo ? 'Estoque Baixo' : 'Em estoque'}
            </span>}
          </li>
        })}
      </ul>
    </section>
    <section id="nova-entrada" hidden={!aberto} className="produto min-w-0">
    <div className="linha"><h2>Solicitar entrada de mercadoria</h2>
      <button type="button" onClick={() => abrir(false)}>Fechar</button></div>
    <form className="grid gap-3 mt-4" onSubmit={async e => {
      e.preventDefault()
      const form = e.currentTarget
      bloquear(true)
      avisar('')
      try {
        await solicitar(nome, quantidadeDecimal(String(new FormData(form).get('quantidade'))), item?.id)
        form.reset()
        digitar('')
        escolher(undefined)
        confirmar(true)
        recarregar()
      } catch (ex) {
        avisar(ex instanceof Error ? ex.message : 'Falha ao solicitar.')
      } finally {
        bloquear(false)
      }
    }}>
      <label>Nome do item
        <input ref={campoNome} required maxLength={160} autoComplete="off" value={nome} onChange={e => {
          digitar(e.target.value)
          escolher(undefined)
          confirmar(false)
          avisar('')
        }}/>
      </label>
      {!item && opcoes.length > 0 && <div className="grid gap-2 rounded-xl bg-amber-50 p-3 text-sm">
        <b>{repetido ? 'Esse item já existe no estoque — selecionar este?' : 'Encontramos itens parecidos. Selecione se for o mesmo produto.'}</b>
        {opcoes.map(i => <button type="button" key={i.id} onClick={() => {
          escolher(i)
          digitar(i.nome)
        }}>{i.nome} · {base(i)}</button>)}
      </div>}
      {item && <small className="verde">Vinculado a {item.nome} · informe a quantidade em {item.unidade}</small>}
      <label>Quantidade {item && '(' + item.unidade + ')'}
        <input name="quantidade" inputMode="decimal" required placeholder="Ex.: 23,8"/>
      </label>
      <button className="acao" disabled={enviando || (!item && repetido) || !nome.trim()}>Enviar solicitação</button>
      {sucesso && <p role="status">Solicitação enviada para aprovação.</p>}
      {erro && <p role="alert">{erro}</p>}
    </form>
    </section>
    <details className="produto group min-w-0">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 font-semibold">
        Minhas solicitações ({lista.length})
        <ChevronDown aria-hidden className="verde transition-transform group-open:rotate-180"/>
      </summary>
    <div className="mt-4">
      <button type="button" onClick={recarregar}>Atualizar lista</button></div>
    {!lista.length && <small>Nenhuma solicitação enviada.</small>}
    {lista.map(r => <div key={r.id} className="linha flex-wrap text-sm py-2">
      <span>{r.nomeItem} · +{r.quantidade.toLocaleString('pt-BR')} {itens.find(i => i.id === r.produtoId)?.unidade}</span>
      <b className={r.status === 'rejeitado' ? 'perigo' : 'verde'}>{r.status[0].toUpperCase() + r.status.slice(1)}</b>
    </div>)}
    </details>
  </div>
}

function Revisao({ entrada, item, ocupado, decidir }: {
  entrada: Entrada, item?: ProdutoEstoque, ocupado: boolean, decidir: (p?: Precos) => void
}) {
  const [medidas, definir] = useState<CamposMedida>({ unidade: 'un', passoQuantidade: '1', quantidadeBasePreco: '1' })
  const [erro, avisar] = useState('')
  const [normal, mudar] = useState(String(item?.precoNormal ?? ''))
  const [ativa, ativar] = useState(item?.promocaoAtiva ?? false)
  return <form className="indicador" onSubmit={e => {
    e.preventDefault()
    const dados = new FormData(e.currentTarget)
    try {
      avisar('')
      decidir({ precoNormal: Number(normal), precoCusto: Number(dados.get('custo')),
        precoPromocional: Number(dados.get('promo')) || undefined, promocaoAtiva: ativa,
        ...(!item && { unidade: medidas.unidade, passoQuantidade: quantidadeDecimal(medidas.passoQuantidade),
          quantidadeBasePreco: quantidadeDecimal(medidas.quantidadeBasePreco) }),
      })
    } catch (e) {
      avisar(e instanceof Error ? e.message : 'Confira as medidas.')
    }
  }}>
    <h3>{item?.nome ?? entrada.nomeItem} · +{entrada.quantidade.toLocaleString('pt-BR')} {item?.unidade ?? medidas.unidade}</h3>
    {item ? <small>Saldo após aprovação · {somarQuantidade(item.estoqueAtual, entrada.quantidade).toLocaleString('pt-BR')} {item.unidade} · preços por {base(item)}</small>
      : <MedidasEstoque valor={medidas} alterar={campos => definir(prev => ({ ...prev, ...campos }))}/>}
    {erro && <p role="alert">{erro}</p>}
    <fieldset disabled={ocupado} className="grid min-w-0 grid-cols-2 md:grid-cols-4 gap-3 text-sm">
      <label>Custo (R$)<input type="number" name="custo" inputMode="decimal" required min="0" step="0.01"
        max="99999999.99" defaultValue={item?.precoCusto}/></label>
      <label>Normal (R$)<input type="number" inputMode="decimal" required step="0.01" min="0"
        max="99999999.99" value={normal} onChange={e => mudar(e.target.value)}/></label>
      <label>Promo (R$)<input type="number" name="promo" inputMode="decimal" min="0.01" step="0.01"
        max={normal} required={ativa} defaultValue={item?.precoPromocional}/></label>
      <label className="flex items-center gap-2"><input type="checkbox" checked={ativa} className="!w-5 !mt-0"
        onChange={e => ativar(e.target.checked)}/> Ativar promo</label>
      <button className="acao" disabled={!!entrada.produtoId && !item}>Aprovar</button>
      <button type="button" className="perigo" onClick={() => decidir()}>Rejeitar</button>
    </fieldset>
  </form>
}

export function Pendentes({ produtos, atualizar, emEdicao }: {
  emEdicao: Record<string, unknown>
  produtos: ProdutoEstoque[], atualizar: () => void
}) {
  const { lista, erro, avisar } = useEntradas(produtos)
  const [ocupado, bloquear] = useState(false)
  const pendentes = lista.filter(r => r.status === 'pendente')
  async function decidir(id: string, p?: Precos) {
    const produto = pendentes.find(r => r.id === id)?.produtoId
    if (p && produto && emEdicao[produto]) {
      avisar('Salve as alterações desse produto antes de aprovar a entrada.')
      return
    }
    bloquear(true)
    avisar('')
    try {
      await avaliar(id, p, produtos.find(i => i.id === produto))
      atualizar()
    } catch (ex) {
      avisar(ex instanceof Error ? ex.message : 'Erro ao avaliar.')
    } finally {
      bloquear(false)
    }
  }
  return <div className="grid gap-3">
    <div className="linha flex-wrap">
      <h3>Entradas pendentes <span className="rounded-full bg-amber-100 px-2">{pendentes.length}</span></h3>
      <button type="button" onClick={atualizar}>Atualizar fila</button>
    </div>
    {erro && <p role="alert">{erro}</p>}
    {pendentes.map(r => <Revisao key={r.id + produtos.find(i => i.id === r.produtoId)?.versao} entrada={r} ocupado={ocupado}
      item={produtos.find(i => i.id === r.produtoId)} decidir={p => void decidir(r.id, p)}/>)}
  </div>
}
