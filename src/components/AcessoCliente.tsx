import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Info, ShoppingBag } from 'lucide-react'
import { BotaoAcesso, TelaAcesso } from './TelaAcesso'
import { acessar, chaveSessao, sessaoCliente, type ContaCliente } from '../services/clientes'
import { ClientePage } from '../pages/ClientePage'

function CampoPin() {
  const [digitos, definir] = useState(['', '', '', ''])
  const campos = useRef<(HTMLInputElement | null)[]>([])

  function preencher(indice: number, texto: string) {
    if (!/^\d{0,4}$/.test(texto)) return
    const inicio = texto.length === 4 ? 0 : indice
    const novos = [...digitos]
    novos.splice(inicio, texto.length || 1, ...(texto ? [...texto] : ['']))
    definir(novos.slice(0, 4))
    campos.current[Math.min(3, inicio + texto.length)]?.focus()
  }

  return <fieldset className="min-w-0">
    <legend className="text-sm font-semibold">PIN de 4 dígitos</legend>
    <input type="hidden" name="pin" value={digitos.join('')}/>
    <div className="acesso-pin">
      {digitos.map((valor, i) => <input key={i} ref={el => { campos.current[i] = el }}
        aria-label={`Dígito ${i + 1} do PIN`} type="password" inputMode="numeric" maxLength={1}
        autoComplete="off" required value={valor} onFocus={e => e.currentTarget.select()}
        onClick={e => e.currentTarget.select()}
        onChange={e => preencher(i, e.target.value)}
        onKeyDown={e => {
          if (e.key !== 'Backspace') return
          e.preventDefault()
          preencher(valor ? i : Math.max(0, i - 1), '')
          campos.current[i - 1]?.focus()
        }}
        onPaste={e => {
          e.preventDefault()
          const texto = e.clipboardData.getData('text').trim()
          if (texto) preencher(i, texto)
        }}/>)}
    </div>
  </fieldset>
}

export function AcessoCliente() {
  const [conta, definir] = useState<ContaCliente | null>(null)
  const [cadastro, cadastrar] = useState(false)
  const [erro, avisar] = useState('')
  const [ocupado, aguardar] = useState(() => !!sessaoCliente())

  useEffect(() => {
    let ativo = true
    async function validar() {
      const token = sessaoCliente()
      if (!token) return
      try {
        const c = await acessar('status', token)
        if (!ativo || token !== sessaoCliente()) return
        if (c?.status !== 'aprovado') {
          localStorage.removeItem(chaveSessao())
          avisar('Acesso indisponível ou sessão expirada. Entre novamente.')
          definir(null)
        } else definir(c)
      } catch {
        if (ativo) avisar('Não foi possível verificar o acesso. Confira sua conexão.')
      } finally {
        if (ativo) aguardar(false)
      }
    }
    function mudou(e: StorageEvent) {
      if (e.key === chaveSessao() || !e.key) window.location.reload()
    }
    void validar()
    const timer = window.setInterval(() => { if (!document.hidden) void validar() }, 60000)
    window.addEventListener('focus', validar)
    window.addEventListener('storage', mudou)
    return () => {
      ativo = false
      clearInterval(timer)
      window.removeEventListener('focus', validar)
      window.removeEventListener('storage', mudou)
    }
  }, [])

  async function entrar(e?: FormEvent<HTMLFormElement>) {
    e?.preventDefault()
    avisar('')
    aguardar(true)
    try {
      const dados = e && new FormData(e.currentTarget)
      const nome = String(dados?.get('nome') ?? '').trim()
      if (dados && cadastro && !nome) throw new Error('Informe seu nome.')
      const c = dados
        ? await acessar(cadastro ? 'cadastrar' : 'entrar', undefined,
          String(dados.get('telefone')), String(dados.get('pin')), nome)
        : await acessar('status', conta?.sessao)
      if (!c) {
        definir(null)
        avisar('Sessão expirada. Entre novamente.')
        return
      }
      if (c.status === 'aprovado' && c.sessao) localStorage.setItem(chaveSessao(), c.sessao)
      definir(c)
    } catch (error) {
      avisar(error instanceof Error ? error.message : 'Falha ao entrar.')
    } finally { aguardar(false) }
  }

  function sair() {
    localStorage.removeItem(chaveSessao())
    if (conta?.sessao) void acessar('sair', conta.sessao).catch(() => {})
    definir(null)
    cadastrar(false)
    avisar('')
  }

  if (conta?.status === 'aprovado') return <>
    <div className="mx-auto flex max-w-[960px] items-center justify-between gap-3 px-4 pt-3 text-sm">
      <span className="truncate">{conta.nome}</span>
      <button className="verde p-2 font-semibold" onClick={sair}>Sair</button>
    </div>
    <ClientePage cliente={conta} atualizarPerfil={perfil => definir({ ...perfil, sessao: conta.sessao })}/>
  </>

  return <TelaAcesso>
      <h1 className="marca"><ShoppingBag/> Acesso à vitrine</h1>
      {conta ? <>
        <p role="status">{conta.status === 'pendente'
          ? 'Cadastro recebido! Aguarde a aprovação para acessar a vitrine.'
          : 'Acesso indisponível. Entre em contato com o organizador.'}</p>
        {conta.status === 'pendente' && <button className="acao justify-center p-3" disabled={ocupado}
          onClick={() => void entrar()}>{ocupado ? 'Consultando…' : 'Atualizar status'}</button>}
        <button disabled={ocupado} onClick={sair}>Voltar ao login</button>
      </> : <>
        <div className="relative grid grid-cols-2 rounded-full bg-[#edf5f1] p-1 text-sm font-semibold">
          <span aria-hidden className={'absolute inset-y-1 left-1 w-[calc(50%-4px)] rounded-full bg-white shadow-sm transition-transform ' + (cadastro ? 'translate-x-full' : '')}/>
          {['Entrar','Primeiro acesso'].map((titulo,i) => <button key={titulo} disabled={ocupado}
            className="relative rounded-full py-3 text-slate-600 transition-colors aria-pressed:text-emerald-800"
            aria-pressed={cadastro === !!i} onClick={() => { cadastrar(!!i); avisar('') }}>{titulo}</button>)}
        </div>
        <form key={String(cadastro)} onSubmit={entrar}>
          {cadastro && <label>Nome completo<input name="nome" autoComplete="name" required maxLength={120}/></label>}
          <label>WhatsApp com DDD<span className="acesso-campo">
            <svg aria-hidden viewBox="0 0 24 24" fill="currentColor">
              <path fill="none" stroke="currentColor" strokeWidth="1.8" d="M3.5 17A10 10 0 1 1 7 20.7L2 22Z"/>
              <path d="M8 6.7q1-.4 1.4.5l1 2.3q.2.5-.3 1l-.8 1q1.4 2.5 4 3.4l1.2-1.4q.3-.4.9-.1l2.3 1.1q.5.2.3 1.1c-.3 1.7-2.2 2.4-4 1.9-3.6-1-7.8-5-7.5-8.3Q6.6 7.5 8 6.7"/>
            </svg>
            <input name="telefone" type="tel" autoComplete="tel" required placeholder="(11) 99999-9999"/>
          </span></label>
          <CampoPin/>
          <BotaoAcesso ocupado={ocupado}>{cadastro ? 'Criar acesso' : 'Entrar'}</BotaoAcesso>
          <small className="flex justify-center gap-2"><Info size={17} className="shrink-0 text-emerald-700"/>
            {cadastro ? 'O organizador precisa aprovar seu cadastro.' : 'Esqueceu o PIN? Peça ao organizador para redefini-lo.'}</small>
        </form>
      </>}
      {erro && <p className="aviso" role="alert">{erro}</p>}
  </TelaAcesso>
}
