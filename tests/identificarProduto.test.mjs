import test from 'node:test'
import assert from 'node:assert/strict'
import { identificarProduto } from '../src/utils/identificarProduto.ts'

test('vitrine separa a flor do título e preserva emojis compostos', () => {
  assert.deepEqual(identificarProduto('🌷 Amensia'), { emoji: '🌷', titulo: 'Amensia' })
  assert.deepEqual(identificarProduto('🌹 Papaya'), { emoji: '🌹', titulo: 'Papaya' })
  assert.deepEqual(identificarProduto(' \u200b🌹\uFE0F \uFE0F Papaya'), { emoji: '🌹\uFE0F', titulo: 'Papaya' })
  assert.deepEqual(identificarProduto('👩🏽‍🍳 Prato'), { emoji: '👩🏽‍🍳', titulo: 'Prato' })
})

test('vitrine descarta carrinho legado e usa iniciais sem emoji', () => {
  assert.deepEqual(identificarProduto('\u{1F6D2} 🌷 Amensia'), { emoji: '🌷', titulo: 'Amensia' })
  assert.deepEqual(identificarProduto('\u{1F6D2} Grão'), { monograma: 'GR', titulo: 'Grão' })
  assert.deepEqual(identificarProduto('Papaya'), { monograma: 'PA', titulo: 'Papaya' })
  assert.deepEqual(identificarProduto('Á'), { monograma: 'Á', titulo: 'Á' })
})
