import type { UnidadeMedida } from '../types/index.ts'

export type StatusPagamento = 'pago' | 'pagar_depois' | 'pendente'
export type ModoAjuste = 'percentual' | 'fixo' | 'final' | 'original'
export interface Pendencia {
  id: string
  nomeCliente: string
  barca: string
  createdAt: string
  statusPagamento: Exclude<StatusPagamento, 'pago'>
  valorOriginal: number
  valorFinal: number
  jurosAplicado: number
  observacaoPendencia?: string
  itens: { nome: string, unidade: UnidadeMedida, quantidade: number }[]
}

// Porcentagem sobre o valor inicial. Arredonda uma única vez, em centavos.
export function calcularAjuste(original: number, modo: ModoAjuste, entrada = '') {
  const texto = modo === 'original' ? '0' : entrada.trim().replace(',', '.')
  if (!/^\d{1,10}(?:\.\d{1,2})?$/.test(texto)) throw new Error('Informe um valor não negativo com até duas casas decimais.')
  const base = BigInt(Math.round(original * 100))
  const n = BigInt(Math.round(Number(texto) * 100))
  const final = modo === 'final' ? n : modo === 'percentual' ? base + (base * n + 5000n) / 10000n : base + n
  if (final > 999999999999n) throw new Error('Valor acima do limite.')
  return { valorFinal: Number(final) / 100, jurosAplicado: Math.max(0, Number(final - base)) / 100 }
}
