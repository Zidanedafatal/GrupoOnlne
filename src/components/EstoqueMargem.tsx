import { useEffect, useState } from 'react'
import { estoque, salvarProduto } from '../services/entradas'
import { MedidasEstoque, type CamposMedida } from './MedidasEstoque'
import { lerDecimal, quantidadeDecimal, type ProdutoEstoque } from '../utils/entradas'
import { Pendentes } from './Entradas'
import { calcularMargens } from '../utils/estoqueMargem'
import { dinheiro } from '../utils/cliente'
import { formatarQuantidade } from '../utils/barcaCalculations'

type Campos = CamposMedida & { nome: string, estoqueAtual: string, precoNormal: string, precoCusto: string, precoPromocional: string, promocaoAtiva: boolean, disponivelBarca: boolean }

function inicial(i: ProdutoEstoque): Campos {
  return {
    nome: i.nome, unidade: i.unidade, passoQuantidade: String(i.passoQuantidade),
    quantidadeBasePreco: String(i.quantidadeBasePreco), estoqueAtual: String(i.estoqueAtual).replace('.', ','), precoNormal: String(i.precoNormal),
    precoCusto: String(i.precoCusto ?? 0), precoPromocional: String(i.precoPromocional ?? ''),
    promocaoAtiva: !!i.promocaoAtiva, disponivelBarca: i.disponivelBarca,
  }
}

const vazio: Campos = {
  nome: '', unidade: 'un', passoQuantidade: '1', quantidadeBasePreco: '1', estoqueAtual: '', precoNormal: '', precoCusto: '', precoPromocional: '', promocaoAtiva: false, disponivelBarca: false }

export function EstoqueMargem({ revisao }: { revisao: string }) {
  const [produtos, definir] = useState<ProdutoEstoque[]>()
  const [versao, alterarVersao] = useState(0)
  const [novo, cadastrar] = useState(false)
  const [edicoes, editar] = useState<Record<string, Campos & { versao?: string }>>({})
  const [mensagem, avisar] = useState('')
  const [salvando, bloquear] = useState(false)
  const atualizar = () => alterarVersao(v => v + 1)
  useEffect(() => {
    let ativo = true
    estoque().then(d => { if (ativo) definir(d) }).catch(e => { if (ativo) avisar(e.message) })
    return () => { ativo = false }
  }, [versao, revisao])

  if (!produtos) return <p role="status">{mensagem || 'Carregando estoque…'}
    {mensagem && <button onClick={atualizar}>Tentar novamente</button>}
  </p>
  const linhas = produtos.map(i => ({ i, f: edicoes[i.id] ?? inicial(i) }))
  const disponiveis = linhas
    .map(({ i, f }) => ({ id: i.id, nome: f.nome.trim() || i.nome, saldo: lerDecimal(f.estoqueAtual) ?? 0, unidade: f.unidade }))
    .filter(item => item.saldo > 0)
    .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR', { sensitivity: 'base' }))
  let investimento = 0, receita = 0
  for (const { f } of linhas) {
    const saldo = lerDecimal(f.estoqueAtual) ?? 0
    const base = lerDecimal(f.quantidadeBasePreco)
    const qtd = base ? saldo / base : 0
    investimento += qtd * Number(f.precoCusto)
    receita += qtd * Number((f.promocaoAtiva && Number(f.precoPromocional) > 0) ? f.precoPromocional : f.precoNormal)
  }

  async function salvar(id: string, f: Campos, i?: ProdutoEstoque) {
    bloquear(true)
    avisar('')
    try {
      const titulo = f.nome.trim()
      if (!titulo) throw new Error('Informe o nome da mercadoria.')
      if (i && edicoes[id] && edicoes[id].versao !== i.versao) {
        throw new Error('O produto mudou. Descarte a edição para ver os valores atuais.')
      }
      await salvarProduto({ nome: titulo, unidade: f.unidade, passoQuantidade: quantidadeDecimal(f.passoQuantidade),
        quantidadeBasePreco: quantidadeDecimal(f.quantidadeBasePreco), estoqueAtual: quantidadeDecimal(f.estoqueAtual, true), precoNormal: Number(f.precoNormal),
        precoCusto: Number(f.precoCusto), precoPromocional: Number(f.precoPromocional) || undefined,
        promocaoAtiva: f.promocaoAtiva, disponivelBarca: f.disponivelBarca }, i)
      descartar(id)
      avisar(titulo + ' salvo.')
      atualizar()
    } catch (e) {
      avisar(e instanceof Error ? e.message : 'Erro ao salvar.')
    } finally {
      bloquear(false)
    }
  }

  function descartar(id: string) {
    editar(prev => {
      const copia = { ...prev }
      delete copia[id]
      return copia
    })
    if (id === 'novo') {
      cadastrar(false)
    }
  }

  return <section className="grid gap-4">
    <h2>Estoque &amp; Margem</h2>
    <div className="grid grid-cols-2 md:grid-cols-3 gap-2">
      {Object.entries({ 'Custo total': dinheiro(investimento),
        'Faturamento potencial': dinheiro(receita), 'Lucro estimado': dinheiro(receita - investimento) })
        .map(([nome, valor]) => <div key={nome} className="indicador min-w-0 wrap-anywhere text-sm last:col-span-2 md:last:col-span-1">{nome}<strong>{valor}</strong></div>)}
    </div>
    <section className="indicador min-w-0" aria-labelledby="itens-estoque">
      <h3 id="itens-estoque">Itens em estoque</h3>
      {disponiveis.length ? <ul className="grid max-h-32 gap-x-5 gap-y-1 overflow-y-auto text-sm md:grid-cols-2">
        {disponiveis.map(item => <li key={item.id} className="min-w-0 wrap-anywhere">
          {item.nome} — <span className="verde font-semibold tabular-nums">{item.saldo.toLocaleString('pt-BR')} {item.unidade}</span>
        </li>)}
      </ul> : <small>Nenhum item com saldo disponível.</small>}
    </section>
    <small>Saldo na unidade indicada. Custo e preços pela base de cada produto. Estimativa pelo preço normal ou oferta ativa, antes da meta coletiva. Inclui edições em andamento.</small>
    {mensagem && <p role="status" className="aviso bg-white">{mensagem}</p>}
    <Pendentes produtos={produtos} atualizar={atualizar} emEdicao={edicoes}/>
    {!novo && <button className="acao" onClick={() => cadastrar(true)}>Cadastrar produto</button>}
    {novo && formulario('novo', edicoes.novo ?? vazio)}
    {!linhas.length && !novo && <p>Nenhum produto cadastrado neste ambiente.</p>}
    {linhas.map(({ i, f }) => formulario(i.id, f, i))}
  </section>

  function formulario(id: string, f: Campos, i?: ProdutoEstoque) {
    const m = calcularMargens(f.precoCusto, f.precoNormal, f.precoPromocional)
    function alterar(campos: Partial<Campos>) {
      editar(prev => ({ ...prev, [id]: { ...f, ...campos, versao: prev[id]?.versao ?? i?.versao } }))
      avisar('')
    }
    function campo(k: 'estoqueAtual' | 'precoCusto' | 'precoNormal' | 'precoPromocional', nome: string) {
      if (k === 'estoqueAtual') return <label className="min-w-0 text-sm">Estoque atual ({f.unidade})
        <input required inputMode="decimal" placeholder="Ex.: 23,8" value={f.estoqueAtual}
          onChange={e => alterar({ estoqueAtual: e.target.value })}/>
      </label>
      const promo = k === 'precoPromocional'
      return <label className="min-w-0 text-sm">{nome}
        <input type="number" inputMode="decimal" min={promo ? 0.01 : 0}
          step="0.01" max={promo ? f.precoNormal : 99999999.99}
          required={!promo || f.promocaoAtiva} value={f[k]} onChange={e => alterar({ [k]: e.target.value })}/>
      </label>
    }
    return <form key={id} className="indicador" onSubmit={e => { e.preventDefault(); void salvar(id, f, i) }}>
      {i && <h3>{i.nome} · {formatarQuantidade(i.quantidadeBasePreco, i.unidade)}</h3>}
      <details open={i ? undefined : true}>
        <summary className="cursor-pointer font-semibold verde">{i ? 'Editar produto' : 'Novo produto'}</summary>
        <div className="grid gap-3 my-3">
          <label>Nome do produto<input required maxLength={160} value={f.nome} onChange={e => alterar({ nome: e.target.value })}/></label>
          <MedidasEstoque valor={f} alterar={alterar}/>
          {i && i.unidade !== f.unidade && <small>Confira o saldo, a base e o passo. A troca de unidade mantém os números informados.</small>}
        </div>
      </details>
      <fieldset disabled={salvando} className="grid grid-cols-2 md:grid-cols-4 gap-3 min-w-0">
        {campo('estoqueAtual', 'Estoque atual')}
        {campo('precoCusto', 'Custo (R$)')}
        {campo('precoNormal', 'Normal (R$)')}
        {campo('precoPromocional', 'Promo (R$)')}
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="!w-5 !mt-0" checked={f.promocaoAtiva}
            onChange={e => alterar({ promocaoAtiva: e.target.checked })}/> Ativar promo
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="!w-5 !mt-0 shrink-0" checked={f.disponivelBarca}
            onChange={e => alterar({ disponivelBarca: e.target.checked })}/> Disponível para barca
        </label>
      </fieldset>
      {Object.entries(m).map(([nome, v]) => v && <p key={nome} className={'text-sm ' + (v.lucroBruto < 0 ? 'perigo' : 'verde')}>
        <b>{nome === 'normal' ? 'Normal' : 'Promo'}</b> · Lucro {dinheiro(v.lucroBruto)} · Margem {v.margemPercentual.toFixed(2).replace('.', ',')}%
      </p>)}
      <button disabled={salvando} className="acao">{i ? 'Salvar produto' : 'Salvar novo produto'}</button>
      {(!i || edicoes[id]) && <button type="button" onClick={() => descartar(id)}>Descartar edição</button>}
    </form>
  }
}
