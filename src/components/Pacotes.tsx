import { useState } from 'react'
import type { ItemBarca } from '../types'
import { formatarDivisaoSeparacao, validarDivisao } from '../utils/barcaCalculations'

interface Props {
  item: ItemBarca
  quantidade: number
  limite: number
  partes?: number[]
  alterar: (q: number, partes?: number[]) => void
}

export function Pacotes({ item, quantidade, limite, partes, alterar }: Props) {
  const [aberto, abrir] = useState(false)
  const [rascunho, editar] = useState<string[]>()
  const passo = item.passoQuantidade
  const unidade = item.unidade
  const valores = rascunho ?? (partes ?? [quantidade]).map(String)
  const numeros = valores.map(v => Number(v.replace(',', '.')))
  const total = Number(numeros.reduce((a,b) => a + b, 0).toFixed(3))
  function erroDe(ns: number[], soma: number) {
    try {
      validarDivisao(ns, soma, passo)
      return soma > limite ? 'Estoque disponível: ' + limite + ' ' + unidade : ''
    } catch (e) {
      return (e as Error).message
    }
  }
  const erro = erroDe(numeros, total)
  function mudar(v: string[]) {
    const ns = v.map(x => Number(x.replace(',', '.')))
    const soma = Number(ns.reduce((a,b) => a + b, 0).toFixed(3))
    editar(v)
    if (!erroDe(ns, soma)) alterar(soma, ns.length > 1 ? ns : undefined)
  }
  function adicionar() {
    const novos = [...numeros]
    const maior = Math.max(...novos)
    const indice = novos.indexOf(maior)
    const parte = Math.floor(Math.round(maior / passo) / 2) * passo
    novos[indice] = Number((maior - parte).toFixed(3))
    mudar([...novos, Number((parte || passo).toFixed(3))].map(String))
  }
  if (limite < 2 * passo && !partes) return null
  return <div className="mt-2 text-sm">
    <button type="button" className="verde font-semibold py-1" aria-expanded={aberto} disabled={aberto && !!erro}
      onClick={() => {
        if (!aberto && !partes && quantidade >= 2 * passo) adicionar()
        abrir(!aberto)
        editar(undefined)
      }}>{aberto ? 'Concluir divisão' : partes ? 'Editar pacotes' : 'Dividir em pacotes'}</button>
    {aberto && <div className="grid gap-2 p-3 rounded-xl bg-slate-50">
      {valores.map((v,i) => <div key={i} className="flex items-center gap-2">
        <label className="flex-1">Pacote {i + 1} ({unidade})
          <input type="number" required min={passo} step={passo} inputMode={Number.isInteger(passo) ? 'numeric' : 'decimal'}
            className="!py-1" value={v} onFocus={e => e.target.select()}
            ref={el => el?.setCustomValidity(erro)}
            onChange={e => mudar(valores.map((x,j) => j === i ? e.target.value : x))}/>
        </label>
        {valores.length > 1 && <button type="button" aria-label={'Remover pacote ' + (i+1)}
          className="p-2 text-xl" onClick={() => mudar(valores.filter((_,j) => i !== j))}>×</button>}
      </div>)}
      {erro ? <small role="alert" className="text-red-800">{erro}</small> :
        <b>Total: {total} {unidade} {partes && '(' + formatarDivisaoSeparacao(partes) + ')'}</b>}
      <div className="linha flex-wrap">
        <button type="button" className="verde" disabled={!!erro || valores.length >= 20 || (Math.max(...numeros) < 2 * passo && total + passo > limite)}
          onClick={adicionar}>+ Adicionar pacote</button>
        <button type="button" onClick={() => { alterar(quantidade); editar(undefined); abrir(false) }}>Limpar divisão</button>
      </div>
    </div>}
  </div>
}
