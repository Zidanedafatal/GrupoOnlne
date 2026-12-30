import { usePacotes } from './usePacotes'
import { Pacotes } from './Pacotes'
import { instrucaoSeparacao } from '../utils/barcaCalculations'
import { CampoEndereco } from './EntregaPedido'
import { CampoObservacao } from './Observacao'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Minus, Plus, X } from 'lucide-react'
import type { Barca, Pedido } from '../types'
import { criarPedidoAdmin, editarPedidoAdmin } from '../services/storageService'
import { dinheiro, telefone } from '../utils/cliente'
import { localizador } from '../utils/localizador'
import {
  calcularQuantidadesReservadas, calcularTotalComEntrega, fechamentoPedido, formatarQuantidade,
  mesmosItens, resumirCarrinho, saldoDisponivel,
} from '../utils/barcaCalculations'
import { Fechamento } from './Fechamento'

interface Props {
  pedido?: Pedido
  barca: Barca
  fechar: () => void
  atualizar: () => void
}

export function EditarPedidoAdmin({ pedido, barca, fechar, atualizar }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [fone, definirFone] = useState(telefone(pedido?.whatsappCliente ?? ''))
  const [frete, definirFrete] = useState((pedido ? pedido.valorEntrega ?? 0 : barca.valorEntrega).toFixed(2).replace('.', ','))
  const [erro, avisar] = useState('')
  const [salvando, bloquear] = useState(false)
  const [revisoes, reiniciar] = useState<Record<string,number>>({})
  const pacotes = usePacotes(pedido)
  const [valores, definir] = useState<Record<string, string>>(() =>
    Object.fromEntries((pedido?.itens ?? []).map(l => [l.itemBarcaId, String(l.quantidade)])))
  useEffect(() => {
    const modal = dialog.current!
    modal.showModal()
    return () => modal.close()
  }, [])

  const reservas = calcularQuantidadesReservadas(barca)
  const produtos = barca.itens.filter(i => i.ativo || pedido?.itens.some(l => l.itemBarcaId === i.id))
  const linhas = produtos.map(item => {
    const anterior = pedido?.itens.find(l => l.itemBarcaId === item.id)?.quantidade ?? 0
    const limite = item.ativo ? Number((saldoDisponivel(item, reservas[item.id]) + anterior).toFixed(6)) : anterior
    const texto = valores[item.id] ?? '0'
    const quantidade = Number(texto.replace(',', '.'))
    const passos = quantidade / item.passoQuantidade
    const invalida = !/^\d+([.,]\d{1,3})?$/.test(texto) || quantidade > limite ||
      Math.abs(passos - Math.round(passos)) > 1e-8
    return { item, limite, quantidade, texto, invalida }
  })
  const itens = linhas.filter(l => l.quantidade > 0).map(l => ({
    itemBarcaId: l.item.id, quantidade: l.quantidade, divisaoSeparacao: pacotes.divisoes[l.item.id],
  }))
  const mudou = !pedido || !mesmosItens(pedido, itens)
  const inativo = mudou && linhas.some(l => !l.item.ativo && l.quantidade > 0)
  const original = pedido ? fechamentoPedido(pedido, barca) : { subtotal: 0, total: 0 }
  const entrega = Number(frete.replace(',', '.'))
  const valido = /^\d{1,10}([.,]\d{1,2})?$/.test(frete) && !linhas.some(l => l.invalida) && !inativo && itens.length > 0
  const subtotal = mudou ? resumirCarrinho(barca, Object.fromEntries(itens.map(i => [i.itemBarcaId, i.quantidade])), pedido).valorComDesconto : original.subtotal
  const total = valido ? calcularTotalComEntrega(subtotal, entrega) : 0
  const diferenca = Math.round((total - original.total) * 100) / 100

  async function salvar(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (!valido || salvando) return
    const dados = new FormData(e.currentTarget)
    const nomeCliente = String(dados.get('nome')).trim()
    const observacao = String(dados.get('observacao') ?? '').trim()
    const numero = fone.replace(/\D/g, '')
    if (!nomeCliente || !/^[1-9]\d{9,10}$/.test(numero)) return avisar('Confira nome e WhatsApp com DDD.')
    if (pedido && pedido.status !== 'AGUARDANDO_PIX' && !confirm(
      'Manter o status e alterar o pedido de ' + dinheiro(original.total) + ' para ' + dinheiro(total) +
      '? Confira o Pix e acerte eventuais diferenças manualmente.')) return
    bloquear(true)
    try {
      const entrada = { endereco: String(dados.get('endereco') ?? '').trim(), nomeCliente, whatsappCliente: '55' + numero, observacao, valorEntrega: entrega, itens }
      if (pedido) await editarPedidoAdmin(pedido.id, { ...entrada, updatedAt: pedido.updatedAt })
      else await criarPedidoAdmin({ ...entrada, barcaId: barca.id,
        statusInicial: dados.get('status') === 'PAGO' ? 'PAGO' : 'AGUARDANDO_PIX' })
      fechar()
      atualizar()
    } catch (ex) {
      avisar(ex instanceof Error ? ex.message : 'Não foi possível salvar.')
    } finally {
      bloquear(false)
    }
  }

  return <dialog ref={dialog} aria-labelledby="editar-titulo"
    onCancel={e => { e.preventDefault(); if (!salvando) fechar() }}>
    <div className="linha mb-4">
      <h2 id="editar-titulo">{pedido ? localizador(pedido) : 'Novo pedido manual'}</h2>
      <button aria-label="Fechar edição" disabled={salvando} onClick={fechar}><X/></button>
    </div>
    <form className="grid gap-4" onSubmit={salvar}>
      <label>Nome do cliente<input name="nome" required maxLength={150} defaultValue={pedido?.nomeCliente}/></label>
      <label>WhatsApp<input type="tel" value={fone} onChange={e => definirFone(telefone(e.target.value))} required/></label>
      <CampoEndereco valor={pedido?.endereco}/>
      <CampoObservacao valor={pedido?.observacao}/>
      {!pedido && <label>Status inicial<select className="mt-2 w-full p-3" name="status">
        <option value="AGUARDANDO_PIX">Anotado</option>{barca.pagamentosLiberados !== false && <option value="PAGO">Já pago</option>}
      </select></label>}
      <label>Entrega deste pedido (R$)<input inputMode="decimal" required value={frete}
        onChange={e => definirFrete(e.target.value)}/></label>
      <div>
        <h3>Produtos</h3>
        {pedido && <small>Use zero para remover. Ao mudar itens, aplicam-se os preços atuais e a separação deste pedido será reiniciada.</small>}
        {linhas.map(({item, limite, quantidade, texto, invalida}) => {
          const partes = pacotes.divisoes[item.id]
          const alterar = (v: string, nova?: number[]) => {
            if (!nova) reiniciar(r => ({ ...r, [item.id]: (r[item.id] ?? 0) + 1 }))
            pacotes.atualizar(item.id, nova)
            definir(atual => ({ ...atual, [item.id]: v }))
          }
          const passo = item.passoQuantidade
          const seguinte = Number((quantidade + passo).toFixed(6))
          return <div key={item.id} className="border-b border-gray-200 py-3">
            <b>{item.nome}</b>
            <div className="linha flex-wrap mt-2">
              <small>{item.ativo ? 'Até ' + formatarQuantidade(limite, item.unidade) : 'Desativado'}</small>
              <div className="flex items-center gap-2">
                <button type="button" aria-label={'Diminuir ' + item.nome} disabled={!quantidade}
                  onClick={() => alterar(String(Math.max(0, Number((quantidade - passo).toFixed(6)))))}><Minus size={16}/></button>
                <input className="!w-20 !mt-0 text-center !p-2" aria-label={item.nome + ' em ' + item.unidade}
                  inputMode="decimal" value={texto} onChange={e => alterar(e.target.value)} onFocus={e => e.target.select()}/>
                <span>{item.unidade}</span>
                <button type="button" aria-label={'Adicionar ' + item.nome} disabled={!item.ativo || seguinte > limite}
                  onClick={() => alterar(String(seguinte))}><Plus size={16}/></button>
              </div>
            </div>
            {item.ativo && item.unidade === 'g' && passo === 1 &&
              <div className="flex items-center gap-2 mt-2">
                <small>A partir de 1 g</small>
                {[100,500].map(n => <button key={n} type="button" className="verde text-sm"
                  disabled={invalida || quantidade + n > limite}
                  onClick={() => alterar(String(quantidade + n))}>+{n}g</button>)}
              </div>}
            {pacotes.limpa === item.id && <small>Divisão removida.</small>}
            {partes && <small>{quantidade} {item.unidade}{instrucaoSeparacao({divisaoSeparacao: partes})}</small>}
            {!invalida && quantidade > 0 && <Pacotes key={revisoes[item.id]} item={item}
              quantidade={quantidade} limite={limite} partes={partes} alterar={(q,p) => alterar(String(q),p)}/>}
            {invalida && <small className="text-red-800">Confira o limite e use múltiplos de {formatarQuantidade(passo,item.unidade)}.</small>}
          </div>
        })}
      </div>
      {valido ? <>
        <Fechamento admin subtotal={subtotal} entrega={entrega} total={total} titulo="Novo total"/>
        {pedido && <small>Antes {dinheiro(original.total)} · Diferença {diferenca > 0 ? '+' : ''}{dinheiro(diferenca)}</small>}
      </> : <p role="alert">{inativo ? 'Retire os produtos desativados para alterar itens.' : 'Confira a entrega e informe ao menos um item válido.'}</p>}
      {pedido && pedido.status !== 'AGUARDANDO_PIX' && <p className="box text-sm">O status do Pix será mantido. Qualquer diferença precisa de acerto manual.</p>}
      {erro && <p role="alert">{erro}</p>}
      <button className="acao" disabled={!valido || salvando}>{pedido ? 'Salvar alterações' : 'Criar pedido'}</button>
      <button type="button" disabled={salvando} onClick={fechar}>Descartar</button>
    </form>
  </dialog>
}
