export type StatusBarca = 'ABERTA' | 'FECHADA' | 'ENCERRADA'

export type StatusPedido =
  | 'CANCELADO'
  | 'PAGO'
  | 'AGUARDANDO_CONFIRMACAO'
  | 'AGUARDANDO_PIX'

export type UnidadeMedida = 'g' | 'kg' | 'ml' | 'l' | 'un' | 'pct' | 'cx'

export type TipoChavePix =
  | 'CPF'
  | 'CNPJ'
  | 'EMAIL'
  | 'TELEFONE'
  | 'ALEATORIA'

export interface ConfiguracaoPix {
  tipoChave: TipoChavePix
  chavePix: string
  beneficiario: string
  whatsappOrganizador: string
  qrCodeUrl?: string
}

export interface ItemBarca {
  sobEncomenda?: boolean
  id: string
  barcaId: string
  nome: string
  unidade: UnidadeMedida
  passoQuantidade: number
  quantidadeBasePreco: number
  quantidadeDisponivel: number
  quantidadeMeta: number
  precoNormal: number
  precoPromocional?: number
  promocaoAtiva?: boolean
  precoComDesconto: number
  ativo: boolean
}

export interface ItemPedido {
  id: string
  pedidoId: string
  itemBarcaId: string
  divisaoSeparacao?: number[]
  quantidade: number
  quantidadeBasePreco: number
  precoReferencia?: number
  precoUnitarioNormal: number
  precoUnitarioComDesconto: number
}

export interface NovoPedido {
  clienteEsperado?: string
  perfil?: { nome: string, whatsapp: string }
  endereco?: string
  observacao?: string
  barcaId: string
  nomeCliente: string
  whatsappCliente: string
  itens: Pick<ItemPedido, 'itemBarcaId' | 'quantidade' | 'divisaoSeparacao'>[]
}

export interface NovoPedidoAdmin extends NovoPedido {
  valorEntrega?: number
  statusInicial?: 'AGUARDANDO_PIX' | 'PAGO'
}

export interface EdicaoPedido {
  clienteEsperado?: string
  perfil?: NovoPedido['perfil']
  endereco?: string
  observacao?: string
  nomeCliente?: string
  whatsappCliente?: string
  itens: NovoPedido['itens']
}

export interface EdicaoPedidoAdmin extends EdicaoPedido {
  valorEntrega?: number
  updatedAt?: string
}

export interface Pedido {
  clienteId?: string
  statusPagamento?: import('../utils/pendencias.ts').StatusPagamento
  valorOriginal?: number
  valorFinal?: number
  valorRedefinido?: boolean
  estoqueBaixado?: boolean
  mercadoriaEntregue?: boolean
  pagoEm?: string
  pagoConfirmadoPor?: string
  endereco?: string
  observacao?: string
  dataPedido?: string
  numeroPedido?: number
  numeroPedidoDia?: number
  codigoPedido?: string
  id: string
  barcaId: string
  nomeCliente: string
  whatsappCliente: string
  status: StatusPedido
  itens: ItemPedido[]
  valorEntrega?: number
  valorPix?: number
  comprovanteUrl?: string
  createdAt: string
  updatedAt: string
}

export interface Checklist {
  compras: Record<string, number>
  embalados: string[]
}

export type AcaoChecklist =
  | { tipo: 'compra'; id: string; quantidade: number; marcado: boolean; incluir: boolean | 'todos' }
  | { tipo: 'embalar'; id: string; marcado: boolean; incluir: boolean | 'todos' }
  | { tipo: 'limpar' }

export type ModoCopiaEstoque = 'SALDO_PAGOS' | 'SALDO_LISTA' | 'ESTOQUE_CHEIO'

export interface ItemReuso {
  itemOrigemId: string
  incluir: boolean
  quantidadeDisponivel?: number
}

export interface NovaBarcaInput {
  tipo?: 'normal' | 'meta'
  metaTotal?: number
  titulo: string
  descricao: string
  status?: Exclude<StatusBarca, 'ENCERRADA'>
  encerramentoEm?: string
  valorEntrega: number
  pix: ConfiguracaoPix
  copiarItensDeBarcaId?: string
  modoCopiaEstoque?: ModoCopiaEstoque
  itensReuso?: ItemReuso[]
  produtosEstoque?: string[]
}

export interface ResumoBarcaEncerrada extends Pick<Barca, 'id' | 'titulo' | 'descricao' | 'createdAt' | 'valorEntrega' | 'pix'> {
  encerradaEm: string
  totalPedidos: number
  totalPagos: number
  totalAnotados: number
  totalAguardando: number
  valorTotalPago: number
  valorTotalLista: number
  totalProdutos: number
}

export type ResumoAtiva = Pick<Barca, 'id'|'titulo'|'status'|'tipo'|'metaTotal'|'totalReservado'|'encerramentoEm'|'pagamentosLiberados'>

export interface CustoPedido {
  pedidoId: string
  itemBarcaId: string
  produtoId?: string
  precoCusto?: number
  quantidadeBasePreco?: number
  estimado: boolean
}

export interface Barca {
  custosPedido?: CustoPedido[]
  tipo?: 'normal' | 'meta'
  metaTotal?: number
  totalReservado?: number
  pagamentosLiberados?: boolean
  whatsappOrganizador?: string
  barcasAbertas?: ResumoAtiva[]
  barcasFechadas?: ResumoAtiva[]
  linkGrupoPagos?: string
  encerradaEm?: string
  valorEntrega: number
  pedidoTokenId?: string
  reservas?: Record<string, QuantidadesReservadas>
  totalPagos?: number
  checklist?: Checklist
  id: string
  titulo: string
  descricao: string
  encerramentoEm?: string
  status: StatusBarca
  pix: ConfiguracaoPix
  itens: ItemBarca[]
  pedidos: Pedido[]
  createdAt: string
  updatedAt: string
}

export interface QuantidadesReservadas {
  quantidadeNaLista: number
  quantidadeAnotada?: number
  quantidadePago?: number
  quantidadeAguardandoConfirmacao?: number
}

export interface ResultadoMetaProduto {
  quantidadeNaLista: number
  quantidadeMeta: number
  percentualProgresso: number
  atingiuMeta: boolean
}

export interface ResultadoValorPedido {
  valorEntrega: number
  totalNormal: number
  totalComDesconto: number
  valorNormal: number
  valorComDesconto: number
  economia: number
}

export interface ItemConsolidadoCompras {
  itemBarcaId: string
  nome: string
  unidade: UnidadeMedida
  quantidade: number
  precoUnitario: number
  valorTotal: number
  atingiuMeta: boolean
}

export interface ConfiguracoesSistema {
  linkGrupoPagos: string
  modoLiberacaoGrupoPagos: 'ao_informar' | 'ao_confirmar'
  updatedAt?: string
  textos: Record<'marca' | 'semBarca' | 'aguarde' | 'fechada' | 'produtos' | 'promocao' | 'revisar' | 'pagar', string>
  templatesWhatsapp: Record<'divulgacao' | 'meta' | 'cobranca' | 'comprovanteCliente', string>
  padroesOperacao: { descricao: string, entrega: string, copiar: boolean, abrir: boolean }
}

export type TextosPublicos = ConfiguracoesSistema['textos'] & { comprovanteCliente?: string }
