import type { ReactNode } from 'react'
import { LoaderCircle } from 'lucide-react'
import './acesso.css'

export function TelaAcesso({ children }: { children: ReactNode }) {
  return <main className="acesso">
    {['top-0', 'bottom-0 rotate-180'].map(posicao =>
      <svg key={posicao} aria-hidden="true" viewBox="0 0 600 150" preserveAspectRatio="none"
        className={'pointer-events-none absolute -z-10 h-[22%] w-full ' + posicao}>
        <path fill="#E6F4EE" d="M0 0H600V58C385 8 238 208 0 116Z"/>
        <path fill="#D1EAE0" opacity=".65" d="M0 0H600V84C422 128 193 4 0 91Z"/>
      </svg>)}
    <section className="acesso-card">{children}</section>
  </main>
}

export function BotaoAcesso({ ocupado, children }: { ocupado: boolean, children: ReactNode }) {
  return <button type="submit" className="acesso-enviar" disabled={ocupado} aria-live="polite">
    {ocupado ? <><LoaderCircle aria-hidden className="animate-spin"/>Aguarde...</> : children}
  </button>
}
