import { OWNER_NUM, esOwnerMsg, pnParaLid } from '../lib/owner.js'
import { destinoDeEntrega, enviarSoloA, modoEntrega, textoDeMano } from '../lib/mano-grupo.js'
import { jidPrivado } from '../lib/privado.js'
import { esGrupo } from '../lib/grupo.js'
import { log } from '../lib/logger.js'

/**
 * Diagnóstico de la entrega de manos (solo owner).
 *
 * Uso, dentro del grupo donde se juega:
 *   `.manotest`   entrega una mano de prueba por el camino configurado
 *
 * Sirve para separar las dos cosas que se ven igual desde el chat: el envío
 * falla, o el envío sale y WhatsApp lo descarta. En `grupo-privado` el envío
 * siempre resuelve sin error y el mensaje nunca aparece: no existe entrega
 * privada dentro de un grupo. En `privado` el mensaje o llega o el envío falla,
 * y el fallo es el que se reporta.
 *
 * Si el que escribe no se reconoce como owner, la respuesta trae sus
 * identificadores y el número configurado. En un grupo LID el remitente llega
 * sin número: eso es lo que hay que mirar cuando el dueño queda afuera.
 */
export default async ({ sock, jid, msg, sender, args = [] }) => {
  const citar = msg?.message ? msg : undefined

  if (!esOwnerMsg({ msg, sender, sock })) {
    const key = msg?.key || {}
    const lid = String(sender || key.participant || '').split('@')[0].split(':')[0]
    const resuelto = lid ? pnParaLid(lid) : null
    await sock.sendMessage(jid, {
      text: [
        '⛔ Solo el propietario puede probar la entrega de manos.',
        '',
        `Remitente: \`${sender || 'desconocido'}\``,
        `Participante: \`${key.participant || '—'}\``,
        `Alterno: \`${key.participantAlt || '—'}\``,
        `LID → número: \`${resuelto || 'sin mapeo'}\``,
        `Número configurado: \`${OWNER_NUM}\``,
        '',
        resuelto && resuelto !== OWNER_NUM
          ? '_El LID resuelve a otro número: el que escribe no es el owner configurado._'
          : '_El LID no tiene mapeo todavía. El bot lo resuelve al conectar y en el primer mensaje._',
      ].join('\n'),
      quoted: citar,
    })
    return
  }

  if (!esGrupo(jid)) {
    await sock.sendMessage(jid, {
      text: '🎴 Corré `.manotest` *dentro del grupo* donde se juega.',
      quoted: citar,
    })
    return
  }

  const modo = modoEntrega()

  const texto = textoDeMano({
    titulo: 'Prueba de entrega',
    subtitulo: `modo ${modo}`,
    lineas: ['Si lees esto, tu mano llega', 'Nadie más en el grupo la ve'],
    pie: 'Nada que jugar: es una prueba',
    mencion: `@${String(sender || '').split('@')[0].split(':')[0]}`,
  })

  const inicio = Date.now()

  if (modo === 'privado') {
    try {
      const destino = await jidPrivado(sock, jid, sender)
      await sock.sendMessage(destino, { text: texto })
      await sock.sendMessage(jid, {
        text: [
          '✅ La mano salió al privado.',
          '',
          `Destino: \`${destino}\``,
          `Modo: \`${modo}\``,
          `Tardó ${Date.now() - inicio} ms`,
          '',
          '_Mirá el chat directo con el bot: la mano tiene que estar ahí._',
        ].join('\n'),
        quoted: citar,
      })
    } catch (err) {
      log.error('Error en comando .manotest', err)
      await sock.sendMessage(jid, {
        text: [
          '❌ No se pudo entregar al privado.',
          '',
          `\`${err?.message || err}\``,
          '',
          '_WhatsApp solo deja escribirte si ya abriste el chat con el bot una vez._',
        ].join('\n'),
        quoted: citar,
      })
    }
    return
  }

  if (modo === 'grupo-privado') {
    try {
      const destino = await destinoDeEntrega(sock, jid, sender)
      const id = await enviarSoloA(sock, jid, destino.jid, { text: texto }, {
        direccionamiento: destino.direccionamiento,
      })
      await sock.sendMessage(jid, {
        text: [
          '⚠️ El sobre dirigido salió, pero eso no significa que llegue.',
          '',
          `Destino: \`${destino.jid}\``,
          `Direccionamiento: \`${destino.direccionamiento}\``,
          `Id: \`${id}\``,
          `Tardó ${Date.now() - inicio} ms`,
          '',
          '_WhatsApp no tiene entrega privada dentro de un grupo: descarta el paquete sin devolver error. Si no aparece, no es un fallo del bot. Cambiá a `UNO_ENTREGA=privado`._',
        ].join('\n'),
        quoted: citar,
      })
    } catch (err) {
      log.error('Error en comando .manotest', err)
      await sock.sendMessage(jid, {
        text: ['❌ El envío dirigido falló antes de salir.', '', `\`${err?.message || err}\``].join('\n'),
        quoted: citar,
      })
    }
    return
  }

  try {
    await sock.sendMessage(jid, { text: texto, viewOnce: true }, citar ? { quoted: citar } : undefined)
    await sock.sendMessage(jid, {
      text: [
        '✅ Mano de ver una vez enviada.',
        '',
        `Modo: \`${modo}\``,
        `Tardó ${Date.now() - inicio} ms`,
        '',
        '_Cualquiera del grupo puede abrirla. Solo sirve en grupos de confianza._',
      ].join('\n'),
      quoted: citar,
    })
  } catch (err) {
    log.error('Error en comando .manotest', err)
    await sock.sendMessage(jid, {
      text: ['❌ No se pudo enviar la mano.', '', `\`${err?.message || err}\``].join('\n'),
      quoted: citar,
    })
  }
}
