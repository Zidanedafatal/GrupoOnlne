import { useState } from 'react'
import { ChevronRight, Trash2 } from 'lucide-react'
import { DetalhesCliente } from './HistoricoCliente'
import { telefone } from '../utils/cliente'
import { gerirClientes, type Cliente, type StatusCliente, type AcaoCliente } from '../services/clientes'

const filtros = { pendente: 'Pendentes', aprovado: 'Aprovados', bloqueado: 'Bloqueados' }

export function Clientes({ lista, atualizar }: { lista: Cliente[], atualizar: (lista: Cliente[]) => void }) {
  const [filtro, filtrar] = useState<StatusCliente>('pendente')
  const [reset, selecionar] = useState('')
  const [detalhe, abrir] = useState('')
  const [ocupado, bloquear] = useState(false)
  const [mensagem, informar] = useState('')
  const visiveis = lista.filter(c => c.status === filtro)

  async function alterar(acao: AcaoCliente, c?: Cliente, pin?: string) {
    if (acao === 'apagar' && c && !confirm('Apagar o cadastro de ' + c.nome + ' (' + telefone(c.whatsapp) + ')? Os pedidos serão preservados sem vínculo com o cadastro. Esta ação não pode ser desfeita.')) return
    bloquear(true)
    informar('')
    try {
      atualizar(await gerirClientes(acao, c?.id, pin))
      selecionar('')
      if (c) informar(acao === 'apagar' ? 'Cadastro de ' + c.nome + ' apagado. Pedidos preservados.'
        : acao === 'resetar' ? 'PIN redefinido para ' + c.nome + '.' : c.nome + ' · ' + acao)
    } catch (e) {
      informar(e instanceof Error ? e.message : 'Não foi possível atualizar.')
    } finally { bloquear(false) }
  }

  return <section className="grid min-w-0 gap-4">
    <div className="linha"><h2>Clientes</h2><button disabled={ocupado} onClick={() => void alterar('listar')}>Atualizar</button></div>
    <div className="flex flex-wrap gap-2">
      {(Object.keys(filtros) as StatusCliente[]).map(status => <button key={status} aria-pressed={filtro === status}
        onClick={() => { filtrar(status); selecionar(''); informar('') }}>{filtros[status]}</button>)}
    </div>
    {mensagem && <p role="status">{mensagem}</p>}
    {!visiveis.length && <p>Nenhum cliente neste filtro.</p>}
    <div className="grid items-start gap-3 sm:grid-cols-2">
      {visiveis.map(c => <article className="produto relative grid min-w-0 gap-3" key={c.id}>
        <button className="abrir-cliente" aria-haspopup="dialog" disabled={ocupado} onClick={() => abrir(c.id)}>
          <span className="min-w-0">
            <b className="block text-lg">{c.nome}</b>
            <span className="block font-normal">{telefone(c.whatsapp)}</span>
          </span>
          <ChevronRight size={20} className="shrink-0 verde"/>
        </button>
        <span className="selo capitalize">{c.status}</span>
        <div className="grid grid-cols-2 gap-2 [&>button]:relative">
          {c.status !== 'aprovado' && <button className="acao" disabled={ocupado} onClick={() => void alterar('aprovado', c)}>{c.status === 'bloqueado' ? 'Desbloquear' : 'Aprovar'}</button>}
          {c.status !== 'bloqueado' && <button disabled={ocupado} onClick={() => void alterar('bloqueado', c)}>Bloquear</button>}
          <button className={c.status === 'pendente' ? 'col-span-2' : ''} disabled={ocupado} aria-expanded={reset === c.id} onClick={() => selecionar(reset === c.id ? '' : c.id)}>Resetar PIN</button>
        </div>
        {reset === c.id && <form className="relative grid gap-2" onSubmit={e => {
          e.preventDefault()
          void alterar('resetar', c, String(new FormData(e.currentTarget).get('pin')))
        }}>
          <label>Novo PIN de 4 dígitos<input name="pin" type="password" required inputMode="numeric"
            pattern="[0-9]{4}" maxLength={4} autoComplete="new-password"/></label>
          <small>As sessões anteriores serão encerradas.</small>
          <button className="acao" disabled={ocupado}>Salvar PIN</button>
        </form>}
        <button className="relative text-red-800" disabled={ocupado} onClick={() => void alterar('apagar', c)}>
          <Trash2 size={16}/>Apagar cliente
        </button>
      </article>)}
    </div>
    {detalhe && <DetalhesCliente id={detalhe} fechar={() => abrir('')}/>}
  </section>
}
