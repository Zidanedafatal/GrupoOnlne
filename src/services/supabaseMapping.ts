const colunas: Record<string, string> = {
  divisaoSeparacao: 'divisao_separacao',
  valorEntrega: 'valor_entrega',
  quantidadeMeta: 'meta_quantidade', precoComDesconto: 'preco_desconto',
}
const campos = Object.fromEntries(Object.entries(colunas).map(([k, v]) => [v, k]))

function converter(valor: unknown, chave: (k: string) => string): unknown {
  if (Array.isArray(valor)) return valor.map(item => converter(item, chave))
  if (!valor || typeof valor !== 'object') return valor
  return Object.fromEntries(Object.entries(valor)
    .filter(([, v]) => v != null)
    .map(([k, v]) => [chave(k), k === 'compras' ? v : k === 'reservas'
      ? Object.fromEntries(Object.entries(v).map(([id, r]) => [id, converter(r, chave)]))
      : converter(v, chave)]))
}

export function paraBanco(valor: unknown) {
  return converter(valor, k => colunas[k] ?? k.replace(/[A-Z]/g, c => '_' + c.toLowerCase()))
}

export function doBanco<T>(valor: unknown): T {
  return converter(valor, k => campos[k] ?? k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())) as T
}
