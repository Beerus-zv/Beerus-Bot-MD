import { OWNER_NUM, esOwnerMsg, pnParaLid } from '../lib/owner.js'
import { destinoDeEntrega, enviarSoloA, modoEntrega } from '../lib/mano-grupo.js'
import { esGrupo } from '../lib/grupo.js'
import { log } from '../lib/logger.js'

/**
 * Diagnóstico de la entrega dirigida (solo owner).
 *
 * Uso, dentro del grupo donde se juega:
 *   `.manotest`   manda una mano de prueba cifrada solo para vos
 *
 * Sirve para separar las dos cosas que se ven igual desde el chat: el envío
 * dirigido falla, o el envío dirigido sale y el servidor lo descarta. Si el
 * mensaje aparece, el camino funciona; si no aparece y el log no tiene error,
 * el servidor lo tiró.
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
      text: '🎴 Corré `.manotest` *dentro del grupo* donde se juega: la prueba es del envío al grupo.',
      quoted: citar,
    })
    return
  }

  await sock.sendMessage(jid, {
    text: '🎴 Probando la entrega dirigida. Si en unos segundos no ves una mano que solo ves vos, el servidor la descartó.',
    quoted: citar,
  })

  try {
    const destino = await destinoDeEntrega(sock, jid, sender)
    const texto = [
      '🃏 *Prueba de entrega*',
      '_Si ves este mensaje, el envío dirigido funciona._',
      '',
      '• Nadie más en el grupo debería verlo',
      `• Modo: ${modoEntrega()}`,
      '',
      '_este mensaje solo es visible para ti_',
    ].join('\n')

    const inicio = Date.now()
    const id = await enviarSoloA(sock, jid, destino.jid, { text: texto }, {
      direccionamiento: destino.direccionamiento,
    })

    await sock.sendMessage(jid, {
      text: [
        '✅ El envío dirigido *salió* sin error.',
        '',
        `Destino: \`${destino.jid}\``,
        `Direccionamiento: \`${destino.direccionamiento}\``,
        `Modo: \`${modoEntrega()}\``,
        `Id: \`${id}\``,
        `Tardó ${Date.now() - inicio} ms`,
        '',
        '_Si la mano no aparece, el servidor descartó el paquete: mirá el log, no va a haber error. Cambiá a `UNO_ENTREGA=privado`._',
      ].join('\n'),
      quoted: citar,
    })
  } catch (err) {
    log.error('Error en comando .manotest', err)
    await sock.sendMessage(jid, {
      text: [
        '❌ El envío dirigido *falló* antes de salir.',
        '',
        `\`${err?.message || err}\``,
        '',
        '_Con este error sí hay caída automática a ver-una-vez en el juego._',
      ].join('\n'),
      quoted: citar,
    })
  }
}
