import type { Cliente } from '../services/clientes'
import { supabase } from '../services/supabaseClient'
import { ambienteLoja } from '../services/ambiente'
import { caminhoBarca } from '../services/ambiente'
import { Barcas } from '../components/Barcas'
import { instrucaoSeparacao } from '../utils/barcaCalculations'
import { GrupoPagos } from '../components/EntregaPedido'
import { AcessoPedido } from '../components/AcessoPedido'
import { padrao } from '../utils/configuracoes'
import { gerarMensagemComprovanteCliente } from '../utils/whatsappMessages'
import { lerTextos } from '../services/storageService'
import { Observacao } from '../components/Observacao'
import { localizador } from '../utils/localizador'
import { Fechamento } from '../components/Fechamento'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { ArrowRight, CalendarClock, ShoppingBasket } from 'lucide-react'
import { Produto } from '../components/Produto'
import { usePacotes } from '../components/usePacotes'
import { Checkout } from '../components/Checkout'
import { getBarca, carregarLoja, cancelarMeuPedido, recuperarPix } from '../services/storageService'
import { acesso } from '../services/acessoPedido'
import type { Barca, Pedido, TextosPublicos } from '../types'
import { calcularQuantidadesReservadas, fechamentoPedido, formatarQuantidade, resumirCarrinho } from '../utils/barcaCalculations'
import { dinheiro } from '../utils/cliente'

export function ClientePage({ cliente, atualizarPerfil }: { cliente: Cliente, atualizarPerfil: (cliente: Cliente) => void }) {
  const [barca, setBarca] = useState<Barca | null>()
  const [textos, definirTextos] = useState<TextosPublicos>(padrao.textos)
  const rodada = useRef<string | undefined>(undefined)
  const [falha, setFalha] = useState('')
  const pacotes = usePacotes()
  const [itens, setItens] = useState<Record<string, number>>({})
  const [aberto, abrir] = useState(false)
  const [editando, editar] = useState(false)
  const [aviso, informar] = useState('')
  const [pedido, guardar] = useState<Pedido>()

  const leitura = useRef(0)
  async function carregar() {
    const id = ++leitura.current
    try {
      void lerTextos().then(t => { if (id === leitura.current) definirTextos(t) }).catch(() => {})
      const { barca: b, pedido: meu, linkInvalido, viaLink } = await carregarLoja(() => id === leitura.current)
      const mensagemLink = 'Não encontramos este pedido na barca ativa.'
      if (id !== leitura.current) return
      if (viaLink || rodada.current !== b?.id) {
        rodada.current = b?.id
        descartar()
        informar('')
      }
      if (linkInvalido) informar(mensagemLink)
      if (!b) {
        setBarca(null)
        guardar(undefined)
        setFalha('')
        return
      }
      if (!new URLSearchParams(location.search).has('barca')) {
        history.replaceState(history.state,'',caminhoBarca(b.id))
      }
      setBarca(b)
      guardar(meu)
      if (meu && !linkInvalido) informar('')
      if (!linkInvalido && !meu && acesso(b.id).token) informar('Pedido indisponível para edição. Para consultar um pedido encerrado, fale com o organizador.')
      setFalha('')
    } catch (e) {
      if (id !== leitura.current) return
      setFalha(e instanceof Error ? e.message : 'Confira a conexão.')
    }
  }

  const recarregar = useEffectEvent(carregar)
  useEffect(() => {
    const sequencia = leitura
    const carregar = () => recarregar()
    function voltar() {
      if (!document.hidden && !document.querySelector('dialog[open]')) void carregar()
    }
    document.addEventListener('visibilitychange', voltar)
    const inicial = window.setTimeout(carregar, 0)
    window.addEventListener('storage', carregar)
    window.addEventListener('popstate', carregar)
    window.addEventListener('hashchange', carregar)
    return () => {
      document.removeEventListener('visibilitychange', voltar)
      // Ignorar respostas pendentes da loja anterior ao trocar de ambiente.
      sequencia.current++
      window.clearTimeout(inicial)
      window.removeEventListener('storage', carregar)
      window.removeEventListener('popstate', carregar)
      window.removeEventListener('hashchange', carregar)
    }
  }, [])

  const barcaId = barca?.id
  useEffect(() => {
    const cliente = supabase
    if (!cliente || !barcaId) return
    let espera: number | undefined
    const canal = cliente.channel('vitrine-' + barcaId)
      .on('broadcast', { event: 'ordem' }, () => {
        if (espera !== undefined) return
        espera = window.setTimeout(() => {
          espera = undefined
          void recarregar()
        }, 200)
      }).subscribe()
    return () => {
      window.clearTimeout(espera)
      void cliente.removeChannel(canal)
    }
  }, [barcaId])

  const selo = ambienteLoja() === 'teste' && <p className="bg-amber-100 text-amber-950 text-center p-2 rounded-xl text-sm font-semibold">Ambiente de teste</p>
  const atualizar = <button className="verde p-2 text-sm font-semibold underline" onClick={carregar}>Atualizar lista</button>
  if (falha && !barca) return <main role="alert">{selo}Não foi possível carregar a barca. {falha} {atualizar}</main>
  if (barca === null) return <main className="grid min-h-dvh place-content-center gap-3 p-6 text-center" role="status">
    {selo}
    <ShoppingBasket className="verde mx-auto" size={40}/>
    <h1>{textos.semBarca}</h1>
    <p>{textos.aguarde}</p>
    {aviso && <p>{aviso}</p>}
    {atualizar}
  </main>
  if (!barca) return <main role="status">{selo}Carregando a barca…</main>

  const fechada = barca.status === 'FECHADA'
  const ativos = barca.itens.filter(item => item.ativo)
  const anotado = pedido?.status === 'AGUARDANDO_PIX'
  const podeCancelar = anotado && !fechada
  const podeEditar = podeCancelar && !pedido.mercadoriaEntregue
  const edicao = editando && podeEditar ? pedido : undefined
  const reservas = calcularQuantidadesReservadas(barca)
  const resumo = resumirCarrinho(barca, itens, edicao, pacotes.divisoes)
  const reserva = barca.pagamentosLiberados === false
  const contato = 'https://wa.me/' + (barca.whatsappOrganizador ?? barca.pix?.whatsappOrganizador ?? '').replace(/\D/g, '')
  const valores = pedido && fechamentoPedido(pedido, barca)
  const numero = barca.pix?.whatsappOrganizador.replace(/\D/g, '') ?? ''
  const linkComprovante = pedido && !reserva
    ? 'https://wa.me/' + (numero.length <= 11 ? '55' : '') + numero + '?text=' +
      encodeURIComponent(gerarMensagemComprovanteCliente(barca, pedido, textos.comprovanteCliente))
    : ''
  function alterarPedido() {
    if (!pedido || !podeEditar) return
    abrir(false)
    pacotes.iniciar(pedido)
    setItens(Object.fromEntries(pedido.itens.map(l => [l.itemBarcaId, l.quantidade])))
    editar(true)
    informar('')
  }
  function descartar() {
    editar(false)
    pacotes.iniciar()
    setItens({})
    abrir(false)
  }

  function sairDoPedido(copiado: boolean) {
    leitura.current++
    guardar(undefined)
    descartar()
    informar(copiado ? 'Link copiado. Seu pedido continua salvo.' : 'Seu pedido continua salvo.')
    window.scrollTo(0, 0)
  }

  async function cancelar() {
    if (!pedido || !barca || !confirm('Cancelar seu pedido e liberar os itens da lista?')) return
    try {
      await cancelarMeuPedido(pedido.id, acesso(barca.id).token ?? '')
      guardar(undefined)
      descartar()
      await carregar()
      informar('Pedido cancelado. Os itens voltaram a ficar disponíveis.')
    } catch (e) {
      informar(e instanceof Error ? e.message : 'Não foi possível cancelar.')
    }
  }

  function registrar(novo: Pedido, verPix = false) {
    leitura.current++
    guardar(novo)
    informar('')
    if (novo.status === 'AGUARDANDO_PIX') {
      atualizarPerfil({ ...cliente, nome: novo.nomeCliente, whatsapp: novo.whatsappCliente,
        enderecoPadrao: novo.endereco ?? cliente.enderecoPadrao })
      descartar()
      abrir(verPix)
      window.scrollTo(0, 0)
      void carregar()
    }
  }

  const prazo = barca.encerramentoEm && new Date(barca.encerramentoEm)
  const data = prazo && Number.isFinite(prazo.getTime()) ? prazo.toLocaleString('pt-BR', {
    day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', 
  }) : 'Prazo a definir'

  return <main className="loja">
    {selo}
    <header className="linha">
      <div className="marca"><ShoppingBasket size={30}/> {textos.marca}</div>
      {atualizar}
    </header>
    {falha && <p role="alert">Não foi possível atualizar. {falha}</p>}
    <Barcas b={barca}/>
    <section className="capa">
      <span className="estado">● &nbsp;Barca {fechada ? 'fechada' : 'aberta'}</span>
      <h1>{barca.titulo}</h1>
      <p>{barca.descricao}</p>
      <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
        <span>{barca.valorEntrega ? 'Entrega: ' + dinheiro(barca.valorEntrega) + ' por pedido' : 'Entrega grátis'}</span>
        {(prazo || barca.tipo !== 'meta') && <span><CalendarClock size={17}/>{prazo ? 'Prazo • ' : ''}{data}</span>}
      </div>
    </section>
    {fechada && <p role="alert">{textos.fechada}</p>}
    {aviso && <p role="status" className="box mt-4">{aviso}</p>}
    {pedido && <section className="produto selecionado mt-4 grid gap-3">
      <h2>{edicao ? 'Alterando meu pedido' : reserva ? 'Reserva confirmada! Avisaremos no WhatsApp assim que bater a meta para liberar o pagamento.' : anotado ? 'Meu pedido anotado' :
        pedido.status === 'PAGO' ? 'Pedido concluído' : 'Pix enviado ao organizador'}</h2>
      <small className="break-all">{localizador(pedido)} · {pedido.nomeCliente}</small>
      {pedido.endereco && <p className="break-all text-sm">{pedido.endereco}</p>}
      {!anotado && <GrupoPagos link={barca.linkGrupoPagos}/>}
      <Observacao valor={pedido.observacao}/>
      {edicao ? <>
        <p>Use os botões abaixo para adicionar ou remover itens. Revise as quantidades antes de salvar.</p>
        <button className="alternativa" onClick={descartar}>Descartar</button>
      </> : <>
        <ul>{pedido.itens.map(l => {
          const i = barca.itens.find(item => item.id === l.itemBarcaId)
          return i && <li key={l.id}><b>{formatarQuantidade(l.quantidade, i.unidade)}</b> {i.nome}{instrucaoSeparacao(l)}</li>
        })}</ul>
        {valores && <Fechamento {...valores} totalAjustado={pedido?.valorRedefinido ? pedido.valorFinal : undefined} titulo={anotado ? 'Total estimado com entrega' : 'Total do pedido'}/>}
        {podeEditar ? <>
          {!reserva && <small>{textos.promocao}</small>}
          <button className="alternativa" onClick={alterarPedido}>Alterar pedido</button>
        </> : null}
        {podeCancelar && pedido.mercadoriaEntregue && <small>Para alterar os itens já entregues, fale com a equipe.</small>}
        {podeCancelar && <button className="text-red-800 py-2" onClick={cancelar}>Cancelar pedido</button>}
        {!reserva && pedido.status === 'AGUARDANDO_CONFIRMACAO' &&
          <a className="acao" href={linkComprovante} target="_blank" rel="noopener noreferrer">Enviar comprovante no WhatsApp</a>}
        {anotado && !reserva && <button className="acao" onClick={async () => {
          const atual = await getBarca().catch(() => undefined)
          if (atual === null) return setBarca(null)
          if (!atual) return informar('Confira a conexão e tente novamente.')
          const meu = recuperarPix(atual)
          setBarca(atual)
          guardar(meu)
          if (meu?.status === 'AGUARDANDO_PIX') abrir(true)
          else informar('Pedido atualizado. Confira a situação com o organizador.')
        }}>{textos.pagar === 'Ver dados do Pix / Pagar agora' ? padrao.textos.pagar : textos.pagar}</button>}
        <AcessoPedido key={pedido.id} pedido={pedido} fechada={fechada} contato={contato} sair={sairDoPedido}/>
      </>}
    </section>}
    <div className="linha mt-7 mb-4"><h2>{textos.produtos}</h2><small>{ativos.length} opções</small></div>
    <section className="grid gap-4 md:grid-cols-2">
      {ativos.map(item => <Produto key={item.id} item={item} reserva={reservas[item.id]}
        propria={edicao?.itens.find(l => l.itemBarcaId === item.id)?.quantidade}
        fechada={fechada || (!!pedido && !edicao)} quantidade={itens[item.id] ?? 0}
        limpa={pacotes.limpa === item.id} alterar={n => {
          if (n !== (itens[item.id] ?? 0)) pacotes.atualizar(item.id)
          setItens(atual => ({ ...atual, [item.id]: Math.max(0, n) }))
        }}/>)}
    </section>
    {(resumo.quantidade > 0 || edicao) && <footer>
      {edicao && <div className="linha"><button className="underline mb-1" onClick={descartar}>Descartar</button>
        {!resumo.quantidade && <small>Escolha ao menos um item.</small>}</div>}
      <div className="linha">
        <div aria-live="polite">
          <small>{resumo.quantidade} {resumo.quantidade === 1 ? 'item' : 'itens'} · Estimativa</small>
          <div><strong>{dinheiro(resumo.totalComDesconto)}</strong></div>
          <small>Entrega: {resumo.valorEntrega ? dinheiro(resumo.valorEntrega) : 'Grátis'}</small>
        </div>
        <button className="acao" disabled={fechada || !resumo.quantidade} onClick={() => abrir(true)}>
          {edicao ? 'Salvar alterações' : reserva ? 'Fazer reserva' : textos.revisar} <ArrowRight size={18}/>
        </button>
      </div>
    </footer>}
    {aberto && <Checkout cliente={cliente} dividir={(id,q,partes) => {
      pacotes.atualizar(id, partes)
      setItens(atual => ({ ...atual, [id]: q }))
    }} link={linkComprovante} alterar={podeEditar ? alterarPedido : undefined} barca={barca} resumo={resumo} pedido={edicao ? undefined : pedido} edicao={edicao}
      atualizar={setBarca} fechar={() => abrir(false)}
      registrar={registrar}/>}
  </main>
}
