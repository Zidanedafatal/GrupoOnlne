import test from 'node:test'
import assert from 'node:assert/strict'
import { calcularProgressoComCarrinho as projetar } from '../src/utils/barcaCalculations.ts'

test('carrinho vazio mostra o total da lista', () => {
  assert.deepEqual(projetar(6, 30, 0), {
    baseSemMeuPedido: 6, totalProjetado: 6, faltando: 24,
    percentualBase: 20, percentualProjetado: 20, atingiuMeta: false, metaJaAtingidaAntes: false,
  })
})

test('adicionar e retirar unidades mantém a base', () => {
  for (const n of [1, 2, 1, 0]) {
    const p = projetar(6, 30, n)
    assert.equal(p.totalProjetado, 6 + n)
    assert.equal(p.faltando, 24 - n)
    assert.equal(p.percentualBase, 20)
  }
})

test('atingir e superar a meta limita a barra sem limitar o total', () => {
  for (const n of [24, 25]) {
    const p = projetar(6, 30, n)
    assert.equal(p.faltando, 0)
    assert.equal(p.percentualProjetado, 100)
    assert.equal(p.totalProjetado, 6 + n)
    assert.ok(p.atingiuMeta && !p.metaJaAtingidaAntes)
  }
  assert.ok(projetar(31, 30, 1).metaJaAtingidaAntes)
})

test('editar substitui a quantidade original inclusive ao remover tudo', () => {
  for (const n of [5, 6, 0]) {
    const p = projetar(6, 30, n, 5)
    assert.equal(p.baseSemMeuPedido, 1)
    assert.equal(p.totalProjetado, 1 + n)
    assert.equal(p.faltando, 29 - n)
  }
  assert.equal(projetar(3, 30, 1, 5).baseSemMeuPedido, 0)
})

test('frações de kg não deixam resíduos na meta', () => {
  const p = projetar(0.4, 0.3, 0.2, 0.3)
  assert.equal(p.baseSemMeuPedido, 0.1)
  assert.equal(p.totalProjetado, 0.3)
  assert.equal(p.faltando, 0)
  assert.equal(p.percentualProjetado, 100)
  assert.equal(projetar(0.1, 0.6, 0.2).faltando, 0.3)
})
