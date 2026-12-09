'use strict';

/* ═══════════════════════════════════════════════════════════════════════════
   TESSERA — la bóveda
   Las cuentas viven como archivos JSON en `data/accounts/`, igual que
   cualquier colección de Onyx: legibles, versionables, un archivo por cuenta.
   Lo único que NO va en claro es la clave TOTP: se cifra con `safeStorage`
   (en Windows, DPAPI atado a tu usuario) y se guarda como `secretEnc`.

   Trampa conocida (memoria `electron-safestorage-windows`): la llave de
   safeStorage vive en el `Local State` del userData de la app. Si ese
   directorio desaparece, los `secretEnc` quedan ilegibles para siempre. Por
   eso existe el respaldo en texto plano (Ajustes → Respaldo) y por eso una
   cuenta que no se pudo descifrar se muestra como `broken` en vez de
   desaparecer en silencio: que se vea, y que se restaure desde el respaldo.
   ═══════════════════════════════════════════════════════════════════════════ */

const { safeStorage } = require('electron');
const store = require('./store.cjs');

const col = store.collection('accounts');

const available = () => {
  try { return safeStorage.isEncryptionAvailable(); } catch { return false; }
};

/** Cómo se guarda una clave: cifrada si se puede, en claro (y marcado) si no. */
function seal(secret) {
  if (available()) return { secretEnc: safeStorage.encryptString(secret).toString('base64'), secret: undefined };
  return { secret, secretEnc: undefined };
}

/** La clave de un archivo, o null si no se pudo descifrar. */
function open(item) {
  if (item.secretEnc) {
    try { return safeStorage.decryptString(Buffer.from(item.secretEnc, 'base64')); } catch { return null; }
  }
  return typeof item.secret === 'string' ? item.secret : null;
}

/** La forma que ve el renderer: la clave en claro y dos banderas de estado.
 *  Si no se pudo descifrar (`broken`), conserva su `secretEnc` original para
 *  poder restaurarla idéntica al deshacer un borrado. */
function publicShape(item) {
  const secret = open(item);
  const { secretEnc, ...rest } = item;
  const broken = secret === null;
  return broken && secretEnc
    ? { ...rest, secret, secretEnc, sealed: true, broken: true }
    : { ...rest, secret, sealed: !!secretEnc, broken };
}

// Archivos apartados como `.corrupto-<ts>` al listar, para avisarle a la UI.
let apartados = [];

async function list() {
  const items = await col.list({ onCorrupt: (nombre) => apartados.push(nombre) });
  return items
    .sort((a, b) => (a.order ?? a.createdAt ?? 0) - (b.order ?? b.createdAt ?? 0))
    .map(publicShape);
}

/** Devuelve y vacía los nombres de archivos apartados por corruptos al listar. */
function takeCorrupt() {
  const out = apartados;
  apartados = [];
  return out;
}

function cleanMeta(acc) {
  const s = (v, max) => String(v ?? '').trim().slice(0, max);
  return {
    id: store.assertId(acc.id),
    issuer: s(acc.issuer, 80),
    account: s(acc.account, 120),
    algorithm: ['SHA1', 'SHA256', 'SHA512'].includes(acc.algorithm) ? acc.algorithm : 'SHA1',
    digits: [6, 7, 8].includes(acc.digits) ? acc.digits : 6,
    period: Number.isInteger(acc.period) && acc.period >= 5 && acc.period <= 300 ? acc.period : 30,
    createdAt: Number(acc.createdAt) || Date.now(),
    updatedAt: Date.now(),
    order: Number.isFinite(acc.order) ? acc.order : (Number(acc.createdAt) || Date.now()),
  };
}

/** Guarda una cuenta. Si viene sin `secret`, conserva la clave que ya tenía en disco
 *  (o su `secretEnc` original cuando se restaura una cuenta dañada). */
async function save(acc) {
  const meta = cleanMeta(acc);
  let sealed;
  if (typeof acc.secret === 'string' && acc.secret) {
    sealed = seal(acc.secret.toUpperCase().replace(/[\s\-=]/g, ''));
  } else {
    /* Lo que está en disco manda. El `secretEnc` que trae el renderer solo
       sirve para restaurar una cuenta dañada que ya no tiene archivo. */
    const prev = await col.get(meta.id);
    if (prev) sealed = { secret: prev.secret, secretEnc: prev.secretEnc };
    else if (typeof acc.secretEnc === 'string' && acc.secretEnc) sealed = { secretEnc: acc.secretEnc };
    else throw new Error('La cuenta no tiene clave.');
  }
  const item = { ...meta, ...sealed };
  // Sin claves `undefined` en el JSON: el archivo se lee a mano.
  for (const k of Object.keys(item)) if (item[k] === undefined) delete item[k];
  await col.save(item);
  return publicShape(item);
}

const remove = (id) => col.remove(store.assertId(id));
const nextId = () => col.nextId('a');

module.exports = { available, list, takeCorrupt, save, remove, nextId, dir: col.dir };
