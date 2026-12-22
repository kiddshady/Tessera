'use strict';

/* ═══════════════════════════════════════════════════════════════════════════
   TESSERA — lectura de QR
   Todo pasa por acá y todo termina en la misma función: una NativeImage se
   convierte a RGBA y jsQR la lee. Tres fuentes:

     · la pantalla   → desktopCapturer, a resolución física. La ventana se
                       esconde antes de capturar: si el QR está justo debajo
                       de Tessera, taparlo con la propia app sería ridículo.
     · un archivo    → diálogo nativo del sistema (PNG/JPEG, lo que entiende
                       nativeImage.createFromPath).
     · el portapapeles → primero como imagen, y si no hay, como texto
                       otpauth:// pegado.

   Devuelve el texto del QR, o null. Decidir qué significa ese texto (parsear
   la URI, validar) es cosa del renderer: acá solo se lee.
   ═══════════════════════════════════════════════════════════════════════════ */

const { desktopCapturer, screen, nativeImage, clipboard, dialog } = require('electron');
const jsQR = require('jsqr');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* Lo que sirve acá: el alta de una cuenta o la transferencia de Google. */
const ES_CUENTA = /^otpauth(-migration)?:/i;
const MAX_QR = 6;

/** NativeImage → texto del QR de una cuenta. Si solo hay otros QR, el primero de
 *  ellos (así se puede decir que ese no sirve); sin ninguno, null. */
function decodeImage(img) {
  if (!img || img.isEmpty()) return null;
  const { width, height } = img.getSize();
  if (!width || !height) return null;
  const bgra = img.toBitmap();
  const rgba = new Uint8ClampedArray(width * height * 4);
  // toBitmap entrega BGRA (el orden nativo de Skia); jsQR quiere RGBA.
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = bgra[i + 2];
    rgba[i + 1] = bgra[i + 1];
    rgba[i + 2] = bgra[i];
    rgba[i + 3] = 255;
  }
  // jsQR devuelve uno por pasada: el que no sirve se tapa y se vuelve a buscar.
  let otro = null;
  for (let i = 0; i < MAX_QR; i++) {
    const found = jsQR(rgba, width, height, { inversionAttempts: 'attemptBoth' });
    if (!found) break;
    if (ES_CUENTA.test(found.data)) return found.data;
    otro ||= found.data || null;
    tapar(rgba, width, height, found.location);
  }
  return otro;
}

/** Pinta de blanco el rectángulo de un QR ya leído. */
function tapar(rgba, width, height, loc) {
  const puntas = [loc.topLeftCorner, loc.topRightCorner, loc.bottomLeftCorner, loc.bottomRightCorner];
  const xs = puntas.map((p) => p.x);
  const ys = puntas.map((p) => p.y);
  const x0 = Math.max(0, Math.floor(Math.min(...xs)));
  const x1 = Math.min(width, Math.ceil(Math.max(...xs)) + 1);
  const y0 = Math.max(0, Math.floor(Math.min(...ys)));
  const y1 = Math.min(height, Math.ceil(Math.max(...ys)) + 1);
  for (let y = y0; y < y1; y++) rgba.fill(255, (y * width + x0) * 4, (y * width + x1) * 4);
}

/** Captura cada pantalla a su resolución real y devuelve el QR de una cuenta, esté
 *  en el monitor que esté. */
async function fromScreen(win) {
  const visible = !!win && !win.isDestroyed() && win.isVisible();
  if (visible) win.hide();
  try {
    // El compositor necesita un momento para pintar lo que había debajo.
    if (visible) await sleep(320);
    const displays = screen.getAllDisplays();
    const size = displays.reduce((m, d) => ({
      width: Math.max(m.width, Math.round(d.size.width * d.scaleFactor)),
      height: Math.max(m.height, Math.round(d.size.height * d.scaleFactor)),
    }), { width: 0, height: 0 });
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size });
    let otro = null;
    for (const s of sources) {
      const data = decodeImage(s.thumbnail);
      if (data && ES_CUENTA.test(data)) return data;
      otro ||= data;
    }
    return otro;
  } finally {
    if (visible && win && !win.isDestroyed()) win.show();
  }
}

async function fromFile(win) {
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: 'Imagen con el código QR',
    filters: [{ name: 'Imágenes', extensions: ['png', 'jpg', 'jpeg'] }],
    properties: ['openFile'],
  });
  if (canceled || !filePaths?.[0]) return undefined;   // cancelado ≠ sin QR
  const img = nativeImage.createFromPath(filePaths[0]);
  if (img.isEmpty()) throw new Error('No pude leer esa imagen (solo PNG o JPEG).');
  return decodeImage(img);
}

/* Desde Electron 44 el portapapeles del main es el de la web: asíncrono y
   sin readImage. Una imagen copiada llega como un item con image/png. */
async function fromClipboard() {
  for (const item of await clipboard.read()) {
    if (!item.types.includes('image/png')) continue;
    const png = Buffer.from(await (await item.getType('image/png')).arrayBuffer());
    const data = decodeImage(nativeImage.createFromBuffer(png));
    if (data) return data;
  }
  const text = ((await clipboard.readText()) || '').trim();
  return ES_CUENTA.test(text) ? text : null;
}

module.exports = { decodeImage, fromScreen, fromFile, fromClipboard };
