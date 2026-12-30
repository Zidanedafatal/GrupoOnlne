import { useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Download, Printer, Copy, MessageCircle } from 'lucide-react'

type Props = { texto: string } & (
  | { tipo?: 'separacao' }
  | { tipo: 'enderecos'; gerarRotas: () => void; ocupado: boolean }
)

export function CopiarLista(props: Props) {
  const { texto, tipo } = props
  const enderecos = tipo === 'enderecos'
  const titulo = enderecos ? 'Lista de endereços' : 'Lista de separação'
  const [estado, definir] = useState<'inicial' | 'copiado' | 'manual'>('inicial')
  const campo = useRef<HTMLTextAreaElement>(null)

  async function copiar() {
    try {
      await navigator.clipboard.writeText(texto)
      definir('copiado')
    } catch {
      const area = campo.current
      if (!area) return
      area.hidden = false
      area.focus()
      area.select()
      try {
        if (document.execCommand('copy')) {
          area.hidden = !tipo
          definir('copiado')
          return
        }
      } catch { /* Mantém a lista selecionada para cópia manual. */ }
      definir('manual')
    }
  }

  function baixar() {
    const url = URL.createObjectURL(new Blob([texto], { type: 'text/plain;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = 'lista-de-' + tipo + '.txt'
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return <>
    <textarea aria-label={tipo ? titulo : 'Lista para cópia manual'}
      className="w-full p-3 leading-6" rows={8} hidden={!tipo && estado !== 'manual'}
      ref={campo} readOnly value={texto} onClick={e => e.currentTarget.select()}/>
    {tipo && createPortal(<div className={'imprimir-lista imprimir-' + tipo}>
      {texto.split('\n\n').map((bloco, i) => <p key={i}>{bloco}</p>)}
    </div>, document.body)}
    <div className={tipo ? 'grid grid-cols-2 gap-2' : ''}>
      <button className="acao w-full" onClick={copiar}><Copy size={17}/>{enderecos ? 'Copiar lista' : tipo ? 'Copiar' : 'Copiar lista para WhatsApp'}</button>
      {tipo && <>
        <a className="alternativa" target="_blank" rel="noopener noreferrer"
          href={'https://wa.me/?text=' + encodeURIComponent(texto)}><MessageCircle size={17}/>WhatsApp</a>
        {props.tipo === 'enderecos'
          ? <button className="min-w-0 text-balance" disabled={props.ocupado} onClick={props.gerarRotas}>
              <Download className="shrink-0" size={17}/>{props.ocupado ? 'Gerando…' : 'Gerar PDF de rotas'}
            </button>
          : <button onClick={baixar}><Download size={17}/>Baixar TXT</button>}
        <button onClick={() => window.print()}><Printer size={17}/>Imprimir</button>
      </>}
    </div>
    <div role="status" className="verde text-sm">
      {estado === 'copiado' && 'Lista copiada!'}
      {estado === 'manual' && 'Toque e segure o texto selecionado para copiar.'}
    </div>
  </>
}
