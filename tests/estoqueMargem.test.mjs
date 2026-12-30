import test from 'node:test'
import assert from 'node:assert/strict'
import { calcularMargens, podeVerEstoque, ofertaAtiva } from '../src/utils/estoqueMargem.ts'
import { resumirCarrinho } from '../src/utils/barcaCalculations.ts'
import { mockBarca } from '../src/data/mockData.ts'

test('lucro, margem, markup e prejuízo na promoção', () => {
  const m = calcularMargens(10,20,5)
  assert.deepEqual(m.normal,{lucroBruto:10,margemPercentual:50,markupPercentual:100})
  assert.deepEqual(m.promo,{lucroBruto:-5,margemPercentual:-100,markupPercentual:-50})
  assert.equal(calcularMargens(10,0).normal.margemPercentual,0)
  assert.equal(calcularMargens(-2,10).normal.markupPercentual,0)
  assert.equal(calcularMargens(null,'',-1).promo,null)
  assert.equal(calcularMargens(NaN,Infinity).normal.lucroBruto,0)
})

test('somente ceo pode abrir estoque', () => {
  assert.equal(podeVerEstoque('ceo'),true)
  for (const role of ['gestor','ADMIN',null,undefined]) assert.equal(podeVerEstoque(role),false)
})

test('promoção ativa prevalece sobre meta no carrinho', () => {
  const i = {...mockBarca.itens[0],promocaoAtiva:true,precoPromocional:2}
  for (const quantidadeMeta of [1,999999]) {
    const b = {...mockBarca,itens:[{...i,quantidadeMeta}],pedidos:[]}
    const r = resumirCarrinho(b,{[i.id]:i.quantidadeBasePreco})
    assert.equal(r.valorComDesconto,2)
    assert.equal(r.valorNormal,i.precoNormal)
  }
  assert.equal(ofertaAtiva({...i,promocaoAtiva:false}),0)
  assert.equal(ofertaAtiva({...i,precoPromocional:0}),0)
})
