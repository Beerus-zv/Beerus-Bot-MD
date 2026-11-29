/**
 * Entrega de manos de los juegos de mesa dentro del grupo.
 *
 * Los juegos (UNO, póker) viven en el grupo: la mano de cada jugador no sale
 * del chat. Se dibuja como tarjeta PNG y se entrega de una de dos formas:
 *
 *  - `grupo-privado` (por defecto): el mensaje viaja al grupo pero se cifra
 *    solo para el jugador. Los demás integrantes nunca reciben el paquete, así
 *    que no ven la tarjeta ni el aviso de mención. Es el mismo camino que usa
 *    WhatsApp cuando reintenta entregar un mensaje a un dispositivo concreto
 *    (`relayMessage` con `participant`), que cifra con la sesión 1 a 1 del
 *    destinatario en lugar de la Sender Key del grupo.
 *  - `ver-una-vez`: el envoltorio clásico. Llega a todos y cualquiera puede
 *    abrirlo primero, pero es el camino que produce un cliente estándar.
 *
 * La elección se hace con `UNO_ENTREGA=grupo-privado|ver-una-vez`. Si el envío
 * dirigido falla (sesión sin establecer, grupo con direccionamiento LID sin
 * resolver, versión de cliente que no lo acepta) se cae a ver-una-vez, que
 * siempre existe, y se registra el motivo.
 */
import sharp from 'sharp'
import {
  generateWAMessageFromContent,
  prepareWAMessageMedia,
  jidDecode,
  jidEncode,
} from '@whiskeysockets/baileys'
import { jidUsuario } from './grupo.js'
import { nombreLegible } from './economia.js'
import { obtenerUsuario } from '../database/db.js'
import { log } from './logger.js'

/** Aviso al pie: es exactamente lo que WhatsApp muestra en el cliente */
export const AVISO_PRIVADO = 'este mensaje solo es visible para ti'

const ANCHO = 760
const MARGEN = 36
const FUENTE = 'Segoe UI, DejaVu Sans, Liberation Sans, Arial, sans-serif'
const FONDO = '#0f1512'
const ACENTO = '#7ef0a8'
const TEXTO = '#f2f6f3'
const APAGADO = '#93a89b'

/** Escapa lo que va dentro de un <text> de SVG */
export function escaparXml(valor) {
  return String(valor ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/**
 * Corta una linea larga en trozos de `maximo` caracteres, sin partir palabras
 * cuando se puede.
 */
export function partirLinea(texto, maximo = 42) {
  const linea = String(texto ?? '').replace(/\s+/g, ' ').trim()
  if (linea.length <= maximo) return [linea]

  const trozos = []
  let actual = ''
  for (const palabra of linea.split(' ')) {
    if (!actual) {
      actual = palabra
    } else if (actual.length + 1 + palabra.length <= maximo) {
      actual += ` ${palabra}`
    } else {
      trozos.push(actual)
      actual = palabra
    }
  }
  if (actual) trozos.push(actual)
  return trozos
}

/**
 * Arma el SVG de la tarjeta. Devuelve tambien el alto para poder medir.
 * @param {{titulo: string, subtitulo?: string, lineas: string[], pie?: string}} tarjeta
 */
export function tarjetaSvg({ titulo, subtitulo = '', lineas = [], pie = '' }) {
  const cuerpo = []
  for (const linea of lineas) {
    for (const trozo of partirLinea(linea)) cuerpo.push(trozo)
  }

  const altoTitulo = 56
  const altoSubtitulo = subtitulo ? 44 : 0
  const alturaLinea = 44
  const separador = 30
  const altoPie = pie ? 74 : 0

  const alto = Math.max(
    220,
    MARGEN * 2 + altoTitulo + altoSubtitulo + separador + cuerpo.length * alturaLinea + altoPie
  )

  let y = MARGEN + 40
  const textos = []

  textos.push(
    `<text x="${MARGEN}" y="${y}" font-family="${FUENTE}" font-size="40" font-weight="700" fill="${TEXTO}">${escaparXml(titulo)}</text>`
  )
  y += altoTitulo

  if (subtitulo) {
    textos.push(
      `<text x="${MARGEN}" y="${y}" font-family="${FUENTE}" font-size="28" fill="${ACENTO}">${escaparXml(subtitulo)}</text>`
    )
    y += altoSubtitulo
  }

  textos.push(
    `<line x1="${MARGEN}" y1="${y - 10}" x2="${ANCHO - MARGEN}" y2="${y - 10}" stroke="${ACENTO}" stroke-opacity="0.35" stroke-width="2"/>`
  )
  y += separador

  for (const linea of cuerpo) {
    textos.push(
      `<text x="${MARGEN}" y="${y}" font-family="${FUENTE}" font-size="31" fill="${TEXTO}">${escaparXml(linea)}</text>`
    )
    y += alturaLinea
  }

  if (pie) {
    y += 10
    let primera = true
    for (const trozo of partirLinea(pie, 46)) {
      textos.push(
        `<text x="${MARGEN}" y="${y}" font-family="${FUENTE}" font-size="25" fill="${APAGADO}">${escaparXml(trozo)}</text>`
      )
      y += 32
      primera = false
    }
    if (!primera) y -= 32
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${ANCHO}" height="${alto}">
  <rect x="0" y="0" width="${ANCHO}" height="${alto}" rx="30" fill="${FONDO}"/>
  <rect x="0" y="0" width="${ANCHO}" height="10" rx="5" fill="${ACENTO}" fill-opacity="0.55"/>
  ${textos.join('\n  ')}
</svg>`

  return { svg, alto }
}

/**
 * Dibuja la tarjeta y devuelve el PNG.
 * @returns {Promise<Buffer>}
 */
export async function renderizarTarjeta(tarjeta) {
  const { svg } = tarjetaSvg(tarjeta)
  return await sharp(Buffer.from(svg)).png({ compressionLevel: 9 }).toBuffer()
}

/** Nombre visible del jugador, con el numero como respaldo */
export function nombreDelJugador(jugador) {
  try {
    return nombreLegible(jugador, obtenerUsuario) || null
  } catch {
    return null
  }
}

/** Cómo se entrega la mano. `UNO_ENTREGA` decide; lo desconocido cae al modo dirigido. */
export function modoEntrega() {
  const valor = String(process.env.UNO_ENTREGA || 'grupo-privado').trim().toLowerCase()
  return valor === 'ver-una-vez' ? 'ver-una-vez' : 'grupo-privado'
}

/**
 * Dispositivo al que se entrega la mano: el teléfono.
 *
 * `relayMessage` acepta un solo `participant`, así que cubrir los dispositivos
 * vinculados (Web, Desktop) pediría enumerar con USync y relayar uno por
 * dispositivo, que es justo el patrón que llama la atención. Se entrega al
 * principal y listo.
 */
export const DISPOSITIVO_ENTREGA = 0

/**
 * JID con dispositivo al que hay que cifrar.
 *
 * Un grupo con `addressingMode: 'lid'` direcciona por LID y no por teléfono:
 * mandar el paquete a un `@s.whatsapp.net` en ese grupo hace que el servidor lo
 * descarte. Se busca el participante en la metadata y se usa su LID si existe.
 *
 * @returns {Promise<string>} jid del teléfono del jugador
 */
export async function jidDeEntrega(sock, grupo, jugador) {
  const base = jidUsuario(jugador)
  const { user, server } = jidDecode(base)

  let meta = null
  try {
    meta = await sock.groupMetadata(grupo)
  } catch (err) {
    log.aviso(`mano-grupo · sin metadata de ${grupo}: ${err?.message || err}`)
  }

  if (meta?.addressingMode === 'lid') {
    const participante = (meta.participants || []).find((p) => {
      const candidatos = [p.id, p.lid, p.phoneNumber].filter(Boolean)
      return candidatos.some((jid) => jidDecode(jid)?.user === user)
    })
    const lid = participante?.lid || participante?.id
    if (lid && jidDecode(lid)?.server === 'lid') {
      return jidEncode(jidDecode(lid).user, 'lid', DISPOSITIVO_ENTREGA)
    }
  }

  return jidEncode(user, server === 'lid' ? 'lid' : 's.whatsapp.net', DISPOSITIVO_ENTREGA)
}

/**
 * Manda un mensaje al chat `grupo` cifrado solo para `destino`.
 *
 * `participant` es la puerta que usa Baileys para el reintento de entrega: en
 * vez de cifrar una vez con la Sender Key del grupo y repartir a todos, cifra
 * con la sesión Signal del destinatario y arma un solo nodo `<to>`. El servidor
 * enruta el sobre al grupo, y solo ese dispositivo lo descifra.
 *
 * `count` es obligatorio en esa rama del código; vale 1 porque no es un
 * reintento real.
 *
 * @returns {Promise<string>} id del mensaje
 */
export async function enviarSoloA(sock, grupo, destino, contenido) {
  const media = await prepareWAMessageMedia(contenido, { upload: sock.waUploadToServer })
  const tipo = Object.keys(media).find((k) => k.endsWith('Message'))
  if (!tipo) throw new Error('prepareWAMessageMedia no devolvió contenido')

  const wa = generateWAMessageFromContent(
    grupo,
    { [tipo]: media[tipo] },
    { userJid: sock.user?.id }
  )

  await sock.relayMessage(grupo, wa.message, {
    messageId: wa.key.id,
    participant: { jid: destino, count: 1 },
  })

  return wa.key.id
}

/**
 * Manda la tarjeta de la mano al grupo, cifrada para el dueño.
 *
 * @param {object} opciones
 * @param {object} opciones.sock socket de Baileys
 * @param {string} opciones.grupo JID del grupo donde se juega
 * @param {string} opciones.jugador JID del dueño de la mano
 * @param {string} opciones.titulo encabezado de la tarjeta
 * @param {string} [opciones.subtitulo] linea de color debajo del encabezado
 * @param {string[]} [opciones.lineas] cuerpo: una carta o una jugada por linea
 * @param {string} [opciones.pie] linea al pie de la tarjeta
 * @param {string} [opciones.nota] texto extra en el pie del mensaje
 * @param {object} [opciones.quoted] mensaje a citar
 * @returns {Promise<boolean>} true si salio el mensaje
 */
export async function enviarManoEnGrupo({
  sock,
  grupo,
  jugador,
  titulo,
  subtitulo = '',
  lineas = [],
  pie = '',
  nota = '',
  quoted = null,
}) {
  const nombre = nombreDelJugador(jugador)
  const mencion = `@${jidUsuario(jugador).split('@')[0]}`

  const caption =
    `🃏 *${titulo}* — ${mencion}\n` +
    (nota ? `${nota}\n` : '') +
    `\n_${AVISO_PRIVADO}_`

  const menciones = [jidUsuario(jugador)]

  let imagen
  try {
    imagen = await renderizarTarjeta({ titulo, subtitulo, lineas, pie })
  } catch (err) {
    log.error(`mano-grupo · no se pudo dibujar la tarjeta de ${nombre || jugador}`, err?.message || err)
    // Sin imagen no hay tarjeta: se avisa y el jugador pide la mano de nuevo.
    await sock.sendMessage(
      grupo,
      {
        text: `${mencion} no pude dibujar tu tarjeta ahora. Pedila otra vez en un momento.`,
        mentions: menciones,
      },
      quoted ? { quoted } : undefined
    )
    return false
  }

  if (modoEntrega() === 'grupo-privado') {
    try {
      const destino = await jidDeEntrega(sock, grupo, jugador)
      await enviarSoloA(sock, grupo, destino, {
        image: imagen,
        caption,
        mimetype: 'image/png',
      })
      return true
    } catch (err) {
      log.aviso(
        `mano-grupo · envío dirigido a ${nombre || jugador} falló, cae a ver-una-vez: ${err?.message || err}`
      )
    }
  }

  try {
    await sock.sendMessage(
      grupo,
      { image: imagen, caption, viewOnce: true, mentions: menciones },
      quoted ? { quoted } : undefined
    )
    return true
  } catch (err) {
    log.error(`mano-grupo · no se pudo entregar la tarjeta de ${nombre || jugador}`, err?.message || err)
    await sock.sendMessage(
      grupo,
      {
        text: `${mencion} no pude entregarte tu tarjeta ahora. Pedila otra vez en un momento.`,
        mentions: menciones,
      },
      quoted ? { quoted } : undefined
    )
    return false
  }
}
