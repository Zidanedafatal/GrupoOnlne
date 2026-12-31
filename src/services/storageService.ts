import { atualizarEnderecoLocal, clienteLocal } from './clientes.ts'
import { normalizarNome, type ProdutoEstoque } from '../utils/entradas.ts'
import type { Pendencia, StatusPagamento } from '../utils/pendencias.ts'
import { precosPedido } from '../utils/estoqueMargem.ts'
import { barcaSelecionada, ambienteLoja, chaveAmbiente, lerLocal } from './ambiente.ts'
import { numerarPedidos } from '../utils/localizador.ts'
import type { MetasNaCompra } from '../utils/barcaCalculations.ts'
import { acesso, esquecerPedido, lembrarPedido, registrarLocal, limparLink, tokenLink, tokenLocal } from './acessoPedido.ts'
import { isSupabaseConfigured } from './supabaseClient.ts'
import * as remoto from './supabaseStorage.ts'
import { mockBarca } from '../data/mockData.ts'
import type { ItemBarca, NovaBarcaInput, ResumoBarcaEncerrada, AcaoChecklist, Barca, EdicaoPedido, EdicaoPedidoAdmin, NovoPedido, NovoPedidoAdmin, Pedido, StatusPedido } from '../types'

import { exigirAdmin, getSession } from './authService.ts'
import { validarDivisao, conferirEstoque, calcularTotalComEntrega, fechamentoPedido, mesmosItens, normalizarEntrega, resumirRodada, calcularQuantidadesReservadas, saldoDisponivel, calcularValorPedido } from '../utils/barcaCalculations.ts'

const STORAGE_KEY = 'barca-saas-frios-v3'

function validarQuantidade(valor: number) {
  if (!Number.isFinite(valor) || valor <= 0) {
    throw new Error('A quantidade deve ser positiva e finita.')
  }
}

function validarBarca(barca: Barca) {
  if (!['ABERTA', 'FECHADA'].includes(barca.status) || !barca.pix?.chavePix?.trim()
    || !Array.isArray(barca.itens) || !Array.isArray(barca.pedidos)) {
    throw new Error('Configuração da barca inválida.')
  }
  const ids = new Set<string>()
  for (const item of barca.itens) {
    validarQuantidade(item.quantidadeMeta)
    validarQuantidade(item.passoQuantidade)
    validarQuantidade(item.quantidadeBasePreco)
    if (!item.nome.trim() || !Number.isFinite(item.quantidadeDisponivel)
      || item.quantidadeDisponivel < 0) {
      throw new Error('Confira o nome e o estoque. O limite deve cobrir as reservas.')
    }
    if (!item.id || ids.has(item.id) || item.barcaId !== barca.id
      || !Number.isFinite(item.precoNormal) || !Number.isFinite(item.precoComDesconto)
      || item.precoComDesconto < 0 || item.precoNormal < item.precoComDesconto) {
      throw new Error('Produto ou preço inválido.')
    }
    ids.add(item.id)
  }
  for (const pedido of barca.pedidos) {
    if (pedido.barcaId !== barca.id || !pedido.itens.length
      || !['CANCELADO', 'PAGO', 'AGUARDANDO_PIX', 'AGUARDANDO_CONFIRMACAO'].includes(pedido.status)) {
      throw new Error('Pedido inválido.')
    }
    for (const linha of pedido.itens) {
      validarQuantidade(linha.quantidade)
      if (!ids.has(linha.itemBarcaId) || linha.pedidoId !== pedido.id) {
        throw new Error('Referência inválida em pedido. Desative produtos já pedidos.')
      }
    }
  }
}

const PARALELAS = STORAGE_KEY + '-paralelas'
function paralelas(): Barca[] {
  return JSON.parse(lerLocal(PARALELAS) ?? '[]')
}
function outras(id: string) {
  let principal: Barca | null
  try { principal = JSON.parse(lerLocal(STORAGE_KEY) ?? 'null') }
  catch (cause) { throw new Error('Dados locais inválidos. O conteúdo original foi preservado.', { cause }) }
  return [...(principal ? [principal] : []), ...paralelas()].filter(b => b.id !== id)
}

function gravarAtiva(barca: Barca) {
  const principal = JSON.parse(lerLocal(STORAGE_KEY) ?? 'null')
  const atual = { ...barca, gramasLivres: true }
  delete atual.barcasAbertas
  delete atual.barcasFechadas
  delete atual.totalReservado
  if (!principal || principal.id === barca.id) {
    window.localStorage.setItem(chaveAmbiente(STORAGE_KEY), JSON.stringify(atual))
  } else {
    window.localStorage.setItem(chaveAmbiente(PARALELAS), JSON.stringify([...paralelas().filter(b => b.id !== barca.id), atual]))
  }
}

function resumoAtiva(b: Barca) {
  const { id, titulo, status, tipo, metaTotal, pagamentosLiberados, encerramentoEm } = b
  const totalReservado = b.pedidos.filter(p => p.status !== 'CANCELADO')
    .flatMap(p => p.itens).reduce((q,i) => q+i.quantidade,0)
  return { id, titulo, status, tipo, metaTotal, pagamentosLiberados, encerramentoEm, totalReservado }
}

function comSeletor(b: Barca): Barca {
  const lista = [b,...outras(b.id)].map(resumoAtiva)
  if (lista.length === 1 && !b.tipo) return b
  return { ...b, totalReservado: lista[0].totalReservado,
    barcasAbertas: lista.filter(i => i.status === 'ABERTA'),
    barcasFechadas: lista.filter(i => i.status === 'FECHADA') }
}

function writeBarca(barca: Barca): Barca {
  delete barca.linkGrupoPagos
  validarBarca(barca)
  if (barca.pedidos.some(p => !p.codigoPedido)) numerarPedidos([...[...historico(), ...outras(barca.id)].flatMap(b => b.pedidos), ...barca.pedidos])
  const reservas = calcularQuantidadesReservadas(barca)
  for (const p of barca.pedidos) {
    if (p.status === 'AGUARDANDO_PIX') p.valorPix = calcularValorPedido(p, { ...barca, reservas }).totalComDesconto
    p.valorOriginal ??= p.valorPix
    if (!p.valorRedefinido) p.valorFinal = p.valorPix
    if (p.status === 'PAGO') p.statusPagamento = 'pago'
    else p.statusPagamento ??= 'pendente'
  }
  gravarAtiva(barca)
  return structuredClone(comSeletor(barca))
}

function demonstracao(): Barca {
  const b = structuredClone(mockBarca)
  const ambiente = ambienteLoja()
  if (ambiente !== 'principal') {
    b.id = ambiente + '-' + b.id
    b.pedidos = []
    for (const item of b.itens) item.barcaId = b.id
  }
  return b
}

function readStoredBarca(id = barcaSelecionada()): Barca {
  const alternativa = paralelas().find(b => b.id === id)
  if (alternativa) return alternativa
  const stored = lerLocal(STORAGE_KEY)
  if (stored === 'null') throw new Error('Barca encerrada não pode ser alterada.')
  if (stored === null) return writeBarca(demonstracao())
  try {
    const { gramasLivres, ...barca }: Barca & { gramasLivres?: boolean } = JSON.parse(stored)
    if (id && id !== barca.id) throw new Error('Barca indisponível.')
    if (!gramasLivres) {
      for (const item of barca.itens) {
        if (item.unidade === 'g' && item.passoQuantidade === 100) item.passoQuantidade = 1
      }
    }
    if (barca.valorEntrega === undefined) barca.valorEntrega = 0
    validarBarca(barca)
    const numerar = barca.pedidos.some(p => !p.dataPedido || !p.numeroPedido || !p.codigoPedido)
    if (numerar) {
      numerarPedidos([...[...historico(), ...outras(barca.id)].flatMap(b => b.pedidos), ...barca.pedidos])
    }
    if (!gramasLivres || numerar) gravarAtiva(barca)
    return barca
  } catch (cause) {
    throw new Error('Dados locais inválidos. O conteúdo original foi preservado.', { cause })
  }
}

let ultimaRevisao: { chave: string; id: string; metas: MetasNaCompra } | undefined

export function guardarMetas(id: string, metas: MetasNaCompra) {
  ultimaRevisao = { chave: chaveAmbiente('barca-revisao'), id, metas }
  try {
    window.sessionStorage.setItem(chaveAmbiente('barca-revisao'), JSON.stringify(ultimaRevisao))
  } catch { /* A revisão continua em memória. */ }
}

export function lerMetas(id: string): MetasNaCompra | undefined {
  if (ultimaRevisao?.id === id && ultimaRevisao.chave === chaveAmbiente('barca-revisao')) return ultimaRevisao.metas
  try {
    const dados = JSON.parse(window.sessionStorage.getItem(chaveAmbiente('barca-revisao')) ?? 'null')
    if (dados?.id === id) return dados.metas
  } catch { /* Pedido anterior sem revisão recuperável. */ }
}

function localizar(barca: Barca, token?: string) {
  if (isSupabaseConfigured) return barca.pedidos.find(p => p.id === barca.pedidoTokenId)
  const id = acesso(barca.id).id
  const cliente = clienteLocal()
  return barca.pedidos.find(p => p.status !== 'CANCELADO' && (!p.clienteId || p.clienteId === cliente?.id)
    && (token ? tokenLocal(p.id) === token : p.id === id))
}

export function recuperarPix(barca: Barca) {
  const { id, token } = acesso(barca.id)
  const pedido = localizar(barca, token)
  if (pedido && token && !id) lembrarPedido(barca.id, pedido.id, token)
  if (pedido && !token && !isSupabaseConfigured) {
    const anterior = tokenLocal(pedido.id)
    if (anterior) lembrarPedido(barca.id, pedido.id, anterior)
    else registrarLocal(barca.id, pedido.id)
  }
  return pedido
}

export async function getBarca(token = acesso(barcaSelecionada()).token): Promise<Barca | null> {
  if (isSupabaseConfigured) return remoto.getBarca(token)
  if (lerLocal(STORAGE_KEY) === 'null') return null
  const selecao = barcaSelecionada()
  if (selecao && !outras('').some(x => x.id === selecao)) return null
  const padrao = outras('').find(x => x.status === 'ABERTA')
  const viaToken = token && outras('').find(x => x.pedidos.some(p => tokenLocal(p.id) === token))
  const b = comSeletor(readStoredBarca(selecao || (viaToken && viaToken.id) || padrao?.id))
  const pedido = token && localizar(b, token)
  if (!await getSession() || (window.location?.pathname === '/' && b.pagamentosLiberados === false)) {
    if (b.pagamentosLiberados === false) {
      b.whatsappOrganizador = b.pix.whatsappOrganizador
      Reflect.deleteProperty(b, 'pix')
    }
    for (const p of b.pedidos) {
      if (p !== pedido) delete p.endereco
      delete p.valorOriginal
      if (p !== pedido || !p.valorRedefinido) delete p.valorFinal
      if (p !== pedido) delete p.valorRedefinido
      delete p.pagoEm
      delete p.pagoConfirmadoPor
      delete p.estoqueBaixado
      delete p.statusPagamento
    }
  }
  if (pedido && ['AGUARDANDO_CONFIRMACAO','PAGO'].includes(pedido.status)) {
    const c = configLocal()
    if (c.linkGrupoPagos && (pedido.status === 'PAGO' || c.modoLiberacaoGrupoPagos === 'ao_informar')) {
      b.linkGrupoPagos = c.linkGrupoPagos
    }
  }
  return b
}

export async function carregarLoja(vigente = () => true) {
  const candidato = tokenLink()
  try {
    let barca = await getBarca(candidato ?? undefined)
    if (candidato && barca && vigente()) {
      const pedido = localizar(barca, candidato)
      if (pedido) {
        lembrarPedido(barca.id, pedido.id, candidato)
        return { barca, pedido, linkInvalido: false, viaLink: true }
      }
      // A resposta remota do link inválido não contém o pedido salvo anteriormente.
      if (acesso(barca.id).token) barca = await getBarca()
    }
    return { barca, pedido: barca && vigente() ? recuperarPix(barca) : undefined,
      linkInvalido: candidato !== undefined, viaLink: false }
  } finally {
    if (vigente() && candidato !== undefined && tokenLink() === candidato) limparLink()
  }
}

export async function reordenarItensBarca(id: string, ids: string[]) {
  if (isSupabaseConfigured) return remoto.reordenarItensBarca(id, ids)
  await exigirAdmin()
  const barca = readStoredBarca()
  if (barca.id !== id) throw new Error('Barca indisponível.')
  const mapa = new Map(barca.itens.map(item => [item.id, item]))
  if (ids.length !== mapa.size || new Set(ids).size !== mapa.size || ids.some(i => !mapa.has(i))) {
    throw new Error('Lista de produtos inválida ou desatualizada.')
  }
  return writeBarca({ ...barca, itens: ids.map(i => mapa.get(i)!),
    updatedAt: new Date(Math.max(Date.now(), Date.parse(barca.updatedAt) + 1)).toISOString() })
}

export async function adicionarProdutoBarca(id: string, produto: string, quantidade?: number) {
  if (isSupabaseConfigured) return remoto.adicionarProdutoBarca(id, produto, quantidade)
  await exigirAdmin()
  const atual = readStoredBarca()
  if (atual.id !== id) throw new Error('Barca indisponível.')
  const { importarLocal } = await import('./entradas.ts')
  const itens = await importarLocal([produto], id, atual.itens, quantidade)
  if (readStoredBarca().updatedAt !== atual.updatedAt) throw new Error('Barca alterada. Atualize a página.')
  return writeBarca({ ...atual, itens: [...atual.itens, ...itens], updatedAt: new Date().toISOString() })
}

// Uma redução física pode deixar reservas anteriores acima do limite.
// Não apagar pedidos nem impedir a leitura e o cancelamento nesse caso.
export async function sincronizarEstoqueLocal(p: ProdutoEstoque, nomeAnterior: string, vinculos: Record<string,string>) {
  if (isSupabaseConfigured || (await getSession())?.role !== 'ceo') throw new Error('Acesso restrito.')
  if (lerLocal(STORAGE_KEY) === 'null') return
  for (const barca of outras('')) {
    let alterada = false
    for (const i of barca.itens) {
      if (i.sobEncomenda) continue
      const id = vinculos[i.id]
      if (id ? id !== p.id : normalizarNome(i.nome) !== normalizarNome(nomeAnterior)) continue
      vinculos[i.id] = p.id
      alterada = true
      Object.assign(i, {
        nome: p.nome, unidade: p.unidade, passoQuantidade: p.passoQuantidade,
        quantidadeBasePreco: p.quantidadeBasePreco, quantidadeMeta: p.quantidadeMeta,
        precoNormal: p.precoNormal, precoComDesconto: p.precoComDesconto,
        promocaoAtiva: p.promocaoAtiva, precoPromocional: p.promocaoAtiva ? p.precoPromocional : undefined,
        quantidadeDisponivel: Math.min(i.quantidadeDisponivel, p.estoqueAtual),
      })
    }
    if (alterada) {
      writeBarca({ ...barca, updatedAt: new Date(Math.max(Date.now(), Date.parse(barca.updatedAt) + 1)).toISOString() })
      if (typeof window.dispatchEvent === 'function') window.dispatchEvent(new Event('storage'))
    }
  }
}

export async function liberarPagamentos(id: string) {
  if (isSupabaseConfigured) return remoto.liberarPagamentos(id)
  await exigirAdmin()
  const b = readStoredBarca(id)
  if (b.tipo !== 'meta') throw new Error('Barca indisponível.')
  return writeBarca({ ...b, pagamentosLiberados: true, updatedAt: new Date().toISOString() })
}

export async function adicionarEncomenda(id: string, nome: string, unidade: ItemBarca['unidade'], preco: number, passo: number) {
  if (isSupabaseConfigured) return remoto.adicionarEncomenda(id,nome,unidade,preco,passo)
  await exigirAdmin()
  const b = readStoredBarca(id)
  if (b.tipo !== 'meta' || !b.metaTotal) throw new Error('Barca indisponível.')
  b.itens.push({ id: crypto.randomUUID(), barcaId: id, nome, unidade, ativo: true, sobEncomenda: true,
    precoNormal: preco, precoComDesconto: preco, passoQuantidade: passo, quantidadeBasePreco: 1,
    quantidadeMeta: b.metaTotal, quantidadeDisponivel: 99_999_999_999.999 })
  return writeBarca({ ...b, updatedAt: new Date().toISOString() })
}

export async function saveBarca(barca: Barca): Promise<Barca> {
  barca = { ...barca, valorEntrega: normalizarEntrega(barca.valorEntrega) }
  if (isSupabaseConfigured) return remoto.saveBarca(barca)
  await exigirAdmin()
  const atual = readStoredBarca()
  if ((await getSession())?.role !== 'ceo' && JSON.stringify(barca.itens) !== JSON.stringify(atual.itens)) {
    throw new Error('Alteração de produtos exige aprovação do CEO.')
  }
  if (barca.updatedAt !== atual.updatedAt) throw new Error('Dados alterados em outra aba. Recarregue antes de salvar.')
  const reservas = calcularQuantidadesReservadas(atual)
  for (const item of barca.itens) {
    const antigo = atual.itens.find(p => p.id === item.id)
    if (antigo && item.quantidadeDisponivel < antigo.quantidadeDisponivel && item.quantidadeDisponivel < reservas[item.id].quantidadeNaLista) {
      throw new Error('Confira o nome e o estoque. O limite deve cobrir as reservas.')
    }
    if (antigo && antigo.unidade !== item.unidade && atual.pedidos.some(p => p.itens.some(l => l.itemBarcaId === item.id))) {
      throw new Error('Produto com pedidos. Cadastre outro produto para mudar a unidade.')
    }
  }
  if (barca.id !== atual.id) throw new Error('Barca inválida.')
  return writeBarca({
    ...barca,
    pagamentosLiberados: atual.pagamentosLiberados, tipo: atual.tipo, metaTotal: atual.metaTotal,
    createdAt: atual.createdAt,
    pedidos: atual.pedidos,
    checklist: atual.checklist,
    updatedAt: new Date().toISOString(),
  })
}

export async function createPedido(entrada: NovoPedido, versao?: string): Promise<Pedido & { valorPix: number }> {
  if (isSupabaseConfigured) return remoto.createPedido(entrada, versao)
  const barca = readStoredBarca()
  const pedido = montarPedido(barca, entrada, versao)
  pedido.clienteId = clienteLocal()?.id
  writeBarca({ ...barca, pedidos: [...barca.pedidos, pedido], updatedAt: pedido.updatedAt })
  atualizarEnderecoLocal(entrada.endereco)
  registrarLocal(barca.id, pedido.id)
  return pedido
}

function observacao(texto = '') {
  return Array.from(texto.trim()).slice(0, 200).join('')
}

export async function criarPedidoAdmin(entrada: NovoPedidoAdmin): Promise<Pedido> {
  if (isSupabaseConfigured) return remoto.criarPedidoAdmin(entrada)
  await exigirAdmin()
  const b = readStoredBarca()
  const status = entrada.statusInicial ?? 'AGUARDANDO_PIX'
  if (!['AGUARDANDO_PIX','PAGO'].includes(status)) throw new Error('Status inicial inválido.')
  if (entrada.nomeCliente.trim().length > 150 || !/^\d{10,13}$/.test(entrada.whatsappCliente)) {
    throw new Error('Confira nome e WhatsApp.')
  }
  const p = montarPedido(b, entrada, undefined, undefined, true)
  p.valorEntrega = normalizarEntrega(entrada.valorEntrega ?? b.valorEntrega)
  b.pedidos.push(p)
  p.valorPix = calcularValorPedido(p, b).totalComDesconto
  p.status = status
  if (status === 'PAGO') await aplicarPagamentoLocal(b, p, 'pago')
  writeBarca({ ...b, updatedAt: p.updatedAt })
  return p
}

function montarPedido(barca: Barca, entrada: NovoPedido, versao?: string, anterior?: Pedido, gestor = false) {
  if (!gestor && barca.status !== 'ABERTA') throw new Error('A barca está fechada para novos pedidos.')
  if (versao && versao !== barca.updatedAt) throw new Error('A barca mudou. Revise seu pedido novamente.')
  if (entrada.barcaId !== barca.id || !entrada.itens.length
    || !entrada.nomeCliente.trim() || !entrada.whatsappCliente.trim()) {
    throw new Error('Confira a barca, o cliente e os itens do pedido.')
  }

  const reservas = calcularQuantidadesReservadas(barca)
  const ids = new Set<string>()
  const id = anterior?.id ?? crypto.randomUUID()
  const now = new Date().toISOString()
  const pedido: Pedido & { valorPix: number } = {
    ...anterior,
    valorEntrega: anterior ? anterior.valorEntrega ?? 0 : barca.valorEntrega,
    valorPix: 0,
    numeroPedido: anterior?.numeroPedido,
    dataPedido: anterior?.dataPedido,
    comprovanteUrl: anterior?.comprovanteUrl,
    id,
    barcaId: barca.id,
    endereco: (entrada.endereco ?? anterior?.endereco)?.trim() || undefined,
    observacao: observacao(entrada.observacao ?? anterior?.observacao),
    nomeCliente: entrada.nomeCliente.trim(),
    whatsappCliente: entrada.whatsappCliente.trim(),
    status: anterior?.status ?? 'AGUARDANDO_PIX',
    itens: entrada.itens.map(({ itemBarcaId, quantidade, divisaoSeparacao }) => {
      validarQuantidade(quantidade)
      const produto = barca.itens.find(item => item.id === itemBarcaId && item.ativo)
      if (!produto) throw new Error('Produto indisponível.')
      const mil = Math.round(quantidade * 1000)
      if (ids.has(itemBarcaId) || mil / 1000 !== quantidade || mil % Math.round(produto.passoQuantidade * 1000) !== 0) {
        throw new Error('Produto duplicado ou passo de quantidade inválido.')
      }
      ids.add(itemBarcaId)
      if (quantidade > saldoDisponivel(produto, reservas[itemBarcaId])) throw new Error('Estoque insuficiente.')
      return {
        divisaoSeparacao: validarDivisao(divisaoSeparacao, quantidade, produto.passoQuantidade),
        quantidadeBasePreco: produto.quantidadeBasePreco,
        id: crypto.randomUUID(),
        pedidoId: id,
        itemBarcaId,
        quantidade,
        ...precosPedido(produto),
      }
    }),
    createdAt: anterior?.createdAt ?? now,
    updatedAt: now,
  }
  return pedido
}

function validarDono(barca: Barca, id: string, token: string) {
  const pedido = barca.pedidos.find(p => p.id === id)
  if (!pedido || !token || tokenLocal(id) !== token || (pedido.clienteId && pedido.clienteId !== clienteLocal()?.id)) throw new Error('Pedido indisponível.')
  if (barca.status !== 'ABERTA' || pedido.status !== 'AGUARDANDO_PIX') {
    throw new Error('Pedido bloqueado. Fale com o organizador.')
  }
  return pedido
}

export async function editarPedido(id: string, entrada: EdicaoPedido, token: string): Promise<Pedido> {
  if (isSupabaseConfigured) return remoto.editarPedido(id, entrada, token)
  const barca = readStoredBarca()
  const atual = validarDono(barca, id, token)
  if (atual.estoqueBaixado) throw new Error('Mercadoria entregue. Solicite a alteração à equipe.')
  const novo = montarPedido({ ...barca, pedidos: barca.pedidos.filter(p => p.id !== id) }, {
    barcaId: barca.id, endereco: entrada.endereco, observacao: entrada.observacao, nomeCliente: entrada.nomeCliente ?? atual.nomeCliente,
    whatsappCliente: entrada.whatsappCliente ?? atual.whatsappCliente, itens: entrada.itens,
  }, undefined, atual)
  if (barca.checklist) {
    barca.checklist.embalados = barca.checklist.embalados.filter(x => !atual.itens.some(l => l.id === x))
  }
  barca.pedidos = barca.pedidos.map(p => p.id === id ? novo : p)
  writeBarca({ ...barca, updatedAt: novo.updatedAt })
  atualizarEnderecoLocal(entrada.endereco)
  return novo
}

export async function editarPedidoAdmin(id: string, entrada: EdicaoPedidoAdmin): Promise<Pedido> {
  await exigirAdmin()
  if (isSupabaseConfigured) return remoto.editarPedidoAdmin(id, entrada)
  const b = readStoredBarca()
  const p = b.pedidos.find(i => i.id === id)
  if (!p || p.status === 'CANCELADO') throw new Error('Pedido inexistente ou cancelado.')
  if (entrada.updatedAt && entrada.updatedAt !== p.updatedAt) throw new Error('Pedido alterado. Recarregue antes de editar.')
  const nomeCliente = (entrada.nomeCliente ?? p.nomeCliente).trim()
  const whatsappCliente = entrada.whatsappCliente ?? p.whatsappCliente
  if (!nomeCliente || nomeCliente.length > 150 || !/^\d{10,13}$/.test(whatsappCliente)) {
    throw new Error('Confira o nome e o WhatsApp.')
  }
  const valorEntrega = normalizarEntrega(entrada.valorEntrega ?? p.valorEntrega ?? 0)
  const mudou = !mesmosItens(p, entrada.itens)
  const novo = mudou ? montarPedido({ ...b, pedidos: b.pedidos.filter(x => x.id !== id) }, {
    barcaId: b.id, nomeCliente, whatsappCliente, itens: entrada.itens,
  }, undefined, p, true) : { ...p, nomeCliente, whatsappCliente, updatedAt: new Date().toISOString() }
  if (!mudou) {
    for (const linha of novo.itens) {
      const dados = entrada.itens.find(i => i.itemBarcaId === linha.itemBarcaId)!
      const produto = b.itens.find(i => i.id === linha.itemBarcaId)!
      const partes = validarDivisao(dados.divisaoSeparacao, linha.quantidade, produto.passoQuantidade)
      if (JSON.stringify(partes) !== JSON.stringify(linha.divisaoSeparacao)) {
        linha.divisaoSeparacao = partes
        if (b.checklist) b.checklist.embalados = b.checklist.embalados.filter(id => id !== linha.id)
      }
    }
  }
  novo.endereco = (entrada.endereco ?? p.endereco)?.trim() || undefined
  novo.observacao = observacao(entrada.observacao ?? p.observacao)
  novo.valorEntrega = valorEntrega
  if (mudou && b.checklist) {
    b.checklist.embalados = b.checklist.embalados.filter(x => !p.itens.some(l => l.id === x))
  }
  b.pedidos = b.pedidos.map(x => x.id === id ? novo : x)
  novo.valorPix = mudou ? calcularValorPedido(novo, b).totalComDesconto
    : calcularTotalComEntrega(fechamentoPedido(p, b).subtotal, valorEntrega)
  if (mudou && novo.estoqueBaixado) await (await import('./entradas.ts')).movimentarLocal(b, novo, true)
  writeBarca({ ...b, updatedAt: novo.updatedAt })
  return novo
}

export async function cancelarMeuPedido(id: string, token: string): Promise<Pedido> {
  if (isSupabaseConfigured) {
    const cancelado = await remoto.cancelarMeuPedido(id, token)
    if (acesso(cancelado.barcaId).id === id) esquecerPedido(cancelado.barcaId)
    return cancelado
  }
  const barca = readStoredBarca()
  const pedido = validarDono(barca, id, token)
  await aplicarPagamentoLocal(barca, pedido, 'pendente', token)
  pedido.status = 'CANCELADO'
  pedido.updatedAt = new Date().toISOString()
  writeBarca({ ...barca, updatedAt: pedido.updatedAt })
  if (acesso(barca.id).id === id) esquecerPedido(barca.id)
  return pedido
}

const transicoes: Record<StatusPedido, StatusPedido[]> = {
  AGUARDANDO_PIX: ['AGUARDANDO_CONFIRMACAO', 'PAGO', 'CANCELADO'],
  AGUARDANDO_CONFIRMACAO: ['PAGO', 'AGUARDANDO_PIX', 'CANCELADO'],
  CANCELADO: [],
  PAGO: [],
}

export async function updatePedidoStatus(id: string, status: StatusPedido): Promise<Pedido> {
  if (isSupabaseConfigured) return remoto.updatePedidoStatus(id, status)
  if (status !== 'AGUARDANDO_CONFIRMACAO') await exigirAdmin()
  const barca = readStoredBarca()
  const pedido = barca.pedidos.find(item => item.id === id)
  if (!pedido) throw new Error('Pedido não encontrado.')
  if (barca.pagamentosLiberados === false && status !== 'CANCELADO') throw new Error('Pagamentos ainda não liberados.')
  if (status === pedido.status) return pedido
  if (!transicoes[pedido.status].includes(status)) throw new Error('Transição de status inválida.')

  if (pedido.status === 'AGUARDANDO_PIX' && status !== 'CANCELADO') {
    pedido.valorPix = fechamentoPedido(pedido, barca).total
  }
  if (status !== 'AGUARDANDO_CONFIRMACAO') {
    await aplicarPagamentoLocal(barca, pedido, status === 'PAGO' ? 'pago' : 'pendente')
  }
  pedido.status = status
  pedido.updatedAt = new Date().toISOString()
  writeBarca({ ...barca, updatedAt: pedido.updatedAt })
  return pedido
}

export async function atualizarChecklist(barcaId: string, acao: AcaoChecklist): Promise<Barca> {
  if (isSupabaseConfigured) return remoto.atualizarChecklist(barcaId, acao)
  await exigirAdmin()
  const barca = readStoredBarca()
  if (barca.id !== barcaId) throw new Error('Barca inválida.')
  if (acao.tipo === 'limpar') {
    delete barca.checklist
    return writeBarca(barca)
  }
  const rodada = resumirRodada(barca, acao.incluir)
  const checklist = barca.checklist ?? { compras: {}, embalados: [] }
  const mudou = 'A lista mudou. Recarregue e confira os itens.'
  if (acao.tipo === 'compra') {
    const produto = rodada.produtos.find(i => i.itemBarcaId === acao.id)
    if (produto?.quantidade !== acao.quantidade) throw new Error(mudou)
    if (acao.marcado) checklist.compras[acao.id] = acao.quantidade
    else delete checklist.compras[acao.id]
  } else {
    if (!rodada.pedidos.some(p => p.itens.some(i => i.id === acao.id))) throw new Error(mudou)
    const ids = new Set(checklist.embalados)
    if (acao.marcado) ids.add(acao.id)
    else ids.delete(acao.id)
    checklist.embalados = [...ids]
  }
  return writeBarca({ ...barca, checklist })
}

export async function resetDadosTeste(): Promise<Barca> {
  await exigirAdmin()
  if (isSupabaseConfigured || !import.meta.env?.DEV) throw new Error('Reset disponível somente em desenvolvimento.')
  if (historico().length) throw new Error('A barca de demonstração já foi arquivada.')
  return writeBarca(demonstracao())
}

const HISTORICO = STORAGE_KEY + '-historico'
export function historico(): Barca[] {
  return JSON.parse(lerLocal(HISTORICO) ?? '[]')
}

export function barcasLocais() {
  const arquivos = historico()
  return [...outras(''), ...arquivos]
}

function pedidoLocal(id: string) {
  const barcas = barcasLocais()
  const b = barcas.find(b => b.pedidos.some(p => p.id === id))
  const p = b?.pedidos.find(p => p.id === id)
  if (!b || !p || p.status === 'CANCELADO') throw new Error('Pedido indisponível.')
  const salvar = () => {
    const agora = new Date().toISOString()
    p.updatedAt = agora
    if (b.status === 'ENCERRADA') {
      window.localStorage.setItem(chaveAmbiente(HISTORICO), JSON.stringify(barcas.filter(x => x.status === 'ENCERRADA')))
    } else writeBarca({ ...b, updatedAt: agora })
  }
  return { b, p, salvar }
}

async function aplicarPagamentoLocal(b: Barca, p: Pedido, status: StatusPagamento, tokenCancelamento?: string) {
  if (b.pagamentosLiberados === false && status !== 'pendente') throw new Error('Pagamentos ainda não liberados.')
  const entregue = status === 'pago' || status === 'pagar_depois'
  if (entregue !== !!p.estoqueBaixado) {
    await (await import('./entradas.ts')).movimentarLocal(b, p, entregue, tokenCancelamento)
  }
  p.statusPagamento = status
  if (status === 'pago') {
    p.pagoEm ??= new Date().toISOString()
    p.pagoConfirmadoPor ??= (await getSession())?.email
  } else {
    delete p.pagoEm
    delete p.pagoConfirmadoPor
  }
}

export async function definirPagamento(id: string, status: StatusPagamento) {
  if (isSupabaseConfigured) return remoto.definirPagamento(id, status)
  await exigirAdmin()
  const { b, p, salvar } = pedidoLocal(id)
  const pago = status === 'pago'
  if (pago && p.status === 'PAGO' && p.estoqueBaixado) return
  await aplicarPagamentoLocal(b, p, status)
  p.status = pago ? 'PAGO' : 'AGUARDANDO_PIX'
  salvar()
}

export async function listarPendencias(): Promise<Pendencia[]> {
  if (isSupabaseConfigured) return remoto.listarPendencias()
  if ((await getSession())?.role !== 'ceo') throw new Error('Acesso restrito.')
  return barcasLocais().filter(b => b.pagamentosLiberados !== false).flatMap(b => b.pedidos.filter(p => !['CANCELADO','PAGO'].includes(p.status)).map(p => {
    const original = p.valorOriginal ?? p.valorPix ?? fechamentoPedido(p,b).total
    const final = p.valorFinal ?? p.valorPix ?? original
    return {
      id: p.id, nomeCliente: p.nomeCliente, createdAt: p.createdAt, barca: b.titulo,
      statusPagamento: p.statusPagamento === 'pagar_depois' ? 'pagar_depois' as const : 'pendente' as const,
      valorOriginal: original, valorFinal: final,
      jurosAplicado: p.valorRedefinido ? Math.max(0, Math.round((final - original) * 100) / 100) : 0,
      observacaoPendencia: window.localStorage.getItem(chaveAmbiente('pendencia:' + p.id)) ?? undefined,
      itens: p.itens.map(l => {
        const i = b.itens.find(i => i.id === l.itemBarcaId)!
        return { nome: i.nome, unidade: i.unidade, quantidade: l.quantidade }
      }),
    }
  }))
}

export async function ajustarPendencia(id: string, valor: number, observacao: string) {
  if (isSupabaseConfigured) return remoto.ajustarPendencia(id, valor, observacao)
  if ((await getSession())?.role !== 'ceo') throw new Error('Acesso restrito.')
  const { p, salvar } = pedidoLocal(id)
  if (p.status === 'PAGO' || !Number.isFinite(valor) || valor < 0 || valor > 9999999999.99 || Number(valor.toFixed(2)) !== valor)
    throw new Error('Pendência ou valor inválido.')
  p.valorOriginal ??= p.valorPix
  p.valorRedefinido = true
  p.valorFinal = valor
  salvar()
  window.localStorage.setItem(chaveAmbiente('pendencia:' + id), observacao.trim())
}

export function totaisBarca(b: Barca) {
  const lista = b.pedidos.filter(p => p.status !== 'CANCELADO')
  const pagos = lista.filter(p => p.status === 'PAGO')
  const somar = (pedidos: Pedido[]) => pedidos.reduce((n, p) =>
    n + Math.round((p.valorFinal ?? p.valorPix ?? fechamentoPedido(p, b).total) * 100), 0) / 100
  return {
    totalPedidos: lista.length, totalPagos: pagos.length,
    totalAnotados: lista.filter(p => p.status === 'AGUARDANDO_PIX').length,
    totalAguardando: lista.filter(p => p.status === 'AGUARDANDO_CONFIRMACAO').length,
    valorTotalPago: somar(pagos), valorTotalLista: somar(lista),
    totalProdutos: b.itens.filter(i => i.ativo).length,
  }
}

export async function listarBarcasEncerradas(): Promise<ResumoBarcaEncerrada[]> {
  if (isSupabaseConfigured) return remoto.listarBarcasEncerradas()
  await exigirAdmin()
  return historico().map(b => ({
    id: b.id, titulo: b.titulo, descricao: b.descricao, pix: b.pix, valorEntrega: b.valorEntrega,
    createdAt: b.createdAt, encerradaEm: b.encerradaEm ?? b.updatedAt, ...totaisBarca(b),
  }))
}

export async function lerBarcaEncerrada(barcaId: string) {
  if (isSupabaseConfigured) return remoto.lerBarcaEncerrada(barcaId)
  await exigirAdmin()
  const b = historico().find(b => b.id === barcaId)
  if (!b) throw new Error('Barca não encontrada.')
  return b
}

export async function encerrarBarca(barcaId: string) {
  if (isSupabaseConfigured) return remoto.encerrarBarca(barcaId)
  await exigirAdmin()
  const anteriores = historico()
  if (anteriores.some(b => b.id === barcaId)) throw new Error('Barca já encerrada.')
  const b = readStoredBarca()
  if (b.id !== barcaId) throw new Error('Barca inválida.')
  if (b.status !== 'FECHADA') throw new Error('Feche a barca antes de encerrar.')
  const encerradaEm = new Date().toISOString()
  const resumo = { id: b.id, titulo: b.titulo, status: 'ENCERRADA' as const, encerradaEm }
  window.localStorage.setItem(chaveAmbiente(HISTORICO), JSON.stringify([{ ...b, ...resumo, updatedAt: encerradaEm }, ...anteriores]))
  const [primeira,...resto] = outras(b.id)
  window.localStorage.setItem(chaveAmbiente(STORAGE_KEY), JSON.stringify(primeira ?? null))
  window.localStorage.setItem(chaveAmbiente(PARALELAS), JSON.stringify(resto))
  return resumo
}

export async function criarNovaBarca(entrada: NovaBarcaInput) {
  if (isSupabaseConfigured) return remoto.criarNovaBarca(entrada)
  await exigirAdmin()
  if (entrada.tipo === 'meta') validarQuantidade(entrada.metaTotal ?? 0)
  const { titulo, descricao, pix, valorEntrega, status = 'FECHADA', encerramentoEm, copiarItensDeBarcaId } = entrada
  if (!titulo.trim() || !pix.beneficiario.trim() || !/^\d{10,13}$/.test(pix.whatsappOrganizador)
    || !['CPF','CNPJ','EMAIL','TELEFONE','ALEATORIA'].includes(pix.tipoChave)) throw new Error('Confira título e Pix.')
  if (copiarItensDeBarcaId && (await getSession())?.role !== 'ceo') throw new Error('Cópia de produtos restrita ao CEO.')
  const origem = copiarItensDeBarcaId ? historico().find(b => b.id === copiarItensDeBarcaId) : undefined
  if (copiarItensDeBarcaId && !origem) throw new Error('Catálogo de origem inválido.')
  const produtos = origem ? conferirEstoque(origem, entrada.modoCopiaEstoque) : []
  const ajustes = new Map((entrada.itensReuso ?? []).map(a => [a.itemOrigemId, a]))
  if (ajustes.size !== (entrada.itensReuso?.length ?? 0)) throw new Error('Produto repetido.')
  for (const [chave, ajuste] of ajustes) {
    const q = ajuste.quantidadeDisponivel
    if (!produtos.some(({ item }) => item.id === chave) || typeof ajuste.incluir !== 'boolean' ||
      (q !== undefined && (!Number.isFinite(q) || q < 0 || q >= 1e11 || Number(q.toFixed(3)) !== q)))
      throw new Error('Confira os produtos e as quantidades de reuso.')
  }
  const id = crypto.randomUUID()
  const agora = new Date().toISOString()
  if (origem && entrada.produtosEstoque?.length) throw new Error('Escolha uma origem de produtos.')
  const importados = entrada.produtosEstoque?.length
    ? await (await import('./entradas.ts')).importarLocal(entrada.produtosEstoque, id) : undefined
  return writeBarca({
    tipo: entrada.tipo ?? 'normal', metaTotal: entrada.tipo === 'meta' ? entrada.metaTotal : undefined,
    pagamentosLiberados: entrada.tipo !== 'meta',
    id, titulo: titulo.trim(), descricao: descricao ?? '', pix, valorEntrega: normalizarEntrega(valorEntrega),
    status, encerramentoEm, createdAt: agora, updatedAt: agora, pedidos: [],
    itens: importados ?? produtos.flatMap(({ item, saldo }) => {
      if (item.sobEncomenda) return []
      const ajuste = ajustes.get(item.id)
      if (ajuste && !ajuste.incluir) return []
      const quantidadeDisponivel = ajuste?.quantidadeDisponivel ?? saldo
      return [{ ...item, quantidadeDisponivel, ativo: quantidadeDisponivel > 0, id: crypto.randomUUID(), barcaId: id }]
    }),
  })
}

import type { ConfiguracoesSistema, TextosPublicos } from '../types'
import { completar, padrao } from '../utils/configuracoes.ts'

const chaveConfig = STORAGE_KEY + '-configuracoes'
function configLocal() {
  return completar(JSON.parse(lerLocal(chaveConfig) ?? '{}'))
}

export async function lerTextos(): Promise<TextosPublicos> {
  if (isSupabaseConfigured) return { ...padrao.textos, ...await remoto.lerTextos() }
  const c = configLocal()
  return { ...c.textos, comprovanteCliente: c.templatesWhatsapp.comprovanteCliente }
}

export async function lerConfiguracoes() {
  if (isSupabaseConfigured) return completar(await remoto.lerConfiguracoes())
  await exigirAdmin()
  return configLocal()
}

export async function salvarConfiguracoes(c: ConfiguracoesSistema) {
  const link = c.linkGrupoPagos.trim()
  if (link && (!/^https?:\/\/[^\s]+$/i.test(link) || !URL.canParse(link))) {
    throw new Error('Informe um link válido com http:// ou https://.')
  }
  if (!['ao_informar','ao_confirmar'].includes(c.modoLiberacaoGrupoPagos)) throw new Error('Liberação inválida.')
  c = { ...c, linkGrupoPagos: link }
  if (isSupabaseConfigured) return completar(await remoto.salvarConfiguracoes(c))
  await exigirAdmin()
  if (configLocal().updatedAt !== c.updatedAt) throw new Error('Configurações alteradas. Recarregue a página.')
  const nova = { ...c, updatedAt: new Date().toISOString() }
  window.localStorage.setItem(chaveAmbiente(chaveConfig), JSON.stringify(nova))
  return nova
}
