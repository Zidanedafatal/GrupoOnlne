import { useRef, useState } from 'react'
import { acesso, esquecerPedido, linkPedido } from '../services/acessoPedido'
import type { Pedido } from '../types'

interface Props {
  pedido: Pedido
  fechada: boolean
  contato: string
  sair: (copiado: boolean) => void
}

export function AcessoPedido({ pedido, fechada, contato, sair }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [confirmando, confirmar] = useState(false)
  const [manual, mostrar] = useState('')
  const [feedback, informar] = useState('')
  const [ocupado, bloquear] = useState(false)
  const titulo = fechada ? 'Sair deste pedido neste aparelho' : 'Fazer novo pedido'

  function concluir(copiado: boolean) {
    if (acesso(pedido.barcaId).id !== pedido.id) {
      informar('O pedido neste aparelho mudou. Atualize a lista.')
      return
    }
    esquecerPedido(pedido.barcaId)
    dialog.current?.close()
    sair(copiado)
  }

  async function copiar(depoisSair: boolean) {
    bloquear(true)
    try {
      const url = linkPedido(pedido.barcaId, pedido.id)
      try {
        await navigator.clipboard.writeText(url)
      } catch {
        mostrar(url)
        informar('Toque no campo e copie o link antes de continuar.')
        return
      }
      mostrar('')
      informar('Link copiado')
      if (depoisSair && dialog.current?.open) concluir(true)
    } catch {
      informar('Não foi possível recuperar o link. Atualize a lista.')
    } finally {
      bloquear(false)
    }
  }

  const retorno = <>
    {feedback && <small role="status">{feedback}</small>}
    {manual && <input className="min-w-0 w-full" readOnly aria-label="Link pessoal" value={manual}
      onFocus={e => e.target.select()} onClick={e => e.currentTarget.select()}/>}
  </>
  const gestor = <a className="alternativa" href={contato} target="_blank" rel="noopener noreferrer">Falar com o gestor</a>
  return <div className="grid min-w-0 gap-2 border-t border-gray-200 pt-3">
    <small>Para ajustes ou alterações neste pedido, fale com o gestor pelo WhatsApp.</small>
    {gestor}
    <button className="verde py-2 underline" disabled={ocupado} onClick={() => copiar(false)}>Copiar link do meu pedido</button>
    <small>Este link abre só este pedido — guarde com você e não mande no grupo.</small>
    {!confirmando && retorno}
    <button className={fechada ? 'verde py-3 underline text-sm' : 'alternativa'} disabled={ocupado}
      onClick={() => { informar(''); mostrar(''); confirmar(true); dialog.current?.showModal() }}>{titulo}</button>
    {!fechada && <small className="text-center">Para outra pessoa</small>}
    <dialog ref={dialog} aria-labelledby="titulo-saida" onClose={() => { confirmar(false); mostrar(''); informar('') }}>
      <div className="grid min-w-0 gap-3">
        <h2 id="titulo-saida">{titulo}?</h2>
        <p>Seu pedido continua salvo e não será apagado. Você vai sair dele neste aparelho.</p>
        <p>Guarde o link para voltar. Para alterar este pedido, fale com o gestor.</p>
        {gestor}
        {confirmando && retorno}
        {manual ? <button className="acao" onClick={() => concluir(false)}>Já copiei, continuar</button> :
          <button className="acao" disabled={ocupado} onClick={() => copiar(true)}>
            {fechada ? 'Copiar link e sair' : 'Copiar link e fazer novo pedido'}
          </button>}
        <button className="alternativa" disabled={ocupado} onClick={() => concluir(false)}>
          {fechada ? 'Só sair deste pedido' : 'Só fazer novo pedido'}
        </button>
        <button className="verde py-3" onClick={() => dialog.current?.close()}>Voltar</button>
      </div>
    </dialog>
  </div>
}
