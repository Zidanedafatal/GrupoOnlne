import { renderizarComprovante } from '../utils/whatsappMessages'
import { useContext, useRef, useState } from 'react'
import type { ConfiguracoesSistema } from '../types'
import { padrao } from '../utils/configuracoes'
import { getBarca, lerBarcaEncerrada, lerConfiguracoes, listarBarcasEncerradas, salvarConfiguracoes } from '../services/storageService'
import { isSupabaseConfigured } from '../services/supabaseClient'

import { Sistema } from './Sistema'
const abas = ['Textos', 'WhatsApp', 'Padrões operacionais', 'Conta e backup']
const nomes = {
  marca: 'Nome da loja', semBarca: 'Título sem barca', aguarde: 'Orientação sem barca',
  fechada: 'Aviso de lista fechada', produtos: 'Título do catálogo', promocao: 'Aviso antes do pagamento',
  revisar: 'Botão de revisão', pagar: 'Botão do Pix',
  divulgacao: 'Divulgação', meta: 'Aviso de meta ou Pix', cobranca: 'Cobrança individual',
  comprovanteCliente: 'Comprovante do cliente',
}

const exemplo = {
  nome: 'Ana', pedido: 'Pedido #7 · 12/04/2026', codigo: '20260412-7',
  itens: '• 500 g Mussarela — R$ 20,00', entrega: 'R$ 5,00', total: 'R$ 25,00',
  observacao: 'Entregar na portaria', barca: 'Barca de domingo',
}

function EditorComprovante({ valor, definir }: { valor: string, definir: (v: string) => void }) {
  const campo = useRef<HTMLTextAreaElement>(null)
  function inserir(chip: string) {
    const el = campo.current!
    const inicio = el.selectionStart
    const novo = valor.slice(0, inicio) + chip + valor.slice(el.selectionEnd)
    if (novo.length > el.maxLength) return
    definir(novo)
    el.focus()
    requestAnimationFrame(() => el.setSelectionRange(inicio + chip.length, inicio + chip.length))
  }
  return <>
    <label>{nomes.comprovanteCliente}
      <textarea ref={campo} className="w-full p-2" rows={5} maxLength={3000}
        value={valor} onChange={e => definir(e.target.value)}/>
    </label>
    <small>Este modelo é público. Toque para inserir uma variável na posição do cursor.</small>
    <div className="flex flex-wrap gap-1">
      {Object.keys(exemplo).map(k => <button key={k} type="button"
        onClick={() => inserir('{' + k + '}')}>{'{' + k + '}'}</button>)}
    </div>
    <div className="my-2 rounded-xl bg-emerald-50 p-3">
      <strong>Prévia com dados de exemplo</strong>
      <p className="mt-2 whitespace-pre-wrap">{renderizarComprovante(valor, exemplo)}</p>
    </div>
  </>
}

async function exportar() {
  const configuracoes = await lerConfiguracoes()
  const ativa = await getBarca()
  const historico = []
  for (const b of await listarBarcasEncerradas()) historico.push(await lerBarcaEncerrada(b.id))
  const data = new Date().toISOString()
  const json = JSON.stringify({ data, configuracoes, ativa, historico },
    (k, v) => /token/i.test(k) ? undefined : v, 2)
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }))
  link.download = 'barcas-' + data.slice(0, 10) + '.json'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 30000)
}

type Props = { email: string, sair: () => void, atualizar: (c: ConfiguracoesSistema) => void }

export function Configuracoes({ email, sair, atualizar }: Props) {
  const salvo = useContext(Sistema)
  const [c, editar] = useState(salvo)
  const [aba, mudar] = useState(0)
  const [aviso, informar] = useState('')
  const [ocupado, bloquear] = useState(false)
  const p = c.padroesOperacao
  function alterar(parte: Partial<ConfiguracoesSistema>) {
    editar({ ...c, ...parte })
    informar('')
  }
  async function executar() {
    bloquear(true)
    informar('')
    try {
      if (aba === 3) {
        await exportar()
        informar('Arquivo gerado.')
        return
      }
      if (Object.values({ ...c.textos, ...c.templatesWhatsapp }).some(v => !v.trim()))
        throw new Error('Preencha os textos e modelos de WhatsApp.')
      if (p.entrega && !/^\d{1,6}([.,]\d{1,2})?$/.test(p.entrega))
        throw new Error('Confira a entrega em Padrões operacionais. Exemplo válido — 8,50.')
      const novo = await salvarConfiguracoes(c)
      atualizar(novo)
      editar(novo)
      informar('Configurações salvas.')
    } catch (e) {
      informar(e instanceof Error ? e.message : 'Falha na operação.')
    } finally {
      bloquear(false)
    }
  }
  const grupo = aba === 0 ? 'textos' : 'templatesWhatsapp'
  return <section className="produto min-w-0">
    <h2>Configurações</h2>
    <nav aria-label="Configurações">{abas.map((nome, i) =>
      <button key={nome} disabled={ocupado} aria-pressed={aba === i}
        onClick={() => { mudar(i); informar('') }}>{nome}</button>)}</nav>
    <fieldset disabled={ocupado} className="grid min-w-0 gap-4">
      {aba === 1 && <>
        <label>Link do grupo de pagos
          <input type="url" placeholder="https://chat.whatsapp.com/…" value={c.linkGrupoPagos}
            onChange={e => alterar({ linkGrupoPagos: e.target.value })}/>
          <small>Deixe em branco para ocultar o botão.</small>
        </label>
        <label>Quando liberar o link
          <select className="w-full min-w-0 p-2" value={c.modoLiberacaoGrupoPagos}
            onChange={e => alterar({ modoLiberacaoGrupoPagos: e.target.value as ConfiguracoesSistema['modoLiberacaoGrupoPagos'] })}>
            <option value="ao_informar">Ao clicar em "Já fiz o pagamento"</option>
            <option value="ao_confirmar">Somente após confirmação do gestor</option>
          </select>
        </label>
      </>}
      {aba < 2 && <>
        <small>{aba === 0 ? 'Estes textos são públicos e aparecem na loja.' :
          'Use as variáveis entre chaves para incluir os dados automaticamente.'}</small>
        {Object.entries(c[grupo]).map(([k, valor]) => {
          const original = (padrao[grupo] as Record<string, string>)[k]
          const definir = (v: string) => alterar({ [grupo]: { ...c[grupo], [k]: v } })
          return <div key={k} className="grid gap-1">
            {k === 'comprovanteCliente' ? <EditorComprovante valor={valor} definir={definir}/> : <>
            <label>{nomes[k as keyof typeof nomes]}
              <textarea className="w-full p-2" rows={aba ? 7 : 2} maxLength={aba ? 3000 : 300}
                value={valor} onChange={e => definir(e.target.value)}/>
            </label>
            {aba === 1 && <small>{original.match(/\{\w+\}/g)?.join(' · ')}</small>}
            </>}
            <button className="justify-self-start" disabled={valor === original}
              onClick={() => definir(original)}>Restaurar padrão</button>
          </div>
        })}
      </>}
      {aba === 2 && <>
        <p>Valores iniciais para novas barcas. Você pode ajustá-los antes de criar cada lista.</p>
        <label>Descrição<textarea maxLength={500} value={p.descricao}
          onChange={e => alterar({ padroesOperacao: { ...p, descricao: e.target.value } })}/></label>
        <label>Entrega por pedido (R$)<input inputMode="decimal" value={p.entrega}
          onChange={e => alterar({ padroesOperacao: { ...p, entrega: e.target.value } })}/>
          <small>Deixe vazio para usar a última entrega. Digite 0 para entrega grátis.</small></label>
        <label className="marcacao"><input type="checkbox" checked={p.copiar}
          onChange={e => alterar({ padroesOperacao: { ...p, copiar: e.target.checked } })}/>Copiar produtos da última barca</label>
        <label className="marcacao"><input type="checkbox" checked={p.abrir}
          onChange={e => alterar({ padroesOperacao: { ...p, abrir: e.target.checked } })}/>Iniciar aberta para clientes</label>
      </>}
      {aba === 3 ? <>
        <p className="break-all">{email} · {isSupabaseConfigured ? 'Supabase' : 'Demonstração local'}</p>
        <button onClick={sair}>Sair da conta</button>
        <h3>Backup em JSON</h3>
        <p>Inclui configurações salvas, barca ativa, histórico, dados de clientes e Pix. Guarde em local privado.</p>
        <button className="acao" onClick={executar}>Baixar backup</button>
      </> : <button className="acao" onClick={executar}>Salvar todas as configurações</button>}
    </fieldset>
    <p role="status">{aviso}</p>
  </section>
}
