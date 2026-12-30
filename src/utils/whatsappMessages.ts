import { ofertaAtiva } from './estoqueMargem.ts'
import type { Barca, Pedido } from '../types'
import { instrucaoSeparacao, calcularMetaProduto, formatarQuantidade, resumirPix } from './barcaCalculations.ts'
import { dinheiro } from './cliente.ts'
import { diaPedido, fusoPedidos, localizador } from './localizador.ts'

const reais = (n: number) => dinheiro(n).replaceAll('\u00a0', ' ')
import { padrao } from './configuracoes.ts'

export function preencher(modelo: string, valores: Record<string, string>) {
  return modelo.replace(/\{(\w+)\}/g, (original, nome) =>
    Object.hasOwn(valores, nome) ? valores[nome] : original).split('\n').filter(linha => linha.trim()).join('\n')
}

export function gerarMensagemDivulgacaoBarca(b: Barca, urlPublica: string, modelo = padrao.templatesWhatsapp.divulgacao) {
  return preencher(modelo, {
    titulo: b.titulo, descricao: b.descricao.trim(),
    produtos: b.itens.filter(i => i.ativo).map(i => i.sobEncomenda
      ? '• ' + i.nome + ' · ' + reais(i.precoNormal) + ' / ' + formatarQuantidade(i.quantidadeBasePreco, i.unidade)
      : '• ' + i.nome + ' (' +
      formatarQuantidade(i.quantidadeBasePreco, i.unidade) + ') de ' + reais(i.precoNormal) +
      ' por ' + (ofertaAtiva(i) ? reais(ofertaAtiva(i)) :
        reais(i.precoComDesconto) + ' ao atingir ' + formatarQuantidade(i.quantidadeMeta, i.unidade))).join('\n'),
    entrega: reais(b.valorEntrega),
    prazo: b.encerramentoEm ? 'Prazo: ' + new Date(b.encerramentoEm).toLocaleString('pt-BR', {
      timeZone: fusoPedidos, dateStyle: 'short', timeStyle: 'short',
    }) + ' (Brasília)' : '',
    convite: b.status === 'ABERTA' && b.pagamentosLiberados === false ? 'Faça sua reserva. Meta geral de ' + b.metaTotal : b.status === 'ABERTA' ? 'Anote seu pedido aqui:' : 'Lista fechada para novos pedidos.',
    link: urlPublica,
  })
}

export function gerarMensagemMetaBatida(b: Barca, urlPublica: string, modelo = padrao.templatesWhatsapp.meta) {
  const produtos = b.itens.filter(i => i.ativo && calcularMetaProduto(i, b).atingiuMeta)
  return preencher(modelo, { titulo: b.titulo, meta: produtos.length ? 'Meta batida! ' + produtos.map(i => i.nome).join(', ')
    : b.status === 'ABERTA' ? 'Estamos fechando a lista!' : 'Lista fechada!',
    link: urlPublica })
}

export function gerarMensagemCobrancaCliente(b: Barca, p: Pedido, valorAtual: number, modelo = padrao.templatesWhatsapp.cobranca) {
  const resumo = resumirPix(p, b)
  const numero = p.numeroPedido ?? p.numeroPedidoDia
  const codigo = p.codigoPedido ?? (p.dataPedido ?? diaPedido(p.createdAt)).replaceAll('-', '') + '-' + numero
  return preencher(modelo, {
    nome: p.nomeCliente, titulo: b.titulo,
    pedido: numero ? 'Pedido #' + numero + ' (' + codigo + ')' : 'Seu pedido',
    itens: resumo.linhas.map(l => '• ' + formatarQuantidade(l.quantidade, l.unidade) + ' ' + l.nome + instrucaoSeparacao(l) + ' — ' + reais(l.subtotal)).join('\n'),
    preco: resumo.economia > 0 ? 'Preço promocional aplicado!' : 'Preço normal',
    entrega: reais(resumo.valorEntrega), total: reais(valorAtual),
    pix: b.pix.chavePix, titular: b.pix.beneficiario,
  })
}

export function gerarMensagemComprovanteCliente(b: Barca, p: Pedido, modelo?: string) {
  const resumo = resumirPix(p, b)
  const numero = p.numeroPedido ?? p.numeroPedidoDia
  const codigo = p.codigoPedido ?? (numero
    ? (p.dataPedido ?? diaPedido(p.createdAt)).replaceAll('-', '') + '-' + numero : '')
  const valores = {
    nome: p.nomeCliente, barca: b.titulo, codigo,
    pedido: localizador({ ...p, numeroPedido: numero }),
    itens: resumo.linhas.map(l => '• ' + formatarQuantidade(l.quantidade, l.unidade) + ' ' + l.nome + instrucaoSeparacao(l) +
      (resumo.tipo === 'historico' ? '' : ' — ' + reais(l.subtotal))).join('\n'),
    entrega: resumo.valorEntrega ? reais(resumo.valorEntrega) : 'Grátis',
    total: reais(p.valorRedefinido && p.valorFinal !== undefined ? p.valorFinal : resumo.totalComDesconto), observacao: p.observacao?.trim() ?? '',
  }
  return renderizarComprovante(modelo, valores)
}

export function renderizarComprovante(modelo: string | undefined, valores: Record<
  'nome' | 'barca' | 'codigo' | 'pedido' | 'itens' | 'entrega' | 'total' | 'observacao', string
>) {
  const original = padrao.templatesWhatsapp.comprovanteCliente
  return preencher(modelo?.trim() || original, valores) || preencher(original, valores)
}
