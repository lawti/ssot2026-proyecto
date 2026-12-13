/* Búsqueda de docentes y reserva de clases (src/backend/busqueda-docentes.ts): solo para alumnos.
   La base es un mock: cada test responde las consultas que espera y falla con las demás. */
import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import {Temporal} from '@js-temporal/polyfill';
import {createAuthentication} from '../dist/backend/auth.js';
import {registerDocenteSearchApi} from '../dist/backend/busqueda-docentes.js';
import {slotsPorDia, slotsPorSemana, zonaHoraria} from '../dist/backend/value-types.js';
import {filaCompleta, responderCambio} from './helpers/cambios.mjs';
import {esConsultaModalidades, filasModalidades} from './helpers/modalidades.mjs';

const secret = 'test-only-signing-key-with-at-least-32-bytes';
const user = {id: 'alumno-id', usuario: 'sofia', rol: 'alumno', version_sesion: 'version-1'};
// "hoy" como lo calcula el servidor: en la zona de los usuarios, no en la de la máquina
const hoy = () => Temporal.Now.plainDateISO(zonaHoraria);

async function start(t, query, connect) {
    const app = express();
    const pool = {query, connect};
    const auth = createAuthentication(pool, secret);
    registerDocenteSearchApi(app, pool, auth);
    const server = await new Promise(resolve => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    t.after(() => new Promise(resolve => server.close(resolve)));
    const base = `http://127.0.0.1:${server.address().port}`;
    const token = (await auth.issueToken(user)).token;
    return {
        request: (path, method = 'GET', body) => fetch(base + path, {method,
            headers: {'Content-Type': 'application/json', Authorization: `Bearer ${token}`},
            ...(body === undefined ? {} : {body: JSON.stringify(body)}),
        }),
    };
}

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
        '/api/alumnos/amistades/disponibles',
        '/api/alumnos/reservas',
        '/api/alumnos/invitaciones',
        '/api/alumnos/invitaciones/class-1',
    ]) {
        const response = await request(path);
        assert.equal(response.status, 403);
        assert.deepEqual(await response.json(), {error: 'No tenés permiso para realizar esta operación.'});
        assert.equal(calls.length, 1);
        assert.ok(calls[0].sql.startsWith('SELECT "id", "usuario", "rol", "version_sesion"'));
        calls.length = 0;
    }
});

test('alumnos learn whether the teacher has an address, but not the address itself', async t => {
    const calls = [];
    const disponibilidad = '1'.repeat(336);
    const {request} = await start(t, async (sql, values) => {
        calls.push({sql, values});
        if (sql.startsWith('SELECT "id", "usuario", "rol", "version_sesion"')) {
            return {rows: [{...user, rol: 'alumno'}], rowCount: 1};
        }
        if (esConsultaModalidades(sql)) return filasModalidades('Calle 123', ['en_su_lugar', 'virtual']);
        return {rows: [{id: 'docente-1', direccion: 'Calle 123', disponibilidad}], rowCount: 1};
    });
    const response = await request('/api/alumnos/docentes/pia.rios/reserva');
    assert.equal(response.status, 200);
    // la dirección es un dato personal: se ve recién con la clase aceptada; y cómo da clases
    // la zona sí: es lo que el alumno ve antes de reservar
    assert.deepEqual(await response.json(), {tieneDireccion: true, disponibilidad, modalidades: ['en_su_lugar', 'virtual'], zona: 'Palermo, CABA'});
    const datos = calls.find(({sql}) => sql.includes('docente."disponibilidad" AS disponibilidad'));
    assert.deepEqual(datos.values, ['pia.rios']);
    assert.match(datos.sql, /docente\."direccion" AS direccion/);
    assert.deepEqual(calls.find(({sql}) => esConsultaModalidades(sql)).values, ['docente-1']);
});

test('only friends without overlapping active classes or pending invitations are listed', async t => {
    const fechaInicio = hoy().add({days: 1});
    const amigos = [
        {id: 'amiga-ocupada', usuario: 'luna', nombre: 'Luna', apellido: 'Amiga'},
        {id: 'amiga-libre', usuario: 'mara', nombre: 'Mara', apellido: 'Libre'},
    ];
    const calls = [];
    const {request} = await start(t, async (sql, values) => {
        calls.push({sql, values});
        if (sql.startsWith('SELECT "id", "usuario", "rol", "version_sesion"')) {
            return {rows: [{...user, rol: 'alumno'}], rowCount: 1};
        }
        if (sql.includes('FROM "ssot"."amistades" AS amistad')) return {rows: amigos, rowCount: amigos.length};
        if (sql.includes('FROM "ssot"."participantes" AS participante')) {
            return {rows: [{
                alumno: 'amiga-ocupada', estado: 'pendiente',
                fechaInicio: fechaInicio.add({weeks: 1}).toString(),
                horaInicio: '18:30', horaFin: '19:30', intervalo: 3, repeticiones: null, cancelaciones: [],
            }], rowCount: 1};
        }
        throw new Error(`Consulta inesperada: ${sql}`);
    });
    const response = await request('/api/alumnos/amistades/disponibles', 'POST', {
        docenteUsuario: 'pia.rios', materia: 'Álgebra', fechaInicio: fechaInicio.toString(),
        horaInicio: '18:00', duracionMinutos: 60,
        periodicidad: {intervaloSemanas: 2, repeticiones: 4}, presencial: false, ubicacion: null,
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
        amigos: [{usuario: 'mara', nombre: 'Mara', apellido: 'Libre'}],
    });
    const consultaReglas = calls.find(({sql}) => sql.includes('FROM "ssot"."participantes" AS participante'));
    assert.deepEqual(consultaReglas.values, [['amiga-ocupada', 'amiga-libre']]);
    assert.match(consultaReglas.sql, /participante\."estado" IN \('aceptado', 'pendiente'\)/);
    assert.match(consultaReglas.sql, /clase\."estado" IN \('aceptada', 'pendiente'\)/);
    assert.equal(calls.filter(({sql}) => sql.includes('FROM "ssot"."participantes" AS participante')).length, 1);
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
                if (esConsultaModalidades(sql)) return filasModalidades();
                if (sql.includes('FOR UPDATE OF docente')) {
                    return {rows: [{id: 'docente-1', direccion: null, disponibilidad}], rowCount: 1};
                }
                if (sql.includes('FOR UPDATE OF alumno')) {
                    return {rows: values[0].map(id => ({id})), rowCount: values[0].length};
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

test('class reservation adds accepted friends as pending participants and rejects invalid invite lists', async t => {
    const fecha = hoy().add({days: 1});
    const disponibilidad = mascaraHorario(fecha.dayOfWeek - 1, 36, 2);
    const requestBody = {
        docenteUsuario: 'pia.rios', materia: 'Álgebra', fechaInicio: fecha.toString(), horaInicio: '18:00',
        duracionMinutos: 60, periodicidad: {intervaloSemanas: 1, repeticiones: 1},
        presencial: false, ubicacion: null, invitados: ['Luna.Amiga'],
    };
    async function reservar(amigos, cambios = {}, reglasAlumnos = []) {
        const statements = [];
        let conexiones = 0;
        const connect = async () => {
            conexiones++;
            return {
                async query(sql, values) {
                    statements.push({sql, values});
                    if (esConsultaModalidades(sql)) return filasModalidades();
                    if (sql.includes('FOR UPDATE OF docente')) return {rows: [{id: 'docente-1', direccion: null, disponibilidad}], rowCount: 1};
                    if (sql.includes('FOR UPDATE OF alumno')) return {rows: values[0].map(id => ({id})), rowCount: values[0].length};
                    if (sql.startsWith('SELECT 1 FROM "ssot"."dictados"')) return {rows: [{}], rowCount: 1};
                    if (sql.includes('FOR UPDATE OF alumno')) {
                        return {rows: values[0].map(id => ({id})), rowCount: values[0].length};
                    }
                    if (sql.includes('FROM "ssot"."participantes" AS participante')) {
                        return {rows: reglasAlumnos, rowCount: reglasAlumnos.length};
                    }
                    if (sql.includes('AS "fechaInicio"')) return {rows: [], rowCount: 0};
                    if (sql.includes('FOR SHARE OF amistad')) return {rows: amigos, rowCount: amigos.length};
                    return {rows: [], rowCount: 1};
                },
                release() {},
            };
        };
        const {request} = await start(t, async sql => {
            if (sql.startsWith('SELECT "id", "usuario", "rol", "version_sesion"')) {
                return {rows: [{...user, rol: 'alumno'}], rowCount: 1};
            }
            throw new Error(`Consulta inesperada fuera de la transacción: ${sql}`);
        }, connect);
        const response = await request('/api/alumnos/reservas', 'POST', {...requestBody, ...cambios});
        return {response, statements, get conexiones() { return conexiones; }};
    }

    const aceptada = await reservar([{id: 'amiga-id', usuario: 'luna.amiga'}]);
    assert.equal(aceptada.response.status, 201, JSON.stringify(await aceptada.response.clone().json()));
    const comprobacionAmistad = aceptada.statements.find(({sql}) => sql.includes('FOR SHARE OF amistad'));
    assert.ok(comprobacionAmistad);
    assert.deepEqual(comprobacionAmistad.values, ['alumno-id', ['luna.amiga'], 'aceptada']);
    assert.match(comprobacionAmistad.sql, /amistad\."estado" = \$3/);
    assert.match(comprobacionAmistad.sql, /ANY\(\$2::text\[\]\)/);
    const filasParticipantes = aceptada.statements.filter(({sql}) => sql.startsWith('INSERT INTO "ssot"."participantes"'));
    assert.equal(filasParticipantes.length, 2);
    assert.ok(filasParticipantes.some(({values}) => values.includes('alumno-id') && values.includes('aceptado')));
    assert.ok(filasParticipantes.some(({values}) => values.includes('amiga-id') && values.includes('pendiente')));
    assert.equal(aceptada.statements.at(-1).sql, 'COMMIT');

    const ocupada = await reservar([{id: 'amiga-id', usuario: 'luna.amiga'}], {}, [{
        alumno: 'amiga-id', estado: 'pendiente', fechaInicio: fecha.toString(),
        horaInicio: '18:30', horaFin: '19:00', intervalo: 1, repeticiones: null, cancelaciones: [],
    }]);
    assert.equal(ocupada.response.status, 409);
    assert.match((await ocupada.response.json()).error, /invitación pendiente/);
    assert.ok(!ocupada.statements.some(({sql}) => sql.startsWith('INSERT INTO')));
    assert.equal(ocupada.statements.at(-1).sql, 'ROLLBACK');

    // quien pide puede tener otra solicitud pendiente en ese horario (gana la primera que se acepte),
    // pero no una clase ya aceptada
    const reglaPropia = {alumno: 'alumno-id', fechaInicio: fecha.toString(), horaInicio: '18:00', horaFin: '19:00',
        intervalo: 1, repeticiones: null, cancelaciones: []};
    const conPendiente = await reservar([], {invitados: []}, [{...reglaPropia, estado: 'pendiente'}]);
    assert.equal(conPendiente.response.status, 201, JSON.stringify(await conPendiente.response.clone().json()));
    const conAceptada = await reservar([], {invitados: []}, [{...reglaPropia, estado: 'aceptada'}]);
    assert.equal(conAceptada.response.status, 409);
    assert.deepEqual(await conAceptada.response.json(), {error: 'Ya tenés una clase aceptada en ese horario.'});
    assert.ok(!conAceptada.statements.some(({sql}) => sql.startsWith('INSERT INTO')));
    assert.equal(conAceptada.statements.at(-1).sql, 'ROLLBACK');

    const noEsAmiga = await reservar([]);
    assert.equal(noEsAmiga.response.status, 400);
    assert.deepEqual(await noEsAmiga.response.json(), {error: 'Solo podés invitar a alumnos que sean tus amigos.'});
    assert.ok(!noEsAmiga.statements.some(({sql}) => sql.startsWith('INSERT INTO')));
    assert.equal(noEsAmiga.statements.at(-1).sql, 'ROLLBACK');

    for (const invitados of [null, Array.from({length: 101}, (_, index) => `persona${index}`), ['Luna.Amiga', 'luna.amiga']]) {
        const invalida = await reservar([], {invitados});
        assert.equal(invalida.response.status, 400);
        assert.equal(invalida.conexiones, 0);
    }
    const duplicada = await reservar([], {invitados: ['Luna.Amiga', 'luna.amiga']});
    assert.deepEqual(await duplicada.response.json(), {error: 'No se puede invitar dos veces al mismo amigo.'});
    const nula = await reservar([], {invitados: null});
    assert.deepEqual(await nula.response.json(), {error: 'Se pueden invitar hasta 100 amigos.'});
});

test('students can list pending invitations and answer only their own pending participant row', async t => {
    const calls = [];
    const invitation = {
        clase: 'class-1', materia: 'Álgebra', docenteUsuario: 'pia.rios', docenteNombre: 'Pía',
        docenteApellido: 'Ríos', fechaInicio: hoy().add({days: 1}).toString(), horaInicio: '18:00:00',
        horaFin: '19:00:00', intervalo: 2, repeticiones: 4,
    };
    let claseRowCount = 1;
    let updateRowCount = 1;
    let activos = [{alumno: 'quien-pidio', estado: 'aceptado'}];
    const escritos = [];
    const connect = async () => ({
        async query(sql, values) {
            calls.push({sql, values});
            if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) return {rows: [], rowCount: 0};
            if (sql.includes('FOR UPDATE OF alumno')) return {rows: values[0].map(id => ({id})), rowCount: values[0].length};
            if (sql.startsWith('SELECT 1 FROM "ssot"."clases"')) return {rows: [], rowCount: claseRowCount};
            if (sql.startsWith('SELECT "alumno" AS alumno')) return {rows: activos, rowCount: activos.length};
            // la invitación sigue pendiente mientras updateRowCount lo diga
            const cambio = responderCambio(sql, values, {escritos, filas: {
                participantes: ([clase, alumno]) => updateRowCount ? [filaCompleta.participantes({clase, alumno, estado: 'pendiente'})] : [],
                clases: ([id]) => [filaCompleta.clases({id})],
            }});
            if (cambio) return cambio;
            // ¿quedó armado el grupo? Si queda alguien aceptado, sí: se avisa al docente
            if (sql.includes('AS pendiente')) {
                const armada = activos.length ? [{docente: 'docente-1', alumno: activos[0].alumno}] : [];
                return {rows: armada, rowCount: armada.length};
            }
            if (sql.startsWith('INSERT INTO "ssot"."avisos"')) return {rows: [], rowCount: 1};
            throw new Error(`Consulta inesperada en la transacción: ${sql}`);
        },
        release() {},
    });
    const {request} = await start(t, async (sql, values) => {
        calls.push({sql, values});
        if (sql.startsWith('SELECT "id", "usuario", "rol", "version_sesion"')) {
            return {rows: [{...user, rol: 'alumno'}], rowCount: 1};
        }
        if (sql.startsWith('SELECT clase.')) return {rows: [invitation], rowCount: 1};
        throw new Error(`Consulta inesperada: ${sql}`);
    }, connect);

    const pendientes = await request('/api/alumnos/invitaciones');
    assert.equal(pendientes.status, 200);
    assert.deepEqual(await pendientes.json(), {invitaciones: [invitation]});
    const consulta = calls.find(({sql}) => sql.startsWith('SELECT clase.'));
    assert.ok(consulta);
    assert.deepEqual(consulta.values, ['alumno-id']);
    assert.match(consulta.sql, /participante\."estado" = 'pendiente'/);
    // solo las de solicitudes que siguen pendientes
    assert.match(consulta.sql, /clase\."estado" = 'pendiente'/);
    assert.match(consulta.sql, /dictado\."docente" = docente\."id"/);
    assert.match(consulta.sql, /clase\."docente" = dictado\."docente" AND clase\."materia" = dictado\."materia"/);
    assert.match(consulta.sql, /docente\."id" = usuario\."id" AND docente\."rol" = usuario\."rol"/);

    for (const estado of ['aceptado', 'rechazado']) {
        calls.length = 0;
        escritos.length = 0;
        const respuesta = await request('/api/alumnos/invitaciones/class-1', 'PUT', {estado});
        assert.equal(respuesta.status, 204);
        // primero el alumno y después la clase: el orden de bloqueos de participaciones.ts
        const bloqueoAlumno = calls.findIndex(({sql}) => sql.includes('FOR UPDATE OF alumno'));
        const bloqueoClase = calls.findIndex(({sql}) => sql.startsWith('SELECT 1 FROM "ssot"."clases"'));
        assert.ok(bloqueoAlumno >= 0 && bloqueoAlumno < bloqueoClase);
        assert.match(calls[bloqueoClase].sql, /"estado" = 'pendiente' FOR UPDATE$/);
        const lectura = calls.find(({sql}) => sql.startsWith('SELECT to_jsonb(fila) AS fila FROM "ssot"."participantes"'));
        assert.match(lectura.sql, /fila\."clase" = \$1 AND fila\."alumno" = \$2 AND fila\."estado" = 'pendiente'/);
        assert.deepEqual(lectura.values, ['class-1', 'alumno-id']);
        assert.deepEqual(escritos, [{tabla: 'participantes', clave: {clase: 'class-1', alumno: 'alumno-id'}, cambios: {estado}}]);
        // queda quien la pidió: la solicitud no se cierra
        // el grupo respondió: el docente recibe el aviso de la solicitud
        const aviso = calls.find(({sql}) => sql.startsWith('INSERT INTO "ssot"."avisos"'));
        assert.ok(aviso);
        assert.ok(aviso.values.includes('docente-1') && aviso.values.includes('solicitud'));
        assert.equal(calls.at(-1).sql, 'COMMIT');
    }

    // el último que quedaba rechaza: la solicitud se queda sin nadie y se retira
    activos = [];
    calls.length = 0;
    escritos.length = 0;
    const ultima = await request('/api/alumnos/invitaciones/class-1', 'PUT', {estado: 'rechazado'});
    assert.equal(ultima.status, 204);
    const cierre = escritos.find(({tabla}) => tabla === 'clases');
    assert.deepEqual(cierre, {tabla: 'clases', clave: {id: 'class-1'},
        cambios: {estado: 'retirada', motivo_cancelacion: 'Todos los alumnos se bajaron de la solicitud.', causa_cierre: 'bajas'}});
    activos = [{alumno: 'quien-pidio', estado: 'aceptado'}];

    calls.length = 0;
    const invalida = await request('/api/alumnos/invitaciones/class-1', 'PUT', {estado: 'baja'});
    assert.equal(invalida.status, 400);
    assert.equal(calls.filter(({sql}) => sql.startsWith('UPDATE')).length, 0);

    updateRowCount = 0;
    const respondida = await request('/api/alumnos/invitaciones/class-1', 'PUT', {estado: 'aceptado'});
    assert.equal(respondida.status, 409);
    assert.equal(calls.at(-1).sql, 'ROLLBACK');

    updateRowCount = 1;
    claseRowCount = 0;
    const cerrada = await request('/api/alumnos/invitaciones/class-1', 'PUT', {estado: 'aceptado'});
    assert.equal(cerrada.status, 409);
    assert.deepEqual(await cerrada.json(), {error: 'Esa invitación ya no está pendiente.'});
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
        fechaHoy: hoy().toString(), semanasVisibles: 2, frecuenciasSemanas: [1, 2, 3, 4], largoBusqueda: 64,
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
    assert.deepEqual(search.values, [disponibilidad, 3, [], null, []]);
    const classRules = calls.find(({sql}) => sql.includes('AS "fechaInicio"'));
    assert.ok(classRules);
    assert.match(classRules.sql, /IN \('aceptada', 'pendiente'\)/);
    assert.deepEqual(classRules.values, [['docente-1']]);

    const filteredQuery = new URLSearchParams({
        fechaInicio, disponibilidad, duracion: '90', intervaloSemanas: '4', repeticiones: '8',
    });
    filteredQuery.append('materia', 'Álgebra');
    filteredQuery.append('materia', 'Física');
    const filtered = await request(`/api/alumnos/docentes/horarios?${filteredQuery}`);
    assert.equal(filtered.status, 200);
    const filteredSearch = calls.filter(({sql}) => sql.includes('WITH candidatos AS')).at(-1);
    assert.ok(filteredSearch);
    assert.deepEqual(filteredSearch.values, [disponibilidad, 3, ['Álgebra', 'Física'], null, []]);

    // desde el perfil de un docente: la búsqueda se limita a él, leído como se guarda su usuario
    filteredQuery.set('docente', 'Pia.Rios');
    assert.equal((await request(`/api/alumnos/docentes/horarios?${filteredQuery}`)).status, 200);
    const soloDocente = calls.filter(({sql}) => sql.includes('WITH candidatos AS')).at(-1);
    assert.match(soloDocente.sql, /\(\$4::text IS NULL OR usuario\."usuario" = \$4::text\)/);
    assert.deepEqual(soloDocente.values, [disponibilidad, 3, ['Álgebra', 'Física'], 'pia.rios', []]);
    filteredQuery.delete('docente');

    // por modalidad: los que ofrecen alguna de las elegidas; "en su lugar" solo con dirección
    filteredQuery.append('modalidad', 'en_su_lugar');
    filteredQuery.append('modalidad', 'virtual');
    assert.equal((await request(`/api/alumnos/docentes/horarios?${filteredQuery}`)).status, 200);
    const porModalidad = calls.filter(({sql}) => sql.includes('WITH candidatos AS')).at(-1);
    assert.deepEqual(porModalidad.values.at(-1), ['en_su_lugar', 'virtual']);
    assert.match(porModalidad.sql, /cardinality\(\$5::text\[\]\) = 0 OR EXISTS \(SELECT 1 FROM "ssot"\."modalidades" AS ofrecida WHERE ofrecida\."docente" = docente\."id"/);
    assert.match(porModalidad.sql, /ofrecida\."modalidad" <> 'en_su_lugar' OR btrim\(coalesce\(docente\."direccion", ''\)\) <> ''/);
    filteredQuery.set('modalidad', 'teletransporte');
    assert.equal((await request(`/api/alumnos/docentes/horarios?${filteredQuery}`)).status, 400);
    filteredQuery.delete('modalidad');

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
    for (const [intervaloSemanas, repeticiones] of [['0', '8'], ['5', '8'], ['2', '0'], ['2', 'infinito']]) {
        const invalidPeriodQuery = new URLSearchParams({
            fechaInicio, disponibilidad, duracion: '90', intervaloSemanas, repeticiones,
        });
        const invalidPeriod = await request(`/api/alumnos/docentes/horarios?${invalidPeriodQuery}`);
        assert.equal(invalidPeriod.status, 400);
    }
    // las dos búsquedas válidas de arriba, la de un solo docente y la por modalidad; las inválidas no llegan a la base
    assert.equal(calls.filter(({sql}) => sql.includes('WITH candidatos AS')).length, 4);

    const emptyQuery = new URLSearchParams({
        fechaInicio, disponibilidad: '0'.repeat(336), duracion: '30', intervaloSemanas: '1', repeticiones: 'null',
    });
    const empty = await request(`/api/alumnos/docentes/horarios?${emptyQuery}`);
    assert.equal(empty.status, 200);
    assert.deepEqual(await empty.json(), {docentes: []});
    assert.equal(calls.filter(({sql}) => sql.includes('WITH candidatos AS')).length, 4);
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
async function reservarSinChoques(t, cambios, {direccionDocente = null, ofrece = undefined} = {}) {
    const fecha = hoy().add({days: 1});
    const disponibilidad = mascaraHorario(fecha.dayOfWeek - 1, 36, 2);
    const statements = [];
    const connect = async () => ({
        async query(sql, values) {
            statements.push({sql, values});
            if (esConsultaModalidades(sql)) return filasModalidades(direccionDocente, ofrece);
            if (sql.includes('FOR UPDATE OF docente')) return {rows: [{id: 'docente-1', direccion: direccionDocente, disponibilidad}], rowCount: 1};
            if (sql.includes('FOR UPDATE OF alumno')) return {rows: values[0].map(id => ({id})), rowCount: values[0].length};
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

test('a class at the teacher place is stored without the address: the teacher adds it when accepting', async t => {
    // presencial sin dirección es en el lugar del docente (system.ts, clase.ubicacion)
    const enSuLugar = {presencial: true, ubicacion: null};
    const creada = await reservarSinChoques(t, enSuLugar, {direccionDocente: 'Av. Siempre Viva 742'});
    assert.equal(creada.response.status, 201);
    const insercion = creada.statements.find(({sql}) => sql.startsWith('INSERT INTO "ssot"."clases"'));
    assert.ok(!insercion.values.includes('Av. Siempre Viva 742'));
    assert.match(insercion.sql, /"ubicacion"/);
    assert.ok(insercion.values.includes(null));

    // pero el docente tiene que tener una dirección
    const sinDireccion = await reservarSinChoques(t, enSuLugar);
    assert.equal(sinDireccion.response.status, 409);
    assert.match((await sinDireccion.response.json()).error, /no tiene una dirección/);
    assert.equal(sinDireccion.statements.at(-1).sql, 'ROLLBACK');
});

test('a reservation is only of a modality the teacher offers', async t => {
    const propuesta = {presencial: true, ubicacion: 'Mi casa 1'};
    const soloVirtual = await reservarSinChoques(t, propuesta, {ofrece: ['virtual']});
    assert.equal(soloVirtual.response.status, 409);
    assert.match((await soloVirtual.response.json()).error, /no da clases de esa forma/);
    assert.ok(!soloVirtual.statements.some(({sql}) => sql.startsWith('INSERT')));
    assert.equal(soloVirtual.statements.at(-1).sql, 'ROLLBACK');

    assert.equal((await reservarSinChoques(t, propuesta, {ofrece: ['a_domicilio']})).response.status, 201);
    assert.equal((await reservarSinChoques(t, {presencial: false, ubicacion: null}, {ofrece: ['a_domicilio']})).response.status, 409);
    // en su lugar lo ofrece, pero sin dirección no se puede
    assert.equal((await reservarSinChoques(t, {presencial: true, ubicacion: null}, {ofrece: ['en_su_lugar']})).response.status, 409);
    assert.equal((await reservarSinChoques(t, {presencial: true, ubicacion: null}, {ofrece: ['en_su_lugar'], direccionDocente: 'Calle 1'})).response.status, 201);
});

test('the class of a reservation is validated by the SSOT and its problems name the field', async t => {
    // una dirección en blanco: lo dice el validador ubicacionSegunModalidad, no una regla de la reserva
    const presencial = await reservarSinChoques(t, {presencial: true, ubicacion: '   '});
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

    const frecuenciaInvalida = await reservarSinChoques(t, {
        periodicidad: {intervaloSemanas: 5, repeticiones: 1},
    });
    assert.equal(frecuenciaInvalida.response.status, 400);
    assert.deepEqual(await frecuenciaInvalida.response.json(), {error: 'Frecuencia de repetición inválida.'});
    assert.equal(frecuenciaInvalida.statements.length, 0);

    const cadaCuatroSemanas = await reservarSinChoques(t, {
        periodicidad: {intervaloSemanas: 4, repeticiones: 2},
    });
    assert.equal(cadaCuatroSemanas.response.status, 201);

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
