import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import {writeFile} from 'node:fs/promises';
import {withTestDatabase} from './helpers/database.mjs';
import {withBrowser, until} from './helpers/browser.mjs';
import {asegurarMateriaLibre, initializeUsers} from '../dist/backend/bootstrap.js';
import {createAuthentication, registerAuthApi} from '../dist/backend/auth.js';
import {registerEntityApi} from '../dist/backend/api.js';
import {registerEntityEvents} from '../dist/backend/entity-events.js';
import {registerRegistroApi} from '../dist/backend/registro.js';
import {registerAmistadesApi} from '../dist/backend/amistades.js';
import {registerSolicitudesMateriasApi} from '../dist/backend/solicitudes-materias.js';
import {registerAlumnoClassesApi} from '../dist/backend/clases-alumnos.js';
import {registerAvisosClasesApi} from '../dist/backend/avisos-clases.js';
import {registerDocenteSearchApi} from '../dist/backend/busqueda-docentes.js';
import {registerDocenteClassesApi} from '../dist/backend/clases-docentes.js';
import {registerPerfilDocenteApi} from '../dist/backend/perfil-docente.js';
import {registerPerfilApi} from '../dist/backend/perfil.js';

test('table navigation and spreadsheet work with the real API', {timeout: 90000}, async () => {
    await withTestDatabase(async ({pool}) => {
        await initializeUsers(pool, {username: 'browser', password: 'browser-test-password'});
        // como al arrancar el servidor: la materia Libre, que recibe el docente que se registra sin materias
        await asegurarMateriaLibre(pool);
        /* Más de una página de solicitudes de materias ya cerradas (zz-001 … zz-201, "Materia 001" …, que van después de las dos abiertas),
           para la paginación, los filtros, el orden y las columnas fijas; las dos abiertas de abajo son las
           que le llegan al admin como notificación. */
        const creada = new Date().toISOString();
        await pool.query(`INSERT INTO ssot.solicitudes (id, materia, estado, creada, fecha_cierre)
            SELECT 'zz-' || lpad(i::text, 3, '0'), 'Materia ' || lpad(i::text, 3, '0'), 'rechazada', $1, $1 FROM generate_series(1, 201) i`, [creada]);
        await pool.query(
            "INSERT INTO ssot.solicitudes (id, materia, estado, creada, fecha_cierre) VALUES " +
            "('ui-approval', 'Astronomía de prueba', 'abierta', $1, null), " +
            "('ui-rejection', 'Robótica de prueba', 'abierta', $1, null)",
            [creada],
        );
        const app = express(), auth = createAuthentication(pool, 'browser-test-secret-with-at-least-32-bytes');
        const loginRequests = [];
        app.use('/api/auth/login', (req, _res, next) => { loginRequests.push(req.method); next(); });
        const publish = registerEntityEvents(app, auth);
        registerAuthApi(app, pool, auth);
        registerRegistroApi(app, pool, auth);
        registerAmistadesApi(app, pool, auth);
        registerSolicitudesMateriasApi(app, pool, auth, publish);
        // las pantallas del alumno y del docente piden estas rutas al entrar (como en server.ts)
        registerAlumnoClassesApi(app, pool, auth, publish);
        registerAvisosClasesApi(app, pool, auth);
        registerDocenteSearchApi(app, pool, auth);
        registerDocenteClassesApi(app, pool, auth, publish);
        registerPerfilDocenteApi(app, pool, auth, publish);
        registerPerfilApi(app, pool, auth, publish);
        registerEntityApi(app, pool, auth, publish);
        app.use('/assets', express.static('dist/frontend'));
        app.use(express.static('src/frontend/public'));
        const server = await new Promise(resolve => { const server = app.listen(0, '127.0.0.1', () => resolve(server)); });
        try {
            const teacherRegistration = await fetch(`http://127.0.0.1:${server.address().port}/api/registro`, {
                method: 'POST',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({
                    rol: 'docente',
                    usuario: {usuario: 'browser-docente', nombre: 'Docente', apellido: 'Browser', email: null,
                        telefono: null, fecha_nacimiento: null, contrasena: 'browser-teacher-password'},
                    perfil: {disponibilidad: null, descripcion: null, direccion: null, zona: null},
                }),
            });
            const teacherSession = await teacherRegistration.json();
            assert.equal(teacherRegistration.status, 201, JSON.stringify(teacherSession));
            await pool.query(
                "INSERT INTO ssot.solicitantes (solicitud, docente, estado) VALUES ('ui-approval', $1, 'activo')",
                [teacherSession.user.id],
            );
            const studentRegistration = await fetch(`http://127.0.0.1:${server.address().port}/api/registro`, {
                method: 'POST',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({
                    rol: 'alumno',
                    usuario: {usuario: 'browser-alumno', nombre: 'Alumno', apellido: 'Browser', email: 'alumno@ejemplo.com',
                        telefono: null, fecha_nacimiento: '2008-05-14', contrasena: 'browser-student-password'},
                    perfil: {nivel_academico: 'secundario'},
                }),
            });
            const studentSession = await studentRegistration.json();
            assert.equal(studentRegistration.status, 201, JSON.stringify(studentSession));
            const senderRegistration = await fetch(`http://127.0.0.1:${server.address().port}/api/registro`, {
                method: 'POST',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({
                    rol: 'alumno',
                    usuario: {usuario: 'browser-solicitante', nombre: 'Sol', apellido: 'Amigo', email: 'sol@ejemplo.com',
                        telefono: null, fecha_nacimiento: '2008-05-14', contrasena: 'browser-sender-password'},
                    perfil: {nivel_academico: 'secundario'},
                }),
            });
            const senderSession = await senderRegistration.json();
            assert.equal(senderRegistration.status, 201, JSON.stringify(senderSession));
            const friendRequest = await fetch(`http://127.0.0.1:${server.address().port}/api/alumnos/amistades`, {
                method: 'POST',
                headers: {'Content-Type': 'application/json', Authorization: `Bearer ${senderSession.token}`},
                body: JSON.stringify({usuario: 'browser-alumno'}),
            });
            assert.equal(friendRequest.status, 201, await friendRequest.text());
            await withBrowser(async ({send, evaluate, errors}) => {
                async function checkHeaderControls() {
                    const layout = await evaluate(`
                        const header=document.querySelector('thead .selection-col input').getBoundingClientRect();
                        const row=document.querySelector('tbody .selection-col input').getBoundingClientRect();
                        const left=(document.querySelector('thead .pinned-col') ?? document.querySelector('thead .selection-col')).getBoundingClientRect().right;
                        const right=document.querySelector('thead .row-actions').getBoundingClientRect().left;
                        const anchos = {pantalla: innerWidth, scroll: document.querySelector('.table-scroll').clientWidth,
                            seleccion: document.querySelector('thead .selection-col').getBoundingClientRect().width,
                            fija: document.querySelector('thead .pinned-col')?.getBoundingClientRect().width ?? null,
                            acciones: document.querySelector('thead .row-actions').getBoundingClientRect().width, zonaDatos: right-left};
                        return {anchos, alignment: Math.abs(header.left-row.left),
                            selectionWidth: document.querySelector('thead .selection-col').getBoundingClientRect().width,
                            cues: [...document.querySelectorAll('.scroll-cue')].filter(button=>!button.disabled).map(button=>{
                                const box=button.getBoundingClientRect();
                                return {withinData: box.left >= left-1 && box.right <= right+1,
                                    clickable: document.elementFromPoint(box.x+box.width/2,box.y+box.height/2)?.closest('.scroll-cue') === button,
                                    encima: (e => e && e.tagName + '.' + [...e.classList].join('.') + (e.dataset?.column ? '[' + e.dataset.column + ']' : ''))(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2)),
                                    caja: [Math.round(box.left), Math.round(box.top), Math.round(box.width), Math.round(box.height)]};
                            })};`);
                    assert.ok(layout.alignment < 1, JSON.stringify(layout));
                    assert.equal(layout.selectionWidth, 44);
                    assert.ok(layout.cues.every(cue=>cue.withinData && cue.clickable), JSON.stringify(layout));
                }
                await send('Emulation.setDeviceMetricsOverride', {width: 390, height: 844, deviceScaleFactor: 1, mobile: true});
                await send('Page.navigate', {url: `http://127.0.0.1:${server.address().port}`});
                await until(() => evaluate("return typeof document.querySelector('#login-form')?.onsubmit === 'function'"));
                assert.equal(await evaluate("return !document.querySelector('#authentication').hidden && !document.querySelector('#identity-form').hidden && document.querySelector('#login-form').hidden && !document.querySelector('dialog[open]')"), true);
                await evaluate("document.querySelector('#login-user').value='missing-user'; document.querySelector('#identity-form').requestSubmit();");
                assert.equal(loginRequests.length, 0);
                assert.equal(await evaluate("return document.activeElement.id === 'login-password' && document.querySelector('#identity-form').hidden && !document.querySelector('#login-form').hidden"), true);
                await evaluate("document.querySelector('#login-password').value='browser-test-password'; document.querySelector('#login-form').requestSubmit();");
                await until(() => evaluate("return !document.querySelector('#login-password').disabled && document.querySelector('#auth-status').textContent !== ''"));
                const unknownUserError = await evaluate("return document.querySelector('#auth-status').textContent");
                assert.equal(unknownUserError, 'No existe usuario con esas credenciales.');
                assert.equal(await evaluate("return document.querySelector('#login-password').value"), '');
                await evaluate("document.querySelector('#login-password').value='discard-me'; document.querySelector('#change-identity').click()");
                assert.equal(await evaluate("return !document.querySelector('#identity-form').hidden && document.activeElement.id === 'login-user' && document.querySelector('#login-password').value === ''"), true);
                await evaluate("document.querySelector('#login-user').value='browser'; document.querySelector('#identity-form').requestSubmit(); document.querySelector('#login-password').value='wrong'; document.querySelector('#login-form').requestSubmit();");
                await until(() => evaluate("return !document.querySelector('#login-password').disabled && document.querySelector('#auth-status').textContent !== ''"));
                assert.equal(await evaluate("return document.querySelector('#auth-status').textContent"), unknownUserError);
                await evaluate("document.querySelector('#show-recovery').click()");
                assert.equal(await evaluate("return !document.querySelector('#recovery-form').hidden && document.querySelector('#recover-user').value === 'browser' && !document.querySelector('dialog[open]')"), true);
                await evaluate("document.querySelector('#show-login').click(); document.querySelector('#login-password').value='browser-test-password'; document.querySelector('#login-form').requestSubmit();");
                await until(() => evaluate("return !document.querySelector('#workspace').disabled && !!document.querySelector('table')"));
                assert.equal(await evaluate("return !document.querySelector('#notifications').hidden && document.querySelector('#notifications').parentElement === document.querySelector('#tables-panel .dialog-header')"), true);
                // en un celular el menú de planillas no entra fijo al costado: se abre encima con ☰ (sheet-layout.ts)
                assert.equal(await evaluate("return !document.querySelector('#open-tables').hidden && !document.querySelector('#workspace').classList.contains('docked')"), true);
                assert.equal(await evaluate("return document.querySelectorAll('#login-form h3').length"), 0);
                await until(() => evaluate("return document.querySelector('#notifications').classList.contains('has-notifications')"));
                await evaluate("document.querySelector('#notifications').click()");
                await until(() => evaluate("return document.querySelector('#notifications-dialog').textContent.includes('Astronomía de prueba')"));
                assert.deepEqual(await evaluate(`return [...document.querySelectorAll('.admin-notification-action')].map(button => ({
                    text:button.textContent, className:button.className,
                }))`), [
                    {text: 'Aceptar', className: 'admin-notification-action accept'},
                    {text: 'rechazar', className: 'admin-notification-action reject'},
                    {text: 'Aceptar', className: 'admin-notification-action accept'},
                    {text: 'rechazar', className: 'admin-notification-action reject'},
                ]);
                assert.equal(await evaluate("return document.querySelector('#notifications-dialog .admin-notification-more')?.textContent"), 'Más información');
                await evaluate("document.querySelector('#notifications-dialog .admin-notification-more').click()");
                await until(() => evaluate("return !document.querySelector('#notifications-dialog').open && document.querySelector('.sheet-heading h2')?.textContent === 'Solicitudes de materia'"));
                await evaluate("document.querySelector('#notifications').click()");
                await until(() => evaluate("return document.querySelector('#notifications-dialog').textContent.includes('Astronomía de prueba')"));
                await evaluate("document.querySelector('.admin-notification-action.accept').click()");
                await until(async () => (await pool.query("SELECT materia FROM ssot.materias WHERE materia = 'Astronomía de prueba'")).rowCount === 1);
                await until(() => evaluate("return document.querySelector('#notifications-dialog').textContent.includes('Robótica de prueba') && !document.querySelector('#notifications-dialog').textContent.includes('Astronomía de prueba')"));
                assert.equal(await evaluate("return document.querySelector('#notifications-status').textContent"), '');
                await evaluate("document.querySelector('.admin-notification-action.reject').click()");
                await until(async () => {
                    const {rows} = await pool.query("SELECT estado, fecha_cierre FROM ssot.solicitudes WHERE id = 'ui-rejection'");
                    return rows[0]?.estado === 'rechazada' && rows[0]?.fecha_cierre !== null;
                });
                await until(() => evaluate("return document.querySelector('#notifications-dialog').textContent.includes('No tienes notificaciones')"));
                assert.equal(await evaluate("return document.querySelector('#notifications-status').textContent"), '');
                assert.equal(await evaluate("return document.querySelector('#notifications-dialog .admin-notification-more') === null"), true);
                // se cierra la campanita: abierta, tapa la planilla que se prueba después
                await evaluate("document.querySelector('#notifications-dialog .close-btn').click()");
                await until(() => evaluate("return !document.querySelector('#notifications-dialog').open"));
                assert.equal(await evaluate(`const row=[...document.querySelectorAll('tbody tr[data-key]')].find(row=>row.dataset.key.includes('ui-approval'));
                    return row?.querySelector('.row-actions')?.lastElementChild.classList.contains('view-requesters') === true`), true);
                await evaluate(`const row=[...document.querySelectorAll('tbody tr[data-key]')].find(row=>row.dataset.key.includes('ui-approval'));
                    row.querySelector('.view-requesters').click()`);
                await until(() => evaluate("return document.querySelector('.solicitantes-dialog')?.textContent.includes('Docente Browser (browser-docente)')"));
                    assert.equal(await evaluate("return document.querySelector('.solicitantes-dialog h2').textContent"), 'Docentes que solicitan:Astronomía de prueba');
                    assert.equal(await evaluate("return getComputedStyle(document.querySelector('.solicitantes-materia')).fontWeight"), '400');
                    assert.equal(await evaluate("return getComputedStyle(document.querySelector('.solicitantes-materia')).fontStyle"), 'italic');
                assert.equal(await evaluate("return document.querySelector('.solicitantes-list li')?.textContent"), 'Docente Browser (browser-docente)');
                await evaluate("document.querySelector('.solicitantes-dialog .close-btn').click()");
                await until(() => evaluate("return !document.querySelector('.solicitantes-dialog')"));
                assert.deepEqual(await evaluate(`return import('/assets/value-field.js').then(({createValueField}) => {
                    const column={name:'choice',label:'Choice',type:'nivelAcademico',nullable:true,optionalOnUpdate:false,constraints:{minLength:null,maxLength:null,options:['secundario','universitario']}};
                    const nullable=createValueField(column,null), required=createValueField({...column,nullable:false});
                    const bool=createValueField({...column,type:'boolean'},false);
                    return {value:nullable.read(),none:nullable.input.options[0].text,
                        checkboxes:nullable.field.querySelectorAll('input[type=checkbox]').length,
                        optionalValid:nullable.input.checkValidity(),requiredValid:required.input.checkValidity(),falseValue:bool.read()};
                })`), {value:null,none:'Ninguna',checkboxes:0,optionalValid:true,requiredValid:false,falseValue:false});
                assert.equal(await evaluate("return document.querySelector('#workspace').classList.contains('docked')"), false);
                await evaluate("const input=document.querySelector('#table-search'); input.value='solicitudes de'; input.dispatchEvent(new Event('input'))");
                assert.deepEqual(await evaluate("return [...document.querySelectorAll('#table-list button')].filter(b=>!b.hidden).map(b=>b.textContent)"), ['Solicitudes de materia']);
                await until(() => evaluate("if (document.querySelector('#workspace').disabled) return false; document.querySelector('[data-entity=solicitudes]').click(); return true;"));
                await until(() => evaluate("return !document.querySelector('#workspace').disabled && document.querySelector('.sheet-heading h2')?.textContent === 'Solicitudes de materia'"));
                assert.equal(await evaluate("return !document.querySelector('#open-tables').hidden && !document.querySelector('#workspace').classList.contains('docked')"), true);
                assert.equal(await evaluate("return document.querySelectorAll('tbody tr').length"), 10);
                await evaluate(`document.querySelector('[aria-label^="Filtrar por columnas"]').click();
                    const input=document.querySelector('.column-filters [name=materia]');
                    input.closest('fieldset').previousElementSibling.querySelector('input').click();
                    input.value='Materia 201'; document.querySelector('.column-filters form').requestSubmit();`);
                await until(() => evaluate("return !document.querySelector('.column-filters') && document.querySelectorAll('tbody tr').length === 1"));
                assert.equal(await evaluate("return document.querySelector('tbody [name=materia]').value"), 'Materia 201');
                await evaluate(`document.querySelector('[aria-label^="Filtrar por columnas"]').click();
                    [...document.querySelectorAll('.column-filters button')].find(b=>b.textContent==='Quitar filtros').click();
                    document.querySelector('.column-filters form').requestSubmit();`);
                await until(() => evaluate("return !document.querySelector('.column-filters') && document.querySelectorAll('tbody tr').length === 10"));
                await send('Emulation.setDeviceMetricsOverride', {width: 390, height: 500, deviceScaleFactor: 1, mobile: true});
                await evaluate("const scroll=document.querySelector('.table-scroll'); scroll.scrollTop=100; scroll.scrollLeft=100;");
                await until(() => evaluate("return document.querySelector('.table-scroll').scrollTop > 0"));
                const geometry = await evaluate(`
                    const scroll=document.querySelector('.table-scroll'), bounds=scroll.getBoundingClientRect();
                    return {overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
                        header: Math.abs(document.querySelector('thead th').getBoundingClientRect().top - bounds.top),
                        selection: Math.abs(document.querySelector('tbody .selection-col').getBoundingClientRect().left - bounds.left),
                        actions: Math.abs(document.querySelector('tbody .row-actions').getBoundingClientRect().right - bounds.right),
                        controls: document.querySelector('.sheet-controls').getBoundingClientRect().bottom <= bounds.top,
                        bottom: innerHeight - bounds.bottom, horizontal: scroll.scrollWidth > scroll.clientWidth};
                `);
                if (geometry.overflow) console.log('DESBORDE', JSON.stringify(await evaluate(`
                    const ancho = document.documentElement.clientWidth;
                    return {ancho, pagina: document.documentElement.scrollWidth, docked: document.querySelector('#workspace').classList.contains('docked'),
                        anchos: [...document.querySelectorAll('body *')].filter(e => e.getBoundingClientRect().right > ancho + 1 && !e.closest('.table-scroll'))
                            .slice(0, 6).map(e => e.tagName + '#' + e.id + '.' + [...e.classList].join('.') + ' ' + Math.round(e.getBoundingClientRect().right))};`)));
                assert.equal(geometry.overflow, false);
                assert.equal(geometry.controls, true);
                assert.equal(geometry.horizontal, true);
                for (const key of ['header', 'selection', 'actions']) assert.ok(geometry[key] <= 2, JSON.stringify(geometry));
                assert.ok(geometry.bottom <= 10, JSON.stringify(geometry));
                assert.equal(await evaluate("return [...document.querySelectorAll('tbody button')].filter(b=>!b.hidden).every(b=>b.getAttribute('aria-label') && b.getBoundingClientRect().height >= 44)"), true);
                await evaluate("document.querySelector('th[data-column=materia] .column-pin').click()");
                await until(() => evaluate("return document.querySelector('th.pinned-col')?.dataset.column === 'materia'"));
                assert.equal(await evaluate("return document.querySelectorAll('th[aria-sort=ascending], th[aria-sort=descending]').length"), 0);
                await evaluate("const scroll=document.querySelector('.table-scroll'); scroll.scrollLeft=scroll.scrollWidth; scroll.scrollTop=100");
                await until(() => evaluate(`const cell=document.querySelector('tbody .pinned-col').getBoundingClientRect();
                    return Math.abs(cell.left-document.querySelector('tbody .selection-col').getBoundingClientRect().right) < 2`));
                assert.equal(await evaluate(`const pinned=document.querySelector('tbody .pinned-col').getBoundingClientRect();
                    const actions=document.querySelector('tbody .row-actions').getBoundingClientRect();
                    return pinned.right < actions.left && document.documentElement.scrollWidth <= document.documentElement.clientWidth`), true);
                await send('Emulation.setDeviceMetricsOverride', {width: 320, height: 700, deviceScaleFactor: 1, mobile: true});
                await until(() => evaluate(`const pinned=document.querySelector('tbody .pinned-col').getBoundingClientRect();
                    return pinned.right < document.querySelector('tbody .row-actions').getBoundingClientRect().left && document.documentElement.scrollWidth <= document.documentElement.clientWidth`));
                await checkHeaderControls();
                await send('Emulation.setDeviceMetricsOverride', {width: 1440, height: 900, deviceScaleFactor: 1, mobile: false});
                await until(() => evaluate("const scroll=document.querySelector('.table-scroll'); return document.querySelector('#workspace').classList.contains('docked') && scroll.scrollWidth <= scroll.clientWidth"));
                await send('Emulation.setDeviceMetricsOverride', {width: 390, height: 500, deviceScaleFactor: 1, mobile: true});
                // Paging, editing and adding reuse the existing editors while retaining the pin.
                await evaluate("document.querySelector('.pagination [aria-label=Siguiente]').click()");
                // las filas van por clave: la página 1 son ui-approval, ui-rejection y zz-001 … zz-008; la 2 empieza en zz-009
                await until(() => evaluate("return document.querySelector('tbody .pinned-col [name=materia]')?.value === 'Materia 009'"));
                await evaluate("const input=document.querySelector('tbody .pinned-col [name=materia]'); input.value='Edited while pinned'; input.dispatchEvent(new Event('change',{bubbles:true}))");
                await evaluate("document.querySelector('tbody tr [aria-label=Guardar]').click()");
                await until(async () => (await pool.query("SELECT materia FROM ssot.solicitudes WHERE id='zz-009'")).rows[0]?.materia === 'Edited while pinned');
                await until(() => evaluate("return !document.querySelector('#workspace').disabled && document.querySelector('tbody .pinned-col [name=materia]')?.value === 'Edited while pinned'"));
                await evaluate("document.querySelector('[aria-label=\"Agregar fila\"]').click(); document.querySelector('tr.new-row [name=materia]').value='Keep draft'; document.querySelector('th[data-column=estado] .column-pin').click()");
                assert.equal(await evaluate("return document.querySelector('tr.new-row [name=materia]').value"), 'Keep draft');
                assert.equal(await evaluate("return document.querySelectorAll('th.pinned-col').length === 1 && document.querySelector('tr.new-row .pinned-col').dataset.column === 'estado'"), true);
                await evaluate("document.querySelector('tr.new-row [aria-label=Cancelar]').click(); document.querySelector('#confirm-ok').click()");
                await until(() => evaluate("return !document.querySelector('tr.new-row')"));
                // por materia, de la A a la Z: la primera es la que se aceptó arriba
                await evaluate("document.querySelector('th[data-column=materia] .column-label').click()");
                await until(() => evaluate("return document.querySelector('th[data-column=materia]').getAttribute('aria-sort') === 'ascending' && document.querySelector('tbody [name=materia]')?.value === 'Astronomía de prueba'"));
                await evaluate("document.querySelector('th[data-column=estado] .column-pin').click()");
                assert.equal(await evaluate("return document.querySelectorAll('.pinned-col').length"), 0);
                assert.deepEqual(await evaluate("return [...document.querySelectorAll('thead [data-column]')].map(cell=>cell.dataset.column)"), ['materia', 'estado', 'creada', 'fecha_cierre']);
                await evaluate("document.querySelector('.table-scroll').scrollLeft=0");
                await until(() => evaluate("return document.querySelector('.scroll-cue[data-direction=left]').disabled && !document.querySelector('.scroll-cue[data-direction=right]').disabled"));
                assert.equal(await evaluate("return getComputedStyle(document.querySelector('.scroll-cue[data-direction=right]')).visibility"), 'visible');
                await checkHeaderControls();
                await evaluate("document.querySelector('.scroll-cue[data-direction=right]').click()");
                await until(() => evaluate("return document.querySelector('.table-scroll').scrollLeft > 0 && !document.querySelector('.scroll-cue[data-direction=left]').disabled"));
                await evaluate("const scroll=document.querySelector('.table-scroll'); scroll.scrollLeft=(scroll.scrollWidth-scroll.clientWidth)/2");
                await until(() => evaluate("return [...document.querySelectorAll('.scroll-cue')].every(button=>!button.disabled)"));
                await checkHeaderControls();
                await evaluate("document.querySelector('.table-scroll').scrollLeft=1e6");
                await until(() => evaluate("return document.querySelector('.scroll-cue[data-direction=right]').disabled && !document.querySelector('.scroll-cue[data-direction=left]').disabled"));
                await checkHeaderControls();
                await evaluate("document.querySelector('.scroll-cue[data-direction=left]').click()");
                await until(() => evaluate("return !document.querySelector('.scroll-cue[data-direction=right]').disabled"));
                if (process.env.UI_SCREENSHOT) {
                    const {data} = await send('Page.captureScreenshot');
                    await writeFile(process.env.UI_SCREENSHOT, Buffer.from(data, 'base64'));
                }
                await send('Emulation.setDeviceMetricsOverride', {width: 1440, height: 900, deviceScaleFactor: 1, mobile: false});
                await until(() => evaluate("return document.querySelector('#workspace').classList.contains('docked')"));
                assert.equal(await evaluate("return document.querySelector('#open-tables').hidden && document.querySelector('#tables-panel').open && !document.querySelector('#tables-panel').matches(':modal')"), true);
                assert.equal(await evaluate("const scroll=document.querySelector('.table-scroll'); return scroll.scrollWidth <= scroll.clientWidth"), true);
                assert.equal(await evaluate("return getComputedStyle(document.querySelector('tbody .row-actions .action-label')).display !== 'none'"), true);
                await until(() => evaluate("return [...document.querySelectorAll('.scroll-cue')].every(button=>getComputedStyle(button).display === 'none')"));
                await send('Emulation.setDeviceMetricsOverride', {width: 390, height: 844, deviceScaleFactor: 1, mobile: true});
                await until(() => evaluate("return !document.querySelector('#open-tables').hidden && !document.querySelector('#workspace').classList.contains('docked')"));
                for (const [entity, label] of [['usuarios', 'Usuarios'], ['cancelaciones', 'Repeticiones canceladas']]) {
                    await evaluate(`document.querySelector('[data-entity=${entity}]').click()`);
                    await until(() => evaluate(`return !document.querySelector('#workspace').disabled && document.querySelector('.sheet-heading h2')?.textContent === '${label}'`));
                    assert.equal(await evaluate("return !document.querySelector('#open-tables').hidden && !document.querySelector('#workspace').classList.contains('docked')"), true);
                }
                // Wide populated sheets must scroll inside their viewport, never the page.
                for (const [entity, label] of [['usuarios', 'Usuarios'], ['solicitudes', 'Solicitudes de materia']]) {
                    await evaluate(`document.querySelector('[data-entity=${entity}]').click()`);
                    await until(() => evaluate(`return !document.querySelector('#workspace').disabled && document.querySelector('.sheet-heading h2')?.textContent === '${label}'`));
                    for (const width of [320, 390]) {
                        await send('Emulation.setDeviceMetricsOverride', {width, height: 844, deviceScaleFactor: 1, mobile: true});
                        const bounds = await evaluate(`return {page: document.documentElement.scrollWidth,
                            sheet: document.querySelector('.table-scroll').scrollWidth,
                            clipped: document.querySelector('.table-scroll').clientWidth}`);
                        assert.ok(bounds.page <= width, JSON.stringify({entity, width, ...bounds}));
                        assert.ok(bounds.sheet > bounds.clipped);
                        await evaluate("const scroll=document.querySelector('.table-scroll'); scroll.scrollLeft=(scroll.scrollWidth-scroll.clientWidth)/2");
                        await until(() => evaluate("return [...document.querySelectorAll('.scroll-cue')].every(button=>!button.disabled)"));
                        await checkHeaderControls();
                    }
                    if (process.env.UI_SCREENSHOT) {
                        const {data} = await send('Page.captureScreenshot');
                        await writeFile(`${process.env.UI_SCREENSHOT}.${entity}.png`, Buffer.from(data, 'base64'));
                    }
                }
                // A required reference to an empty entity blocks insertion and links to that entity.
                // Runs last because it removes the sample rows; "Actualizar" reloads them, as no live event reports SQL changes.
                const notice = "return [document.querySelector('[aria-label=\"Agregar fila\"]').disabled, ...[...document.querySelectorAll('.reference-notice > *')].map(e=>e.getAttribute('aria-label') ?? e.textContent)]";
                /* Las materias que ofrece cada docente (dictados) necesitan al menos un docente y una materia. Se
                   vacían las dos, con lo que depende de ellas: las adhesiones a solicitudes, los dictados y las
                   modalidades de los docentes. */
                await pool.query('DELETE FROM ssot.solicitantes; DELETE FROM ssot.dictados; DELETE FROM ssot.modalidades; DELETE FROM ssot.docentes; DELETE FROM ssot.materias');
                await evaluate("document.querySelector('[data-entity=dictados]').click()");
                await until(() => evaluate("return !document.querySelector('#workspace').disabled && document.querySelector('.sheet-heading h2')?.textContent === 'Materias que ofrece cada docente'"));
                await evaluate("document.querySelector('[aria-label=Actualizar]').click()");
                await until(async () => !await evaluate("return document.querySelector('#workspace').disabled") && (await evaluate(notice)).length > 1);
                assert.deepEqual(await evaluate(notice), [true, '⚠ Para agregar materias que ofrece cada docente primero tiene que haber al menos 1 docente y 1 materia.', 'Ir a Docentes', 'Ir a Materias']);
                // con una materia, falta solo el docente
                await pool.query("INSERT INTO ssot.materias (materia) VALUES ('Álgebra')");
                await evaluate("document.querySelector('[aria-label=Actualizar]').click()");
                await until(async () => !await evaluate("return document.querySelector('#workspace').disabled") && (await evaluate(notice)).length === 3);
                assert.deepEqual(await evaluate(notice), [true, '⚠ Para agregar materias que ofrece cada docente primero tiene que haber al menos 1 docente.', 'Ir a Docentes']);
                await evaluate("document.querySelector('.reference-notice [aria-label=\"Ir a Docentes\"]').click()");
                await until(() => evaluate("return !document.querySelector('#workspace').disabled && document.querySelector('.sheet-heading h2')?.textContent === 'Docentes'"));
                // docentes solo necesita usuarios, que hay: se puede agregar
                assert.deepEqual(await evaluate(notice), [false]);
                await evaluate("document.querySelector('[aria-label=\"Agregar fila\"]').click()");
                await until(() => evaluate("return [...document.querySelectorAll('tr.new-row select')].every(select=>select.options.length)"));
                // la referencia obligatoria (el usuario del docente) empieza sin elegir
                assert.equal(await evaluate("return document.querySelector('tr.new-row select[name=id]').options[0].text"), 'Elegí una opción…');
                await evaluate("document.querySelector('tr.new-row [aria-label=Cancelar]').click(); document.querySelector('#confirm-ok').click()");
                await until(() => evaluate("return !document.querySelector('tr.new-row')"));
                assert.deepEqual(errors, []);
                await evaluate("document.querySelector('#manage-account').click()");
                assert.equal(await evaluate("return document.querySelector('#account').matches(':modal') && !document.querySelector('#account-management').hidden && document.querySelector('#authentication').hidden"), true);
                await evaluate("document.querySelector('#close-account').click(); window.dispatchEvent(new Event('sessionexpired'))");
                assert.equal(await evaluate("return !document.querySelector('#authentication').hidden && !document.querySelector('#identity-form').hidden && document.querySelector('#workspace').hidden && document.querySelector('#login-user').value === '' && !document.querySelector('dialog[open]')"), true);
                await evaluate("document.querySelector('#login-user').value='browser-docente'; document.querySelector('#identity-form').requestSubmit(); document.querySelector('#login-password').value='browser-teacher-password'; document.querySelector('#login-form').requestSubmit();");
                // el docente también tiene campanita: los avisos de sus clases
                await until(() => evaluate("return !document.querySelector('#workspace').hidden && !document.querySelector('#notifications').hidden"));
                assert.deepEqual(errors, []);
                await evaluate("window.dispatchEvent(new Event('sessionexpired'))");
                await until(() => evaluate("return document.querySelector('#notifications').hidden && !document.querySelector('#authentication').hidden"));
                await evaluate("document.querySelector('#login-user').value='browser-alumno'; document.querySelector('#identity-form').requestSubmit(); document.querySelector('#login-password').value='browser-student-password'; document.querySelector('#login-form').requestSubmit();");
                await until(() => evaluate("return !document.querySelector('#notifications').hidden"));
                assert.equal(await evaluate("return document.querySelector('#notifications').previousElementSibling.id === 'open-tables'"), true);
                await until(() => evaluate("return document.querySelector('#notifications').classList.contains('has-notifications')"));
                await evaluate("document.querySelector('#notifications').click()");
                // las notificaciones se cargan al abrir la campanita
                await until(() => evaluate(`const dialog=document.querySelector('#notifications-dialog');
                    return dialog?.matches(':modal') === true && dialog.textContent.includes('Sol Amigo (browser-solicitante)')
                        && dialog.querySelectorAll('.notification-action').length === 3`));
                await evaluate("document.querySelector('.notification-action.accept').click()");
                await until(() => evaluate("return document.querySelector('#notifications-dialog')?.textContent.includes('No tienes notificaciones')"));
                assert.equal(await evaluate("return !document.querySelector('#notifications-dialog').textContent.includes('Ahora sos amigo de Sol Amigo.')"), true);
                assert.equal(await evaluate("return !document.querySelector('#notifications').classList.contains('has-notifications')"), true);
                await evaluate("document.querySelector('#notifications-dialog .close-btn').click()");
                await until(() => evaluate("return !document.querySelector('#notifications-dialog').open"));
                assert.deepEqual(errors, []);
            });
        } finally {
            const closed = new Promise(resolve => server.close(resolve));
            server.closeAllConnections();
            await closed;
        }
    });
});
