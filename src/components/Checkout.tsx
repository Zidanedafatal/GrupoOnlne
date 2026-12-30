import { CampoEndereco, GrupoPagos } from './EntregaPedido'
import { Pacotes } from './Pacotes'
import { gerarMensagemComprovanteCliente } from '../utils/whatsappMessages'
import { CampoObservacao } from './Observacao'
import { localizador } from '../utils/localizador'
import { Fechamento } from './Fechamento'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { CheckCircle2, Copy, MessageCircle, X } from 'lucide-react'
import type { Barca, Pedido } from '../types'
import { createPedido, getBarca, updatePedidoStatus, editarPedido } from '../services/storageService'
import { instrucaoSeparacao, calcularQuantidadesReservadas, saldoDisponivel, formatarQuantidade, resumirPix, type resumirCarrinho } from '../utils/barcaCalculations'
import { acesso } from '../services/acessoPedido'
import { dinheiro, telefone } from '../utils/cliente'

interface Props {
  dividir: (id: string, q: number, partes?: number[]) => void
  modeloComprovante?: string
  barca: Barca
  resumo: ReturnType<typeof resumirCarrinho>
  edicao?: Pedido
  pedido?: Pedido
  atualizar: (b: Barca | null) => void
  registrar: (p: Pedido) => void
  fechar: () => void
}

function Itens({ resumo, editor }: { resumo: Props['resumo'], editor?: Pick<Props,'barca'|'edicao'|'dividir'> }) {
  const reservas = editor && calcularQuantidadesReservadas(editor.barca)
  function pacotes(l: Props['resumo']['linhas'][number]) {
    if (!editor || !reservas) return
    const item = editor.barca.itens.find(i => i.id === l.itemBarcaId)!
    const anterior = editor.edicao?.itens.find(i => i.itemBarcaId === item.id)?.quantidade ?? 0
    return <Pacotes item={item} quantidade={l.quantidade} partes={l.divisaoSeparacao}
      limite={Number((saldoDisponivel(item,reservas[item.id]) + anterior).toFixed(3))}
      alterar={(q,p) => editor.dividir(item.id,q,p)}/>
  }
  return <ul className="divide-y divide-slate-200">
    {resumo.linhas.map(l => <li key={l.itemBarcaId} className="py-3 first:pt-0">
      <div className="linha text-sm">
        <b className="break-words">{l.nome}</b>
        {resumo.tipo !== 'historico' && <b className="whitespace-nowrap">{dinheiro(l.subtotal)}</b>}
      </div>
      <div className="linha flex-wrap mt-1">
        <small>{formatarQuantidade(l.quantidade, l.unidade)}{instrucaoSeparacao(l)}
          {resumo.tipo !== 'historico' && <> · {l.precoReferencia !== undefined ? <><del>{dinheiro(l.precoReferencia)}</del> <strong className="verde">{dinheiro(l.preco)}</strong></> : dinheiro(l.preco)} / {l.base}</>}
        </small>
        {resumo.tipo !== 'historico' && <span className={'selo tarifa ' + (l.atingiuMeta ? 'promocional' : 'normal')}>{l.selo}</span>}
      </div>
      {resumo.tipo !== 'historico' && l.detalhe && <small className="block mt-2">{l.detalhe}</small>}
      {resumo.tipo !== 'historico' && l.subtotal === 0 && l.preco > 0 && <small>Subtotal arredondado para zero (menos de um centavo).</small>}
      {pacotes(l)}
    </li>)}
  </ul>
}

export function Checkout({ dividir, modeloComprovante, barca, resumo, pedido, edicao, atualizar, registrar, fechar }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const chave = useRef<HTMLInputElement>(null)
  const [fone, setFone] = useState(telefone(edicao?.whatsappCliente ?? ''))
  const [erro, setErro] = useState('')
  const [feedback, setFeedback] = useState('')
  const [ocupado, processar] = useState(false)
  const [sucesso, concluir] = useState(false)
  const { pix } = barca
  const reserva = barca.pagamentosLiberados === false
  const bloqueado = barca.status === 'FECHADA' || !resumo.quantidade

  useEffect(() => {
    const modal = dialog.current!
    modal.showModal()
    return () => modal.close()
  }, [])

  useEffect(() => {
    dialog.current?.querySelector('h2')?.focus()
    dialog.current?.scrollTo(0, 0)
  }, [pedido, sucesso])

  function sair() {
    if (ocupado) return
    fechar()
  }

  async function enviar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (ocupado) return
    setErro('')
    processar(true)
    try {
      if (pedido) {
        if (reserva) return
        const confirmado = await updatePedidoStatus(pedido.id, 'AGUARDANDO_CONFIRMACAO')
        registrar(confirmado)
        concluir(true)
        atualizar(await getBarca())
      } else {
        const dados = new FormData(event.currentTarget)
        const nome = String(dados.get('nome') ?? '').trim()
        const digitos = fone.replace(/\D/g, '')
        if (!nome || !/^[1-9]\d{9,10}$/.test(digitos)) {
          setErro('Informe seu nome e o WhatsApp com DDD.')
          return
        }
        const entrada = {
          endereco: String(dados.get('endereco') ?? '').trim(),
          observacao: String(dados.get('observacao') ?? '').trim(),
          nomeCliente: nome, whatsappCliente: '55' + digitos, barcaId: barca.id,
          itens: resumo.linhas.map(({ itemBarcaId, quantidade, divisaoSeparacao }) => ({ itemBarcaId, quantidade, divisaoSeparacao })),
        }
        const novo = edicao
          ? await editarPedido(edicao.id, entrada, acesso(barca.id).token ?? '')
          : await createPedido(entrada, barca.updatedAt)
        registrar(novo)
      }
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Não foi possível salvar. Tente novamente.')
      await getBarca().then(atualizar).catch(() => {})
    } finally {
      processar(false)
    }
  }

  async function copiar() {
    try {
      await navigator.clipboard.writeText(pix.chavePix)
      setFeedback('Copiado!')
    } catch {
      chave.current?.focus()
      chave.current?.select()
      try {
        if (document.execCommand('copy')) {
          setFeedback('Copiado!')
          return
        }
      } catch { /* A chave permanece selecionada para cópia manual. */ }
      setFeedback('Toque e segure a chave selecionada para copiar.')
    }
  }

  const precos = pedido ? resumirPix(pedido, barca) : resumo
  const fechamento = <Fechamento subtotal={precos.valorComDesconto} entrega={precos.valorEntrega}
    total={precos.totalComDesconto} totalAjustado={pedido?.valorRedefinido ? pedido.valorFinal : undefined} titulo={pedido ? 'Total do Pix' : 'Total estimado com entrega'}/>
  const aviso = <p className={'tarifa p-3 rounded-xl text-sm font-medium ' + precos.tipo}>{precos.aviso}</p>
  const mensagem = pedido && !reserva ? gerarMensagemComprovanteCliente(barca, pedido, modeloComprovante) : ''
  const numero = pix?.whatsappOrganizador.replace(/\D/g, '') ?? ''
  const link = 'https://wa.me/' + (numero.length <= 11 ? '55' : '') + numero + '?text=' + encodeURIComponent(mensagem)

  return <dialog ref={dialog} aria-labelledby="titulo" onCancel={e => { e.preventDefault(); sair() }}>
    <div className="linha mb-4">
      <h2 id="titulo" tabIndex={-1}>{sucesso ? 'Pedido registrado!' : pedido ? (reserva ? 'Sua reserva' : 'Pagamento via Pix') : 'Revisar pedido'}</h2>
      <button aria-label="Fechar" onClick={sair} disabled={ocupado}><X/></button>
    </div>
    <form className="grid gap-4" onSubmit={enviar}>
      {!pedido ? <>
        <Itens resumo={precos} editor={{barca, edicao, dividir}}/>
        <label>Nome completo<input name="nome" defaultValue={edicao?.nomeCliente} autoComplete="name" placeholder="Seu nome e sobrenome" required/></label>
        <label>WhatsApp<input type="tel" inputMode="tel" autoComplete="tel-national" required
          placeholder="(11) 99999-9999" value={fone} onChange={e => setFone(telefone(e.target.value))}/></label>
        <CampoEndereco valor={edicao?.endereco}/>
        <CampoObservacao valor={edicao?.observacao}/>
        {!reserva && aviso}
        {!reserva && <small>A estimativa inclui sua seleção. O preço acompanha a meta até o envio do Pix. Confira o total antes de pagar.</small>}
        {fechamento}
        {bloqueado && <p role="alert">Pedido indisponível. Volte à lista de produtos.</p>}
        <button className="acao" disabled={ocupado || bloqueado}>{edicao ? 'Salvar alterações' : reserva ? 'Fazer reserva' : 'Confirmar na lista'}</button>
      </> : reserva ? <p>Reserva confirmada! Avisaremos no WhatsApp assim que bater a meta para liberar o pagamento.</p> : <>
        <small className="break-all">{localizador(pedido)}</small>
        {sucesso ? <>
          <CheckCircle2 size={60} className="mx-auto verde"/>
          <p className="text-center" role="status">Aguardando o organizador conferir o Pix.</p>
          <GrupoPagos link={barca.linkGrupoPagos}/>
          <button type="button" className="acao" onClick={sair}>Voltar à barca</button>
        </> : <>
          {fechamento}
          <p>Titular do Pix: <b>{pix.beneficiario}</b></p>
          <Itens resumo={precos}/>
          {aviso}
          {pix.qrCodeUrl && <img className="mx-auto size-44 object-contain" src={pix.qrCodeUrl} alt="QR Code Pix"/>}
          <label>Chave Pix<input ref={chave} readOnly value={pix.chavePix} onClick={e => e.currentTarget.select()}/></label>
          <button className="alternativa" type="button" onClick={copiar}><Copy size={18}/>Copiar Chave Pix</button>
          {feedback && <span role="status" className="verde">{feedback}</span>}
          <small>Confira o valor atual antes de pagar. Faça a transferência no app do seu banco. Depois, confirme o envio abaixo.</small>
          <button className="acao" disabled={ocupado}>Já fiz o pagamento</button>
        </>}
        <a className="alternativa" target="_blank" rel="noopener noreferrer" href={link}>
          <MessageCircle size={18}/>Enviar comprovante no WhatsApp
        </a>
      </>}
      {erro && <p role="alert">{erro}</p>}
    </form>
  </dialog>
}
