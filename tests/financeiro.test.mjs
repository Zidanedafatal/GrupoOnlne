import test from 'node:test'
import assert from 'node:assert/strict'
import { catalogoCustos, apurar, consolidar } from '../src/utils/financeiro.ts'

const custos = catalogoCustos([{ id: 'a', nome: 'Cafe', unidade: 'g', quantidadeBasePreco: 100, precoCusto: 4 }])
const pedido = { status: 'PAGO', valorPix: 12, valorFinal: 11, valorEntrega: 2,
  itens: [{ itemBarcaId: '1', quantidade: 150, quantidadeBasePreco: 150, precoUnitarioNormal: 10, precoUnitarioComDesconto: 10 }] }
const barca = { itens: [{ id: '1', nome: 'Café', unidade: 'g', quantidadeMeta: 100 }],
  pedidos: [pedido, { ...pedido, status: 'CANCELADO' }] }

test('financeiro considera ajuste, entrega e custo por base apenas nos pagos', () => {
  const r = consolidar([apurar(barca, custos)])
  assert.equal(r.ticket, 1100)
  assert.equal(r.pedidos, 1)
  assert.equal(r.lucro, 500)
  assert.equal(r.margem, 500 / 1100 * 100)
  assert.equal(r.top[0].lucro, 300)
})

test('financeiro sinaliza custo ausente e evita divisão por zero', () => {
  assert.equal(apurar(barca, new Map()).incompleto, true)
  assert.equal(apurar({ ...barca, pedidos: [{ ...pedido, valorFinal: 0 }] }, custos).margem, 0)
  assert.equal(consolidar([]).ticket, 0)
})
