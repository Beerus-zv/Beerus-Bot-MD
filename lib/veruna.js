/**
 * Cache de mensajes de ver una vez.
 *
 * Un ver una vez se abre una sola vez y el archivo se va con esa apertura: la
 * URL vence, y la copia que viaja dentro de la cita casi nunca trae el archivo
 * — WhatsApp manda el sobre con el `stanzaId` y nada mas. Descargarlo cuando
 * llega `.revelar` llega tarde.
 *
 * Por eso se guardan dos cosas al recibirlo:
 *   - los bytes ya descifrados, que sobreviven a cualquier vencimiento;
 *   - el descriptor de la multimedia (`url`, `directPath`, `mediaKey`,
 *     `fileSha256`), por si el archivo no se pudo bajar en ese momento y hay
 *     que reintentar despues.
 *
 * El contenido se escribe una sola vez con el hash de los bytes, y cada clave
 * deja un `ref-<clave>` apuntando ahi. Asi dos claves no cuestan dos copias.
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { normalizeMessageContent } from '@whiskeysockets/baileys'
import { descargarMedia } from './multimedia.js'
import { log } from './logger.js'

const DIR = path.join(process.cwd(), 'data', 'ver-una-vez')

/** Cuantos archivos se guardan antes de empezar a borrar los mas viejos */
const MAX_ENTRADAS = 120
/** Un archivo de ver una vez mas pesado que esto no se guarda */
const TOPE_BYTES = 48 * 1024 * 1024
/** Lo que no se abrio en un dia ya no se va a abrir */
const TTL_MS = 24 * 60 * 60 * 1000
/** Un sobre puede envolver al mensaje varias veces; tope de recursion */
const MAX_PROFUNDIDAD = 8

/** Indice en memoria: clave -> metadatos. Los bytes viven en disco. */
const indice = new Map()

/**
 * Tipos que puede traer un mensaje de ver una vez.
 *
 * `ptvMessage` es el importante: WhatsApp manda los videos que se borran como
 * "photo-video", no como `videoMessage`. Sin esta clave un ver una vez de video
 * no se reconoce y el comando lo rechaza.
 */
const TIPOS_MEDIA = [
  'imageMessage',
  'videoMessage',
  'ptvMessage',
  'audioMessage',
  'documentMessage',
]

/** Claves que solo envuelven: no cuentan como senal de ver una vez */
const CLAVES_NEUTRAS = new Set([
  'message',
  'messageContextInfo',
  'ephemeralMessage',
  'documentWithCaptionMessage',
])

const esObjeto = (v) =>
  Boolean(v) && typeof v === 'object' && !Buffer.isBuffer(v) && !(v instanceof Uint8Array)

/** Un media sirve si trae con que bajarse o si esta marcado como ver una vez */
function tieneDatos(media) {
  return (
    esObjeto(media) &&
    Boolean(
      media.url ||
        media.directPath ||
        media.mediaKey ||
        media.fileSha256 ||
        media.fileEncSha256 ||
        media.viewOnce === true
    )
  )
}

/** Los bytes de protobuf, en hex. Acepta Buffer, Uint8Array y array plano. */
function aHex(valor) {
  if (!valor) return null
  if (Buffer.isBuffer(valor)) return valor.toString('hex')
  if (valor instanceof Uint8Array) return Buffer.from(valor).toString('hex')
  if (typeof valor === 'string') return valor
  if (Array.isArray(valor?.data)) return Buffer.from(valor.data).toString('hex')
  return null
}

/** Nombre de archivo seguro para una clave (`sha:abc` -> `sha_abc`) */
function claveSegura(clave) {
  return String(clave).replace(/[^A-Za-z0-9_-]/g, '_')
}

/**
 * Busca la multimedia de ver una vez dentro de un contenido, a cualquier
 * profundidad.
 *
 * El mensaje puede venir suelto (`imageMessage` con `viewOnce`), envuelto en
 * `viewOnceMessage*`, o mas adentro todavia dentro de un `ephemeralMessage` o
 * un `documentWithCaptionMessage`. Se recorre entero en vez de mirar solo el
 * primer nivel: mirar el primer nivel es lo que dejaba afuera los videos.
 *
 * @returns {{tipo: string, media: object, viewOnce: boolean, descargable: boolean}|null}
 */
export function buscarMedia(nodo, profundidad = 0, envuelto = false) {
  if (!esObjeto(nodo) || profundidad > MAX_PROFUNDIDAD) return null

  for (const tipo of TIPOS_MEDIA) {
    if (tieneDatos(nodo[tipo])) {
      const media = nodo[tipo]
      return {
        tipo,
        media,
        viewOnce: envuelto || media.viewOnce === true,
        descargable: Boolean(media.url || media.directPath),
      }
    }
  }

  for (const clave of Object.keys(nodo)) {
    const hijo = nodo[clave]
    if (!esObjeto(hijo)) continue
    const encontrado = buscarMedia(hijo, profundidad + 1, envuelto || !CLAVES_NEUTRAS.has(clave))
    if (encontrado) return encontrado
  }

  return null
}

/** Igual que `buscarMedia`, pero normalizando antes el envoltorio de Baileys */
export function verUnaVezEn(contenido) {
  if (!esObjeto(contenido)) return null
  return buscarMedia(contenido, 0, false)
}

/** Acepta un mensaje completo (`{ key, message }`) o directamente su contenido */
export function verUnaVezDe(mensaje) {
  const contenido = normalizeMessageContent(mensaje?.message ?? mensaje)
  return verUnaVezEn(contenido)
}

/** Nombre de tipo que entiende `downloadContentFromMessage` */
export function tipoDescarga(tipo) {
  if (tipo === 'ptvMessage') return 'video'
  return String(tipo || '').replace(/Message$/i, '')
}

/**
 * Claves con las que se puede encontrar un ver una vez: el hash del archivo y
 * el id del mensaje. Cualquiera de las dos alcanza.
 */
export function clavesDeVerUnaVez({ media, id } = {}) {
  const claves = []
  const hash = aHex(media?.fileSha256)
  if (hash) claves.push(`sha:${hash}`)
  if (id) claves.push(`id:${id}`)
  return claves
}

/** Lee el sidecar de metadatos de un contenido guardado */
async function leerMeta(hash) {
  try {
    const crudo = await fsp.readFile(path.join(DIR, `${hash}.json`), 'utf8')
    const meta = JSON.parse(crudo)
    if (!meta || typeof meta !== 'object') return null
    return {
      tipo: TIPOS_MEDIA.includes(meta.tipo) ? meta.tipo : 'imageMessage',
      mimetype: typeof meta.mimetype === 'string' ? meta.mimetype : '',
      bytes: Number(meta.bytes) || 0,
      fecha: Number(meta.fecha) || 0,
      // El descriptor se guarda para reintentar la descarga si los bytes no
      // llegaron a bajarse en el momento de recibir el mensaje
      descriptor: esObjeto(meta.descriptor) ? meta.descriptor : null,
    }
  } catch {
    return null
  }
}

/**
 * Devuelve lo guardado para la primera clave que exista.
 *
 * @returns {Promise<{buffer: Buffer|null, tipo: string, mimetype: string, descriptor: object|null}|null>}
 */
export async function buscarVerUnaVez(claves = []) {
  for (const clave of claves) {
    if (!clave) continue

    let guardado = indice.get(clave)

    if (!guardado) {
      const ref = await fsp
        .readFile(path.join(DIR, `ref-${claveSegura(clave)}`), 'utf8')
        .catch(() => null)
      const hash = String(ref || '').trim()
      if (!/^[a-f0-9]{64}$/.test(hash)) continue

      const meta = await leerMeta(hash)
      if (!meta) continue

      guardado = { hash, ...meta }
      indice.set(clave, guardado)
    }

    const buffer = await fsp.readFile(path.join(DIR, `${guardado.hash}.bin`)).catch(() => null)

    // Sin bytes pero con descriptor igual sirve: se puede reintentar la baja
    if (buffer?.length) return { ...guardado, buffer }
    if (guardado.descriptor?.url || guardado.descriptor?.directPath) {
      return { ...guardado, buffer: null }
    }

    // La referencia ya no sirve: el archivo se borro por edad o por poda
    indice.delete(clave)
    await fsp.unlink(path.join(DIR, `ref-${claveSegura(clave)}`)).catch(() => {})
  }

  return null
}

/** Guarda el contenido una vez y una referencia por cada clave */
export async function guardarVerUnaVez(claves, { buffer, tipo, mimetype, descriptor = null }) {
  if (!claves?.length) return false

  const conBytes = Boolean(buffer?.length)
  // Sin bytes y sin descriptor no hay nada que guardar
  if (!conBytes && !descriptor) return false

  const hash = conBytes
    ? createHash('sha256').update(buffer).digest('hex')
    : createHash('sha256').update(`${tipo}:${claves.join('|')}`).digest('hex')

  const meta = {
    tipo: TIPOS_MEDIA.includes(tipo) ? tipo : 'imageMessage',
    mimetype: mimetype || '',
    bytes: conBytes ? buffer.length : 0,
    fecha: Date.now(),
    descriptor: descriptor || null,
  }

  try {
    await fsp.mkdir(DIR, { recursive: true })
    if (conBytes) await fsp.writeFile(path.join(DIR, `${hash}.bin`), buffer)
    await fsp.writeFile(path.join(DIR, `${hash}.json`), JSON.stringify(meta))

    for (const clave of claves) {
      indice.set(clave, { hash, ...meta })
      await fsp.writeFile(path.join(DIR, `ref-${claveSegura(clave)}`), hash)
    }

    while (indice.size > MAX_ENTRADAS) {
      indice.delete(indice.keys().next().value)
    }

    podar().catch(() => {})
    return true
  } catch (err) {
    log.aviso(`ver-una-vez · no se pudo guardar: ${err?.message || err}`)
    return false
  }
}

/** Deja los MAX_ENTRADAS mas nuevos y borra lo que paso el dia */
async function podar() {
  const nombres = await fsp.readdir(DIR).catch(() => null)
  if (!nombres?.length) return

  const ahora = Date.now()
  const vivos = []

  for (const nombre of nombres) {
    if (!nombre.endsWith('.json')) continue
    const ruta = path.join(DIR, nombre)
    const info = await fsp.stat(ruta).catch(() => null)
    if (!info) continue

    const hash = nombre.replace(/\.json$/, '')

    if (ahora - info.mtimeMs > TTL_MS) {
      await fsp.unlink(ruta).catch(() => {})
      await fsp.unlink(path.join(DIR, `${hash}.bin`)).catch(() => {})
      continue
    }

    vivos.push({ hash, fecha: info.mtimeMs })
  }

  vivos.sort((a, b) => b.fecha - a.fecha)
  const quedan = new Set(vivos.slice(0, MAX_ENTRADAS).map((v) => v.hash))

  for (const { hash } of vivos.slice(MAX_ENTRADAS)) {
    await fsp.unlink(path.join(DIR, `${hash}.bin`)).catch(() => {})
    await fsp.unlink(path.join(DIR, `${hash}.json`)).catch(() => {})
  }

  // Referencias huerfanas: apuntan a un contenido que ya no esta
  for (const nombre of nombres) {
    if (!nombre.startsWith('ref-')) continue
    const ruta = path.join(DIR, nombre)
    const hash = String(await fsp.readFile(ruta, 'utf8').catch(() => '')).trim()
    if (!quedan.has(hash)) await fsp.unlink(ruta).catch(() => {})
  }
}

/**
 * Que mensajes cuentan como candidatos.
 *
 * `key.isViewOnce` lo pone Baileys al ver el nodo `<unavailable type=view_once>`
 * del sobre y llega antes que cualquier otra senal, asi que se acepta aunque el
 * contenido todavia no tenga el flag adentro.
 *
 * La senal tiene que ser de ver una vez de verdad. Antes alcanazaba con que la
 * multimedia se pudiera descargar (`url` o `directPath`), y eso es cualquier
 * foto, video, audio o documento normal: el bot bajaba a disco TODO lo que
 * llegaba al chat y lo guardaba en el cache, antes incluso de saber si el
 * mensaje era un comando. Una foto de 5 MB en un grupo se descargaba una vez
 * por cada mensaje que la citaba.
 */
export function esCandidatoVerUnaVez(msg) {
  if (!msg?.message) return false
  if (msg.key?.isViewOnce === true) return true

  const contenido = msg.message
  if (
    contenido.viewOnceMessage ||
    contenido.viewOnceMessageV2 ||
    contenido.viewOnceMessageV2Extension
  ) {
    return true
  }

  const hallado = buscarMedia(normalizeMessageContent(contenido), 0, false)
  return Boolean(hallado?.viewOnce)
}

/**
 * Baja y guarda el ver una vez apenas llega.
 *
 * Se llama por cada mensaje recibido y vuelve enseguida cuando el mensaje no es
 * de ver una vez: solo hace trabajo el que interesa.
 *
 * @returns {Promise<boolean>} true si quedo guardado
 */
export async function capturarVerUnaVez(sock, msg) {
  if (!esCandidatoVerUnaVez(msg)) return false

  const contenido = normalizeMessageContent(msg.message)
  const hallado = buscarMedia(contenido, 0, false)
  if (!hallado) return false

  const { tipo, media } = hallado
  const claves = clavesDeVerUnaVez({ media, id: msg?.key?.id })
  if (!claves.length) return false

  // Ya esta guardado con bytes: no se vuelve a bajar
  const previo = await buscarVerUnaVez(claves)
  if (previo?.buffer?.length) return true

  const peso = Number(media.fileLength) || 0
  if (peso > TOPE_BYTES) {
    log.aviso(`ver-una-vez · se saltea uno de ${(peso / 1048576).toFixed(1)} MB`)
    return false
  }

  // El descriptor se guarda con la clave aunque la descarga falle: la cita
  // nunca lo trae y es lo unico que permite reintentar despues.
  const descriptor = { ...media }
  if (descriptor.mediaKey && !Buffer.isBuffer(descriptor.mediaKey)) {
    descriptor.mediaKey = Buffer.from(descriptor.mediaKey)
  }

  let buffer = null
  try {
    buffer = await descargarMedia(sock, { key: msg.key, message: contenido })
  } catch (err) {
    log.aviso(`ver-una-vez · no se pudo bajar al recibir: ${err?.message || err}`)
  }

  const guardado = await guardarVerUnaVez(claves, {
    buffer,
    tipo,
    mimetype: media.mimetype,
    descriptor,
  })

  if (guardado) {
    log.depuracion(
      `ver-una-vez · ${buffer?.length ? `guardado ${tipo}` : `solo descriptor ${tipo}`} · ${claves.join(' · ')}`
    )
  }

  return guardado
}

/** Bytes del media guardado, en caso de que se hayan bajado */
export async function bufferVerUnaVez(claves = []) {
  const guardado = await buscarVerUnaVez(claves)
  return guardado?.buffer ?? null
}

/** Borra todo lo guardado. Solo para las pruebas. */
export async function vaciarVerUnaVez() {
  indice.clear()
  await fsp.rm(DIR, { recursive: true, force: true }).catch(() => {})
}

/** La carpeta del cache, por si hay que mostrarla en un diagnostico */
export const DIR_VER_UNA_VEZ = DIR

/** True si el archivo existe en disco (lo usa el diagnostico) */
export function existeVerUnaVez(hash) {
  return Boolean(hash) && fs.existsSync(path.join(DIR, `${hash}.bin`))
}




