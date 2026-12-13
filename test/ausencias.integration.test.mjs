/* Ausencias a repeticiones de una clase aceptada, contra PostgreSQL: el alumno falta a una fecha o a
   un rango, la clase sigue para los demás, si nadie va esa fecha se cancela, el hueco le queda libre
   para otra clase y, si lo usa, no puede volver a esa fecha. */
import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import {Temporal} from '@js-temporal/polyfill';
import {createAuthentication} from '../dist/backend/auth.js';
import {completarModalidades} from '../dist/backend/modalidades.js';
import {registerDocenteSearchApi} from '../dist/backend/busqueda-docentes.js';
import {registerDocenteClassesApi} from '../dist/backend/clases-docentes.js';
import {registerAlumnoClassesApi} from '../dist/backend/clases-alumnos.js';
import {registerAvisosClasesApi} from '../dist/backend/avisos-clases.js';
import {ocurrenciasEntre, ocurrenciaValida} from '../dist/backend/ocurrencias.js';
import {slotsPorDia, slotsPorSemana, zonaHoraria} from '../dist/backend/value-types.js';
import {withTestDatabase} from './helpers/database.mjs';

const secret = 'integration-test-secret-with-at-least-32-bytes';
const juan = {id: '00000000-0000-4000-8000-000000000001', usuario: 'juan', nombre: 'Juan', apellido: 'Pérez', rol: 'alumno', version_sesion: 'v1'};
const ana = {id: '00000000-0000-4000-8000-000000000002', usuario: 'ana', nombre: 'Ana', apellido: 'Gómez', rol: 'alumno', version_sesion: 'v1'};
const docenteA = {id: '00000000-0000-4000-8000-000000000003', usuario: 'pia.rios', nombre: 'Pía', apellido: 'Ríos', rol: 'docente', version_sesion: 'v1'};
const docenteB = {id: '00000000-0000-4000-8000-000000000004', usuario: 'leo.diaz', nombre: 'Leo', apellido: 'Díaz', rol: 'docente', version_sesion: 'v1'};
const algebra = '00000000-0000-4000-8000-0000000000a1';

test('occurrence dates accept only real weekly class dates', () => {
    const regla = {fechaInicio: '2026-12-07', intervalo: 1, repeticiones: 4};
    const desde = Temporal.PlainDate.from('2026-12-06');
    const hasta = Temporal.PlainDate.from('2026-12-08');

    assert.deepEqual(ocurrenciasEntre(regla, desde, hasta), ['2026-12-07']);
    assert.equal(ocurrenciaValida(regla, Temporal.PlainDate.from('2026-12-07')), true);
    assert.equal(ocurrenciaValida(regla, Temporal.PlainDate.from('2026-12-06')), false);
    assert.equal(ocurrenciaValida(regla, Temporal.PlainDate.from('2026-12-08')), false);
});

test('PostgreSQL: a student skips one date or a range, nobody left cancels the date, and a freed slot cannot be taken back', {timeout: 30000}, async () => {
    await withTestDatabase(async ({pool}) => {
        // Álgebra, aceptada, con Juan y Ana: cuatro encuentros semanales desde mañana, de 18 a 18:30
        const hoy = Temporal.Now.plainDateISO(zonaHoraria);
        const [d0, d1, d2, d3] = [1, 8, 15, 22].map(dias => hoy.add({days: dias}).toString());
        const disponibilidad = [...'0'.repeat(slotsPorSemana)];
        disponibilidad[(hoy.add({days: 1}).dayOfWeek - 1) * slotsPorDia + 36] = '1';

        for (const user of [juan, ana, docenteA, docenteB]) {
            await pool.query(
                `INSERT INTO ssot.usuarios (id, usuario, nombre, apellido, rol, contrasena_hash, recuperacion_hashes, version_sesion) ` +
                `VALUES ($1, $2, $3, $4, $5, 'test-hash', '[]', $6)`,
                [user.id, user.usuario, user.nombre, user.apellido, user.rol, user.version_sesion],
            );
        }
        for (const alumno of [juan, ana]) {
            await pool.query('INSERT INTO ssot.alumnos (id, rol, nivel_academico) VALUES ($1, $2, NULL)', [alumno.id, alumno.rol]);
        }
        for (const [docente, materia] of [[docenteA, 'Álgebra'], [docenteB, 'Física']]) {
            await pool.query(
                'INSERT INTO ssot.docentes (id, rol, disponibilidad, descripcion, direccion) VALUES ($1, $2, $3, NULL, NULL)',
                [docente.id, docente.rol, disponibilidad.join('')],
            );
            await pool.query('INSERT INTO ssot.materias (materia) VALUES ($1)', [materia]);
            await pool.query('INSERT INTO ssot.dictados (docente, materia) VALUES ($1, $2)', [docente.id, materia]);
        }
        await pool.query(
            `INSERT INTO ssot.clases (id, docente, materia, presencial, ubicacion, estado, motivo_cancelacion) ` +
            `VALUES ($1, $2, 'Álgebra', false, 'https://meet.ejemplo.com/algebra', 'aceptada', NULL)`,
            [algebra, docenteA.id],
        );
        await pool.query(
            `INSERT INTO ssot.reglas_horarias (clase, fecha_inicio, hora_inicio, hora_fin, intervalo, repeticiones) ` +
            `VALUES ($1, $2, '18:00', '18:30', 1, 4)`,
            [algebra, d0],
        );
        for (const alumno of [juan, ana]) {
            await pool.query(`INSERT INTO ssot.participantes (clase, alumno, estado) VALUES ($1, $2, 'aceptado')`, [algebra, alumno.id]);
        }

        // lo que hace el arranque: los docentes ofrecen todas las modalidades que pueden (modalidades.ts)
        await completarModalidades(pool);
        const app = express();
        const auth = createAuthentication(pool, secret);
        registerAlumnoClassesApi(app, pool, auth);
        registerAvisosClasesApi(app, pool, auth);
        registerDocenteSearchApi(app, pool, auth);
        registerDocenteClassesApi(app, pool, auth);
        const server = await new Promise(resolve => {
            const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
        });
        try {
            const base = `http://127.0.0.1:${server.address().port}`;
            const tokens = new Map(await Promise.all([juan, ana, docenteA, docenteB].map(async user => [
                user.usuario, (await auth.issueToken(user)).token,
            ])));
            const request = (path, method, body, usuario) => fetch(base + path, {
                method,
                headers: {'Content-Type': 'application/json', Authorization: `Bearer ${tokens.get(usuario)}`},
                ...(body === undefined ? {} : {body: JSON.stringify(body)}),
            });
            const faltar = (usuario, desde, hasta, clase = algebra) =>
                request(`/api/alumnos/clases/${clase}/ausencias`, 'POST', {desde, hasta, motivo: 'Viaje'}, usuario);
            const volver = (usuario, fecha) => request(`/api/alumnos/clases/${algebra}/ausencias/${fecha}`, 'DELETE', undefined, usuario);
            const ausenciasDe = async alumno => (await pool.query(
                'SELECT fecha::text AS fecha FROM ssot.ausencias WHERE clase = $1 AND alumno = $2 ORDER BY fecha', [algebra, alumno.id],
            )).rows.map(row => row.fecha);
            const avisosDe = async usuario => {
                const response = await request('/api/clases/avisos', 'GET', undefined, usuario);
                assert.equal(response.status, 200, await response.clone().text());
                return (await response.json()).avisos.map(({motivo, alumnoUsuario, desde, hasta}) => ({motivo, alumnoUsuario, desde, hasta}));
            };
            const reservarFisica = (usuario, fecha) => request('/api/alumnos/reservas', 'POST', {
                docenteUsuario: docenteB.usuario, materia: 'Física', fechaInicio: fecha, horaInicio: '18:00',
                duracionMinutos: 30, periodicidad: {intervaloSemanas: 1, repeticiones: 1},
                presencial: false, ubicacion: null, invitados: [],
            }, usuario);

            // Juan falta a tres fechas: la clase sigue, y a Ana y a la docente les llega un aviso con el rango
            const rango = await faltar(juan.usuario, d0, d2);
            assert.equal(rango.status, 201, await rango.clone().text());
            assert.deepEqual(await rango.json(), {fechas: [d0, d1, d2], canceladas: []});
            assert.deepEqual(await ausenciasDe(juan), [d0, d1, d2]);
            assert.deepEqual(await avisosDe(ana.usuario), [{motivo: 'ausencia', alumnoUsuario: juan.usuario, desde: d0, hasta: d2}]);
            assert.deepEqual(await avisosDe(docenteA.usuario), [{motivo: 'ausencia', alumnoUsuario: juan.usuario, desde: d0, hasta: d2}]);
            assert.deepEqual(await avisosDe(juan.usuario), []);
            // las mismas fechas otra vez: no hay nada nuevo
            assert.equal((await faltar(juan.usuario, d0, d2)).status, 400);

            // Ana también falta a la primera: nadie va, esa fecha se cancela y se le avisa a la docente
            const ultima = await faltar(ana.usuario, d0, d0);
            assert.equal(ultima.status, 201, await ultima.clone().text());
            assert.deepEqual(await ultima.json(), {fechas: [d0], canceladas: [d0]});
            assert.deepEqual((await pool.query(
                'SELECT fecha::text AS fecha, motivo, cancelada_por FROM ssot.cancelaciones WHERE clase = $1', [algebra],
            )).rows, [{fecha: d0, motivo: 'Ningún alumno va a ir a esta repetición.', cancelada_por: ana.id}]);
            assert.deepEqual((await avisosDe(docenteA.usuario)).slice(1).sort((x, y) => x.motivo.localeCompare(y.motivo)), [
                {motivo: 'ausencia', alumnoUsuario: ana.usuario, desde: d0, hasta: d0},
                {motivo: 'sin_alumnos', alumnoUsuario: ana.usuario, desde: d0, hasta: d0},
            ]);
            assert.deepEqual(await avisosDe(juan.usuario), [{motivo: 'ausencia', alumnoUsuario: ana.usuario, desde: d0, hasta: d0}]);

            // la docente ve en su clase quién falta cada fecha
            const clasesDocente = await request('/api/docentes/clases', 'GET', undefined, docenteA.usuario);
            assert.equal(clasesDocente.status, 200, await clasesDocente.clone().text());
            const [claseDocente] = (await clasesDocente.json()).clases;
            assert.deepEqual(claseDocente.horarios[0].ausencias.map(({fecha, nombre}) => ({fecha, nombre})), [
                {fecha: d0, nombre: ana.nombre}, {fecha: d0, nombre: juan.nombre},
                {fecha: d1, nombre: juan.nombre}, {fecha: d2, nombre: juan.nombre},
            ]);
            assert.deepEqual(claseDocente.horarios[0].ausencias[0], {fecha: d0, alumno: ana.id, nombre: ana.nombre, apellido: ana.apellido, motivo: 'Viaje'});

            // Juan ve sus fechas: a cuáles falta y cuál se canceló
            const clasesJuan = await request('/api/alumnos/clases', 'GET', undefined, juan.usuario);
            const [vista] = (await clasesJuan.json()).clases;
            assert.equal(vista.estado, 'aceptada');
            assert.deepEqual(vista.horarios.map(({ausencias, cancelaciones}) => ({ausencias, cancelaciones})),
                [{ausencias: [d0, d1, d2], cancelaciones: [d0]}]);

            // el hueco le queda libre a Juan, no a Ana, que sí va ese día
            const ocupada = await reservarFisica(ana.usuario, d1);
            assert.equal(ocupada.status, 409);
            assert.deepEqual(await ocupada.json(), {error: 'Ya tenés una clase aceptada en ese horario.'});
            const enElHueco = await reservarFisica(juan.usuario, d1);
            assert.equal(enElHueco.status, 201, await enElHueco.clone().text());
            const fisica = (await enElHueco.json()).clase;

            // volver a una fecha: no si la usó para otra cosa, no si se canceló, sí en otro caso
            const usada = await volver(juan.usuario, d1);
            assert.equal(usada.status, 409);
            assert.deepEqual(await usada.json(), {error: 'Ese horario ya lo usás en otra clase o solicitud.'});
            const cancelada = await volver(juan.usuario, d0);
            assert.equal(cancelada.status, 409);
            assert.deepEqual(await cancelada.json(), {error: 'Esa repetición se canceló.'});
            assert.equal((await volver(juan.usuario, d2)).status, 204);
            assert.deepEqual(await ausenciasDe(juan), [d0, d1]);
            assert.equal((await volver(juan.usuario, d2)).status, 404);

            // solo a clases aceptadas, de las que participa, y desde hoy
            assert.equal((await faltar(juan.usuario, d1, d1, fisica)).status, 409);
            assert.equal((await faltar(docenteB.usuario, d1, d1)).status, 403);
            assert.equal((await faltar(juan.usuario, hoy.subtract({days: 1}).toString(), d1)).status, 400);
            assert.equal((await faltar(juan.usuario, d3, d1)).status, 400);
            assert.equal((await faltar(juan.usuario, d0, hoy.add({weeks: 60}).toString())).status, 400);

            // una clase de un solo encuentro con un solo alumno: si falta, no queda nada y se cancela entera,
            // con la causa como dato del SSOT (causa_cierre), no como frase del motivo
            const corta = 'clase-corta';
            await pool.query(
                `INSERT INTO ssot.clases (id, docente, materia, presencial, ubicacion, estado, motivo_cancelacion, causa_cierre) ` +
                `VALUES ($1, $2, 'Álgebra', false, 'https://meet.ejemplo.com/corta', 'aceptada', NULL, NULL)`,
                [corta, docenteA.id],
            );
            await pool.query(
                `INSERT INTO ssot.reglas_horarias (clase, fecha_inicio, hora_inicio, hora_fin, intervalo, repeticiones) ` +
                `VALUES ($1, $2, '20:00', '20:30', 1, 1)`,
                [corta, d0],
            );
            await pool.query(`INSERT INTO ssot.participantes (clase, alumno, estado) VALUES ($1, $2, 'aceptado')`, [corta, juan.id]);
            const sola = await faltar(juan.usuario, d0, d0, corta);
            assert.equal(sola.status, 201, await sola.clone().text());
            assert.deepEqual((await pool.query('SELECT estado, causa_cierre FROM ssot.clases WHERE id = $1', [corta])).rows,
                [{estado: 'cancelada', causa_cierre: 'sin_alumnos'}]);
        } finally {
            await new Promise(resolve => server.close(resolve));
        }
    });
});
