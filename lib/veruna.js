/**
 * Cache de mensajes de ver una vez.
 *
 * Un mensaje de ver una vez se abre una sola vez y el archivo se va con esa
 * apertura: la URL vence, y la copia que viaja dentro de la cita no siempre
 * trae el archivo — WhatsApp puede mandar el sobre con el `stanzaId` y nada
 * más. Descargarlo cuando llega `.revelar` llega tarde la mitad de las veces.
 *
 * Por eso el archivo se baja al recibirlo y se guarda con las dos cosas que la
 * cita sí conserva: el id del mensaje y el `fileSha256`. El contenido se
 * escribe una sola vez, con el hash del propio archivo, y cada clave deja un
 * `ref-<clave>` apuntando a ese hash. Así dos claves no cuestan dos copias.
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { normalizeMessageContent } from '@whiskeysockets/baileys'
import { descargarMedia } from './multimedia.js'
import { log } from './logger.js'

const DIR = path.join(process.cwd(), 'data', 'ver-una-vez')

/** Cuántos archivos se guardan antes de empezar a borrar los más viejos */
const MAX_ENTRADAS = 80
/** Un video de ver una vez más pesado que esto no se guarda */
const TOPE_BYTES = 32 * 1024 * 1024
/** Lo que no se abrió en un día ya no se va a abrir */
const TTL_MS = 24 * 60 * 60 * 1000

/** Índice en memoria: clave → metadatos. El archivo vive en disco. */
const indice = new Map()

/** Los bytes de protobuf, en hex. Acepta Buffer, Uint8Array y array plano. */
function aHex(valor) {
  if (!valor) return null
  if (Buffer.isBuffer(valor)) return valor.toString('hex')
  if (valor instanceof Uint8Array) return Buffer.from(valor).toString('hex')
  if (typeof valor === 'string') return valor
  if (Array.isArray(valor?.data)) return Buffer.from(valor.data).toString('hex')
  return null
}

/** Nombre de archivo seguro para una clave (`sha:abc` → `sha_abc`) */
function claveSegura(clave) {
  return String(clave).replace(/[^A-Za-z0-9_-]/g, '_')
}

/**
 * Busca la multimedia de ver una vez dentro de un contenido ya normalizado.
 *
 * `normalizeMessageContent` desenvuelve `viewOnceMessage*` y deja el mensaje
 * interior, que es donde vive el flag. Se miran los dos lados igual: hay
 * clientes que mandan el flag sin envoltorio.
 *
 * @returns {{tipo: 'image'|'video', media: object}|null}
 */
export function verUnaVezEn(contenido) {
  if (!contenido || typeof contenido !== 'object') return null

  for (const [campo, tipo] of [
    ['imageMessage', 'image'],
    ['videoMessage', 'video'],
  ]) {
    const media = contenido[campo]
    if (!media || typeof media !== 'object') continue
    if (!media.viewOnce) continue
    return { tipo, media }
  }

  return null
}

/** Igual que `verUnaVezEn`, pero acepta un mensaje completo o su contenido */
export function verUnaVezDe(mensaje) {
  const contenido = normalizeMessageContent(mensaje?.message ?? mensaje)
  return verUnaVezEn(contenido)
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
      tipo: meta.tipo === 'video' ? 'video' : 'image',
      mimetype: typeof meta.mimetype === 'string' ? meta.mimetype : 'image/jpeg',
      bytes: Number(meta.bytes) || 0,
      fecha: Number(meta.fecha) || 0,
    }
  } catch {
    return null
  }
}

/**
 * Devuelve el contenido guardado para la primera clave que exista.
 *
 * @returns {Promise<{buffer: Buffer, tipo: 'image'|'video', mimetype: string}|null>}
 */
export async function buscarVerUnaVez(claves = []) {
  for (const clave of claves) {
    if (!clave) continue

    let guardado = indice.get(clave)

    if (!guardado) {
      const ref = await fsp.readFile(path.join(DIR, `ref-${claveSegura(clave)}`), 'utf8').catch(() => null)
      const hash = String(ref || '').trim()
      if (!/^[a-f0-9]{64}$/.test(hash)) continue

      const meta = await leerMeta(hash)
      if (!meta) continue

      guardado = { hash, ...meta }
      indice.set(clave, guardado)
    }

    const buffer = await fsp.readFile(path.join(DIR, `${guardado.hash}.bin`)).catch(() => null)
    if (buffer?.length) return { ...guardado, buffer }

    // El archivo se borró por edad o por poda: la referencia ya no sirve
    indice.delete(clave)
    await fsp.unlink(path.join(DIR, `ref-${claveSegura(clave)}`)).catch(() => {})
  }

  return null
}

/** Guarda el contenido una vez y una referencia por cada clave */
export async function guardarVerUnaVez(claves, { buffer, tipo, mimetype }) {
  if (!buffer?.length || !claves.length) return

  const hash = createHash('sha256').update(buffer).digest('hex')
  const meta = {
    tipo: tipo === 'video' ? 'video' : 'image',
    mimetype: mimetype || (tipo === 'video' ? 'video/mp4' : 'image/jpeg'),
    bytes: buffer.length,
    fecha: Date.now(),
  }

  try {
    await fsp.mkdir(DIR, { recursive: true })
    await fsp.writeFile(path.join(DIR, `${hash}.bin`), buffer)
    await fsp.writeFile(path.join(DIR, `${hash}.json`), JSON.stringify(meta))

    for (const clave of claves) {
      indice.set(clave, { hash, ...meta })
      await fsp.writeFile(path.join(DIR, `ref-${claveSegura(clave)}`), hash)
    }

    while (indice.size > MAX_ENTRADAS) {
      indice.delete(indice.keys().next().value)
    }

    podar().catch(() => {})
  } catch (err) {
    log.aviso(`ver-una-vez · no se pudo guardar: ${err?.message || err}`)
  }
}

/** Deja los MAX_ENTRADAS más nuevos y borra lo que pasó el día */
async function podar() {
  const nombres = await fsp.readdir(DIR).catch(() => null)
  if (!nombres?.length) return

  const ahora = Date.now()
  const contenidos = []

  for (const nombre of nombres) {
    if (!nombre.endsWith('.bin')) continue
    const ruta = path.join(DIR, nombre)
    const info = await fsp.stat(ruta).catch(() => null)
    if (!info) continue

    if (ahora - info.mtimeMs > TTL_MS) {
      await fsp.unlink(ruta).catch(() => {})
      await fsp.unlink(ruta.replace(/\.bin$/, '.json')).catch(() => {})
      continue
    }

    contenidos.push({ hash: nombre.replace(/\.bin$/, ''), fecha: info.mtimeMs })
  }

  contenidos.sort((a, b) => b.fecha - a.fecha)
  const sobran = contenidos.slice(MAX_ENTRADAS)

  for (const { hash } of sobran) {
    await fsp.unlink(path.join(DIR, `${hash}.bin`)).catch(() => {})
    await fsp.unlink(path.join(DIR, `${hash}.json`)).catch(() => {})
  }

  const vivos = new Set(contenidos.slice(0, MAX_ENTRADAS).map((c) => c.hash))

  // Referencias huérfanas: apuntan a un contenido que ya no está
  for (const nombre of nombres) {
    if (!nombre.startsWith('ref-')) continue
    const ruta = path.join(DIR, nombre)
    const hash = String(await fsp.readFile(ruta, 'utf8').catch(() => '')).trim()
    if (!vivos.has(hash)) await fsp.unlink(ruta).catch(() => {})
  }
}

/**
 * Baja y guarda el ver una vez apenas llega.
 *
 * Se llama por cada mensaje recibido y vuelve enseguida cuando el mensaje no es
 * de ver una vez: solo hace trabajo el que interesa.
 *
 * @returns {Promise<boolean>} true si quedó guardado
 */
export async function capturarVerUnaVez(sock, msg) {
  const hallado = verUnaVezDe(msg?.message)
  if (!hallado) return false

  const { tipo, media } = hallado
  const claves = clavesDeVerUnaVez({ media, id: msg?.key?.id })
  if (!claves.length) return false

  // Ya está guardado: no se vuelve a bajar
  if (await buscarVerUnaVez(claves)) return true

  const peso = Number(media.fileLength) || 0
  if (peso > TOPE_BYTES) {
    log.aviso(`ver-una-vez · se saltea uno de ${(peso / 1048576).toFixed(1)} MB`)
    return false
  }

  try {
    const buffer = await descargarMedia(sock, msg)
    if (!buffer?.length) return false

    await guardarVerUnaVez(claves, { buffer, tipo, mimetype: media.mimetype })
    log.depuracion(
      `ver-una-vez · guardado ${tipo} de ${(buffer.length / 1024).toFixed(0)} KB · ${claves.join(' · ')}`
    )
    return true
  } catch (err) {
    log.aviso(`ver-una-vez · no se pudo bajar al recibir: ${err?.message || err}`)
    return false
  }
}

/** Borra todo lo guardado. Solo para las pruebas. */
export async function vaciarVerUnaVez() {
  indice.clear()
  await fsp.rm(DIR, { recursive: true, force: true }).catch(() => {})
}

/** La carpeta del cache, por si hay que mostrarla en un diagnóstico */
export const DIR_VER_UNA_VEZ = DIR

/** True si el archivo existe en disco (lo usa el diagnóstico) */
export function existeVerUnaVez(hash) {
  return Boolean(hash) && fs.existsSync(path.join(DIR, `${hash}.bin`))
}
