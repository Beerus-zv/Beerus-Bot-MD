import { contextoDeCita } from '../lib/multimedia.js'
import {
  buscarMedia,
  buscarVerUnaVez,
  clavesDeVerUnaVez,
  tipoDescarga,
  verUnaVezEn,
} from '../lib/veruna.js'
import { normalizeMessageContent } from '@whiskeysockets/baileys'
import { downloadContentFromMessage } from '@whiskeysockets/baileys'
import { log } from '../lib/logger.js'

/**
 * Arma el mensaje que se manda al chat con lo que se logro recuperar.
 *
 * El tipo manda: `ptvMessage` es un video que se borra y va como video normal,
 * y cada familia quiere sus propios campos (mimetype, segundos, caption).
 */
function armarPayload(tipo, media, buffer) {
  if (!buffer?.length) return null

  const mimetype = typeof media?.mimetype === 'string' ? media.mimetype : ''
  const caption = typeof media?.caption === 'string' ? media.caption : ''
  const segundos = media?.seconds ? { seconds: media.seconds } : {}
  const conTexto = caption ? { caption } : {}

  switch (tipo) {
    case 'imageMessage':
      return { image: buffer, mimetype: mimetype || 'image/jpeg', ...conTexto }
    case 'videoMessage':
      return {
        video: buffer,
        mimetype: mimetype || 'video/mp4',
        ...conTexto,
        ...segundos,
        ...(media?.gifPlayback ? { gifPlayback: true } : {}),
      }
    case 'ptvMessage':
      return { video: buffer, ptv: true, mimetype: mimetype || 'video/mp4', ...segundos }
    case 'audioMessage':
      return {
        audio: buffer,
        mimetype: mimetype || 'audio/ogg; codecs=opus',
        ptt: media?.ptt === true,
        ...segundos,
      }
    case 'documentMessage':
      return {
        document: buffer,
        mimetype: mimetype || 'application/octet-stream',
        fileName: media?.fileName || 'archivo',
        ...conTexto,
      }
    default:
      return { image: buffer, mimetype: 'image/jpeg' }
  }
}

/**
 * Baja el archivo a partir del descriptor guardado.
 *
 * Se usa cuando al recibir el mensaje no se pudo bajar: el descriptor todavia
 * conserva `url`, `directPath` y `mediaKey`, que es todo lo que hace falta.
 */
async function bajarDelDescriptor(descriptor, tipo) {
  if (!descriptor?.url && !descriptor?.directPath) return null

  try {
    const stream = await downloadContentFromMessage(descriptor, tipoDescarga(tipo))
    const partes = []
    for await (const parte of stream) partes.push(parte)
    const buffer = Buffer.concat(partes)
    return buffer.length ? buffer : null
  } catch (err) {
    log.aviso(`revelar · el descriptor ya no baja: ${err?.message || err}`)
    return null
  }
}

/**
 * Abre un mensaje de "ver una vez" (foto, video o audio) y lo reenvia como
 * contenido normal.
 *
 * El archivo se baja cuando el mensaje llega, no cuando se pide el revelado: la
 * URL de un ver una vez vence con la primera apertura y la cita que viaja en la
 * respuesta casi nunca trae la multimedia. El cache guarda los bytes y, si no
 * se pudieron bajar, el descriptor para reintentar.
 */
export default async ({ sock, jid, msg }) => {
  const cita = contextoDeCita(msg)

  if (!cita) {
    await sock.sendMessage(jid, {
      text: '❌ Responde a una *foto, video o audio de "ver una vez"* con `/revelar` para abrirlo.',
      quoted: msg,
    })
    return
  }

  const citado = cita.quotedMessage ?? null
  const contenido = normalizeMessageContent(citado)
  const enCita = verUnaVezEn(contenido)

  const claves = clavesDeVerUnaVez({
    media: enCita?.media ?? null,
    id: cita.stanzaId || null,
  })

  const guardado = claves.length ? await buscarVerUnaVez(claves) : null

  // Sin cache y sin multimedia en la cita no hay nada que abrir
  const enCitoMedia = buscarMedia(contenido, 0, false)
  if (!guardado && !enCitoMedia) {
    await sock.sendMessage(jid, {
      text:
        '❌ Eso no es un *contenido de ver una vez*.\n' +
        '│ Responde a uno de esos mensajes con `/revelar`.',
      quoted: msg,
    })
    return
  }

  const tipo = guardado?.tipo || enCita?.tipo || enCitoMedia?.tipo || 'imageMessage'
  const media = guardado?.descriptor || enCita?.media || enCitoMedia?.media || {}

  await sock.sendMessage(jid, { text: '🫧 Abriendo el mensaje de ver una vez...' })

  let buffer = guardado?.buffer ?? null

  // Sin bytes guardados se prueba el descriptor y despues la cita
  if (!buffer) buffer = await bajarDelDescriptor(media, tipo)

  if (!buffer && enCita?.descargable) {
    try {
      const { descargarMedia } = await import('../lib/multimedia.js')
      buffer = await descargarMedia(sock, { key: msg?.key, message: contenido })
    } catch (err) {
      log.aviso(`revelar · la cita no trae el archivo: ${err?.message || err}`)
    }
  }

  if (!buffer?.length) {
    await sock.sendMessage(jid, {
      text:
        '❌ No se pudo abrir el contenido.\n' +
        '│ WhatsApp no mando el archivo y el cache no tiene copia.\n' +
        '│ Probá con uno nuevo, con el bot encendido cuando llega.',
      quoted: msg,
    })
    return
  }

  const payload = armarPayload(tipo, media, buffer)
  if (!payload) {
    await sock.sendMessage(jid, { text: '❌ Ese contenido no se puede reenviar.', quoted: msg })
    return
  }

  try {
    await sock.sendMessage(jid, { ...payload, quoted: msg })
  } catch (err) {
    log.error('revelar · no salio el mensaje', err)
    await sock.sendMessage(jid, {
      text: '❌ El archivo se abrio pero no se pudo reenviar. Probá de nuevo.',
      quoted: msg,
    })
  }
}
