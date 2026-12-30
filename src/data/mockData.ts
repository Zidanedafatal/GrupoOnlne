import { calcularValorPedido } from '../utils/barcaCalculations.ts'
import type { Barca, ItemBarca, Pedido, StatusPedido } from '../types'

const barcaId = 'frios-001'
const data = new Date()
const agora = data.toISOString()
data.setHours(18, 0, 0, 0)
if (data.getTime() <= Date.now()) data.setDate(data.getDate() + 1)

function produto(id: string, nome: string, quantidadeMeta: number, quantidadeDisponivel: number,
  precoNormal: number, precoComDesconto: number, gramas = true): ItemBarca {
  return {
    id, nome, barcaId, quantidadeMeta, quantidadeDisponivel, precoNormal, precoComDesconto,
    ativo: true, unidade: gramas ? 'g' : 'un', passoQuantidade: 1,
    quantidadeBasePreco: gramas ? 100 : 1,
  }
}

const itens = [
  produto('mussarela', 'Mussarela Fatiada', 3000, 5000, 4.2, 3.7),
  produto('presunto', 'Presunto Cozido Fatiado', 2000, 4000, 3.2, 2.8),
  produto('peru', 'Peito de Peru', 1500, 3000, 6.5, 5.9),
  produto('leite', 'Leite Integral 1L', 12, 24, 6.5, 5.9, false),
]

function pedido(id: string, nomeCliente: string, whatsappCliente: string,
  status: StatusPedido, quantidades: number[]): Pedido {
  return {
    id, barcaId, nomeCliente, whatsappCliente, status, createdAt: agora, updatedAt: agora,
    itens: itens.map((item, i) => ({
      id: id + '-' + item.id, pedidoId: id, itemBarcaId: item.id,
      quantidade: quantidades[i], quantidadeBasePreco: item.quantidadeBasePreco,
      precoUnitarioNormal: item.precoNormal, precoUnitarioComDesconto: item.precoComDesconto,
    })).filter(linha => linha.quantidade > 0),
  }
}

export const mockBarca: Barca = {
  id: barcaId, valorEntrega: 0, titulo: 'Frios do dia', status: 'ABERTA',
  descricao: 'Monte seu pedido de frios e leite. A cada meta atingida, o preço cai para todo o grupo.',
  encerramentoEm: data.toISOString(), createdAt: agora, updatedAt: agora,
  pix: { tipoChave: 'EMAIL', chavePix: 'pix@example.com', beneficiario: 'Maria Silva', whatsappOrganizador: '5511999998888' },
  itens,
  pedidos: [
    pedido('001', 'Ana Costa', '5511911112222', 'PAGO', [300, 200, 0, 2]),
    pedido('002', 'Bruno Lima', '5511933334444', 'AGUARDANDO_CONFIRMACAO', [200, 0, 300, 1]),
    pedido('003', 'Carla Mendes', '5511955556666', 'AGUARDANDO_PIX', [0, 300, 200, 0]),
  ],
}

for (const p of mockBarca.pedidos) {
  p.valorEntrega = mockBarca.valorEntrega
  p.valorPix = calcularValorPedido(p, mockBarca).totalComDesconto
}
