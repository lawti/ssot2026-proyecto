import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import {withTestDatabase} from './helpers/database.mjs';
import {versionOf} from './helpers/version.mjs';
import {initializeUsers} from '../dist/backend/bootstrap.js';
import {createAuthentication, registerAuthApi} from '../dist/backend/auth.js';
import {registerEntityApi} from '../dist/backend/api.js';
import {registerEntityEvents} from '../dist/backend/entity-events.js';
import {entityPage} from '../dist/frontend/entity-query.js';

test('hybrid queries, concurrent saves and live events use the real database', {timeout: 60000}, async t => {
    await withTestDatabase(async ({pool}) => {
        await initializeUsers(pool, {username: 'reader', password: 'integration-reader-password'});
        const app = express(), auth = createAuthentication(pool, 'integration-query-secret-with-32-bytes');
        const publish = registerEntityEvents(app, auth);
        registerAuthApi(app, pool, auth);
        registerEntityApi(app, pool, auth, publish);
        const server = await new Promise(resolve => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
        const base = `http://127.0.0.1:${server.address().port}`;
        const user = (await pool.query('SELECT id, usuario, version_sesion FROM ssot.usuarios')).rows[0];
        const token = (await auth.issueToken(user)).token;
        const request = (path, method = 'GET', body, signal, jwt = token) => fetch(base + path, {
            method, headers: {'Content-Type': 'application/json', Authorization: `Bearer ${jwt}`},
            ...(body === undefined ? {} : {body: JSON.stringify(body)}), ...(signal ? {signal} : {}),
        });
        const read = async (entity, query = {}) => {
            const response = await request(`/api/entities/${entity}?query=${encodeURIComponent(JSON.stringify(query))}`);
            assert.equal(response.status, 200, await response.clone().text());
            return response.json();
        };
        try {
            /* usuarios, porque tiene texto opcional (teléfono): sirve para ver nulls, vacíos, acentos y
               comodines de LIKE. El administrador inicial ya es una fila: con 199 más son 200. */
            const insertarUsuarios = (desde, hasta) => pool.query(
                `INSERT INTO ssot.usuarios (id, usuario, nombre, apellido, rol, telefono, contrasena_hash, recuperacion_hashes, version_sesion) ` +
                `SELECT 'id-' || i, 'u' || lpad(i::text, 3, '0'), 'Nombre', 'Apellido ' || i, 'administrador', ` +
                `CASE i % 7 WHEN 0 THEN NULL WHEN 1 THEN 'Álgebra' WHEN 2 THEN 'álgebra' WHEN 3 THEN '100%_literal' WHEN 4 THEN '' WHEN 5 THEN '😀' ELSE 'Zulu' END, ` +
                `'hash', '[]', 'v' FROM generate_series($1::int, $2::int) i`, [desde, hasta]);
            await t.test('200 rows are complete; 201 are bounded, with matching filter/sort/page semantics', async () => {
                await insertarUsuarios(1, 199);
                const small = await read('usuarios');
                assert.equal(small.window.kind, 'complete');
                assert.equal(small.rows.length, 200);
                assert.equal(small.versions.length, 200);
                await insertarUsuarios(200, 200);
                const first = await read('usuarios');
                assert.deepEqual(first.window, {kind: 'page', total: 201, matched: 201, page: 1});
                assert.equal(first.rows.length, 10);
                const ultima = (await read('usuarios', {where: {usuario: 'u200'}})).rows;
                assert.equal(ultima.length, 1);
                const all = {...small, rows: [...small.rows, ...ultima], versions: [...small.versions, 'unused']};
                for (const query of [{page: 2}, {page: 999}, {filter: '%_'}, {filter: 'ÁL'}, {filter: 'missing'},
                    {sort: 'telefono', direction: 'asc', page: 2}, {sort: 'telefono', direction: 'desc', page: 3},
                    {sort: 'usuario', direction: 'desc'}, {where: {usuario: 'u200'}}, {where: {telefono: null}}, {where: {telefono: ''}}]) {
                    const actual = await read('usuarios', query), expected = entityPage(all, query);
                    assert.deepEqual(actual.rows, expected.rows, JSON.stringify(query));
                    assert.equal(actual.window.matched, expected.matched);
                    assert.equal(actual.window.page, expected.page);
                }
                await pool.query("DELETE FROM ssot.usuarios WHERE id = 'id-200'");
                assert.equal((await read('usuarios')).window.kind, 'complete');
            });
            await t.test('unknown/private fields, wrong filter types and unsafe pagination are rejected', async () => {
                for (const query of [{sort: 'contrasena_hash'}, {where: {version_sesion: 'x'}}, {page: 0}, {page: 1.5}, {page: 2 ** 40}, {direction: 'DROP TABLE'}, {unexpected: true}]) {
                    const response = await request(`/api/entities/usuarios?query=${encodeURIComponent(JSON.stringify(query))}`);
                    assert.equal(response.status, 400, JSON.stringify(query));
                }
                assert.equal((await request(`/api/entities/materias?query=${encodeURIComponent(JSON.stringify({where: {materia: 1}}))}`)).status, 400);
            });
            await t.test('two users cannot save the same version; deletes and key changes also invalidate it', async () => {
                assert.equal((await request('/api/entities/usuarios', 'POST', {usuario: 'writer', nombre: 'Otra', apellido: 'Cuenta',
                    email: null, telefono: null, fecha_nacimiento: null, rol: 'administrador', contrasena: 'integration-writer-password'})).status, 204);
                const writer = (await pool.query("SELECT id, usuario, version_sesion FROM ssot.usuarios WHERE usuario='writer'")).rows[0];
                const writerToken = (await auth.issueToken(writer)).token;
                await pool.query("INSERT INTO ssot.materias (materia) VALUES ('Álgebra')");
                const key = {materia: 'Álgebra'}, version = versionOf(await read('materias'), key);
                // los dos renombran la misma materia a la vez: gana uno
                const responses = await Promise.all([token, writerToken].map((jwt, i) => request('/api/entities/materias', 'PUT', {key, version, row: {materia: `Álgebra ${i}`}}, undefined, jwt)));
                assert.deepEqual(responses.map(response => response.status).sort(), [204, 409]);
                const current = await read('materias');
                const renombrada = current.rows.find(row => row.materia.startsWith('Álgebra '));
                const stale = await request('/api/entities/materias', 'PUT', {key: renombrada, version, row: {materia: 'stale'}});
                assert.equal(stale.status, 409);
                assert.match((await stale.json()).error, /borrador/);
                assert.deepEqual((await read('materias')).rows, current.rows);
                assert.equal((await request('/api/entities/materias', 'PUT', {key: renombrada, row: {materia: 'no version'}})).status, 400);
                const vigente = versionOf(current, renombrada);
                await request('/api/entities/materias', 'DELETE', renombrada);
                assert.equal((await request('/api/entities/materias', 'PUT', {key: renombrada, version: vigente, row: {materia: 'deleted'}})).status, 409);
            });
            await t.test('authenticated live subscribers receive committed mutations and reconnect invalidations', async () => {
                const abort = new AbortController();
                const stream = await request('/api/events', 'GET', undefined, abort.signal);
                const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
                try {
                    assert.match((await reader.read()).value, /data: null/);
                    assert.equal((await request('/api/entities/materias', 'POST', {materia: 'En vivo'})).status, 204);
                    assert.match((await reader.read()).value, /data: "materias"/);
                    assert.ok((await read('materias')).rows.some(row => row.materia === 'En vivo'));
                } finally { abort.abort(); await reader.cancel().catch(() => {}); }
                const anonymous = await fetch(base + '/api/events');
                assert.equal(anonymous.status, 401);
            });
        } finally {
            server.closeAllConnections();
            await new Promise(resolve => server.close(resolve));
        }
    });
});
