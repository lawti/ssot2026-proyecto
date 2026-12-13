/* Solicitudes de materias (src/backend/solicitudes-materias.ts); la base es un mock: cada test
   responde las consultas que espera. */
import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import {createAuthentication} from '../dist/backend/auth.js';
import {registerSolicitudesMateriasApi} from '../dist/backend/solicitudes-materias.js';
import {filaCompleta, responderCambio} from './helpers/cambios.mjs';

const secret = 'test-only-signing-key-with-at-least-32-bytes';
const user = {id: 'alumno-id', usuario: 'sofia', rol: 'alumno', version_sesion: 'version-1'};
const docente = {id: 'docente-id', usuario: 'pia', rol: 'docente', version_sesion: 'version-2'};
const administrador = {id: 'admin-id', usuario: 'admin', rol: 'administrador', version_sesion: 'version-3'};

async function start(t, query, connect, identity = user, publish = () => {}) {
    const app = express();
    const pool = {query, connect};
    const auth = createAuthentication(pool, secret);
    registerSolicitudesMateriasApi(app, pool, auth, publish);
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

// los mismos pedidos que #36 agregó al test de permisos del docente, ahora contra su propio módulo
test('alumnos cannot use subject requests', async t => {
    const calls = [];
    const {request} = await start(t, async sql => {
        calls.push(sql);
        return {rows: [user], rowCount: 1};
    });
    const solicitudes = await request('/api/docentes/solicitudes');
    assert.equal(solicitudes.status, 403);
    assert.deepEqual(await solicitudes.json(), {error: 'No tenés permiso para realizar esta operación.'});
    assert.equal(calls.length, 1);
    const retirar = await request('/api/docentes/solicitudes', 'DELETE', {ids: ['solicitud-1']});
    assert.equal(retirar.status, 403);
    assert.deepEqual(await retirar.json(), {error: 'No tenés permiso para realizar esta operación.'});
    assert.equal(calls.length, 2);
    const disponiblesSolicitudes = await request('/api/docentes/solicitudes/disponibles');
    assert.equal(disponiblesSolicitudes.status, 403);
    assert.deepEqual(await disponiblesSolicitudes.json(), {error: 'No tenés permiso para realizar esta operación.'});
    assert.equal(calls.length, 3);
    const crearSolicitud = await request('/api/docentes/solicitudes', 'POST', {
        solicitudes: [], nuevaMateria: 'Astronomía',
    });
    assert.equal(crearSolicitud.status, 403);
    assert.deepEqual(await crearSolicitud.json(), {error: 'No tenés permiso para realizar esta operación.'});
    assert.equal(calls.length, 4);
    const decisiones = await request('/api/docentes/solicitudes/decisiones', 'POST', {
        aceptar: ['solicitud-1'], rechazar: [],
    });
    assert.equal(decisiones.status, 403);
    assert.deepEqual(await decisiones.json(), {error: 'No tenés permiso para realizar esta operación.'});
    assert.equal(calls.length, 5);
});

test('only admins can list active teachers attached to a subject request', async t => {
    const calls = [];
    const queryFor = identity => async (sql, values) => {
        calls.push({sql, values});
        if (sql.startsWith('SELECT "id", "usuario", "rol", "version_sesion"')) {
            return {rows: [identity], rowCount: 1};
        }
        if (sql.includes('FROM "ssot"."solicitantes" AS solicitante')) {
            return {rows: [{nombre: 'Ada', apellido: 'Lovelace', usuario: 'ada'}], rowCount: 1};
        }
        throw new Error(`Consulta inesperada en la prueba: ${sql}`);
    };

    const docenteApi = await start(t, queryFor(docente), undefined, docente);
    const denegada = await docenteApi.request('/api/admin/solicitudes/solicitud-1/solicitantes');
    assert.equal(denegada.status, 403);

    const adminApi = await start(t, queryFor(administrador), undefined, administrador);
    const response = await adminApi.request('/api/admin/solicitudes/solicitud-1/solicitantes');
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
        solicitantes: [{nombre: 'Ada', apellido: 'Lovelace', usuario: 'ada'}],
    });
    const query = calls.at(-1);
    assert.deepEqual(query.values, ['solicitud-1']);
    assert.match(query.sql, /solicitante\."estado" = 'activo'/);
    assert.match(query.sql, /usuario\."eliminada" IS NOT TRUE/);
    assert.match(query.sql, /JOIN "ssot"\."docentes" AS docente/);
    assert.match(query.sql, /JOIN "ssot"\."usuarios" AS usuario/);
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
    const escritos = [];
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
            const cambio = responderCambio(sql, values, {escritos, filas: {
                solicitantes: ([solicitud, docenteId]) => [filaCompleta.solicitantes({solicitud, docente: docenteId, estado: 'retirado'})],
            }});
            if (cambio) return cambio;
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
    // se había retirado: vuelve a activo la misma fila, validada por el SSOT
    assert.deepEqual(escritos, [{tabla: 'solicitantes', clave: {solicitud: 'solicitud-existente', docente: docente.id},
        cambios: {estado: 'activo'}}]);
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
    const escritos = [];
    const filas = {
        solicitantes: ([docenteId, ids]) => ids.slice(0, updatedSolicitantes)
            .map(solicitud => filaCompleta.solicitantes({solicitud, docente: docenteId})),
        solicitudes: ([ids]) => ids.map(id => filaCompleta.solicitudes({id})),
    };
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
                return responderCambio(sql, values, {filas, escritos}) ?? {rows: [], rowCount: 1};
            },
            release() {},
        };
    }, docente, name => published.push(name));

    const response = await request('/api/docentes/solicitudes', 'DELETE', {ids: ['solicitud-1', 'solicitud-2']});
    assert.equal(response.status, 204);
    assert.equal(statements[0].sql, 'BEGIN');
    assert.equal(statements.at(-1).sql, 'COMMIT');
    assert.deepEqual(statements[2].values, [docente.id, ['solicitud-1', 'solicitud-2']]);
    // las filas quedan como historial: el solicitante retirado, y la solicitud que se quedó sin nadie, retirada
    assert.deepEqual(escritos.filter(({tabla}) => tabla === 'solicitantes').map(({clave, cambios}) => ({...clave, ...cambios})), [
        {solicitud: 'solicitud-1', docente: docente.id, estado: 'retirado'},
        {solicitud: 'solicitud-2', docente: docente.id, estado: 'retirado'},
    ]);
    assert.match(statements.find(({sql}) => sql.startsWith('SELECT to_jsonb(solicitud)')).sql, /NOT EXISTS/);
    const retiradas = escritos.filter(({tabla}) => tabla === 'solicitudes');
    assert.deepEqual(retiradas.map(({clave, cambios}) => [clave.id, cambios.estado]), [['solicitud-1', 'retirada'], ['solicitud-2', 'retirada']]);
    assert.ok(retiradas.every(({cambios}) => !Number.isNaN(Date.parse(cambios.fecha_cierre))));
    assert.ok(!statements.some(({sql}) => sql.startsWith('DELETE')));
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
    assert.deepEqual(statements.slice(-4).map(({sql}) => sql.split(' ')[0]), ['BEGIN', 'SELECT', 'SELECT', 'ROLLBACK']);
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
    const escritos = [];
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
            const cambio = responderCambio(sql, values, {escritos, filas: {
                solicitantes: ([docenteId, ids]) => ids.map(solicitud => filaCompleta.solicitantes({solicitud, docente: docenteId})),
            }});
            if (cambio) return cambio;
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
        'BEGIN', 'SELECT', 'SELECT', 'SELECT', 'INSERT', 'SELECT', 'UPDATE', 'COMMIT',
    ]);
    assert.match(statements[4].sql, /^INSERT INTO "ssot"\."dictados"/);
    assert.deepEqual(statements[4].values, [docente.id, 'Álgebra']);
    assert.deepEqual(statements[5].values, [docente.id, ['solicitud-rechazar']]);
    assert.deepEqual(escritos, [{tabla: 'solicitantes', clave: {solicitud: 'solicitud-rechazar', docente: docente.id},
        cambios: {estado: 'retirado'}}]);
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
