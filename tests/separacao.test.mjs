import test from 'node:test'
import assert from 'node:assert/strict'
import { textoListaEnderecos } from '../src/utils/etiquetas.ts'
import { mockBarca } from '../src/data/mockData.ts'
import { resumirRodada, textoListaSeparacao } from '../src/utils/barcaCalculations.ts'

function linha(itemBarcaId, quantidade) {
  const i = mockBarca.itens.find(i => i.id === itemBarcaId)
  return { itemBarcaId, quantidade, quantidadeBasePreco: i.quantidadeBasePreco,
    precoUnitarioNormal: i.precoNormal, precoUnitarioComDesconto: i.precoComDesconto }
}

test('separação reproduz o formato por pessoa e respeita os três filtros', () => {
  const b = structuredClone(mockBarca)
  b.itens[0].nome = 'Mussarela'
  b.itens[1].nome = 'Presunto'
  b.itens[3].nome = 'Repolho'
  const nomes = ['Marcelo', 'Isabela', 'Isabelo']
  const itens = [[['mussarela', 200], ['presunto', 500]], [['leite', 5]], [['leite', 3]]]
  b.pedidos.forEach((p, i) => {
    p.nomeCliente = nomes[i]
    p.itens = itens[i].map(([itemBarcaId, quantidade]) => linha(itemBarcaId, quantidade))
  })
  const gerar = incluir => textoListaSeparacao(resumirRodada(b, incluir))
  const pago = 'Marcelo\n200 g mussarela\n500 g presunto'
  const ampliado = pago + '\n\nIsabela\n5 un repolho'
  assert.equal(gerar(false), pago)
  assert.equal(gerar(true), ampliado)
  assert.equal(gerar('todos'), ampliado + '\n\nIsabelo\n3 un repolho')
  b.pedidos[2].status = 'CANCELADO'
  assert.equal(gerar('todos'), ampliado)
})

test('separação soma produtos por pessoa e distingue homônimos', () => {
  const b = structuredClone(mockBarca)
  const [a, outro, terceiro] = b.pedidos
  a.itens = [linha('mussarela',800)]
  outro.nomeCliente = terceiro.nomeCliente = a.nomeCliente
  outro.whatsappCliente = a.whatsappCliente.slice(2)
  outro.itens = [linha('mussarela',400)]
  terceiro.itens = [linha('leite',1)]
  assert.equal(textoListaSeparacao(resumirRodada(b,'todos')),
    'Ana Costa\n1200 g mussarela fatiada\n\nAna Costa\n1 un leite integral 1l')
  b.pedidos = []
  assert.equal(textoListaSeparacao(resumirRodada(b)), '')
})

test('endereços mostram apenas três linhas por pedido e excluem cancelados', () => {
  const pedidos = [
    { ...mockBarca.pedidos[0], status:'PAGO', nomeCliente:' Ana Silva ', whatsappCliente:'5534999999999',
      endereco:' Rua Exemplo, 123 - Bairro,\n Complemento ' },
    { status:'CANCELADO', nomeCliente:'Carlos', whatsappCliente:'5534999998888', endereco:'Rua B' },
    { status:'AGUARDANDO_PIX', nomeCliente:'Bruno', whatsappCliente:'3433334444', endereco:'   ' },
    { status:'AGUARDANDO_CONFIRMACAO', nomeCliente:'Carla', whatsappCliente:'34988887777' },
  ]
  const pago = 'Ana Silva\n(34) 99999-9999\nRua Exemplo, 123 - Bairro, Complemento'
  assert.equal(textoListaEnderecos(pedidos,true), pago)
  assert.equal(textoListaEnderecos(pedidos,false), pago +
    '\n\nBruno\n(34) 3333-4444\nEndereço não informado' +
    '\n\nCarla\n(34) 98888-7777\nEndereço não informado')
  assert.equal(textoListaEnderecos([pedidos[1]]), '')
})

test('separação compacta move o emoji inteiro e substitui o total pelos pacotes', () => {
  const b = structuredClone(mockBarca)
  b.itens[0].nome = '🌷amensia'
  b.itens[1].nome = '🍫 gorila'
  b.itens[2].nome = '👩🏽‍🍳 Especial'
  b.itens[3].nome = '🧊califa'
  b.itens[0].unidade = b.itens[1].unidade = 'un'
  b.pedidos[0].nomeCliente = 'Guilherme M'
  b.pedidos[0].observacao = 'Casa'
  b.pedidos[0].itens = [
    { ...linha('leite',4), id:'a', divisaoSeparacao:[2,2] },
    linha('mussarela',5),
    linha('presunto',1),
    { ...linha('peru',350), id:'b', divisaoSeparacao:[150,200] },
  ]
  assert.equal(textoListaSeparacao(resumirRodada(b)),
    'Guilherme M\n🧊 2+2 un califa\n🌷 5 un amensia\n🍫 1 un gorila\n👩🏽‍🍳 150+200 g especial\nObs: Casa')
})
