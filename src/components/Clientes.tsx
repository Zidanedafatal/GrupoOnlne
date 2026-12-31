import { useState } from 'react'
import { telefone } from '../utils/cliente'
import { gerirClientes, type Cliente, type StatusCliente, type AcaoCliente } from '../services/clientes'

const filtros = { pendente: 'Pendentes', aprovado: 'Aprovados', bloqueado: 'Bloqueados' }

export function Clientes({ lista, atualizar }: { lista: Cliente[], atualizar: (lista: Cliente[]) => void }) {
  const [filtro, filtrar] = useState<StatusCliente>('pendente')
  const [reset, selecionar] = useState('')
  const [ocupado, bloquear] = useState(false)
  const [mensagem, informar] = useState('')
  const visiveis = lista.filter(c => c.status === filtro)

  async function alterar(acao: AcaoCliente, c?: Cliente, pin?: string) {
    bloquear(true)
    informar('')
    try {
      atualizar(await gerirClientes(acao, c?.id, pin))
      selecionar('')
      if (c) informar(acao === 'resetar' ? 'PIN redefinido para ' + c.nome + '.' : c.nome + ' · ' + acao)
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
      {visiveis.map(c => <article className="produto grid min-w-0 gap-3" key={c.id}>
        <h3>{c.nome}</h3>
        <div className="linha flex-wrap"><span>{telefone(c.whatsapp)}</span><span className="selo capitalize">{c.status}</span></div>
        <div className="flex flex-wrap gap-2">
          {c.status !== 'aprovado' && <button className="acao" disabled={ocupado} onClick={() => void alterar('aprovado', c)}>Aprovar</button>}
          {c.status !== 'bloqueado' && <button disabled={ocupado} onClick={() => void alterar('bloqueado', c)}>Bloquear</button>}
          <button disabled={ocupado} aria-expanded={reset === c.id} onClick={() => selecionar(reset === c.id ? '' : c.id)}>Resetar PIN</button>
        </div>
        {reset === c.id && <form className="grid gap-2" onSubmit={e => {
          e.preventDefault()
          void alterar('resetar', c, String(new FormData(e.currentTarget).get('pin')))
        }}>
          <label>Novo PIN de 4 dígitos<input name="pin" type="password" required inputMode="numeric"
            pattern="[0-9]{4}" maxLength={4} autoComplete="new-password"/></label>
          <small>As sessões anteriores serão encerradas.</small>
          <button className="acao" disabled={ocupado}>Salvar PIN</button>
        </form>}
      </article>)}
    </div>
  </section>
}
