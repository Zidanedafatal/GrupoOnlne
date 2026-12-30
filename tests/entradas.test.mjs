import test from 'node:test'
import assert from 'node:assert/strict'
import { quantidadeDecimal, somarQuantidade, normalizarNome, semelhante, unirEstoque } from '../src/utils/entradas.ts'
import { mockBarca } from '../src/data/mockData.ts'
import { login, logout } from '../src/services/authService.ts'
import { avaliar, solicitar, listarEntradas, estoque, mercadorias, produtosDisponiveisBarca, salvarProduto } from '../src/services/entradas.ts'
import { getBarca, saveBarca, encerrarBarca, criarNovaBarca, lerBarcaEncerrada } from '../src/services/storageService.ts'

test('busca ignora caixa, acentos e espaços e aceita um erro de digitação', () => {
  assert.equal(normalizarNome('  PÃO   de  Açúcar  '),'pao de acucar')
  assert.ok(semelhante('Café Torrado','CAFE'))
  assert.ok(semelhante('Mussarela','muçsarela'))
  assert.ok(semelhante('Mussarela','musarela'))
  assert.ok(!semelhante('Mussarela','presunto'))
  assert.ok(!semelhante('Mussarela','  '))
})

test('merge conserva o catálogo completo e inicializa produtos sem custos', () => {
  const itens = mockBarca.itens
  const r = unirEstoque(itens,[{produtoId:itens[1].id,estoqueAtual:8,precoCusto:2}])
  assert.equal(r.length,itens.length)
  assert.equal(r[0].estoqueAtual,0)
  assert.equal(r[0].precoCusto,0)
  assert.equal(r[0].promocaoAtiva,false)
  assert.equal(r[0].precoPromocional,undefined)
  assert.equal(r[1].estoqueAtual,8)
  assert.equal(r[1].precoCusto,2)
})

test('quantidade aceita vírgula e ponto com até três decimais', () => {
  for (const valor of ['23,8','23.8',' 23,800 ',23.8]) assert.equal(quantidadeDecimal(valor),23.8)
  assert.equal(quantidadeDecimal('0,001'),0.001)
  assert.equal(quantidadeDecimal('0',true),0)
  for (const valor of ['0','','-1','1,2345','1.2,3','1e3','1000000000',Infinity]) {
    assert.throws(()=>quantidadeDecimal(valor),/quantidade/)
  }
  assert.equal(somarQuantidade(0.1,0.2),0.3)
})

function ambienteTeste(t) {
  function storage() {
    const m = new Map()
    return {getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,v),removeItem:k=>m.delete(k)}
  }
  globalThis.window = {localStorage:storage(),sessionStorage:storage(),location:new URL('http://localhost/admin?ambiente=teste')}
  t.after(()=>{delete globalThis.window})
}

test('somente CEO edita nome, unidade, base, passo e saldo decimal sem duplicar produto', async t => {
  ambienteTeste(t)
  await login('ceo@barca.com','admin123')
  const [produto,outro] = await estoque()
  const campos = {nome:'Açúcar fino',unidade:'g',estoqueAtual:quantidadeDecimal('23,8'),
    passoQuantidade:0.1,quantidadeBasePreco:100,precoNormal:5,precoCusto:1,promocaoAtiva:false}
  await salvarProduto(campos,produto)
  const buscar = async () => (await estoque()).find(p=>p.id===produto.id)
  const salvo = await buscar()
  for (const [campo,valor] of Object.entries(campos)) assert.equal(salvo[campo],valor)
  await assert.rejects(salvarProduto({...campos,nome:'  ACUCAR FINO  '},outro),/já existe/)
  await logout()
  await login('gestor@barca.com','admin123')
  await assert.rejects(salvarProduto({...campos,nome:'Alterado'},salvo),/restrito/)
  await solicitar(salvo.nome,quantidadeDecimal('150.505'),salvo.id)
  const [pedido] = await listarEntradas()
  await logout()
  await login('ceo@barca.com','admin123')
  await avaliar(pedido.id,{precoNormal:5,precoCusto:1,promocaoAtiva:false},salvo)
  assert.equal((await buscar()).estoqueAtual,174.305)
  await salvarProduto({...campos,unidade:'ml',estoqueAtual:quantidadeDecimal('23.8')},await buscar())
  assert.equal((await buscar()).unidade,'ml')
  assert.equal((await buscar()).estoqueAtual,23.8)
})

test('sem barca, gestor solicita e CEO aprova, cadastra e importa no mesmo ambiente', async t => {
  ambienteTeste(t)
  await login('gestor@barca.com','admin123')
  const b = await getBarca()
  await saveBarca({...b,status:'FECHADA'})
  await encerrarBarca(b.id)
  assert.equal(await getBarca(),null)
  const arquivo = await lerBarcaEncerrada(b.id)
  const itens = await mercadorias()
  assert.ok(itens.length)
  assert.equal(itens[0].precoCusto,undefined)
  await assert.rejects(solicitar('Creme',0))
  await assert.rejects(solicitar(itens[0].nome.toUpperCase(),1))
  await solicitar('Creme',4)
  const [s] = await listarEntradas()
  const precos = {precoCusto:1,precoNormal:4,precoPromocional:3,promocaoAtiva:true}
  await assert.rejects(avaliar(s.id,precos),/restrito/)
  await assert.rejects(estoque(),/restrito/)
  await logout()
  await assert.rejects(listarEntradas(),/restrito/)
  await login('ceo@barca.com','admin123')
  await avaliar(s.id,precos)
  await assert.rejects(avaliar(s.id,precos),/avaliada/)
  await salvarProduto({...precos,nome:'Pão',estoqueAtual:6})
  await assert.rejects(salvarProduto({...precos,nome:'pao',estoqueAtual:3}),/já existe/)
  const creme = (await estoque()).find(i=>i.nome==='Creme')
  assert.equal(creme.estoqueAtual,4)
  assert.equal(await getBarca(),null)
  const opcoes = produtosDisponiveisBarca
  const entrada = {titulo:'Nova',descricao:'',pix:b.pix,valorEntrega:0,produtosEstoque:[creme.id]}
  const liberar = async disponivelBarca => salvarProduto({...precos,nome:'Creme',estoqueAtual:4,disponivelBarca},
    (await estoque()).find(i=>i.id===creme.id))
  assert.deepEqual(await opcoes(),[])
  await liberar(true)
  await login('gestor@barca.com','admin123')
  assert.deepEqual(await opcoes(),[{id:creme.id,nome:'Creme',unidade:'un',estoqueAtual:4,precoNormal:4,
    precoPromocional:3,promoAtiva:true,passoQuantidade:1,quantidadeBasePreco:1}])
  await login('ceo@barca.com','admin123')
  await liberar(false)
  await login('gestor@barca.com','admin123')
  assert.deepEqual(await opcoes(),[])
  await assert.rejects(criarNovaBarca(entrada),/indisponível/)
  await login('ceo@barca.com','admin123')
  await liberar(true)
  await login('gestor@barca.com','admin123')
  const nova = await criarNovaBarca(entrada)
  assert.equal(nova.itens.length,1)
  assert.equal(nova.itens[0].precoPromocional,3)
  assert.equal(nova.itens[0].quantidadeDisponivel,4)
  assert.ok(!JSON.stringify(nova.itens).includes('precoCusto'))
  await login('ceo@barca.com','admin123')
  await salvarProduto({...precos,nome:'Creme',estoqueAtual:10,precoNormal:7},(await estoque()).find(i=>i.id===creme.id))
  const atualizado = (await getBarca()).itens[0]
  assert.equal(atualizado.precoNormal,7)
  assert.equal(atualizado.quantidadeDisponivel,4)
  await salvarProduto({...precos,nome:'Creme leve',unidade:'ml',estoqueAtual:2.5,promocaoAtiva:false},
    (await estoque()).find(i=>i.id===creme.id))
  const ajustado = (await getBarca()).itens[0]
  assert.equal(ajustado.id,atualizado.id)
  assert.equal(ajustado.nome,'Creme leve')
  assert.equal(ajustado.unidade,'ml')
  assert.equal(ajustado.quantidadeDisponivel,2.5)
  assert.equal(ajustado.precoPromocional,undefined)
  assert.equal(ajustado.precoCusto,undefined)
  assert.deepEqual(await lerBarcaEncerrada(b.id),arquivo)
  window.location = new URL('http://localhost/admin?ambiente=filial')
  await login('ceo@barca.com','admin123')
  assert.deepEqual(await listarEntradas(),[])
  assert.deepEqual(await opcoes(),[])
  assert.ok(!(await estoque()).some(i=>i.nome==='Creme'))
})
