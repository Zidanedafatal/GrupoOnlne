import { MapPin, X } from 'lucide-react'
import { CopiarLista } from './CopiarLista'
import { useEffect, useRef, useState } from 'react'
import type { Pedido } from '../types'
import { filtrarEntregas, gerarPdf, gerarPdfRotas, montarEtiquetas, textoListaEnderecos } from '../utils/etiquetas'

interface Props {
  pedidos: Pedido[]
  enderecos: boolean
  mostrar: (abrir: boolean) => void
}

export function Etiquetas({ pedidos, enderecos, mostrar }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const modal = dialog.current!
    if (enderecos) modal.showModal()
    return () => modal.close()
  }, [enderecos])
  const [pagos, selecionar] = useState(false)
  const [ocupado, bloquear] = useState(false)
  const [erro, avisar] = useState('')
  const ativos = filtrarEntregas(pedidos, false).length
  const pagosAtivos = filtrarEntregas(pedidos, true).length
  const texto = enderecos ? textoListaEnderecos(pedidos, pagos) : ''
  const filtro = <select aria-label="Pedidos para entrega" className="min-w-0 max-w-full p-2" disabled={ocupado}
    value={pagos ? 'pagos' : 'todos'} onChange={e => selecionar(e.target.value === 'pagos')}>
    <option value="todos">Não cancelados ({ativos})</option>
    <option value="pagos">Somente pagos ({pagosAtivos})</option>
  </select>

  async function baixarRotas() {
    bloquear(true)
    avisar('')
    try {
      const data = new Date().toLocaleDateString('sv-SE')
      const pdf = await gerarPdfRotas(pedidos, pagos)
      pdf.save(`manifesto_rotas_${data}.pdf`)
    } catch {
      avisar('Falha ao gerar o PDF de rotas. Tente novamente.')
    } finally {
      bloquear(false)
    }
  }

  async function baixar() {
    bloquear(true)
    avisar('')
    try {
      const resposta = await fetch('/referencia.entrega.jpg')
      if (!resposta.ok) throw new Error('Imagem da etiqueta indisponível.')
      const fundo = new Uint8Array(await resposta.arrayBuffer())
      const pdf = await gerarPdf(montarEtiquetas(pedidos, pagos), fundo)
      pdf.save('etiquetas.pdf')
    } catch (e) {
      avisar(e instanceof Error ? e.message : 'Falha ao gerar etiquetas.')
    } finally {
      bloquear(false)
    }
  }
  return <>
    <div className="linha flex-wrap my-3">
      {filtro}
      <button disabled={ocupado || !(pagos ? pagosAtivos : ativos)} onClick={baixar}>
        {ocupado ? 'Gerando…' : 'Gerar etiquetas (PDF)'}
      </button>
      <button className="acao w-full sm:w-auto" disabled={ocupado || !ativos} onClick={() => mostrar(true)}>
        <MapPin size={18}/>Gerar lista de endereços
      </button>
      {!enderecos && erro && <p role="alert">{erro}</p>}
    </div>
    <dialog ref={dialog} aria-labelledby="titulo-enderecos" onCancel={() => mostrar(false)}>
      {enderecos && <div className="grid min-w-0 gap-3">
        <div className="linha">
          <h2 id="titulo-enderecos">Lista de endereços</h2>
          <button aria-label="Fechar lista de endereços" onClick={() => mostrar(false)}><X size={20}/></button>
        </div>
        {filtro}
        {texto ? <CopiarLista key={texto} texto={texto} tipo="enderecos" gerarRotas={baixarRotas} ocupado={ocupado}/>
          : <p role="status">Nenhum pedido neste filtro.</p>}
        {erro && <p role="alert">{erro}</p>}
      </div>}
    </dialog>
  </>
}
