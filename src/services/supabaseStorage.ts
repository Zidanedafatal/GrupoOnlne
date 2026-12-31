import { sessaoCliente } from './clientes.ts'
import type { NovaBarcaInput, ResumoBarcaEncerrada, AcaoChecklist, Barca, EdicaoPedido, EdicaoPedidoAdmin, NovoPedido, NovoPedidoAdmin, Pedido, StatusPedido } from '../types'
import { ambienteLoja, barcaSelecionada } from './ambiente.ts'
import { painel, supabase } from './supabaseClient.ts'
import { doBanco, paraBanco } from './supabaseMapping.ts'

import { acesso, lembrarPedido } from './acessoPedido.ts'

async function rpc<T>(nome: string, args: Record<string, unknown>): Promise<T> {
  if (!supabase) throw new Error('Supabase não configurado.')
  const loja = ['ler_barca','criar_pedido','editar_pedido','cancelar_meu_pedido','alterar_status'].includes(nome)
  const { data, error } = loja
    ? await supabase.rpc('loja_cliente', { ...args, acao: nome, sessao: sessaoCliente() })
    : await supabase.rpc(nome, args)
  if (error) throw new Error(error.message)
  if (data == null && nome !== 'ler_barca' && nome !== 'ler_barca_admin') throw new Error('Barca não encontrada.')
  return doBanco<T>(data)
}

export const liberarPagamentos = (id: string) => rpc<Barca>('liberar_pagamentos_barca', { p_barca: id })
export const adicionarEncomenda = (id: string, nome: string, unidade: string, preco: number, passo: number) =>
  rpc<Barca>('adicionar_encomenda_barca', { p_barca: id, p_nome: nome, p_unidade: unidade, p_preco: preco, p_passo: passo })

export async function getBarca(token = acesso(barcaSelecionada()).token) {
  const p_barca = barcaSelecionada() ?? null
  const b = painel()
    ? await rpc<Barca | null>('ler_barca_admin', { p_barca })
    : await rpc<Barca | null>('ler_barca', { p_barca, p_token: token ?? null, p_ambiente: ambienteLoja() })
  if (!b) return null
  if (b.valorEntrega === undefined) throw new Error('Aplique a migration de entrega no Supabase.')
  if (b.itens.some(i => i.ativo && b.reservas?.[i.id]?.quantidadeNaLista === undefined)) {
    throw new Error('O banco precisa da atualização da lista de pedidos. Avise o organizador.')
  }
  return b
}

export function reordenarItensBarca(id: string, itens: string[]) {
  return rpc<Barca>('reordenar_itens_barca', { p_barca: id, p_itens: itens })
}

export function adicionarProdutoBarca(barca: string, produto: string, quantidade?: number) {
  return rpc<Barca>('adicionar_produto_barca', { p_barca: barca, p_produto: produto, p_quantidade: quantidade ?? null })
}

export function saveBarca(b: Barca) {
  const { id, titulo, descricao, status, encerramentoEm, valorEntrega, pix, itens, updatedAt } = b
  return rpc<Barca>('salvar_barca', {
    dados: paraBanco({ id, titulo, descricao, status, encerramentoEm, valorEntrega, pix, itens, updatedAt }),
  })
}

export async function createPedido(entrada: NovoPedido, versao?: string) {
  const resposta = await rpc<{ pedido: Pedido & { valorPix: number }; token: string }>(
    'criar_pedido', { dados: paraBanco(entrada), versao: versao ?? null, p_ambiente: ambienteLoja() },
  )
  lembrarPedido(entrada.barcaId, resposta.pedido.id, resposta.token)
  return resposta.pedido
}

export async function listarPendencias() {
  return rpc<import('../utils/pendencias.ts').Pendencia[]>('listar_pendencias', {})
}

export async function definirPagamento(id: string, status: string) {
  if (!supabase) throw new Error('Supabase indisponível.')
  const { error } = await supabase.rpc('definir_status_pagamento', { p_pedido: id, p_status: status })
  if (error) throw new Error(error.message)
}

export async function ajustarPendencia(id: string, valor: number, observacao: string) {
  if (!supabase) throw new Error('Supabase indisponível.')
  const { error } = await supabase.rpc('atualizar_valor_pendencia', {
    p_pedido: id, p_novo_valor: valor, p_observacao: observacao,
  })
  if (error) throw new Error(error.message)
}

export async function updatePedidoStatus(id: string, status: StatusPedido) {
  const cliente = status === 'AGUARDANDO_CONFIRMACAO'
  if (!cliente) return rpc<Pedido>('status_pedido_admin', { p_id: id, destino: status })
  const pedido = await rpc<Pedido>('alterar_status', {
    p_id: id, p_ambiente: ambienteLoja(), p_token: acesso(barcaSelecionada()).token ?? null,
  })
  return pedido
}

export function atualizarChecklist(barcaId: string, acao: AcaoChecklist) {
  return rpc<Barca>('marcar_checklist', { p_barca: barcaId, acao })
}

export function editarPedido(id: string, entrada: EdicaoPedido, token: string) {
  return rpc<Pedido>('editar_pedido', { p_id: id, p_ambiente: ambienteLoja(), p_token: token, dados: paraBanco(entrada) })
}

export function cancelarMeuPedido(id: string, token: string) {
  return rpc<Pedido>('cancelar_meu_pedido', { p_id: id, p_ambiente: ambienteLoja(), p_token: token })
}

export function editarPedidoAdmin(id: string, entrada: EdicaoPedidoAdmin) {
  return rpc<Pedido>('editar_pedido_admin', { p_id: id, dados: paraBanco(entrada) })
}

export function encerrarBarca(barcaId: string) {
  return rpc<Pick<Barca, 'id' | 'titulo' | 'status' | 'encerradaEm'>>('encerrar_barca', { p_barca_id: barcaId })
}

export function criarNovaBarca(entrada: NovaBarcaInput) {
  // O banco calcula o saldo de todos os produtos sem ajuste manual.
  const dados = entrada.copiarItensDeBarcaId
    ? { ...entrada, modoCopiaEstoque: entrada.modoCopiaEstoque ?? 'SALDO_PAGOS' }
    : entrada
  return rpc<Barca>('criar_nova_barca', { dados: paraBanco(dados) })
}

export function listarBarcasEncerradas() {
  return rpc<ResumoBarcaEncerrada[]>('listar_barcas_encerradas', {})
}

export function lerBarcaEncerrada(barcaId: string) {
  return rpc<Barca>('ler_barca_encerrada', { p_barca_id: barcaId })
}

export function criarPedidoAdmin(entrada: NovoPedidoAdmin) {
  return rpc<Pedido>('criar_pedido_admin', { dados: paraBanco(entrada) })
}

import type { ConfiguracoesSistema, TextosPublicos } from '../types'

export const lerTextos = () => rpc<TextosPublicos>('ler_textos_sistema', { p_ambiente: ambienteLoja() })
export const lerConfiguracoes = () => rpc<ConfiguracoesSistema>('ler_configuracoes_sistema', {})
export const salvarConfiguracoes = (c: ConfiguracoesSistema) =>
  rpc<ConfiguracoesSistema>('salvar_configuracoes_sistema', { dados: paraBanco(c) })
