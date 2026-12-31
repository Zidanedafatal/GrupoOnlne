export function CampoEndereco({ valor, obrigatorio = false }: { valor?: string, obrigatorio?: boolean }) {
  return <label>Endereço ({obrigatorio ? 'obrigatório' : 'opcional'})
    <textarea name="endereco" required={obrigatorio}
      onInput={e => e.currentTarget.setCustomValidity(obrigatorio && !e.currentTarget.value.trim() ? 'Informe o endereço de entrega.' : '')}
      onInvalid={e => e.currentTarget.setCustomValidity('Informe o endereço de entrega.')}
      autoComplete="street-address" rows={3} className="mt-2 block w-full rounded-xl border border-gray-300 p-3 text-base font-normal"
      placeholder="Rua, número, bairro, cidade, CEP e complemento ou referência" defaultValue={valor}/>
  </label>
}

export function GrupoPagos({ link }: { link?: string }) {
  if (!link || !/^https?:\/\//i.test(link)) return null
  return <a href={link} className="acao" target="_blank" rel="noopener noreferrer">Entrar no grupo de pagos</a>
}
