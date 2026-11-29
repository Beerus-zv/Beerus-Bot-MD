/**
 * Reconocimiento del owner del bot (Beerus_zv).
 *
 * En grupos el remitente puede llegar como JID LID (p.ej. '1668...:5@lid'),
 * sin el numero de telefono. Baileys guarda el mapeo LID <-> numero en el
 * store de la sesion, y aqui se lee para resolver quien es el owner.
 *
 * El store puede ser SQLite (`auth_info/sesion.sqlite`, el que usa este bot)
 * o el formato viejo de un archivo por llave (`lid-mapping-<PN>.json`). Se
 * consultan los dos: el SQLite primero y el archivo como respaldo, para que
 * una sesion migrada siga resolviendo el LID aunque el mapeo sea viejo.
 */
import fs from 'fs'
import path from 'path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'url'
import { jidUsuario } from './grupo.js'
import { AUTH_DIR } from '../config.js'

/** Numero telefonico del owner, sin '+' ni '@s.whatsapp.net'. */
export const OWNER_NUM = '573208089136'

/**
 * LIDs del owner conocidos, resueltos desde la carpeta de sesion.
 * La clave `lid-mapping` guarda `<PN> -> LID` y `<LID>_reverse -> PN`.
 */
let lidsOwner = []
let leidoEn = 0
const TTL = 30000 // relee como mucho cada 30s (el mapeo puede crecer)

/**
 * LIDs resueltos en caliente y que no pueden perderse al refrescar.
 *
 * `refrescarLidsOwner` rearma la lista desde el store cada 30 s; lo aprendido
 * por `registrarLidOwner` vive aparte para que ese refresco no lo borre.
 */
const lidsAprendidos = new Set()

const ARCHIVO_SESION = 'sesion.sqlite'
let baseSesion = null

function carpetaSesion() {
  const aqui = path.dirname(fileURLToPath(import.meta.url))
  const rel = path.resolve(aqui, '..', AUTH_DIR)
  if (fs.existsSync(rel)) return rel
  return path.resolve(process.cwd(), AUTH_DIR)
}

/**
 * Conexion de solo lectura a la base de la sesion.
 *
 * Se abre una vez y se reutiliza: es lectura sobre un archivo que otro proceso
 * (o este mismo) mantiene en WAL, y una conexion nueva por mensaje en un grupo
 * activo cuesta mas que la consulta. Si el archivo todavia no existe se
 * devuelve null y el que llama cae al formato de archivos.
 */
function baseSesionLectura() {
  if (baseSesion) return baseSesion
  const archivo = path.join(carpetaSesion(), ARCHIVO_SESION)
  if (!fs.existsSync(archivo)) return null
  try {
    baseSesion = new DatabaseSync(archivo, { readOnly: true })
  } catch {
    baseSesion = null
  }
  return baseSesion
}

/** Misma transformacion de id que usa lib/auth-state.js al guardar */
function fijarId(id) {
  return String(id).replace(/\//g, '__').replace(/:/g, '-')
}

/**
 * Lee una clave del store de Baileys. Cadena vacia si no existe.
 * Los valores se guardan como JSON (`"573..."`), igual que el multi-archivo.
 */
function claveSesion(categoria, id) {
  const db = baseSesionLectura()
  if (!db) return ''
  try {
    const fila = db.prepare('SELECT valor FROM claves WHERE categoria = ? AND id = ?').get(categoria, fijarId(id))
    if (!fila?.valor) return ''
    const valor = JSON.parse(fila.valor)
    return typeof valor === 'string' ? valor : ''
  } catch {
    return ''
  }
}

/** Lee un archivo lid-mapping-*.json del formato viejo */
function claveArchivo(sufijo) {
  try {
    const archivo = path.join(carpetaSesion(), `lid-mapping-${sufijo}.json`)
    if (!fs.existsSync(archivo)) return ''
    const valor = JSON.parse(fs.readFileSync(archivo, 'utf-8'))
    // El valor puede ser el identificador pelado o vec ['id'] del store
    return Array.isArray(valor) ? String(valor[0]?.[1] ?? '') : String(valor ?? '')
  } catch {
    return ''
  }
}

/** Digitos del LID registrado para un numero telefonico, o '' si no hay mapeo */
function lidDeNumero(numero) {
  const solo = String(numero).replace(/\D/g, '')
  if (!solo) return ''
  const digitos = (claveSesion('lid-mapping', solo) || claveArchivo(solo)).replace(/\D/g, '')
  return digitos
}

/** Digitos del numero telefonico dueño de un LID, o '' si no hay mapeo */
function numeroDeLid(lid) {
  const solo = String(lid).replace(/\D/g, '')
  if (!solo) return ''
  const digitos = (claveSesion('lid-mapping', `${solo}_reverse`) || claveArchivo(`${solo}_reverse`)).replace(/\D/g, '')
  return digitos
}

function refrescarLidsOwner() {
  if (Date.now() - leidoEn < TTL) return
  leidoEn = Date.now()
  lidsOwner = [...lidsAprendidos]
  const lid = lidDeNumero(OWNER_NUM)
  if (lid && !lidsOwner.includes(lid)) lidsOwner.push(lid)
}

/**
 * LIDs ya descartados como owner, con la marca de tiempo del intento.
 *
 * Un grupo activo tiene cientos de LIDs distintos. Sin esta lista, cada
 * mensaje de un LID sin mapear dispararía una consulta a WhatsApp para
 * preguntar por su número, y el chat se pondría lento por gente que no es
 * el owner. Diez minutos después se vuelve a intentar: el mapeo puede
 * aparecer cuando esa persona escriba de nuevo.
 */
const descartados = new Map()
const TTL_DESCARTE = 10 * 60 * 1000

/**
 * Anota un LID como del owner y lo deja fijo en el cache.
 *
 * Una vez resuelto no se vuelve a preguntar: `esOwnerJid` lo encuentra en
 * `lidsOwner` y la comprobación sigue siendo sincrónica.
 */
export function registrarLidOwner(lid) {
  const digitos = String(lid || '').replace(/\D/g, '')
  if (!digitos) return false
  lidsAprendidos.add(digitos)
  if (!lidsOwner.includes(digitos)) lidsOwner.push(digitos)
  descartados.delete(digitos)
  return true
}

/**
 * Resuelve el LID del owner a partir de su número, al conectar.
 *
 * La sesión puede no tener el mapeo (el owner nunca escribió desde un chat
 * LID), y en ese caso `esOwnerJid` no tiene cómo reconocerlo. Baileys sí sabe
 * pedirlo: `getLIDForPN` consulta el store y, si no está, hace el USync.
 *
 * @returns {Promise<string|null>} dígitos del LID, o null si no se pudo
 */
export async function aprenderLidOwner(sock) {
  const repo = sock?.signalRepository?.lidMapping
  if (!repo?.getLIDForPN) return null
  try {
    const lid = await repo.getLIDForPN(`${OWNER_NUM}@s.whatsapp.net`)
    const digitos = String(lid || '').split('@')[0].split(':')[0].replace(/\D/g, '')
    if (digitos) {
      registrarLidOwner(digitos)
      return digitos
    }
  } catch {
    // sin red o sin respuesta: se resuelve en el primer mensaje
  }
  return null
}

/**
 * Resuelve el número detrás de un LID y, si es el owner, lo registra.
 *
 * En un grupo con direccionamiento LID el remitente llega como `@lid`, sin el
 * número. Si la sesión no tiene ese mapeo, `esOwnerJid` no puede saber quién
 * es y el owner queda afuera de sus propios comandos. Acá se le pregunta a
 * Baileys: primero al store, y si no está, al USync.
 *
 * Se llama una vez por mensaje, antes de despachar el comando, y solo hace
 * trabajo cuando el remitente es un LID que todavía no se conoce.
 *
 * @returns {Promise<boolean>} true si alguno de los JIDs es del owner
 */
export async function resolverOwnerLid(sock, ...candidatos) {
  for (const crudo of candidatos) {
    const texto = String(crudo || '')
    if (!texto.includes('@lid')) continue

    const digitos = texto.split('@')[0].split(':')[0].replace(/\D/g, '')
    if (!digitos) continue
    if (esOwnerJid(texto)) return true

    // Ya mapeado en el store pero sin registrar como owner: es otro número.
    const pnLocal = numeroDeLid(digitos)
    if (pnLocal) {
      if (pnLocal === OWNER_NUM) {
        registrarLidOwner(digitos)
        return true
      }
      continue
    }

    const visto = descartados.get(digitos)
    if (visto && Date.now() - visto < TTL_DESCARTE) continue

    const repo = sock?.signalRepository?.lidMapping
    if (!repo?.getPNForLID) continue

    try {
      const pn = await repo.getPNForLID(`${digitos}@lid`)
      const solo = String(pn || '').split('@')[0].split(':')[0].replace(/\D/g, '')
      if (solo && solo === OWNER_NUM) {
        registrarLidOwner(digitos)
        return true
      }
      descartados.set(digitos, Date.now())
    } catch {
      descartados.set(digitos, Date.now())
    }
  }
  return false
}

/**
 * Devuelve los digitos del LID registrado para un numero telefonico, o null
 * si la sesion no tiene ese mapeo todavia.
 */
export function lidParaPN(numero = '') {
  return lidDeNumero(numero) || null
}

/**
 * Devuelve los digitos del numero telefonico dueño de un LID, leyendo el
 * mapeo inverso que guarda Baileys (`<LID>_reverse`).
 */
export function pnParaLid(lid = '') {
  return numeroDeLid(lid) || null
}

/**
 * Verdad si alguno de los JIDs dados pertenece al owner.
 * Compara digitos y acepta '+', 's.whatsapp.net', sufijo de dispositivo
 * del propio bot ('573208089136:5@...') y el LID mapeado del owner.
 */
export function esOwnerJid(...candidatos) {
  refrescarLidsOwner()
  // Cuenta sin dominio ni sufijo de dispositivo: '573...:5@s.whatsapp.net'
  const cuenta = (v) => String(v || '').split('@')[0].split(':')[0].replace(/\D/g, '')
  for (const c of candidatos) {
    const digitos = cuenta(c)
    if (!digitos) continue
    if (digitos === OWNER_NUM) return true
    // LID del owner: '1668...:5@lid' o pelado '1668...@lid'
    for (const lid of lidsOwner) {
      if (lid && digitos === lid) return true
    }
    // Un LID del owner puede llegar antes de que el cache del numero lo
    // resuelva: se mira el mapeo inverso. Se salta para numeros del largo del
    // owner (unos 12 digitos) porque ahi la comparacion directa ya no dio y no
    // hay LID que valga: un LID siempre es mas largo.
    if (digitos.length !== OWNER_NUM.length) {
      const pn = numeroDeLid(digitos)
      if (pn && pn === OWNER_NUM) return true
    }
  }
  return false
}

/**
 * Verdad si el remitente del mensaje es el owner.
 * Revisa sender y las cabeceras de Baileys que sobreviven al formato LID.
 */
export function esOwnerMsg({ msg, sender, sock } = {}) {
  const key = msg?.key || {}
  const enChatPrivado = key.remoteJid && !key.remoteJid.endsWith('@g.us')
  // OJO: el JID del propio bot solo cuenta si el mensaje es suyo (fromMe).
  // Si se pasa siempre, cuando el bot corre en el numero del owner TODOS
  // los remitentes pasarian por owner.
  return esOwnerJid(
    sender,
    key.participant,
    key.participantPn,
    key.participantAlt,
    key.senderLid,
    enChatPrivado ? key.remoteJid : null,
    // En un chat privado por LID, `remoteJid` es el LID y `remoteJidAlt` trae
    // el numero. Sin esta cabecera el owner quedaba sin reconocer hasta que el
    // mapeo del LID estuviera guardado.
    enChatPrivado ? key.remoteJidAlt : null,
    key.fromMe ? sock?.user?.id : null,
  )
}

/** Forma canonica de un JID; cadena vacia si no sirve */
function canonico(crudo) {
  const texto = String(crudo || '').trim()
  if (!texto) return ''
  // Quita el '+' que WhatsApp/Baileys a veces deja en el numero
  const limpio = jidUsuario(texto).replace(/^\+/, '')
  if (!limpio) return ''
  return limpio.includes('@') ? limpio : `${limpio}@s.whatsapp.net`
}

/**
 * Vincula todos los JIDs conocidos del owner (numero, LID y sufijo de
 * dispositivo) a la tabla vip, para que los comandos que miran la base de
 * datos (vipbadge/vipboost/gachaclaim) funcionen sin importar con que
 * formato llegue su mensaje.
 *
 * Las filas que ya existieran se suben a rango 'owner' (antes podian haber
 * quedado como 'vip' o 'miembro').
 *
 * @returns {{jids:string[], nuevos:number}}
 */
export function asegurarOwnerVip(db, { msg, sender, sock } = {}) {
  if (!esOwnerMsg({ msg, sender, sock })) return { jids: [], nuevos: 0 }

  const key = msg?.key || {}
  const enChatPrivado = key.remoteJid && !key.remoteJid.endsWith('@g.us')
  const crudos = [
    sender,
    key.participant,
    key.participantPn,
    key.participantAlt,
    key.senderLid,
    enChatPrivado ? key.remoteJid : null,
    enChatPrivado ? key.remoteJidAlt : null,
    key.fromMe ? sock?.user?.id : null,
    `${OWNER_NUM}@s.whatsapp.net`,
  ]

  const jids = new Set()
  for (const crudo of crudos.filter(Boolean)) {
    const jid = canonico(crudo)
    if (jid) jids.add(jid)
  }
  for (const lid of lidsOwner) {
    if (lid) jids.add(`${lid}@lid`)
  }
  const lidMapeado = lidParaPN(OWNER_NUM)
  if (lidMapeado) jids.add(`${lidMapeado}@lid`)

  const alta = db.prepare(`
    INSERT INTO vip (jid, rango, puntos, persona, creado_en)
    VALUES (?, 'owner', 1000, ?, datetime('now','localtime'))
    ON CONFLICT(jid) DO UPDATE SET rango = 'owner',
      persona = COALESCE(vip.persona, excluded.persona)
  `)
  let nuevos = 0
  for (const jid of jids) {
    const antes = db.prepare('SELECT 1 FROM vip WHERE jid = ?').get(jid)
    alta.run(jid, OWNER_NUM)
    if (!antes) nuevos++
  }

  return { jids: [...jids], nuevos }
}
