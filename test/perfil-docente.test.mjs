/* El perfil del docente (src/backend/perfil-docente.ts): datos personales, disponibilidad y
   materias, solo para docentes. La base es un mock: cada test responde las consultas que espera. */
import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import {Temporal} from '@js-temporal/polyfill';
import {createAuthentication} from '../dist/backend/auth.js';
import {registerPerfilDocenteApi} from '../dist/backend/perfil-docente.js';
import {slotsPorDia, slotsPorSemana, zonaHoraria} from '../dist/backend/value-types.js';

const secret = 'test-only-signing-key-with-at-least-32-bytes';
const user = {id: 'alumno-id', usuario: 'sofia', rol: 'alumno', version_sesion: 'version-1'};
const docente = {id: 'docente-id', usuario: 'pia', rol: 'docente', version_sesion: 'version-2'};
// "hoy" como lo calcula el servidor: en la zona de los usuarios, no en la de la máquina
const hoy = () => Temporal.Now.plainDateISO(zonaHoraria);
const proximaFechaDeDia = dia => {
    const diferencia = (dia - hoy().dayOfWeek + 7) % 7;
    return hoy().add({days: diferencia || 7}).toString();
};

function mascaraHorario(dia, bloque, cantidad = 1) {
    const mascara = new Array(slotsPorSemana).fill('0');
    for (let offset = 0; offset < cantidad; offset++) mascara[dia * slotsPorDia + bloque + offset] = '1';
    return mascara.join('');
}

async function start(t, query, connect, identity = user, publish = () => {}) {
    const app = express();
    const pool = {query, connect};
    const auth = createAuthentication(pool, secret);
    registerPerfilDocenteApi(app, pool, auth, publish);
    const server = await new Promise(resolve => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    t.after(() => new Promise(resolve => server.close(resolve)));
    const base = `http://127.0.0.1:${server.address().port}`;
    const token = (await auth.issueToken(identity)).token;
    return {
        request: (path, method = 'GET', body) => fetch(base + path, {method,
            headers: {'Content-Type': 'application/json', Authorization: `Bearer ${token}`},
            ...(body === undefined ? {} : {body: JSON.stringify(body)}),
        }),
    };
}

test('docentes can see their weekly availability with pending and accepted classes overlaid', async t => {
    const calls = [];
    const reglas = [
        {docente: docente.id, estado: 'pendiente', fechaInicio: proximaFechaDeDia(1), horaInicio: '09:00', horaFin: '10:00',
            intervalo: 2, repeticiones: 4, cancelaciones: []},
        {docente: docente.id, estado: 'aceptada', fechaInicio: proximaFechaDeDia(2), horaInicio: '18:30', horaFin: '20:00',
            intervalo: 1, repeticiones: null, cancelaciones: []},
    ];
    const disponibilidad = mascaraHorario(0, 16, 8);
    const {request} = await start(t, async (sql, values) => {
        calls.push({sql, values});
        if (sql.startsWith('SELECT "id", "usuario", "rol", "version_sesion"')) {
            return {rows: [docente], rowCount: 1};
        }
        if (sql.includes('AS disponibilidad') && sql.includes('FROM "ssot"."docentes"')) {
            return {rows: [{disponibilidad}], rowCount: 1};
        }
        if (sql.includes('AS "fechaInicio"')) return {rows: reglas, rowCount: reglas.length};
        throw new Error(`Consulta inesperada en la prueba: ${sql}`);
    }, undefined, docente);

    const response = await request('/api/docentes/horarios');
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
        disponibilidad,
        disponibilidadPendiente: mascaraHorario(0, 18, 2),
        disponibilidadConfirmada: mascaraHorario(1, 37, 3),
    });
    assert.deepEqual(calls.at(-2).values, [docente.id]);
    assert.deepEqual(calls.at(-1).values, [docente.id]);
    assert.match(calls.at(-1).sql, /estado" IN \('pendiente', 'aceptada'\)/);
});

test('weekly masks omit exhausted or canceled series and retain future recurring occurrences', async t => {
    const fechaAgotada = hoy().subtract({weeks: 4}).toString();
    const fechaRecurrente = hoy().subtract({weeks: 6}).toString();
    const fechaCancelada = proximaFechaDeDia(3);
    const reglas = [
        {docente: docente.id, estado: 'pendiente', fechaInicio: fechaAgotada, horaInicio: '09:00', horaFin: '10:00',
            intervalo: 2, repeticiones: 2, cancelaciones: []},
        {docente: docente.id, estado: 'aceptada', fechaInicio: fechaCancelada, horaInicio: '10:00', horaFin: '11:00',
            intervalo: 1, repeticiones: 1, cancelaciones: [fechaCancelada]},
        {docente: docente.id, estado: 'pendiente', fechaInicio: fechaRecurrente, horaInicio: '11:00', horaFin: '12:00',
            intervalo: 2, repeticiones: null, cancelaciones: [hoy().toString()]},
    ];
    const {request} = await start(t, async sql => {
        if (sql.startsWith('SELECT "id", "usuario", "rol", "version_sesion"')) {
            return {rows: [docente], rowCount: 1};
        }
        if (sql.includes('AS disponibilidad') && sql.includes('FROM "ssot"."docentes"')) {
            return {rows: [{disponibilidad: null}], rowCount: 1};
        }
        if (sql.includes('AS "fechaInicio"')) return {rows: reglas, rowCount: reglas.length};
        throw new Error(`Consulta inesperada en la prueba: ${sql}`);
    }, undefined, docente);

    const response = await request('/api/docentes/horarios');
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
        disponibilidad: null,
        disponibilidadPendiente: mascaraHorario(Temporal.PlainDate.from(fechaRecurrente).dayOfWeek - 1, 22, 2),
        disponibilidadConfirmada: '0'.repeat(slotsPorSemana),
    });
});

test('alumnos cannot read a teacher private schedule', async t => {
    const calls = [];
    const {request} = await start(t, async sql => {
        calls.push(sql);
        return {rows: [user], rowCount: 1};
    });
    const response = await request('/api/docentes/horarios');
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), {error: 'No tenés permiso para realizar esta operación.'});
    assert.equal(calls.length, 1);
    const update = await request('/api/docentes/horarios', 'PUT', {disponibilidad: '0'.repeat(slotsPorSemana)});
    assert.equal(update.status, 403);
    assert.deepEqual(await update.json(), {error: 'No tenés permiso para realizar esta operación.'});
    assert.equal(calls.length, 2);
    for (const [method, body] of [
        ['GET', undefined],
        ['PUT', {nombre: 'Sofía', apellido: 'Pérez', email: null, telefono: null,
            fecha_nacimiento: null, descripcion: null, direccion: null}],
    ]) {
        const profile = await request('/api/docentes/perfil', method, body);
        assert.equal(profile.status, 403);
        assert.deepEqual(await profile.json(), {error: 'No tenés permiso para realizar esta operación.'});
        assert.equal(calls.length, method === 'GET' ? 3 : 4);
    }
    const materias = await request('/api/docentes/materias');
    assert.equal(materias.status, 403);
    assert.deepEqual(await materias.json(), {error: 'No tenés permiso para realizar esta operación.'});
    assert.equal(calls.length, 5);
    const eliminar = await request('/api/docentes/materias', 'DELETE', {materias: ['Álgebra']});
    assert.equal(eliminar.status, 403);
    assert.deepEqual(await eliminar.json(), {error: 'No tenés permiso para realizar esta operación.'});
    assert.equal(calls.length, 6);
    const agregar = await request('/api/docentes/materias', 'POST', {materias: ['Física']});
    assert.equal(agregar.status, 403);
    assert.deepEqual(await agregar.json(), {error: 'No tenés permiso para realizar esta operación.'});
    assert.equal(calls.length, 7);
    const disponibles = await request('/api/docentes/materias/disponibles');
    assert.equal(disponibles.status, 403);
    assert.deepEqual(await disponibles.json(), {error: 'No tenés permiso para realizar esta operación.'});
    assert.equal(calls.length, 8);
});

test('docentes can read their registered subjects in alphabetical order', async t => {
    const calls = [];
    const {request} = await start(t, async (sql, values) => {
        calls.push({sql, values});
        if (sql.startsWith('SELECT "id", "usuario", "rol", "version_sesion"')) {
            return {rows: [docente], rowCount: 1};
        }
        if (sql.includes('FROM "ssot"."dictados" AS dictado')) {
            return {rows: [{materia: 'Álgebra'}, {materia: 'Física'}], rowCount: 2};
        }
        throw new Error(`Consulta inesperada en la prueba: ${sql}`);
    }, undefined, docente);

    const response = await request('/api/docentes/materias');
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {materias: ['Álgebra', 'Física']});
    assert.deepEqual(calls.at(-1).values, [docente.id]);
    assert.match(calls.at(-1).sql, /ORDER BY dictado\."materia"/);
});

test('docente materia search lists all catalog matches except subjects already taught', async t => {
    const calls = [];
    const {request} = await start(t, async (sql, values) => {
        calls.push({sql, values});
        if (sql.startsWith('SELECT "id", "usuario", "rol", "version_sesion"')) {
            return {rows: [docente], rowCount: 1};
        }
        if (sql.includes('FROM "ssot"."materias" AS catalogo')) {
            return {rows: [{materia: 'Química'}, {materia: 'Química orgánica'}], rowCount: 2};
        }
        throw new Error(`Consulta inesperada en la prueba: ${sql}`);
    }, undefined, docente);

    const response = await request('/api/docentes/materias/disponibles?q=quim');
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
        materias: ['Química', 'Química orgánica'], completo: true, maximo: 30,
    });
    assert.deepEqual(calls.at(-1).values, [docente.id, 'quim']);
    assert.match(calls.at(-1).sql, /NOT EXISTS \(SELECT 1 FROM "ssot"\."dictados"/);
    assert.match(calls.at(-1).sql, /ORDER BY catalogo\."materia"/);
});

test('docentes can delete only their selected subject offerings atomically', async t => {
    const statements = [];
    const published = [];
    let rowsToDelete = [{materia: 'Álgebra'}];
    let foreignKeyViolation = false;
    let connections = 0;
    const {request} = await start(t, async sql => {
        if (sql.startsWith('SELECT "id", "usuario", "rol", "version_sesion"')) {
            return {rows: [docente], rowCount: 1};
        }
        throw new Error(`Consulta inesperada en la prueba: ${sql}`);
    }, async () => {
        connections++;
        return {
            async query(sql, values) {
                statements.push({sql, values});
                if (sql.startsWith('DELETE FROM "ssot"."dictados"')) {
                    if (foreignKeyViolation) throw Object.assign(new Error('foreign key violation'), {code: '23503'});
                    return {rows: rowsToDelete, rowCount: rowsToDelete.length};
                }
                return {rows: [], rowCount: 1};
            },
            release() {},
        };
    }, docente, name => published.push(name));

    const response = await request('/api/docentes/materias', 'DELETE', {materias: ['Álgebra']});
    assert.equal(response.status, 204);
    assert.deepEqual(statements.map(({sql}) => sql.split(' ')[0]), ['BEGIN', 'DELETE', 'COMMIT']);
    assert.deepEqual(statements[1].values, [docente.id, ['Álgebra']]);
    assert.deepEqual(published, ['dictados']);
    assert.equal(connections, 1);

    rowsToDelete = [];
    const stale = await request('/api/docentes/materias', 'DELETE', {materias: ['Física']});
    assert.equal(stale.status, 409);
    assert.deepEqual(statements.slice(-3).map(({sql}) => sql.split(' ')[0]), ['BEGIN', 'DELETE', 'ROLLBACK']);
    assert.deepEqual(published, ['dictados']);
    rowsToDelete = [{materia: 'Física'}];
    foreignKeyViolation = true;
    const referenced = await request('/api/docentes/materias', 'DELETE', {materias: ['Física']});
    assert.equal(referenced.status, 409);
    assert.deepEqual(await referenced.json(), {
        error: 'No se pueden eliminar las materias seleccionadas porque hay clases registradas que las utilizan.',
    });
    assert.deepEqual(statements.slice(-3).map(({sql}) => sql.split(' ')[0]), ['BEGIN', 'DELETE', 'ROLLBACK']);
    assert.deepEqual(published, ['dictados']);
    const empty = await request('/api/docentes/materias', 'DELETE', {materias: []});
    assert.equal(empty.status, 400);
    assert.equal(connections, 3);
});

test('docentes can add only new catalog subjects within the offer limit', async t => {
    const statements = [];
    const published = [];
    let actuales = ['Álgebra'];
    let fallaFk = false;
    const {request} = await start(t, async sql => {
        if (sql.startsWith('SELECT "id", "usuario", "rol", "version_sesion"')) {
            return {rows: [docente], rowCount: 1};
        }
        throw new Error(`Consulta inesperada en la prueba: ${sql}`);
    }, async () => ({
        async query(sql, values) {
            statements.push({sql, values});
            if (sql.includes('FOR UPDATE')) return {rows: [{id: docente.id}], rowCount: 1};
            if (sql.startsWith('SELECT "materia" AS materia FROM "ssot"."dictados"')) {
                return {rows: actuales.map(materia => ({materia})), rowCount: actuales.length};
            }
            if (sql.startsWith('INSERT INTO "ssot"."dictados"')) {
                if (fallaFk) throw Object.assign(new Error('foreign key violation'), {code: '23503'});
                actuales.push(values[1]);
                return {rows: [], rowCount: 1};
            }
            return {rows: [], rowCount: 1};
        },
        release() {},
    }), docente, name => published.push(name));

    const response = await request('/api/docentes/materias', 'POST', {materias: ['Física']});
    assert.equal(response.status, 204);
    assert.deepEqual(statements[3].values, [docente.id, 'Física']);
    assert.deepEqual(actuales, ['Álgebra', 'Física']);
    assert.deepEqual(published, ['dictados']);

    const duplicate = await request('/api/docentes/materias', 'POST', {materias: ['Álgebra']});
    assert.equal(duplicate.status, 409);
    assert.deepEqual(statements.slice(-4).map(({sql}) => sql.split(' ')[0]), ['BEGIN', 'SELECT', 'SELECT', 'ROLLBACK']);

    fallaFk = true;
    const missing = await request('/api/docentes/materias', 'POST', {materias: ['Química']});
    assert.equal(missing.status, 400);
    assert.deepEqual(await missing.json(), {error: 'Alguna de las materias seleccionadas no existe.'});
    assert.deepEqual(published, ['dictados']);

    fallaFk = false;
    actuales = Array.from({length: 30}, (_, index) => `Materia ${index}`);
    const limite = await request('/api/docentes/materias', 'POST', {materias: ['Extra']});
    assert.equal(limite.status, 400);
    assert.deepEqual(actuales, Array.from({length: 30}, (_, index) => `Materia ${index}`));
});

test('docentes can read and atomically update their own personal data', async t => {
    const calls = [];
    const statements = [];
    const published = [];
    let connections = 0;
    const perfil = {
        nombre: 'Ada', apellido: 'Lovelace', email: null, telefono: null,
        fecha_nacimiento: null, descripcion: null, direccion: null,
    };
    const {request} = await start(t, async (sql, values) => {
        calls.push({sql, values});
        if (sql.startsWith('SELECT "id", "usuario", "rol", "version_sesion"')) {
            return {rows: [docente], rowCount: 1};
        }
        if (sql.includes('AS fecha_nacimiento')) return {rows: [perfil], rowCount: 1};
        throw new Error(`Consulta inesperada en la prueba: ${sql}`);
    }, async () => {
        connections++;
        return {
            async query(sql, values) {
                statements.push({sql, values});
                if (sql.includes('FOR UPDATE OF usuario, docente')) {
                    return {rows: [{id: docente.id}], rowCount: 1};
                }
                return {rows: [], rowCount: 1};
            },
            release() {},
        };
    }, docente, name => published.push(name));

    const response = await request('/api/docentes/perfil');
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), perfil);
    assert.deepEqual(calls.at(-1).values, [docente.id]);

    const cambios = {
        nombre: 'Ada', apellido: 'Lovelace', email: 'ada@example.test', telefono: '+54 11 1234',
        fecha_nacimiento: '1815-12-10', descripcion: 'Descripción actualizada', direccion: 'Calle 123',
    };
    const update = await request('/api/docentes/perfil', 'PUT', cambios);
    assert.equal(update.status, 204);
    assert.deepEqual(statements.map(({sql}) => sql.split(' ')[0]), ['BEGIN', 'SELECT', 'UPDATE', 'UPDATE', 'COMMIT']);
    assert.deepEqual(statements[2].values, [
        cambios.nombre, cambios.apellido, cambios.email, cambios.telefono, cambios.fecha_nacimiento, docente.id,
    ]);
    assert.deepEqual(statements[3].values, [cambios.descripcion, cambios.direccion, docente.id]);
    assert.deepEqual(published, ['docentes', 'usuarios']);
    assert.equal(connections, 1);

    const invalid = await request('/api/docentes/perfil', 'PUT', {...cambios, fecha_nacimiento: 'fecha inválida'});
    assert.equal(invalid.status, 400);
    assert.equal(connections, 1);
});

test('docentes can update only their own valid availability', async t => {
    const calls = [];
    const published = [];
    const disponibilidad = mascaraHorario(2, 20, 3);
    const {request} = await start(t, async (sql, values) => {
        calls.push({sql, values});
        if (sql.startsWith('SELECT "id", "usuario", "rol", "version_sesion"')) {
            return {rows: [docente], rowCount: 1};
        }
        if (sql.startsWith('UPDATE "ssot"."docentes"')) return {rows: [], rowCount: 1};
        throw new Error(`Consulta inesperada en la prueba: ${sql}`);
    }, undefined, docente, name => published.push(name));

    const response = await request('/api/docentes/horarios', 'PUT', {disponibilidad});
    assert.equal(response.status, 204);
    assert.deepEqual(calls.at(-1), {
        sql: 'UPDATE "ssot"."docentes" SET "disponibilidad" = $1 WHERE "id" = $2',
        values: [disponibilidad, docente.id],
    });
    assert.deepEqual(published, ['docentes']);

    const cantidadConsultas = calls.length;
    const invalid = await request('/api/docentes/horarios', 'PUT', {disponibilidad: 'x'.repeat(slotsPorSemana)});
    assert.equal(invalid.status, 400);
    assert.deepEqual(await invalid.json(), {error: 'La máscara de disponibilidad es inválida.'});
    assert.equal(calls.length, cantidadConsultas + 1);
    assert.ok(calls.at(-1).sql.startsWith('SELECT "id", "usuario", "rol", "version_sesion"'));
});
