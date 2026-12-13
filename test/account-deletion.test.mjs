import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import {createAuthentication} from '../dist/backend/auth.js';
import {registerAccountDeletionApi} from '../dist/backend/account-deletion.js';
import {hashPassword} from '../dist/backend/credentials.js';
import {retirarAdhesionesActivas} from '../dist/backend/solicitudes-materias.js';
import {filaCompleta, responderCambio} from './helpers/cambios.mjs';

const secret = 'test-only-signing-key-with-at-least-32-bytes';
const password = 'test-password-with-enough-length';
const confirmation = 'Deseo eliminar mi cuenta y entiendo que esta acción es irreversible';
const identity = {id: 'admin-1', usuario: 'admin', rol: 'administrador', version_sesion: 'version-1'};
const passwordHash = await hashPassword(password);

async function start(t, clientQuery, account = {...identity, contrasena_hash: passwordHash, eliminada: false}, publish = () => {}) {
    let connections = 0;
    const pool = {
        query: async () => ({rows: [identity], rowCount: 1}),
        connect: async () => {
            connections++;
            return {query: clientQuery, release() {}};
        },
    };
    const auth = createAuthentication(pool, secret);
    const app = express();
    registerAccountDeletionApi(app, pool, auth, publish);
    const server = await new Promise(resolve => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
    const token = (await auth.issueToken(identity)).token;
    return {
        get connections() { return connections; },
        request: body => fetch(`http://127.0.0.1:${server.address().port}/api/account`, {
            method: 'DELETE',
            headers: {'Content-Type': 'application/json', Authorization: `Bearer ${token}`},
            body: JSON.stringify(body),
        }),
        account,
    };
}

test('account deletion requires the exact confirmation before opening a transaction', async t => {
    const api = await start(t, async () => { throw new Error('Unexpected transaction query'); });
    const response = await api.request({confirmacion: `${confirmation}.`, contrasena: password});
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), {error: 'La frase de confirmación no coincide.'});
    assert.equal(api.connections, 0);
});

test('an incorrect current password returns a non-session-ending error', async t => {
    const queries = [];
    const api = await start(t, async sql => {
        queries.push(sql);
        if (sql.includes('FOR UPDATE') && sql.includes('"contrasena_hash"')) {
            return {rows: [api.account], rowCount: 1};
        }
        return {rows: [], rowCount: 0};
    });
    const response = await api.request({confirmacion: confirmation, contrasena: 'incorrect-password'});
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), {error: 'La contraseña actual es incorrecta.'});
    assert.ok(queries.includes('ROLLBACK'));
    assert.ok(!queries.some(sql => sql.startsWith('UPDATE "ssot"."usuarios"')));
});

test('the last administrator cannot delete the account', async t => {
    const queries = [];
    const api = await start(t, async (sql) => {
        queries.push(sql);
        if (sql.includes('FOR UPDATE') && sql.includes('"contrasena_hash"')) {
            return {rows: [api.account], rowCount: 1};
        }
        if (sql.includes('"rol" = \'administrador\'')) return {rows: [{id: identity.id}], rowCount: 1};
        return {rows: [], rowCount: 0};
    });
    const response = await api.request({confirmacion: confirmation, contrasena: password});
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), {error: 'No se puede eliminar la última cuenta administradora.'});
    assert.ok(queries.includes('ROLLBACK'));
    assert.ok(!queries.some(sql => sql.startsWith('UPDATE "ssot"."usuarios"')));
});

test('administrator account data is scrubbed in one transaction and invalidation publishes after commit', async t => {
    const events = [];
    const queries = [];
    let committed = false;
    const api = await start(t, async (sql, values) => {
        queries.push({sql, values});
        if (sql === 'COMMIT') { committed = true; return {rows: [], rowCount: 0}; }
        if (sql.includes('FOR UPDATE') && sql.includes('"contrasena_hash"')) {
            return {rows: [api.account], rowCount: 1};
        }
        if (sql.includes('"rol" = \'administrador\'')) {
            return {rows: [{id: identity.id}, {id: 'admin-2'}], rowCount: 2};
        }
        if (sql.startsWith('UPDATE "ssot"."usuarios"')) return {rows: [], rowCount: 1};
        return {rows: [], rowCount: 0};
    }, undefined, name => events.push({name, committed}));
    const response = await api.request({confirmacion: confirmation, contrasena: password});
    assert.equal(response.status, 204);
    assert.equal(await response.text(), '');
    assert.ok(committed);
    // los datos personales salen de datos-personales.ts (el SSOT): los opcionales vacíos, los obligatorios anónimos
    const datos = queries.find(({sql}) => sql.startsWith('UPDATE "ssot"."usuarios"') && sql.includes('"email"'));
    assert.ok(datos);
    assert.equal(datos.sql, 'UPDATE "ssot"."usuarios" SET "nombre" = $1, "apellido" = $2, "email" = $3, "telefono" = $4, "fecha_nacimiento" = $5 WHERE "id" = $6');
    assert.deepEqual(datos.values, ['Cuenta', 'eliminada', null, null, null, identity.id]);
    // y la cuenta: usuario, credenciales y la marca de eliminada
    const update = queries.find(({sql}) => sql.startsWith('UPDATE "ssot"."usuarios"') && sql.includes('"eliminada" = TRUE'));
    assert.ok(update);
    assert.match(update.sql, /"recuperacion_hashes" = '\[\]'/);
    assert.match(update.sql, /"eliminada" = TRUE/);
    assert.match(update.values[0], /^eliminada-admin-1$/);
    assert.notEqual(update.values[1], password);
    assert.notEqual(update.values[2], identity.version_sesion);
    assert.ok(queries.findIndex(({sql}) => sql === 'COMMIT') > queries.findIndex(({sql}) => sql === 'BEGIN'));
    assert.deepEqual(events, [{name: 'usuarios', committed: true}]);
});

test('active subject adhesions are retired and only emptied open requests are withdrawn', async () => {
    const queries = [];
    const escritos = [];
    // de las dos, solo la abierta se quedó sin solicitantes: la aceptada ya estaba cerrada
    const filas = {
        solicitantes: ([docente, ids]) => ids.map(solicitud => filaCompleta.solicitantes({solicitud, docente})),
        solicitudes: [filaCompleta.solicitudes({id: 'open'})],
    };
    const result = await retirarAdhesionesActivas({query: async (sql, values) => {
        queries.push({sql, values});
        if (sql.startsWith('SELECT solicitud.')) return {rows: [{id: 'open'}, {id: 'accepted'}], rowCount: 2};
        return responderCambio(sql, values, {filas, escritos}) ?? {rows: [], rowCount: 1};
    }}, 'teacher-1');
    assert.equal(result, true);
    assert.deepEqual(queries[1].values, ['teacher-1', ['open', 'accepted']]);
    const cierre = queries.find(({sql}) => sql.startsWith('SELECT to_jsonb(solicitud) AS fila FROM "ssot"."solicitudes"'));
    assert.match(cierre.sql, /"estado" = 'abierta'/);
    assert.match(cierre.sql, /NOT EXISTS/);
    assert.deepEqual(escritos.filter(({tabla}) => tabla === 'solicitantes').map(({clave, cambios}) => ({...clave, ...cambios})), [
        {solicitud: 'open', docente: 'teacher-1', estado: 'retirado'},
        {solicitud: 'accepted', docente: 'teacher-1', estado: 'retirado'},
    ]);
    const retirada = escritos.find(({tabla}) => tabla === 'solicitudes');
    assert.deepEqual(retirada.clave, {id: 'open'});
    assert.equal(retirada.cambios.estado, 'retirada');
    assert.ok(Date.parse(retirada.cambios.fecha_cierre) >= Date.parse(filas.solicitudes[0].creada));
});
