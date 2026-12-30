// O parâmetro seleciona a loja pública. No painel remoto vale o perfil da RPC.
export function ambienteLoja(search = window.location?.search) {
  const slugs = new URLSearchParams(search).getAll('ambiente')
  if (!slugs.length) return 'principal'
  if (slugs.length !== 1 || !/^[a-z][a-z0-9_-]{0,62}$/.test(slugs[0])) {
    return ''
  }
  return slugs[0]
}

export function urlLoja(ambiente: string) {
  return window.location.origin + '/' + (ambiente === 'principal' ? '' : '?ambiente=' + encodeURIComponent(ambiente))
}

export function barcaSelecionada() {
  return new URLSearchParams(window.location?.search).get('barca') || undefined
}

export function linkBarca(ambiente: string, id: string) {
  const url = new URL(urlLoja(ambiente))
  url.searchParams.set('barca', id)
  return url.href
}

export function caminhoBarca(id?: string, aba?: number) {
  const url = new URL(window.location.href)
  url.searchParams.delete('pedido')
  url.hash = ''
  if (id) url.searchParams.set('barca', id)
  else url.searchParams.delete('barca')
  if (aba !== undefined) url.searchParams.set('aba', String(aba))
  return url.href
}

export function chaveAmbiente(chave: string) {
  return ambienteLoja() + ':' + chave
}

// Só o ambiente principal reconhece dados anteriores à separação.
export function lerLocal(chave: string) {
  const atual = window.localStorage.getItem(chaveAmbiente(chave))
  return atual ?? (ambienteLoja() === 'principal' ? window.localStorage.getItem(chave) : null)
}
