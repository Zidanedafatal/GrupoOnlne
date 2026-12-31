import { linkBarca, urlLoja } from '../services/ambiente'
import { Copy, ExternalLink } from 'lucide-react'
import { useContext } from 'react'
import { Sistema } from './Sistema'
import { useRef, useState } from 'react'
import type { Barca } from '../types'
import { gerarMensagemDivulgacaoBarca, gerarMensagemMetaBatida } from '../utils/whatsappMessages'

export function LinksLoja({ ambiente }: { ambiente: string }) {
  const url = urlLoja(ambiente)
  const [feedback, informar] = useState('')
  const [manual, mostrar] = useState(false)
  async function copiar() {
    try {
      await navigator.clipboard.writeText(url)
      mostrar(false)
      informar('Link copiado!')
    } catch {
      mostrar(true)
      informar('Selecione e copie o endereço abaixo.')
    }
  }
  return <div className="my-3">
    <div className="grid grid-cols-2 gap-2 sm:flex">
      <button type="button" onClick={copiar}><Copy size={16} className="shrink-0"/>Copiar link da loja</button>
      <a href={url} target="_blank" rel="noopener noreferrer" className="alternativa gap-1 bg-white">
        <ExternalLink size={16} className="shrink-0"/>Abrir área do cliente
      </a>
    </div>
    <small role="status" className="block verde">{feedback}</small>
    {manual && <input readOnly value={url} aria-label="Link da loja" onFocus={e => e.target.select()}/>}
  </div>
}

function Copiar({ modelo, rotulo }: { modelo: string, rotulo: string }) {
  const [texto, editar] = useState(modelo)
  const campo = useRef<HTMLTextAreaElement>(null)
  const [feedback, informar] = useState('')
  async function copiar() {
    try {
      await navigator.clipboard.writeText(texto)
      informar('Copiado!')
    } catch {
      campo.current?.focus()
      campo.current?.select()
      informar('Texto selecionado. Toque e segure para copiar.')
    }
  }
  return <div className="grid min-w-0 gap-2">
    <textarea ref={campo} value={texto} aria-label={'Prévia · ' + rotulo}
      rows={5} className="w-full whitespace-pre-wrap p-3 text-sm"
      onChange={e => { editar(e.target.value); informar('') }}/>
    <div className="flex flex-wrap items-center gap-3">
      <button type="button" onClick={copiar}>{rotulo}</button>
      {texto !== modelo && <button type="button" className="alternativa"
        onClick={() => { editar(modelo); informar('') }}>Restaurar modelo</button>}
      <a target="_blank" rel="noopener noreferrer" className="verde text-sm font-semibold underline"
        href={'https://wa.me/?text=' + encodeURIComponent(texto)}>
        Enviar no WhatsApp
      </a>
      <small role="status">{feedback}</small>
    </div>
  </div>
}

export function Compartilhar({ barca, ambiente }: { barca: Barca, ambiente: string }) {
  const modelos = useContext(Sistema).templatesWhatsapp
  const url = linkBarca(ambiente,barca.id)
  const divulgacao = gerarMensagemDivulgacaoBarca(barca, url, modelos.divulgacao)
  const meta = barca.pagamentosLiberados !== false && gerarMensagemMetaBatida(barca, url, modelos.meta)
  const local = /^(localhost$|127\.|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.|\[::1\]$)/.test(window.location.hostname)
  return <details className="produto mt-3">
    <summary className="verde cursor-pointer font-bold">Compartilhar barca</summary>
    <div className="mt-4 grid gap-4">
      {local && <small>Link local de teste — após publicar, este botão gerará o link oficial da barca.</small>}
      <small>Edite antes de enviar. As alterações não mudam os modelos das configurações.</small>
      <Copiar key={barca.id + divulgacao} modelo={divulgacao} rotulo="Copiar divulgação pro grupo"/>
      {meta && <Copiar key={'meta-' + barca.id + meta} modelo={meta} rotulo="Copiar aviso de meta / Pix"/>}
    </div>
  </details>
}
