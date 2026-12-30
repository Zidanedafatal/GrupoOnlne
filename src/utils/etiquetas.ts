import { telefone } from './cliente.ts'
import type { Pedido } from '../types'

export function filtrarEntregas(pedidos: Pedido[], somentePagos: boolean) {
  return pedidos.filter(p => somentePagos ? p.status === 'PAGO' : p.status !== 'CANCELADO')
}

export function textoListaEnderecos(pedidos: Pedido[], somentePagos = false) {
  const linha = (texto: string) => texto.trim().replace(/\s+/g, ' ')
  return filtrarEntregas(pedidos, somentePagos).map(p => [
    linha(p.nomeCliente),
    telefone(p.whatsappCliente),
    linha(p.endereco ?? '') || 'Endereço não informado',
  ].join('\n')).join('\n\n')
}

export async function gerarPdfRotas(pedidos: Pedido[], somentePagos: boolean) {
  const [{ jsPDF }, { autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')])
  const pdf = new jsPDF()
  const body = filtrarEntregas(pedidos, somentePagos).map((p, i) => {
    const endereco = p.endereco?.trim().replace(/\s+/g, ' ')
    const destino = !endereco ? 'Endereço não informado'
      : /uberl[âa]ndia/i.test(endereco.normalize('NFC')) ? endereco : endereco + ', Uberlândia - MG'
    const notas = [p.nomeCliente.trim(), telefone(p.whatsappCliente), p.observacao?.trim()]
    return [String(i + 1), destino, notas.filter(Boolean).join('\n')]
  })
  autoTable(pdf, {
    head: [['#', 'Endereço (Address)', 'Observações / Cliente (Notes)']],
    body,
    theme: 'grid',
    styles: { textColor: 0, lineColor: 80, lineWidth: 0.2, cellPadding: 2, fontSize: 11 },
    headStyles: { fillColor: 255, textColor: 0 },
    columnStyles: { 0: { cellWidth: 14 }, 1: { cellWidth: 94 } },
    rowPageBreak: 'avoid',
  })
  return pdf
}

export function montarEtiquetas(pedidos: Pedido[], somentePagos: boolean) {
  return filtrarEntregas(pedidos, somentePagos).map(p => ({
    codigo: 'BR' + Array.from(crypto.getRandomValues(new Uint8Array(14)), n => n % 10).join(''),
    nome: p.nomeCliente,
    telefone: p.whatsappCliente,
    endereco: p.endereco ?? '',
    pedido: p.codigoPedido ?? String(p.numeroPedidoDia ?? p.numeroPedido ?? ''),
  }))
}

export async function gerarPdf(etiquetas: ReturnType<typeof montarEtiquetas>, fundo: Uint8Array) {
  const { jsPDF } = await import('jspdf')
  const pdf = new jsPDF({ unit: 'mm', format: [100, 150], compress: true })
  // Coordenadas no modelo de 640 × 960 px.
  const mm = (px: number) => px / 6.4
  const pt = (px: number) => mm(px) * 72 / 25.4
  function caixa(texto: string, x: number, y: number, largura: number, altura: number, tamanho: number) {
    if (!texto) return
    const limpo = texto.replace(/\s+/g, ' ').trim()
    for (let fonte = tamanho; fonte >= 9; fonte--) {
      pdf.setFontSize(pt(fonte))
      const linhas: string[] = pdf.splitTextToSize(limpo, mm(largura))
      if (linhas.length * fonte * 1.15 > altura || linhas.some(l => pdf.getTextWidth(l) > mm(largura))) continue
      pdf.text(linhas, mm(x), mm(y + fonte))
      return
    }
    throw new Error('Texto muito longo para a etiqueta. Revise o pedido antes de imprimir.')
  }

  for (const [i, e] of etiquetas.entries()) {
    if (i) pdf.addPage([100, 150])
    pdf.addImage(fundo, 'JPEG', 0, 0, 100, 150, 'modelo')
    pdf.setFillColor(255,255,255)
    pdf.rect(mm(220),mm(236),mm(395),mm(58),'F')
    // Remover cidade e CEP pré-impressos. Usar o espaço para o endereço completo.
    pdf.rect(mm(19),mm(525),mm(600),mm(89),'F')
    pdf.setFont('helvetica','bold')
    caixa(e.codigo,230,236,375,55,35)
    caixa(e.nome,90,359,520,42,25)
    pdf.setFont('helvetica','normal')
    caixa(e.telefone,90,402,520,30,22)
    caixa(e.endereco,90,476,520,134,23)
    caixa(e.pedido,462,875,152,31,21)
  }
  return pdf
}
