import { contextoDeCita, detectarTipoMedia, descargarMedia } from '../lib/multimedia.js'
import {
  buscarVerUnaVez,
  clavesDeVerUnaVez,
  verUnaVezEn,
} from '../lib/veruna.js'
import { normalizeMessageContent } from '@whiskeysockets/baileys'
import { log } from '../lib/logger.js'

/**
 * `contextoDeCita` exige que la cita traiga contenido. Hay clientes que al
 * responder un ver una vez mandan solo el `stanzaId`, sin `quotedMessage`: para
 * esos casos se lee el `contextInfo` igual, porque el id solo ya alcanza para
 * buscar la copia guardada.
 */
function contextoDeRespuesta(msg) {
  const conCita = contextoDeCita(msg)
  if (conCita) return conCita

  const contenido = normalizeMessageContent(msg?.message)
  if (!contenido) return null

  for (const clave of Object.keys(contenido)) {
    const info = contenido[clave]?.contextInfo
    if (info?.stanzaId) return info
  }
  return null
}

/**
 * Abre un mensaje de "ver una vez" (imagen o video) y lo reenvía como media
 * normal.
 *
 * El camino corto es el cache: el archivo se baja cuando el mensaje llega y se
 * guarda con el `stanzaId` y el `fileSha256`. Así `.revelar` no depende de que
 * la cita traiga la multimedia ni de que la URL siga viva.
 *
 * El camino largo queda como respaldo: si la cita sí trae el contenido
 * completo (mensaje viejo, cache vacío) se descarga en el momento.
 */
export default async ({ sock, jid, msg }) => {
  const cita = contextoDeRespuesta(msg)

  if (!cita) {
    await sock.sendMessage(jid, {
      text: '❌ Responde a una *foto o video de "ver una vez"* con `/revelar` para abrirlo.',
      quoted: msg,
    })
    return
  }

  const citado = cita.quotedMessage ?? null
  const contenido = normalizeMessageContent(citado)
  const hallado = verUnaVezEn(contenido)

  // La cita no siempre copia el archivo, pero sí conserva el id del mensaje.
  // Con el id se busca la copia que se bajó al recibirlo.
  const claves = clavesDeVerUnaVez({
    media: hallado?.media ?? null,
    id: cita.stanzaId || null,
  })

  const guardado = claves.length ? await buscarVerUnaVez(claves) : null

  // Sin cache y sin multimedia en la cita no hay nada que abrir
  const tipoEnCita = detectarTipoMedia(contenido)
  const tipoCita = tipoEnCita === 'video' ? 'video' : tipoEnCita === 'image' ? 'image' : null

  if (!guardado && !tipoCita) {
    await sock.sendMessage(jid, {
      text:
        '❌ Eso no es una *foto o video de "ver una vez"*.\n' +
        '│ Responde a uno de esos mensajes secretos con `/revelar`.',
      quoted: msg,
    })
    return
  }

  const tipo = guardado?.tipo ?? tipoCita

  await sock.sendMessage(jid, { text: '🫧 Abriendo el mensaje de ver una vez...' })

  let buffer = guardado?.buffer ?? null

  if (!buffer) {
    try {
      // La cita se normaliza antes de bajarla: el envoltorio de ver una vez
      // esconde el `imageMessage` donde vive la clave de descifrado.
      buffer = await descargarMedia(sock, { key: msg?.key, message: contenido })
    } catch (err) {
      log.aviso(`revelar · la cita no trae el archivo: ${err?.message || err}`)
    }
  }

  if (!buffer?.length) {
    await sock.sendMessage(jid, {
      text:
        '❌ No se pudo abrir el contenido.\n' +
        '│ El archivo ya se consumió y no quedó copia guardada.\n' +
        '│ Probá con uno nuevo, con el bot encendido cuando llega.',
      quoted: msg,
    })
    return
  }

  const caption = '🔓 *Contenido de ver una vez, revelado.*'

  try {
    if (tipo === 'video') {
      await sock.sendMessage(jid, { video: buffer, caption, quoted: msg })
    } else {
      await sock.sendMessage(jid, { image: buffer, caption, quoted: msg })
    }
  } catch (err) {
    log.error('revelar · no salió el mensaje', err)
    await sock.sendMessage(jid, {
      text: '❌ El archivo se abrió pero no se pudo reenviar. Probá de nuevo.',
      quoted: msg,
    })
  }
}
