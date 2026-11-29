/**
 * Cabecera de arranque: el logo en bloques, con degradado por columna y sombra
 * desplazada, más las líneas de memoria que se miran justo después.
 *
 * Sin dependencias: los glifos son cinco filas de texto y el degradado se
 * calcula por columna en HSL. El color se apaga solo si la salida no es una
 * terminal, igual que el resto del log.
 *
 *   ARRANCANDO…
 *   ██████ ██████ ██████ ██  ██ ██  ██ ██████
 *   ...
 */
import v8 from 'node:v8'

const ALTO = 5

/**
 * El color se decide en cada llamada, no al importar: así el banner respeta
 * `NO_COLOR` / `FORCE_COLOR` aunque el módulo ya esté cargado por el logger.
 */
function hayColor() {
  return !process.env.NO_COLOR && (process.stdout.isTTY || !!process.env.FORCE_COLOR)
}

/** Glifos de 5 filas. `#` es bloque encendido; el resto, hueco. */
const GLIFOS = {
  A: ['#####', '#   #', '#####', '#   #', '#   #'],
  B: ['#### ', '#   #', '#### ', '#   #', '#### '],
  C: ['#####', '#    ', '#    ', '#    ', '#####'],
  D: ['#### ', '#   #', '#   #', '#   #', '#### '],
  E: ['#####', '#    ', '#### ', '#    ', '#####'],
  F: ['#####', '#    ', '#### ', '#    ', '#    '],
  G: ['#####', '#    ', '# ###', '#   #', '#####'],
  H: ['#   #', '#   #', '#####', '#   #', '#   #'],
  I: ['#####', '  #  ', '  #  ', '  #  ', '#####'],
  J: ['#####', '    #', '    #', '#   #', '#####'],
  K: ['#   #', '#  # ', '###  ', '#  # ', '#   #'],
  L: ['#    ', '#    ', '#    ', '#    ', '#####'],
  M: ['#   #', '## ##', '# # #', '#   #', '#   #'],
  N: ['#   #', '##  #', '# # #', '#  ##', '#   #'],
  O: ['#####', '#   #', '#   #', '#   #', '#####'],
  P: ['#### ', '#   #', '#### ', '#    ', '#    '],
  Q: ['#####', '#   #', '# # #', '#  # ', '#### '],
  R: ['#### ', '#   #', '#### ', '#  # ', '#   #'],
  S: ['#####', '#    ', '#####', '    #', '#####'],
  T: ['#####', '  #  ', '  #  ', '  #  ', '  #  '],
  U: ['#   #', '#   #', '#   #', '#   #', '#####'],
  V: ['#   #', '#   #', '#   #', ' # # ', '  #  '],
  W: ['#   #', '#   #', '# # #', '## ##', '#   #'],
  X: ['#   #', ' # # ', '  #  ', ' # # ', '#   #'],
  Y: ['#   #', ' # # ', '  #  ', '  #  ', '  #  '],
  Z: ['#####', '   # ', '  #  ', ' #   ', '#####'],
  0: ['#####', '#   #', '#   #', '#   #', '#####'],
  1: ['  #  ', ' ##  ', '  #  ', '  #  ', '#####'],
  2: ['#####', '    #', '#####', '#    ', '#####'],
  3: ['#####', '    #', '#####', '    #', '#####'],
  4: ['#   #', '#   #', '#####', '    #', '    #'],
  5: ['#####', '#    ', '#####', '    #', '#####'],
  6: ['#####', '#    ', '#####', '#   #', '#####'],
  7: ['#####', '    #', '   # ', '  #  ', '  #  '],
  8: ['#####', '#   #', '#####', '#   #', '#####'],
  9: ['#####', '#   #', '#####', '    #', '#####'],
  '.': [' ', ' ', ' ', ' ', '#'],
  '-': ['   ', '   ', '###', '   ', '   '],
  ' ': ['  ', '  ', '  ', '  ', '  '],
}

const VACIO = GLIFOS[' ']

/** HSL a RGB, h en grados, s y l en 0..1 */
function hslARgb(h, s, l) {
  const c = (1 - Math.abs(2 * l - 1)) * s
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = l - c / 2
  const [r, g, b] =
    h < 60 ? [c, x, 0] :
    h < 120 ? [x, c, 0] :
    h < 180 ? [0, c, x] :
    h < 240 ? [0, x, c] :
    h < 300 ? [x, 0, c] :
    [c, 0, x]
  return [r, g, b].map((v) => Math.round((v + m) * 255))
}

/** Color truecolor; si la salida no es terminal, texto pelado */
function pintar(texto, [r, g, b]) {
  return hayColor() ? `\x1b[38;2;${r};${g};${b}m${texto}\x1b[0m` : texto
}

/**
 * Arma la matriz del texto. Devuelve filas de celdas: 0 vacío, 1 sombra, 2
 * cuerpo.
 *
 * La sombra se desplaza solo a la derecha, y una fila extra al pie. Desplazarla
 * también hacia abajo llenaría los huecos de las letras: la fila de arriba de
 * una B es maciza, así que su sombra cae justo dentro del contador y la letra
 * se cierra. A la derecha el contador sobrevive y la pieza igual se lee con
 * volumen.
 */
export function matriz(texto) {
  const limpio = String(texto || '').toUpperCase()
  let ancho = 0
  for (const ch of limpio) ancho += (GLIFOS[ch] || VACIO)[0].length + 1
  ancho = Math.max(1, ancho - 1)

  const filas = ALTO + 1
  const columnas = ancho + 1
  const celdas = Array.from({ length: filas }, () => new Array(columnas).fill(0))

  // Cuerpo
  let x = 0
  for (const ch of limpio) {
    const glifo = GLIFOS[ch] || VACIO
    for (let f = 0; f < ALTO; f++) {
      for (let c = 0; c < glifo[f].length; c++) {
        if (glifo[f][c] === '#') celdas[f][x + c] = 2
      }
    }
    x += glifo[0].length + 1
  }

  // Sombra: una columna a la derecha del cuerpo, más la fila de abajo
  for (let f = 0; f < ALTO; f++) {
    for (let c = 0; c < ancho; c++) {
      if (celdas[f][c] !== 2) continue
      if (c + 1 < columnas && celdas[f][c + 1] === 0) celdas[f][c + 1] = 1
      if (f === ALTO - 1 && celdas[ALTO][c + 1] === 0) celdas[ALTO][c + 1] = 1
    }
  }

  return celdas
}

/**
 * Convierte el texto en líneas ya pintadas con el degradado.
 *
 * Paleta de Beerus: violeta profundo, amatista, orquídea y magenta, el rango
 * del aura de destrucción. El oro queda para los detalles — sus ojos — no para
 * el bloque principal.
 *
 * @param {string} texto
 * @param {{inicio?: number, fin?: number, saturacion?: number}} [opciones]
 * @returns {string[]} una línea por fila
 */
export function letrasGrandes(texto, { inicio = 264, fin = 318, saturacion = 0.78 } = {}) {
  const celdas = matriz(texto)
  const ancho = celdas[0].length
  const cuerpo = []
  const sombra = []

  for (let c = 0; c < ancho; c++) {
    const t = ancho > 1 ? c / (ancho - 1) : 0
    const tono = inicio + (fin - inicio) * t
    cuerpo.push(hslARgb(tono, saturacion, 0.68))
    sombra.push(hslARgb(tono, 0.55, 0.26))
  }

  return celdas.map((fila) => {
    let salida = ''
    let actual = null
    let trozo = ''
    let cuerpoActual = true

    const cerrar = () => {
      if (trozo && actual) salida += pintar(trozo, actual)
      trozo = ''
    }

    for (let c = 0; c < ancho; c++) {
      const celda = fila[c]
      if (celda === 0) {
        cerrar()
        salida += ' '
        continue
      }
      const esCuerpo = celda === 2
      const color = esCuerpo ? cuerpo[c] : sombra[c]
      const clave = color.join(',')
      if (actual && (actual.join(',') !== clave || esCuerpo !== cuerpoActual)) cerrar()
      actual = color
      cuerpoActual = esCuerpo
      trozo += esCuerpo ? '█' : '▓'
    }
    cerrar()
    return salida.replace(/\s+$/, '')
  })
}

/** Texto espaciado para la línea fina de arriba */
export function espaciado(texto, separacion = ' ') {
  return String(texto || '').toUpperCase().split('').join(separacion)
}

/** MB con un decimal en GB cuando pasa de 1024 MB */
function tamaño(mb) {
  return mb >= 1024 ? `${(mb / 1024).toFixed(2)}GB` : `${Math.round(mb)}MB`
}

/**
 * Foto de la memoria del proceso: la que se mira al arrancar para saber si el
 * hosting le dio aire o si ya viene apretado.
 *
 * @returns {{rss: string, heap: string, heapPorcentaje: number, limite: string}}
 */
export function datosRam() {
  const uso = process.memoryUsage()
  const limiteBytes = v8.getHeapStatistics().heap_size_limit

  const rssMb = uso.rss / 1024 / 1024
  const usadoMb = uso.heapUsed / 1024 / 1024
  const totalMb = uso.heapTotal / 1024 / 1024
  const limiteMb = limiteBytes / 1024 / 1024
  const porcentaje = totalMb > 0 ? (usadoMb / totalMb) * 100 : 0

  return {
    rss: `${tamaño(rssMb)} (${Math.round(rssMb)}MB)`,
    heap: `${tamaño(usadoMb)} / ${tamaño(totalMb)} (${porcentaje.toFixed(1)}%)`,
    heapPorcentaje: porcentaje,
    limite: `${tamaño(limiteMb)} (${Math.round(limiteMb)}MB)`,
  }
}

/** Punto de color que abre cada línea de estado */
export function marca(tono) {
  return hayColor() ? `\x1b[38;2;${tono}m■\x1b[0m` : '■'
}

const ORO = '236,196,92'
const ORQUIDEA = '214,140,255'
const AMATISTA = '160,118,245'

/**
 * Bloque completo de arranque, listo para imprimir línea a línea.
 *
 * @param {{nombre: string, version?: string, prefijos?: string, extra?: string[]}} datos
 * @returns {string[]}
 */
export function bloqueArranque({ nombre, version = '', prefijos = '', extra = [] }) {
  const lineas = ['']

  // Línea fina arriba, como el "ESPERANDO…" del original
  const aviso = espaciado('arrancando', ' ')
  lineas.push(`  ${pintar(aviso, [176, 132, 232])}`)

  const palabras = String(nombre || 'BEERUS').toUpperCase().split(/\s+/).filter(Boolean)
  // Dos líneas grandes: el nombre en la primera, el resto en la segunda
  const primera = palabras[0] || 'BEERUS'
  const segunda = palabras.slice(1).join(' ') || 'BOT'

  for (const fila of letrasGrandes(primera, { inicio: 262, fin: 312 })) lineas.push(`  ${fila}`)
  for (const fila of letrasGrandes(segunda, { inicio: 312, fin: 268 })) lineas.push(`  ${fila}`)

  if (version) {
    const v = version.replace(/^v/i, '')
    lineas.push('')
    // El número de versión en oro: el único detalle cálido de la cabecera
    for (const fila of letrasGrandes(`V${v}`, { inicio: 38, fin: 52, saturacion: 0.72 })) {
      lineas.push(`  ${fila}`)
    }
  }

  const ram = datosRam()
  lineas.push('')
  lineas.push(`  ${marca(ORO)} RAM servidor: ${ram.rss}`)
  lineas.push(`  ${marca(ORQUIDEA)} Heap: ${ram.heap}`)
  lineas.push(`  ${marca(AMATISTA)} Límite de heap: ${ram.limite}`)
  if (prefijos) lineas.push(`  ${marca(ORO)} Prefijos: ${prefijos}`)

  for (const linea of extra) lineas.push(`  ${marca(AMATISTA)} ${linea}`)

  return lineas
}

export default { bloqueArranque, letrasGrandes, datosRam, matriz, espaciado, marca }
