import test from 'node:test'
import assert from 'node:assert/strict'
import { calcularAjuste } from '../src/utils/pendencias.ts'
import { login, logout } from '../src/services/authService.ts'
import { estoque, salvarProduto } from '../src/services/entradas.ts'
import * as db from '../src/services/storageService.ts'

test('ajustes sempre partem do original e arredondam a centavos', () => {
  assert.deepEqual(calcularAjuste(120,'percentual','2,5'),{valorFinal:123,jurosAplicado:3})
  assert.equal(calcularAjuste(1.05,'percentual','10').valorFinal,1.16)
  assert.deepEqual(calcularAjuste(120,'fixo','3.55'),{valorFinal:123.55,jurosAplicado:3.55})
  assert.deepEqual(calcularAjuste(120,'final','125'),{valorFinal:125,jurosAplicado:5})
  assert.deepEqual(calcularAjuste(120,'original','55'),{valorFinal:120,jurosAplicado:0})
  for (const v of ['','NaN','1,234','-1']) assert.throws(()=>calcularAjuste(10,'fixo',v))
})

function iniciar(t) {
  function storage() {
    const dados = new Map()
    return {getItem:k=>dados.get(k)??null,setItem:(k,v)=>dados.set(k,v),removeItem:k=>dados.delete(k)}
  }
  globalThis.window = {localStorage:storage(),sessionStorage:storage(),location:new URL('http://localhost/admin')}
  t.after(()=>{delete globalThis.window})
}
const entrar = role => login(role+'@barca.com','admin123')
const saldo = async () => (await estoque()).find(i=>i.nome==='Mussarela Fatiada').estoqueAtual

test('cliente só informa Pix, gestor confirma e estorna, CEO recebe após encerramento',async t=>{
  iniciar(t)
  await entrar('ceo')
  const antes = await saldo()
  const b = await db.getBarca()
  await logout()
  const p = await db.createPedido({barcaId:b.id,nomeCliente:'Cliente',whatsappCliente:'5511988888888',
    itens:[{itemBarcaId:'mussarela',quantidade:100}]})
  const pagar = status => db.definirPagamento(p.id,status)
  await db.updatePedidoStatus(p.id,'AGUARDANDO_CONFIRMACAO')
  await assert.rejects(pagar('pago'))
  await entrar('ceo')
  assert.equal(await saldo(),antes)
  await entrar('gestor')
  await assert.rejects(db.listarPendencias(),/restrito/)
  await assert.rejects(db.ajustarPendencia(p.id,8,'privado'),/restrito/)
  await pagar('pago')
  await pagar('pago')
  await entrar('ceo')
  assert.equal(await saldo(),antes-100)
  const pendencia = async () => (await db.listarPendencias()).find(r=>r.id===p.id)
  assert.equal(await pendencia(),undefined)
  await entrar('gestor')
  await pagar('pagar_depois')
  await entrar('ceo')
  assert.equal(await saldo(),antes-100)
  const adiado = (await db.getBarca()).pedidos.find(r=>r.id===p.id)
  assert.equal(adiado.estoqueBaixado,true)
  assert.equal(adiado.pagoEm,undefined)
  assert.equal(adiado.pagoConfirmadoPor,undefined)
  assert.equal((await pendencia()).statusPagamento,'pagar_depois')
  await db.ajustarPendencia(p.id,9,'Combinado')
  assert.equal((await pendencia()).valorFinal,9)
  await db.saveBarca({...await db.getBarca(),status:'FECHADA'})
  await db.encerrarBarca(b.id)
  const arquivada = await pendencia()
  assert.equal(arquivada.statusPagamento,'pagar_depois')
  assert.equal(arquivada.barca,b.titulo)
  assert.equal(arquivada.observacaoPendencia,'Combinado')
  await pagar('pago')
  assert.equal(await pendencia(),undefined)
  assert.equal(await saldo(),antes-100)
  assert.equal((await db.lerBarcaEncerrada(b.id)).pedidos.find(r=>r.id===p.id).valorFinal,9)
  await pagar('pendente')
  assert.equal(await saldo(),antes)
  window.location = new URL('http://localhost/admin?ambiente=teste')
  await entrar('ceo')
  assert.equal(await pendencia(),undefined)
  await assert.rejects(pagar('pago'),/indisponível/)
})

test('adiar com ou sem Pix baixa uma vez, voltar para pendente estorna e pagar mantém a baixa', async t => {
  iniciar(t)
  await entrar('ceo')
  const saldos = async () => (await estoque()).map(p => p.estoqueAtual)
  const antes = await saldos()
  await entrar('gestor')
  for (const id of ['002','003']) await db.definirPagamento(id,'pagar_depois')
  await entrar('ceo')
  const saidas = (await estoque()).map(i => i.estoqueAtual)
  assert.deepEqual(saidas,antes.map((n,i)=>n-[200,300,500,1][i]))
  const fila = () => db.listarPendencias()
  assert.deepEqual((await fila()).map(p=>p.statusPagamento),['pagar_depois','pagar_depois'])
  await db.definirPagamento('002','pendente')
  assert.equal((await fila()).find(p=>p.id==='002').statusPagamento,'pendente')
  const restantes = await saldos()
  assert.deepEqual(restantes,antes.map((n,i)=>n-[0,300,200,0][i]))
  await db.definirPagamento('002','pagar_depois')
  await db.updatePedidoStatus('002','CANCELADO')
  const versoes = (await estoque()).map(i=>i.versao)
  await db.definirPagamento('003','pagar_depois')
  await db.definirPagamento('003','pago')
  assert.deepEqual(await fila(),[])
  assert.deepEqual(await saldos(),restantes)
  assert.deepEqual((await estoque()).map(i=>i.versao),versoes)
})

test('pedido manual pago e estorno respeitam o saldo realmente disponível',async t=>{
  iniciar(t)
  await entrar('ceo')
  const b = await db.getBarca()
  const item = (await estoque()).find(i=>i.nome==='Mussarela Fatiada')
  const entrada = {barcaId:b.id,nomeCliente:'Manual',whatsappCliente:'5511988888888',
    itens:[{itemBarcaId:'mussarela',quantidade:100}]}
  const p = await db.criarPedidoAdmin(entrada)
  const campos = {nome:item.nome,estoqueAtual:3,precoNormal:5,precoCusto:1,promocaoAtiva:false}
  await salvarProduto(campos,item)
  await assert.rejects(db.criarPedidoAdmin({...entrada,statusInicial:'PAGO'}),/Estoque insuficiente/)
  await db.definirPagamento(p.id,'pago')
  assert.equal(await saldo(),0)
  await db.definirPagamento(p.id,'pagar_depois')
  assert.equal(await saldo(),0)
  await db.updatePedidoStatus(p.id,'CANCELADO')
  assert.equal(await saldo(),3)
  const ficha = (await estoque()).find(i=>i.id===item.id)
  await salvarProduto({...campos,estoqueAtual:100},ficha)
  assert.equal((await db.getBarca()).itens.find(i=>i.id==='mussarela').quantidadeDisponivel,3)
})

test('pedido manual já pago baixa na criação e estorna no cancelamento',async t=>{
  iniciar(t)
  await entrar('ceo')
  const b = await db.getBarca()
  const antes = await saldo()
  const pago = await db.criarPedidoAdmin({barcaId:b.id,nomeCliente:'Manual',whatsappCliente:'5511988888888',
    statusInicial:'PAGO',itens:[{itemBarcaId:'mussarela',quantidade:100}]})
  assert.equal(await saldo(),antes-100)
  await db.definirPagamento(pago.id,'pagar_depois')
  await db.updatePedidoStatus(pago.id,'CANCELADO')
  assert.equal(await saldo(),antes)
})
