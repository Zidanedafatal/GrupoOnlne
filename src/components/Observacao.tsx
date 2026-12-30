export function CampoObservacao({ valor }: { valor?: string }) {
  return <label>Observação (opcional)
    <textarea className="mt-2 block w-full rounded-xl border border-gray-300 p-3 text-base font-normal"
      name="observacao" maxLength={200} rows={2} defaultValue={valor}
      placeholder="Ex.: mussarela fatiada fina, se acabar pode trocar…"/>
  </label>
}

export function Observacao({ valor }: { valor?: string }) {
  return valor?.trim() ? <p className="my-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-950 wrap-anywhere">
    <b>Obs:</b> {valor}
  </p> : null
}
