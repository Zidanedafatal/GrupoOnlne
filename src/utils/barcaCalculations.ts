import { ofertaAtiva, precosPedido } from './estoqueMargem.ts'
import { dinheiro } from './cliente.ts'
import type {
  ModoCopiaEstoque,
  UnidadeMedida,
  Barca,
  ItemBarca,
  ItemConsolidadoCompras,
  ItemPedido,
  Pedido,
  QuantidadesReservadas,
  ResultadoMetaProduto,
  ResultadoValorPedido,
} from '../types'

export function calcularQuantidadesReservadas(
  barca: Barca,
): Record<string, QuantidadesReservadas> {
  if (barca.reservas) return barca.reservas
  const resultado: Record<string, Required<QuantidadesReservadas>> = Object.create(null)
  for (const item of barca.itens) {
    resultado[item.id] = {
      quantidadeNaLista: 0, quantidadePago: 0, quantidadeAnotada: 0, quantidadeAguardandoConfirmacao: 0,
    }
  }
  for (const pedido of barca.pedidos) {
    if (pedido.status === 'CANCELADO') continue
    const campo = pedido.status === 'PAGO' ? 'quantidadePago' : pedido.status === 'AGUARDANDO_PIX'
      ? 'quantidadeAnotada' : 'quantidadeAguardandoConfirmacao'
    for (const linha of pedido.itens) {
      const r = resultado[linha.itemBarcaId]
      if (!r) continue
      r[campo] = Number((r[campo] + linha.quantidade).toFixed(6))
      r.quantidadeNaLista = Number((r.quantidadeNaLista + linha.quantidade).toFixed(6))
    }
  }
  return resultado
}

export function calcularMetaProduto(item: ItemBarca, barca: Barca) {
  return progressoLista(item, calcularQuantidadesReservadas(barca)[item.id])
}

export function calcularProgressoComCarrinho(
  quantidadeNaLista: number,
  quantidadeMeta: number,
  quantidadeNoCarrinho: number,
  quantidadeNoPedidoAtual = 0,
) {
  const baseSemMeuPedido = Math.max(0, Number((quantidadeNaLista - quantidadeNoPedidoAtual).toFixed(6)))
  const totalProjetado = Number((baseSemMeuPedido + quantidadeNoCarrinho).toFixed(6))
  const faltando = Math.max(0, Number((quantidadeMeta - totalProjetado).toFixed(6)))
  const percentual = (n: number) => quantidadeMeta > 0
    ? Math.min(100, Math.max(0, n / quantidadeMeta * 100))
    : 0

  return {
    baseSemMeuPedido, totalProjetado, faltando,
    percentualBase: percentual(baseSemMeuPedido),
    percentualProjetado: percentual(totalProjetado),
    atingiuMeta: quantidadeMeta > 0 && totalProjetado >= quantidadeMeta,
    metaJaAtingidaAntes: quantidadeMeta > 0 && baseSemMeuPedido >= quantidadeMeta,
  }
}

export function progressoLista(item: ItemBarca, reserva: QuantidadesReservadas): ResultadoMetaProduto & {
  atingiuMetaNaLista: boolean; saldo: number
} {
  const { quantidadeNaLista } = reserva
  const quantidadeMeta = item.quantidadeMeta
  const { atingiuMeta, percentualProjetado } = calcularProgressoComCarrinho(quantidadeNaLista, quantidadeMeta, 0)
  return {
    quantidadeNaLista, quantidadeMeta, atingiuMeta, atingiuMetaNaLista: atingiuMeta,
    saldo: saldoDisponivel(item, reserva),
    percentualProgresso: percentualProjetado,
  }
}

export function formatarQuantidade(n: number, unidade: UnidadeMedida) {
  if (unidade === 'g' && n >= 1000) return (n / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 6 }) + ' kg'
  return n.toLocaleString('pt-BR') + (unidade === 'g' ? 'g' : ' ' + unidade)
}

export function saldoDisponivel(item: ItemBarca, reserva: QuantidadesReservadas) {
  return Math.max(0, Number((item.quantidadeDisponivel - reserva.quantidadeNaLista).toFixed(6)))
}

export function formatarDivisaoSeparacao(divisao?: number[]) {
  return divisao && divisao.length > 1 ? divisao.map(n => n.toLocaleString('pt-BR')).join(' + ') : null
}

export function instrucaoSeparacao(linha: { divisaoSeparacao?: number[] }) {
  const texto = formatarDivisaoSeparacao(linha.divisaoSeparacao)
  return texto ? ' — separar: ' + texto : ''
}

export function validarDivisao(divisao: number[] | undefined, quantidade: number, passo: number) {
  if (divisao == null) return
  if (!Array.isArray(divisao) || divisao.length > 20) throw new Error('Informe até 20 pacotes.')
  if (!divisao.length) return
  let soma = 0
  for (const n of divisao) {
    const mil = Math.round(n * 1000)
    if (!Number.isSafeInteger(mil) || mil / 1000 !== n || n <= 0 || mil % Math.round(passo * 1000) !== 0)
      throw new Error('Cada pacote deve ser positivo e múltiplo de ' + passo + '.')
    soma += mil
  }
  if (soma / 1000 !== quantidade) throw new Error('A soma dos pacotes deve ser igual à quantidade.')
  return divisao.length > 1 ? [...divisao] : undefined
}

export function centavos(quantidade: number, base: number, preco: number) {
  // Quantidades em milésimos e preço em centavos, com um único arredondamento por linha.
  const divisor = BigInt(Math.round(base * 1000))
  const valor = BigInt(Math.round(quantidade * 1000)) * BigInt(Math.round(preco * 100))
  return Number((valor + divisor / 2n) / divisor)
}

export function cobrancaProduto(unidade: UnidadeMedida, anterior?: ItemBarca) {
  const manter = anterior?.unidade === unidade
  const padrao = unidade === 'g' ? 100 : 1
  return {
    unidade,
    passoQuantidade: manter ? anterior.passoQuantidade : 1,
    quantidadeBasePreco: manter ? anterior.quantidadeBasePreco : padrao,
  }
}

export function estoqueTotal(saldo: number, reserva?: QuantidadesReservadas) {
  return Number((saldo + (reserva?.quantidadeNaLista ?? 0)).toFixed(6))
}

type Linha = Omit<ItemPedido, 'id' | 'pedidoId'>
export type MetasNaCompra = Record<string, number>

function detalhar(itens: Linha[], barca: Barca, metas?: MetasNaCompra) {
  const reservas = calcularQuantidadesReservadas(barca)
  const produtos = new Map(barca.itens.map(item => [item.id, item]))
  let normal = 0
  let cobrado = 0
  const linhas = itens.map(linha => {
    const item = produtos.get(linha.itemBarcaId)
    if (!item) throw new Error('Produto do pedido não encontrado.')
    const meta = progressoLista(item, reservas[item.id] ?? { quantidadeNaLista: 0 })
    const faltam = metas?.[item.id] ?? Math.max(0, Number((meta.quantidadeMeta - meta.quantidadeNaLista).toFixed(6)))
    const atingiuMeta = faltam === 0 || linha.precoReferencia !== undefined
    const preco = atingiuMeta ? linha.precoUnitarioComDesconto : linha.precoUnitarioNormal
    const subtotal = centavos(linha.quantidade, linha.quantidadeBasePreco, preco)
    normal += centavos(linha.quantidade, linha.quantidadeBasePreco, linha.precoReferencia ?? linha.precoUnitarioNormal)
    cobrado += subtotal
    const base = formatarQuantidade(linha.quantidadeBasePreco, item.unidade)
    const selo = atingiuMeta ? 'Preço promocional' : 'Preço normal'
    const detalhe = atingiuMeta ? '' : 'Faltam ' + formatarQuantidade(faltam, item.unidade)
      + ' na lista para liberar ' + dinheiro(linha.precoUnitarioComDesconto) + ' / ' + base + '.'
    return {
      ...linha, nome: item.nome, unidade: item.unidade, subtotal: subtotal / 100,
      preco, base, atingiuMeta, faltam, selo, detalhe,
    }
  })
  const promocoes = linhas.filter(l => l.atingiuMeta).length
  const tipo = !promocoes ? 'normal' : promocoes === linhas.length ? 'promocional' : 'misto'
  const economia = (normal - cobrado) / 100
  const avisos = {
    promocional: 'Todos os itens estão com preço promocional (economia de ' + dinheiro(economia) + ').',
    misto: 'Parte dos itens está com preço promocional e parte com preço normal. Confira o selo de cada item.',
    normal: 'Este pedido está sendo cobrado no preço normal, pois as metas ainda não foram atingidas.',
  }
  return {
    linhas, quantidade: linhas.length, tipo, aviso: avisos[tipo], economia,
    valorNormal: normal / 100, valorComDesconto: cobrado / 100,
  }
}

export function normalizarEntrega(valor: number) {
  if (!Number.isFinite(valor) || valor < 0 || valor >= 9999999999.995) {
    throw new Error('Valor de entrega inválido.')
  }
  return Math.round(Number((valor * 100).toPrecision(15))) / 100
}

export function calcularTotalComEntrega(subtotal: number, valorEntrega: number) {
  return (Math.round(subtotal * 100) + Math.round(normalizarEntrega(valorEntrega) * 100)) / 100
}

function comEntrega<T extends { valorNormal: number; valorComDesconto: number }>(itens: T, taxa = 0) {
  const valorEntrega = normalizarEntrega(taxa)
  return {
    ...itens, valorEntrega,
    totalNormal: calcularTotalComEntrega(itens.valorNormal, valorEntrega),
    totalComDesconto: calcularTotalComEntrega(itens.valorComDesconto, valorEntrega),
  }
}

function precoDinamico(pedido: Pedido, barca: Barca) {
  return pedido.status === 'AGUARDANDO_PIX' && barca.status !== 'ENCERRADA'
}

export function fechamentoPedido(pedido: Pedido, barca: Barca) {
  const entrega = pedido.valorEntrega ?? 0
  const total = precoDinamico(pedido, barca) || pedido.valorPix === undefined
    ? calcularValorPedido(pedido, barca).totalComDesconto : pedido.valorPix
  return { total, entrega, subtotal: (Math.round(total * 100) - Math.round(entrega * 100)) / 100 }
}

export function calcularValorPedido(pedido: { itens: Linha[]; valorEntrega?: number }, barca: Barca): ResultadoValorPedido {
  const { valorNormal, valorComDesconto, economia } = detalhar(pedido.itens, barca)
  return comEntrega({ valorNormal, valorComDesconto, economia }, pedido.valorEntrega ?? 0)
}

export function resumirCarrinho(barca: Barca, quantidades: Record<string, number>, anterior?: Pedido, divisoes: Record<string, number[] | undefined> = {}) {
  const reservas = { ...calcularQuantidadesReservadas(barca) }
  for (const item of barca.itens) {
    const previa = anterior?.itens.find(l => l.itemBarcaId === item.id)?.quantidade ?? 0
    const { totalProjetado } = calcularProgressoComCarrinho(
      reservas[item.id]?.quantidadeNaLista ?? 0, item.quantidadeMeta, quantidades[item.id] ?? 0, previa,
    )
    reservas[item.id] = { quantidadeNaLista: totalProjetado }
  }
  const itens = detalhar(barca.itens.filter(item => item.ativo && quantidades[item.id] > 0).map(item => ({
    itemBarcaId: item.id,
    quantidadeBasePreco: item.quantidadeBasePreco,
    quantidade: quantidades[item.id], divisaoSeparacao: divisoes[item.id],
    ...precosPedido(item),
  })), { ...barca, reservas })
  return comEntrega(itens, anterior ? anterior.valorEntrega ?? 0 : barca.valorEntrega)
}

export function mesmosItens(pedido: Pedido, itens: Pick<ItemPedido, 'itemBarcaId' | 'quantidade'>[]) {
  return itens.length === pedido.itens.length && pedido.itens.every(l =>
    itens.some(i => l.itemBarcaId === i.itemBarcaId && l.quantidade === i.quantidade))
}

export function resumirPix(pedido: Pedido, barca: Barca, metas?: MetasNaCompra) {
  if (precoDinamico(pedido, barca)) return comEntrega(detalhar(pedido.itens, barca), pedido.valorEntrega ?? 0)
  const valorPix = pedido.valorPix === undefined ? undefined : fechamentoPedido(pedido, barca).subtotal
  return comEntrega(detalharPix({ ...pedido, valorPix }, barca, metas), pedido.valorEntrega ?? 0)
}

function detalharPix(pedido: Pedido, barca: Barca, metas?: MetasNaCompra) {
  const resumo = detalhar(pedido.itens, barca, metas)
  if (pedido.valorPix === undefined || pedido.valorPix === resumo.valorComDesconto) return resumo
  const distintos = pedido.itens.every(l =>
    centavos(l.quantidade, l.quantidadeBasePreco, l.precoUnitarioNormal) >
    centavos(l.quantidade, l.quantidadeBasePreco, l.precoUnitarioComDesconto))
  if (distintos && pedido.valorPix === resumo.valorNormal) {
    const linhas = resumo.linhas.map(l => ({
      ...l, selo: 'Preço normal', atingiuMeta: false, preco: l.precoUnitarioNormal,
      subtotal: centavos(l.quantidade, l.quantidadeBasePreco, l.precoUnitarioNormal) / 100,
      detalhe: l.detalhe || 'A meta mudou após a revisão. O preço original foi mantido.',
    }))
    return { ...resumo, linhas, tipo: 'normal', economia: 0, valorComDesconto: pedido.valorPix,
      aviso: 'Na criação do pedido, todos os itens foram cobrados pelo preço normal.' }
  }
  if (distintos) {
    const promocional = detalhar(pedido.itens, barca, Object.fromEntries(pedido.itens.map(l => [l.itemBarcaId, 0])))
    if (promocional.valorComDesconto === pedido.valorPix) return promocional
  }
  // Pedidos antigos sem registro da meta podem ter mais de uma combinação de descontos.
  return {
    ...resumo, tipo: 'historico', valorComDesconto: pedido.valorPix,
    aviso: 'Valor fixado na criação. As metas mudaram e não há detalhamento histórico dos descontos.',
  }
}

export function textoPrecos(resumo: ReturnType<typeof resumirCarrinho>) {
  return [...resumo.linhas.map(l => {
    const nome = formatarQuantidade(l.quantidade, l.unidade) + ' ' + l.nome + instrucaoSeparacao(l)
    if (resumo.tipo === 'historico') return nome
    return nome + ' • ' + dinheiro(l.preco) + ' / ' + l.base + ' • ' + dinheiro(l.subtotal)
      + ' (' + l.selo + ')' + (l.detalhe ? '\n' + l.detalhe : '')
  }), resumo.aviso].join('\n')
}

export function calcularConsolidadoCompras(
  barca: Barca,
  incluir: boolean | 'todos' = false,
): ItemConsolidadoCompras[] {
  const reservas = calcularQuantidadesReservadas(barca)
  const lista: ItemConsolidadoCompras[] = []
  for (const item of barca.itens) {
    const r = reservas[item.id]
    const quantidade = incluir === 'todos' ? r.quantidadeNaLista :
      Number(((r.quantidadePago ?? 0) + (incluir ? r.quantidadeAguardandoConfirmacao ?? 0 : 0)).toFixed(6))
    if (quantidade <= 0) continue
    const { atingiuMeta } = progressoLista(item, r)
    const precoUnitario = ofertaAtiva(item) || (atingiuMeta ? item.precoComDesconto : item.precoNormal)
    lista.push({
      itemBarcaId: item.id,
      nome: item.nome,
      unidade: item.unidade,
      quantidade,
      precoUnitario,
      valorTotal: centavos(quantidade, item.quantidadeBasePreco, precoUnitario) / 100,
      atingiuMeta,
    })
  }
  return lista
}

export function resumirRodada(barca: Barca, incluir: boolean | 'todos' = false) {
  const produtos = calcularConsolidadoCompras(barca, incluir).map(item => ({
    ...item, comprado: barca.checklist?.compras[item.itemBarcaId] === item.quantidade,
  }))
  const catalogo = new Map(barca.itens.map(item => [item.id, item]))
  const embalados = new Set(barca.checklist?.embalados)
  const pedidos = barca.pedidos.filter(p => p.status === 'PAGO' ||
    (incluir === 'todos' && p.status === 'AGUARDANDO_PIX') || (incluir && p.status === 'AGUARDANDO_CONFIRMACAO')).map(p => {
    const itens = p.itens.map(linha => {
      const item = catalogo.get(linha.itemBarcaId)!
      return {
        id: linha.id, nome: item.nome, quantidade: formatarQuantidade(linha.quantidade, item.unidade), divisaoSeparacao: linha.divisaoSeparacao,
        produtoId: item.id, unidade: item.unidade, quantidadeOriginal: linha.quantidade,
        embalado: embalados.has(linha.id),
      }
    })
    const numero = p.whatsappCliente.replace(/\D/g, '')
    const whatsapp = numero.length <= 11 ? '55' + numero : numero
    return { ...p, ...fechamentoPedido(p, barca), whatsapp, itens, separado: itens.every(i => i.embalado) }
  })
  return {
    produtos, pedidos,
    clientes: new Set(pedidos.map(p => p.whatsapp)).size,
    separados: pedidos.filter(p => p.separado).length,
    comprados: produtos.filter(i => i.comprado).length,
    total: produtos.reduce((n, item) => n + Math.round(item.valorTotal * 100), 0) / 100,
  }
}

export function textoListaCompras(titulo: string, rodada: ReturnType<typeof resumirRodada>) {
  return [
    'LISTA DE COMPRAS - ' + titulo,
    ...rodada.produtos.map(i => '- ' + i.nome + ': ' + formatarQuantidade(i.quantidade, i.unidade)
      + (i.atingiuMeta ? ' (Meta batida)' : '')),
    'Total estimado: ' + dinheiro(rodada.total).replaceAll('\u00a0', ' '),
  ].join('\n')
}

type ProdutoSeparacao = { divisaoSeparacao?: number[]; nome: string; unidade: UnidadeMedida; quantidade: number }

const grafemas = new Intl.Segmenter('pt-BR', { granularity: 'grapheme' })

function linhaSeparacao({ nome, unidade, quantidade, divisaoSeparacao }: ProdutoSeparacao) {
  const inicio = grafemas.segment(nome).containing(0)?.segment ?? ''
  const emoji = /[\p{Extended_Pictographic}\p{Regional_Indicator}\u20e3]/u.test(inicio) ? inicio : ''
  const partes = divisaoSeparacao && divisaoSeparacao.length > 1 ? divisaoSeparacao : [quantidade]
  const qtd = partes.map(n => n.toLocaleString('pt-BR', { useGrouping: false })).join('+')
  return [emoji, qtd, unidade, nome.slice(emoji.length).trimStart()].filter(Boolean).join(' ')
}

export function textoListaSeparacao(rodada: ReturnType<typeof resumirRodada>, incluirTotal = false) {
  const pessoas = new Map<string, { nome: string; notas: string[]; itens: Map<string, ProdutoSeparacao>; total: number; entrega: number }>()
  const limpar = (s: string) => s.trim().replace(/\s+/g, ' ')
  for (const pedido of rodada.pedidos) {
    const nome = limpar(pedido.nomeCliente)
    const chave = pedido.whatsapp + '/' + nome.toLocaleLowerCase('pt-BR')
    const pessoa = pessoas.get(chave) ?? { nome, notas: new Array<string>(), itens: new Map<string, ProdutoSeparacao>(), total: 0, entrega: 0 }
    if (pedido.observacao?.trim()) pessoa.notas.push(limpar(pedido.observacao))
    pessoa.total += Math.round(pedido.total * 100)
    pessoa.entrega += Math.round(pedido.entrega * 100)
    for (const item of pedido.itens) {
      const chaveProduto = item.divisaoSeparacao ? item.id : item.produtoId
      const total = (pessoa.itens.get(chaveProduto)?.quantidade ?? 0) + item.quantidadeOriginal
      pessoa.itens.set(chaveProduto, {
        divisaoSeparacao: item.divisaoSeparacao,
        nome: limpar(item.nome).toLocaleLowerCase('pt-BR'),
        unidade: item.unidade, quantidade: Number(total.toFixed(6)),
      })
    }
    pessoas.set(chave, pessoa)
  }

  return Array.from(pessoas.values(), pessoa => {
    const linhas = [pessoa.nome]
    for (const item of pessoa.itens.values()) {
      linhas.push(linhaSeparacao(item))
    }
    for (const nota of pessoa.notas) linhas.push('Obs: ' + nota)
    if (incluirTotal) {
      const taxa = pessoa.entrega ? ' (inclui entrega ' + dinheiro(pessoa.entrega / 100) + ')' : ''
      linhas.push('Total: ' + dinheiro(pessoa.total / 100) + taxa)
    }
    return linhas.join('\n')
  }).join('\n\n')
}

export function conferirEstoque(barca: Barca, modo: ModoCopiaEstoque = 'SALDO_PAGOS') {
  if (!['SALDO_PAGOS','SALDO_LISTA','ESTOQUE_CHEIO'].includes(modo)) throw new Error('Modo de estoque inválido.')
  const reservas = calcularQuantidadesReservadas(barca)
  return barca.itens.filter(i => i.ativo).map(item => {
    const r = reservas[item.id]
    const pagos = r?.quantidadePago ?? 0
    const lista = r?.quantidadeNaLista ?? 0
    const desconto = modo === 'SALDO_PAGOS' ? pagos : modo === 'SALDO_LISTA' ? lista : 0
    return { item, pagos, pendentes: Number((lista - pagos).toFixed(3)),
      saldo: Math.max(0, Number((item.quantidadeDisponivel - desconto).toFixed(3))) }
  })
}
