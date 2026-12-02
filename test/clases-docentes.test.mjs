import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import {createAuthentication} from '../dist/backend/auth.js';
import {registerDocenteClassesApi} from '../dist/backend/clases-docentes.js';

const user = {id: 'docente-1', usuario: 'docente', rol: 'docente', version_sesion: 'test-version'};
const secret = 'test-only-secret-with-at-least-32-bytes';

async function startApi(t, queryHandler, connect = async () => { throw new Error('Unexpected transaction'); }) {
    const query = async (sql, values) => {
        if (sql.includes('FROM "ssot"."usuarios"') && sql.includes('WHERE "id" = $1')) return {rows: [user]};
        return queryHandler(sql, values);
    };
    const pool = {query, connect};
    const auth = createAuthentication(pool, secret);
    const app = express();
    registerDocenteClassesApi(app, pool, auth);
    const server = await new Promise(resolve => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
    const base = `http://127.0.0.1:${server.address().port}/api/docentes/clases`;
    const {token} = await auth.issueToken(user);
    return {base, headers: {Authorization: `Bearer ${token}`, 'Content-Type': 'application/json'}};
}

test('teacher class listing joins active participants, recurring schedules, and cancellations', async t => {
    const base = await startApi(t, async sql => {
        if (sql.includes('FROM "ssot"."clases"')) {
            assert.match(sql, /"docente" = \$1/);
            assert.match(sql, /"estado" = 'aceptada'/);
            return {rows: [{id: 'c1', materia: 'Álgebra', presencial: false, ubicacion: 'https://meet.example/class', motivoCancelacion: null}]};
        }
        if (sql.includes('FROM "ssot"."participantes" AS participante')) {
            return {rows: [{clase: 'c1', alumno: 'a1', nombre: 'Ana', apellido: 'Pérez', estado: 'pendiente'}]};
        }
        if (sql.includes('FROM "ssot"."reglas_horarias"')) {
            return {rows: [{clase: 'c1', fechaInicio: '2026-03-02', horaInicio: '18:00:00', horaFin: '19:30:00', intervalo: 2, repeticiones: 3}]};
        }
        if (sql.includes('FROM "ssot"."cancelaciones"')) {
            return {rows: [{clase: 'c1', fechaInicio: '2026-03-02', horaInicio: '18:00:00', fecha: '2026-03-16', motivo: 'Feriado'}]};
        }
        throw new Error(`Unexpected query: ${sql}`);
    });
    const response = await fetch(base.base, {headers: base.headers});
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
        clases: [{
            id: 'c1', materia: 'Álgebra', presencial: false, ubicacion: 'https://meet.example/class',
            motivoCancelacion: null,
            participantes: [{alumno: 'a1', nombre: 'Ana', apellido: 'Pérez', estado: 'pendiente'}],
            horarios: [{
                fechaInicio: '2026-03-02', horaInicio: '18:00:00', horaFin: '19:30:00',
                intervalo: 2, repeticiones: 3, cancelaciones: [{fecha: '2026-03-16', motivo: 'Feriado'}],
            }],
        }],
    });
});

test('punctual cancellation rejects a date outside the selected interval and rolls back', async t => {
    const operations = [];
    const base = await startApi(t, async () => { throw new Error('Unexpected pool query'); }, async () => ({
        query: async (sql) => {
            operations.push(sql);
            if (sql === 'BEGIN' || sql === 'ROLLBACK') return {rows: [], rowCount: 0};
            if (sql.includes('FROM "ssot"."clases" AS clase JOIN')) {
                return {rows: [{fechaInicio: '2026-03-02', horaInicio: '18:00:00', intervalo: 2, repeticiones: 3}]};
            }
            throw new Error(`Unexpected transaction query: ${sql}`);
        },
        release() {},
    }));
    const response = await fetch(`${base.base}/c1/cancelaciones`, {
        method: 'POST', headers: base.headers,
        body: JSON.stringify({
            fecha_inicio: '2026-03-02', hora_inicio: '18:00:00',
            fecha: '2026-03-09', motivo: 'No se dicta',
        }),
    });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /no corresponde a una repetición/);
    assert.equal(operations[0], 'BEGIN');
    assert.equal(operations.length, 3);
    assert.match(operations[1], /FOR UPDATE OF clase, regla/);
    assert.equal(operations[2], 'ROLLBACK');
});

test('teacher can accept or reject a pending participant only on an accepted owned class', async t => {
    let updateSql;
    let updateValues;
    const base = await startApi(t, async (sql, values) => {
        updateSql = sql;
        updateValues = values;
        return {rowCount: 1};
    });
    const response = await fetch(`${base.base}/c1/participantes/a1`, {
        method: 'PUT', headers: base.headers, body: JSON.stringify({estado: 'rechazado'}),
    });
    assert.equal(response.status, 204);
    assert.match(updateSql, /FROM "ssot"\."clases" AS clase/);
    assert.match(updateSql, /"estado" = 'pendiente'/);
    assert.match(updateSql, /"docente" = \$4/);
    assert.match(updateSql, /"estado" = 'aceptada'/);
    assert.deepEqual(updateValues, ['rechazado', 'c1', 'a1', 'docente-1']);
});

test('full class cancellation persists the optional reason only for an accepted class owned by the teacher', async t => {
    let updateSql;
    let updateValues;
    const base = await startApi(t, async (sql, values) => {
        updateSql = sql;
        updateValues = values;
        return {rowCount: 1};
    });
    const response = await fetch(`${base.base}/c1/cancelar`, {
        method: 'PUT', headers: base.headers, body: JSON.stringify({motivo: 'Cambio de horario'}),
    });
    assert.equal(response.status, 204);
    assert.match(updateSql, /"motivo_cancelacion" = \$1/);
    assert.match(updateSql, /"docente" = \$3/);
    assert.match(updateSql, /"estado" = 'aceptada'/);
    assert.deepEqual(updateValues, ['Cambio de horario', 'c1', 'docente-1']);
});
