import { telefone } from './cliente.ts'
import type { Pedido } from '../types'

export function filtrarEntregas<T extends Pedido>(pedidos: T[], somentePagos: boolean) {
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

type PedidoEtiqueta = Pedido & { soc?: string | number, nf?: string | number, bairro?: string, cep?: string }

function numeroAleatorio() {
  return String(Math.floor(100000 + Math.random() * 900000))
}

function destinoEtiqueta(p: PedidoEtiqueta) {
  const texto = p.endereco ?? ''
  const cep = p.cep?.trim() || texto.match(/\b\d{5}-?\d{3}\b/)?.[0] || ''
  const partes = texto.replace(/\b(?:CEP\s*:?\s*)?\d{5}-?\d{3}\b/i, '')
    .split(/[,;\n]/).map(s => s.trim()).filter(Boolean)
  let indice = partes.findIndex(s => /^bairro\s*:?\s+/i.test(s))
  // Ordem sugerida pelo formulário: rua, número, bairro, cidade.
  if (indice < 0 && !p.bairro?.trim() && partes.length >= 3 && /^\d+[a-z]?$/i.test(partes[1])
    && !/^[A-Z]{2}$/.test(partes[3]) && !/^(apto?|bloco|casa|cep)\b/i.test(partes[2])) indice = 2
  const bairro = p.bairro?.trim() || partes[indice]?.replace(/^bairro\s*:?\s+/i, '') || ''
  if (indice >= 0 && !p.bairro?.trim()) partes.splice(indice, 1)
  const rua = /^\d+[a-z]?$/i.test(partes[1]) ? 2 : 1
  const endereco = [partes.slice(0, rua).join(', '), partes.slice(rua).join(', ')].filter(Boolean).join('\n')
  return { endereco, bairro, cep }
}

export function montarEtiquetas(pedidos: PedidoEtiqueta[], somentePagos: boolean) {
  return filtrarEntregas(pedidos, somentePagos).map(p => ({
    codigo: 'BR' + numeroAleatorio(),
    nome: p.nomeCliente,
    ...destinoEtiqueta(p),
    soc: String(p.soc ?? '').trim() || numeroAleatorio(),
    nf: String(p.nf ?? '').trim() || Math.floor(10000 + Math.random() * 90000).toLocaleString('pt-BR'),
    pedido: String(p.numeroPedidoDia ?? p.numeroPedido ?? (p.codigoPedido?.trim() || numeroAleatorio())),
  }))
}

export async function gerarPdf(etiquetas: ReturnType<typeof montarEtiquetas>, fundo: Uint8Array) {
  const { jsPDF } = await import('jspdf')
  const formato: [number, number] = [100, 150]
  const pdf = new jsPDF({ unit: 'mm', format: formato, orientation: 'portrait', compress: true })
  // Enquadrar o desenho completo com pelo menos 4 mm livres em cada borda.
  // A matriz do PDF recebe os deslocamentos em pontos, não em milímetros.
  const [largura, altura] = formato
  const escala = Math.min((largura - 8) / largura, (altura - 8) / altura)
  const deslocamento = (1 - escala) * pdf.internal.scaleFactor / 2
  const enquadramento = pdf.Matrix(escala, 0, 0, escala, largura * deslocamento, altura * deslocamento)
  // Coordenadas e linhas de base no PNG de 1365 × 2048, impresso em 100 × 150 mm.
  const mm = (px: number) => px * 100 / 1365
  function cobrir(x: number, y: number, largura: number, altura: number) {
    pdf.rect(mm(x), mm(y), mm(largura), mm(altura), 'F')
  }

  function campo(texto: string, x: number, base: number, largura: number, tamanho: number, maxLinhas = 1) {
    if (!texto.trim()) return
    for (let fonte = tamanho; fonte >= 20; fonte--) {
      pdf.setFontSize(mm(fonte) * 72 / 25.4)
      const linhas: string[] = pdf.splitTextToSize(texto, mm(largura))
      const passo = fonte * 1.02
      if (linhas.length > maxLinhas || (linhas.length === 3 && fonte > 34) ||
        linhas.some(l => pdf.getTextWidth(l) > mm(largura))) continue
      // Uma terceira linha de endereço ocupa o espaço livre acima da primeira.
      const inicio = linhas.length === 3 ? base - passo : base
      pdf.text(linhas, mm(x), mm(inicio), { lineHeightFactor: 1.02 })
      return
    }
    throw new Error('Texto muito longo para a etiqueta. Revise o pedido antes de imprimir.')
  }

  for (const [i, e] of etiquetas.entries()) {
    if (i) pdf.addPage(formato, 'portrait')
    pdf.saveGraphicsState()
    pdf.setCurrentTransformationMatrix(enquadramento)
    pdf.addImage(fundo, 'PNG', 0, 0, 100, 150, 'modelo')
    // Manter os rótulos originais e apagar os exemplos mesmo nos campos vazios.
    pdf.setFillColor(255, 255, 255)
    cobrir(314, 76, 1028, 184)
    cobrir(452, 268, 880, 62)
    cobrir(418, 340, 500, 58)
    cobrir(467, 412, 480, 58)
    cobrir(311, 1046, 1015, 90)
    cobrir(410, 1515, 650, 70)
    cobrir(30, 1900, 880, 72)
    pdf.setFillColor(0, 0, 0)
    cobrir(210, 887, 1040, 110)

    pdf.setFont('helvetica', 'bold')
    pdf.setTextColor(255, 255, 255)
    campo('SOC-' + e.soc.replace(/^SOC-?/i, ''), 239, 969, 1060, 80)
    pdf.setTextColor(0, 0, 0)
    campo(e.nome, 321, 112, 1000, 42)
    pdf.setFont('helvetica', 'normal')
    campo(e.endereco, 321, 194, 1000, 38, 3)
    campo(e.bairro, 460, 309, 860, 38)
    campo(e.cep.replace(/^(\d{5})(\d{3})$/, '$1-$2'), 425, 380, 485, 38)
    campo(e.pedido, 474, 457, 470, 38)
    campo(e.codigo, 437, 1566, 880, 54)
    campo('NF: ' + e.nf + ' / Série 1', 35, 1947, 855, 36)
    pdf.restoreGraphicsState()
  }
  return pdf
}
