// Preserva sequências compostas, tons de pele, bandeiras e teclas numéricas.
const emojiInicial = /^(?:\p{Regional_Indicator}{2}|[#*0-9]\uFE0F?\u20E3|\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)/u
const separadores = /^(?:\s|\u200B|\uFE0F)+/u

export function identificarProduto(nome: string) {
  // Descarta o carrinho legado mesmo quando veio gravado no nome.
  const texto = nome.normalize('NFC').replace(/\u{1F6D2}/gu, '').replace(separadores, '').trimEnd()
  const emoji = texto.match(emojiInicial)?.[0]
  if (emoji) return { emoji, titulo: texto.slice(emoji.length).replace(separadores, '') }

  const letras = texto.match(/\p{L}/gu) ?? texto.match(/\p{N}/gu)
  const monograma = letras?.slice(0, 2).join('').toLocaleUpperCase('pt-BR') ?? 'P'
  return { monograma, titulo: texto || 'Produto' }
}
