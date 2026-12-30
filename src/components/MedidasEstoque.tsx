import type { UnidadeMedida } from '../types'

export type CamposMedida = { unidade: UnidadeMedida, passoQuantidade: string, quantidadeBasePreco: string }

const unidades: Record<UnidadeMedida, string> = {
  un: 'Unidade', g: 'Grama', kg: 'Quilo', ml: 'Mililitro', l: 'Litro', pct: 'Pacote', cx: 'Caixa',
}

export function MedidasEstoque({ valor, alterar }: {
  valor: CamposMedida, alterar: (campos: Partial<CamposMedida>) => void
}) {
  return <div className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
    <label className="col-span-2 sm:col-span-1">Unidade
      <select className="block w-full p-3 mt-1" value={valor.unidade}
        onChange={e => alterar({ unidade: e.target.value as UnidadeMedida })}>
        {Object.entries(unidades).map(([id, nome]) => <option key={id} value={id}>{nome} ({id})</option>)}
      </select>
    </label>
    <label>Base do preço ({valor.unidade})
      <input inputMode="decimal" required value={valor.quantidadeBasePreco}
        onChange={e => alterar({ quantidadeBasePreco: e.target.value })}/>
    </label>
    <label>Passo de venda ({valor.unidade})
      <input inputMode="decimal" required value={valor.passoQuantidade}
        onChange={e => alterar({ passoQuantidade: e.target.value })}/>
    </label>
  </div>
}
