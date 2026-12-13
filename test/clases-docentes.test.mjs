import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import {createAuthentication} from '../dist/backend/auth.js';
import {Temporal} from '@js-temporal/polyfill';
import {registerDocenteClassesApi} from '../dist/backend/clases-docentes.js';
import {zonaHoraria} from '../dist/backend/value-types.js';
import {filaCompleta, responderCambio} from './helpers/cambios.mjs';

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

test('teacher class listing joins active participants, recurring schedules, cancellations, and absences', async t => {
    const base = await startApi(t, async (sql, values) => {
        if (sql.includes('FROM "ssot"."clases" AS clase JOIN "ssot"."reglas_horarias" AS regla')) {
            // antes de listar se cierran las terminadas: ninguna en esta prueba
            assert.deepEqual(values, ['docente-1']);
            return {rows: []};
        }
        if (sql.includes('FROM "ssot"."ausencias"')) {
            // solo las de hoy en adelante, de participantes aceptados y con usuario activo
            assert.match(sql, /ausencia\."fecha" >= \$2/);
            assert.match(sql, /participante\."estado" = 'aceptado'/);
            assert.match(sql, /usuario\."eliminada" IS NOT TRUE/);
            assert.deepEqual(values[0], ['c1']);
            return {rows: [
                {clase: 'c1', fechaInicio: '2026-03-02', horaInicio: '18:00:00', fecha: '2026-03-30', alumno: 'a1', nombre: 'Ana', apellido: 'Pérez', motivo: 'Viaje'},
                {clase: 'c1', fechaInicio: '2026-03-02', horaInicio: '18:00:00', fecha: '2026-03-30', alumno: 'a2', nombre: 'Juan', apellido: 'Sosa', motivo: null},
            ]};
        }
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
                ausencias: [
                    {fecha: '2026-03-30', alumno: 'a1', nombre: 'Ana', apellido: 'Pérez', motivo: 'Viaje'},
                    {fecha: '2026-03-30', alumno: 'a2', nombre: 'Juan', apellido: 'Sosa', motivo: null},
                ],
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

/* La transacción de aceptar, contra una base simulada que guarda lo que cambia: los participantes
   activos de cada clase, las solicitudes que se cierran y los avisos. `participantes` son los
   activos por clase; `otras` las reglas de las otras clases de esos alumnos (lo que devuelve la
   consulta de choques); `reglasPropias` las de la clase que se acepta. */
async function aceptarSolicitud(t, guardada, cuerpo, {
    participantes = {c1: [{alumno: 'a1', estado: 'aceptado'}]}, reglasPropias = [], otras = [], alLeerParticipantes,
    direccionDocente = null,
} = {}) {
    const operations = [];
    const activos = structuredClone(participantes);
    const cerradas = [];
    const avisos = [];
    const escritos = [];
    // las filas enteras que lee cambiarFilas: la clase pedida (c1) y las otras solicitudes del alumno
    const filas = {
        clases: ([id]) => [filaCompleta.clases(id === 'c1' ? {...guardada, id} : {id, docente: 'docente-b'})],
        participantes: ([clase, alumno]) => (activos[clase] ?? []).filter(participante => participante.alumno === alumno)
            .map(({estado}) => filaCompleta.participantes({clase, alumno, estado})),
    };
    const base = await startApi(t, async () => { throw new Error('Unexpected pool query'); }, async () => ({
        query: async (sql, values) => {
            operations.push({sql, values});
            if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) return {rows: [], rowCount: 0};
            const cambio = responderCambio(sql, values, {filas, escritos});
            if (cambio) {
                if (sql.startsWith('UPDATE')) {
                    const {tabla, cambios, clave} = escritos.at(-1);
                    if (tabla === 'participantes') {
                        activos[clave.clase] = (activos[clave.clase] ?? []).filter(participante => participante.alumno !== clave.alumno);
                    }
                    if (tabla === 'clases' && clave.id !== 'c1') {
                        cerradas.push({estado: cambios.estado, motivo: cambios.motivo_cancelacion, clase: clave.id, causa: cambios.causa_cierre});
                    }
                }
                return cambio;
            }
            if (sql.startsWith('SELECT "alumno" AS alumno')) {
                alLeerParticipantes?.(activos, values[0]);
                const rows = activos[values[0]] ?? [];
                return {rows: structuredClone(rows), rowCount: rows.length};
            }
            if (sql.includes('FOR UPDATE OF alumno')) return {rows: values[0].map(id => ({id})), rowCount: values[0].length};
            if (sql.startsWith('SELECT "presencial", "ubicacion"')) return {rows: guardada ? [guardada] : [], rowCount: guardada ? 1 : 0};
            if (sql.startsWith('SELECT "direccion" AS direccion FROM "ssot"."docentes"')) return {rows: [{direccion: direccionDocente}], rowCount: 1};
            if (sql.includes('FROM "ssot"."participantes" AS participante JOIN "ssot"."clases" AS clase')) {
                return {rows: otras, rowCount: otras.length};
            }
            if (sql.includes('AS "fechaInicio"')) return {rows: reglasPropias, rowCount: reglasPropias.length};
            if (sql.startsWith('SELECT "id" AS id FROM "ssot"."clases"')) {
                const rows = values[0].filter(id => !cerradas.some(cierre => cierre.clase === id)).map(id => ({id}));
                return {rows, rowCount: rows.length};
            }
            if (sql.startsWith('INSERT INTO "ssot"."avisos"')) {
                const columnas = /\(([^)]*)\) VALUES/.exec(sql)[1].split(', ').map(nombre => nombre.replaceAll('"', ''));
                avisos.push(Object.fromEntries(columnas.map((columna, indice) => [columna, values[indice]])));
                return {rows: [], rowCount: 1};
            }
            throw new Error(`Unexpected transaction query: ${sql}`);
        },
        release() {},
    }));
    const response = await fetch(`${base.base}/solicitudes/c1`, {
        method: 'PUT', headers: base.headers, body: JSON.stringify({decision: 'aceptar', motivo: null, ...cuerpo}),
    });
    return {response, operations, activos, cerradas, avisos, escritos};
}
const presencial = {docente: 'docente-1', materia: 'Álgebra', presencial: true, ubicacion: 'Calle 123',
    estado: 'pendiente', motivo_cancelacion: null};
const virtual = {...presencial, presencial: false, ubicacion: null};

test('accepting a class request decides the whole class, only once its group answered, without touching participants', async t => {
    const {response, operations, avisos, escritos} = await aceptarSolicitud(t, presencial);
    assert.equal(response.status, 204);
    const indice = predicado => operations.findIndex(({sql}) => predicado(sql));
    // primero los alumnos y después la clase: el orden de bloqueos de participaciones.ts
    const bloqueoAlumnos = indice(sql => sql.includes('FOR UPDATE OF alumno'));
    const bloqueoClase = indice(sql => sql.startsWith('SELECT "presencial", "ubicacion"'));
    const actualizacion = indice(sql => sql.startsWith('UPDATE "ssot"."clases"'));
    assert.ok(bloqueoAlumnos > 0 && bloqueoAlumnos < bloqueoClase && bloqueoClase < actualizacion);
    assert.deepEqual(operations[bloqueoAlumnos].values, [['a1']]);
    assert.match(operations[bloqueoClase].sql, /"estado" = 'pendiente' AND NOT EXISTS \(SELECT 1 FROM "ssot"\."participantes" AS invitado/);
    assert.match(operations[bloqueoClase].sql, /FOR UPDATE$/);
    assert.deepEqual(operations[bloqueoClase].values, ['c1', 'docente-1']);
    // solo la clase, validada entera por el SSOT: los participantes no se tocan
    assert.deepEqual(escritos, [{tabla: 'clases', clave: {id: 'c1'},
        cambios: {estado: 'aceptada', motivo_cancelacion: null, causa_cierre: null}}]);
    assert.deepEqual(avisos.map(({usuario, clase, alumno, motivo}) => ({usuario, clase, alumno, motivo})), [
        {usuario: 'a1', clase: 'c1', alumno: 'a1', motivo: 'aceptacion'},
    ]);
    assert.equal(operations.at(-1).sql, 'COMMIT');
});

// Juan pide Álgebra (c1) a la docente 1 y Física (b) al docente B, los dos los lunes a las 18
const lunes = {fechaInicio: '2030-01-07', horaInicio: '18:00:00', horaFin: '19:00:00', intervalo: 1, repeticiones: null, cancelaciones: []};
const reglaPropia = {docente: 'docente-1', estado: 'pendiente', ...lunes};
const enFisica = (alumno, cambios = {}) => ({clase: 'b', docente: 'docente-b', alumno, estadoClase: 'pendiente', ...lunes, ...cambios});

test('the first accepted request wins: its student leaves the other overlapping request, which goes on for the rest', async t => {
    const {response, operations, activos, cerradas, avisos, escritos} = await aceptarSolicitud(t, presencial, {}, {
        participantes: {
            c1: [{alumno: 'juan', estado: 'aceptado'}],
            b: [{alumno: 'ana', estado: 'aceptado'}, {alumno: 'juan', estado: 'aceptado'}],
        },
        reglasPropias: [reglaPropia],
        otras: [enFisica('juan')],
    });
    assert.equal(response.status, 204, JSON.stringify(await response.clone().json().catch(() => null)));
    // la otra solicitud se bloquea después de la propia, y sale solo Juan, de baja
    const bloqueoPropia = operations.findIndex(({sql}) => sql.startsWith('SELECT "presencial", "ubicacion"'));
    const bloqueoOtra = operations.findIndex(({sql}) => sql.startsWith('SELECT "id" AS id FROM "ssot"."clases"'));
    assert.ok(bloqueoPropia < bloqueoOtra);
    assert.match(operations[bloqueoOtra].sql, /"estado" = 'pendiente' ORDER BY "id" FOR UPDATE$/);
    const baja = escritos.find(({tabla}) => tabla === 'participantes');
    assert.deepEqual(baja, {tabla: 'participantes', clave: {clase: 'b', alumno: 'juan'}, cambios: {estado: 'baja'}});
    assert.deepEqual(activos.b, [{alumno: 'ana', estado: 'aceptado'}]);
    assert.deepEqual(cerradas, []);
    // se avisa a Ana, al docente B y a Juan
    assert.deepEqual(avisos.map(({usuario, clase, alumno, motivo}) => ({usuario, clase, alumno, motivo})).sort((x, y) => x.usuario.localeCompare(y.usuario)), [
        {usuario: 'ana', clase: 'b', alumno: 'juan', motivo: 'choque'},
        {usuario: 'docente-b', clase: 'b', alumno: 'juan', motivo: 'choque'},
        {usuario: 'juan', clase: 'b', alumno: 'juan', motivo: 'choque'},
        {usuario: 'juan', clase: 'c1', alumno: 'juan', motivo: 'aceptacion'},
    ]);
    assert.ok(avisos.every(aviso => typeof aviso.id === 'string' && typeof aviso.creado === 'string'));
    assert.equal(operations.at(-1).sql, 'COMMIT');
});

test('an overlapping request left without students is rejected, and a pending invitation in it is rejected', async t => {
    const {response, cerradas, avisos, escritos} = await aceptarSolicitud(t, presencial, {}, {
        participantes: {c1: [{alumno: 'juan', estado: 'aceptado'}], b: [{alumno: 'juan', estado: 'pendiente'}]},
        reglasPropias: [reglaPropia],
        otras: [enFisica('juan')],
    });
    assert.equal(response.status, 204);
    // era un invitado sin responder: su invitación queda rechazada
    assert.deepEqual(escritos.find(({tabla}) => tabla === 'participantes').cambios, {estado: 'rechazado'});
    assert.deepEqual(cerradas, [{estado: 'rechazada', motivo: 'Sus alumnos ya tienen otra clase aceptada en ese horario.', clase: 'b', causa: 'choque'}]);
    assert.deepEqual(avisos.map(({usuario}) => usuario).sort(), ['docente-b', 'juan', 'juan']);
});

test('requests that do not overlap, or whose common dates are all cancelled, are left alone', async t => {
    for (const otra of [
        enFisica('juan', {horaInicio: '19:00:00', horaFin: '20:00:00'}),
        enFisica('juan', {fechaInicio: '2030-01-08'}),
        // la única fecha en común la canceló la otra clase
        enFisica('juan', {repeticiones: 1, cancelaciones: ['2030-01-07']}),
    ]) {
        const {response, avisos, escritos} = await aceptarSolicitud(t, presencial, {}, {
            participantes: {c1: [{alumno: 'juan', estado: 'aceptado'}], b: [{alumno: 'juan', estado: 'aceptado'}]},
            reglasPropias: [reglaPropia],
            otras: [otra],
        });
        assert.equal(response.status, 204);
        assert.ok(!escritos.some(({tabla}) => tabla === 'participantes'), JSON.stringify(otra));
        assert.deepEqual(avisos.map(({usuario, clase, alumno, motivo}) => ({usuario, clase, alumno, motivo})), [
            {usuario: 'juan', clase: 'c1', alumno: 'juan', motivo: 'aceptacion'},
        ]);
    }
});

test('a request cannot be accepted when one of its students already has an accepted class at that time', async t => {
    const {response, operations, avisos} = await aceptarSolicitud(t, presencial, {}, {
        participantes: {c1: [{alumno: 'juan', estado: 'aceptado'}]},
        reglasPropias: [reglaPropia],
        otras: [enFisica('juan', {estadoClase: 'aceptada'})],
    });
    assert.equal(response.status, 409);
    assert.equal((await response.json()).error, 'Un alumno de la solicitud ya tiene otra clase aceptada en ese horario.');
    assert.deepEqual(avisos, []);
    assert.equal(operations.at(-1).sql, 'ROLLBACK');
});

test('accepting is retried when the students change between reading and locking the class', async t => {
    let lecturas = 0;
    const {response, operations} = await aceptarSolicitud(t, presencial, {}, {
        participantes: {c1: [{alumno: 'a1', estado: 'aceptado'}]},
        // entre la primera lectura y el bloqueo de la clase, entra otro alumno
        alLeerParticipantes(activos, clase) {
            if (clase === 'c1' && ++lecturas === 2) activos.c1.push({alumno: 'a2', estado: 'aceptado'});
        },
    });
    assert.equal(response.status, 409);
    assert.equal((await response.json()).error, 'La solicitud cambió mientras la aceptabas. Volvé a intentar.');
    assert.ok(!operations.some(({sql}) => sql.startsWith('UPDATE')));
    assert.equal(operations.at(-1).sql, 'ROLLBACK');
});

test('a class request cannot be decided while an invited friend has not answered', async t => {
    // la lectura no encuentra la clase: queda un invitado pendiente
    const {response, operations} = await aceptarSolicitud(t, undefined);
    assert.equal(response.status, 409);
    assert.equal((await response.json()).error,
        'La solicitud ya no está pendiente, todavía espera la respuesta de los invitados o no pertenece a tu perfil.');
    assert.equal(operations.at(-1).sql, 'ROLLBACK');
});

test('a virtual class is accepted only with a valid URL, validated by the SSOT', async t => {
    // sin URL: lo dice el validador ubicacionSegunModalidad, con el problema en el campo
    const sinUrl = await aceptarSolicitud(t, virtual);
    assert.equal(sinUrl.response.status, 400);
    assert.deepEqual((await sinUrl.response.json()).problems.map(({field, messageKey}) => ({field, messageKey})),
        [{field: 'ubicacion', messageKey: 'ubicacion.virtualRequiereUrl'}]);
    assert.ok(!sinUrl.operations.some(({sql}) => sql.startsWith('UPDATE')));
    assert.equal(sinUrl.operations.at(-1).sql, 'ROLLBACK');

    const invalida = await aceptarSolicitud(t, virtual, {ubicacion: 'meet sin enlace'});
    assert.equal(invalida.response.status, 400);
    assert.ok(!invalida.operations.some(({sql}) => sql.startsWith('UPDATE')));

    const conUrl = await aceptarSolicitud(t, virtual, {ubicacion: 'https://meet.ejemplo.com/algebra'});
    assert.equal(conUrl.response.status, 204);
    assert.equal(conUrl.escritos[0].cambios.ubicacion, 'https://meet.ejemplo.com/algebra');
});

test('a class at the teacher place takes the teacher address at acceptance, not before', async t => {
    const enSuLugar = {...presencial, ubicacion: null};
    // la dirección de hoy del docente, aunque al reservar tuviera otra
    const aceptada = await aceptarSolicitud(t, enSuLugar, {}, {direccionDocente: 'Av. Nueva 100'});
    assert.equal(aceptada.response.status, 204);
    const lectura = aceptada.operations.find(({sql}) => sql.startsWith('SELECT "direccion" AS direccion FROM "ssot"."docentes"'));
    assert.deepEqual(lectura.values, ['docente-1']);
    assert.deepEqual(aceptada.escritos[0].cambios, {estado: 'aceptada', motivo_cancelacion: null, causa_cierre: null, ubicacion: 'Av. Nueva 100'});

    // sin dirección cargada no la puede aceptar, y no cambia nada
    const sinDireccion = await aceptarSolicitud(t, enSuLugar, {}, {direccionDocente: '  '});
    assert.equal(sinDireccion.response.status, 409);
    assert.match((await sinDireccion.response.json()).error, /cargá tu dirección/);
    assert.ok(!sinDireccion.operations.some(({sql}) => sql.startsWith('UPDATE')));
    assert.equal(sinDireccion.operations.at(-1).sql, 'ROLLBACK');

    // con una dirección propia del alumno, no se lee la del docente
    const propia = await aceptarSolicitud(t, presencial);
    assert.ok(!propia.operations.some(({sql}) => sql.includes('FROM "ssot"."docentes"')));
});

test('the URL is only given when accepting', async t => {
    const base = await startApi(t, async () => { throw new Error('Unexpected pool query'); });
    const response = await fetch(`${base.base}/solicitudes/c1`, {
        method: 'PUT', headers: base.headers,
        body: JSON.stringify({decision: 'rechazar', motivo: null, ubicacion: 'https://meet.ejemplo.com/x'}),
    });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, 'La ubicación se indica solo al aceptar una solicitud.');
});

test('rejecting a class request stores an optional reason in motivo_cancelacion', async t => {
    const operations = [];
    const escritos = [];
    const base = await startApi(t, async () => { throw new Error('Unexpected pool query'); }, async () => ({
        query: async (sql, values) => {
            operations.push({sql, values});
            if (sql === 'BEGIN' || sql === 'COMMIT') return {rows: [], rowCount: 0};
            const cambio = responderCambio(sql, values, {filas: {clases: [filaCompleta.clases()]}, escritos});
            if (cambio) return cambio;
            throw new Error(`Unexpected transaction query: ${sql}`);
        },
        release() {},
    }));
    const response = await fetch(`${base.base}/solicitudes/c1`, {
        method: 'PUT', headers: base.headers,
        body: JSON.stringify({decision: 'rechazar', motivo: 'No tengo disponibilidad'}),
    });
    assert.equal(response.status, 204);
    // solo una pendiente de este docente y con el grupo armado; la fila entera pasa por el SSOT
    assert.match(operations[1].sql, /"estado" = 'pendiente' AND NOT EXISTS \(SELECT 1 FROM "ssot"\."participantes" AS invitado/);
    assert.deepEqual(operations[1].values, ['c1', 'docente-1']);
    assert.deepEqual(escritos, [{tabla: 'clases', clave: {id: 'c1'},
        cambios: {estado: 'rechazada', motivo_cancelacion: 'No tengo disponibilidad', causa_cierre: 'docente'}}]);
    assert.equal(operations.at(-1).sql, 'COMMIT');
});

test('rejecting a class request allows an empty optional reason', async t => {
    const escritos = [];
    const base = await startApi(t, async () => { throw new Error('Unexpected pool query'); }, async () => ({
        query: async (sql, values) => {
            if (sql === 'BEGIN' || sql === 'COMMIT') return {rows: [], rowCount: 0};
            const cambio = responderCambio(sql, values, {filas: {clases: [filaCompleta.clases()]}, escritos});
            if (cambio) return cambio;
            throw new Error(`Unexpected transaction query: ${sql}`);
        },
        release() {},
    }));
    const response = await fetch(`${base.base}/solicitudes/c1`, {
        method: 'PUT', headers: base.headers,
        body: JSON.stringify({decision: 'rechazar', motivo: '   '}),
    });
    assert.equal(response.status, 204);
    assert.deepEqual(escritos[0].cambios, {estado: 'rechazada', motivo_cancelacion: null, causa_cierre: 'docente'});
});

test('punctual cancellation rejects a date outside the selected interval and rolls back', async t => {
    const operations = [];
    const manana = Temporal.Now.plainDateISO(zonaHoraria).add({days: 1});
    const base = await startApi(t, async () => { throw new Error('Unexpected pool query'); }, async () => ({
        query: async (sql) => {
            operations.push(sql);
            if (sql === 'BEGIN' || sql === 'ROLLBACK') return {rows: [], rowCount: 0};
            if (sql.includes('FROM "ssot"."clases" AS clase JOIN')) {
                return {rows: [{fechaInicio: manana.toString(), horaInicio: '18:00:00', intervalo: 2, repeticiones: 3}]};
            }
            throw new Error(`Unexpected transaction query: ${sql}`);
        },
        release() {},
    }));
    const response = await fetch(`${base.base}/c1/cancelaciones`, {
        method: 'POST', headers: base.headers,
        body: JSON.stringify({
            // cada 2 semanas: la semana siguiente no es una repetición
            fecha_inicio: manana.toString(), hora_inicio: '18:00:00',
            fecha: manana.add({weeks: 1}).toString(), motivo: 'No se dicta',
        }),
    });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /no corresponde a una repetición/);
    assert.equal(operations[0], 'BEGIN');
    assert.equal(operations.length, 3);
    assert.match(operations[1], /FOR UPDATE OF clase, regla/);
    assert.equal(operations[2], 'ROLLBACK');
});

test('punctual cancellation only accepts dates from tomorrow on, before touching the database', async t => {
    const hoy = Temporal.Now.plainDateISO(zonaHoraria);
    const base = await startApi(t, async () => { throw new Error('Unexpected pool query'); });
    for (const fecha of [hoy.subtract({weeks: 1}), hoy]) {
        const response = await fetch(`${base.base}/c1/cancelaciones`, {
            method: 'POST', headers: base.headers,
            body: JSON.stringify({fecha_inicio: hoy.subtract({weeks: 4}).toString(), hora_inicio: '18:00:00',
                fecha: fecha.toString(), motivo: 'Viaje'}),
        });
        assert.equal(response.status, 400);
        assert.match((await response.json()).error, /a partir de mañana/);
    }
});

/* Cancelar una fecha puntual: la clase entera se cancela solo si no le queda ninguna fecha sin
   cancelar desde hoy, en ninguno de sus horarios. `canceladas` son las fechas canceladas de la regla
   después del INSERT, como las devuelve la consulta de reglas de la clase. */
async function cancelarFecha(t, {fecha, canceladas, otraRegla = null}) {
    const operations = [];
    const escritos = [];
    const manana = Temporal.Now.plainDateISO(zonaHoraria).add({days: 1});
    const regla = {fechaInicio: manana.toString(), horaInicio: '18:00:00', intervalo: 1, repeticiones: 4};
    const base = await startApi(t, async () => { throw new Error('Unexpected pool query'); }, async () => ({
        query: async (sql, values) => {
            operations.push({sql, values});
            if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) return {rows: [], rowCount: 0};
            if (sql.includes('FOR UPDATE OF clase, regla')) return {rows: [regla], rowCount: 1};
            if (sql.startsWith('INSERT INTO "ssot"."cancelaciones"')) return {rows: [], rowCount: 1};
            if (sql.includes('FROM "ssot"."clases" AS clase JOIN "ssot"."reglas_horarias" AS regla')) {
                const rows = [{clase: 'c1', docente: 'docente-1', estado: 'aceptada', ...regla, horaFin: '19:00:00',
                    cancelaciones: canceladas(manana)}];
                if (otraRegla) rows.push({clase: 'c1', docente: 'docente-1', estado: 'aceptada', ...otraRegla(manana)});
                return {rows, rowCount: rows.length};
            }
            if (sql.startsWith('SELECT "alumno" AS alumno')) return {rows: [], rowCount: 0};
            const cambio = responderCambio(sql, values, {filas: {clases: [filaCompleta.clases({estado: 'aceptada', ubicacion: 'https://meet.ejemplo.com/c1'})]}, escritos});
            if (cambio) return cambio;
            throw new Error(`Unexpected transaction query: ${sql}`);
        },
        release() {},
    }));
    const response = await fetch(`${base.base}/c1/cancelaciones`, {
        method: 'POST', headers: base.headers,
        body: JSON.stringify({fecha_inicio: regla.fechaInicio, hora_inicio: '18:00:00',
            fecha: fecha(manana).toString(), motivo: 'Viaje'}),
    });
    assert.equal(response.status, 204);
    assert.equal(operations.at(-1).sql, 'COMMIT');
    const lectura = operations.find(({sql}) => sql.startsWith('SELECT to_jsonb(fila) AS fila FROM "ssot"."clases"'));
    return escritos.length ? {lectura, ...escritos[0]} : undefined;
}

test('cancelling the last date of a schedule keeps the class while earlier dates remain', async t => {
    const cierre = await cancelarFecha(t, {
        fecha: manana => manana.add({weeks: 3}),
        canceladas: manana => [manana.add({weeks: 3}).toString()],
    });
    assert.equal(cierre, undefined);
});

test('cancelling the last date keeps the class while another schedule goes on', async t => {
    const cierre = await cancelarFecha(t, {
        fecha: manana => manana.add({weeks: 3}),
        canceladas: manana => [0, 1, 2, 3].map(semanas => manana.add({weeks: semanas}).toString()),
        otraRegla: manana => ({fechaInicio: manana.add({days: 2}).toString(), horaInicio: '10:00:00', horaFin: '11:00:00',
            intervalo: 1, repeticiones: null, cancelaciones: []}),
    });
    assert.equal(cierre, undefined);
});

test('the class is cancelled once no date is left without cancelling', async t => {
    const cierre = await cancelarFecha(t, {
        fecha: manana => manana.add({weeks: 3}),
        canceladas: manana => [0, 1, 2, 3].map(semanas => manana.add({weeks: semanas}).toString()),
    });
    assert.ok(cierre);
    // solo si sigue aceptada, y la causa queda como dato: la canceló el docente
    assert.match(cierre.lectura.sql, /"estado" = 'aceptada' ORDER BY/);
    assert.deepEqual(cierre.cambios, {estado: 'cancelada', motivo_cancelacion: 'Viaje', causa_cierre: 'docente'});
});

test('listing closes only the accepted classes with no dates ahead in any of their schedules', async t => {
    const hoy = Temporal.Now.plainDateISO(zonaHoraria);
    const pasada = {fechaInicio: hoy.subtract({weeks: 6}).toString(), horaInicio: '18:00:00', horaFin: '19:00:00',
        intervalo: 1, repeticiones: 2, cancelaciones: []};
    const updates = [];
    const base = await startApi(t, async (sql, values) => {
        if (sql.includes('FROM "ssot"."clases" AS clase JOIN "ssot"."reglas_horarias" AS regla')) {
            assert.match(sql, /clase\."estado" = 'aceptada' AND clase\."docente" = \$1/);
            return {rows: [
                // c1: un horario terminó, el otro sigue sin fin
                {clase: 'c1', ...pasada},
                {clase: 'c1', ...pasada, horaInicio: '10:00:00', horaFin: '11:00:00', repeticiones: null},
                // c2: todos sus horarios terminaron
                {clase: 'c2', ...pasada},
                // c3: su última fecha es hoy, todavía no terminó
                {clase: 'c3', ...pasada, fechaInicio: hoy.subtract({weeks: 1}).toString()},
            ]};
        }
        const cambio = responderCambio(sql, values, {
            filas: {clases: ([ids]) => ids.map(id => filaCompleta.clases({id, estado: 'aceptada', ubicacion: 'https://meet.ejemplo.com/' + id}))},
            escritos: updates,
        });
        if (cambio) {
            if (sql.startsWith('SELECT')) assert.match(sql, /"id" = ANY\(\$1::text\[\]\) AND fila\."estado" = 'aceptada'/);
            return cambio;
        }
        if (sql.includes('FROM "ssot"."clases"')) return {rows: []};
        throw new Error(`Unexpected query: ${sql}`);
    });
    const response = await fetch(base.base, {headers: base.headers});
    assert.equal(response.status, 200);
    assert.deepEqual(updates, [{tabla: 'clases', clave: {id: 'c2'}, cambios: {estado: 'cerrada'}}]);
});

test('participants are not accepted or rejected one by one', async t => {
    const base = await startApi(t, async () => { throw new Error('Unexpected pool query'); });
    const response = await fetch(`${base.base}/c1/participantes/a1`, {
        method: 'PUT', headers: base.headers, body: JSON.stringify({estado: 'rechazado'}),
    });
    assert.equal(response.status, 404);
});

test('full class cancellation persists the optional reason only for an accepted class owned by the teacher', async t => {
    const operations = [];
    const escritos = [];
    const avisos = [];
    const base = await startApi(t, async () => { throw new Error('Unexpected pool query'); }, async () => ({
        query: async (sql, values) => {
            operations.push({sql, values});
            if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) return {rows: [], rowCount: 0};
            if (sql.startsWith('SELECT "id" AS id FROM "ssot"."clases"')) return {rows: [{id: 'c1'}], rowCount: 1};
            if (sql.startsWith('SELECT "alumno" AS alumno')) return {rows: [{alumno: 'a1', estado: 'aceptado'}], rowCount: 1};
            const cambio = responderCambio(sql, values, {
                filas: {clases: [filaCompleta.clases({estado: 'aceptada', ubicacion: 'https://meet.ejemplo.com/c1'})]}, escritos});
            if (cambio) return cambio;
            if (sql.startsWith('INSERT INTO "ssot"."avisos"')) {
                const columnas = /\(([^)]*)\) VALUES/.exec(sql)[1].split(', ').map(nombre => nombre.replaceAll('"', ''));
                avisos.push(Object.fromEntries(columnas.map((columna, indice) => [columna, values[indice]])));
                return {rows: [], rowCount: 1};
            }
            throw new Error(`Unexpected cancellation query: ${sql}`);
        },
        release() {},
    }));
    const response = await fetch(`${base.base}/c1/cancelar`, {
        method: 'PUT', headers: base.headers, body: JSON.stringify({motivo: 'Cambio de horario'}),
    });
    assert.equal(response.status, 204);
    assert.deepEqual(escritos, [{tabla: 'clases', clave: {id: 'c1'},
        cambios: {estado: 'cancelada', motivo_cancelacion: 'Cambio de horario', causa_cierre: 'docente'}}]);
    assert.deepEqual(avisos.map(({usuario, clase, alumno, motivo}) => ({usuario, clase, alumno, motivo})), [
        {usuario: 'a1', clase: 'c1', alumno: 'a1', motivo: 'cancelacion'},
    ]);
});
