import { useEffect, useState, type FormEvent } from 'react'
import { ShoppingBag } from 'lucide-react'
import { acessar, chaveSessao, normalizarWhatsApp, sessaoCliente, type ContaCliente } from '../services/clientes'
import { ClientePage } from '../pages/ClientePage'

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
          normalizarWhatsApp(String(dados.get('telefone'))), String(dados.get('pin')), nome)
        : await acessar('status', conta?.sessao)
      if (!c) {
        definir(null)
        avisar(dados ? 'Confira o WhatsApp e o PIN. Após 5 erros, aguarde 15 minutos.' : 'Sessão expirada. Entre novamente.')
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
    <ClientePage cliente={conta}/>
  </>

  return <main className="mx-auto max-w-md px-4 py-12">
    <section className="produto grid gap-5">
      <div className="marca"><ShoppingBag/> Acesso à vitrine</div>
      {conta ? <>
        <p role="status">{conta.status === 'pendente'
          ? 'Cadastro recebido! Aguarde a aprovação para acessar a vitrine.'
          : 'Acesso indisponível. Entre em contato com o organizador.'}</p>
        {conta.status === 'pendente' && <button className="acao justify-center p-3" disabled={ocupado}
          onClick={() => void entrar()}>{ocupado ? 'Consultando…' : 'Atualizar status'}</button>}
        <button disabled={ocupado} onClick={sair}>Voltar ao login</button>
      </> : <>
        <div className="grid grid-cols-2 rounded-xl bg-slate-100 p-1 text-sm font-semibold">
          {['Entrar','Primeiro acesso'].map((titulo,i) => <button key={titulo} disabled={ocupado}
            className="rounded-lg py-3 aria-pressed:bg-white aria-pressed:text-emerald-800"
            aria-pressed={cadastro === !!i} onClick={() => { cadastrar(!!i); avisar('') }}>{titulo}</button>)}
        </div>
        <form key={String(cadastro)} className="grid gap-4" onSubmit={entrar}>
          {cadastro && <label>Nome completo<input name="nome" autoComplete="name" required maxLength={120}/></label>}
          <label>WhatsApp com DDD<input name="telefone" type="tel" autoComplete="tel" required placeholder="(11) 99999-9999"/></label>
          <label>PIN de 4 dígitos<input name="pin" type="password" inputMode="numeric" pattern="[0-9]{4}"
            autoComplete={cadastro ? 'new-password' : 'current-password'} required maxLength={4}/></label>
          <button className="acao justify-center p-3" disabled={ocupado}>{ocupado ? 'Aguarde…' : cadastro ? 'Criar conta' : 'Entrar'}</button>
          <small>{cadastro ? 'O organizador precisa aprovar seu cadastro.' : 'Esqueceu o PIN? Peça ao organizador para redefini-lo.'}</small>
        </form>
      </>}
      {erro && <p className="aviso" role="alert">{erro}</p>}
    </section>
  </main>
}
