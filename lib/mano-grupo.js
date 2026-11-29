/**
 * Entrega de manos de los juegos de mesa.
 *
 * La mano va como **mensaje de texto**, nunca como imagen: una tarjeta dibujada
 * depende de las fuentes del servidor y en un contenedor sin fontconfig llega
 * en blanco sin avisar. El texto se lee siempre, en cualquier cliente.
 *
 * Cómo llega al jugador lo decide `UNO_ENTREGA`:
 *
 *  - `privado` (por defecto): la mano va al chat directo del jugador. Es el
 *    único camino que entrega siempre y el único que de verdad la esconde del
 *    resto del grupo.
 *  - `ver-una-vez`: manda el texto al grupo envuelto en `viewOnceMessage`.
 *    **No sirve para esconderlo**: WhatsApp no tiene ver-una-vez para texto, y
 *    el envoltorio se dibuja como un mensaje normal, legible por todos. Queda
 *    como camino para dejar la mano en el grupo cuando el grupo es de confianza.
 *  - `grupo-privado`: intenta mandar el sobre al grupo cifrado solo para el
 *    jugador. Un mensaje de grupo es uno solo cifrado con la Sender Key, así
 *    que el servidor descarta cualquier `<enc>` por participante que no sea un
 *    recibo de reintento. Se deja seleccionable por si el protocolo cambia.
 *
 * Si el camino elegido falla, la mano cae al privado antes que perderse, y si
 * tampoco hay privado se avisa en el grupo con la mención.
 */
import {
  generateWAMessageFromContent,
  generateWAMessageContent,
  generateParticipantHashV2,
  parseAndInjectE2ESessions,
  encodeSignedDeviceIdentity,
  encodeWAMessage,
  S_WHATSAPP_NET,
  jidDecode,
  jidEncode,
} from '@whiskeysockets/baileys'
import { jidUsuario } from './grupo.js'
import { jidPrivado } from './privado.js'
import { nombreLegible } from './economia.js'
import { obtenerUsuario } from '../database/db.js'
import { log } from './logger.js'

/** Aviso al pie: es exactamente lo que WhatsApp muestra en el cliente */
export const AVISO_PRIVADO = 'este mensaje solo es visible para ti'

/** Nombre visible del jugador, con el numero como respaldo */
export function nombreDelJugador(jugador) {
  try {
    return nombreLegible(jugador, obtenerUsuario) || null
  } catch {
    return null
  }
}

/**
 * Cómo se entrega la mano. `UNO_ENTREGA` decide.
 *
 *  - `privado` (por defecto): la mano va al chat directo del jugador. Es el
 *    camino que WhatsApp entrega siempre.
 *  - `grupo-privado`: manda el sobre al grupo cifrado para uno solo. WhatsApp
 *    no tiene esa entrega para mensajes normales y descarta el paquete sin
 *    devolver error, así que el mensaje no aparece.
 *  - `ver-una-vez`: el texto va al grupo con el envoltorio de ver una vez.
 *    WhatsApp no tiene ver-una-vez para texto: se dibuja como un mensaje normal
 *    y lo lee todo el grupo.
 */
export function modoEntrega() {
  const valor = String(process.env.UNO_ENTREGA || 'privado').trim().toLowerCase()
  if (valor === 'grupo-privado') return 'grupo-privado'
  if (valor === 'ver-una-vez') return 'ver-una-vez'
  return 'privado'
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
 * Resuelve a quién hay que cifrar la mano, en una sola lectura de metadata.
 *
 * Dos cosas tienen que salir bien o el servidor descarta el sobre sin avisar:
 *
 *  - **El dispositivo.** Se entrega al principal, sin sufijo de dispositivo
 *    vinculado. Un `:0` explícito no hace falta: `jidEncode` con dispositivo 0
 *    devuelve la forma limpia, que es la que espera el servidor.
 *  - **El direccionamiento.** Un grupo con `addressingMode: 'lid'` direcciona
 *    por LID; mandarle un `@s.whatsapp.net` hace que se descarte. Se busca el
 *    participante y se usa su LID.
 *
 * @returns {Promise<{jid: string, direccionamiento: 'lid'|'pn'}>}
 */
export async function destinoDeEntrega(sock, grupo, jugador) {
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
      return { jid: jidEncode(jidDecode(lid).user, 'lid', DISPOSITIVO_ENTREGA), direccionamiento: 'lid' }
    }
  }

  return {
    jid: jidEncode(user, server === 'lid' ? 'lid' : 's.whatsapp.net', DISPOSITIVO_ENTREGA),
    direccionamiento: server === 'lid' ? 'lid' : 'pn',
  }
}

/**
 * JID del teléfono del jugador, con dispositivo explícito.
 * @returns {Promise<string>}
 */
export async function jidDeEntrega(sock, grupo, jugador) {
  return (await destinoDeEntrega(sock, grupo, jugador)).jid
}

/**
 * Abre la sesión Signal con `destino` si todavía no existe.
 *
 * Este es el motivo real de que la mano dirigida no llegara: el cifrado 1 a 1
 * no puede armar un `pkmsg` sin la sesión del destinatario, y la rama de
 * `relayMessage` con `participant` **no** la crea — solo la usa. `sendMessage`
 * la crea para los mensajes directos, pero un jugador que solo habló dentro del
 * grupo nunca tuvo un mensaje directo con el bot, así que la sesión no existía.
 *
 * Se replica lo que hace Baileys antes de un reenvío de reintento: un `iq` de
 * `encrypt` con el `jid` y `reason: 'identity'` (fuerza el paquete de prellaves
 * aunque haya sesión) y se inyecta la respuesta con `parseAndInjectE2ESessions`.
 * No manda nada al chat del jugador: es una consulta de claves.
 *
 * @returns {Promise<boolean>} true si tuvo que traer claves nuevas
 */
export async function asegurarSesion(sock, destino) {
  const repo = sock.signalRepository
  if (!repo || typeof sock.query !== 'function') return false

  try {
    const resultado = await sock.query({
      tag: 'iq',
      attrs: { xmlns: 'encrypt', type: 'get', to: S_WHATSAPP_NET },
      content: [
        {
          tag: 'key',
          attrs: {},
          content: [{ tag: 'user', attrs: { jid: destino, reason: 'identity' } }],
        },
      ],
    })
    await parseAndInjectE2ESessions(resultado, repo)
    return true
  } catch (err) {
    log.aviso(`mano-grupo · no pude abrir sesión con ${destino}: ${err?.message || err}`)
    return false
  }
}

/** Tipo que lleva el atributo `type` del sobre, como lo nombra WhatsApp */
function tipoDeSobre(cuerpo) {
  if (cuerpo?.conversation || cuerpo?.extendedTextMessage) return 'text'
  if (cuerpo?.reactionMessage) return 'reaction'
  if (cuerpo?.protocolMessage) return 'text'
  return 'media'
}

/**
 * Manda un mensaje al chat `grupo` cifrado solo para `destino`.
 *
 * Se arma el sobre a mano con la forma que usa WhatsApp Web para entregar a un
 * participante concreto, en vez de la rama de reintento de `relayMessage`:
 *
 * ```xml
 * <message to="grupo@g.us" id="…" type="text" addressing_mode="lid">
 *   <participants>
 *     <to jid="1668…@lid">
 *       <enc v="2" type="msg" phash="…">ciphertext</enc>
 *     </to>
 *   </participants>
 * </message>
 * ```
 *
 * Tres diferencias con `relayMessage(…, { participant })`, y las tres importan:
 *
 *  - Esa rama marca el envío como *reintento* (`isRetryResend`), pone
 *    `participant` como atributo del `<message>` y le cuelga un
 *    `<device-identity>`. Es la forma de un recibo de reintento, no la de un
 *    mensaje nuevo: el servidor no tiene nada que reenviar y lo descarta sin
 *    devolver error.
 *  - Acá el destinatario va dentro de `<participants><to>`, que es donde
 *    WhatsApp Web lo pone.
 *  - El `phash` va en el `<enc>`, que es donde lo pone `createParticipantNodes`
 *    en el envío normal de grupo.
 *
 * El cifrado es la sesión 1 a 1 del destinatario, no la Sender Key del grupo:
 * el sobre viaja al grupo pero solo ese teléfono puede descifrarlo.
 *
 * @returns {Promise<string>} id del mensaje
 */
export async function enviarSoloA(
  sock,
  grupo,
  destino,
  contenido,
  { direccionamiento = 'pn', phash = 'uno', identidad = false } = {}
) {
  await asegurarSesion(sock, destino)

  if (typeof sock.sendNode !== 'function' || !sock.signalRepository?.encryptMessage) {
    throw new Error('el socket no expone sendNode/encryptMessage')
  }

  // `generateWAMessageContent` arma el nodo correcto para texto y para
  // adjuntos. `prepareWAMessageMedia` solo entiende adjuntos y revienta con
  // "Invalid media type" en cuanto el contenido es un mensaje de texto.
  const cuerpo = await generateWAMessageContent(contenido, {
    upload: sock.waUploadToServer,
  })

  const wa = generateWAMessageFromContent(grupo, cuerpo, { userJid: sock.user?.id })

  const bytes = encodeWAMessage(wa.message)
  const { type, ciphertext } = await sock.signalRepository.encryptMessage({
    jid: destino,
    data: bytes,
  })

  // El `phash` es lo que el servidor usa para validar que el sobre cuadra con
  // la lista de miembros. Un envío normal lo calcula sobre todos los
  // destinatarios; acá se puede elegir sobre cuál, porque no está claro cuál
  // espera cuando el sobre lleva un solo `<to>`.
  const attrsEnc = { v: '2', type }
  if (phash === 'uno') {
    attrsEnc.phash = generateParticipantHashV2([destino])
  } else if (phash === 'grupo') {
    const meta = await sock.groupMetadata(grupo).catch(() => null)
    const miembros = (meta?.participants || []).map((p) => p.id).filter(Boolean)
    if (miembros.length) attrsEnc.phash = generateParticipantHashV2([...miembros])
  }

  const contenidoTo = [
    { tag: 'enc', attrs: attrsEnc, content: ciphertext },
  ]

  // `<device-identity>` es lo que WhatsApp cuelga cuando la sesión se acaba de
  // abrir y el servidor todavía no tiene la identidad firmada del remitente.
  if (identidad && sock.authState?.creds?.account) {
    contenidoTo.push({
      tag: 'device-identity',
      attrs: {},
      content: encodeSignedDeviceIdentity(sock.authState.creds.account, true),
    })
  }

  await sock.sendNode({
    tag: 'message',
    attrs: {
      to: grupo,
      id: wa.key.id,
      type: tipoDeSobre(cuerpo),
      addressing_mode: direccionamiento,
    },
    content: [
      {
        tag: 'participants',
        attrs: {},
        content: [{ tag: 'to', attrs: { jid: destino }, content: contenidoTo }],
      },
    ],
  })

  return wa.key.id
}

/**
 * Arma el texto de la mano.
 *
 * El título lleva la mención para que el jugador sepa de quién es la mano, el
 * subtítulo dice cuántas cartas y de quién es el turno, cada carta va en su
 * línea con viñeta, y el pie trae la orden de juego. Todo en texto plano con
 * el marcado de WhatsApp, que se lee igual en cualquier cliente.
 *
 * @returns {string}
 */
export function textoDeMano({ titulo, subtitulo = '', lineas = [], pie = '', nota = '', mencion = '' }) {
  const partes = []

  partes.push(mencion ? `🃏 *${titulo}* — ${mencion}` : `🃏 *${titulo}*`)
  if (subtitulo) partes.push(`_${subtitulo}_`)
  if (nota) partes.push(nota)

  if (lineas.length) {
    partes.push('')
    for (const linea of lineas) partes.push(`• ${linea}`)
  }

  if (pie) {
    partes.push('')
    partes.push(pie)
  }

  partes.push('')
  partes.push(`_${AVISO_PRIVADO}_`)

  return partes.join('\n')
}

/**
 * Manda la mano al jugador como mensaje de texto.
 *
 * El camino por defecto es el chat directo: es el único que WhatsApp entrega
 * siempre. Si el jugador nunca abrió conversación con el bot, el envío falla y
 * se avisa en el grupo con la mención para que abra el chat.
 *
 * @param {object} opciones
 * @param {object} opciones.sock socket de Baileys
 * @param {string} opciones.grupo JID del grupo donde se juega
 * @param {string} opciones.jugador JID del dueño de la mano
 * @param {string} opciones.titulo encabezado de la mano
 * @param {string} [opciones.subtitulo] linea de color debajo del encabezado
 * @param {string[]} [opciones.lineas] cuerpo: una carta o una jugada por linea
 * @param {string} [opciones.pie] linea al pie
 * @param {string} [opciones.nota] texto extra debajo del subtitulo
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
  const menciones = [jidUsuario(jugador)]

  const texto = textoDeMano({ titulo, subtitulo, lineas, pie, nota, mencion })

  /** Entrega al chat directo. Devuelve false si WhatsApp no deja escribir. */
  const porPrivado = async () => {
    try {
      const destino = await jidPrivado(sock, grupo, jugador)
      await sock.sendMessage(destino, { text: texto })
      return true
    } catch (err) {
      log.aviso(
        `mano-grupo · no se pudo entregar la mano de ${nombre || jugador} por privado: ${err?.message || err}`
      )
      return false
    }
  }

  const modo = modoEntrega()

  if (modo === 'privado') {
    if (await porPrivado()) return true
    await sock.sendMessage(
      grupo,
      {
        text: `${mencion} no pude mandarte tu mano al privado. Abrí el chat conmigo y pedila otra vez.`,
        mentions: menciones,
      },
      quoted ? { quoted } : undefined
    )
    return false
  }

  if (modo === 'grupo-privado') {
    try {
      const destino = await destinoDeEntrega(sock, grupo, jugador)
      await enviarSoloA(sock, grupo, destino.jid, { text: texto }, {
        direccionamiento: destino.direccionamiento,
      })
      return true
    } catch (err) {
      log.aviso(
        `mano-grupo · envío dirigido a ${nombre || jugador} falló, cae al privado: ${err?.message || err}`
      )
    }
    if (await porPrivado()) return true
    await sock.sendMessage(
      grupo,
      {
        text: `${mencion} no pude mandarte tu mano. Abrí el chat conmigo y pedila otra vez.`,
        mentions: menciones,
      },
      quoted ? { quoted } : undefined
    )
    return false
  }

  // Camino por defecto: el grupo, con el envoltorio de ver una vez
  try {
    await sock.sendMessage(
      grupo,
      { text: texto, viewOnce: true, mentions: menciones },
      quoted ? { quoted } : undefined
    )
    return true
  } catch (err) {
    log.aviso(
      `mano-grupo · no se pudo entregar la mano de ${nombre || jugador} en el grupo, cae al privado: ${err?.message || err}`
    )
  }

  if (await porPrivado()) return true

  await sock.sendMessage(
    grupo,
    {
      text: `${mencion} no pude entregarte tu mano ahora. Pedila otra vez en un momento.`,
      mentions: menciones,
    },
    quoted ? { quoted } : undefined
  )
  return false
}
