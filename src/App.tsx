import { ambienteLoja } from './services/ambiente'
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { lazy, Suspense } from 'react'
import { AcessoCliente } from './components/AcessoCliente'

const AdminPage = lazy(() => import('./pages/AdminPage').then(m => ({ default: m.AdminPage })))

function Rotas() {
  const { search } = useLocation()
  const ambiente = ambienteLoja(search)
  if (!ambiente) return <main role="alert" className="p-6">Ambiente inválido. Confira o link recebido.</main>
  return (
    <Routes>
      <Route path="/" element={<AcessoCliente key={ambiente} />} />
      <Route path="/admin" element={<Suspense fallback={<p role="status">Carregando painel…</p>}><AdminPage /></Suspense>} />
      <Route path="*" element={<Navigate replace to="/" />} />
    </Routes>
  )
}

export default function App() {
  return <BrowserRouter><Rotas /></BrowserRouter>
}
