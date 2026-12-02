/**
 * Azar compartido.
 *
 * La misma baraja de Fisher-Yates estaba copiada en seis archivos
 * (`interacciones.js`, `nsfw.js`, `nsfw-interaccion.js`, `rule34.js`,
 * `juegos.js`, `uno.js`). Cuatro de las copias eran byte por byte idénticas.
 * Una sola versión, importada, para que un arreglo acá valga en todos lados.
 */

/** Baraja una lista sin tocar la original (Fisher-Yates, copia nueva) */
export function barajar(lista) {
  const copia = [...lista]
  for (let i = copia.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[copia[i], copia[j]] = [copia[j], copia[i]]
  }
  return copia
}

/** Elegir un elemento al azar, o null si la lista está vacía */
export function unoAlAzar(lista) {
  if (!lista?.length) return null
  return lista[Math.floor(Math.random() * lista.length)]
}
