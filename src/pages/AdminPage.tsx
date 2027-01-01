import { Clientes } from '../components/Clientes'
import { gerirClientes, type Cliente } from '../services/clientes'
import { Financeiro, Lucro } from '../components/Financeiro'
import { useResultados } from '../components/useResultados'
import { apurar } from '../utils/financeiro'
import { Pendencias } from '../components/Pendencias'
import type { Pendencia, StatusPagamento } from '../utils/pendencias'
import { definirPagamento, listarPendencias } from '../services/storageService'
import { SolicitarEntrada } from '../components/Entradas'
import { EstoqueMargem } from '../components/EstoqueMargem'
import { podeVerEstoque } from '../utils/estoqueMargem'
import { ambienteLoja } from '../services/ambiente'
import { isSupabaseConfigured, supabase } from '../services/supabaseClient'
import { caminhoBarca } from '../services/ambiente'
import { Barcas } from '../components/Barcas'
import { instrucaoSeparacao } from '../utils/barcaCalculations'
import { useContext } from 'react'
import { Sistema } from '../components/Sistema'
import { Etiquetas } from '../components/Etiquetas'
import { Configuracoes } from '../components/Configuracoes'
import { lerConfiguracoes } from '../services/storageService'
import { padrao } from '../utils/configuracoes'
import { Compartilhar, LinksLoja } from '../components/Compartilhar'
import { Observacao } from '../components/Observacao'
import { gerarMensagemCobrancaCliente } from '../utils/whatsappMessages'
import { EditarPedidoAdmin } from '../components/EditarPedidoAdmin'
import { localizador, fusoPedidos } from '../utils/localizador'
import { Fechamento } from '../components/Fechamento'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { BadgeCheck, ClipboardList, History, Settings, Boxes, Clock3, Wallet, Plus, Users, SlidersHorizontal, RefreshCw, ChevronDown, ArrowRight, Eye, EyeOff, FlaskConical, Lock, LogOut, Mail, ShoppingBasket } from 'lucide-react'
import { BotaoAcesso, TelaAcesso } from '../components/TelaAcesso'
import { getSession, login, logout, type Sessao } from '../services/authService'
import { encerrarBarca, listarBarcasEncerradas, lerBarcaEncerrada, saveBarca, totaisBarca } from '../services/storageService'
import { getBarca, updatePedidoStatus } from '../services/storageService'
import type { Barca, Pedido, ResumoBarcaEncerrada } from '../types'
import { resumirPix, calcularQuantidadesReservadas, fechamentoPedido, formatarQuantidade } from '../utils/barcaCalculations'
import { dinheiro } from '../utils/cliente'
import { ListaCompras } from '../components/ListaCompras'
import { ConfigurarBarca, DadosBarca } from '../components/ConfigurarBarca'
import './admin.css'

const abas = ['Conferência de Pix', 'Configurar Barca', 'Lista de Compras']
const filtros = ['TODOS', 'AGUARDANDO_CONFIRMACAO', 'AGUARDANDO_PIX', 'PAGAR_DEPOIS', 'PAGO', 'CANCELADO'] as const
const rotulos = {
  TODOS: 'Todos', PAGAR_DEPOIS: 'Pagar depois', AGUARDANDO_CONFIRMACAO: 'Aguardando confirmação',
  AGUARDANDO_PIX: 'Anotado (sem Pix)', PAGO: 'Pago', CANCELADO: 'Cancelado',
}

export function AdminPage() {
  const [visivel, mostrarSenha] = useState(false)
  const [entrando, definirEntrando] = useState(false)
  const [config, definirConfig] = useState<typeof padrao | null>()
  const [conta, definirConta] = useState<Sessao | null>()
  const [barca, atualizar] = useState<Barca | null>()
  const [pendencias, definirPendencias] = useState<Pendencia[]>()
  const [erroFila, avisarFila] = useState('')
  const [aba, mudar] = useState(() => {
    const valor = Number(new URLSearchParams(location.search).get('aba'))
    return [0,1,2].includes(valor) ? valor : 0
  })
  const [enderecos, mostrarEnderecos] = useState(false)
  const seletor = useRef<HTMLDetailsElement>(null)
  const [erro, avisar] = useState('')

  useEffect(() => {
    getSession().then(definirConta).catch(() => {
      definirConta(null)
      avisar('Não foi possível verificar a sessão. Confira a conexão e tente entrar.')
    })
  }, [])

  const versaoFila = useRef(0)
  const fila = useCallback(async () => {
    if (conta?.role !== 'ceo') return
    const leitura = ++versaoFila.current
    try {
      const lista = await listarPendencias()
      if (leitura === versaoFila.current) {
        definirPendencias(lista)
        avisarFila('')
      }
    } catch (e) {
      if (leitura === versaoFila.current) avisarFila(e instanceof Error ? e.message : 'Erro ao carregar pendências.')
    }
  }, [conta])
  const [revisao, atualizarRevisao] = useState(0)
  const [clientes, definirClientes] = useState<Cliente[]>()
  const [erroClientes, avisarClientes] = useState('')
  useEffect(() => {
    if (conta?.role !== 'ceo') return
    let ativo = true
    function consultar() {
      gerirClientes().then(lista => {
        if (ativo) { definirClientes(lista); avisarClientes('') }
      }).catch(e => { if (ativo) avisarClientes(e.message) })
    }
    consultar()
    const timer = window.setInterval(consultar, 60000)
    window.addEventListener('focus', consultar)
    return () => {
      ativo = false
      clearInterval(timer)
      window.removeEventListener('focus', consultar)
    }
  }, [conta])
  const [hora, registrar] = useState('')
  const versao = useRef(0)
  const carregar = useCallback(async () => {
    const leitura = ++versao.current
    try {
      const b = await getBarca()
      if (leitura !== versao.current || document.querySelector('dialog[open]')) return
      if (!b && new URLSearchParams(location.search).has('barca')) {
        location.replace(caminhoBarca())
        return
      }
      if (b && !new URLSearchParams(location.search).has('barca')) history.replaceState(history.state,'',caminhoBarca(b.id))
      atualizar(b)
      atualizarRevisao(v => v + 1)
      registrar(new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }))
      avisar('')
    } catch (e) {
      if (leitura === versao.current) avisar(e instanceof Error ? e.message : 'Falha ao atualizar.')
    }
  }, [])

  useEffect(() => {
    if (!conta) return
    let vigente = true
    lerConfiguracoes().then(c => { if (vigente) definirConfig(c) })
      .catch(() => { if (vigente) definirConfig(null) })
    function voltar() {
      if (!document.hidden && !document.querySelector('dialog[open]')) void carregar()
    }
    const cliente = supabase
    let agendado: number | undefined
    const canal = cliente?.channel('pagamentos-' + conta.ambiente)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'revisoes_pagamento', filter: 'ambiente=eq.' + conta.ambiente },
        () => {
          window.clearTimeout(agendado)
          agendado = window.setTimeout(voltar, 150)
        }).subscribe()
    const inicial = window.setTimeout(voltar, 0)
    window.addEventListener('storage', voltar)
    document.addEventListener('visibilitychange', voltar)
    return () => {
      vigente = false
      window.clearTimeout(inicial)
      window.clearTimeout(agendado)
      if (canal) void cliente?.removeChannel(canal)
      window.removeEventListener('storage', voltar)
      document.removeEventListener('visibilitychange', voltar)
    }
  }, [conta, carregar])

  useEffect(() => {
    if (conta?.role !== 'ceo') return
    const inicio = window.setTimeout(() => void fila(), 0)
    return () => window.clearTimeout(inicio)
  }, [barca, revisao, fila, conta])

  async function entrar(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const dados = new FormData(e.currentTarget)
    definirEntrando(true)
    try {
      definirConta(await login(String(dados.get('email')), String(dados.get('senha'))))
      mostrarSenha(false)
      avisar('')
    } catch (ex) {
      avisar(ex instanceof Error ? ex.message : 'Falha ao entrar.')
    } finally {
      definirEntrando(false)
    }
  }

  async function sair() {
    try {
      await logout()
    } catch {
      avisar('Não foi possível sair. Confira a conexão e tente novamente.')
      return
    }
    versao.current++
    versaoFila.current++
    definirPendencias(undefined)
    avisarFila('')
    mostrarEnderecos(false)
    definirConta(null)
    definirConfig(undefined)
    atualizar(undefined)
    definirClientes(undefined)
    mudar(0)
    avisar('')
  }

  const marca = <div className="marca"><ShoppingBasket/>Barca</div>
  if (!conta) return <TelaAcesso>
    <form onSubmit={entrar}>
      {marca}
      <div className="text-center">
        <h1 style={{ margin: 0, fontSize: '1.6rem' }} className="text-slate-900">Acesso ao Painel</h1>
        <p className="mt-2 text-sm text-slate-500">Digite seu login</p>
      </div>
      {ambienteLoja() === 'teste' && <b className="bg-amber-100 p-2 rounded-lg">AMBIENTE DE TESTE</b>}
      {!isSupabaseConfigured && ambienteLoja() === 'teste' && <small>Demonstração local · teste@barca.com / admin123</small>}
      <label>E-mail<span className="acesso-campo"><Mail aria-hidden/>
        <input type="email" name="email" placeholder="exemplo@empresa.com" autoComplete="username" required/>
      </span></label>
      <div>
        <label htmlFor="senha">Senha</label>
        <div className="acesso-campo"><Lock aria-hidden/>
          <input id="senha" type={visivel ? 'text' : 'password'} name="senha" autoComplete="current-password" required/>
          <button type="button" className="absolute right-1 grid size-11 place-items-center rounded-xl"
            aria-label={visivel ? 'Ocultar senha' : 'Mostrar senha'} onClick={() => mostrarSenha(!visivel)}>
            {visivel ? <EyeOff size={20}/> : <Eye size={20}/>}
          </button>
        </div>
      </div>
      {erro && <p role="alert">{erro}</p>}
      <BotaoAcesso ocupado={entrando || conta === undefined}>Entrar <ArrowRight size={20} aria-hidden/></BotaoAcesso>
      {ambienteLoja() === 'principal'
        ? <a className="flex items-center justify-center gap-2 text-sm font-semibold text-emerald-800 underline decoration-emerald-200 underline-offset-4"
          target="_blank" rel="noopener noreferrer" href="/admin?ambiente=teste"><FlaskConical size={17}/>Abrir ambiente de teste</a>
        : <a className="verde text-center" href="/admin">Voltar ao painel principal</a>}
    </form>
  </TelaAcesso>

  const ceo = podeVerEstoque(conta.role)
  const menu: { id: number, nome: string, Icone: typeof Plus, total?: number }[] = [
    ...(barca === null ? [{ id: 0, nome: 'Nova barca', Icone: Plus }]
      : abas.map((nome, id) => ({ id, nome, Icone: [BadgeCheck, SlidersHorizontal, ClipboardList][id] }))),
    { id: 3, nome: 'Histórico', Icone: History },
    { id: 5, nome: ceo ? 'Estoque & Margem' : 'Estoque e Entradas', Icone: Boxes },
    ...(ceo ? [
      { id: 6, nome: 'Pendências', Icone: Clock3, total: pendencias?.length },
      { id: 7, nome: 'Financeiro', Icone: Wallet },
    ] : []),
    { id: 4, nome: 'Configurações', Icone: Settings },
    ...(ceo ? [{ id: 9, nome: 'Clientes', Icone: Users, total: clientes?.filter(c => c.status === 'pendente').length }] : []),
  ]
  return <Sistema.Provider value={config ?? padrao}><main className="gestor">
    <header className="topo-painel">
      {marca}
      <small className="ml-auto hidden min-w-0 truncate md:block">{conta.email}</small>
      <span className={'perfil ' + (ceo ? 'bg-slate-100 text-slate-700' : 'bg-emerald-50 text-emerald-800')}>{ceo ? 'CEO' : 'Gestor'}</span>
      <button title="Sair" aria-label="Sair" onClick={sair}><LogOut size={18}/></button>
    </header>
    <div className="linha text-xs">
      <div className="flex items-center">
        <span aria-live="polite">{hora && 'Atualizado às ' + hora}</span>
        <button className="atualizar-painel" title="Atualizar" aria-label="Atualizar" onClick={carregar}><RefreshCw size={15}/></button>
      </div>
      {conta.ambiente === 'principal'
        ? <a className="verde underline underline-offset-2" target="_blank" rel="noopener noreferrer" href="/admin?ambiente=teste">Abrir ambiente de teste</a>
        : <b className="rounded-full bg-amber-100 px-2 py-1 text-amber-950">
          {conta.ambiente === 'teste' ? 'AMBIENTE DE TESTE' : 'Ambiente · ' + conta.ambiente}</b>}
    </div>
    <h1>{ceo ? 'Painel do CEO' : 'Painel do Gestor'}</h1>
    <LinksLoja ambiente={conta.ambiente}/>
    <nav aria-label="Painel">
      {menu.map(({ id, nome, Icone, total }) =>
        <button key={id} aria-pressed={aba === id || (barca === null && aba < 3 && id === 0)}
          onClick={() => { mudar(id); if (id === 6) void fila() }}>
          <span className="flex items-center gap-1"><Icone size={20} aria-hidden/>
            {total != null && <span className="rounded-full bg-amber-100 px-1.5 text-xs text-amber-800">{total}</span>}
          </span>
          <span>{nome}</span>
        </button>)}
    </nav>
    {barca && <div className="mb-3 grid grid-cols-[minmax(0,1fr)_auto] items-start gap-2">
      <details ref={seletor} className="group col-span-full row-start-1 min-w-0">
        <summary className="seletor-barca">
          <span className="truncate">{barca.titulo}</span>
          <ChevronDown size={16} className="shrink-0 group-open:rotate-180"/>
        </summary>
        <Barcas key={'seletor-' + barca.id} b={barca} painel={{ ambiente: conta.ambiente, aba: aba < 3 ? aba : 0, atualizar }}/>
        {aba < 4 && <Compartilhar barca={barca} ambiente={conta.ambiente}/>}
        {aba < 3 && <Etiquetas key={'entregas-' + barca.id} pedidos={barca.pedidos} enderecos={enderecos} mostrar={mostrarEnderecos}/>}
        {aba < 3 && <Ciclo key={barca.id} barca={barca} atualizar={atualizar}/>}
      </details>
      <button className="acao col-start-2 row-start-1" onClick={() => mudar(8)}>+ Nova barca</button>
    </div>}
    {ceo && aba === 9 && (erroClientes ? <p role="alert">{erroClientes}</p> : clientes
      ? <Clientes lista={clientes} atualizar={definirClientes}/> : <p role="status">Carregando clientes…</p>)}
    {erro && <p role="alert">{erro}</p>}
    {config === null && <p role="alert">Configurações indisponíveis. Confira a conexão e a migration_configuracoes_sistema.sql e recarregue a página.</p>}
    {ceo && aba === 6 && (erroFila ? <p role="alert">{erroFila}</p> : pendencias
      ? <Pendencias lista={pendencias} atualizar={async () => { await Promise.all([fila(), carregar()]) }}/>
      : <p role="status">Carregando pendências…</p>)}
    {aba === 5 && (ceo ? <EstoqueMargem revisao={String(revisao)}/> : <SolicitarEntrada revisao={String(revisao)}/>)}
    {aba === 4 && (config ? <Configuracoes email={conta.email} sair={sair} atualizar={definirConfig}/> :
      config === undefined && <p role="status">Carregando configurações…</p>)}
    {(aba === 8 || (ceo && aba === 7) || aba === 3 || (aba < 3 && barca === null && config !== undefined)) && <Historico financeiro={aba === 7} revisao={revisao} recarregarFila={fila} cancelar={() => mudar(barca ? 0 : 3)} ceo={ceo} key={String(aba) + barca?.id} criar={aba !== 3 && aba !== 7}
      atualizar={b => { if (b) location.assign(caminhoBarca(b.id,1)) }}/>}
    {barca && aba === 0 && <Conferencia barca={barca} atualizar={atualizar}/>}
    {barca && aba === 1 && <ConfigurarBarca revisao={revisao} ceo={ceo} barca={barca} atualizar={atualizar}/>}
    {barca && aba === 2 && <ListaCompras barca={barca} atualizar={atualizar} abrirEnderecos={() => {
      if (seletor.current) seletor.current.open = true
      mostrarEnderecos(true)
    }}/>}
  </main></Sistema.Provider>
}

function Conferencia({ barca, atualizar }: { barca: Barca, atualizar: (b: Barca | null) => void }) {
  const modelo = useContext(Sistema).templatesWhatsapp.cobranca
  const [edicao, editar] = useState<Pedido | null>()
  const [busca, pesquisar] = useState('')
  const [filtro, filtrar] = useState<typeof filtros[number]>('TODOS')
  const [erro, avisar] = useState('')
  const [ocupado, bloquear] = useState(false)
  const pedidos = barca.pedidos.map(p => ({
    ...p, ...fechamentoPedido(p, barca),
    conferencia: p.status === 'AGUARDANDO_PIX' && p.statusPagamento === 'pagar_depois'
      ? 'PAGAR_DEPOIS' as const : p.status,
  })).reverse()
  const pagos = pedidos.filter(p => p.status === 'PAGO')
  const reservas = calcularQuantidadesReservadas(barca)
  const indicadores = [
    ['Anotados (sem Pix)', pedidos.filter(p => p.conferencia === 'AGUARDANDO_PIX').length],
    ['Pagar depois', pedidos.filter(p => p.conferencia === 'PAGAR_DEPOIS').length],
    ['Aguardando confirmação', pedidos.filter(p => p.status === 'AGUARDANDO_CONFIRMACAO').length],
    ['Pagos', pagos.length],
    ['Valor pago confirmado', dinheiro(pagos.reduce((n, p) => n + Math.round((p.valorFinal ?? p.total) * 100), 0) / 100)],
  ]
  const termo = busca.trim().toLocaleLowerCase('pt-BR')
  const lista = pedidos.filter(p => {
    if (filtro !== 'TODOS' && filtro !== p.conferencia) return false
    if (/^#?\d+$/.test(termo)) return String(p.numeroPedido) === termo.replace('#', '')
    return (localizador(p) + ' ' + p.nomeCliente).toLocaleLowerCase('pt-BR').includes(termo)
  })

  async function alterar(p: Pedido, status: StatusPagamento | 'CANCELADO') {
    if (status === 'pago' && !confirm('Confirmar recebimento de ' +
      dinheiro(p.valorFinal ?? fechamentoPedido(p, barca).total) + ' de ' + p.nomeCliente + '?')) return
    if (p.status === 'PAGO' && status === 'pagar_depois' &&
      !confirm('Marcar como Pagar depois? A mercadoria continua fora do estoque.')) return
    if (status === 'pendente' && p.mercadoriaEntregue &&
      !confirm('Voltar para pendente e devolver a quantidade descontada ao estoque?')) return
    if (status === 'CANCELADO' && !confirm('Cancelar ' + localizador(p) + '?')) return
    bloquear(true)
    try {
      if (status === 'CANCELADO') await updatePedidoStatus(p.id, status)
      else {
        await definirPagamento(p.id, status)
        if (status === 'pagar_depois') {
          atualizar({ ...barca, pedidos: barca.pedidos.map(item => item.id === p.id
            ? { ...item, status: 'AGUARDANDO_PIX', statusPagamento: status, mercadoriaEntregue: true } : item) })
        }
      }
      atualizar(barca.status === 'ENCERRADA' ? await lerBarcaEncerrada(barca.id) : await getBarca())
      avisar('')
    } catch (e) {
      avisar(e instanceof Error ? e.message : 'Falha ao atualizar.')
    } finally {
      bloquear(false)
    }
  }

  return <>
    <section className="grid grid-cols-2 gap-3 md:grid-cols-5">
      {indicadores.map(([nome, valor]) => <div className={nome === 'Valor pago confirmado' ? 'indicador col-span-2 md:col-span-1' : 'indicador'} key={nome}>
        <small>{nome}</small><strong>{valor}</strong>
      </div>)}
    </section>
    <p className="mt-3 text-sm">Confirmar pago e Pagar depois dão baixa na entrega. Confirmar o pagamento depois não desconta de novo.</p>
    <details className="produto mt-4">
      <summary className="cursor-pointer font-semibold verde">Totais por produto</summary>
      {barca.itens.map(item => {
        const r = reservas[item.id]
        const fmt = (n = 0) => formatarQuantidade(n, item.unidade)
        return <div key={item.id} className="mt-3 border-t border-gray-200 pt-3">
          <div className="linha"><b>{item.nome}</b><b>{fmt(r.quantidadeNaLista)} na lista</b></div>
          <small>Sem Pix {fmt(r.quantidadeAnotada)} · Em conferência {fmt(r.quantidadeAguardandoConfirmacao)} · Pago {fmt(r.quantidadePago)}</small>
        </div>
      })}
    </details>
    <label className="block mt-4">Localizar pedido
      <input type="search" placeholder="Número, nome ou data" value={busca} onChange={e => pesquisar(e.target.value)}/>
    </label>
    {barca.status !== 'ENCERRADA' && <button className="acao mt-4" onClick={() => editar(null)}>+ Novo pedido manual</button>}
    {edicao !== undefined && <EditarPedidoAdmin pedido={edicao ?? undefined} barca={barca} atualizar={() => {
      getBarca().then(atualizar).catch(() => avisar('Pedido salvo. Clique em Atualizar para consultar a lista.'))
    }} fechar={() => editar(undefined)}/>}
    <div className="filtros">{filtros.map(f => <button key={f} aria-pressed={filtro === f}
      onClick={() => filtrar(f)}>{rotulos[f]}</button>)}</div>
    {erro && <p role="alert">{erro}</p>}
    {!lista.length && <p>Nenhum pedido neste filtro.</p>}
    <section className="grid items-start gap-4 md:grid-cols-2">
      {lista.map(p => <article key={p.id} className="produto grid gap-3">
        <div className="linha flex-wrap"><h3>{p.nomeCliente}</h3>
          {p.status === 'AGUARDANDO_CONFIRMACAO' && p.statusPagamento === 'pagar_depois' &&
            <span className="selo PAGAR_DEPOIS">Pagar depois</span>}
          <span role="status" className={'selo ' + p.conferencia}>{rotulos[p.conferencia]}</span></div>
        <div className="linha flex-wrap">
          <b className="verde">{localizador(p)}</b>
          <small>{new Date(p.createdAt).toLocaleTimeString('pt-BR',{timeZone:fusoPedidos})}</small>
        </div>
        <a className="verde underline" target="_blank" rel="noreferrer"
          href={'https://wa.me/' + p.whatsappCliente.replace(/\D/g, '')}>{p.whatsappCliente}</a>
        {p.endereco && <p className="break-all text-sm">{p.endereco}</p>}
        <Observacao valor={p.observacao}/>
        <ul>{p.itens.map(l => {
          const produto = barca.itens.find(i => i.id === l.itemBarcaId)!
          return <li key={l.id}><b>{formatarQuantidade(l.quantidade, produto.unidade)}</b> {produto.nome}{instrucaoSeparacao(l)}</li>
        })}</ul>
        {p.status === 'AGUARDANDO_PIX' && resumirPix(p, barca).economia > 0 &&
          <span className="selo justify-self-start">Preço promocional aplicado</span>}
        <Fechamento subtotal={p.subtotal} entrega={p.entrega} total={p.total} titulo="Total" totalAjustado={p.valorRedefinido ? p.valorFinal : undefined} admin/>
        {barca.pagamentosLiberados !== false && p.status !== 'CANCELADO' && <div className="acoes-pagamento grid grid-cols-2 gap-2">
          {p.status !== 'PAGO' && <button className="acao" disabled={ocupado} onClick={() => alterar(p, 'pago')}>Confirmar pago</button>}
          {p.conferencia !== 'PAGAR_DEPOIS' && <button className="adiar" disabled={ocupado} onClick={() => alterar(p, 'pagar_depois')}>
            {p.status === 'PAGO' ? 'Mudar para pagar depois' : 'Pagar depois'}
          </button>}
          {p.conferencia !== 'AGUARDANDO_PIX' &&
            <button className={p.status === 'AGUARDANDO_CONFIRMACAO' ? 'col-span-2' : ''} disabled={ocupado}
              onClick={() => alterar(p, 'pendente')}>{p.status === 'PAGO' ? 'Desmarcar pagamento' : 'Voltar para pendente'}</button>}
        </div>}
        {barca.status !== 'ENCERRADA' && <div className="flex flex-wrap gap-2">
          {barca.pagamentosLiberados !== false && p.status === 'AGUARDANDO_PIX' && <>
            <a className="alternativa" target="_blank" rel="noopener noreferrer"
              href={'https://wa.me/' + (p.whatsappCliente.length <= 11 ? '55' : '') + p.whatsappCliente +
                '?text=' + encodeURIComponent(gerarMensagemCobrancaCliente(barca, p, p.valorFinal ?? p.total, barca.tipo === 'meta' ? undefined : modelo))}>
                {barca.tipo === 'meta' ? 'Chamar no WhatsApp para pagar' : 'Cobrar Pix no WhatsApp'}</a>
          </>}
          {p.status !== 'CANCELADO' && <button disabled={ocupado} onClick={() => editar(p)}>Editar pedido</button>}
          {p.status.startsWith('AGUARDANDO') && <button disabled={ocupado} className="perigo"
            onClick={() => alterar(p, 'CANCELADO')}>Cancelar pedido</button>}
        </div>}
      </article>)}
    </section>
  </>
}

function Ciclo({ barca, atualizar }: { barca: Barca, atualizar: (b: Barca | null) => void }) {
  const modal = useRef<HTMLDialogElement>(null)
  const [erro, avisar] = useState('')
  const [ocupado, bloquear] = useState(false)
  const aberta = barca.status === 'ABERTA'
  const resumo = totaisBarca(barca)
  const pendentes = resumo.totalAnotados + resumo.totalAguardando

  async function mudarStatus(arquivar = false) {
    bloquear(true)
    avisar('')
    try {
      if (arquivar) {
        await encerrarBarca(barca.id)
        location.replace(caminhoBarca())
      } else {
        atualizar(await saveBarca({ ...barca, status: aberta ? 'FECHADA' : 'ABERTA' }))
      }
    } catch (e) {
      modal.current?.close()
      avisar(e instanceof Error ? e.message : 'Não foi possível alterar a barca.')
    } finally {
      bloquear(false)
    }
  }

  return <section className="produto mt-4 grid gap-3">
    <div className="linha flex-wrap"><h2>{barca.titulo}</h2>
      <span className={'selo ' + (aberta ? '' : 'AGUARDANDO_CONFIRMACAO')}>{aberta ? 'Aberta' : 'Fechada'}</span>
    </div>
    <div className="flex flex-wrap gap-2">
      <button className="acao grow" disabled={ocupado} onClick={() => mudarStatus()}>
        {aberta ? 'Fechar barca' : 'Reabrir barca'}
      </button>
      {!aberta && <button className="arquivar grow" disabled={ocupado}
        onClick={() => modal.current?.showModal()}>Encerrar e arquivar barca</button>}
    </div>
    {erro && <p role="alert">{erro}</p>}
    <dialog ref={modal} className="encerrar" aria-labelledby="confirmar-titulo" onCancel={e => { if (ocupado) e.preventDefault() }}>
      <div className="grid gap-4">
        <h2 id="confirmar-titulo">Encerrar {barca.titulo}?</h2>
        <strong>{resumo.totalPagos} de {resumo.totalPedidos} pedidos pagos · {dinheiro(resumo.valorTotalPago)}</strong>
        <p>{resumo.totalAnotados} {resumo.totalAnotados === 1 ? 'anotado' : 'anotados'} · {resumo.totalAguardando} aguardando confirmação</p>
        <p className="rounded-xl bg-amber-50 p-3 text-amber-950">
          {pendentes > 0 && (pendentes === 1 ? 'Há 1 pedido sem pagamento confirmado. ' : 'Há ' + pendentes + ' pedidos sem pagamento confirmado. ')}
          Ao encerrar, esta barca ficará arquivada somente para consulta na aba Histórico.
        </p>
        <button className="arquivar" disabled={ocupado} onClick={() => mudarStatus(true)}>Confirmar encerramento</button>
        <button disabled={ocupado} onClick={() => modal.current?.close()}>Cancelar</button>
      </div>
    </dialog>
  </section>
}

function data(iso: string) {
  return new Date(iso).toLocaleDateString('pt-BR', { timeZone: fusoPedidos })
}

function Historico({ cancelar, financeiro, criar, atualizar, ceo, recarregarFila, revisao }: { cancelar: () => void, financeiro: boolean, revisao: number, recarregarFila: () => Promise<void>, ceo: boolean, criar: boolean, atualizar: (b: Barca) => void }) {
  const [lista, definir] = useState<ResumoBarcaEncerrada[]>()
  const resultados = useResultados(ceo && !criar && !financeiro ? lista : undefined)
  const [detalhe, abrir] = useState<Barca>()
  const [erro, avisar] = useState('')
  const [ocupado, bloquear] = useState(false)

  useEffect(() => {
    listarBarcasEncerradas().then(definir).catch(e => avisar(e.message))
  }, [])

  async function consultar(id: string) {
    bloquear(true)
    avisar('')
    try {
      abrir(await lerBarcaEncerrada(id))
      window.scrollTo(0, 0)
    } catch (e) {
      avisar(e instanceof Error ? e.message : 'Falha ao consultar histórico.')
    } finally {
      bloquear(false)
    }
  }

  if (!lista) return <p role="status">{erro || 'Consultando histórico…'}</p>
  if (financeiro) return <Financeiro lista={lista}/>
  if (criar) return <DadosBarca cancelar={cancelar} revisao={revisao} permitirCopia={ceo} anterior={lista[0]} atualizar={atualizar}/>
  if (detalhe) return <section className="grid gap-4">
    <button className="justify-self-start" onClick={() => abrir(undefined)}>Voltar ao Histórico</button>
    <h2>{detalhe.titulo}</h2>
    {ceo && <Lucro valor={resultados.custos && apurar(detalhe, resultados.custos)} falha={resultados.falha}/>}
    <p className="rounded-xl bg-slate-100 p-3">Barca encerrada em {data(detalhe.encerradaEm ?? detalhe.updatedAt)} · Pagamentos podem ser atualizados</p>
    <h2>Resumo e pedidos</h2>
    <Conferencia barca={detalhe} atualizar={b => { if (b) { abrir(b); resultados.atualizar(b) } void recarregarFila() }}/>
    <ListaCompras barca={detalhe} atualizar={() => {}}/>
  </section>

  return <section className="grid gap-4 sm:grid-cols-2">
    {!lista.length && <p>Nenhuma barca encerrada até agora.</p>}
    {erro && <p role="alert">{erro}</p>}
    {lista.map(b => <article className="produto grid gap-3" key={b.id}>
      <h2>{b.titulo}</h2>
      <small>Abertura {data(b.createdAt)} · Encerramento {data(b.encerradaEm)}</small>
      <p>{b.totalPagos} de {b.totalPedidos} pedidos pagos · {b.totalProdutos} produtos</p>
      <strong className="verde text-xl">{dinheiro(b.valorTotalPago)} pagos</strong>
      <small>Total da lista {dinheiro(b.valorTotalLista)}</small>
      {ceo && <Lucro valor={resultados.dados[b.id]} falha={resultados.falha}/>}
      <button disabled={ocupado} onClick={() => consultar(b.id)}>Ver detalhes</button>
    </article>)}
  </section>
}
