/**
 * Fuentes para las tarjetas dibujadas con sharp.
 *
 * sharp usa librsvg, y librsvg resuelve las familias tipográficas por
 * fontconfig. En un contenedor mínimo —el que da Pterodactyl, por ejemplo—
 * fontconfig no tiene `fonts.conf`, y el error que suelta es:
 *
 *   Fontconfig error: Cannot load default config file: File not found
 *
 * Sin configuración no hay ninguna fuente disponible, así que el SVG se
 * rasteriza igual pero **el texto no aparece**: queda el fondo y la barra de
 * acento. La tarjeta llega, se ve vacía, y no hay error que lo explique.
 *
 * Este módulo arma un `fonts.conf` que apunta a los directorios que sí existan
 * en la máquina y lo deja en `FONTCONFIG_FILE` antes de que sharp dibuje nada.
 * Si no hay ni un directorio de fuentes, devuelve el motivo para que quien
 * llama pueda mandar la mano como texto en vez de una imagen en blanco.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** Directorios donde las distribuciones suelen dejar las fuentes */
const DIRECTORIOS = [
  '/usr/share/fonts',
  '/usr/local/share/fonts',
  '/usr/share/fonts/truetype',
  '/usr/share/fonts/TTF',
  '/usr/share/fonts/opentype',
  '/system/fonts',
  path.join(os.homedir(), '.fonts'),
  path.join(os.homedir(), '.local', 'share', 'fonts'),
]

const ARCHIVO = path.join(process.cwd(), 'data', 'fuentes', 'fonts.conf')

let resultado = null

/** Directorios de fuentes que existen de verdad en esta máquina */
export function directoriosDeFuentes() {
  const encontrados = []
  for (const dir of DIRECTORIOS) {
    try {
      if (fs.statSync(dir).isDirectory()) encontrados.push(dir)
    } catch {
      // no existe: se sigue
    }
  }
  return encontrados
}

/** Escapa un texto para que entre como nodo de XML */
function escapar(valor) {
  return String(valor)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/**
 * Prepara fontconfig una sola vez. Llamarlo de nuevo devuelve el mismo
 * resultado sin volver a tocar el disco.
 *
 * @param {{forzar?: boolean}} [opciones]
 * @returns {{ok: boolean, archivo: string|null, directorios: string[], motivo: string}}
 */
export function asegurarFuentes({ forzar = false } = {}) {
  if (resultado && !forzar) return resultado

  if (process.env.FONTCONFIG_FILE) {
    const existe = fs.existsSync(process.env.FONTCONFIG_FILE)
    resultado = {
      ok: existe,
      archivo: process.env.FONTCONFIG_FILE,
      directorios: directoriosDeFuentes(),
      motivo: existe ? 'FONTCONFIG_FILE ya definido' : 'FONTCONFIG_FILE apunta a un archivo inexistente',
    }
    return resultado
  }

  const directorios = directoriosDeFuentes()
  if (!directorios.length) {
    resultado = {
      ok: false,
      archivo: null,
      directorios,
      motivo: 'no hay ningún directorio de fuentes en la máquina',
    }
    return resultado
  }

  const cache = path.join(os.tmpdir(), 'beerus-fontconfig')
  const xml = `<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">
<fontconfig>
  <cachedir>${escapar(cache)}</cachedir>
${directorios.map((dir) => `  <dir>${escapar(dir)}</dir>`).join('\n')}
  <selectfont>
    <acceptfont>
      <pattern>
        <patelt name="family"><string>sans-serif</string></patelt>
      </pattern>
    </acceptfont>
  </selectfont>
</fontconfig>
`

  try {
    fs.mkdirSync(path.dirname(ARCHIVO), { recursive: true })
    fs.mkdirSync(cache, { recursive: true })
    fs.writeFileSync(ARCHIVO, xml, 'utf8')
    process.env.FONTCONFIG_FILE = ARCHIVO
    resultado = { ok: true, archivo: ARCHIVO, directorios, motivo: 'configuración generada' }
  } catch (err) {
    resultado = {
      ok: false,
      archivo: null,
      directorios,
      motivo: `no se pudo escribir la configuración: ${err?.message || err}`,
    }
  }

  return resultado
}

/** Solo para las pruebas: olvida el resultado cacheado */
export function reiniciarFuentes() {
  resultado = null
}
