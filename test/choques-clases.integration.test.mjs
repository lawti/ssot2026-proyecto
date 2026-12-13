/* Solicitudes superpuestas y bajas, contra PostgreSQL: la primera solicitud que se acepta gana, de
   las otras sale solo ese alumno, nadie retira la clase para todos y se avisa a los involucrados. */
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
import {slotsPorDia, slotsPorSemana, zonaHoraria} from '../dist/backend/value-types.js';
import {withTestDatabase} from './helpers/database.mjs';

const secret = 'integration-test-secret-with-at-least-32-bytes';
const juan = {id: '00000000-0000-4000-8000-000000000001', usuario: 'juan', nombre: 'Juan', apellido: 'Pérez', rol: 'alumno', version_sesion: 'v1'};
const ana = {id: '00000000-0000-4000-8000-000000000002', usuario: 'ana', nombre: 'Ana', apellido: 'Gómez', rol: 'alumno', version_sesion: 'v1'};
const docenteA = {id: '00000000-0000-4000-8000-000000000003', usuario: 'pia.rios', nombre: 'Pía', apellido: 'Ríos', rol: 'docente', version_sesion: 'v1'};
const docenteB = {id: '00000000-0000-4000-8000-000000000004', usuario: 'leo.diaz', nombre: 'Leo', apellido: 'Díaz', rol: 'docente', version_sesion: 'v1'};

test('PostgreSQL: the first accepted request wins, its student leaves the overlapping one alone, and everyone is told', {timeout: 30000}, async () => {
    await withTestDatabase(async ({pool}) => {
        const fechaInicio = Temporal.Now.plainDateISO(zonaHoraria).add({days: 1});
        // los dos docentes dan clase ese día de 18 a 19
        const disponibilidad = [...'0'.repeat(slotsPorSemana)];
        disponibilidad[(fechaInicio.dayOfWeek - 1) * slotsPorDia + 36] = '1';
        disponibilidad[(fechaInicio.dayOfWeek - 1) * slotsPorDia + 37] = '1';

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
            'INSERT INTO ssot.amistades (alumno_a, alumno_b, enviada_por, estado, creada, respuesta_vista) VALUES ($1, $2, $1, $3, $4, NULL)',
            [juan.id, ana.id, 'aceptada', new Date().toISOString()],
        );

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
            const reservar = async (usuario, docente, materia, invitados = []) => request('/api/alumnos/reservas', 'POST', {
                docenteUsuario: docente.usuario, materia, fechaInicio: fechaInicio.toString(), horaInicio: '18:00',
                duracionMinutos: 30, periodicidad: {intervaloSemanas: 1, repeticiones: 1},
                presencial: false, ubicacion: null, invitados,
            }, usuario);
            const estadoDe = async (clase, alumno) => (await pool.query(
                'SELECT estado FROM ssot.participantes WHERE clase = $1 AND alumno = $2', [clase, alumno.id],
            )).rows[0]?.estado;
            const claseDe = async clase => (await pool.query(
                'SELECT estado, motivo_cancelacion, causa_cierre FROM ssot.clases WHERE id = $1', [clase],
            )).rows[0];
            const avisosDe = async usuario => {
                const response = await request('/api/clases/avisos', 'GET', undefined, usuario);
                assert.equal(response.status, 200, await response.clone().text());
                return (await response.json()).avisos;
            };

            // Ana pide Física con el docente B e invita a Juan, que acepta
            const fisica = await reservar(ana.usuario, docenteB, 'Física', [juan.usuario]);
            assert.equal(fisica.status, 201, await fisica.clone().text());
            const b = (await fisica.json()).clase;
            assert.equal((await request(`/api/alumnos/invitaciones/${b}`, 'PUT', {estado: 'aceptado'}, juan.usuario)).status, 204);

            // Juan pide además Álgebra con la docente A a la misma hora: se permite, gana la primera que se acepte
            const algebra = await reservar(juan.usuario, docenteA, 'Álgebra');
            assert.equal(algebra.status, 201, await algebra.clone().text());
            const c1 = (await algebra.json()).clase;
            const solicitudesJuan = await request('/api/alumnos/clases', 'GET', undefined, juan.usuario);
            assert.equal(solicitudesJuan.status, 200);
            const listadas = (await solicitudesJuan.json()).clases;
            assert.deepEqual(listadas.map(clase => clase.id).sort(), [b, c1].sort());
            assert.deepEqual(listadas.find(clase => clase.id === b).companeros,
                [{usuario: ana.usuario, nombre: ana.nombre, apellido: ana.apellido, estado: 'aceptado'}]);

            // un invitado no retira la clase para todos: solo se baja él, y nadie más que él
            const ajena = await request(`/api/alumnos/clases/${c1}/baja`, 'POST', {}, ana.usuario);
            assert.equal(ajena.status, 409);
            assert.equal(await estadoDe(c1, juan), 'aceptado');

            // la docente A acepta: Juan sale de Física, que sigue para Ana
            const aceptar = await request(`/api/docentes/clases/solicitudes/${c1}`, 'PUT',
                {decision: 'aceptar', ubicacion: 'https://meet.ejemplo.com/algebra'}, docenteA.usuario);
            assert.equal(aceptar.status, 204, await aceptar.clone().text());
            assert.equal((await claseDe(c1)).estado, 'aceptada');
            assert.equal(await estadoDe(b, juan), 'baja');
            assert.equal(await estadoDe(b, ana), 'aceptado');
            assert.equal((await claseDe(b)).estado, 'pendiente');

            const [avisoAna] = await avisosDe(ana.usuario);
            assert.deepEqual({...avisoAna, id: undefined}, {
                id: undefined, motivo: 'choque', clase: b, materia: 'Física', estadoClase: 'pendiente', motivoCancelacion: null,
                docenteNombre: docenteB.nombre, docenteApellido: docenteB.apellido,
                alumnoUsuario: juan.usuario, alumnoNombre: juan.nombre, alumnoApellido: juan.apellido, paraMi: false,
                desde: null, hasta: null,
            });
            const avisosJuan = await avisosDe(juan.usuario);
            // sale de Física por el choque y se entera de que Álgebra quedó aceptada
            assert.deepEqual(avisosJuan.map(({motivo, clase, paraMi}) => ({motivo, clase, paraMi})), [
                {motivo: 'choque', clase: b, paraMi: true},
                {motivo: 'aceptacion', clase: c1, paraMi: true},
            ]);
            // la docente B ya tenía el aviso de la solicitud nueva, y ahora el del choque
            assert.deepEqual((await avisosDe(docenteB.usuario)).map(({motivo, clase}) => ({motivo, clase})), [
                {motivo: 'solicitud', clase: b},
                {motivo: 'choque', clase: b},
            ]);
            // a la docente A solo le queda el aviso de la solicitud que ya aceptó
            assert.deepEqual((await avisosDe(docenteA.usuario)).map(({motivo, clase}) => ({motivo, clase})), [
                {motivo: 'solicitud', clase: c1},
            ]);

            // los avisos vistos no vuelven, y nadie marca los de otro
            assert.equal((await request('/api/clases/avisos/vistos', 'POST', {ids: [avisoAna.id]}, juan.usuario)).status, 204);
            assert.equal((await avisosDe(ana.usuario)).length, 1);
            assert.equal((await request('/api/clases/avisos/vistos', 'POST', {ids: [avisoAna.id]}, ana.usuario)).status, 204);
            assert.deepEqual(await avisosDe(ana.usuario), []);

            // Ana se baja: Física se queda sin nadie y queda retirada; al docente B le llega el aviso
            const baja = await request(`/api/alumnos/clases/${b}/baja`, 'POST', {}, ana.usuario);
            assert.equal(baja.status, 204, await baja.clone().text());
            assert.equal(await estadoDe(b, ana), 'baja');
            assert.deepEqual(await claseDe(b), {estado: 'retirada', motivo_cancelacion: 'Todos los alumnos se bajaron de la solicitud.', causa_cierre: 'bajas'});
            const avisosB = await avisosDe(docenteB.usuario);
            assert.deepEqual(avisosB.map(({motivo, alumnoUsuario, estadoClase}) => ({motivo, alumnoUsuario, estadoClase})), [
                {motivo: 'solicitud', alumnoUsuario: ana.usuario, estadoClase: 'retirada'},
                {motivo: 'choque', alumnoUsuario: juan.usuario, estadoClase: 'retirada'},
                {motivo: 'baja', alumnoUsuario: ana.usuario, estadoClase: 'retirada'},
            ]);
            // Juan ya no estaba en Física: no le llega (sigue con el del choque y el de Álgebra aceptada)
            assert.equal((await avisosDe(juan.usuario)).length, 2);
            assert.equal((await request(`/api/alumnos/clases/${b}/baja`, 'POST', {}, ana.usuario)).status, 409);

            // con Álgebra aceptada, Juan no puede pedir otra clase en ese horario
            const otra = await reservar(juan.usuario, docenteB, 'Física');
            assert.equal(otra.status, 409);
            assert.deepEqual(await otra.json(), {error: 'Ya tenés una clase aceptada en ese horario.'});
        } finally {
            await new Promise(resolve => server.close(resolve));
        }
    });
});
