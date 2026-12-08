import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import test from 'node:test';
import {initializeUsers} from '../dist/backend/bootstrap.js';
import {withTestDatabase} from './helpers/database.mjs';
import {versionOf} from './helpers/version.mjs';

// Adapted from PR #6: launch the actual server against an isolated current schema.
test('server startup, authenticated CRUD and atomic bulk deletion use the app connection', {timeout: 60000}, async t => {
    await withTestDatabase(async ({pool, config}) => {
        const password = 'crud-test-long-password';
        await initializeUsers(pool, {username: 'crud-admin', password});
        const child = spawn(process.execPath, ['dist/backend/server.js'], {
            env: {...process.env, DATABASE_URL: config.connectionString ?? '', PGDATABASE: config.database,
                PGHOST: config.host, PGPORT: String(config.port), PGUSER: config.user, PGPASSWORD: config.password,
                PORT: '0', JWT_SECRET: 'crud-test-secret-with-at-least-32-bytes'},
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        const exited = once(child, 'exit');
        try {
            const base = await new Promise((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error('Server startup timed out')), 15000);
                let output = '';
                child.stdout.on('data', chunk => {
                    output += chunk;
                    const match = output.match(/http:\/\/localhost:\d+/);
                    if (match) { clearTimeout(timer); resolve(match[0]); }
                });
                child.once('error', error => { clearTimeout(timer); reject(error); });
                child.once('exit', code => { clearTimeout(timer); reject(new Error(`Server exited before startup: ${code}`)); });
            });
            let token;
            const request = (path, method = 'GET', body) => fetch(base + path, {method,
                headers: {'Content-Type': 'application/json', ...(token ? {Authorization: `Bearer ${token}`} : {})},
                ...(body === undefined ? {} : {body: JSON.stringify(body)}),
            });
            const send = (entity, method, body) => request(`/api/entities/${entity}`, method, body);
            await t.test('real entry point serves health, frontend and authenticated API', async () => {
                assert.deepEqual(await (await request('/health')).json(), {ok: true});
                assert.match(await (await request('/')).text(), /id="tables-panel"/);
                assert.equal((await request('/assets/main.js')).status, 200);
                assert.equal((await request('/api/entities')).status, 401);
                const login = await request('/api/auth/login', 'POST', {usuario: 'crud-admin', contrasena: password});
                assert.equal(login.status, 200);
                token = (await login.json()).token;
            });
            /* Lo mínimo para tener una clase: una docente, una materia que dicta y la clase. Se crea por
               el CRUD genérico, como lo haría el administrador. */
            let clase, docente;
            await t.test('the admin creates a docente, a materia, its dictado and a class through generic CRUD', async () => {
                assert.equal((await send('usuarios', 'POST', {usuario: 'pia.rios', nombre: 'Pía', apellido: 'Ríos', email: null,
                    telefono: null, fecha_nacimiento: null, rol: 'docente', contrasena: 'una-contrasena-larga'})).status, 204);
                docente = (await pool.query('SELECT id FROM ssot.docentes')).rows[0].id;
                assert.equal((await send('materias', 'POST', {materia: 'Álgebra'})).status, 204);
                assert.equal((await send('dictados', 'POST', {docente, materia: 'Álgebra'})).status, 204);
                assert.equal((await send('clases', 'POST', {docente, materia: 'Álgebra', presencial: true,
                    ubicacion: 'Calle 123', estado: 'aceptada', motivo_cancelacion: null, causa_cierre: null})).status, 204);
                clase = (await pool.query('SELECT id FROM ssot.clases')).rows[0].id;
            });
            await t.test('CRUD preserves types, unrelated fields and composite keys', async () => {
                // reglas_horarias: clave de tres columnas, con fecha, hora y enteros (uno opcional)
                const regla = {clase, fecha_inicio: '2026-03-02', hora_inicio: '18:00', hora_fin: '19:30', intervalo: 1, repeticiones: 4};
                assert.equal((await send('reglas_horarias', 'POST', regla)).status, 204);
                assert.equal((await send('reglas_horarias', 'POST', {...regla, fecha_inicio: '2026-03-04'})).status, 204);
                const antes = await (await send('reglas_horarias')).json();
                const otra = antes.rows.find(row => row.fecha_inicio === '2026-03-04');
                // la clave sale de la fila leída: la hora vuelve con segundos (HH:MM:SS)
                const leida = antes.rows.find(row => row.fecha_inicio === '2026-03-02');
                const key = {clase, fecha_inicio: leida.fecha_inicio, hora_inicio: leida.hora_inicio};
                const changed = {...regla, fecha_inicio: '2026-03-09', hora_fin: '20:00', intervalo: 2, repeticiones: null};
                assert.equal((await send('reglas_horarias', 'PUT', {key, row: changed, version: versionOf(antes, key)})).status, 204);
                const listed = await (await send('reglas_horarias')).json();
                const cambiada = listed.rows.find(row => row.fecha_inicio === '2026-03-09');
                assert.deepEqual({...cambiada, hora_inicio: cambiada.hora_inicio.slice(0, 5), hora_fin: cambiada.hora_fin.slice(0, 5)}, changed);
                assert.equal(typeof cambiada.intervalo, 'number');
                assert.deepEqual(listed.rows.find(row => row.fecha_inicio === '2026-03-04'), otra);
                assert.ok(!listed.rows.some(row => row.fecha_inicio === '2026-03-02'));
                assert.equal((await send('reglas_horarias', 'DELETE', {clase, fecha_inicio: '2026-03-09', hora_inicio: '18:00'})).status, 204);
            });
            await t.test('dependency previews and failed batches preserve every selected row', async () => {
                // el servidor ya creó la materia especial Libre: se cuentan las demás
                const otras = async () => (await pool.query("SELECT materia FROM ssot.materias WHERE materia <> 'Libre' ORDER BY materia")).rows;
                for (const materia of ['Optativa 1', 'Optativa 2']) assert.equal((await send('materias', 'POST', {materia})).status, 204);
                const cuantas = async () => (await otras()).length;
                const keys = [{materia: 'Optativa 1'}, {materia: 'Álgebra'}];
                const preview = await (await send('materias/delete-check', 'POST', {keys})).json();
                assert.deepEqual(preview.blockers, [{entity: 'dictados', relationship: 'materia', count: 1, keys: [{docente, materia: 'Álgebra'}]}]);
                assert.equal((await send('materias/bulk-delete', 'POST', {keys})).status, 409);
                assert.equal(await cuantas(), 3);
                assert.equal((await send('materias/bulk-delete', 'POST', {keys: [{materia: 'Optativa 1'}, {materia: 'Inexistente'}]})).status, 404);
                assert.equal(await cuantas(), 3);
                assert.equal((await send('materias/bulk-delete', 'POST', {keys: [{materia: 'Optativa 1'}, {materia: 'Optativa 2'}]})).status, 204);
                assert.deepEqual(await otras(), [{materia: 'Álgebra'}]);
            });
            await t.test('composite dependency previews and deletes follow the SSOT', async () => {
                // una cancelación apunta a su regla con una fk de tres columnas
                const regla = {clase, fecha_inicio: '2026-03-04', hora_inicio: '18:00'};
                const cancelacion = {...regla, fecha: '2026-03-11', motivo: 'Feriado', cancelada_por: docente};
                assert.equal((await send('cancelaciones', 'POST', cancelacion)).status, 204);
                const preview = await (await send('reglas_horarias/delete-check', 'POST', {keys: [regla]})).json();
                assert.equal(preview.blockers[0].entity, 'cancelaciones');
                const [bloqueante] = preview.blockers[0].keys;
                assert.deepEqual({...bloqueante, hora_inicio: bloqueante.hora_inicio.slice(0, 5)}, {...regla, fecha: '2026-03-11'});
                assert.equal((await send('reglas_horarias/bulk-delete', 'POST', {keys: [regla]})).status, 409);
                assert.equal((await send('cancelaciones/bulk-delete', 'POST', {keys: [{...regla, fecha: '2026-03-11'}]})).status, 204);
                assert.equal((await send('reglas_horarias/bulk-delete', 'POST', {keys: [regla]})).status, 204);
            });
            await t.test('SQL-looking input remains data across CRUD, filters, pagination, dependency checks and authentication', async () => {
                await pool.query("INSERT INTO ssot.materias (materia) SELECT 'sentinel-' || i FROM generate_series(1,200) i");
                const materias = async () => (await pool.query('SELECT materia FROM ssot.materias ORDER BY materia')).rows;
                const baseline = await materias();
                const usuarios = (await pool.query('SELECT count(*)::int AS count FROM ssot.usuarios')).rows[0].count;
                const payloads = ["' OR '1'='1", "'); DROP TABLE ssot.materias; --", '"; SELECT pg_sleep(2); --',
                    "/* comment */ UNION SELECT 'secret'", '100%_literal\\value', 'Unicode ＇；--'];
                for (const [index, payload] of payloads.entries()) {
                    const row = {materia: payload};
                    assert.equal((await send('materias', 'POST', row)).status, 204);
                    for (const query of [{filter: payload}, {where: {materia: payload}}]) {
                        const response = await request(`/api/entities/materias?query=${encodeURIComponent(JSON.stringify(query))}`);
                        assert.equal(response.status, 200);
                        const result = await response.json();
                        assert.deepEqual(result.rows, [row]);
                        assert.equal(result.window.matched, 1);
                    }
                    const original = await (await request(`/api/entities/materias?query=${encodeURIComponent(JSON.stringify({where: {materia: payload}}))}`)).json();
                    const changed = {materia: `changed-${payload}`};
                    assert.equal((await send('materias', 'PUT', {key: row, row: changed, version: original.versions[0]})).status, 204);
                    assert.deepEqual(await (await send('materias/delete-check', 'POST', {keys: [changed]})).json(), {blockers: []});
                    const deleted = index % 2 ? await send('materias', 'DELETE', changed) : await send('materias/bulk-delete', 'POST', {keys: [changed]});
                    assert.equal(deleted.status, 204);
                    for (const query of [{sort: payload}, {direction: payload}, {page: payload}, {where: {[payload]: 'x'}}]) {
                        assert.equal((await request(`/api/entities/materias?query=${encodeURIComponent(JSON.stringify(query))}`)).status, 400);
                    }
                    assert.equal((await send(encodeURIComponent(payload))).status, 404);
                    assert.equal((await send('materias', 'POST', {...row, [payload]: true})).status, 400);
                    assert.equal((await send('materias', 'PUT', {key: {materia: 'Álgebra'}, row: {materia: 'bad'}, version: payload})).status, 400);
                    const login = await request('/api/auth/login', 'POST', {usuario: 'crud-admin', contrasena: payload.padEnd(12, '-')});
                    assert.equal(login.status, 401);
                    assert.equal((await login.json()).token, undefined);
                    assert.deepEqual(await materias(), baseline);
                }
                for (const name of ['__proto__', 'constructor', 'toString']) {
                    const query = {where: {[name]: 'injected'}};
                    assert.equal((await request(`/api/entities/materias?query=${encodeURIComponent(JSON.stringify(query))}`)).status, 400);
                }
                assert.equal((await pool.query('SELECT count(*)::int AS count FROM ssot.usuarios')).rows[0].count, usuarios);
            });
        } finally {
            if (child.exitCode === null) child.kill();
            await exited;
        }
    });
});
