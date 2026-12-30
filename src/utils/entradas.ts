import type { ItemBarca } from '../types/index.ts'

export function lerDecimal(valor: string | number) {
  const texto = String(valor).trim()
  if (!/^\d+(?:[.,]\d{1,3})?$/.test(texto)) return null
  const n = Number(texto.replace(',', '.'))
  return n <= 999999999.999 ? n : null
}

export function quantidadeDecimal(valor: string | number, aceitaZero = false) {
  const n = lerDecimal(valor)
  if (n === null || (!aceitaZero && n === 0)) {
    throw new Error('Informe uma quantidade ' + (aceitaZero ? 'não negativa' : 'positiva') + ' com até três casas decimais.')
  }
  return n
}

export function somarQuantidade(a: number, b: number) {
  return (Math.round(a * 1000) + Math.round(b * 1000)) / 1000
}

export type Medidas = Pick<ItemBarca, 'unidade' | 'passoQuantidade' | 'quantidadeBasePreco'>
export type Mercadoria = Pick<ItemBarca, 'id' | 'nome' | 'unidade' | 'quantidadeBasePreco'>
export type ProdutoDisponivel = Mercadoria & {
  estoqueAtual: number
  precoNormal: number
  precoPromocional?: number
  promoAtiva: boolean
  passoQuantidade: number
}

export type ProdutoEstoque = Mercadoria & Precos & {
  disponivelBarca: boolean
  versao: string
  estoqueAtual: number
  quantidadeMeta: number
  passoQuantidade: number
  precoComDesconto: number
}

export type Custo = { produtoId: string, estoqueAtual: number, precoCusto: number, precoPromocional?: number }
export type Precos = Partial<Medidas> & { precoCusto: number, precoNormal: number, precoPromocional?: number, promocaoAtiva: boolean }
export type Entrada = {
  id: string
  nomeItem: string
  produtoId?: string
  quantidade: number
  status: 'pendente' | 'aprovado' | 'rejeitado'
}

export function normalizarNome(nome: string) {
  return nome.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim().replace(/\s+/g, ' ')
}

// Aceita uma troca, inserção ou remoção, além da busca por trecho.
export function semelhante(nome: string, busca: string) {
  const a = normalizarNome(nome), b = normalizarNome(busca)
  if (!b) return false
  if (a.includes(b) || b.includes(a)) return true
  if (b.length < 4 || Math.abs(a.length - b.length) > 1) return false
  let i = 0
  while (a[i] === b[i]) i++
  return a.slice(i + Number(a.length >= b.length)) === b.slice(i + Number(b.length >= a.length))
}

export function unirEstoque(itens: ItemBarca[], custos: Custo[]) {
  const porId = new Map(custos.map(c => [c.produtoId, c]))
  return itens.map(i => {
    const custo = porId.get(i.id)
    return {
      ...i, estoqueAtual: custo?.estoqueAtual ?? 0, precoCusto: custo?.precoCusto ?? 0,
      precoPromocional: custo?.precoPromocional ?? i.precoPromocional, promocaoAtiva: !!i.promocaoAtiva,
    }
  })
}
