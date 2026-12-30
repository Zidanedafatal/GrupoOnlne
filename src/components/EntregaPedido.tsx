export function CampoEndereco({ valor }: { valor?: string }) {
  return <label>Endereço (opcional)
    <textarea name="endereco" autoComplete="street-address" rows={3} className="mt-2 block w-full rounded-xl border border-gray-300 p-3 text-base font-normal"
      placeholder="Rua, número, bairro, cidade, CEP e complemento ou referência" defaultValue={valor}/>
  </label>
}

export function GrupoPagos({ link }: { link?: string }) {
  if (!link || !/^https?:\/\//i.test(link)) return null
  return <a href={link} className="acao" target="_blank" rel="noopener noreferrer">Entrar no grupo de pagos</a>
}
