/* Amistades entre alumnos (src/backend/amistades.ts). La base es un mock: cada test responde las
   consultas que espera; la sesión del alumno se responde siempre. */
import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import {createAuthentication} from '../dist/backend/auth.js';
import {registerAmistadesApi} from '../dist/backend/amistades.js';
import {filaCompleta, responderCambio} from './helpers/cambios.mjs';

const secret = 'test-only-signing-key-with-at-least-32-bytes';
const user = {id: 'm-id', usuario: 'sofia', rol: 'alumno', version_sesion: 'version-1'};
const esSesion = sql => sql.startsWith('SELECT "id", "usuario", "rol", "version_sesion"');
const esBusquedaDeAlumno = sql => sql.startsWith('SELECT alumno."id" AS id FROM');

/* responder(sql, values) contesta las consultas del pool y de la transacción; las que no son de
   la sesión quedan en `calls`, en orden. */
async function start(t, responder = () => ({rows: [], rowCount: 0})) {
    const calls = [];
    const query = async (sql, values) => {
        if (esSesion(sql)) return {rows: [user], rowCount: 1};
        calls.push({sql, values});
        return responder(sql, values) ?? {rows: [], rowCount: 0};
    };
    const pool = {query, connect: async () => ({query, release() {}})};
    const app = express();
    const auth = createAuthentication(pool, secret);
    registerAmistadesApi(app, pool, auth);
    const server = await new Promise(resolve => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    t.after(() => new Promise(resolve => server.close(resolve)));
    const base = `http://127.0.0.1:${server.address().port}`;
    const token = (await auth.issueToken(user)).token;
    return {
        calls,
        request: (path, method = 'GET', body) => fetch(base + '/api/alumnos/amistades' + path, {method,
            headers: {'Content-Type': 'application/json', Authorization: `Bearer ${token}`},
            ...(body === undefined ? {} : {body: JSON.stringify(body)}),
        }),
    };
}

// el otro alumno, por su usuario; 'a-id' < 'm-id', así que en el par va primero
const otro = (sql, id = 'a-id') => esBusquedaDeAlumno(sql) ? {rows: [{id}], rowCount: 1} : undefined;

test('the student search excludes oneself and blocked pairs and tells the friendship state', async t => {
    const {request, calls} = await start(t, () => ({rows: [
        {usuario: 'ana', nombre: 'Ana', apellido: 'Paz', estado: null, enviadaPorMi: null},
        {usuario: 'beto', nombre: 'Beto', apellido: 'Ruiz', estado: 'pendiente', enviadaPorMi: true},
    ], rowCount: 2}));
    const response = await request('/busqueda?q=a&limit=3');
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {alumnos: [
        {usuario: 'ana', nombre: 'Ana', apellido: 'Paz', amistad: null},
        {usuario: 'beto', nombre: 'Beto', apellido: 'Ruiz', amistad: {estado: 'pendiente', enviadaPorMi: true}},
    ]});
    const [{sql, values}] = calls;
    assert.deepEqual(values, ['a', 'm-id', 'bloqueada', 3]);
    assert.match(sql, /alumno\."id" <> \$2 AND amistad\."estado" IS DISTINCT FROM \$3/);
    assert.match(sql, /AND usuario\."eliminada" IS NOT TRUE/);
    assert.match(sql, /ORDER BY usuario\."apellido", usuario\."nombre", usuario\."id" LIMIT \$4$/);

    // sin texto no se consulta; con más sugerencias de las permitidas, tampoco
    assert.deepEqual(await (await request('/busqueda?q=')).json(), {alumnos: []});
    assert.equal((await request('/busqueda?q=ana&limit=9')).status, 400);
    assert.equal(calls.length, 1);
});

test('a request creates the ordered pair through the SSOT and starts pending', async t => {
    const {request, calls} = await start(t, sql => otro(sql));
    const response = await request('', 'POST', {usuario: 'ANA'});
    assert.equal(response.status, 201);
    assert.deepEqual(calls.find(({sql}) => esBusquedaDeAlumno(sql)).values, ['ana']);
    const insert = calls.find(({sql}) => sql.startsWith('INSERT INTO'));
    assert.match(insert.sql, /"amistades" \("alumno_a", "alumno_b", "enviada_por", "estado", "creada"\)/);
    assert.deepEqual(insert.values.slice(0, 4), ['a-id', 'm-id', 'm-id', 'pendiente']);
    assert.equal(calls.at(-1).sql, 'COMMIT');
});

test('a rejected request can be sent again: the same row goes back to pending', async t => {
    const escritos = [];
    const rechazada = filaCompleta.amistades({alumno_a: 'a-id', alumno_b: 'm-id', enviada_por: 'a-id', estado: 'rechazada'});
    const {request, calls} = await start(t, (sql, values) => responderCambio(sql, values, {filas: {amistades: [rechazada]}, escritos}) ??
        otro(sql) ?? (sql.includes('FOR UPDATE') ? {rows: [{estado: 'rechazada', enviadaPorMi: false}], rowCount: 1} : undefined));
    assert.equal((await request('', 'POST', {usuario: 'ana'})).status, 201);
    // la misma fila, entera por el SSOT (enviadaPorIntegrante), con el aviso por ver de nuevo
    assert.deepEqual(escritos, [{tabla: 'amistades', clave: {alumno_a: 'a-id', alumno_b: 'm-id'},
        cambios: {estado: 'pendiente', enviada_por: 'm-id', respuesta_vista: null}}]);
    assert.ok(!calls.some(({sql}) => sql.startsWith('INSERT')));
});

test('a request cannot be sent when the pair is pending, friends or blocked, nor to oneself', async t => {
    for (const [estado, enviadaPorMi, mensaje] of [
        ['pendiente', true, 'Ya le enviaste una solicitud a ese alumno.'],
        ['pendiente', false, 'Ese alumno ya te envió una solicitud: respondela en tus solicitudes.'],
        ['aceptada', false, 'Ya son amigos.'],
        ['bloqueada', false, 'No se puede enviar una solicitud a ese alumno.'],
    ]) {
        const {request, calls} = await start(t, sql => otro(sql) ??
            (sql.includes('FOR UPDATE') ? {rows: [{estado, enviadaPorMi}], rowCount: 1} : undefined));
        const response = await request('', 'POST', {usuario: 'ana'});
        assert.equal(response.status, 409);
        assert.equal((await response.json()).error, mensaje);
        assert.equal(calls.at(-1).sql, 'ROLLBACK');
    }
    const {request} = await start(t, sql => otro(sql, 'm-id'));
    assert.equal((await request('', 'POST', {usuario: 'sofia'})).status, 400);
});

test('only the recipient answers, and only while the request is pending', async t => {
    const escritos = [];
    let sigue = true;
    const pendiente = filaCompleta.amistades({alumno_a: 'a-id', alumno_b: 'm-id', enviada_por: 'a-id'});
    const {request, calls} = await start(t, (sql, values) =>
        responderCambio(sql, values, {filas: {amistades: () => sigue ? [pendiente] : []}, escritos}) ?? otro(sql));
    assert.equal((await request('/ana', 'PUT', {estado: 'aceptada'})).status, 204);
    sigue = false;
    // el par y las condiciones: seguía pendiente y la envió el otro
    const lectura = calls.find(({sql}) => sql.startsWith('SELECT to_jsonb(amistad)'));
    assert.deepEqual(lectura.values, ['a-id', 'm-id', 'pendiente', 'a-id']);
    assert.match(lectura.sql, /"estado" = \$3 AND amistad\."enviada_por" = \$4 ORDER BY/);
    assert.deepEqual(escritos.map(({cambios}) => cambios), [{estado: 'aceptada', respuesta_vista: null}]);

    const yaRespondida = await request('/ana', 'PUT', {estado: 'bloqueada'});
    assert.equal(yaRespondida.status, 409);
    assert.equal((await yaRespondida.json()).error, 'Esa solicitud ya no está pendiente.');

    // pendiente no es una respuesta; los estados vienen del SSOT
    const antes = calls.length;
    const invalida = await request('/ana', 'PUT', {estado: 'pendiente'});
    assert.equal(invalida.status, 400);
    assert.equal((await invalida.json()).error, 'La respuesta debe ser una de estas: aceptada, rechazada, bloqueada.');
    assert.equal(calls.length, antes);
});

test('removing a friend or unblocking deletes the row; only the blocker unblocks', async t => {
    const {request, calls} = await start(t, (sql, values) => otro(sql) ??
        (sql.startsWith('DELETE') ? {rows: [], rowCount: values[0] === 'a-id' ? 1 : 0} : undefined));
    assert.equal((await request('/ana', 'DELETE')).status, 204);
    const borrado = calls.find(({sql}) => sql.startsWith('DELETE'));
    assert.match(borrado.sql, /AND \(amistad\."estado" = \$3 OR \(amistad\."estado" = \$4 AND amistad\."enviada_por" = \$5\)\)$/);
    assert.deepEqual(borrado.values, ['a-id', 'm-id', 'aceptada', 'bloqueada', 'a-id']);

    const {request: otraVez} = await start(t, sql => otro(sql, 'z-id'));
    assert.equal((await otraVez('/zoe', 'DELETE')).status, 404);
});

test('the friendship lists split requests, friends and blocked, and joins follow the SSOT fks', async t => {
    const fila = (usuario, estado, enviadaPorMi) => ({usuario, nombre: usuario, apellido: 'X', estado, enviadaPorMi, respuestaVista: null});
    const {request, calls} = await start(t, () => ({rows: [
        fila('ana', 'pendiente', false), fila('beto', 'pendiente', true), fila('caro', 'aceptada', true),
        fila('dani', 'bloqueada', false), fila('eli', 'bloqueada', true), fila('fede', 'rechazada', false),
    ], rowCount: 6}));
    const response = await request('');
    const persona = usuario => ({usuario, nombre: usuario, apellido: 'X'});
    assert.deepEqual(await response.json(), {
        solicitudes: [persona('ana')], amigos: [persona('caro')], bloqueados: [persona('dani')], largoBusqueda: 64,
    });
    const [{sql, values}] = calls;
    assert.deepEqual(values, ['m-id']);
    // cada mitad del par sigue su fk hacia alumnos, y el alumno llega a su usuario por (id, rol)
    assert.match(sql, /ON amistad\."alumno_b" = alumno\."id" WHERE amistad\."alumno_a" = \$1/);
    assert.match(sql, /ON amistad\."alumno_a" = alumno\."id" WHERE amistad\."alumno_b" = \$1/);
    assert.match(sql, /ON alumno\."id" = usuario\."id" AND alumno\."rol" = usuario\."rol"/);
});

test('notices list the answered requests once and are marked as seen', async t => {
    const escritos = [];
    const respondida = filaCompleta.amistades({alumno_a: 'a-id', alumno_b: 'm-id', enviada_por: 'm-id', estado: 'aceptada'});
    const {request, calls} = await start(t, (sql, values) => responderCambio(sql, values, {filas: {amistades: [respondida]}, escritos}) ??
        (sql.includes('UNION ALL') ? {rows: [
            {usuario: 'ana', nombre: 'Ana', apellido: 'Paz', estado: 'aceptada', enviadaPorMi: true, respuestaVista: null},
        ], rowCount: 1} : undefined));
    assert.deepEqual(await (await request('/avisos')).json(),
        {avisos: [{usuario: 'ana', nombre: 'Ana', apellido: 'Paz', estado: 'aceptada'}]});
    assert.match(calls[0].sql, /WHERE "enviadaPorMi" AND estado <> \$2 AND "respuestaVista" IS NULL/);
    assert.deepEqual(calls[0].values, ['m-id', 'pendiente']);

    assert.equal((await request('/avisos/vistos', 'POST', {usuarios: ['Ana']})).status, 204);
    const vistos = calls.find(({sql}) => sql.startsWith('SELECT to_jsonb(amistad)'));
    assert.deepEqual(vistos.values, ['m-id', 'pendiente', ['ana']]);
    assert.equal(escritos.length, 1);
    assert.deepEqual(Object.keys(escritos[0].cambios), ['respuesta_vista']);
    assert.ok(!Number.isNaN(Date.parse(escritos[0].cambios.respuesta_vista)));

    const antes = calls.length;
    assert.equal((await request('/avisos/vistos', 'POST', {usuarios: ['ana', 'ANA']})).status, 400);
    assert.equal(calls.length, antes);
});
