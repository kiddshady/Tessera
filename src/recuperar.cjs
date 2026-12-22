'use strict';

// Si se cae la interfaz, vuelve sola.
//
// El renderer es un proceso aparte y se puede caer (memoria, GPU, un bug de
// Chromium). Sin nadie escuchando, la ventana queda en blanco hasta cerrar la app.
// Lo guardado vive en el proceso principal, así que recargar alcanza. Con tope: si se
// cae más de MAX veces en POR_MS, algo la tira apenas arranca y recargar sería un
// bucle. (Es packages/core/main/recuperar.cjs, de Rad.)

const MAX = 3;
const POR_MS = 60_000;
const DEMORA_MS = 300;

/** `alCaer()` corre antes de recargar, para soltar lo que la ventana tenía abierto. */
function mantenerViva(win, { alCaer = null } = {}) {
  let caidas = [];
  win.webContents.on('render-process-gone', (_e, d) => {
    // Cerrar la ventana también termina el proceso: eso no es una caída.
    if (d?.reason === 'clean-exit') return;
    alCaer?.();
    const ahora = Date.now();
    caidas = caidas.filter((t) => ahora - t < POR_MS);
    caidas.push(ahora);
    if (caidas.length > MAX) {
      console.error(`[ventana] la interfaz se cayó ${caidas.length} veces seguidas: no se recarga más`);
      return;
    }
    console.error(`[ventana] la interfaz se cayó (${d?.reason}): se recarga`);
    setTimeout(() => { if (!win.isDestroyed()) win.webContents.reload(); }, DEMORA_MS);
  });
}

module.exports = { mantenerViva, MAX };
