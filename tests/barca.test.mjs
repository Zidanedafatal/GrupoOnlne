import { validarReuso } from './reuso.mjs'
import { gerarMensagemComprovanteCliente, gerarMensagemDivulgacaoBarca, gerarMensagemMetaBatida, gerarMensagemCobrancaCliente } from '../src/utils/whatsappMessages.ts'
import { diaPedido, localizador, numerarPedidos } from '../src/utils/localizador.ts'
import { acesso, esquecerPedido, linkPedido, tokenLink } from '../src/services/acessoPedido.ts'
import test, { beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { mockBarca } from '../src/data/mockData.ts'
import * as calc from '../src/utils/barcaCalculations.ts'
import * as db from '../src/services/storageService.ts'
import { login, logout, getSession } from '../src/services/authService.ts'

function storage() {
  const dados = new Map()
  return {
    getItem: key => dados.get(key) ?? null,
    setItem: (key, value) => dados.set(key, value),
    removeItem: key => dados.delete(key),
  }
}
beforeEach(() => {
  globalThis.window = { localStorage: storage(), sessionStorage: storage() }
})
const entrar = () => login('admin@barca.com', 'admin123')
const comprar = quantidade => db.createPedido({
  nomeCliente: 'Ana', whatsappCliente: '5511991234567', barcaId: mockBarca.id,
  itens: [{ itemBarcaId: 'mussarela', quantidade }],
})

test('pesos e unidades', () => {
  assert.equal(calc.formatarQuantidade(300, 'g'), '300g')
  assert.equal(calc.formatarQuantidade(1000, 'g'), '1 kg')
  assert.equal(calc.formatarQuantidade(1200, 'g'), '1,2 kg')
  assert.equal(calc.formatarQuantidade(2, 'un'), '2 un')
})

test('preço por 100g, por kg, arredondamento e valor normal', () => {
  const b = structuredClone(mockBarca)
  const item = b.itens[0]
  const resumo = () => calc.resumirCarrinho(b, { mussarela: 300, leite: 1 })
  assert.equal(resumo().valorNormal, 19.1)
  assert.equal(resumo().valorComDesconto, 19.1)
  item.quantidadeMeta = 300
  assert.equal(resumo().valorComDesconto, 17.6)
  assert.equal(resumo().economia, 1.5)
  item.quantidadeBasePreco = 1000
  item.precoComDesconto = 34.95
  assert.equal(resumo().linhas[0].subtotal, 10.49)
})

test('meta usa a lista inteira e compras usam apenas pagos por padrão', () => {
  const b = structuredClone(mockBarca)
  const item = b.itens[0]
  const r = calc.calcularQuantidadesReservadas(b)
  assert.deepEqual(r.mussarela, { quantidadeNaLista: 500, quantidadeAnotada: 0, quantidadePago: 300, quantidadeAguardandoConfirmacao: 200 })
  assert.equal(calc.saldoDisponivel(item, r.mussarela), 4500)
  assert.equal(calc.calcularMetaProduto(item, b).percentualProgresso, 500 / 3000 * 100)
  assert.equal(calc.calcularConsolidadoCompras(b)[0].valorTotal, 12.6)
  item.quantidadeMeta = 500
  assert.equal(calc.calcularConsolidadoCompras(b, true)[0].valorTotal, 18.5)
  item.quantidadeMeta = 200
  assert.equal(calc.calcularMetaProduto(item, b).percentualProgresso, 100)
  assert.equal(calc.calcularConsolidadoCompras(b)[0].valorTotal, 11.1)
})

test('sessão do gestor e proteção das escritas', async () => {
  assert.equal(await getSession(), null)
  await assert.rejects(login('admin@barca.com', 'errada'))
  await assert.rejects(login('outro@example.com', 'admin123'))
  await assert.rejects(db.saveBarca(mockBarca), /gestor/)
  await assert.rejects(db.updatePedidoStatus('002', 'PAGO'), /gestor/)
  await entrar()
  assert.equal((await getSession()).perfil, 'ADMIN')
  await db.updatePedidoStatus('002', 'PAGO')
  await logout()
  assert.equal(await getSession(), null)
  await assert.rejects(db.updatePedidoStatus('003', 'CANCELADO'), /gestor/)
})

test('passo, limite, disputa de saldo e cancelamento', async () => {
  for (const n of [0, -1, NaN, Infinity, 1.5, 4600]) await assert.rejects(comprar(n))
  const a = await comprar(4500)
  await assert.rejects(comprar(100), /Estoque/)
  assert.equal(a.status, 'AGUARDANDO_PIX')
  assert.equal(a.valorPix, 166.5)
  await db.updatePedidoStatus(a.id, 'AGUARDANDO_CONFIRMACAO')
  await assert.rejects(comprar(100), /Estoque/)
  await entrar()
  await db.updatePedidoStatus(a.id, 'CANCELADO')
  const b = await comprar(100)
  await db.updatePedidoStatus(b.id, 'AGUARDANDO_CONFIRMACAO')
  await db.updatePedidoStatus(b.id, 'AGUARDANDO_PIX')
  assert.equal((await db.updatePedidoStatus(b.id, 'PAGO')).status, 'PAGO')
  await assert.rejects(db.updatePedidoStatus(a.id, 'PAGO'), /Transição/)
  await comprar(4400)
})

test('histórico, estoque mínimo, fechamento e reset protegido', async () => {
  await entrar()
  const pedido = await comprar(300)
  const b = await db.getBarca()
  b.itens[0].quantidadeDisponivel = 499
  await assert.rejects(db.saveBarca(b), /estoque/)
  b.itens[0].quantidadeDisponivel = 5000
  b.itens[0].quantidadeBasePreco = 1000
  b.itens[0].precoNormal = 50
  b.itens[0].ativo = false
  const salvo = await db.saveBarca(b)
  assert.equal(calc.calcularValorPedido(pedido, salvo).valorNormal, 12.6)
  await assert.rejects(comprar(100), /indisponível/)
  await db.saveBarca({ ...salvo, status: 'FECHADA' })
  await assert.rejects(comprar(100), /fechada/)
  await assert.rejects(db.resetDadosTeste(), /desenvolvimento/)
})

test('preserva dados corrompidos', async () => {
  window.localStorage.setItem('barca-saas-frios-v3', '{')
  await assert.rejects(db.getBarca(), /preservado/)
  assert.equal(window.localStorage.getItem('barca-saas-frios-v3'), '{')
})

test('texto para WhatsApp usa o filtro, unidades, meta paga e centavos', () => {
  const b = structuredClone(mockBarca)
  const pagos = calc.resumirRodada(b)
  assert.equal(pagos.clientes, 1)
  assert.equal(pagos.total, 32)
  assert.equal(calc.resumirRodada(b, true).total, 66.4)
  b.pedidos[0].itens[0].quantidade = 2200
  b.itens[0].quantidadeMeta = 2200
  const rodada = calc.resumirRodada(b, true)
  assert.equal(rodada.clientes, 2)
  assert.equal(calc.textoListaCompras(b.titulo, rodada), [
    'LISTA DE COMPRAS - Frios do dia',
    '- Mussarela Fatiada: 2,4 kg (Meta batida)',
    '- Presunto Cozido Fatiado: 200g',
    '- Peito de Peru: 300g',
    '- Leite Integral 1L: 3 un',
    'Total estimado: R$ 134,20',
  ].join('\n'))
})

test('checklists persistem, conferem quantidade, exigem conta e podem ser limpos', async () => {
  const b = await db.getBarca()
  const marcar = acao => db.atualizarChecklist(b.id, acao)
  const compra = { tipo: 'compra', id: 'mussarela', quantidade: 300, marcado: true, incluir: false }
  await assert.rejects(marcar(compra), /gestor/)
  await entrar()
  const antes = await db.getBarca()
  await marcar(compra)
  await assert.rejects(marcar({ ...compra, incluir: true }), /mudou/)
  assert.equal(calc.resumirRodada(await db.getBarca(), true).comprados, 0)
  const embalar = (id, marcado = true) => marcar({ tipo: 'embalar', id, marcado, incluir: false })
  await assert.rejects(embalar(b.pedidos[1].itens[0].id), /mudou/)
  for (const linha of b.pedidos[0].itens) await embalar(linha.id)
  await db.saveBarca(b)
  const salvo = calc.resumirRodada(await db.getBarca())
  assert.equal(salvo.comprados, 1)
  assert.equal(salvo.separados, 1)
  await embalar(b.pedidos[0].itens[0].id, false)
  assert.equal(calc.resumirRodada(await db.getBarca()).separados, 0)
  await marcar({ tipo: 'limpar' })
  const limpo = await db.getBarca()
  assert.equal(limpo.checklist, undefined)
  assert.deepEqual(limpo.pedidos, antes.pedidos)
})

test('pedidos do mesmo contato têm sacolas independentes e cancelados ficam fora', () => {
  const b = structuredClone(mockBarca)
  b.pedidos[1].whatsappCliente = b.pedidos[0].whatsappCliente.slice(2)
  assert.equal(calc.resumirRodada(b, true).clientes, 1)
  assert.equal(calc.resumirRodada(b, true).pedidos.length, 2)
  b.pedidos[1].status = 'CANCELADO'
  assert.equal(calc.resumirRodada(b, true).total, 32)
  b.pedidos[0].status = 'CANCELADO'
  assert.equal(calc.resumirRodada(b, true).produtos.length, 0)
})

test('cobrança automática e preservação de configurações antigas', () => {
  for (const [unidade, n] of [['un', 1], ['g', 100], ['kg', 1]]) {
    assert.deepEqual(calc.cobrancaProduto(unidade), { unidade, passoQuantidade: 1, quantidadeBasePreco: n })
  }
  for (const unidade of ['g', 'pct', 'cx']) {
    const antigo = { unidade, passoQuantidade: 50, quantidadeBasePreco: 1000 }
    assert.deepEqual(calc.cobrancaProduto(unidade, antigo), antigo)
    assert.equal(calc.cobrancaProduto('un', antigo).quantidadeBasePreco, 1)
  }
})

test('o saldo informado soma somente as reservas pagas e em conferência', () => {
  const reservas = calc.calcularQuantidadesReservadas(mockBarca).mussarela
  assert.equal(calc.estoqueTotal(1000), 1000)
  assert.equal(calc.estoqueTotal(1000, reservas), 1500)
  assert.equal(calc.estoqueTotal(0, reservas), 500)
  const saldo = calc.saldoDisponivel(mockBarca.itens[0], reservas)
  assert.equal(calc.estoqueTotal(saldo, reservas), 5000)
})

test('selos, faltantes da lista e economia em compra normal, mista e promocional', () => {
  const b = structuredClone(mockBarca)
  const resumo = () => calc.resumirCarrinho(b, { mussarela: 100, presunto: 100 })
  assert.equal(resumo().tipo, 'normal')
  assert.equal(resumo().linhas[0].faltam, 2400)
  assert.equal(resumo().linhas[0].preco, 4.2)
  b.itens[0].quantidadeMeta = 300
  assert.equal(resumo().tipo, 'misto')
  assert.deepEqual(resumo().linhas.map(i => i.selo), ['Preço promocional', 'Preço normal'])
  assert.match(calc.textoPrecos(resumo()), /3,70 \/ 100g/)
  b.itens[1].quantidadeMeta = 200
  assert.equal(resumo().tipo, 'promocional')
  assert.equal(resumo().economia, 0.9)
})

test('Pix conserva o preço capturado e os selos da revisão após mudança da meta', async () => {
  const b = await db.getBarca()
  const pedido = await comprar(100)
  db.guardarMetas(pedido.id, { mussarela: 2700 })
  b.itens[0].quantidadeMeta = 100
  b.itens[0].precoNormal = 9
  assert.equal(calc.resumirPix(pedido, b).valorComDesconto, 3.7)
  pedido.status = 'AGUARDANDO_CONFIRMACAO'
  const pix = calc.resumirPix(pedido, b, db.lerMetas(pedido.id))
  assert.equal(pix.tipo, 'normal')
  assert.equal(pix.linhas[0].subtotal, pedido.valorPix)
  assert.equal(pix.linhas[0].preco, 4.2)
  assert.equal(calc.resumirPix(pedido, b).valorComDesconto, pedido.valorPix)
  assert.equal(calc.resumirPix({ ...pedido, valorPix: undefined }, b).tipo, 'promocional')
})

test('reserva anotada, edição pelo token, link, cancelamento e filtros', async () => {
  const a = await comprar(4500)
  const {token} = acesso(a.barcaId)
  window.sessionStorage = storage()
  assert.equal(db.recuperarPix(await db.getBarca()).id,a.id)
  const itens = [{itemBarcaId:'mussarela',quantidade:4500}]
  await assert.rejects(db.editarPedido(a.id,{itens},'invalido'),/indisponível/)
  await assert.rejects(db.cancelarMeuPedido(a.id,'invalido'),/indisponível/)
  await db.editarPedido(a.id,{itens},token)
  const b = await db.getBarca()
  const r = calc.calcularQuantidadesReservadas(b).mussarela
  assert.equal(r.quantidadeAnotada,4500)
  assert.equal(calc.progressoLista(b.itens[0],r).saldo,0)
  assert.equal(calc.resumirRodada(b).pedidos.length,1)
  assert.equal(calc.resumirRodada(b,true).pedidos.length,2)
  assert.equal(calc.resumirRodada(b,'todos').pedidos.length,4)
  await db.editarPedido(a.id,{itens:[{itemBarcaId:'leite',quantidade:1}]},token)
  assert.equal(calc.calcularQuantidadesReservadas(await db.getBarca()).mussarela.quantidadeNaLista,500)
  await comprar(100)
  window.location = {hash:'#pedido='+token}
  assert.equal((await db.carregarLoja()).pedido.id,a.id)
  await db.cancelarMeuPedido(a.id,token)
  await assert.rejects(db.editarPedido(a.id,{itens},token),/bloqueado/)
})

test('agregados anônimos bastam para a vitrine e para a revisão em edição', () => {
  const b = structuredClone(mockBarca)
  const anterior = b.pedidos[0]
  b.pedidos = []
  b.reservas = {mussarela:{quantidadeNaLista:2900}}
  assert.equal(calc.resumirCarrinho(b,{mussarela:100}).tipo,'promocional')
  assert.equal(calc.resumirCarrinho(b,{mussarela:100},anterior).tipo,'normal')
  assert.equal(calc.calcularMetaProduto(b.itens[0],b).saldo,2100)
})

test('entrega por pedido, desconto só nos itens e edição com a taxa original', async () => {
  await entrar()
  const antiga = await db.getBarca()
  for (const invalido of [-1, NaN, Infinity, '8', null]) {
    await assert.rejects(db.saveBarca({...antiga,valorEntrega:invalido}),/entrega/)
  }
  const b = await db.saveBarca({...antiga,valorEntrega:7.995})
  assert.equal(b.valorEntrega,8)
  const carrinho = calc.resumirCarrinho(b,{mussarela:2500,leite:1})
  assert.equal(carrinho.valorNormal,111.5)
  assert.equal(carrinho.totalNormal,119.5)
  assert.equal(carrinho.totalComDesconto,107)
  assert.equal(carrinho.economia,12.5)
  const pedido = await comprar(2500)
  const {token} = acesso(b.id)
  assert.equal(pedido.valorPix,100.5)
  const nova = await db.saveBarca({...await db.getBarca(),valorEntrega:0})
  assert.equal(calc.resumirCarrinho(nova,{mussarela:100},pedido).totalComDesconto,12.2)
  const editado = await db.editarPedido(pedido.id,{itens:[{itemBarcaId:'mussarela',quantidade:100}]},token)
  assert.equal(editado.valorEntrega,8)
  assert.equal(editado.valorPix,12.2)
  const atual = await db.getBarca()
  const pix = calc.resumirPix(editado,atual)
  assert.equal(pix.valorComDesconto,4.2)
  assert.equal(pix.totalComDesconto,12.2)
  assert.equal(pix.tipo,'normal')
  const lista = calc.resumirRodada(atual,'todos')
  assert.equal(lista.total,calc.resumirRodada({...atual, pedidos:atual.pedidos.map(p => ({...p,valorEntrega:0}))},'todos').total)
  assert.equal(lista.produtos[0].valorTotal,25.2)
  assert.ok(!calc.textoListaSeparacao(lista).includes('Total'))
  assert.match(calc.textoListaSeparacao(lista,true),/Total: R\$\s12,20 \(inclui entrega R\$\s8,00\)/)
  assert.equal(calc.calcularTotalComEntrega(0.1,0.2),0.3)
})

test('barcas e pedidos antigos não recebem frete retroativo', async () => {
  const antiga = structuredClone(mockBarca)
  delete antiga.valorEntrega
  for (const p of antiga.pedidos) delete p.valorEntrega
  window.localStorage.setItem('barca-saas-frios-v3',JSON.stringify(antiga))
  const b = await db.getBarca()
  assert.equal(b.valorEntrega,0)
  await entrar()
  const nova = await db.saveBarca({...b,valorEntrega:9})
  assert.equal(calc.resumirCarrinho(nova,{leite:1},nova.pedidos[2]).valorEntrega,0)
  assert.equal(calc.fechamentoPedido(nova.pedidos[0],nova).total,32)
})

test('localizador usa meia-noite de São Paulo, desempata por ID e não renumera', () => {
  assert.equal(diaPedido('2026-01-01T02:59:59Z'),'2025-12-31')
  assert.equal(diaPedido('2026-01-01T03:00:00Z'),'2026-01-01')
  const pedidos = [
    {id:'b', createdAt:'2026-01-01T03:00:00Z', status:'CANCELADO'},
    {id:'a', createdAt:'2026-01-01T03:00:00Z'},
    {id:'c', createdAt:'2026-01-01T02:59:59Z'},
  ]
  numerarPedidos(pedidos)
  assert.deepEqual(pedidos.map(p=>p.numeroPedido),[2,1,1])
  pedidos.push({id:'d', createdAt:'2026-01-01T04:00:00Z'})
  numerarPedidos(pedidos)
  assert.equal(localizador(pedidos[3]),'Pedido #3 · 01/01/2026')
})

test('gestor edita pedidos fechados sem trocar o localizador, o status ou o token', async () => {
  const novo = await comprar(100)
  const credencial = acesso(novo.barcaId).token
  const dados = {nomeCliente:'Ana Teste',whatsappCliente:'5511999997777',valorEntrega:8,
    itens:[{itemBarcaId:'mussarela',quantidade:200}]}
  await assert.rejects(db.editarPedidoAdmin(novo.id,dados),/gestor/)
  await entrar()
  const b = await db.saveBarca({...await db.getBarca(),status:'FECHADA'})
  await assert.rejects(db.editarPedido(novo.id,dados,credencial),/bloqueado/)
  await assert.rejects(db.editarPedidoAdmin(novo.id,{...dados,valorEntrega:-1}),/entrega/)
  await assert.rejects(db.editarPedidoAdmin(novo.id,{...dados,itens:[]}))
  await assert.rejects(db.editarPedidoAdmin(novo.id,{...dados,itens:[{itemBarcaId:'mussarela',quantidade:4900}]}),/Estoque/)
  for (const p of b.pedidos) {
    const salvo = await db.editarPedidoAdmin(p.id,dados)
    assert.equal(salvo.id,p.id)
    assert.equal(salvo.dataPedido,p.dataPedido)
    assert.equal(salvo.numeroPedido,p.numeroPedido)
    assert.equal(salvo.status,p.status)
    assert.equal(salvo.valorPix,16.4)
    assert.equal(salvo.nomeCliente,dados.nomeCliente)
  }
  assert.equal(acesso(b.id).token,credencial)
  await db.updatePedidoStatus(novo.id,'CANCELADO')
  await assert.rejects(db.editarPedidoAdmin(novo.id,dados),/cancelado/)
})

test('arquivamento local, acesso, catálogo e localizador entre rodadas', async () => {
  await entrar()
  const antigo = await comprar(100)
  const b = await db.getBarca()
  await assert.rejects(db.encerrarBarca(b.id),/Feche/)
  await db.saveBarca({...b,status:'FECHADA'})
  await db.encerrarBarca(b.id)
  assert.equal(await db.getBarca(),null)
  await assert.rejects(db.saveBarca(b),/encerrada/)
  const [resumo] = await db.listarBarcasEncerradas()
  assert.equal(resumo.id,b.id)
  const dados = {titulo:'Nova',descricao:'',pix:b.pix,valorEntrega:5,copiarItensDeBarcaId:b.id,status:'ABERTA'}
  const nova = await db.criarNovaBarca(dados)
  const paralela = await db.criarNovaBarca({...dados,tipo:'meta',metaTotal:20})
  assert.notEqual(nova.id,paralela.id)
  assert.equal(paralela.pagamentosLiberados,false)
  assert.equal((await db.getBarca()).barcasAbertas.length,2)
  assert.equal(nova.pedidos.length,0)
  assert.equal(nova.itens.length,resumo.totalProdutos)
  const pedido = await db.createPedido({barcaId:nova.id,nomeCliente:'Ana',whatsappCliente:'5511991234567',
    itens:[{itemBarcaId:nova.itens[0].id,quantidade:nova.itens[0].passoQuantidade}]})
  assert.equal(pedido.numeroPedido,antigo.numeroPedido+1)
  assert.deepEqual((await db.lerBarcaEncerrada(b.id)).pedidos,b.pedidos)
  await logout()
  await assert.rejects(db.listarBarcasEncerradas())
  await assert.rejects(db.lerBarcaEncerrada(b.id))
})

test('operação manual, desconto, observação e mensagens para WhatsApp', async () => {
  const inicial = await comprar(100)
  await entrar()
  const b = await db.getBarca()
  b.itens[0].quantidadeMeta = calc.calcularQuantidadesReservadas(b).mussarela.quantidadeNaLista + 100
  b.status = 'FECHADA'
  await db.saveBarca(b)
  const manual = await db.criarPedidoAdmin({barcaId:b.id,nomeCliente:'Bia',whatsappCliente:'5511999998888',
    itens:[{itemBarcaId:'mussarela',quantidade:100}],valorEntrega:2,statusInicial:'PAGO',observacao:'x'.repeat(201)})
  assert.equal(manual.observacao.length,200)
  assert.equal(manual.valorPix,5.7)
  assert.equal(manual.status,'PAGO')
  const atual = await db.getBarca()
  assert.equal(calc.fechamentoPedido(inicial,atual).total,3.7)
  assert.equal((await db.updatePedidoStatus(inicial.id,'PAGO')).valorPix,3.7)
  assert.match(calc.textoListaSeparacao(calc.resumirRodada(atual)),/Obs: x{200}$/)
  const url = 'https://loja.example/'
  const divulga = gerarMensagemDivulgacaoBarca(atual,url)
  for (const dado of [url,b.titulo,'4,20','3,70','Entrega']) assert.ok(divulga.includes(dado))
  assert.match(gerarMensagemMetaBatida(atual,url),/Meta batida! Mussarela/)
  const cobrar = gerarMensagemCobrancaCliente(atual,inicial,3.7)
  for (const dado of ['Pedido #'+inicial.numeroPedido,inicial.codigoPedido,'3,70','promocional',b.pix.chavePix,b.pix.beneficiario]) {
    assert.ok(cobrar.includes(dado),dado)
  }
})

test('configurações locais, acesso público e modelo personalizado', async () => {
  await assert.rejects(db.lerConfiguracoes())
  await entrar()
  const c = await db.lerConfiguracoes()
  c.textos.marca = 'Mercado'
  c.templatesWhatsapp.comprovanteCliente = 'Pix de {nome}'
  c.templatesWhatsapp.divulgacao = '{titulo} — {link}'
  await db.salvarConfiguracoes(c)
  await assert.rejects(db.salvarConfiguracoes(c), /alteradas/)
  const salvo = await db.lerConfiguracoes()
  assert.equal(gerarMensagemDivulgacaoBarca(mockBarca, 'URL', salvo.templatesWhatsapp.divulgacao), mockBarca.titulo + ' — URL')
  await logout()
  assert.deepEqual(await db.lerTextos(), { ...c.textos, comprovanteCliente: 'Pix de {nome}' })
  await assert.rejects(db.salvarConfiguracoes(salvo))
})

test('comprovante usa valores do Pix, remove linhas vazias e preserva texto literal', async () => {
  const pedido = await comprar(100)
  const b = await db.getBarca()
  const p = { ...pedido, dataPedido: '2026-04-12', numeroPedido: 7, codigoPedido: undefined,
    observacao: '   ', valorEntrega: 5, status: 'AGUARDANDO_CONFIRMACAO', valorPix: 9.2 }
  const gerar = modelo => gerarMensagemComprovanteCliente(b, p, modelo)
  assert.equal(gerar('{nome} {codigo}\n  {observacao}  \n{entrega} / {total}'), 'Ana 20260412-7\n    \nR$ 5,00 / R$ 9,20')
  assert.equal(gerarMensagemComprovanteCliente(b, { ...p, valorRedefinido: true, valorFinal: 10.5 }, '{total}'), 'R$ 10,50')
  assert.equal(gerar('  '), gerar())
  assert.match(gerar(), /Pedido #7 · 12\/04\/2026/)
  assert.ok(gerar('{barca} {itens}').startsWith(b.titulo + ' • '))
  assert.equal(gerarMensagemComprovanteCliente(b, { ...p, observacao: '  A & B {total}  ' }, '{observacao}'), 'A & B {total}')
})

test('reuso local de estoque e ajustes da rodada', async () => {
  await entrar()
  const b = await db.getBarca()
  await db.saveBarca({...b,status:'FECHADA'})
  await db.encerrarBarca(b.id)
  await validarReuso({ criar:db.criarNovaBarca, salvar:db.saveBarca, manual:db.criarPedidoAdmin,
    cancelar:p=>db.updatePedidoStatus(p.id,'CANCELADO'), encerrar:db.encerrarBarca, pix:b.pix, modelo:b.itens[0] })
})

test('link pessoal valida antes de substituir, limpa a URL e permite sair sem cancelar', async () => {
  const origem = 'https://loja.example'
  window.location = new URL(origem)
  window.history = { replaceState: (_, __, url) => { window.location = new URL(url) } }
  const primeiro = await comprar(100)
  const url = linkPedido(primeiro.barcaId, primeiro.id)
  assert.equal(url, origem + '/?pedido=' + acesso().token)
  const segundo = await comprar(200)
  const anterior = acesso()
  assert.throws(() => linkPedido(primeiro.barcaId, primeiro.id))
  for (const valor of ['', '123', 'abc&pedido=def', crypto.randomUUID()]) {
    window.location = new URL(origem + '/?outra=1&pedido=' + valor + '#topo')
    if (valor.length !== 36) assert.equal(tokenLink(),null)
    const loja = await db.carregarLoja()
    assert.equal(loja.linkInvalido,true)
    assert.equal(loja.pedido.id,segundo.id)
    assert.deepEqual(acesso(),anterior)
    assert.equal(window.location.href,origem + '/?outra=1#topo')
  }
  window.location = new URL(url)
  assert.equal((await db.carregarLoja()).pedido.id,primeiro.id)
  assert.equal(window.location.href,origem + '/')
  const antes = await db.getBarca()
  esquecerPedido(primeiro.barcaId)
  assert.equal(acesso().token,undefined)
  assert.equal((await db.carregarLoja()).pedido,undefined)
  assert.deepEqual(await db.getBarca(),antes)
  window.location = new URL(url)
  assert.equal((await db.carregarLoja()).pedido.id,primeiro.id)
  await entrar()
  await db.saveBarca({...antes,status:'FECHADA'})
  await db.encerrarBarca(antes.id)
  window.location = new URL(url)
  assert.equal((await db.carregarLoja()).linkInvalido,true)
  assert.equal(window.location.search,'')
})

test('pacotes locais, resumo, separação, WhatsApp e limpeza', async () => {
  const partes = [150,200]
  assert.equal(calc.formatarDivisaoSeparacao(partes),'150 + 200')
  for (const d of [[],[350]]) assert.equal(calc.validarDivisao(d,350,1),undefined)
  for (const d of [[349],[0,350],[125,225],Array(21).fill(1)]) assert.throws(() => calc.validarDivisao(d,350,50))
  const linha = { itemBarcaId:'mussarela', quantidade:350 }
  const p = await db.createPedido({nomeCliente:'Ana', whatsappCliente:'5511991234567',barcaId:mockBarca.id,
    itens:[{...linha,divisaoSeparacao:partes}]})
  const b = await db.getBarca()
  const rodada = calc.resumirRodada(b,'todos')
  assert.match(calc.textoListaSeparacao(rodada),/150[+]200 g mussarela fatiada/)
  for (const texto of [calc.textoPrecos(calc.resumirPix(p,b)),
    gerarMensagemCobrancaCliente(b,p,p.valorPix,'{itens}'), gerarMensagemComprovanteCliente(b,p,'{itens}')]) assert.match(texto,/separar: 150 [+] 200/)
  await entrar()
  const novo = await db.editarPedidoAdmin(p.id,{itens:[linha]})
  assert.equal(novo.itens[0].divisaoSeparacao,undefined)
  assert.equal(novo.valorPix,p.valorPix)
})

test('endereço local e liberação do grupo de pagos', async () => {
  await entrar()
  const linkGrupoPagos = 'https://chat.whatsapp.com/exemplo'
  const inicial = await db.lerConfiguracoes()
  await assert.rejects(db.salvarConfiguracoes({...inicial,linkGrupoPagos:'javascript:teste'}),/link/)
  const config = await db.salvarConfiguracoes({...inicial,linkGrupoPagos})
  const dados = {barcaId:mockBarca.id,nomeCliente:'Ana',whatsappCliente:'5511991234567',
    endereco:' Rua A ',itens:[{itemBarcaId:'mussarela',quantidade:2}]}
  const manual = await db.criarPedidoAdmin(dados)
  assert.equal(manual.endereco,'Rua A')
  assert.equal((await db.editarPedidoAdmin(manual.id,{...dados,endereco:' Rua B '})).endereco,'Rua B')
  await logout()
  const p = await db.createPedido(dados)
  assert.equal(p.endereco,'Rua A')
  await db.editarPedido(p.id,{...dados,endereco:' Rua C '},acesso(p.barcaId).token)
  assert.equal((await db.carregarLoja()).pedido.endereco,'Rua C')
  assert.equal((await db.getBarca()).linkGrupoPagos,undefined)
  await db.updatePedidoStatus(p.id,'AGUARDANDO_CONFIRMACAO')
  assert.equal((await db.getBarca()).linkGrupoPagos,linkGrupoPagos)
  const visitante = await db.getBarca('invalido')
  assert.equal(visitante.linkGrupoPagos,undefined)
  assert.ok(visitante.pedidos.every(x => !x.endereco))
  await entrar()
  await db.salvarConfiguracoes({...config,modoLiberacaoGrupoPagos:'ao_confirmar'})
  assert.equal((await db.getBarca()).linkGrupoPagos,undefined)
  await db.updatePedidoStatus(p.id,'PAGO')
  await logout()
  assert.equal((await db.getBarca()).linkGrupoPagos,linkGrupoPagos)
})

test('compartilhamento preserva espaços e linhas em branco dos modelos', () => {
  for (const gerar of [gerarMensagemDivulgacaoBarca, gerarMensagemMetaBatida]) {
    assert.equal(gerar(mockBarca,'URL','  {titulo}  \n\n  \n  {link}\n'), '  '+mockBarca.titulo+'  \n\n  \n  URL\n')
  }
})

test('PDF de etiquetas usa só os dados de entrega e os identificadores', async () => {
  delete globalThis.window
  const {montarEtiquetas,gerarPdf} = await import('../src/utils/etiquetas.ts')
  const {readFile} = await import('node:fs/promises')
  const pedidos = ['PAGO','CANCELADO','AGUARDANDO_PIX'].map((status,i) => ({
    status, nomeCliente:'João '+i,whatsappCliente:'5511999990000',endereco:'Rua São José, 15, Centro, São Paulo, SP',
    numeroPedido:i+1,itens:['produto'],valorPix:125,observacao:'privado',
  }))
  const lote = montarEtiquetas(pedidos,false)
  assert.deepEqual(lote.map(e=>e.nome),['João 0','João 2'])
  assert.equal(montarEtiquetas(pedidos,true).length,1)
  assert.match(lote[0].codigo,/^BR[0-9]{6}$/)
  assert.deepEqual(Object.keys(lote[0]).sort(),['bairro','cep','codigo','endereco','nf','nome','pedido','soc'])
  assert.equal(lote[0].cep,'')
  assert.equal(lote[0].bairro,'Centro')
  assert.equal(lote[0].pedido,'1')
  const [extra] = montarEtiquetas([{...pedidos[0],numeroPedido:undefined,soc:'A12',nf:75,
    endereco:'Rua A, 12, Bairro: Luz, CEP: 12345-678'}],true)
  assert.deepEqual([extra.soc,extra.nf,extra.endereco,extra.bairro,extra.cep],['A12','75','Rua A, 12','Luz','12345-678'])
  for (const numero of [extra.pedido,lote[0].soc]) assert.match(numero,/^\d+$/)
  assert.match(lote[0].nf,/^\d{2}\.\d{3}$/)
  const fundo = await readFile('public/referencia.entrega.png')
  const pdf = await gerarPdf(lote,fundo)
  await gerarPdf([{...extra,nome:'Maria da Silva '.repeat(5),endereco:'Rua das Flores '.repeat(10)}],fundo)
  await assert.rejects(gerarPdf([{...extra,nome:'W'.repeat(200)}],fundo),/Texto muito longo/)
  assert.equal(pdf.getNumberOfPages(),2)
  assert.ok(pdf.output('arraybuffer').byteLength>1000)
})

test('lojas locais isolam sessões, dados antigos, links, histórico e configurações', async () => {
  const principal = new URL('https://loja.example/')
  window.location = principal
  window.localStorage.setItem('barca-saas-frios-v3',JSON.stringify({...mockBarca,titulo:'Original'}))
  await entrar()
  const p = await comprar(137)
  const token = acesso().token
  db.guardarMetas('mesmo-id',{mussarela:5})
  const antes = await db.getBarca()
  assert.equal(antes.titulo,'Original')
  window.location = new URL('/?ambiente=teste',principal)
  assert.equal(await getSession(),null)
  assert.equal(acesso().token,undefined)
  assert.equal(db.lerMetas('mesmo-id'),undefined)
  await assert.rejects(entrar())
  assert.equal((await login('teste@barca.com','admin123')).ambiente,'teste')
  const b = await db.getBarca()
  assert.notEqual(b.id,antes.id)
  assert.equal(b.pedidos.length,0)
  await assert.rejects(comprar(1))
  const rep = await db.createPedido({barcaId:b.id,nomeCliente:'Teste',whatsappCliente:'5511999990000',
    itens:[{itemBarcaId:'mussarela',quantidade:1}]})
  assert.equal(linkPedido(b.id,rep.id),principal.origin+'/?ambiente=teste&pedido='+acesso().token)
  await db.atualizarChecklist(b.id,{tipo:'compra',id:'mussarela',marcado:true,quantidade:1,incluir:'todos'})
  const c = await db.lerConfiguracoes()
  await db.salvarConfiguracoes({...c,textos:{...c.textos,marca:'Só teste'}})
  await db.saveBarca({...await db.getBarca(),status:'FECHADA'})
  await db.encerrarBarca(b.id)
  assert.equal((await db.listarBarcasEncerradas()).length,1)
  window.location = principal
  assert.equal((await getSession()).ambiente,'principal')
  assert.deepEqual(await db.getBarca(),antes)
  assert.equal(acesso().token,token)
  assert.equal(acesso().id,p.id)
  assert.notEqual((await db.lerTextos()).marca,'Só teste')
  assert.deepEqual(await db.listarBarcasEncerradas(),[])
})

test('meta local separa acessos por barca e aceita reservas acima do mínimo sem liberar Pix automaticamente', async () => {
  await entrar()
  const normal = await db.getBarca()
  const meta = await db.criarNovaBarca({ titulo:'Coletiva', tipo:'meta', metaTotal:5,
    descricao:'', pix:normal.pix, valorEntrega:0, status:'ABERTA' })
  const b = await db.adicionarEncomenda(meta.id,'Chocolate','un',10,2)
  await logout()
  window.location = new URL('https://exemplo.com/?barca='+meta.id)
  const pedido = await db.createPedido({barcaId:b.id,nomeCliente:'Ana',whatsappCliente:'5511991234567',
    itens:[{itemBarcaId:b.itens[0].id,quantidade:8}]})
  const loja = await db.carregarLoja()
  assert.equal(loja.barca.totalReservado,8)
  assert.equal(loja.barca.pix,undefined)
  assert.equal(loja.pedido.id,pedido.id)
  await assert.rejects(db.updatePedidoStatus(pedido.id,'AGUARDANDO_CONFIRMACAO'),/liberados/)
  window.location.search = '?barca='+normal.id
  assert.equal((await db.carregarLoja()).pedido,undefined)
  window.location.search = '?barca='+meta.id
  await entrar()
  await db.liberarPagamentos(meta.id)
  await logout()
  const liberada = await db.getBarca()
  assert.equal(liberada.pix.chavePix,normal.pix.chavePix)
  const mensagem = gerarMensagemCobrancaCliente(liberada,pedido,80)
  for (const trecho of ['Ana','Coletiva','Chocolate','80,00',normal.pix.chavePix]) assert.ok(mensagem.includes(trecho))
})
