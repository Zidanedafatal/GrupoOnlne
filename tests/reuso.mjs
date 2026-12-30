import assert from 'node:assert/strict'

export async function validarReuso({ criar, salvar, manual, cancelar, encerrar, publico, pix, modelo }) {
  const base = { titulo:'Almoço', descricao:'', valorEntrega:0, pix }
  const almoco = await criar(base)
  const itens = ['Arroz','Feijão'].map(nome => ({...modelo, nome, id:crypto.randomUUID(), barcaId:almoco.id,
    unidade:'un', quantidadeDisponivel:40, quantidadeMeta:30, passoQuantidade:1, quantidadeBasePreco:1, ativo:true}))
  await salvar({...almoco,itens})
  const linha = (i,quantidade) => ({itemBarcaId:itens[i].id,quantidade})
  const pedido = (itens,statusInicial='AGUARDANDO_PIX') => manual({barcaId:almoco.id,
    nomeCliente:'Ana',whatsappCliente:'5511998888888',itens,statusInicial})
  await pedido([linha(0,20),linha(1,40)],'PAGO')
  await pedido([linha(0,5)])
  await cancelar(await pedido([linha(0,3)]))
  await encerrar(almoco.id)
  const copiar = extra => criar({...base,titulo:'Janta',copiarItensDeBarcaId:almoco.id,...extra})
  const ajuste = {itemOrigemId:itens[0].id,incluir:true,quantidadeDisponivel:25}
  await assert.rejects(copiar({itensReuso:[ajuste,ajuste]}))
  await assert.rejects(copiar({itensReuso:[{...ajuste,quantidadeDisponivel:-1}]}))
  for (const [modoCopiaEstoque,esperado] of [[undefined,20],['SALDO_PAGOS',20],['SALDO_LISTA',15],['ESTOQUE_CHEIO',40]]) {
    const b = await copiar({modoCopiaEstoque})
    assert.equal(b.status,'FECHADA')
    assert.equal(b.pedidos.length,0)
    assert.equal(b.itens[0].quantidadeDisponivel,esperado)
    assert.equal(b.itens[0].quantidadeMeta,30)
    assert.notEqual(b.itens[0].id,itens[0].id)
    const cheio = modoCopiaEstoque === 'ESTOQUE_CHEIO'
    assert.equal(b.itens[1].quantidadeDisponivel,cheio ? 40 : 0)
    assert.equal(b.itens[1].ativo,cheio)
    if (publico) assert.equal((await publico()).itens.length,cheio ? 2 : 1)
    if (publico) await assert.rejects(copiar({}),/Encerre/)
    await encerrar(b.id)
  }
  const final = await copiar({itensReuso:[ajuste,{itemOrigemId:itens[1].id,incluir:false}]})
  assert.deepEqual(final.itens.map(i=>i.quantidadeDisponivel),[25])
}
