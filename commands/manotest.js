import { OWNER_NUM, esOwnerMsg, pnParaLid } from '../lib/owner.js'
import { destinoDeEntrega, enviarSoloA, modoEntrega, textoDeMano } from '../lib/mano-grupo.js'
import { jidPrivado } from '../lib/privado.js'
import { esGrupo } from '../lib/grupo.js'
import { log } from '../lib/logger.js'

/**
 * Las formas en que se puede intentar dejar la mano en el grupo.
 *
 * Las tres primeras son las que entiende `UNO_ENTREGA`. Las tres últimas son
 * variantes del sobre dirigido, que difieren en lo que el servidor valida antes
 * de aceptar un `<to>` suelto dentro de `<participants>`: el `phash` y la
 * identidad firmada del dispositivo. Si alguna de esas tres llega, es la que
 * usa el bot que sí lo consigue.
 */
const VARIANTES = [
  { clave: 'privado', etiqueta: 'privado', tipo: 'privado' },
  { clave: 'ver-una-vez', etiqueta: 'ver-una-vez · legible por todos', tipo: 'grupo-visible' },
  { clave: 'grupo', etiqueta: 'grupo · phash uno', tipo: 'dirigido', phash: 'uno' },
  { clave: 'grupo-sin-phash', etiqueta: 'grupo · sin phash', tipo: 'dirigido', phash: 'ninguno' },
  { clave: 'grupo-phash-grupo', etiqueta: 'grupo · phash del grupo', tipo: 'dirigido', phash: 'grupo' },
  { clave: 'grupo-identidad', etiqueta: 'grupo · con identidad', tipo: 'dirigido', phash: 'uno', identidad: true },
]

/** Texto de la mano de prueba, con el número y el nombre de la variante */
function manoDePrueba(n, variante, sender) {
  const quien = `@${String(sender || '').split('@')[0].split(':')[0]}`
  return textoDeMano({
    titulo: `Prueba ${n} de ${VARIANTES.length}`,
    subtitulo: variante.etiqueta,
    lineas: ['Si lees esto, esta variante llega', 'Nadie más en el grupo debería verla'],
    pie: 'Nada que jugar: es una prueba',
    mencion: quien,
  })
}

/**
 * Diagnóstico de la entrega de manos (solo owner).
 *
 * Uso, dentro del grupo donde se juega:
 *   `.manotest`          manda todas las variantes numeradas
 *   `.manotest grupo`    solo una, por su clave
 *
 * Cada variante dice su número y su nombre en el propio mensaje, así que la que
 * se parezca a la de otro bot dice qué camino usa ese bot.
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
  const elegidas = pedido
    ? VARIANTES.filter((v) => v.clave === pedido || v.etiqueta === pedido)
    : VARIANTES

  if (!elegidas.length) {
    await sock.sendMessage(jid, {
      text: [
        '🎴 Variante desconocida.',
        '',
        VARIANTES.map((v, i) => `${i + 1}. \`${v.clave}\``).join('\n'),
        '',
        'Sin argumento manda todas.',
      ].join('\n'),
      quoted: citar,
    })
    return
  }

  const lineas = [`🎴 Modo del bot: \`${modoEntrega()}\``, '']

  for (const variante of elegidas) {
    const n = VARIANTES.indexOf(variante) + 1
    const texto = manoDePrueba(n, variante, sender)
    const inicio = Date.now()

    try {
      if (variante.tipo === 'privado') {
        const destino = await jidPrivado(sock, jid, sender)
        await sock.sendMessage(destino, { text: texto })
        lineas.push(`✅ *${n}. ${variante.etiqueta}* → \`${destino}\``)
      } else if (variante.tipo === 'grupo-visible') {
        await sock.sendMessage(
          jid,
          { text: texto, viewOnce: true },
          citar ? { quoted: citar } : undefined
        )
        lineas.push(`✅ *${n}. ${variante.etiqueta}* → al grupo`)
      } else {
        const destino = await destinoDeEntrega(sock, jid, sender)
        await enviarSoloA(sock, jid, destino.jid, { text: texto }, {
          direccionamiento: destino.direccionamiento,
          phash: variante.phash || 'uno',
          identidad: Boolean(variante.identidad),
        })
        lineas.push(`⚠️ *${n}. ${variante.etiqueta}* → \`${destino.jid}\` (${destino.direccionamiento})`)
      }
    } catch (err) {
      log.error(`Error en .manotest (${variante.clave})`, err)
      lineas.push(`❌ *${n}. ${variante.etiqueta}* → \`${err?.message || err}\``)
    }

    lineas.push(`   _${Date.now() - inicio} ms_`)
  }

  lineas.push('')
  lineas.push('_⚠️ = salió sin error pero el servidor puede haberlo descartado._')
  lineas.push('_La que aparezca en el grupo dice qué camino funciona._')

  await sock.sendMessage(jid, { text: lineas.join('\n') }, citar ? { quoted: citar } : undefined)
}
