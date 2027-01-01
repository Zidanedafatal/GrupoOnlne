import test from 'node:test'
import assert from 'node:assert/strict'
import { apurar, consolidar } from '../src/utils/financeiro.ts'

const pedido = { id: 'p', status: 'PAGO', valorPix: 12, valorFinal: 11, valorEntrega: 2,
  itens: [{ itemBarcaId: '1', quantidade: 150, quantidadeBasePreco: 150, precoUnitarioNormal: 10, precoUnitarioComDesconto: 10 }] }
const barca = { custosPedido: [{ pedidoId: 'p', itemBarcaId: '1', produtoId: 'a',
  quantidadeBasePreco: 100, precoCusto: 4, estimado: false }], itens: [{ id: '1', nome: 'Café', unidade: 'g', quantidadeMeta: 100 }],
  pedidos: [pedido, { ...pedido, status: 'CANCELADO' }] }

test('financeiro considera ajuste, entrega e custo por base apenas nos pagos', () => {
  const r = consolidar([apurar(barca)])
  assert.equal(r.ticket, 1100)
  assert.equal(r.pedidos, 1)
  assert.equal(r.lucro, 500)
  assert.equal(r.margem, 500 / 1100 * 100)
  assert.equal(r.top[0].lucro, 300)
})

test('financeiro sinaliza custo ausente e evita divisão por zero', () => {
  assert.equal(apurar({ ...barca, custosPedido: [] }).incompleto, true)
  assert.equal(apurar({ ...barca, pedidos: [{ ...pedido, valorFinal: 0 }] }).margem, 0)
  assert.equal(consolidar([]).ticket, 0)
})

test('mesmo produto conserva custos distintos por compra e arredonda meio centavo por linha', () => {
  const linhas = ['primeira','segunda'].map(id => ({ ...pedido, id,
    itens: [{ ...pedido.itens[0], quantidade: 1 }] }))
  const custosPedido = linhas.map((p,i) => ({ ...barca.custosPedido[0], pedidoId: p.id,
    precoCusto: i ? 9.99 : 2.50, estimado: !i }))
  const r = apurar({ ...barca, pedidos: linhas, custosPedido })
  assert.equal(r.custo, 3 + 10)
  assert.equal(r.lucro, 2200 - 13)
  assert.equal(consolidar([r]).estimado, true)
})
