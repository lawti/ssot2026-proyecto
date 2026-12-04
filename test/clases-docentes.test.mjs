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
    const base = await startApi(t, async (sql, values) => {
        if (sql.includes('FROM "ssot"."clases"')) {
            assert.match(sql, /"docente" = \$1 AND "estado" = \$2/);
            assert.deepEqual(values, ['docente-1', 'aceptada']);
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

test('teacher requests list contains only pending classes owned by that teacher whose group already answered', async t => {
    const base = await startApi(t, async (sql, values) => {
        assert.match(sql, /"docente" = \$1 AND "estado" = \$2/);
        // con el grupo armado: ningún invitado sin responder
        assert.match(sql, /NOT EXISTS \(SELECT 1 FROM "ssot"\."participantes" AS invitado WHERE invitado\."clase" = "ssot"\."clases"\."id" AND invitado\."estado" = 'pendiente'\)/);
        assert.deepEqual(values, ['docente-1', 'pendiente']);
        return {rows: []};
    });
    const response = await fetch(`${base.base}/solicitudes`, {headers: base.headers});
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {clases: []});
});

test('accepting a class request decides the whole class, only once its group answered, without touching participants', async t => {
    const operations = [];
    const base = await startApi(t, async () => { throw new Error('Unexpected pool query'); }, async () => ({
        query: async (sql, values) => {
            operations.push({sql, values});
            if (sql === 'BEGIN' || sql === 'COMMIT') return {rows: [], rowCount: 0};
            if (sql.includes('UPDATE "ssot"."clases"')) return {rows: [], rowCount: 1};
            throw new Error(`Unexpected transaction query: ${sql}`);
        },
        release() {},
    }));
    const response = await fetch(`${base.base}/solicitudes/c1`, {
        method: 'PUT', headers: base.headers,
        body: JSON.stringify({decision: 'aceptar', motivo: null}),
    });
    assert.equal(response.status, 204);
    assert.deepEqual(operations.map(({sql}) => sql === 'BEGIN' || sql === 'COMMIT' ? sql : 'UPDATE clases'),
        ['BEGIN', 'UPDATE clases', 'COMMIT']);
    assert.match(operations[1].sql, /"estado" = \$1/);
    assert.match(operations[1].sql, /"motivo_cancelacion" = \$2/);
    assert.match(operations[1].sql, /"estado" = 'pendiente' AND NOT EXISTS \(SELECT 1 FROM "ssot"\."participantes" AS invitado/);
    assert.deepEqual(operations[1].values, ['aceptada', null, 'c1', 'docente-1']);
});

test('a class request cannot be decided while an invited friend has not answered', async t => {
    const operations = [];
    const base = await startApi(t, async () => { throw new Error('Unexpected pool query'); }, async () => ({
        query: async (sql, values) => {
            operations.push({sql, values});
            if (sql === 'BEGIN' || sql === 'ROLLBACK') return {rows: [], rowCount: 0};
            // el UPDATE no encuentra la clase: queda un invitado pendiente
            if (sql.includes('UPDATE "ssot"."clases"')) return {rows: [], rowCount: 0};
            throw new Error(`Unexpected transaction query: ${sql}`);
        },
        release() {},
    }));
    const response = await fetch(`${base.base}/solicitudes/c1`, {
        method: 'PUT', headers: base.headers,
        body: JSON.stringify({decision: 'aceptar', motivo: null}),
    });
    assert.equal(response.status, 409);
    assert.equal((await response.json()).error,
        'La solicitud ya no está pendiente, todavía espera la respuesta de los invitados o no pertenece a tu perfil.');
    assert.equal(operations.at(-1).sql, 'ROLLBACK');
});

test('rejecting a class request stores an optional reason in motivo_cancelacion', async t => {
    const operations = [];
    const base = await startApi(t, async () => { throw new Error('Unexpected pool query'); }, async () => ({
        query: async (sql, values) => {
            operations.push({sql, values});
            if (sql === 'BEGIN' || sql === 'COMMIT') return {rows: [], rowCount: 0};
            if (sql.includes('UPDATE "ssot"."clases"')) return {rows: [], rowCount: 1};
            throw new Error(`Unexpected transaction query: ${sql}`);
        },
        release() {},
    }));
    const response = await fetch(`${base.base}/solicitudes/c1`, {
        method: 'PUT', headers: base.headers,
        body: JSON.stringify({decision: 'rechazar', motivo: 'No tengo disponibilidad'}),
    });
    assert.equal(response.status, 204);
    assert.deepEqual(operations[1].values, ['rechazada', 'No tengo disponibilidad', 'c1', 'docente-1']);
    assert.equal(operations.length, 3);
    assert.equal(operations[2].sql, 'COMMIT');
});

test('rejecting a class request allows an empty optional reason', async t => {
    let updateValues;
    const base = await startApi(t, async () => { throw new Error('Unexpected pool query'); }, async () => ({
        query: async (sql, values) => {
            if (sql === 'BEGIN' || sql === 'COMMIT') return {rows: [], rowCount: 0};
            if (sql.includes('UPDATE "ssot"."clases"')) {
                updateValues = values;
                return {rows: [], rowCount: 1};
            }
            throw new Error(`Unexpected transaction query: ${sql}`);
        },
        release() {},
    }));
    const response = await fetch(`${base.base}/solicitudes/c1`, {
        method: 'PUT', headers: base.headers,
        body: JSON.stringify({decision: 'rechazar', motivo: '   '}),
    });
    assert.equal(response.status, 204);
    assert.deepEqual(updateValues, ['rechazada', null, 'c1', 'docente-1']);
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

test('participants are not accepted or rejected one by one', async t => {
    const base = await startApi(t, async () => { throw new Error('Unexpected pool query'); });
    const response = await fetch(`${base.base}/c1/participantes/a1`, {
        method: 'PUT', headers: base.headers, body: JSON.stringify({estado: 'rechazado'}),
    });
    assert.equal(response.status, 404);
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
