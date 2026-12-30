import type { LucideIcon } from 'lucide-react'
import { Link, useLocation } from 'react-router-dom'

interface PlaceholderPageProps {
  titulo: string
  descricao: string
  icon: LucideIcon
}

export function PlaceholderPage({
  titulo,
  descricao,
  icon: Icon,
}: PlaceholderPageProps) {
  const admin = useLocation().pathname.toLowerCase().startsWith('/admin')
  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 px-4">
      <section className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
        <div className="mx-auto mb-4 flex size-12 items-center justify-center rounded-full bg-emerald-100 text-emerald-700">
          <Icon aria-hidden="true" className="size-6" />
        </div>
        <h1 className="text-2xl font-semibold text-slate-900">{titulo}</h1>
        <p className="mt-3 text-sm leading-6 text-slate-600">{descricao}</p>
        <Link className="mt-4 inline-block text-emerald-800 underline" to={admin ? '/' : '/admin'}>
          {admin ? 'Tela do Cliente' : 'Painel Admin'}
        </Link>
      </section>
    </main>
  )
}
