import { OWNER_NUM, esOwnerMsg, pnParaLid } from '../lib/owner.js'
import { destinoDeEntrega, enviarSoloA, modoEntrega, textoDeMano } from '../lib/mano-grupo.js'
import { jidPrivado } from '../lib/privado.js'
import { esGrupo } from '../lib/grupo.js'
import { log } from '../lib/logger.js'

/** Las tres formas en que WhatsApp puede llevar la mano a un jugador */
const MODOS = ['privado', 'grupo', 'ver-una-vez']

/** Texto de la mano de prueba, con el número de la variante */
function manoDePrueba(n, sender) {
  const quien = `@${String(sender || '').split('@')[0].split(':')[0]}`
  return textoDeMano({
    titulo: `Prueba ${n} de ${MODOS.length}`,
    subtitulo: `variante ${MODOS[n - 1]}`,
    lineas: ['Si lees esto, esta variante llega', 'Nadie más en el grupo debería verla'],
    pie: 'Nada que jugar: es una prueba',
    mencion: quien,
  })
}

/**
 * Diagnóstico de la entrega de manos (solo owner).
 *
 * Uso, dentro del grupo donde se juega:
 *   `.manotest`              manda las tres variantes numeradas
 *   `.manotest privado`      solo el chat directo
 *   `.manotest grupo`        solo el sobre dirigido al grupo
 *   `.manotest ver-una-vez`  solo el envoltorio de ver una vez
 *
 * Con las tres numeradas se puede comparar de un vistazo: la que se parezca a
 * la de otro bot dice qué camino usa ese bot. Si la mano llega en la 1 y no en
 * las otras dos, el camino es el privado. Si llega en la 3 con aviso de "solo
 * es visible para ti", el camino es el envoltorio de ver una vez.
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

  const pedido = String(args[0] || '').trim().toLowerCase()
  const cuales = pedido
    ? MODOS.includes(pedido)
      ? [pedido]
      : null
    : MODOS

  if (!cuales) {
    await sock.sendMessage(jid, {
      text: [
        '🎴 Variante desconocida.',
        '',
        `Opciones: ${MODOS.map((m) => `\`${m}\``).join(' · ')}`,
        'Sin argumento manda las tres numeradas.',
      ].join('\n'),
      quoted: citar,
    })
    return
  }

  const lineas = [`🎴 Modo del bot: \`${modoEntrega()}\``, '']

  for (let i = 0; i < MODOS.length; i++) {
    const modo = MODOS[i]
    if (!cuales.includes(modo)) continue

    const n = MODOS.indexOf(modo) + 1
    const texto = manoDePrueba(n, sender)
    const inicio = Date.now()

    try {
      if (modo === 'privado') {
        const destino = await jidPrivado(sock, jid, sender)
        await sock.sendMessage(destino, { text: texto })
        lineas.push(`✅ *${n}. privado* → \`${destino}\``)
      } else if (modo === 'grupo') {
        const destino = await destinoDeEntrega(sock, jid, sender)
        await enviarSoloA(sock, jid, destino.jid, { text: texto }, {
          direccionamiento: destino.direccionamiento,
        })
        lineas.push(`⚠️ *${n}. grupo* → \`${destino.jid}\` (${destino.direccionamiento})`)
      } else {
        await sock.sendMessage(
          jid,
          { text: texto, viewOnce: true },
          citar ? { quoted: citar } : undefined
        )
        lineas.push(`✅ *${n}. ver-una-vez* → al grupo`)
      }
    } catch (err) {
      log.error(`Error en .manotest (${modo})`, err)
      lineas.push(`❌ *${n}. ${modo}* → \`${err?.message || err}\``)
    }

    lineas.push(`   _${Date.now() - inicio} ms_`)
  }

  lineas.push('')
  lineas.push('_Compará con la de Nekos.club: la que se vea igual dice qué camino usa._')

  await sock.sendMessage(jid, { text: lineas.join('\n') }, citar ? { quoted: citar } : undefined)
}
