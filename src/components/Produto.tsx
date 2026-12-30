import { ofertaAtiva } from '../utils/estoqueMargem'
import { useState } from 'react'
import { BadgeCheck, Minus, Plus } from 'lucide-react'
import type { ItemBarca, QuantidadesReservadas } from '../types'
import { calcularProgressoComCarrinho, formatarQuantidade, saldoDisponivel } from '../utils/barcaCalculations'
import { dinheiro } from '../utils/cliente'

const grafemas = new Intl.Segmenter('pt-BR', { granularity: 'grapheme' })
const emojiInicial = /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}{2}|[#*0-9]\uFE0F?\u20E3)/u

function identificarProduto(nome: string) {
  const texto = nome.trim()
  const primeiro = grafemas.segment(texto).containing(0)?.segment ?? ''
  if (emojiInicial.test(primeiro)) {
    return { emoji: primeiro, titulo: texto.slice(primeiro.length).trimStart() }
  }
  const letras = texto.normalize('NFC').match(/[\p{L}\p{N}]/gu)
  return { monograma: letras?.slice(0, 2).join('').toLocaleUpperCase('pt-BR') ?? primeiro, titulo: texto }
}

interface Props {
  item: ItemBarca
  reserva: QuantidadesReservadas
  quantidade: number
  limpa: boolean
  propria?: number
  fechada: boolean
  alterar: (n: number) => void
}

export function Produto({ item, reserva, limpa, quantidade, propria = 0, fechada, alterar }: Props) {
  const {
    baseSemMeuPedido, totalProjetado, faltando, percentualBase, percentualProjetado,
    atingiuMeta, metaJaAtingidaAntes,
  } = calcularProgressoComCarrinho(reserva.quantidadeNaLista, item.quantidadeMeta, quantidade, propria)
  const { emoji, monograma, titulo } = identificarProduto(item.nome)
  const promo = ofertaAtiva(item)
  const [digitado, digitar] = useState<string>()
  const [erro, avisar] = useState('')
  const saldo = saldoDisponivel(item, reserva)
  const fmt = (n: number) => formatarQuantidade(n, item.unidade)
  const limite = Number((saldo + propria).toFixed(6))
  const proxima = Number((quantidade + item.passoQuantidade).toFixed(6))
  const progresso = quantidade
    ? fmt(totalProjetado) + ' de ' + fmt(item.quantidadeMeta)
    : fmt(baseSemMeuPedido) + ' na lista de ' + fmt(item.quantidadeMeta)
  const composicao = fmt(baseSemMeuPedido) + ' na lista + ' + fmt(quantidade) + ' no seu pedido'
  const falta = (faltando === 1 ? 'falta ' : 'faltam ') + fmt(faltando)
  return <article className={'produto ' + (quantidade ? 'selecionado' : '')}>
    <div className="flex items-center gap-3">
      <span aria-hidden className={emoji ? 'foto' : 'foto monograma'}>{emoji ?? monograma}</span>
      <div className="min-w-0 flex-1">
        <h3 className={titulo ? 'wrap-anywhere' : 'sr-only'}>{titulo || item.nome}</h3>
        {!item.sobEncomenda && atingiuMeta && <span className="selo"><BadgeCheck size={15} className="shrink-0"/>
          {metaJaAtingidaAntes ? 'Meta da lista atingida!' : 'Meta batida com o seu pedido!'}
        </span>}
      </div>
    </div>
    <div className="linha my-4">
      <div>
        <strong className={promo || atingiuMeta ? 'verde' : ''}>{dinheiro(promo || (atingiuMeta ? item.precoComDesconto : item.precoNormal))}</strong>
        <small> / {fmt(item.quantidadeBasePreco)}</small>
        {!item.sobEncomenda && <div className="text-sm">{promo || atingiuMeta
          ? <del>{dinheiro(item.precoNormal)}</del>
          : <span className="verde">Na meta <b>{dinheiro(item.precoComDesconto)}</b></span>}</div>}
      </div>
      <div className="contador">
        <button aria-label={'Remover ' + item.nome} disabled={fechada || !quantidade} onClick={() => { avisar(''); alterar(Number((quantidade - item.passoQuantidade).toFixed(6))) }}><Minus/></button>
        <input aria-label={item.nome + ' em ' + item.unidade} disabled={fechada}
          type="number" inputMode={Number.isInteger(item.passoQuantidade) ? 'numeric' : 'decimal'}
          className="!w-16 !p-1 !mt-0 text-center" min="0" step={item.passoQuantidade} max={limite}
          value={digitado ?? quantidade}
          onChange={e => {
            const campo = e.currentTarget
            digitar(campo.value)
            if (campo.value && campo.validity.valid) {
              avisar('')
              alterar(campo.valueAsNumber)
            } else {
              avisar('Use múltiplos de ' + fmt(item.passoQuantidade) + ' até ' + fmt(limite) + '. O carrinho mantém ' + fmt(quantidade) + '.')
            }
          }} onFocus={e => e.target.select()}
          onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }}
          onBlur={() => digitar(undefined)}/>
        <small>{item.unidade}</small>
        <button aria-label={'Adicionar ' + item.nome} disabled={fechada || proxima > limite} onClick={() => { avisar(''); alterar(proxima) }}><Plus/></button>
      </div>
    </div>
    {erro && <small role="alert" className="block text-red-800">{erro}</small>}
    {limpa && <small className="block">Divisão removida ao alterar a quantidade.</small>}
    {!fechada && item.passoQuantidade !== 1 && <small className="block mb-2">A cada {fmt(item.passoQuantidade)}</small>}
    {!fechada && item.unidade === 'g' && item.passoQuantidade === 1 &&
      <div className="flex flex-wrap items-center gap-3 mb-2"><small>A partir de 1 g</small>
        {[100,500].map(n => <button key={n} className="verde rounded-lg bg-green-50 p-2 text-sm"
          disabled={quantidade + n > limite} onClick={() => { avisar(''); alterar(quantidade + n) }}>+{n}g</button>)}
      </div>}
    {item.sobEncomenda ? <small>Sob encomenda</small> : <>
    {saldo < item.passoQuantidade ? <span className="selo mb-3 bg-orange-100 text-orange-900">Esgotado</span>
      : <p className="mb-3 text-sm">Restam <b>{fmt(saldo)}</b> disponíveis</p>}
    <div className="text-sm leading-5" aria-live="polite" aria-atomic="true">
      <b>{progresso}</b>
      {!atingiuMeta && <> · {falta}{!promo && !quantidade && ' para liberar o desconto'}</>}
      {quantidade > 0 && <small className="block">{composicao}</small>}
    </div>
    <div className={'barra-meta' + (atingiuMeta ? ' atingida' : '')}
      role="progressbar" aria-label={'Meta de ' + item.nome} aria-valuenow={percentualProjetado}
      aria-valuetext={progresso + (atingiuMeta ? ' · Meta atingida' : ' · ' + falta)}>
      <span className="projecao" style={{ width: percentualProjetado + '%' }}/>
      <span className="base" style={{ width: percentualBase + '%' }}/>
    </div>
    {!promo && atingiuMeta && quantidade > 0 && <small className="block verde">O desconto depende da meta da lista no momento do Pix.</small>}
    {propria > 0 && <small>Você pode escolher até {fmt(limite)}, incluindo sua reserva.</small>}
    </>}
  </article>
}
