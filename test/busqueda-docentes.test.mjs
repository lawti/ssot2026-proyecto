/* Búsqueda de docentes y reserva de clases (src/backend/busqueda-docentes.ts): solo para alumnos.
   La base es un mock: cada test responde las consultas que espera y falla con las demás. */
import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import {Temporal} from '@js-temporal/polyfill';
import {createAuthentication} from '../dist/backend/auth.js';
import {registerDocenteSearchApi} from '../dist/backend/busqueda-docentes.js';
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

async function start(t, query, connect, identity = user, publish = () => {}) {
    const app = express();
    const pool = {query, connect};
    const auth = createAuthentication(pool, secret);
    registerDocenteSearchApi(app, pool, auth, publish);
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
    const solicitudes = await request('/api/docentes/solicitudes');
    assert.equal(solicitudes.status, 403);
    assert.deepEqual(await solicitudes.json(), {error: 'No tenés permiso para realizar esta operación.'});
    assert.equal(calls.length, 9);
    const retirar = await request('/api/docentes/solicitudes', 'DELETE', {ids: ['solicitud-1']});
    assert.equal(retirar.status, 403);
    assert.deepEqual(await retirar.json(), {error: 'No tenés permiso para realizar esta operación.'});
    assert.equal(calls.length, 10);
    const disponiblesSolicitudes = await request('/api/docentes/solicitudes/disponibles');
    assert.equal(disponiblesSolicitudes.status, 403);
    assert.deepEqual(await disponiblesSolicitudes.json(), {error: 'No tenés permiso para realizar esta operación.'});
    assert.equal(calls.length, 11);
    const crearSolicitud = await request('/api/docentes/solicitudes', 'POST', {
        solicitudes: [], nuevaMateria: 'Astronomía',
    });
    assert.equal(crearSolicitud.status, 403);
    assert.deepEqual(await crearSolicitud.json(), {error: 'No tenés permiso para realizar esta operación.'});
    assert.equal(calls.length, 12);
    const decisiones = await request('/api/docentes/solicitudes/decisiones', 'POST', {
        aceptar: ['solicitud-1'], rechazar: [],
    });
    assert.equal(decisiones.status, 403);
    assert.deepEqual(await decisiones.json(), {error: 'No tenés permiso para realizar esta operación.'});
    assert.equal(calls.length, 13);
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

test('docentes can read their open requests and approved requests not yet added to their subjects', async t => {
    const calls = [];
    const {request} = await start(t, async (sql, values) => {
        calls.push({sql, values});
        if (sql.startsWith('SELECT "id", "usuario", "rol", "version_sesion"')) {
            return {rows: [docente], rowCount: 1};
        }
        if (sql.includes('FROM "ssot"."solicitantes" AS solicitante JOIN "ssot"."solicitudes" AS solicitud')) {
            return {
                rows: [
                    {id: 'solicitud-1', materia: 'Astronomía', aprobada: true},
                    {id: 'solicitud-2', materia: 'Biología', aprobada: false},
                ],
                rowCount: 2,
            };
        }
        throw new Error(`Consulta inesperada en la prueba: ${sql}`);
    }, undefined, docente);

    const response = await request('/api/docentes/solicitudes');
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
        solicitudes: [
            {id: 'solicitud-1', materia: 'Astronomía', aprobada: true},
            {id: 'solicitud-2', materia: 'Biología', aprobada: false},
        ],
    });
    assert.deepEqual(calls.at(-1).values, [docente.id]);
    assert.match(calls.at(-1).sql, /solicitante\."estado" = 'activo'/);
    assert.match(calls.at(-1).sql, /solicitud\."estado" IN \('abierta', 'aceptada'\)/);
    assert.match(calls.at(-1).sql, /NOT EXISTS \(SELECT 1 FROM "ssot"\."dictados"/);
    assert.match(calls.at(-1).sql, /ORDER BY aprobada DESC, solicitud\."materia"/);
});

test('docentes can search active requests excluding ones they already joined', async t => {
    const calls = [];
    const {request} = await start(t, async (sql, values) => {
        calls.push({sql, values});
        if (sql.startsWith('SELECT "id", "usuario", "rol", "version_sesion"')) {
            return {rows: [docente], rowCount: 1};
        }
        if (sql.includes('NOT EXISTS (SELECT 1 FROM "ssot"."solicitantes" AS solicitante')) {
            return {
                rows: [{id: 'solicitud-1', materia: 'Astronomía'}],
                rowCount: 1,
            };
        }
        throw new Error(`Consulta inesperada en la prueba: ${sql}`);
    }, undefined, docente);

    const response = await request('/api/docentes/solicitudes/disponibles?q=astro');
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
        solicitudes: [{id: 'solicitud-1', materia: 'Astronomía'}],
    });
    assert.deepEqual(calls.at(-1).values, [docente.id, 'astro']);
    assert.match(calls.at(-1).sql, /solicitud\."estado" = 'abierta'/);
    assert.match(calls.at(-1).sql, /strpos\(translate\(lower\(solicitud\."materia"\)/);
    assert.match(calls.at(-1).sql, /NOT EXISTS \(SELECT 1 FROM "ssot"\."solicitantes"/);
});

test('docentes can join active subject requests and create a new one transactionally', async t => {
    const statements = [];
    const published = [];
    let duplicateActiveRequest = false;
    const {request} = await start(t, async sql => {
        if (sql.startsWith('SELECT "id", "usuario", "rol", "version_sesion"')) {
            return {rows: [docente], rowCount: 1};
        }
        throw new Error(`Consulta inesperada en la prueba: ${sql}`);
    }, async () => ({
        async query(sql, values) {
            statements.push({sql, values});
            if (sql.includes('FROM "ssot"."materias" AS catalogo')) return {rows: [], rowCount: 0};
            if (sql.startsWith('SELECT solicitud."id" FROM "ssot"."solicitudes" AS solicitud')) {
                const rows = duplicateActiveRequest ? [{id: 'solicitud-existente'}] : [];
                return {rows, rowCount: rows.length};
            }
            if (sql.startsWith('SELECT solicitud."id" AS id, solicitud."materia" AS materia')) {
                return {rows: [{id: 'solicitud-existente', materia: 'Astronomía'}], rowCount: 1};
            }
            if (sql.startsWith('SELECT "solicitud" AS solicitud, "estado" AS estado')) {
                return {rows: [{solicitud: 'solicitud-existente', estado: 'retirado'}], rowCount: 1};
            }
            if (sql.startsWith('INSERT INTO "ssot"."solicitudes"')) return {rows: [], rowCount: 1};
            if (sql.startsWith('INSERT INTO "ssot"."solicitantes"')) return {rows: [], rowCount: 1};
            if (sql.startsWith('UPDATE "ssot"."solicitantes"')) return {rows: [], rowCount: 1};
            return {rows: [], rowCount: 1};
        },
        release() {},
    }), docente, name => published.push(name));

    const response = await request('/api/docentes/solicitudes', 'POST', {
        solicitudes: ['solicitud-existente'],
        nuevaMateria: 'Biología marina',
    });
    assert.equal(response.status, 201);
    const resultado = await response.json();
    assert.deepEqual(resultado.solicitudes[0], {id: 'solicitud-existente', materia: 'Astronomía', aprobada: false});
    assert.match(resultado.solicitudes[1].id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
    assert.equal(resultado.solicitudes[1].materia, 'Biología marina');
    assert.equal(resultado.solicitudes[1].aprobada, false);
    assert.match(statements.find(({sql}) => sql.startsWith('UPDATE "ssot"."solicitantes"')).sql, /SET "estado" = 'activo'/);
    assert.equal(statements.filter(({sql}) => sql.startsWith('INSERT INTO "ssot"."solicitudes"')).length, 1);
    assert.equal(statements.filter(({sql}) => sql.startsWith('INSERT INTO "ssot"."solicitantes"')).length, 1);
    assert.equal(statements.at(-1).sql, 'COMMIT');
    assert.deepEqual(published, ['solicitantes', 'solicitudes']);

    duplicateActiveRequest = true;
    const duplicada = await request('/api/docentes/solicitudes', 'POST', {
        solicitudes: [],
        nuevaMateria: 'Astronomia',
    });
    assert.equal(duplicada.status, 409);
    assert.deepEqual(await duplicada.json(), {
        error: 'Ya hay una solicitud activa para esa materia. Seleccionala de la lista.',
    });
    assert.deepEqual(statements.slice(-5).map(({sql}) => sql.split(' ')[0]), [
        'BEGIN', 'SELECT', 'SELECT', 'SELECT', 'ROLLBACK',
    ]);
    assert.deepEqual(published, ['solicitantes', 'solicitudes']);
});

test('docentes can retire only their selected active requests without deleting history', async t => {
    const statements = [];
    const published = [];
    let selected = [{id: 'solicitud-1'}, {id: 'solicitud-2'}];
    let updatedSolicitantes = 2;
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
                if (sql.startsWith('SELECT solicitud."id" AS id')) {
                    return {rows: selected, rowCount: selected.length};
                }
                if (sql.startsWith('UPDATE "ssot"."solicitantes"')) {
                    return {rows: [], rowCount: updatedSolicitantes};
                }
                if (sql.startsWith('UPDATE "ssot"."solicitudes"')) {
                    return {rows: [], rowCount: 1};
                }
                return {rows: [], rowCount: 1};
            },
            release() {},
        };
    }, docente, name => published.push(name));

    const response = await request('/api/docentes/solicitudes', 'DELETE', {ids: ['solicitud-1', 'solicitud-2']});
    assert.equal(response.status, 204);
    assert.deepEqual(statements.map(({sql}) => sql.split(' ')[0]), ['BEGIN', 'SELECT', 'UPDATE', 'UPDATE', 'COMMIT']);
    assert.deepEqual(statements[2].values, [docente.id, ['solicitud-1', 'solicitud-2']]);
    assert.match(statements[2].sql, /SET "estado" = 'retirado'/);
    assert.match(statements[3].sql, /NOT EXISTS/);
    assert.match(statements[3].sql, /SET "estado" = 'retirada', "fecha_cierre" = now\(\)/);
    assert.deepEqual(published, ['solicitantes', 'solicitudes']);
    assert.equal(connections, 1);

    selected = [];
    const stale = await request('/api/docentes/solicitudes', 'DELETE', {ids: ['solicitud-1']});
    assert.equal(stale.status, 409);
    assert.deepEqual(statements.slice(-3).map(({sql}) => sql.split(' ')[0]), ['BEGIN', 'SELECT', 'ROLLBACK']);
    assert.deepEqual(published, ['solicitantes', 'solicitudes']);

    updatedSolicitantes = 0;
    selected = [{id: 'solicitud-3'}];
    const concurrent = await request('/api/docentes/solicitudes', 'DELETE', {ids: ['solicitud-3']});
    assert.equal(concurrent.status, 409);
    assert.deepEqual(statements.slice(-4).map(({sql}) => sql.split(' ')[0]), ['BEGIN', 'SELECT', 'UPDATE', 'ROLLBACK']);
    assert.deepEqual(published, ['solicitantes', 'solicitudes']);
    const empty = await request('/api/docentes/solicitudes', 'DELETE', {ids: []});
    assert.equal(empty.status, 400);
    assert.equal(connections, 3);
});

test('docentes can confirm approved request decisions transactionally', async t => {
    const statements = [];
    const published = [];
    let cantidadMaterias = 1;
    let solicitudesAprobadas = [
        {id: 'solicitud-aceptar', materia: 'Álgebra'},
        {id: 'solicitud-rechazar', materia: 'Biología'},
    ];
    const {request} = await start(t, async sql => {
        if (sql.startsWith('SELECT "id", "usuario", "rol", "version_sesion"')) {
            return {rows: [docente], rowCount: 1};
        }
        throw new Error(`Consulta inesperada en la prueba: ${sql}`);
    }, async () => ({
        async query(sql, values) {
            statements.push({sql, values});
            if (sql.includes('FROM "ssot"."docentes"')) return {rows: [{id: docente.id}], rowCount: 1};
            if (sql.includes('FROM "ssot"."solicitantes" AS solicitante JOIN "ssot"."solicitudes" AS solicitud')) {
                return {rows: solicitudesAprobadas, rowCount: solicitudesAprobadas.length};
            }
            if (sql.startsWith('SELECT count(*)::int AS cantidad')) {
                return {rows: [{cantidad: cantidadMaterias}], rowCount: 1};
            }
            if (sql.startsWith('UPDATE "ssot"."solicitantes"')) return {rows: [], rowCount: 1};
            return {rows: [], rowCount: 1};
        },
        release() {},
    }), docente, name => published.push(name));

    const response = await request('/api/docentes/solicitudes/decisiones', 'POST', {
        aceptar: ['solicitud-aceptar'],
        rechazar: ['solicitud-rechazar'],
    });
    assert.equal(response.status, 204);
    assert.deepEqual(statements.map(({sql}) => sql.split(' ')[0]), [
        'BEGIN', 'SELECT', 'SELECT', 'SELECT', 'INSERT', 'UPDATE', 'COMMIT',
    ]);
    assert.match(statements[4].sql, /^INSERT INTO "ssot"\."dictados"/);
    assert.deepEqual(statements[4].values, [docente.id, 'Álgebra']);
    assert.match(statements[5].sql, /SET "estado" = 'retirado'/);
    assert.deepEqual(statements[5].values, [docente.id, ['solicitud-rechazar']]);
    assert.deepEqual(published, ['dictados', 'solicitantes']);

    cantidadMaterias = 30;
    solicitudesAprobadas = [{id: 'solicitud-aceptar', materia: 'Álgebra'}];
    const limite = await request('/api/docentes/solicitudes/decisiones', 'POST', {
        aceptar: ['solicitud-aceptar'], rechazar: [],
    });
    assert.equal(limite.status, 409);
    assert.deepEqual(await limite.json(), {error: 'No podés ofrecer más de 30 materias.'});
    assert.equal(statements.at(-1).sql, 'ROLLBACK');
    assert.deepEqual(published, ['dictados', 'solicitantes']);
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

function mascaraHorario(dia, bloque, cantidad = 1) {
    const mascara = new Array(slotsPorSemana).fill('0');
    for (let offset = 0; offset < cantidad; offset++) mascara[dia * slotsPorDia + bloque + offset] = '1';
    return mascara.join('');
}

async function buscarPorHorarioMockeado(t, {fechaInicio, disponibilidad, intervaloSemanas, repeticiones, reglas = [], duracion = 30}) {
    const calls = [];
    const {request} = await start(t, async (sql, values) => {
        calls.push({sql, values});
        if (sql.startsWith('SELECT "id", "usuario", "rol", "version_sesion"')) {
            return {rows: [{...user, rol: 'alumno'}], rowCount: 1};
        }
        if (sql.includes('WITH candidatos AS')) {
            return {rows: [{
                idDocente: 'docente-1', usuario: 'ffg', nombre: 'Ada', apellido: 'Lovelace',
                descripcion: null, materias: ['Álgebra'],
                disponibilidadCoincidente: disponibilidad, duracionDisponibleMinutos: duracion,
            }], rowCount: 1};
        }
        if (sql.includes('AS "fechaInicio"')) return {rows: reglas, rowCount: reglas.length};
        throw new Error(`Consulta inesperada en la prueba: ${sql}`);
    });
    const query = new URLSearchParams({
        fechaInicio,
        disponibilidad,
        duracion: String(duracion),
        intervaloSemanas: String(intervaloSemanas),
        repeticiones: String(repeticiones),
    });
    const response = await request(`/api/alumnos/docentes/horarios?${query}`);
    return {response, calls};
}

test('alumnos can search docentes by name or username and search text stays a SQL parameter', async t => {
    const calls = [];
    const {request} = await start(t, async (sql, values) => {
        calls.push({sql, values});
        if (sql.startsWith('SELECT "id", "usuario", "rol", "version_sesion"')) {
            return {rows: [{...user, rol: 'alumno'}], rowCount: 1};
        }
        return {rows: [{
            usuario: 'ffg', nombre: 'Ada', apellido: 'Lovelace', descripcion: null, materias: ['Álgebra'],
        }], rowCount: 1};
    });
    const searches = [`x'); DROP TABLE "ssot"."usuarios"; --`, 'ffg'];
    for (const search of searches) {
        const response = await request(`/api/alumnos/docentes?q=${encodeURIComponent(search)}`);
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), {
            docentes: [{usuario: 'ffg', nombre: 'Ada', apellido: 'Lovelace', descripcion: null, materias: ['Álgebra']}],
        });
    }
    const suggestions = await request('/api/alumnos/docentes?q=ffg&limit=3');
    assert.equal(suggestions.status, 200);
    assert.deepEqual(await suggestions.json(), {
        docentes: [{usuario: 'ffg', nombre: 'Ada', apellido: 'Lovelace', descripcion: null, materias: ['Álgebra']}],
    });

    const queries = calls.filter(({sql}) => sql.includes('concat_ws('));
    assert.equal(queries.length, searches.length + 1);
    for (const [index, query] of queries.slice(0, searches.length).entries()) {
        assert.ok(query.sql.includes('$1'));
        assert.ok(query.sql.includes('OR strpos('));
        assert.ok(query.sql.includes('usuario."usuario"'));
        assert.ok(!query.sql.includes(searches[index]));
        assert.deepEqual(query.values, [searches[index]]);
    }
    assert.match(queries.at(-1).sql, /LIMIT \$2$/);
    assert.deepEqual(queries.at(-1).values, ['ffg', 3]);
    assert.match(queries[0].sql, /ARRAY\(SELECT dictado\."materia" FROM "ssot"\."dictados" AS dictado WHERE dictado\."docente" = docente\."id" ORDER BY dictado\."materia"\) AS materias/);

    const invalidLimit = await request('/api/alumnos/docentes?q=ffg&limit=4');
    assert.equal(invalidLimit.status, 400);
    assert.deepEqual(await invalidLimit.json(), {error: 'Límite de sugerencias inválido.'});
    assert.equal(calls.filter(({sql}) => sql.includes('concat_ws(')).length, searches.length + 1);
});

test('non-alumnos cannot search docentes before the search query runs', async t => {
    const calls = [];
    const {request} = await start(t, async (sql, values) => {
        calls.push({sql, values});
        return {rows: [{...user, rol: 'docente'}], rowCount: 1};
    });
    for (const path of [
        '/api/alumnos/docentes?q=Ada',
        '/api/alumnos/docentes/horarios/configuracion',
        `/api/alumnos/docentes/horarios?disponibilidad=${'1'.repeat(336)}&duracion=30`,
        '/api/alumnos/docentes/ffg/reserva',
        '/api/alumnos/reservas',
    ]) {
        const response = await request(path);
        assert.equal(response.status, 403);
        assert.deepEqual(await response.json(), {error: 'No tenés permiso para realizar esta operación.'});
        assert.equal(calls.length, 1);
        assert.ok(calls[0].sql.startsWith('SELECT "id", "usuario", "rol", "version_sesion"'));
        calls.length = 0;
    }
});

test('alumnos can retrieve the selected teacher address', async t => {
    const calls = [];
    const {request} = await start(t, async (sql, values) => {
        calls.push({sql, values});
        if (sql.startsWith('SELECT "id", "usuario", "rol", "version_sesion"')) {
            return {rows: [{...user, rol: 'alumno'}], rowCount: 1};
        }
        return {rows: [{direccion: 'Calle 123'}], rowCount: 1};
    });
    const response = await request('/api/alumnos/docentes/pia.rios/reserva');
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {direccion: 'Calle 123'});
    assert.deepEqual(calls.at(-1).values, ['pia.rios']);
    assert.match(calls.at(-1).sql, /docente\."direccion" AS direccion/);
});

test('class reservation rechecks availability in its transaction before inserting', async t => {
    const fechaInicio = hoy().add({days: 1}).toString();
    const fecha = Temporal.PlainDate.from(fechaInicio);
    const disponibilidad = mascaraHorario(fecha.dayOfWeek - 1, 36, 2);
    const requestBody = {
        docenteUsuario: 'pia.rios',
        materia: 'Álgebra',
        fechaInicio,
        horaInicio: '18:00',
        duracionMinutos: 60,
        periodicidad: {intervaloSemanas: 2, repeticiones: 4},
        presencial: false,
        ubicacion: null,
    };
    async function reservar(reglas) {
        const statements = [];
        const connect = async () => ({
            async query(sql, values) {
                statements.push({sql, values});
                if (sql.includes('FOR UPDATE OF docente')) {
                    return {rows: [{id: 'docente-1', direccion: null, disponibilidad}], rowCount: 1};
                }
                if (sql.startsWith('SELECT 1 FROM "ssot"."dictados"')) return {rows: [{}], rowCount: 1};
                if (sql.includes('AS "fechaInicio"')) return {rows: reglas, rowCount: reglas.length};
                return {rows: [], rowCount: 1};
            },
            release() {},
        });
        const {request} = await start(t, async sql => {
            if (sql.startsWith('SELECT "id", "usuario", "rol", "version_sesion"')) {
                return {rows: [{...user, rol: 'alumno'}], rowCount: 1};
            }
            throw new Error(`Consulta inesperada fuera de la transacción: ${sql}`);
        }, connect);
        const response = await request('/api/alumnos/reservas', 'POST', requestBody);
        return {response, statements};
    }

    const reservada = await reservar([]);
    assert.equal(reservada.response.status, 201, JSON.stringify(await reservada.response.clone().json()));
    const body = await reservada.response.json();
    assert.match(body.clase, /^[0-9a-f-]{36}$/);
    assert.deepEqual(body, {clase: body.clase, estado: 'pendiente', estadoParticipante: 'aceptado'});
    const inicio = reservada.statements.findIndex(({sql}) => sql === 'BEGIN');
    const bloqueo = reservada.statements.findIndex(({sql}) => sql.includes('FOR UPDATE OF docente'));
    const verificacion = reservada.statements.findIndex(({sql}) => sql.includes('AS "fechaInicio"'));
    const primeraInsercion = reservada.statements.findIndex(({sql}) => sql.startsWith('INSERT INTO'));
    assert.ok(inicio < bloqueo && bloqueo < verificacion && verificacion < primeraInsercion);
    assert.ok(reservada.statements.find(({sql}) => sql.includes('"ssot"."clases"') && sql.startsWith('INSERT')).values.includes('pendiente'));
    assert.ok(reservada.statements.find(({sql}) => sql.includes('"ssot"."participantes"') && sql.startsWith('INSERT')).values.includes('aceptado'));
    assert.equal(reservada.statements.at(-1).sql, 'COMMIT');

    const ocupada = await reservar([{
        docente: 'docente-1', estado: 'aceptada', fechaInicio, horaInicio: '18:00', horaFin: '19:00',
        intervalo: 1, repeticiones: null, cancelaciones: [],
    }]);
    assert.equal(ocupada.response.status, 409);
    assert.ok(!ocupada.statements.some(({sql}) => sql.startsWith('INSERT INTO')));
    assert.equal(ocupada.statements.at(-1).sql, 'ROLLBACK');
});

test('alumnos receive the backend date configuration and search periodic schedules', async t => {
    const calls = [];
    const {request} = await start(t, async (sql, values) => {
        calls.push({sql, values});
        if (sql.startsWith('SELECT "id", "usuario", "rol", "version_sesion"')) {
            return {rows: [{...user, rol: 'alumno'}], rowCount: 1};
        }
        if (sql.includes('WITH candidatos AS')) {
            return {rows: [{
                idDocente: 'docente-1', usuario: 'ffg', nombre: 'Ada', apellido: 'Lovelace',
                descripcion: null, materias: ['Álgebra'],
                disponibilidadCoincidente: `111${'0'.repeat(333)}`, duracionDisponibleMinutos: 90,
            }], rowCount: 1};
        }
        if (sql.includes('AS "fechaInicio"')) return {rows: [], rowCount: 0};
        throw new Error(`Consulta inesperada en la prueba: ${sql}`);
    });
    const configResponse = await request('/api/alumnos/docentes/horarios/configuracion');
    assert.equal(configResponse.status, 200);
    const config = await configResponse.json();
    assert.deepEqual(config, {
        minimoMinutos: 30, maximoMinutos: 240, pasoMinutos: 30,
        fechaHoy: hoy().toString(), semanasVisibles: 2, largoBusqueda: 64,
    });

    const fechaInicio = Temporal.PlainDate.from(config.fechaHoy).add({days: 1}).toString();
    const disponibilidad = `111${'0'.repeat(333)}`;
    const query = new URLSearchParams({
        fechaInicio, disponibilidad, duracion: '90', intervaloSemanas: '2', repeticiones: '8',
    });
    const response = await request(`/api/alumnos/docentes/horarios?${query}`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
        docentes: [{
            usuario: 'ffg', nombre: 'Ada', apellido: 'Lovelace', descripcion: null, materias: ['Álgebra'],
            disponibilidadCoincidente: disponibilidad, disponibilidadPendiente: '0'.repeat(336),
            duracionDisponibleMinutos: 90,
        }],
    });

    const search = calls.find(({sql}) => sql.includes('WITH candidatos AS'));
    assert.ok(search);
    assert.match(search.sql, /"idDocente"/);
    assert.match(search.sql, /::bit\(336\) & \$1::bit\(336\)/);
    assert.match(search.sql, /bit_count\(\(docente\."disponibilidad"::bit\(336\) & \$1::bit\(336\)\)\) > 0/);
    assert.match(search.sql, /generate_series\(0, 336 - \$2::integer\)/);
    assert.match(search.sql, /inicio\.slot % 48 <= 48 - \$2::integer/);
    assert.match(search.sql, /substring\(candidato\.interseccion FROM dia\.indice \* 48 \+ 1 FOR 48\)/);
    assert.match(search.sql, /regexp_matches\(/);
    assert.match(search.sql, /ARRAY\(SELECT dictado\."materia" FROM "ssot"\."dictados" AS dictado WHERE dictado\."docente" = docente\."id" AND \(cardinality\(\$3::text\[\]\) = 0 OR dictado\."materia" = ANY\(\$3::text\[\]\)\) ORDER BY dictado\."materia"\) AS materias/);
    assert.match(search.sql, /cardinality\(\$3::text\[\]\) = 0 OR EXISTS/);
    assert.match(search.sql, /"dictados" AS dictado WHERE dictado\."docente" = docente\."id" AND dictado\."materia" = ANY\(\$3::text\[\]\)/);
    assert.match(search.sql, /interseccion AS "disponibilidadCoincidente"/);
    assert.match(search.sql, /ORDER BY cantidad_bloques_completos DESC, maximo_tramo_bloques DESC, total_bloques DESC/);
    assert.ok(!search.sql.includes(disponibilidad));
    assert.deepEqual(search.values, [disponibilidad, 3, []]);
    const classRules = calls.find(({sql}) => sql.includes('AS "fechaInicio"'));
    assert.ok(classRules);
    assert.match(classRules.sql, /IN \('aceptada', 'pendiente'\)/);
    assert.deepEqual(classRules.values, [['docente-1']]);

    const filteredQuery = new URLSearchParams({
        fechaInicio, disponibilidad, duracion: '90', intervaloSemanas: '2', repeticiones: '8',
    });
    filteredQuery.append('materia', 'Álgebra');
    filteredQuery.append('materia', 'Física');
    const filtered = await request(`/api/alumnos/docentes/horarios?${filteredQuery}`);
    assert.equal(filtered.status, 200);
    const filteredSearch = calls.filter(({sql}) => sql.includes('WITH candidatos AS')).at(-1);
    assert.ok(filteredSearch);
    assert.deepEqual(filteredSearch.values, [disponibilidad, 3, ['Álgebra', 'Física']]);

    for (const duracion of ['29', '241', '45', 'abc']) {
        const invalidQuery = new URLSearchParams({
            fechaInicio, disponibilidad, duracion, intervaloSemanas: '2', repeticiones: '8',
        });
        const invalid = await request(`/api/alumnos/docentes/horarios?${invalidQuery}`);
        assert.equal(invalid.status, 400, `duracion=${duracion}`);
        assert.deepEqual(await invalid.json(), {error: 'Duración de clase inválida.'});
    }
    const invalidScheduleQuery = new URLSearchParams({
        fechaInicio, disponibilidad: 'x'.repeat(336), duracion: '90', intervaloSemanas: '2', repeticiones: '8',
    });
    const invalidSchedule = await request(`/api/alumnos/docentes/horarios?${invalidScheduleQuery}`);
    assert.equal(invalidSchedule.status, 400);
    assert.deepEqual(await invalidSchedule.json(), {error: 'Horario de búsqueda inválido.'});
    const invalidMateriaQuery = new URLSearchParams({
        fechaInicio, disponibilidad, duracion: '90', intervaloSemanas: '2', repeticiones: '8', materia: '',
    });
    const invalidMateria = await request(`/api/alumnos/docentes/horarios?${invalidMateriaQuery}`);
    assert.equal(invalidMateria.status, 400);
    assert.deepEqual(await invalidMateria.json(), {error: 'Las materias se envían como una lista de nombres, sin repetir.'});

    const fechaHoy = Temporal.PlainDate.from(config.fechaHoy);
    for (const fecha of [fechaHoy.toString(), fechaHoy.subtract({days: 1}).toString(), '2026-02-31']) {
        const invalidDateQuery = new URLSearchParams({
            fechaInicio: fecha, disponibilidad, duracion: '90', intervaloSemanas: '2', repeticiones: '8',
        });
        const invalidDate = await request(`/api/alumnos/docentes/horarios?${invalidDateQuery}`);
        assert.equal(invalidDate.status, 400);
        assert.deepEqual(await invalidDate.json(), {
            error: fecha === '2026-02-31' ? 'Fecha de inicio inválida.' : 'La fecha de inicio debe ser posterior a hoy.',
        });
    }
    for (const [intervaloSemanas, repeticiones] of [['0', '8'], ['2', '0'], ['2', 'infinito']]) {
        const invalidPeriodQuery = new URLSearchParams({
            fechaInicio, disponibilidad, duracion: '90', intervaloSemanas, repeticiones,
        });
        const invalidPeriod = await request(`/api/alumnos/docentes/horarios?${invalidPeriodQuery}`);
        assert.equal(invalidPeriod.status, 400);
    }
    assert.equal(calls.filter(({sql}) => sql.includes('WITH candidatos AS')).length, 2);

    const emptyQuery = new URLSearchParams({
        fechaInicio, disponibilidad: '0'.repeat(336), duracion: '30', intervaloSemanas: '1', repeticiones: 'null',
    });
    const empty = await request(`/api/alumnos/docentes/horarios?${emptyQuery}`);
    assert.equal(empty.status, 200);
    assert.deepEqual(await empty.json(), {docentes: []});
    assert.equal(calls.filter(({sql}) => sql.includes('WITH candidatos AS')).length, 2);
});

test('accepted series block periodic slots while pending and cancelled occurrences are handled separately', async t => {
    const fecha = hoy().add({days: 1});
    const disponibilidad = mascaraHorario(fecha.dayOfWeek - 1, 18);
    const regla = {
        docente: 'docente-1', estado: 'aceptada', fechaInicio: fecha.toString(),
        horaInicio: '09:00:00', horaFin: '10:00:00', intervalo: 2, repeticiones: null, cancelaciones: [],
    };

    const bloqueada = await buscarPorHorarioMockeado(t, {
        fechaInicio: fecha.toString(), disponibilidad, intervaloSemanas: 1, repeticiones: 4, reglas: [regla],
    });
    assert.equal(bloqueada.response.status, 200);
    assert.deepEqual(await bloqueada.response.json(), {docentes: []});

    const pendiente = await buscarPorHorarioMockeado(t, {
        fechaInicio: fecha.toString(), disponibilidad, intervaloSemanas: 1, repeticiones: 4,
        reglas: [{...regla, estado: 'pendiente'}],
    });
    assert.equal(pendiente.response.status, 200);
    assert.deepEqual(await pendiente.response.json(), {
        docentes: [{
            usuario: 'ffg', nombre: 'Ada', apellido: 'Lovelace', descripcion: null, materias: ['Álgebra'],
            disponibilidadCoincidente: disponibilidad, disponibilidadPendiente: disponibilidad,
            duracionDisponibleMinutos: 30,
        }],
    });

    const cancelada = await buscarPorHorarioMockeado(t, {
        fechaInicio: fecha.toString(), disponibilidad, intervaloSemanas: 1, repeticiones: 1,
        reglas: [{
            ...regla, intervalo: 1, repeticiones: 1, cancelaciones: [fecha.toString()],
        }],
    });
    assert.equal(cancelada.response.status, 200);
    assert.equal((await cancelada.response.json()).docentes.length, 1);

    const faseAlternada = await buscarPorHorarioMockeado(t, {
        fechaInicio: fecha.toString(), disponibilidad, intervaloSemanas: 2, repeticiones: 'null',
        reglas: [{
            ...regla,
            fechaInicio: fecha.add({weeks: 1}).toString(),
            repeticiones: null,
        }],
    });
    assert.equal(faseAlternada.response.status, 200);
    assert.equal((await faseAlternada.response.json()).docentes.length, 1);
});

// una reserva sobre un docente disponible y sin clases; devuelve la respuesta y lo que corrió en la transacción
async function reservarSinChoques(t, cambios) {
    const fecha = hoy().add({days: 1});
    const disponibilidad = mascaraHorario(fecha.dayOfWeek - 1, 36, 2);
    const statements = [];
    const connect = async () => ({
        async query(sql, values) {
            statements.push({sql, values});
            if (sql.includes('FOR UPDATE OF docente')) return {rows: [{id: 'docente-1', direccion: null, disponibilidad}], rowCount: 1};
            if (sql.startsWith('SELECT 1 FROM "ssot"."dictados"')) return {rows: [{}], rowCount: 1};
            if (sql.includes('AS "fechaInicio"')) return {rows: [], rowCount: 0};
            return {rows: [], rowCount: 1};
        },
        release() {},
    });
    const {request} = await start(t, async () => ({rows: [user], rowCount: 1}), connect);
    const response = await request('/api/alumnos/reservas', 'POST', {
        docenteUsuario: 'pia.rios', materia: 'Álgebra', fechaInicio: fecha.toString(), horaInicio: '18:00',
        duracionMinutos: 60, periodicidad: {intervaloSemanas: 1, repeticiones: 1}, presencial: false, ubicacion: null,
        ...cambios,
    });
    return {response, statements};
}

test('the class of a reservation is validated by the SSOT and its problems name the field', async t => {
    // presencial sin dirección: lo dice el validador ubicacionSegunModalidad, no una regla de la reserva
    const presencial = await reservarSinChoques(t, {presencial: true, ubicacion: null});
    assert.equal(presencial.response.status, 400);
    assert.deepEqual((await presencial.response.json()).problems.map(({field, messageKey}) => ({field, messageKey})),
        [{field: 'ubicacion', messageKey: 'ubicacion.presencialRequiereDireccion'}]);
    assert.ok(!presencial.statements.some(({sql}) => sql.startsWith('INSERT INTO')));
    assert.equal(presencial.statements.at(-1).sql, 'ROLLBACK');

    // la modalidad es un boolean del SSOT
    const modalidad = await reservarSinChoques(t, {presencial: 'sí'});
    assert.equal(modalidad.response.status, 400);
    assert.deepEqual((await modalidad.response.json()).problems.map(({field}) => field), ['presencial']);

    // la hora usa el tipo hora del SSOT: solo en punto o y media
    const hora = await reservarSinChoques(t, {horaInicio: '18:15'});
    assert.equal(hora.response.status, 400);
    assert.deepEqual(await hora.response.json(), {error: 'Hora de inicio inválida.'});
    assert.equal(hora.statements.length, 0);

    // el usuario del docente se lee como se guarda (transform 'username' del SSOT)
    const mayusculas = await reservarSinChoques(t, {docenteUsuario: 'Pia.Rios', presencial: true, ubicacion: 'Calle 123'});
    assert.equal(mayusculas.response.status, 201);
    assert.deepEqual(mayusculas.statements.find(({sql}) => sql.includes('FOR UPDATE OF docente')).values, ['pia.rios']);
});

test('joins follow the foreign keys declared in the SSOT', async t => {
    const calls = [];
    const {request} = await start(t, async (sql, values) => {
        calls.push({sql, values});
        if (sql.startsWith('SELECT "id", "usuario", "rol", "version_sesion"')) return {rows: [user], rowCount: 1};
        return {rows: [{direccion: null}], rowCount: 1};
    });
    await request('/api/alumnos/docentes?q=ada');
    await request('/api/alumnos/docentes/pia.rios/reserva');
    const [busqueda, direccion] = calls.map(({sql}) => sql).filter(sql => !sql.startsWith('SELECT "id", "usuario", "rol", "version_sesion"'));
    // docentes.usuario -> usuarios (id, rol): el rol sale de la fk, no de un literal 'docente'
    for (const sql of [busqueda, direccion]) {
        assert.ok(sql.includes('JOIN "ssot"."usuarios" AS usuario ON docente."id" = usuario."id" AND docente."rol" = usuario."rol"'), sql);
        assert.ok(!sql.includes("'docente'"), sql);
    }
    // dictados.docente -> docentes (id)
    assert.ok(busqueda.includes('"ssot"."dictados" AS dictado WHERE dictado."docente" = docente."id"'), busqueda);

    const reserva = await reservarSinChoques(t, {});
    const reglas = reserva.statements.find(({sql}) => sql.includes('AS "fechaInicio"')).sql;
    // reglas_horarias.clase -> clases (id) y cancelaciones.regla -> reglas_horarias (clase, fecha_inicio, hora_inicio)
    assert.ok(reglas.includes('JOIN "ssot"."reglas_horarias" AS regla ON regla."clase" = clase."id"'), reglas);
    assert.ok(reglas.includes('WHERE cancelacion."clase" = regla."clase" AND cancelacion."fecha_inicio" = regla."fecha_inicio" ' +
        'AND cancelacion."hora_inicio" = regla."hora_inicio"'), reglas);
});

test('docentes are sorted alphabetically without sending accented names to the end', async t => {
    const fecha = hoy().add({days: 1});
    const disponibilidad = mascaraHorario(fecha.dayOfWeek - 1, 18);
    const docente = (usuario, apellido) => ({idDocente: usuario, usuario, nombre: 'Ana', apellido, descripcion: null,
        materias: [], disponibilidadCoincidente: disponibilidad, duracionDisponibleMinutos: 30});
    const calls = [];
    const {request} = await start(t, async sql => {
        calls.push(sql);
        if (sql.startsWith('SELECT "id", "usuario", "rol", "version_sesion"')) return {rows: [user], rowCount: 1};
        // la base los devuelve en otro orden; con el mismo puntaje decide el apellido
        if (sql.includes('WITH candidatos AS')) return {rows: [docente('zeta', 'Zapata'), docente('alva', 'Álvarez')], rowCount: 2};
        return {rows: [], rowCount: 0};
    });
    const query = new URLSearchParams({fechaInicio: fecha.toString(), disponibilidad, duracion: '30', intervaloSemanas: '1', repeticiones: '1'});
    const response = await request(`/api/alumnos/docentes/horarios?${query}`);
    assert.deepEqual((await response.json()).docentes.map(({apellido}) => apellido), ['Álvarez', 'Zapata']);
    await request('/api/alumnos/docentes?q=ana');
    assert.ok(calls.every(sql => !sql.includes('COLLATE')), 'el orden de la base es el de su collation, como en el resto del proyecto');
});
