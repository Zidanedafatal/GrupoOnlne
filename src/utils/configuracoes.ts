import type { ConfiguracoesSistema } from '../types/index.ts'

export const padrao: ConfiguracoesSistema = {
  linkGrupoPagos: '',
  modoLiberacaoGrupoPagos: 'ao_informar',
  textos: {
    marca: 'Barca', semBarca: 'Nenhuma barca aberta no momento',
    aguarde: 'Aguarde o organizador abrir a próxima lista.',
    fechada: 'Barca encerrada para novos pedidos.', produtos: 'Escolha seus produtos',
    promocao: 'A promoção depende da meta da lista. Confira o valor atualizado antes de pagar.',
    revisar: 'Revisar e anotar pedido', pagar: 'Ver dados do Pix para pagar agora',
  },
  templatesWhatsapp: {
    divulgacao: `*{titulo}*
{descricao}
{produtos}
Entrega: {entrega}
{prazo}
{convite}
{link}`,
    meta: `*{titulo}*
{meta}
Confira o total atualizado do seu pedido e envie o Pix, por favor.
{link}`,
    cobranca: `Olá, {nome}! Segue o resumo da {titulo}.
{pedido}
{itens}
{preco}
Entrega: {entrega}
*Total atualizado: {total}*
Chave Pix: {pix}
Titular: {titular}
Por favor, envie o comprovante após o pagamento. Obrigado!`,
    comprovanteCliente: `Olá! Sou {nome}. Segue o comprovante do Pix.
{pedido} · {total}
{observacao}`,
  },
  padroesOperacao: { descricao: '', entrega: '', copiar: true, abrir: false },
}

export function completar(c: Partial<ConfiguracoesSistema>): ConfiguracoesSistema {
  return {
    updatedAt: c.updatedAt,
    linkGrupoPagos: c.linkGrupoPagos ?? '',
    modoLiberacaoGrupoPagos: c.modoLiberacaoGrupoPagos ?? 'ao_informar',
    textos: { ...padrao.textos, ...c.textos },
    templatesWhatsapp: { ...padrao.templatesWhatsapp, ...c.templatesWhatsapp },
    padroesOperacao: { ...padrao.padroesOperacao, ...c.padroesOperacao },
  }
}
