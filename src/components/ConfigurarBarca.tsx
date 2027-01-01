import { Encomenda } from './Barcas'
import { Pencil, ChevronDown, GripVertical, ArrowUp, ArrowDown } from 'lucide-react'
import { useContext, useEffect, type PointerEvent } from 'react'
import { produtosDisponiveisBarca } from '../services/entradas'
import { normalizarNome, quantidadeDecimal, type ProdutoDisponivel } from '../utils/entradas'
import { dinheiro } from '../utils/cliente'
import { Sistema } from './Sistema'
import { useState, type FormEvent } from 'react'
import type { ModoCopiaEstoque, NovaBarcaInput, ResumoBarcaEncerrada, Barca, ItemBarca, QuantidadesReservadas, TipoChavePix, UnidadeMedida } from '../types'
import { isSupabaseConfigured } from '../services/supabaseClient'
import { reordenarItensBarca, adicionarProdutoBarca, lerBarcaEncerrada, criarNovaBarca, resetDadosTeste, saveBarca } from '../services/storageService'
import { conferirEstoque, calcularQuantidadesReservadas, formatarQuantidade, saldoDisponivel, cobrancaProduto, estoqueTotal } from '../utils/barcaCalculations'

type Salvar = (dados: Barca) => Promise<void>

function dataLocal(iso?: string) {
  if (!iso) return ''
  const d = new Date(iso)
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}

export function ConfigurarBarca({ barca, atualizar, ceo, revisao }: { revisao: number, ceo: boolean, barca: Barca, atualizar: (b: Barca) => void }) {
  const [mensagem, informar] = useState('')
  const [erro, avisar] = useState('')
  const [resetId, reiniciar] = useState(0)
  const reservas = calcularQuantidadesReservadas(barca)
  const [previa, mostrar] = useState<ItemBarca[]>()
  const [arraste, arrastar] = useState<{ origem: string, destino: string }>()
  const [avisoOrdem, notificar] = useState('')
  const ativos = previa ?? barca.itens.filter(i => i.ativo)

  async function mover(origem: string, destino?: string) {
    arrastar(undefined)
    const de = ativos.findIndex(i => i.id === origem)
    const para = ativos.findIndex(i => i.id === destino)
    if (previa || de < 0 || para < 0 || de === para) return
    const ordem = [...ativos]
    const [item] = ordem.splice(de, 1)
    ordem.splice(para, 0, item)
    mostrar(ordem)
    notificar('Salvando ordem…')
    let posicao = 0
    const ids = barca.itens.map(i => i.ativo ? ordem[posicao++].id : i.id)
    try {
      atualizar(await reordenarItensBarca(barca.id, ids))
      notificar(item.nome + ' na posição ' + (para + 1) + '.')
    } catch (e) {
      notificar(e instanceof Error ? e.message : 'Não foi possível salvar a ordem.')
    } finally {
      mostrar(undefined)
    }
  }

  function alvo(e: PointerEvent<HTMLButtonElement>) {
    return document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-produto]')?.dataset.produto
  }

  async function salvar(dados: Barca, reset = false) {
    informar('')
    avisar('')
    try {
      if (!reset && dados.itens.some(item => !barca.itens.some(atual => atual.id === item.id))) {
        throw new Error('Use Adicionar produto para selecionar itens do estoque permanente.')
      }
      const salva = reset ? await resetDadosTeste() : await saveBarca(dados)
      atualizar(salva)
      if (reset) {
        reiniciar(n => n + 1)
      }
      informar('Alterações salvas.')
    } catch (e) {
      avisar(e instanceof Error ? e.message : 'Não foi possível salvar.')
    }
  }

  function remover(item: ItemBarca) {
    const usado = barca.pedidos.some(p => p.itens.some(l => l.itemBarcaId === item.id))
    if (!confirm('Remover ' + item.nome + '?' + (usado ? ' O histórico será preservado.' : ''))) return
    const itens = usado ? barca.itens.map(i => i.id === item.id ? { ...i, ativo: false } : i)
      : barca.itens.filter(i => i.id !== item.id)
    void salvar({ ...barca, itens })
  }

  return <section className="grid gap-4">
    {(erro || mensagem) && <div className="aviso" role={erro ? 'alert' : 'status'}>{erro || mensagem}
      <button onClick={() => { informar(''); avisar('') }}>OK</button></div>}
    <DadosBarca key={resetId} barca={barca} salvar={salvar} atualizar={atualizar}/>

    {barca.tipo === 'meta' && <Encomenda barca={barca} atualizar={atualizar}/>}
    <CatalogoBarca barca={barca} atualizar={atualizar} revisao={revisao}/>
    <div>
      <h2>Produtos na barca</h2>
      {ativos.length > 1 && <small>Arraste pela alça ou use as setas para ordenar a vitrine.</small>}
      <p role="status" className="text-sm wrap-anywhere">{avisoOrdem}</p>
    </div>
    {ativos.map((item, indice) => <article data-produto={item.id} key={item.id}
      className={'produto min-w-0 ' + (arraste?.origem === item.id ? 'opacity-60 ring-2 ring-emerald-500'
        : arraste?.destino === item.id ? 'ring-4 ring-emerald-600' : '')}>
      <div className="flex items-center gap-1">
        <button type="button" className="touch-none select-none cursor-grab active:cursor-grabbing p-2 disabled:opacity-30"
          aria-label={'Arrastar ' + item.nome} disabled={!!previa || ativos.length < 2}
          onPointerDown={e => {
            if (!e.isPrimary || e.button !== 0) return
            e.currentTarget.setPointerCapture(e.pointerId)
            arrastar({ origem: item.id, destino: item.id })
          }}
          onPointerMove={e => {
            if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
            const destino = alvo(e) ?? ''
            if (destino !== arraste?.destino) arrastar({ origem: item.id, destino })
            if (e.clientY < 60 || e.clientY > window.innerHeight - 60) window.scrollBy(0, e.clientY < 60 ? -12 : 12)
          }}
          onPointerUp={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) void mover(item.id, alvo(e)) }}
          onLostPointerCapture={() => arrastar(undefined)}>
          <GripVertical size={20}/>
        </button>
        <h3 className="min-w-0 flex-1 wrap-anywhere">{item.nome}</h3>
        <button type="button" className="p-2 disabled:opacity-25" aria-label={'Subir ' + item.nome}
          disabled={!!previa || !indice} onClick={() => mover(item.id, ativos[indice-1]?.id)}><ArrowUp size={20}/></button>
        <button type="button" className="p-2 disabled:opacity-25" aria-label={'Descer ' + item.nome}
          disabled={!!previa || indice === ativos.length-1} onClick={() => mover(item.id, ativos[indice+1]?.id)}><ArrowDown size={20}/></button>
      </div>
      {ceo && <button className="perigo float-right" disabled={!!previa} onClick={() => remover(item)}>Remover</button>}
      <small>{item.sobEncomenda ? 'Sob encomenda' : 'Saldo disponível • ' + formatarQuantidade(saldoDisponivel(item, reservas[item.id]), item.unidade)}</small>
      {ceo && <details className="mt-3" key={barca.updatedAt}>
        <summary className="verde cursor-pointer font-semibold">Editar produto</summary>
        <Editor barca={barca} item={item} reserva={reservas[item.id]} salvar={salvar}/>
      </details>}
    </article>)}
    {ceo && import.meta.env.DEV && !isSupabaseConfigured && <button className="perigo justify-self-start"
      onClick={() => confirm('Restaurar o catálogo e substituir os pedidos de teste?') && salvar(barca, true)}>Resetar dados de teste</button>}
  </section>
}

function CatalogoBarca({ barca, atualizar, revisao }: {
  barca: Barca, atualizar: (b: Barca) => void, revisao: number
}) {
  const [lista, listar] = useState<ProdutoDisponivel[]>()
  const [id, selecionar] = useState('')
  const [parcial, alterar] = useState(false)
  const [erro, avisar] = useState('')
  const [mensagem, informar] = useState('')
  const [ocupado, aguardar] = useState(false)
  useEffect(() => {
    let ativo = true
    produtosDisponiveisBarca().then(itens => {
      if (ativo) listar(itens)
    }).catch(e => { if (ativo) { listar([]); avisar(e.message) } })
    return () => { ativo = false }
  }, [revisao, barca.updatedAt])
  const nomes = new Set(barca.itens.filter(i => i.ativo).map(i => normalizarNome(i.nome)))
  const opcoes = lista?.filter(i => !nomes.has(normalizarNome(i.nome)))
  const produto = opcoes?.find(i => i.id === id)

  async function incluir(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (!produto || ocupado) return
    avisar('')
    aguardar(true)
    try {
      const qtd = parcial ? quantidadeDecimal(String(new FormData(e.currentTarget).get('quantidade'))) : undefined
      if (qtd && qtd > produto.estoqueAtual) throw new Error('Quantidade acima do saldo disponível.')
      atualizar(await adicionarProdutoBarca(barca.id, produto.id, qtd))
      selecionar('')
      informar(produto.nome + ' adicionado à barca.')
    } catch (erro) {
      avisar(erro instanceof Error ? erro.message : 'Erro ao adicionar produto.')
    } finally { aguardar(false) }
  }

  return <section className="produto grid min-w-0 gap-3">
    <h2>Adicionar produto</h2>
    <small>Selecione um produto do estoque permanente marcado como “Disponível para barca”.</small>
    {opcoes?.map(i => <button key={i.id} type="button" disabled={ocupado} aria-pressed={id === i.id}
      className="min-w-0 rounded-xl border p-3 text-left wrap-anywhere aria-pressed:bg-green-100"
      onClick={() => { selecionar(i.id); alterar(false); avisar(''); informar('') }}>
      <strong>{i.nome}</strong>
      <span className="block">Saldo · {formatarQuantidade(i.estoqueAtual, i.unidade)}</span>
      {i.promoAtiva && i.precoPromocional ? <b className="verde">Promo · {dinheiro(i.precoPromocional)}</b>
        : dinheiro(i.precoNormal)} / {formatarQuantidade(i.quantidadeBasePreco, i.unidade)}
    </button>)}
    {!opcoes?.length && !erro && <small>{lista ? 'Nenhum outro produto liberado com saldo.' : 'Carregando estoque…'}</small>}
    {produto && <form key={produto.id} className="grid min-w-0 gap-3" onSubmit={incluir}>
      <strong className="wrap-anywhere">Quantidade para esta barca · {produto.nome}</strong>
      <label className="marcacao"><input type="radio" name="modo" checked={!parcial} onChange={() => alterar(false)}/>
        Usar todo o estoque ({formatarQuantidade(produto.estoqueAtual, produto.unidade)})</label>
      <label className="marcacao"><input type="radio" name="modo" checked={parcial} onChange={() => alterar(true)}/>
        Outra quantidade</label>
      {parcial && <label>Quantidade ({produto.unidade})<input required name="quantidade" inputMode="decimal"/></label>}
      <button className="acao" disabled={ocupado}>Adicionar à barca</button>
    </form>}
    {erro && <p role="alert">{erro}</p>}
    {mensagem && <p role="status">{mensagem}</p>}
  </section>
}

const medidas = { ml: 'mililitros', l: 'litros', un: 'unidades', g: 'gramas', kg: 'kg', pct: 'pacotes', cx: 'caixas' }

function Editor({ barca, item, reserva, salvar }: {
  barca: Barca
  item: ItemBarca
  reserva?: QuantidadesReservadas
  salvar: Salvar
}) {
  const [unidade, selecionar] = useState<UnidadeMedida>(item.unidade)
  const [erro, avisar] = useState('')
  const vinculado = barca.pedidos.some(p => p.itens.some(l => l.itemBarcaId === item.id))
  const [cobranca, configurar] = useState(() => cobrancaProduto(unidade, item))
  const base = formatarQuantidade(cobranca.quantidadeBasePreco, unidade)
  const reservado = estoqueTotal(0, reserva)
  const saldo = reserva ? saldoDisponivel(item, reserva) : undefined
  const medida = medidas[unidade]
  const legado = item?.unidade === 'cx' || item?.unidade === 'pct'

  function enviar(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const dados = new FormData(e.currentTarget)
    const produto: ItemBarca = {
      ...item,
      nome: String(dados.get('nome')).trim(), ...cobranca,
      quantidadeMeta: item.sobEncomenda ? item.quantidadeMeta : Number(dados.get('quantidadeMeta')),
      quantidadeDisponivel: item.sobEncomenda ? item.quantidadeDisponivel : estoqueTotal(Number(dados.get('saldo')), reserva),
      precoNormal: Number(dados.get('precoNormal')), precoComDesconto: Number(dados.get(item.sobEncomenda ? 'precoNormal' : 'precoComDesconto')),
    }
    if (!produto.nome) return avisar('Informe o nome do produto.')
    if (produto.promocaoAtiva && (produto.precoPromocional ?? 0) > produto.precoNormal) {
      return avisar('O preço normal não pode ficar abaixo da oferta ativa.')
    }
    if (produto.precoComDesconto > produto.precoNormal) {
      return avisar('O preço promocional não pode ser maior que o normal.')
    }
    avisar('')
    const itens = barca.itens.map(i => i.id === item.id ? produto : i)
    void salvar({ ...barca, itens })
  }

  function preco(nome: 'precoNormal' | 'precoComDesconto', promocao: boolean) {
    return <label>Preço {promocao ? 'promocional' : 'normal'} (por {base})
      <input type="number" inputMode="decimal" required min="0" step="0.01" name={nome}
        defaultValue={item?.[nome]} placeholder={promocao ? 'Ex.: 3,90' : 'Ex.: 4,20'}/>
      <small>{promocao ? 'Valor em R$ quando o grupo atingir a meta.' : 'Valor em R$ antes de atingir a meta.'}</small>
    </label>
  }

  return <form className="campos editor mt-3" onSubmit={enviar}>
      <div className="campos col-span-full">
        <label>Nome do produto
          <input name="nome" required defaultValue={item?.nome} placeholder="Ex.: Mussarela Fatiada"/>
          <small>Use o nome que o cliente verá na loja.</small>
        </label>
        <label>Como o preço é cobrado
          <select name="unidade" value={unidade} disabled={vinculado}
            onChange={e => {
              const nova = e.target.value as UnidadeMedida
              selecionar(nova)
              configurar(cobrancaProduto(nova, item))
            }}>
            <option value="un">Unidade (un)</option>
            <option value="g">Gramas (g)</option>
            <option value="ml">Mililitro (ml)</option>
            <option value="l">Litro (l)</option>
            <option value="kg">Quilo (kg) · por kg</option>
            {legado && <option value={item.unidade}>{item.unidade === 'cx' ? 'Caixa (cx)' : 'Pacote (pct)'}</option>}
          </select>
          <small>O cliente adiciona {formatarQuantidade(cobranca.passoQuantidade, unidade)} por vez.</small>
          {vinculado && <small>Unidade bloqueada porque já há pedidos deste produto.</small>}
        </label>
        {(['passoQuantidade','quantidadeBasePreco'] as const).map(campo =>
          <label key={campo}>{campo === 'passoQuantidade' ? 'Passo de venda' : 'Base do preço'} ({unidade})
            <input type="number" required min="0.001" step="0.001"
              value={cobranca[campo] || ''} onChange={e => configurar({ ...cobranca, [campo]: Number(e.target.value) })}/>
          </label>)}
        {!item.sobEncomenda && <label className="col-span-full">Meta para liberar desconto (em {medida})
          <input type="number" inputMode="decimal" required min="0.001" step="0.001" name="quantidadeMeta"
            defaultValue={item?.quantidadeMeta} placeholder={unidade === 'g' ? 'Ex.: 3000 (3 kg)' : 'Ex.: 12'}/>
          <small>Todos os pedidos na lista contam para a meta.</small>
        </label>}
      </div>
    {preco('precoNormal', false)}
    {!item.sobEncomenda && preco('precoComDesconto', true)}
    {!item.sobEncomenda && <label>Quanto ainda tem disponível (em {medida})
      <input type="number" inputMode="decimal" required min="0" step="0.001" name="saldo"
        defaultValue={saldo} placeholder={unidade === 'g' ? 'Ex.: 2500 (2,5 kg)' : 'Ex.: 20'}/>
      <small>{reservado > 0 && <>Já reservado: {formatarQuantidade(reservado, unidade)}. </>}Informe só o que ainda pode vender.</small>
    </label>}
    {erro && <p className="col-span-full" role="alert">{erro}</p>}
    <button className="acao self-center">Salvar ajustes</button>
  </form>
}

type DadosProps = {
  cancelar?: () => void
  permitirCopia?: boolean
  revisao?: number
  atualizar: (b: Barca) => void
} & ({ barca: Barca, salvar: Salvar, anterior?: never } | { barca?: never, salvar?: never, anterior?: ResumoBarcaEncerrada })

export function DadosBarca({ cancelar, barca, salvar, atualizar, anterior, permitirCopia, revisao }: DadosProps) {
  const p = useContext(Sistema).padroesOperacao
  const origem = barca ?? anterior
  const [copiar, marcarCopia] = useState(!!permitirCopia && p.copiar)
  const [tipo, tipoBarca] = useState<'normal'|'meta'>(barca?.tipo ?? 'normal')
  const [modo, trocarModo] = useState<ModoCopiaEstoque>('SALDO_PAGOS')
  const [arquivo, carregarArquivo] = useState<Barca>()
  const [falha, indicarFalha] = useState(false)
  const [selecionados, selecionarProdutos] = useState<string[]>([])
  const [catalogo, definirCatalogo] = useState<ProdutoDisponivel[]>()
  const [erroEstoque, falhaEstoque] = useState('')
  useEffect(() => {
    if (barca) return
    let vigente = true
    produtosDisponiveisBarca().then(itens => {
      if (vigente) {
        definirCatalogo(itens)
        selecionarProdutos(ids => ids.filter(id => itens.some(i => i.id === id && i.estoqueAtual > 0)))
        falhaEstoque('')
      }
    }).catch(e => { if (vigente) falhaEstoque(e.message) })
    return () => { vigente = false }
  }, [barca, revisao])
  const reusar = anterior && copiar
  useEffect(() => {
    if (!anterior || !copiar || arquivo?.id === anterior.id) return
    let vigente = true
    lerBarcaEncerrada(anterior.id).then(b => {
      if (vigente) carregarArquivo(b)
    }).catch(() => { if (vigente) indicarFalha(true) })
    return () => { vigente = false }
  }, [anterior, copiar, arquivo])
  const produtos = reusar && arquivo ? conferirEstoque(arquivo, modo).filter(({ item }) => !item.sobEncomenda) : []
  const [qr, definirQr] = useState(origem?.pix.qrCodeUrl ?? '')
  const [erro, avisar] = useState('')
  const [ocupado, bloquear] = useState(false)

  async function configurar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (reusar && !arquivo) return
    const dados = new FormData(event.currentTarget)
    const campo = (nome: string) => String(dados.get(nome)).trim()
    const entrega = campo('valorEntrega')
    if (!/^\d+(?:[.,]\d{1,2})?$/.test(entrega)) {
      avisar('Informe a entrega em reais, como 8,50 ou 0.')
      return
    }
    const prazo = campo('prazo')
    const numero = campo('numero').replace(/\D/g, '')
    if (!campo('pix') || !campo('titulo') || !campo('titular') || !/^\d{10,13}$/.test(numero)) {
      avisar('Confira título, titular e WhatsApp com DDD.')
      return
    }
    const entrada: NovaBarcaInput = { valorEntrega: Number(entrega.replace(',', '.')), titulo: campo('titulo'), descricao: campo('descricao'),
      encerramentoEm: prazo ? new Date(prazo).toISOString() : undefined,
      pix: {
        chavePix: campo('pix'), tipoChave: campo('tipo') as TipoChavePix,
        beneficiario: campo('titular'), whatsappOrganizador: numero, qrCodeUrl: qr.trim() || undefined,
      },
    }
    bloquear(true)
    avisar('')
    try {
      if (barca) await salvar({ ...barca, ...entrada })
      else atualizar(await criarNovaBarca({
        ...entrada, tipo, metaTotal: tipo === 'meta' ? Number(campo('metaTotal')) : undefined, status: dados.get('inicio') === 'aberta' ? 'ABERTA' : 'FECHADA',
        produtosEstoque: dados.getAll('produtoEstoque').map(String),
        copiarItensDeBarcaId: reusar ? anterior.id : undefined,
        modoCopiaEstoque: reusar ? modo : undefined,
        itensReuso: reusar ? produtos.flatMap(({ item, saldo }) => {
          const incluir = dados.has('incluir-' + item.id)
          const q = Number(dados.get('saldo-' + item.id))
          if (incluir && q === saldo) return []
          return [{ itemOrigemId: item.id, incluir, quantidadeDisponivel: incluir ? q : undefined }]
        }) : undefined,
      }))
    } catch (e) {
      avisar(e instanceof Error ? e.message : 'Não foi possível criar a barca.')
    } finally {
      bloquear(false)
    }
  }


  return (
    <form className={barca ? 'produto campos' : 'produto campos nova-barca'} onSubmit={configurar}>
      <h2>{barca ? 'Dados da barca e Pix' : 'Criar nova barca'}</h2>
      <label>{barca ? 'Título' : 'Título da nova barca'}<input placeholder="Barca de Sábado - Atacado" name="titulo" defaultValue={barca?.titulo} required/>{!barca && <Pencil aria-hidden size={16}/>}</label>
      {!barca && <>
        <label>Tipo de barca<select value={tipo} onChange={e => tipoBarca(e.target.value === 'meta' ? 'meta' : 'normal')}>
          <option value="normal">Barca normal (com prazo)</option>
          <option value="meta">Barca com meta (encomenda coletiva)</option>
        </select><ChevronDown aria-hidden size={18}/></label>
        {tipo === 'meta' && <label>Meta geral (quantidade)<input type="number" name="metaTotal" min="0.001" step="0.001" required/></label>}
      </>}
      <label>Data limite (hora local){tipo === 'meta' && ' · opcional'}<input name="prazo" type="datetime-local" defaultValue={dataLocal(barca?.encerramentoEm)}/></label>
      <label className="col-span-full">Descrição<textarea name="descricao" defaultValue={barca?.descricao ?? p.descricao}/></label>
      <label className="col-span-full">Valor da entrega por pedido (R$)
        <input name="valorEntrega" inputMode="decimal" required placeholder="Ex.: 8,00"
          defaultValue={!barca && p.entrega ? p.entrega : (origem?.valorEntrega ?? 0).toFixed(2).replace('.', ',')}/>
        <small className="block mt-1 font-normal">Somado em todo novo pedido. Use 0 para entrega grátis ou retirada.</small>
      </label>
      <label>Tipo da chave<select name="tipo" defaultValue={origem?.pix.tipoChave}>
        {['CPF','CNPJ','EMAIL','TELEFONE','ALEATORIA'].map(t => <option key={t}>{t}</option>)}
      </select></label>
      <label>Chave Pix<input name="pix" required defaultValue={origem?.pix.chavePix}/></label>
      <label>Nome do titular<input name="titular" required defaultValue={origem?.pix.beneficiario}/></label>
      <label>WhatsApp do gestor<input name="numero" required type="tel" defaultValue={origem?.pix.whatsappOrganizador}/></label>
      <label>URL do QR Code<input type="url" pattern="https?://.+" value={qr} onChange={e => definirQr(e.target.value)}/></label>
      {/^https?:\/\//.test(qr) && <img className="size-32 object-contain" src={qr} referrerPolicy="no-referrer" alt="Prévia do QR Code"/>}
      {!barca && <>
        <fieldset className="col-span-full grid min-w-0 gap-2">
          <legend>Estoque permanente</legend>
          {erroEstoque && <p role="alert">{erroEstoque}</p>}
          {catalogo?.length ? <>
              <small>Selecione os produtos para copiar os saldos e preços atuais.
                {reusar && ' A seleção substitui a cópia da última barca.'}</small>
              {catalogo.map(i => <label className="marcacao" key={i.id}>
                <input type="checkbox" name="produtoEstoque" value={i.id} disabled={!i.estoqueAtual}
                  checked={selecionados.includes(i.id)} onChange={e => {
                    const incluir = e.target.checked
                    if (incluir) marcarCopia(false)
                    selecionarProdutos(ids => incluir ? [...ids, i.id] : ids.filter(id => id !== i.id))
                  }}/>
                <span>{i.nome} · {formatarQuantidade(i.estoqueAtual, i.unidade)}
                  <small className="block">{i.promoAtiva && i.precoPromocional
                    ? <><del>{dinheiro(i.precoNormal)}</del> <b className="verde">{dinheiro(i.precoPromocional)}</b></>
                    : dinheiro(i.precoNormal)} / {formatarQuantidade(i.quantidadeBasePreco, i.unidade)}</small>
                </span>
              </label>)}
            </> : <small>{catalogo ? 'Nenhum produto liberado para barca.' : !erroEstoque && 'Carregando estoque…'}</small>}
        </fieldset>
        {permitirCopia && anterior && <div className="col-span-full">
          <label className="marcacao"><input type="checkbox" name="copiar" checked={copiar}
            onChange={e => {
              if (e.target.checked) selecionarProdutos([])
              marcarCopia(e.target.checked)
              indicarFalha(false)
            }}/>
            Reaproveitar produtos da última barca ({anterior.titulo})</label>
          {copiar && <div className="grid min-w-0 gap-3 mt-3">
            <label>Como puxar o estoque?
              <select value={modo} onChange={e => trocarModo(e.target.value as ModoCopiaEstoque)}>
                <option value="SALDO_PAGOS">Descontar vendidos (Pagos)</option>
                <option value="SALDO_LISTA">Descontar toda a lista (exceto cancelados)</option>
                <option value="ESTOQUE_CHEIO">Copiar estoque cheio (houve reposição)</option>
              </select>
            </label>
            <small>Trocar o modo recalcula os saldos e substitui ajustes manuais. Desmarque os produtos que não quer copiar.</small>
            {!arquivo && <p role="status">{falha ? 'Falha ao consultar o estoque. Desmarque e marque de novo para tentar.' : 'Conferindo estoque…'}</p>}
            {arquivo && !produtos.length && <p>Sem produtos ativos para copiar.</p>}
            {produtos.map(linha => <LinhaReuso key={linha.item.id} {...linha} modo={modo}/>)}
          </div>}
        </div>}
        <fieldset className="col-span-full">
          <legend>Como iniciar?</legend>
          <label className="marcacao"><input type="radio" name="inicio" value="fechada" defaultChecked={!p.abrir}/>
            Fechada (revisar estoque antes de abrir)</label>
          <label className="marcacao"><input type="radio" name="inicio" value="aberta" defaultChecked={p.abrir}/>Já abrir para clientes</label>
        </fieldset>
      </>}
      {erro && <p className="col-span-full" role="alert">{erro}</p>}
      <button disabled={ocupado || (reusar && !arquivo)} className="acao col-span-full">{barca ? 'Salvar configurações' : '+ Criar barca'}</button>
      {!barca && cancelar && <button type="button" className="cancelar col-span-full" disabled={ocupado} onClick={cancelar}>Cancelar</button>}
    </form>
  )
}

function LinhaReuso({ item, pagos, pendentes, saldo, modo }: ReturnType<typeof conferirEstoque>[number] & { modo: ModoCopiaEstoque }) {
  const [incluir, marcar] = useState(true)
  return <div className="grid min-w-0 gap-2 rounded-xl border border-gray-200 p-3 sm:grid-cols-2">
    <div className="min-w-0">
      <label className="marcacao"><input type="checkbox" name={'incluir-' + item.id} checked={incluir}
        onChange={e => marcar(e.target.checked)}/>{item.nome}</label>
      <small>Era {item.quantidadeDisponivel} · Pagos: {pagos}{pendentes > 0 && ' · Anotados/ag.: ' + pendentes}</small>
    </div>
    <SaldoReuso key={modo} item={item} saldo={saldo} incluir={incluir}/>
  </div>
}

function SaldoReuso({ item, saldo, incluir }: { item: ItemBarca, saldo: number, incluir: boolean }) {
  const [valor, definir] = useState(String(saldo))
  const q = Number(valor)
  return <div className="grid gap-1 min-w-0">
    <label>Estoque p/ nova barca ({item.unidade})
      <input type="number" inputMode="decimal" min="0" max="99999999999.999" step="0.001" required
        name={'saldo-' + item.id} value={valor} disabled={!incluir} onChange={e => definir(e.target.value)}/>
    </label>
    {incluir && valor && q === 0 && <small><span className="selo">Esgotado (0 restante)</span> Será criado pausado.</small>}
    {incluir && valor && q >= 0 && q < item.quantidadeMeta &&
      <small className="text-amber-800">Meta ({item.quantidadeMeta}) acima do saldo ({q}) — revise após criar</small>}
  </div>
}
