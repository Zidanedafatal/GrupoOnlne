import type { ItemBarca } from '../types/index.ts'

export const podeVerEstoque = (role?: string) => role === 'ceo'

type Valor = number | string | null | undefined
function valor(v: Valor) {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? n : 0
}

export function calcularMargens(custo: Valor, normal: Valor, promo?: Valor) {
  const c = valor(custo)
  function calcular(venda: number) {
    const lucroBruto = venda - c
    return {
      lucroBruto,
      margemPercentual: venda > 0 ? lucroBruto / venda * 100 : 0,
      markupPercentual: c > 0 ? lucroBruto / c * 100 : 0,
    }
  }
  return { normal: calcular(valor(normal)), promo: valor(promo) ? calcular(valor(promo)) : null }
}

export function ofertaAtiva(item: ItemBarca) {
  return item.promocaoAtiva ? valor(item.precoPromocional) : 0
}

export function precosPedido(item: ItemBarca) {
  const promo = ofertaAtiva(item)
  return {
    precoUnitarioNormal: promo || item.precoNormal,
    precoUnitarioComDesconto: promo || item.precoComDesconto,
    ...(promo ? { precoReferencia: item.precoNormal } : {}),
  }
}
