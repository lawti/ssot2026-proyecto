import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import express from 'express';
import {withTestDatabase} from './helpers/database.mjs';
import {withBrowser, until} from './helpers/browser.mjs';
import {initializeUsers} from '../dist/backend/bootstrap.js';
import {createAuthentication, registerAuthApi} from '../dist/backend/auth.js';
import {registerEntityApi} from '../dist/backend/api.js';
import {registerEntityEvents} from '../dist/backend/entity-events.js';

test('theme preferences, row edits and sessions survive navigation and live invalidation', {timeout: 90000}, async t => {
    await withTestDatabase(async ({pool}) => {
        await initializeUsers(pool, {username: 'browser', password: 'browser-test-password'});
        /* Las ediciones se prueban sobre reglas_horarias: una clave editable de tres columnas (clase, fecha
           y hora de inicio) y campos aparte; repeticiones hace de campo que se edita. El cambio de clave
           rechazado, sobre materias: una materia que un docente ofrece (dictados) no se puede renombrar. */
        await pool.query(`INSERT INTO ssot.usuarios (id, usuario, nombre, apellido, rol, contrasena_hash, recuperacion_hashes, version_sesion)
            VALUES ('d1', 'pia.rios', 'Pía', 'Ríos', 'docente', 'h', '[]', 'v')`);
        await pool.query("INSERT INTO ssot.docentes (id, rol) VALUES ('d1', 'docente')");
        await pool.query("INSERT INTO ssot.materias (materia) VALUES ('Algoritmos'), ('Zoología')");
        await pool.query("INSERT INTO ssot.dictados (docente, materia) VALUES ('d1', 'Algoritmos')");
        await pool.query(`INSERT INTO ssot.clases (id, docente, materia, presencial, ubicacion, estado)
            VALUES ('c1', 'd1', 'Algoritmos', false, NULL, 'pendiente')`);
        await pool.query(`INSERT INTO ssot.reglas_horarias (clase, fecha_inicio, hora_inicio, hora_fin, intervalo, repeticiones)
            VALUES ('c1', '2026-03-02', '18:00', '19:00', 1, 4)`);
        const repeticiones = async fecha => (await pool.query(
            "SELECT repeticiones FROM ssot.reglas_horarias WHERE clase = 'c1' AND fecha_inicio = $1", [fecha])).rows[0]?.repeticiones;
        const app = express(), auth = createAuthentication(pool, 'browser-test-secret-with-at-least-32-bytes');
        const publish = registerEntityEvents(app, auth);
        let interruptReload = false, interrupted = 0, inserts = 0, updates = 0, reads = 0;
        app.use('/api/entities/reglas_horarias', (req, res, next) => {
            if (req.method === 'GET') reads++;
            if (req.method === 'POST' && req.path === '/') inserts++;
            if (req.method === 'PUT') updates++;
            if (req.method === 'GET' && interruptReload) {
                interruptReload = false;
                const json = res.json.bind(res);
                res.json = body => {
                    interrupted++;
                    publish('reglas_horarias');
                    setTimeout(() => json(body), 100);
                    return res;
                };
            }
            next();
        });
        let logins = 0, restoreUnavailable = false;
        app.use('/api/auth', (req, res, next) => {
            if (req.method === 'POST' && req.path === '/login') logins++;
            if (req.path === '/me' && restoreUnavailable) {
                restoreUnavailable = false;
                res.status(503).json({error: 'Temporarily unavailable'});
                return;
            }
            next();
        });
        registerAuthApi(app, pool, auth);
        registerEntityApi(app, pool, auth, publish);
        app.use('/assets', express.static('dist/frontend'));
        app.use(express.static('src/frontend/public'));
        const server = await new Promise(resolve => { const server = app.listen(0, '127.0.0.1', () => resolve(server)); });
        try {
            await withBrowser(async ({send, evaluate, errors}) => {
                const inPage = (fn, ...args) => evaluate(`return (${fn})(...${JSON.stringify(args)})`);
                const waitFor = async (fn, ...args) => {
                    try { await until(() => inPage(fn, ...args)); }
                    catch (error) {
                        // lo que muestra la pantalla al vencer la espera: el estado y los errores de los campos
                        const pantalla = await evaluate(`return JSON.stringify({estado: document.querySelector('#status')?.textContent,
                            campos: [...document.querySelectorAll('.field-error, [aria-invalid=true]')].map(e => e.textContent || e.name).filter(Boolean),
                            invalidos: [...document.querySelectorAll('tbody input, tbody select')].filter(i => !i.checkValidity()).map(i => i.name + '=' + JSON.stringify(i.value) + ' ' + i.validationMessage)})`).catch(() => '');
                        throw new Error(`Waiting for ${fn}: ${error.message} ${pantalla}`, {cause: error});
                    }
                };
                const click = selector => inPage(selector => document.querySelector(selector).click(), selector);
                const enter = (selector, value) => inPage((selector, value) => {
                    const input = document.querySelector(selector);
                    const none = input.closest('.field').querySelector('input[type=checkbox]');
                    if (none?.checked) none.click();
                    input.value = value;
                    input.dispatchEvent(new Event('input', {bubbles: true}));
                }, selector, value);
                const idle = () => waitFor(() => !document.querySelector('#workspace').disabled);
                const ready = () => waitFor(() => typeof document.querySelector('#login-form')?.onsubmit === 'function');
                const signedIn = () => waitFor(() => !document.querySelector('#workspace')?.disabled &&
                    document.querySelector('#session-user')?.textContent === 'browser' && document.querySelector('table'));
                const signIn = async () => {
                    await inPage(() => {
                        document.querySelector('#login-user').value = 'browser';
                        document.querySelector('#identity-form').requestSubmit();
                        document.querySelector('#login-password').value = 'browser-test-password';
                        document.querySelector('#login-form').requestSubmit();
                    });
                    await signedIn();
                };
                const signedOut = () => waitFor(() => !document.querySelector('#authentication')?.hidden &&
                    document.querySelector('#workspace')?.hidden && !sessionStorage.getItem('ssot-session-token'));
                const base = `http://127.0.0.1:${server.address().port}`;
                await send('Emulation.setDeviceMetricsOverride', {width: 1440, height: 900, deviceScaleFactor: 1, mobile: false});
                await send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-color-scheme', value: 'dark'}]});
                await send('Page.navigate', {url: base});
                await ready();

                await t.test('a header control overrides the system palette and remembers the choice', async () => {
                    assert.equal(await inPage(() => document.documentElement.dataset.theme), 'dark');
                    assert.equal(await inPage(() => getComputedStyle(document.documentElement).colorScheme), 'dark');
                    await click('#theme-toggle');
                    assert.equal(await inPage(() => document.documentElement.dataset.theme), 'light');
                    assert.equal(await inPage(() => getComputedStyle(document.documentElement).colorScheme), 'light');
                    assert.equal(await inPage(() => document.querySelector('#theme-toggle').getAttribute('aria-pressed')), 'false');
                    await send('Page.reload');
                    await ready();
                    assert.equal(await inPage(() => document.documentElement.dataset.theme), 'light');
                    await click('#theme-toggle');
                    await send('Page.reload');
                    await ready();
                    assert.equal(await inPage(() => document.documentElement.dataset.theme), 'dark');
                    await send('Emulation.setDeviceMetricsOverride', {width: 320, height: 700, deviceScaleFactor: 1, mobile: true});
                    assert.equal(await inPage(() => {
                        const rect = document.querySelector('#theme-toggle').getBoundingClientRect();
                        return rect.width >= 44 && rect.height >= 44 && rect.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth;
                    }), true);
                    await send('Emulation.setDeviceMetricsOverride', {width: 1440, height: 900, deviceScaleFactor: 1, mobile: false});
                });

                await signIn();
                await waitFor(() => {
                    if (document.querySelector('#workspace').disabled) return false;
                    document.querySelector('[data-entity=reglas_horarias]').click();
                    return true;
                });
                await waitFor(() => !document.querySelector('#workspace').disabled && document.querySelector('.sheet-heading h2')?.textContent === 'Reglas horarias');

                // la regla de la fila: c1 que empieza el 2026-03-02 a las 18 (E001 en la versión anterior)
                const fila = fecha => `[...document.querySelectorAll('tbody tr')].find(row => row.querySelector('[name=fecha_inicio]')?.value === '${fecha}')`;
                const nueva = async fecha => {
                    await click('[aria-label="Agregar fila"]');
                    // las opciones de una referencia se cargan aparte y valen por su posición: hay una sola clase, la c1
                    await waitFor(() => document.querySelector('tr.new-row [name=clase]')?.options.length > 1);
                    await inPage(() => {
                        const clase = document.querySelector('tr.new-row [name=clase]');
                        clase.value = clase.options[1].value;
                        clase.dispatchEvent(new Event('change', {bubbles: true}));
                    });
                    await enter('tr.new-row [name=fecha_inicio]', fecha);
                    await enter('tr.new-row [name=hora_inicio]', '18:00');
                    await enter('tr.new-row [name=hora_fin]', '19:00');
                    await enter('tr.new-row [name=intervalo]', '1');
                };

                await t.test('editing fields never saves until Guardar, and Cancelar discards only that draft', async () => {
                    await inPage(() => {
                        const checkbox = document.querySelector('tbody .selection-col input');
                        checkbox.focus();
                        checkbox.click();
                    });
                    assert.match(await inPage(() => document.activeElement.getAttribute('aria-label')), /^Seleccionar fila /);
                    await enter('tbody [name=repeticiones]', '5');
                    await inPage(() => {
                        document.querySelector('tbody [name=repeticiones]').dispatchEvent(new Event('change', {bubbles: true}));
                        document.querySelector('tbody [name=fecha_inicio]').focus();
                    });
                    assert.equal(updates, 0);
                    assert.equal(await repeticiones('2026-03-02'), 4);
                    assert.equal(await inPage(() => document.querySelector('tbody [aria-label=Guardar]').hidden), false);
                    await click('tbody [aria-label=Cancelar]');
                    await click('#confirm-ok');
                    assert.equal(await inPage(() => document.querySelector('tbody [name=repeticiones]').value), '4');
                    assert.equal(await inPage(() => document.querySelector('tbody [aria-label=Guardar]').hidden), true);
                    assert.equal(updates, 0);
                });

                await t.test('saving inserts immediately, removes its actions and preserves another dirty row', async () => {
                    await enter('tbody [name=repeticiones]', '6');
                    const originalId = await inPage(() => document.querySelector('tbody [name=repeticiones]').id);
                    await inPage(id => {
                        document.getElementById(id).focus();
                        document.querySelector('tbody .selection-col input').click();
                        document.querySelector('tbody .selection-col input').click();
                    }, originalId);
                    // marcar y desmarcar la fila no le saca el foco al campo que se está editando
                    assert.deepEqual(await inPage(() => [document.activeElement.name, document.activeElement.value]), ['repeticiones', '6']);
                    await nueva('2026-03-16');
                    await enter('tr.new-row [name=repeticiones]', '3');
                    interruptReload = true;
                    await click('tr.new-row [aria-label=Guardar]');
                    await waitFor(() => !document.querySelector('#workspace').disabled && !document.querySelector('tr.new-row') &&
                        [...document.querySelectorAll('tbody [name=fecha_inicio]')].some(input => input.value === '2026-03-16'));
                    assert.equal(interrupted, 1, 'The reload was invalidated while its response was pending');
                    assert.equal(inserts, 1);
                    assert.equal(await evaluate(`return ${fila('2026-03-16')}.querySelector('[aria-label=Guardar]').hidden`), true);
                    assert.equal(await inPage(id => document.getElementById(id)?.value, originalId), '6');
                    assert.equal(await inPage(() => document.querySelector('tbody tr:not(.new-row) .selection-col input').checked), true);
                    assert.equal(await repeticiones('2026-03-02'), 4);
                    assert.equal(await repeticiones('2026-03-16'), 3);
                    await inPage(id => document.getElementById(id).dispatchEvent(new Event('change', {bubbles: true})), originalId);
                    assert.equal(updates, 0);
                    await click('tbody tr:not(.new-row) [aria-label=Guardar]');
                    await until(async () => !await inPage(() => document.querySelector('#workspace').disabled) && await repeticiones('2026-03-02') === 6);
                    assert.equal(await repeticiones('2026-03-02'), 6);
                });

                await t.test('saving an existing row preserves an unfinished insertion', async () => {
                    await idle();
                    await nueva('2026-03-23');
                    const untouchedId = await evaluate(`return ${fila('2026-03-16')}.querySelector('[name=repeticiones]').id`);
                    await enter('tbody tr:not(.new-row) [name=repeticiones]', '7');
                    await inPage(() => document.querySelector('tbody tr:not(.new-row) [name=repeticiones]').dispatchEvent(new Event('change', {bubbles: true})));
                    await click('tbody tr:not(.new-row) [aria-label=Guardar]');
                    await waitFor(() => !document.querySelector('#workspace').disabled && document.querySelector('#status').textContent === 'Guardado');
                    assert.equal(await inPage(() => document.querySelector('tr.new-row [name=fecha_inicio]').value), '2026-03-23');
                    assert.equal(inserts, 1);
                    assert.equal(await inPage(id => document.getElementById(id)?.value, untouchedId), '3');
                    await click('tr.new-row [aria-label=Cancelar]');
                    await click('#confirm-ok');
                    await waitFor(() => !document.querySelector('tr.new-row'));
                });
                await t.test('a save reload consumes earlier notifications and retries an invalidated response only once', async () => {
                    await idle();
                    const before = reads;
                    await enter('tbody tr:first-child [name=repeticiones]', '8');
                    interruptReload = true;
                    await click('tbody tr:first-child [aria-label=Guardar]');
                    await waitFor(() => !document.querySelector('#workspace').disabled &&
                        document.querySelector('tbody tr:first-child [name=repeticiones]')?.value === '8' &&
                        document.querySelector('tbody tr:first-child [aria-label=Guardar]').hidden);
                    await inPage(() => document.querySelector('#theme-toggle').focus());
                    await idle();
                    assert.equal(reads - before, 2, 'One obsolete response and one successful retry, without a queued duplicate reload');
                });
                await t.test('refreshing another saved row preserves the original version of a conflicting draft', async () => {
                    const previous = await repeticiones('2026-03-02');
                    await enter('tbody tr:first-child [name=repeticiones]', '9');
                    await pool.query("UPDATE ssot.reglas_horarias SET repeticiones = 10 WHERE clase = 'c1' AND fecha_inicio = '2026-03-02'");
                    publish('reglas_horarias');
                    await waitFor(() => document.querySelector('#status').textContent.includes('Hay datos nuevos'));
                    await enter('tbody tr:last-child [name=repeticiones]', '11');
                    await click('tbody tr:last-child [aria-label=Guardar]');
                    await until(async () => !await inPage(() => document.querySelector('#workspace').disabled) && await repeticiones('2026-03-16') === 11);
                    await click('tbody tr:first-child [aria-label=Guardar]');
                    await waitFor(() => !document.querySelector('#workspace').disabled && document.querySelector('#status').textContent.includes('Otra persona'));
                    assert.equal(await inPage(() => document.querySelector('tbody tr:first-child [name=repeticiones]').value), '9');
                    assert.equal(await repeticiones('2026-03-02'), 10);
                    await click('tbody tr:first-child [aria-label="Ver datos actuales"]');
                    await waitFor(() => [...document.querySelectorAll('dialog[open] h2')].some(heading => heading.textContent === 'Revisar cambios'));
                    assert.deepEqual(await inPage(() => {
                        const dialog = [...document.querySelectorAll('dialog[open]')].find(dialog => dialog.querySelector('h2')?.textContent === 'Revisar cambios');
                        return [...[...dialog.querySelectorAll('tbody tr')].find(row => row.querySelector('th').textContent === 'Repeticiones').querySelectorAll('td')].map(cell => cell.textContent);
                    }), [String(previous), '10', '9']);
                    await inPage(() => [...document.querySelectorAll('dialog[open]')].find(dialog => dialog.querySelector('h2')?.textContent === 'Revisar cambios').querySelector('button').click());
                    await click('tbody tr:first-child [aria-label=Cancelar]');
                    await click('#confirm-ok');
                    assert.equal(await inPage(() => document.querySelector('tbody tr:first-child [name=repeticiones]').value), '10');
                });
                await t.test('saving a changed primary key preserves its row selection and the next edit uses the new key', async () => {
                    await idle();
                    await click('tbody tr:last-child .selection-col input');
                    await enter('tbody tr:last-child [name=fecha_inicio]', '2026-03-30');
                    await click('tbody tr:last-child [aria-label=Guardar]');
                    await waitFor(() => !document.querySelector('#workspace').disabled && document.querySelector('tbody tr:last-child [name=fecha_inicio]')?.value === '2026-03-30');
                    assert.equal(await inPage(() => document.querySelector('tbody tr:last-child .selection-col input').checked), true);
                    await enter('tbody tr:last-child [name=repeticiones]', '12');
                    await click('tbody tr:last-child [aria-label=Guardar]');
                    await until(async () => !await inPage(() => document.querySelector('#workspace').disabled) && await repeticiones('2026-03-30') === 12);
                    assert.equal(await repeticiones('2026-03-16'), undefined);
                });
                await t.test('a rejected key change keeps Guardar visible and never blocks saving another row', async () => {
                    await waitFor(() => {
                        if (document.querySelector('#workspace').disabled) return false;
                        document.querySelector('[data-entity=materias]').click();
                        return true;
                    });
                    await waitFor(() => !document.querySelector('#workspace').disabled && document.querySelector('.sheet-heading h2')?.textContent === 'Materias');
                    const materia = nombre => `[...document.querySelectorAll('tbody tr')].find(row => row.querySelector('[name=materia]')?.value === '${nombre}')`;
                    const primera = 'tbody tr:first-child';
                    assert.equal(await inPage(() => document.querySelector('tbody tr:first-child [name=materia]').value), 'Algoritmos');
                    // Algoritmos la ofrece un docente (dictados): renombrarla se rechaza y el borrador queda
                    await enter(`${primera} [name=materia]`, 'RENAMED');
                    await click(`${primera} [aria-label=Guardar]`);
                    await waitFor(() => !document.querySelector('#workspace').disabled && document.querySelector('#status').classList.contains('error'));
                    const errorMessage = await inPage(() => document.querySelector('#status').textContent);
                    assert.match(errorMessage, /No se puede cambiar la clave/);
                    assert.match(errorMessage, /Tu borrador se conserva/);
                    assert.equal(await inPage(() => document.querySelector('tbody tr:first-child [name=materia]').value), 'RENAMED');
                    assert.equal(await inPage(() => document.querySelector('tbody tr:first-child [aria-label=Guardar]').hidden), false);
                    for (const width of [320, 1440]) {
                        await send('Emulation.setDeviceMetricsOverride', {width, height: 900, deviceScaleFactor: 1, mobile: width === 320});
                        await waitFor(() => getComputedStyle(document.querySelector('tbody tr:first-child [aria-label=Guardar] .action-label')).display !== 'none');
                    }
                    await click(`${primera} [aria-label=Guardar]`);
                    await waitFor(message => !document.querySelector('#workspace').disabled && document.querySelector('#status').textContent === message, errorMessage);
                    // otra fila se guarda igual: Zoología no la ofrece nadie y sí se puede renombrar
                    await enter('tbody tr:last-child [name=materia]', 'Zoología general');
                    await click('tbody tr:last-child [aria-label=Guardar]');
                    await until(async () => !await inPage(() => document.querySelector('#workspace').disabled) &&
                        (await pool.query("SELECT count(*)::int AS n FROM ssot.materias WHERE materia = 'Zoología general'")).rows[0].n === 1);
                    assert.equal(await evaluate(`return !!${materia('RENAMED')}`), true);
                    await click(`${primera} [aria-label=Guardar]`);
                    await waitFor(message => !document.querySelector('#workspace').disabled && document.querySelector('#status').textContent === message, errorMessage);
                    await evaluate(`const input = ${materia('RENAMED')}.querySelector('[name=materia]'); input.value = 'Algoritmos'; input.dispatchEvent(new Event('input', {bubbles: true}))`);
                    await click(`${primera} [aria-label=Cancelar]`);
                    await click('#confirm-ok');
                    await waitFor(() => document.querySelector('tbody tr:first-child [name=materia]')?.value === 'Algoritmos' &&
                        document.querySelector('tbody tr:first-child [aria-label=Guardar]').hidden);
                    assert.equal((await pool.query("SELECT materia FROM ssot.dictados WHERE docente = 'd1'")).rows[0].materia, 'Algoritmos');
                });
                await t.test('reloads and returning to the app restore the validated session without another login', async () => {
                    await send('Page.reload');
                    await ready();
                    await signedIn();
                    assert.equal(logins, 1);
                    await send('Page.navigate', {url: `${base}/style.css`});
                    await waitFor(() => location.pathname === '/style.css');
                    await send('Page.navigate', {url: base});
                    await ready();
                    await signedIn();
                    assert.equal(logins, 1);
                });
                await t.test('a temporary restoration failure keeps the token for a later retry', async () => {
                    restoreUnavailable = true;
                    await send('Page.reload');
                    await ready();
                    await waitFor(() => document.querySelector('#auth-status')?.textContent.includes('No se pudo recuperar la sesión'));
                    assert.equal(await inPage(() => !!sessionStorage.getItem('ssot-session-token')), true);
                    assert.equal(await inPage(() => document.querySelector('#workspace').hidden), true);
                    await send('Page.reload');
                    await ready();
                    await signedIn();
                    assert.equal(logins, 1);
                });
                await t.test('revoked sessions are removed instead of restored', async () => {
                    await pool.query('UPDATE ssot.usuarios SET version_sesion = $1 WHERE usuario = $2', [randomUUID(), 'browser']);
                    await send('Page.reload');
                    await ready();
                    await signedOut();
                    assert.equal(logins, 1);
                });
                await t.test('explicit logout removes the saved session and stays logged out after reload', async () => {
                    await signIn();
                    assert.equal(logins, 2);
                    await click('#logout');
                    await click('#confirm-ok');
                    await signedOut();
                    await send('Page.reload');
                    await ready();
                    await signedOut();
                    assert.equal(logins, 2);
                });
                assert.deepEqual(errors, []);
            });
        } finally {
            const closed = new Promise(resolve => server.close(resolve));
            server.closeAllConnections();
            await closed;
        }
    });
});
