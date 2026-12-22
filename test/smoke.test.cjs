/* ═══════════════════════════════════════════════════════════════════════════
   Humo de Tessera: monta la app de verdad y la usa como una persona.

   `npm run smoke`. Necesita Electron (por eso no está en `npm test`).

   Lo que busca es lo que un test de unidad no ve: que una cuenta entre por la
   UI y quede cifrada en disco, que el código de la fila sea el que da el
   motor, que borrar NO pregunte y que "Deshacer" la traiga de vuelta, que los
   overlays caigan dentro de la ventana, y que el escaneo de pantalla lea un
   QR que está realmente en pantalla (una segunda ventana lo muestra).
   ═══════════════════════════════════════════════════════════════════════════ */

const { app, BrowserWindow, clipboard, ClipboardItem, nativeImage, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');

const ROOT = path.join(__dirname, '..');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'tessera-smoke-'));
process.env.TESSERA_DATA = DATA;   // antes de cargar el store: la carpeta de datos se fija al requerir

const SECRET = 'JBSWY3DPEHPK3PXP';
const W = 1100; const H = 720;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0; let fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  ok   ${n}`); } else { fail++; console.log(`  FALLA ${n} ${x}`); } };
const bail = (w, e) => { console.log(`ABORTADO ${w}`, e?.stack || e || ''); app.exit(3); };
process.on('unhandledRejection', (e) => bail('rechazo', e));
process.on('uncaughtException', (e) => bail('excepción', e));
setTimeout(() => bail('timeout de 120s'), 120000);

app.whenReady().then(async () => {
  let win = null;
  require(path.join(ROOT, 'src', 'ipc.cjs')).register({ getWin: () => win });
  const actualizador = require(path.join(ROOT, 'src', 'actualizador.cjs'));
  const qr = require(path.join(ROOT, 'src', 'qr.cjs'));
  const { totp } = await import('../renderer/js/totp.js');

  win = new BrowserWindow({
    x: -20000, y: -20000, width: W, height: H,
    frame: false, show: false, paintWhenInitiallyHidden: true, backgroundColor: '#0a0b0d',
    webPreferences: { preload: path.join(ROOT, 'preload.cjs'), contextIsolation: true },
  });
  const errores = [];
  win.webContents.on('console-message', (e) => { if (e.level >= 2) errores.push(`${e.level}: ${e.message}`); });
  actualizador.iniciar(() => win);   // como en main.cjs: desde el código fuente queda "sin soporte"
  await win.loadFile(path.join(ROOT, 'renderer', 'index.html'));
  win.show();
  await sleep(2200);

  const js = (c) => win.webContents.executeJavaScript(c);
  // navigator.clipboard exige que el documento tenga el foco, y en una máquina
  // en uso el foco lo tiene quien está clickeando. Se intercepta la escritura
  // para probar la lógica de copiar sin depender de eso.
  await js(`navigator.clipboard.writeText = (t) => { window.__copied = String(t); return Promise.resolve(); }; true`);
  const copied = () => js(`window.__copied || ''`);
  const resetCopied = () => js(`window.__copied = ''; true`);
  const click = (sel) => js(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.click(); return true; })()`);
  const setVal = (sel, v) => js(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false;
    el.value = ${JSON.stringify(v)}; el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  const count = (sel) => js(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
  const text = (sel) => js(`document.querySelector(${JSON.stringify(sel)})?.textContent.trim() ?? null`);
  const rect = (sel) => js(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
  const inside = (r) => r && r.x >= 0 && r.y >= 0 && r.x + r.w <= W && r.y + r.h <= H && r.w > 0 && r.h > 0;
  const expected = async () => {
    const now = Date.now();
    const a = (await totp(SECRET, { now })).code;
    const b = (await totp(SECRET, { now: now - 1500 })).code;   // por si el test cae justo en un borde de período
    const c = (await totp(SECRET, { now: now + 30000 })).code;  // copiar en los últimos 3 s da el siguiente, adrede (copyCode)
    return [a, b, c];
  };
  const files = () => fs.existsSync(path.join(DATA, 'accounts')) ? fs.readdirSync(path.join(DATA, 'accounts')).filter((f) => f.endsWith('.json')) : [];

  console.log('\n1. Arranque');
  ok('el splash se fue', !(await js(`!!document.getElementById('boot-splash')`)));
  ok('el shell está montado', await js(`!!document.querySelector('.ox-titlebar') && !!document.querySelector('.ox-rail')`));
  ok('los <i data-icon> se reemplazaron por SVG', !(await js(`!!document.querySelector('i[data-icon]')`)));
  ok('arranca en el estado vacío', (await text('.ox-empty__title')) === 'Ninguna cuenta todavía');
  ok('la statusbar dice cómo se guardan las claves', /cifradas|Sin cifrar/.test(await text('#stat-vault')));

  console.log('\n2. Alta a mano por la UI: modal → confirmación → fila');
  await click('[data-action="manual"]');
  await sleep(500);
  ok('abre el modal', await js(`!!document.querySelector('.ox-modal')`));
  ok('el modal cae dentro de la ventana', inside(await rect('.ox-modal')), JSON.stringify(await rect('.ox-modal')));
  ok('con la clave vacía, Agregar está deshabilitado', await js(`document.querySelector('.ox-modal__foot .ox-btn--primary').disabled`));
  await setVal('#f-secret', 'no es base32 1');
  ok('una clave inválida se marca', await js(`document.querySelector('#f-secret').classList.contains('is-invalid')`));
  await setVal('#f-issuer', 'PAMI');
  await setVal('#f-account', 'RecetaElectronica');
  await setVal('#f-secret', 'jbsw y3dp ehpk 3pxp');
  ok('la clave válida habilita Agregar', !(await js(`document.querySelector('.ox-modal__foot .ox-btn--primary').disabled`)));
  await click('.ox-modal__foot .ox-btn--primary');
  await sleep(700);
  ok('pasa a la confirmación con el código de ahora', (await expected()).includes((await text('.ts-preview .ts-code'))?.replace(/\s/g, '')));
  ok('la confirmación trae emisor y cuenta', (await js(`document.querySelector('#f-issuer').value`)) === 'PAMI' && (await js(`document.querySelector('#f-account').value`)) === 'RecetaElectronica');
  ok('la vista previa tiene su ruedita con segundos', /^\d+$/.test(await text('.ts-preview .ts-ring__sec')));
  if (process.env.TESSERA_SHOT) {
    // Foto del modal para quien lee: en pantalla un instante, porque off-screen
    // capturePage devuelve un frame viejo (memoria: electron-capturepage-offscreen-stale).
    const a = screen.getPrimaryDisplay().workArea;
    win.setPosition(a.x + 60, a.y + 60);
    await sleep(600);
    fs.writeFileSync(process.env.TESSERA_SHOT.replace(/\.png$/i, '-modal.png'), (await win.webContents.capturePage()).toPNG());
    win.setPosition(-20000, -20000);
    await sleep(200);
  }
  await resetCopied();
  await click('#prev-copy');
  await sleep(300);
  ok('Copiar en el modal copia el código de ahora', (await expected()).includes(await copied()), await copied());
  const secBefore = Number(await text('.ts-preview .ts-ring__sec'));
  await sleep(2100);
  const secAfter = Number(await text('.ts-preview .ts-ring__sec'));
  ok('y la ruedita corre mientras el modal está abierto', secAfter !== secBefore, `${secBefore} -> ${secAfter}`);
  await click('.ox-modal__foot .ox-btn--primary');
  await sleep(1000);

  ok('aparece la fila', (await count('.ts-acc')) === 1);
  ok('con emisor y cuenta', (await text('.ts-acc .ox-listitem__title')) === 'PAMI' && (await text('.ts-acc .ox-listitem__sub')) === 'RecetaElectronica');
  ok('el código de la fila es el del motor', (await expected()).includes((await text('.ts-acc .ts-code')).replace(/\s/g, '')));
  ok('el anillo marca los segundos', /^\d+$/.test(await text('.ts-acc .ts-ring__sec')));
  ok('el rail y la statusbar cuentan 1', (await text('[data-view="codigos"] .ox-navitem__count')) === '1' && (await text('#stat-count')) === '1');

  console.log('\n3. En disco: cifrado');
  const [f1] = files();
  ok('hay un archivo por cuenta', files().length === 1);
  const onDisk = f1 ? JSON.parse(fs.readFileSync(path.join(DATA, 'accounts', f1), 'utf8')) : {};
  ok('la clave NO está en claro', !('secret' in onDisk), JSON.stringify(Object.keys(onDisk)));
  ok('está cifrada (secretEnc)', typeof onDisk.secretEnc === 'string' && onDisk.secretEnc.length > 20 && !onDisk.secretEnc.includes(SECRET));
  ok('los metadatos sí se leen a mano', onDisk.issuer === 'PAMI' && onDisk.digits === 6 && onDisk.period === 30);
  const relisted = await js(`window.onyx.accounts.list()`);
  ok('la bóveda la descifra de vuelta', relisted[0]?.secret === SECRET && relisted[0]?.sealed === true && relisted[0]?.broken === false);

  console.log('\n4. Un clic copia');
  await resetCopied();
  await click('.ts-acc');
  await sleep(400);
  ok('el portapapeles recibe el código, sin espacios', (await expected()).includes(await copied()), await copied());
  ok('lo confirma con un toast', await js(`!!document.querySelector('.ox-toast')`));
  await resetCopied();
  await js(`document.querySelector('.ts-acc [data-act="copy"]').click(); true`);
  await sleep(300);
  ok('el botón Copiar de la fila también copia', (await expected()).includes(await copied()), await copied());

  console.log('\n4-bis. Las acciones de la fila no se quedan pegadas al clic');
  // El click() de arriba es sintético y no mueve el foco. Acá va un clic de
  // mouse de verdad, que deja la fila (tabindex) enfocada: con :focus-within
  // las acciones quedaban a la vista en la última fila clickeada aunque el
  // mouse ya se hubiera ido. Con el teclado, en cambio, SÍ tienen que verse.
  // :focus solo aplica con la ventana activa, por eso el control positivo:
  // si el foco lo tiene otra ventana, falla ese y no pasa nada de casualidad.
  win.focus();
  const mouse = (type, x, y, extra = {}) => win.webContents.sendInputEvent({ type, x: Math.round(x), y: Math.round(y), ...extra });
  const key = (keyCode, modifiers = []) => { win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers }); win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers }); };
  const actions = () => js(`Number(getComputedStyle(document.querySelector('.ts-acc .ox-rowactions')).opacity)`);
  const focused = () => js(`document.activeElement?.className || ''`);
  const fila = await rect('.ts-acc');
  const sobreAvatar = [fila.x + 40, fila.y + fila.h / 2];   // lejos del código seleccionable y de las acciones
  await mouse('mouseMove', ...sobreAvatar);
  await sleep(400);
  ok('con el mouse encima se ven', (await actions()) === 1, `opacity=${await actions()}`);
  await resetCopied();
  await mouse('mouseDown', ...sobreAvatar, { button: 'left', clickCount: 1 });
  await mouse('mouseUp', ...sobreAvatar, { button: 'left', clickCount: 1 });
  await sleep(400);
  ok('el clic de mouse copia y deja la fila enfocada', (await expected()).includes(await copied()) && /ts-acc/.test(await focused()), await focused());
  const cabecera = await rect('.ox-viewhead');
  await mouse('mouseMove', cabecera.x + cabecera.w / 2, cabecera.y + 8);
  await sleep(450);
  ok('al irse el mouse se esfuman, aunque la fila siga enfocada', (await actions()) === 0 && /ts-acc/.test(await focused()), `opacity=${await actions()} foco=${await focused()}`);
  key('Tab');
  await sleep(400);
  ok('Tab entra a Copiar y las acciones vuelven (foco de teclado adentro)', /ox-iconbtn/.test(await focused()) && (await actions()) === 1, `opacity=${await actions()} foco=${await focused()}`);
  key('Tab', ['shift']);
  await sleep(400);
  ok('Shift+Tab vuelve a la fila y siguen a la vista (foco de teclado en la fila)', /ts-acc/.test(await focused()) && (await actions()) === 1, `opacity=${await actions()} foco=${await focused()}`);
  await js(`document.activeElement?.blur(); true`);
  await sleep(300);

  console.log('\n5. Borrar NO pregunta, y se puede deshacer');
  const id = relisted[0].id;
  await js(`document.querySelector('.ts-acc [data-act="delete"]').click(); true`);
  await sleep(80);
  ok('no apareció ningún modal de confirmación', !(await js(`!!document.querySelector('.ox-modal')`)));
  ok('la fila arranca su salida animada', await js(`document.querySelector('.ts-acc')?.dataset.state === 'closing' || !document.querySelector('.ts-acc')`));
  await sleep(700);
  ok('la vista pasó al estado vacío', (await text('.ox-empty__title')) === 'Ninguna cuenta todavía');
  ok('el archivo se fue del disco', files().length === 0);
  ok('el contador volvió a 0', (await text('#stat-count')) === '0');
  const undoBtn = await rect('.ox-toast__action');
  ok('el toast ofrece Deshacer, dentro de la ventana', inside(undoBtn) && (await text('.ox-toast__action')) === 'Deshacer');
  await click('.ox-toast__action');
  await sleep(900);
  ok('la cuenta vuelve a la lista', (await count('.ts-acc')) === 1);
  ok('y al disco, con el mismo id', files().length === 1 && files()[0] === `${id}.json`);
  ok('y vuelve cifrada', !('secret' in JSON.parse(fs.readFileSync(path.join(DATA, 'accounts', files()[0]), 'utf8'))));

  console.log('\n6. Renombrar');
  await js(`document.querySelector('.ts-acc [data-act="edit"]').click(); true`);
  await sleep(500);
  await setVal('#f-issuer', 'PAMI Salud');
  await click('.ox-modal__foot .ox-btn--primary');
  await sleep(800);
  ok('el nombre nuevo se ve', (await text('.ts-acc .ox-listitem__title')) === 'PAMI Salud');
  ok('el código sigue siendo el mismo', (await expected()).includes((await text('.ts-acc .ts-code')).replace(/\s/g, '')));

  console.log('\n7. Las otras vistas');
  for (const v of ['ajustes', 'piezas', 'codigos']) {
    await click(`[data-view="${v}"]`);
    await sleep(700);
    const hijos = await js(`document.getElementById('view').children.length`);
    const activo = await js(`!!document.querySelector('[data-view="${v}"].is-active')`);
    ok(`${v}: pinta y queda activa en el rail`, hijos > 0 && activo, `hijos=${hijos} activo=${activo}`);
  }
  await click('[data-view="ajustes"]');
  await sleep(600);
  await click('[data-setting="ocultar"]');
  await sleep(500);
  const settings = JSON.parse(fs.readFileSync(path.join(DATA, 'settings.json'), 'utf8'));
  ok('un switch de Ajustes persiste en disco', settings.ocultar === true);
  await click('[data-view="codigos"]');
  await sleep(700);
  ok('y la lista lo aplica (códigos ocultos)', await js(`document.querySelector('.ts-acc').classList.contains('is-masked')`));
  // Se apaga de nuevo: el resto del test (y la foto final) va con los códigos a la vista.
  await click('[data-view="ajustes"]');
  await sleep(500);
  await click('[data-setting="ocultar"]');
  await sleep(400);
  await click('[data-view="codigos"]');
  await sleep(700);
  ok('y se apaga igual de fácil', !(await js(`document.querySelector('.ts-acc').classList.contains('is-masked')`)));

  console.log('\n7-bis. Actualizador');
  // Corrida como `electron test/…`, app.getVersion() es la de Electron, no la
  // del package.json; lo que se prueba es que la statusbar diga la misma que el main.
  ok('la statusbar muestra la versión', (await text('#stat-version .ox-statusbar__value')) === `v${app.getVersion()}`, await text('#stat-version .ox-statusbar__value'));
  await click('#stat-version');
  await sleep(500);
  ok('desde el código fuente, buscar avisa que acá no se actualiza sola', await js(`[...document.querySelectorAll('.ox-toast__title')].some(t => /no se actualiza sola/.test(t.textContent))`));
  ok('y explica por qué', await js(`[...document.querySelectorAll('.ox-toast__text')].some(t => /código fuente/.test(t.textContent))`));

  // El % de la descarga corre de a poco (roll) en vez de saltar, y sin
  // destello. Los estados se fabrican por el canal del main.
  const bajando = (pct) => ({ fase: 'descargando', version: '9.9.9', actual: app.getVersion(), progreso: { pct, transferido: pct * 1e7, total: 1e7 } });
  win.webContents.send('update:cambio', bajando(0.1));
  await sleep(500);
  win.webContents.send('update:cambio', bajando(0.6));
  const pctUpd = await js(`(async () => {
    const toast = [...document.querySelectorAll('.ox-toast')].find((t) => /Descargando Tessera/.test(t.textContent));
    const el = toast?.querySelector('.ox-toast__text');
    const vistos = []; let destello = false; const t0 = performance.now();
    while (performance.now() - t0 < 600) {
      const m = el?.textContent.match(/^(\\d+) %/); if (m) vistos.push(+m[1]);
      if (el?.classList.contains('ox-ticked')) destello = true;
      await new Promise((r) => requestAnimationFrame(r));
    }
    toast?.querySelector('[data-close]')?.click();
    return { vistos: [...new Set(vistos)], destello, dice: el?.textContent };
  })()`);
  win.webContents.send('update:cambio', actualizador.leer());
  await sleep(400);
  ok('el % de la descarga corre de a poco hasta el nuevo, sin destello',
    !pctUpd.destello && pctUpd.vistos.some((v) => v > 10 && v < 60) && pctUpd.vistos.at(-1) === 60, JSON.stringify(pctUpd));

  console.log('\n8. Sin paleta de comandos');
  ok('no queda el botón de comandos', !(await js(`document.querySelector('#btn-palette')`)));
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'K', modifiers: ['control'] });
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'K', modifiers: ['control'] });
  await sleep(200);
  ok('Ctrl+K no abre una paleta', !(await js(`document.querySelector('.ox-palette')`)));

  console.log('\n9. QR de verdad');
  const QRCode = require('qrcode');
  const uri = 'otpauth://totp/Umbrovex:fran?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=Umbrovex&digits=8';
  const png = await QRCode.toBuffer(uri, { width: 260, margin: 2 });
  ok('decodeImage lee un PNG con QR', qr.decodeImage(nativeImage.createFromBuffer(png)) === uri);
  ok('y devuelve null en una imagen sin QR', qr.decodeImage(nativeImage.createFromBitmap(Buffer.alloc(96 * 96 * 4, 120), { width: 96, height: 96 })) === null);
  await clipboard.writeText(uri);
  ok('del portapapeles como texto', (await qr.fromClipboard()) === uri);
  await clipboard.write([new ClipboardItem({ 'image/png': new Blob([png], { type: 'image/png' }) })]);
  ok('del portapapeles como imagen', (await qr.fromClipboard()) === uri);

  // El QR en una ventana visible, y Tessera lo lee de la pantalla. Va por
  // archivos: un <img> con el PNG embebido en una data-URL no llegaba a
  // pintarse y la ventana testigo salía en blanco.
  fs.writeFileSync(path.join(DATA, 'qr.png'), png);
  fs.writeFileSync(path.join(DATA, 'qr.html'), '<body style="margin:0;background:#fff;display:grid;place-items:center;height:100vh"><img src="qr.png"></body>');
  const area = screen.getPrimaryDisplay().workArea;
  const shower = new BrowserWindow({
    x: area.x + 40, y: area.y + 40, width: 360, height: 360, frame: false, alwaysOnTop: true,
    backgroundColor: '#ffffff', webPreferences: { sandbox: true },
  });
  await shower.loadFile(path.join(DATA, 'qr.html'));
  await sleep(900);
  const seen = await qr.fromScreen(win);
  ok('el escaneo de pantalla encuentra el QR', seen === uri, String(seen));
  shower.close();

  // Y el camino completo por la UI: pegar el otpauth en el portapapeles → "Del portapapeles" → confirmar.
  await clipboard.writeText(uri);
  await click('[data-menu="add"]');
  await sleep(400);
  ok('el menú de agregar cae dentro de la ventana', inside(await rect('.ox-menu')));
  await js(`[...document.querySelectorAll('.ox-menu *')].find(e => e.textContent.trim() === 'Del portapapeles' && e.childElementCount <= 2)?.click(); true`);
  await sleep(800);
  ok('la confirmación muestra 8 dígitos', /8 dígitos/.test(await js(`document.querySelector('.ox-modal')?.textContent || ''`)));
  await click('.ox-modal__foot .ox-btn--primary');
  await sleep(900);
  ok('ahora hay dos cuentas', (await count('.ts-acc')) === 2 && files().length === 2);
  // El mismo QR otra vez: avisa y no suma otra fila.
  await click('[data-menu="add"]');
  await sleep(400);
  await js(`[...document.querySelectorAll('.ox-menu *')].find(e => e.textContent.trim() === 'Del portapapeles' && e.childElementCount <= 2)?.click(); true`);
  await sleep(800);
  ok('el mismo QR dos veces avisa y no duplica', !(await js(`!!document.querySelector('.ox-modal')`)) && files().length === 2
    && /Esa cuenta ya está/.test(await js(`document.body.textContent`)));
  ok('la nueva muestra un código de 8', (await js(`document.querySelectorAll('.ts-acc .ts-code')[1].textContent`)).replace(/\s/g, '').length === 8);

  console.log('\n9-bis. Migración de Google Authenticator');
  /* El mismo payload escrito a mano que en totp.test.mjs, con otra cuenta:
     secret "Hello!"+DEADBEEE, name "Migrada:fran", issuer "Migrada", SHA1, 6, TOTP.
     Con DEADBEEF es la clave de PAMI: otro nombre, pero la misma cuenta. */
  const strHex = (t) => [...Buffer.from(t, 'utf8')].map((b) => b.toString(16).padStart(2, '0')).join('');
  const params = '0a0a48656c6c6f21deadbeee' + '120c' + strHex('Migrada:fran') + '1a07' + strHex('Migrada') + '200128013002';
  const payload = Buffer.from('0a' + (params.length / 2).toString(16).padStart(2, '0') + params + '10011801200028ff01', 'hex');
  const migUri = `otpauth-migration://offline?data=${encodeURIComponent(payload.toString('base64'))}`;
  await clipboard.writeText(migUri);
  ok('del portapapeles se lee tal cual', (await qr.fromClipboard()) === migUri);
  await click('[data-menu="add"]');
  await sleep(400);
  await js(`[...document.querySelectorAll('.ox-menu *')].find(e => e.textContent.trim() === 'Del portapapeles' && e.childElementCount <= 2)?.click(); true`);
  await sleep(800);
  ok('el modal lista la cuenta que trae', /Google Authenticator: 1 cuenta/.test(await text('.ox-modal')) && /Migrada/.test(await text('.ox-modal')));
  await click('.ox-modal__foot .ox-btn--primary');
  await sleep(900);
  ok('ahora hay tres cuentas', (await count('.ts-acc')) === 3 && files().length === 3);
  ok('la clave migrada llega entera', await js(`window.onyx.accounts.list().then((l) => l.find((a) => a.issuer === 'Migrada')?.secret)`) === 'JBSWY3DPEHPK3PXO');
  // Escanearlo de nuevo no duplica.
  await click('[data-menu="add"]');
  await sleep(400);
  await js(`[...document.querySelectorAll('.ox-menu *')].find(e => e.textContent.trim() === 'Del portapapeles' && e.childElementCount <= 2)?.click(); true`);
  await sleep(700);
  ok('repetido: avisa que ya estaba y no abre modal', !(await js(`!!document.querySelector('.ox-modal')`)) && await js(`[...document.querySelectorAll('.ox-toast__title')].some(t => /Nada nuevo/.test(t.textContent))`));
  ok('y siguen siendo tres', (await count('.ts-acc')) === 3 && files().length === 3);
  // La clave de una que ya está, con otro nombre: es la misma cuenta y no se repite.
  const otra = Buffer.from(payload); otra[otra.indexOf(0xee)] = 0xef;
  await clipboard.writeText(`otpauth-migration://offline?data=${encodeURIComponent(otra.toString('base64'))}`);
  await click('[data-menu="add"]');
  await sleep(400);
  await js(`[...document.querySelectorAll('.ox-menu *')].find(e => e.textContent.trim() === 'Del portapapeles' && e.childElementCount <= 2)?.click(); true`);
  await sleep(700);
  ok('una cuenta que ya está con otro nombre no se duplica', !(await js(`!!document.querySelector('.ox-modal')`)) && files().length === 3);

  /* ── 9-ter. Ningún anillo de foco se corta ─────────────────────────────────
     El anillo de base.css sale 3.5px por fuera del elemento. Si el elemento se
     ve entero pero esos 3.5px caen afuera de un contenedor que recorta (un
     .ox-scroll, el borde de la ventana) o encima del canto de una superficie
     (una card, el carril del segmentado), con Tab se ve cortado: pasó en los
     controles de ventana, el primer ítem del rail, el segmentado y las filas
     de una tabla de borde a borde (Apex, sep 2026). Cada elemento se enfoca
     como con teclado y se mide su anillo real (solo las sombras duras: una
     difusa es elevación, no anillo), así los que van hacia adentro cuentan
     cero. Las filas de tabla se prueban como si tuvieran tabindex, porque las
     apps se lo ponen. Traído de Onyx (test/renderer.test.cjs). */
  console.log('\n9-ter. Ningún anillo de foco se corta');
  /* ── 9-bis-2 (de Onyx). Todo lo enfocable muestra su anillo, y entra y sale ──
     El otro lado de 9-bis: que ningún control se quede SIN anillo. Cuando el
     anillo era una sombra, la sombra propia de un control (el filete del
     secundario, la del select, el switch y el check) le ganaba por ir en una
     hoja posterior con la misma especificidad: con Tab no se veía nada (Quire,
     oct 2026; Tessera, Apex, ChemEngine, Pharos y Mnemus, dic 2026). Ahora es
     un outline. Cuenta como anillo cualquiera de los de la casa: el outline,
     una sombra que aparece con el foco (el inset del segmentado y de la
     listitem) o la del ::before (los controles de ventana). Los campos de
     texto quedan afuera: dicen el foco con su halo.
     Y lo que cambia tiene que estar en la transición del estado enfocado (al
     entrar) y del quieto (al salir); un outline que pasa de none a solid es
     de golpe aunque el color transicione. */
  const AUDITAR_SIN_ANILLO = `((scope) => {
  const frz = document.createElement('style');
  frz.textContent = '*,*::before,*::after{transition:none!important}';
  const PS = ['', '::before'];
  const leer = (el) => {
    document.head.appendChild(frz);
    const o = PS.map((ps) => { const s = getComputedStyle(el, ps || null);
      return { sombra: s.boxShadow, color: s.outlineColor, estilo: s.outlineStyle, ancho: s.outlineWidth }; });
    frz.remove();
    return o;
  };
  const vis = (o) => o.estilo !== 'none' && parseFloat(o.ancho) > 0 && !/rgba\\(0, 0, 0, 0\\)|transparent/.test(o.color);
  const cubre = (el, ps, p) => { const s = getComputedStyle(el, ps || null);
    const t = s.transitionProperty.split(',').map((x) => x.trim()); const d = s.transitionDuration.split(',').map(parseFloat);
    return t.some((x, i) => (x === p || x === 'all' || (p.startsWith('outline') && x === 'outline')) && d[i % d.length] > 0); };
  const SEL = 'a[href],button:not([disabled]):not([tabindex="-1"]),input:not([disabled]):not([type=hidden]),select,textarea,[tabindex]:not([tabindex="-1"]),[contenteditable="true"]';
  const name = (el) => {
    const id = el.id ? '#' + el.id : '';
    const cls = [...el.classList].slice(0, 2).map((c) => '.' + c).join('');
    const txt = (el.getAttribute('aria-label') || el.dataset.tip || el.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 24);
    return el.tagName.toLowerCase() + id + cls + (txt ? ' «' + txt + '»' : '');
  };
  const sin = []; const golpe = [];
  // El congelado de 9-bis (aud-notr) apaga las transiciones, y acá se miden:
  // se aparta mientras tanto y vuelve al final.
  const notr = document.getElementById('aud-notr'); notr?.remove();
  const antes = document.activeElement;
  for (const el of scope.querySelectorAll(SEL)) {
    if (el.closest('[inert],[hidden],[aria-hidden="true"]')) continue;
    if (el.matches('.ox-input, .ox-textarea')) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none') continue;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;
    el.blur();
    const a = leer(el);
    el.focus({ focusVisible: true, preventScroll: true });
    if (document.activeElement !== el || !el.matches(':focus-visible')) { el.blur(); continue; }
    const b = leer(el);
    const cambios = [];
    PS.forEach((ps, i) => {
      if (vis(b[i]) && (!vis(a[i]) || a[i].color !== b[i].color)) cambios.push([ps, 'outline-color', a[i].estilo !== b[i].estilo || a[i].ancho !== b[i].ancho]);
      if (a[i].sombra !== b[i].sombra) cambios.push([ps, 'box-shadow', false]);
    });
    if (!cambios.length) { el.blur(); sin.push(name(el)); continue; }
    const mal = new Set();
    for (const [ps, p, forma] of cambios) {
      if (forma) mal.add(ps + 'outline-style');
      if (!cubre(el, ps, p)) mal.add(ps + p + ' al entrar');
    }
    el.blur();
    for (const [ps, p] of cambios) if (!cubre(el, ps, p)) mal.add(ps + p + ' al salir');
    if (mal.size) golpe.push(name(el) + '  [' + [...mal].join(', ') + ']');
  }
  antes?.focus?.({ preventScroll: true });
  if (notr) document.head.appendChild(notr);
  return { sin, golpe };
})(document)`;
  console.log('  (9-bis-2: y todo lo enfocable muestra su anillo)');
  const AUDITAR_ANILLOS = `((scope) => {
  if (!document.getElementById('aud-notr')) document.head.insertAdjacentHTML('beforeend', '<style id="aud-notr">*,*::before{transition:none!important}</style>');
  // Cuánto sale el anillo REAL por fuera del elemento: se lo enfoca como con
  // teclado y se leen sus sombras de afuera y su outline.
  const extent = (el) => {
    el.focus({ focusVisible: true, preventScroll: true });
    const s = getComputedStyle(el);
    let m = 0;
    for (const part of s.boxShadow.split(/,(?![^(]*\\))/)) {
      if (part.includes('inset') || part.trim() === 'none') continue;
      const nums = part.replace(/rgba?\\([^)]*\\)|oklch\\([^)]*\\)/g, '').match(/-?[\\d.]+px/g) || [];
      const [x = 0, y = 0, blur = 0, spread = 0] = nums.map(parseFloat);
      if (blur > 0) continue;   // una sombra difusa (elevación, brillo) no es el anillo
      m = Math.max(m, spread + Math.max(Math.abs(x), Math.abs(y)));
    }
    if (s.outlineStyle !== 'none' && !/rgba\\(0, 0, 0, 0\\)/.test(s.outlineColor)) m = Math.max(m, parseFloat(s.outlineWidth) + parseFloat(s.outlineOffset));
    el.blur();
    return m;
  };
  const SEL = 'a[href],button:not([disabled]):not([tabindex="-1"]),input:not([disabled]):not([type=hidden]),select,textarea,[tabindex]:not([tabindex="-1"]),[contenteditable="true"]';
  const name = (el) => {
    const id = el.id ? '#' + el.id : '';
    const cls = [...el.classList].slice(0, 2).map((c) => '.' + c).join('');
    const txt = (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 24);
    return el.tagName.toLowerCase() + id + cls + (txt ? ' «' + txt + '»' : '');
  };
  const out = [];
  for (const el of scope.querySelectorAll(SEL)) {
    if (el.closest('[inert],[hidden],[aria-hidden="true"]')) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none') continue;
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;
    const R = extent(el);
    if (R <= 0.5) continue;
    const boxes = [{ who: 'ventana', l: 0, t: 0, r: innerWidth, b: innerHeight }];
    for (let a = el.parentElement; a && a !== document.documentElement; a = a.parentElement) {
      const s = getComputedStyle(a);
      if (s.overflowX !== 'visible' || s.overflowY !== 'visible' || s.clipPath !== 'none' || /paint|strict|content/.test(s.contain)) {
        const ar = a.getBoundingClientRect();
        const l = ar.left + a.clientLeft; const t = ar.top + a.clientTop;
        boxes.push({ who: name(a), l, t, r: l + a.clientWidth, b: t + a.clientHeight });
      }
    }
    const e = 0.5;
    // ¿Roza el canto de una superficie (card, panel, modal)? Un fondo o una
    // sombra con radio: el anillo se pisa con su borde aunque nada lo recorte.
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      const s = getComputedStyle(a);
      const surf = (s.backgroundColor !== 'rgba(0, 0, 0, 0)' || s.boxShadow !== 'none') && parseFloat(s.borderTopLeftRadius) > 0;
      if (!surf) continue;
      const ar = a.getBoundingClientRect();
      const g = [r.left - ar.left, r.top - ar.top, ar.right - r.right, ar.bottom - r.bottom];
      if (g.some((x) => x < -e)) continue;
      const lados = ['izq', 'arriba', 'der', 'abajo'].filter((_, i) => g[i] < R - e).map((n, i) => n);
      const det = g.map((x, i) => ['izq', 'arriba', 'der', 'abajo'][i] + ' ' + x.toFixed(1)).filter((_, i) => g[i] < R - e);
      if (det.length) { out.push(name(el) + '  roza ' + name(a) + '  [' + det.join(', ') + ']'); break; }
    }
    for (const bx of boxes) {
      const inside = r.left >= bx.l - e && r.top >= bx.t - e && r.right <= bx.r + e && r.bottom <= bx.b + e;
      if (!inside) break;   // el elemento mismo ya está recortado: no es culpa del anillo
      const lados = [];
      if (r.left - R < bx.l - e) lados.push('izq ' + (r.left - bx.l).toFixed(1));
      if (r.top - R < bx.t - e) lados.push('arriba ' + (r.top - bx.t).toFixed(1));
      if (r.right + R > bx.r + e) lados.push('der ' + (bx.r - r.right).toFixed(1));
      if (r.bottom + R > bx.b + e) lados.push('abajo ' + (bx.b - r.bottom).toFixed(1));
      if (lados.length) { out.push(name(el) + '  ← ' + bx.who + '  [' + lados.join(', ') + ']'); break; }
    }
  }
  document.querySelectorAll('.ox-scroll, .ox-main, [class*="scroll"]').forEach((s) => { s.scrollTop = 0; s.scrollLeft = 0; });
  return out;
})(document)`;
  for (const v of ['codigos', 'ajustes', 'piezas']) {
    await click(`[data-view="${v}"]`);
    await sleep(700);
    await js(`document.querySelectorAll('#view tbody tr').forEach((tr) => tr.tabIndex = 0)`);
    const cortes = await js(AUDITAR_ANILLOS);
    ok(`${v}: ningún anillo de foco se corta ni roza un canto`, cortes.length === 0, '\n      ' + cortes.join('\n      '));
    const anillo = await js(AUDITAR_SIN_ANILLO);
    ok(`${v}: todo lo enfocable muestra su anillo`, anillo.sin.length === 0, '\n      ' + anillo.sin.join('\n      '));
    ok(`${v}: el anillo entra y sale con transición`, anillo.golpe.length === 0, '\n      ' + anillo.golpe.join('\n      '));
  }
  await js(`document.getElementById('aud-notr')?.remove()`);
  await click('[data-view="codigos"]');
  await sleep(500);

  console.log('\n9b. Avisos y arranque fallido');
  // Tocado apenas aparece, el aviso sigue su cuenta: antes se cerraba enseguida.
  await js(`(async () => {
    const { Toast } = await import('./js/overlays.js');
    const el = Toast.show({ title: 'prueba de la cuenta', duration: 3000 }).el;
    window.__aviso = el;
    setTimeout(() => el.dispatchEvent(new PointerEvent('pointerenter')), 100);
    setTimeout(() => el.dispatchEvent(new PointerEvent('pointerleave')), 300);
    return true;
  })()`);
  await sleep(2000);
  ok('sacar el mouse al principio no lo cierra antes de tiempo', await js('window.__aviso.isConnected'));
  await sleep(1900);
  ok('…y se cierra cuando le toca', !(await js('window.__aviso.isConnected')));
  // Una ventana sin puente no puede cargar los datos: el error tiene que verse.
  {
    const rota = new BrowserWindow({ x: -20000, y: -20000, width: W, height: H, frame: false, show: false, paintWhenInitiallyHidden: true });
    await rota.loadFile(path.join(ROOT, 'renderer', 'index.html'));
    rota.showInactive();
    await sleep(2000);
    const ve = await rota.webContents.executeJavaScript(`({ splash: !!document.getElementById('boot-splash'), dice: document.getElementById('view')?.textContent ?? '' })`);
    ok('si el arranque falla, el error se ve y el splash se va', !ve.splash && /No se pudo iniciar/.test(ve.dice), JSON.stringify(ve).slice(0, 200));
    rota.destroy();
  }

  console.log('\n10. Sin errores en la consola del renderer');
  ok('ninguno', errores.length === 0, errores.join(' | '));

  console.log('\n11. Si la interfaz se cae, vuelve sola');
  require(path.join(ROOT, 'src', 'recuperar.cjs')).mantenerViva(win);
  const filas = await count('.ts-acc');
  win.webContents.forcefullyCrashRenderer();
  await sleep(3500);
  ok('con todas sus cuentas', filas > 0 && (await count('.ts-acc')) === filas, String(filas));

  // Foto final para la persona que lee esto: la ventana en pantalla, con las
  // dos cuentas. Off-screen capturePage devuelve un frame viejo, por eso se
  // mueve primero (memoria: electron-capturepage-offscreen-stale).
  win.setPosition(area.x + 60, area.y + 60);
  await sleep(700);
  const shot = await win.webContents.capturePage();
  const out = process.env.TESSERA_SHOT || path.join(os.tmpdir(), 'tessera-smoke.png');
  fs.writeFileSync(out, shot.toPNG());
  console.log(`\n  captura → ${out}`);

  fs.rmSync(DATA, { recursive: true, force: true });
  console.log(`\n═══ ${pass} ok · ${fail} fallas ═══`);
  app.exit(fail ? 1 : 0);
});
