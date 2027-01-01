import type { CustoPedido, Barca, ItemBarca, Pedido } from '../types/index.ts'
import { quantidadeDecimal, somarQuantidade, normalizarNome, unirEstoque, type Entrada, type Precos, type Mercadoria, type ProdutoDisponivel, type ProdutoEstoque, type Custo } from '../utils/entradas.ts'
import { calcularQuantidadesReservadas } from '../utils/barcaCalculations.ts'
import { tokenLocal } from './acessoPedido.ts'
import { getSession } from './authService.ts'
import { chaveAmbiente } from './ambiente.ts'
import { supabase } from './supabaseClient.ts'
import { doBanco, paraBanco } from './supabaseMapping.ts'
import { barcasLocais, getBarca, sincronizarEstoqueLocal } from './storageService.ts'

type Registro = Entrada & { criadoPor: string }
type Baixa = { produto: string, unidade: string, quantidade: number }
type Local = { baixas?: Record<string, Baixa[]>, vinculos?: Record<string, string>, fisico?: boolean, produtos: ProdutoEstoque[], entradas: Registro[] }
type Cadastro = Precos & { disponivelBarca?: boolean, nome: string, estoqueAtual: number }

async function autorizar(ceo = false) {
  const conta = await getSession()
  if (!conta || (ceo && conta.role !== 'ceo')) throw new Error('Acesso restrito.')
  return conta
}

// Apenas demonstração sem Supabase. Mantém uma cópia por ambiente, inclusive entre barcas.
function gravar(dados: Local) {
  window.localStorage.setItem(chaveAmbiente('estoque-permanente'), JSON.stringify(dados))
}

function converterEntradas(dados: Local) {
  for (const r of dados.entradas) {
    const produto = dados.produtos.find(p => p.id === r.produtoId)
    if (produto) r.quantidade = Number((r.quantidade * produto.quantidadeBasePreco).toFixed(3))
  }
  dados.fisico = true
  gravar(dados)
}

async function local(): Promise<Local> {
  const gravado = window.localStorage.getItem(chaveAmbiente('estoque-permanente'))
  if (gravado) {
    const dados: Local = JSON.parse(gravado)
    for (const p of dados.produtos) p.disponivelBarca ??= false
    if (!dados.fisico) {
      for (const p of dados.produtos) p.estoqueAtual = Number((p.estoqueAtual * p.quantidadeBasePreco).toFixed(3))
      converterEntradas(dados)
    }
    return dados
  }
  const produtos = new Map<string, ProdutoEstoque>()
  const entradas: Registro[] = []
  const vinculos: Record<string, string> = {}
  const comCusto = new Set<string>()
  await getBarca() // Inicializa a demonstração na primeira visita.
  for (const b of barcasLocais()) {
    const custos: Custo[] = JSON.parse(window.sessionStorage.getItem(chaveAmbiente('custos:' + b.id)) ?? '[]')
    const reservas = calcularQuantidadesReservadas(b)
    for (const i of unirEstoque(b.itens.filter(i => !i.sobEncomenda), custos)) {
      const nome = normalizarNome(i.nome)
      const ficha = custos.some(c => c.produtoId === i.id)
      if (comCusto.has(nome) || (produtos.has(nome) && !ficha)) continue
      if (ficha) comCusto.add(nome)
      const saldo = Math.max(0, i.quantidadeDisponivel - (reservas[i.id]?.quantidadePago ?? 0))
      produtos.set(nome, {
        disponivelBarca: false,
        id: produtos.get(nome)?.id ?? crypto.randomUUID(), versao: crypto.randomUUID(), nome: i.nome,
        unidade: i.unidade, quantidadeBasePreco: i.quantidadeBasePreco, passoQuantidade: i.passoQuantidade,
        quantidadeMeta: i.quantidadeMeta, precoComDesconto: i.precoComDesconto, precoNormal: i.precoNormal,
        precoCusto: i.precoCusto, precoPromocional: i.precoPromocional, promocaoAtiva: i.promocaoAtiva,
        estoqueAtual: ficha ? Number((i.estoqueAtual * i.quantidadeBasePreco).toFixed(3)) : Number(saldo.toFixed(3)),
      })
    }
    for (const i of b.itens.filter(i => !i.sobEncomenda)) vinculos[i.id] = produtos.get(normalizarNome(i.nome))!.id
    const antigas: Registro[] = JSON.parse(window.localStorage.getItem(chaveAmbiente('entradas:' + b.id)) ?? '[]')
    for (const r of antigas) {
      const nome = b.itens.find(i => i.id === r.produtoId)?.nome ?? r.nomeItem
      entradas.push({ ...r, produtoId: produtos.get(normalizarNome(nome))?.id })
    }
  }
  const dados = { produtos: [...produtos.values()], entradas, vinculos }
  converterEntradas(dados)
  return dados
}

// Demonstração: manter custos separados dos dados retornados à vitrine.
export async function registrarCustosLocais(b: Barca, pedido: Pedido, estimado = false) {
  const chave = chaveAmbiente('custos-pedido:' + pedido.id)
  const registros: CustoPedido[] = JSON.parse(window.localStorage.getItem(chave) ?? '[]')
  const dados = await local()
  for (const { itemBarcaId } of pedido.itens) {
    if (registros.some(r => r.itemBarcaId === itemBarcaId)) continue
    const item = b.itens.find(i => i.id === itemBarcaId)
    if (!item) continue
    const id = dados.vinculos?.[item.id]
    const produto = dados.produtos.find(p => p.unidade === item.unidade &&
      (id ? p.id === id : normalizarNome(p.nome) === normalizarNome(item.nome)))
    registros.push({ pedidoId: pedido.id, itemBarcaId, estimado, produtoId: produto?.id,
      quantidadeBasePreco: produto?.quantidadeBasePreco, precoCusto: produto?.precoCusto })
  }
  window.localStorage.setItem(chave, JSON.stringify(registros))
  return registros
}

async function rpc<T>(nome: string, args = {}): Promise<T> {
  if (!supabase) throw new Error('Supabase indisponível.')
  const { data, error } = await supabase.rpc(nome, args)
  if (error) throw new Error(error.message)
  return doBanco<T>(data)
}

export type MercadoriaComSaldo = Mercadoria & { estoqueAtual: number }

export async function mercadorias(): Promise<MercadoriaComSaldo[]> {
  await autorizar()
  const itens = supabase ? await rpc<MercadoriaComSaldo[]>('catalogo_estoque') : (await local()).produtos
  return itens.map(({ id, nome, unidade, quantidadeBasePreco, estoqueAtual }) => ({ id, nome, unidade, quantidadeBasePreco, estoqueAtual }))
}

export async function produtosDisponiveisBarca(): Promise<ProdutoDisponivel[]> {
  if (supabase) return rpc('listar_produtos_disponiveis_barca')
  await autorizar()
  return (await local()).produtos.filter(i => i.disponivelBarca && i.estoqueAtual > 0).map(i => ({
    id: i.id, nome: i.nome, unidade: i.unidade, estoqueAtual: i.estoqueAtual,
    precoNormal: i.precoNormal, promoAtiva: i.promocaoAtiva,
    precoPromocional: i.promocaoAtiva ? i.precoPromocional : undefined,
    passoQuantidade: i.passoQuantidade, quantidadeBasePreco: i.quantidadeBasePreco,
  }))
}

export async function estoque(): Promise<ProdutoEstoque[]> {
  await autorizar(true)
  return supabase ? rpc('catalogo_estoque') : (await local()).produtos
}

export async function listarEntradas(): Promise<Entrada[]> {
  if (supabase) return rpc('listar_entradas')
  const conta = await autorizar()
  return (await local()).entradas.filter(r => conta.role === 'ceo' || r.criadoPor === conta.email)
}

export async function solicitar(nome: string, quantidade: number, produtoId?: string) {
  quantidadeDecimal(quantidade)
  if (!nome.trim()) throw new Error('Confira nome e quantidade.')
  if (supabase) return rpc('solicitar_entrada', { p_nome: nome, p_quantidade: quantidade, p_produto: produtoId ?? null })
  const conta = await autorizar()
  const dados = await local()
  const item = dados.produtos.find(i => i.id === produtoId)
  if (produtoId && !item) throw new Error('Produto indisponível.')
  if (!item && dados.produtos.some(i => normalizarNome(i.nome) === normalizarNome(nome))) {
    throw new Error('Esse item já existe. Selecione o produto da lista.')
  }
  dados.entradas.unshift({ id: crypto.randomUUID(), nomeItem: item?.nome ?? nome.trim(), quantidade,
    produtoId, status: 'pendente', criadoPor: conta.email })
  gravar(dados)
}

async function salvarLocal(dados: Local, campos: Cadastro, item?: ProdutoEstoque) {
  const anterior = dados.produtos.find(i => i.id === item?.id)
  if (item && anterior?.versao !== item.versao) throw new Error('Produto alterado. Atualize o estoque.')
  quantidadeDecimal(campos.estoqueAtual, true)
  quantidadeDecimal(campos.passoQuantidade ?? 1)
  quantidadeDecimal(campos.quantidadeBasePreco ?? 1)
  if (!campos.nome.trim()) throw new Error('Informe o nome do produto.')
  if (dados.produtos.some(i => i.id !== item?.id && normalizarNome(i.nome) === normalizarNome(campos.nome))) {
    throw new Error('Esse item já existe no estoque.')
  }
  const desconto = anterior && anterior.precoNormal !== anterior.precoComDesconto
    ? Math.min(campos.precoNormal, anterior.precoComDesconto) : campos.precoNormal
  const p: ProdutoEstoque = {
    id: crypto.randomUUID(), disponivelBarca: false, unidade: 'un', quantidadeMeta: 1, passoQuantidade: 1, quantidadeBasePreco: 1,
    ...anterior, ...campos, nome: campos.nome.trim(), versao: crypto.randomUUID(), precoComDesconto: desconto,
  }
  await sincronizarEstoqueLocal(p, anterior?.nome ?? p.nome, dados.vinculos ??= {})
  if (anterior) Object.assign(anterior, p)
  else dados.produtos.push(p)
  for (const r of dados.entradas) {
    if (!r.produtoId && r.status === 'pendente' && normalizarNome(r.nomeItem) === normalizarNome(p.nome)) r.produtoId = p.id
  }
}

export async function salvarProduto(campos: Cadastro, item?: ProdutoEstoque) {
  if (supabase) return rpc('salvar_estoque', {
    p_produto: item?.id ?? null, p_versao: item?.versao ?? null, p_dados: paraBanco(campos),
  })
  await autorizar(true)
  const dados = await local()
  await salvarLocal(dados, campos, item)
  gravar(dados)
}

export async function avaliar(id: string, precos?: Precos, item?: ProdutoEstoque) {
  if (supabase) return rpc('avaliar_entrada', {
    p_id: id, p_aprovar: !!precos, p_versao: item?.versao ?? null, p_dados: precos ? paraBanco(precos) : null,
  })
  await autorizar(true)
  const dados = await local()
  const r = dados.entradas.find(e => e.id === id && e.status === 'pendente')
  if (!r) throw new Error('Solicitação já avaliada.')
  if (precos) {
    if (r.produtoId !== item?.id) throw new Error('Atualize o estoque.')
    await salvarLocal(dados, { ...precos, nome: item?.nome ?? r.nomeItem, estoqueAtual: somarQuantidade(item?.estoqueAtual ?? 0, r.quantidade) }, item)
  }
  r.status = precos ? 'aprovado' : 'rejeitado'
  gravar(dados)
}

export async function importarLocal(ids: string[], barcaId: string, atuais: ItemBarca[] = [], quantidade?: number): Promise<ItemBarca[]> {
  if (supabase) throw new Error('Operação apenas local.')
  await autorizar()
  const dados = await local()
  const itens = dados.produtos.filter(i => i.disponivelBarca && ids.includes(i.id) && i.estoqueAtual > 0)
  if (itens.length !== ids.length) throw new Error('Produto indisponível ou repetido.')
  const vinculos = dados.vinculos ??= {}
  for (const i of itens) {
    if (atuais.some(a => a.ativo && (vinculos[a.id] === i.id || normalizarNome(a.nome) === normalizarNome(i.nome)))) {
      throw new Error('Produto já incluído na barca.')
    }
    if (quantidade !== undefined && (quantidadeDecimal(quantidade) > i.estoqueAtual ||
      (['un','cx','pct'].includes(i.unidade) && i.passoQuantidade >= 1 && !Number.isInteger(quantidade)))) {
      throw new Error('Quantidade inválida ou acima do saldo.')
    }
  }
  const resultado = itens.map(i => ({
    id: crypto.randomUUID(), barcaId, nome: i.nome, unidade: i.unidade, ativo: true,
    quantidadeDisponivel: quantidade ?? i.estoqueAtual,
    quantidadeBasePreco: i.quantidadeBasePreco, quantidadeMeta: i.quantidadeMeta, passoQuantidade: i.passoQuantidade,
    precoNormal: i.precoNormal, precoComDesconto: i.precoComDesconto, promocaoAtiva: i.promocaoAtiva,
    precoPromocional: i.promocaoAtiva ? i.precoPromocional : undefined,
  }))
  resultado.forEach((i, n) => { vinculos[i.id] = itens[n].id })
  gravar(dados)
  return resultado
}

export async function movimentarLocal(barca: Barca, pedido: Pedido, retirar: boolean, token?: string) {
  if (supabase) throw new Error('Operação apenas local.')
  if (retirar || !token || tokenLocal(pedido.id) !== token) await autorizar()
  const dados = await local()
  const baixas = dados.baixas ??= {}
  const vinculos = dados.vinculos ??= {}
  for (const baixa of baixas[pedido.id] ?? []) {
    const p = dados.produtos.find(i => i.id === baixa.produto)
    if (!p || p.unidade !== baixa.unidade) throw new Error('Confira a unidade do estoque antes de estornar.')
    p.estoqueAtual = somarQuantidade(p.estoqueAtual, baixa.quantidade)
    p.versao = crypto.randomUUID()
  }
  delete baixas[pedido.id]
  if (retirar) {
    baixas[pedido.id] = pedido.itens.filter(l => !barca.itens.find(i => i.id === l.itemBarcaId)?.sobEncomenda).map(linha => {
      const i = barca.itens.find(i => i.id === linha.itemBarcaId)!
      const p = dados.produtos.find(p => p.id === vinculos[i.id])
        ?? dados.produtos.find(p => normalizarNome(p.nome) === normalizarNome(i.nome))
      if (!p || p.unidade !== i.unidade) throw new Error('Confira o cadastro e a unidade de ' + i.nome + ' no estoque permanente.')
      vinculos[i.id] = p.id
      const quantidade = Math.min(p.estoqueAtual, linha.quantidade)
      p.estoqueAtual = somarQuantidade(p.estoqueAtual, -quantidade)
      p.versao = crypto.randomUUID()
      return { produto: p.id, unidade: p.unidade, quantidade }
    })
  }
  gravar(dados)
  pedido.estoqueBaixado = retirar
  pedido.mercadoriaEntregue = retirar
}
