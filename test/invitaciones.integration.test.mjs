import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import {Temporal} from '@js-temporal/polyfill';
import {createAuthentication} from '../dist/backend/auth.js';
import {completarModalidades} from '../dist/backend/modalidades.js';
import {registerDocenteSearchApi} from '../dist/backend/busqueda-docentes.js';
import {slotsPorDia, slotsPorSemana, zonaHoraria} from '../dist/backend/value-types.js';
import {withTestDatabase} from './helpers/database.mjs';

const secret = 'integration-test-secret-with-at-least-32-bytes';
const requester = {id: '00000000-0000-4000-8000-000000000001', usuario: 'sofia', nombre: 'Sofía', apellido: 'López', rol: 'alumno', version_sesion: 'v1'};
const invitee = {id: '00000000-0000-4000-8000-000000000002', usuario: 'luna', nombre: 'Luna', apellido: 'Amiga', rol: 'alumno', version_sesion: 'v1'};
const teacher = {id: '00000000-0000-4000-8000-000000000003', usuario: 'pia.rios', nombre: 'Pía', apellido: 'Ríos', rol: 'docente', version_sesion: 'v1'};

test('PostgreSQL: a friend becomes a pending participant and a non-friend is rejected atomically', {timeout: 30000}, async () => {
    await withTestDatabase(async ({pool}) => {
        const fechaInicio = Temporal.Now.plainDateISO(zonaHoraria).add({days: 1});
        const disponibilidad = [...'0'.repeat(slotsPorSemana)];
        disponibilidad[(fechaInicio.dayOfWeek - 1) * slotsPorDia + 36] = '1';
        disponibilidad[(fechaInicio.dayOfWeek - 1) * slotsPorDia + 37] = '1';

        for (const user of [requester, invitee, teacher]) {
            await pool.query(
                `INSERT INTO ssot.usuarios (id, usuario, nombre, apellido, rol, contrasena_hash, recuperacion_hashes, version_sesion) ` +
                `VALUES ($1, $2, $3, $4, $5, 'test-hash', '[]', $6)`,
                [user.id, user.usuario, user.nombre, user.apellido, user.rol, user.version_sesion],
            );
        }
        for (const alumno of [requester, invitee]) {
            await pool.query('INSERT INTO ssot.alumnos (id, rol, nivel_academico) VALUES ($1, $2, NULL)', [alumno.id, alumno.rol]);
        }
        await pool.query(
            'INSERT INTO ssot.docentes (id, rol, disponibilidad, descripcion, direccion) VALUES ($1, $2, $3, NULL, NULL)',
            [teacher.id, teacher.rol, disponibilidad.join('')],
        );
        await pool.query('INSERT INTO ssot.materias (materia) VALUES ($1)', ['Álgebra']);
        await pool.query('INSERT INTO ssot.dictados (docente, materia) VALUES ($1, $2)', [teacher.id, 'Álgebra']);
        await pool.query(
            'INSERT INTO ssot.amistades (alumno_a, alumno_b, enviada_por, estado, creada, respuesta_vista) VALUES ($1, $2, $1, $3, $4, NULL)',
            [requester.id, invitee.id, 'aceptada', new Date().toISOString()],
        );

        // lo que hace el arranque: los docentes ofrecen todas las modalidades que pueden (modalidades.ts)
        await completarModalidades(pool);
        const app = express();
        const auth = createAuthentication(pool, secret);
        registerDocenteSearchApi(app, pool, auth);
        const server = await new Promise(resolve => {
            const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
        });
        try {
            const base = `http://127.0.0.1:${server.address().port}`;
            const tokens = new Map(await Promise.all([requester, invitee, teacher].map(async user => [
                user.usuario, (await auth.issueToken(user)).token,
            ])));
            const request = (path, method, body, usuario) => fetch(base + path, {
                method,
                headers: {'Content-Type': 'application/json', Authorization: `Bearer ${tokens.get(usuario)}`},
                ...(body === undefined ? {} : {body: JSON.stringify(body)}),
            });

            const datosReserva = {
                docenteUsuario: teacher.usuario,
                materia: 'Álgebra',
                fechaInicio: fechaInicio.toString(),
                horaInicio: '18:00',
                duracionMinutos: 30,
                periodicidad: {intervaloSemanas: 1, repeticiones: 1},
                presencial: false,
                ubicacion: null,
            };
            const disponiblesAntes = await request('/api/alumnos/amistades/disponibles', 'POST', datosReserva, requester.usuario);
            assert.equal(disponiblesAntes.status, 200, await disponiblesAntes.clone().text());
            assert.deepEqual(await disponiblesAntes.json(), {
                amigos: [{usuario: invitee.usuario, nombre: invitee.nombre, apellido: invitee.apellido}],
            });

            const reserva = await request('/api/alumnos/reservas', 'POST', {
                ...datosReserva, invitados: [invitee.usuario],
            }, requester.usuario);
            const creada = await reserva.json();
            assert.equal(reserva.status, 201, JSON.stringify(creada));
            const participantes = await pool.query(
                'SELECT alumno, estado FROM ssot.participantes WHERE clase = $1 ORDER BY alumno',
                [creada.clase],
            );
            assert.deepEqual(participantes.rows, [
                {alumno: requester.id, estado: 'aceptado'},
                {alumno: invitee.id, estado: 'pendiente'},
            ]);

            const disponiblesConInvitacionPendiente = await request(
                '/api/alumnos/amistades/disponibles', 'POST', datosReserva, requester.usuario,
            );
            assert.deepEqual(await disponiblesConInvitacionPendiente.json(), {amigos: []});
            const duplicada = await request('/api/alumnos/reservas', 'POST', {
                ...datosReserva, invitados: [invitee.usuario],
            }, requester.usuario);
            assert.equal(duplicada.status, 409);
            assert.match((await duplicada.json()).error, /invitación pendiente/);
            assert.equal((await pool.query('SELECT count(*)::int AS total FROM ssot.clases')).rows[0].total, 1);

            const invitaciones = await request('/api/alumnos/invitaciones', 'GET', undefined, invitee.usuario);
            assert.equal(invitaciones.status, 200);
            assert.deepEqual(await invitaciones.json(), {invitaciones: [{
                clase: creada.clase,
                materia: 'Álgebra',
                docenteUsuario: teacher.usuario,
                docenteNombre: teacher.nombre,
                docenteApellido: teacher.apellido,
                fechaInicio: fechaInicio.toString(),
                horaInicio: '18:00:00',
                horaFin: '18:30:00',
                intervalo: 1,
                repeticiones: 1,
            }]});

            const noEsSuya = await request(`/api/alumnos/invitaciones/${creada.clase}`, 'PUT', {estado: 'aceptado'}, requester.usuario);
            assert.equal(noEsSuya.status, 409);
            const aceptada = await request(`/api/alumnos/invitaciones/${creada.clase}`, 'PUT', {estado: 'aceptado'}, invitee.usuario);
            assert.equal(aceptada.status, 204);
            assert.equal((await pool.query(
                'SELECT estado FROM ssot.participantes WHERE clase = $1 AND alumno = $2',
                [creada.clase, invitee.id],
            )).rows[0].estado, 'aceptado');

            const segundaReserva = await request('/api/alumnos/reservas', 'POST', {
                docenteUsuario: teacher.usuario,
                materia: 'Álgebra',
                fechaInicio: fechaInicio.toString(),
                horaInicio: '18:30',
                duracionMinutos: 30,
                periodicidad: {intervaloSemanas: 1, repeticiones: 1},
                presencial: false,
                ubicacion: null,
                invitados: [invitee.usuario],
            }, requester.usuario);
            assert.equal(segundaReserva.status, 201);
            const segundaClase = await segundaReserva.json();
            const rechazada = await request(`/api/alumnos/invitaciones/${segundaClase.clase}`, 'PUT', {estado: 'rechazado'}, invitee.usuario);
            assert.equal(rechazada.status, 204);
            assert.equal((await pool.query(
                'SELECT estado FROM ssot.participantes WHERE clase = $1 AND alumno = $2',
                [segundaClase.clase, invitee.id],
            )).rows[0].estado, 'rechazado');
            assert.deepEqual(await (await request('/api/alumnos/invitaciones', 'GET', undefined, invitee.usuario)).json(), {invitaciones: []});

            const noEsAmiga = await request('/api/alumnos/reservas', 'POST', {
                docenteUsuario: teacher.usuario,
                materia: 'Álgebra',
                fechaInicio: fechaInicio.toString(),
                horaInicio: '18:00',
                duracionMinutos: 30,
                periodicidad: {intervaloSemanas: 1, repeticiones: 1},
                presencial: false,
                ubicacion: null,
                invitados: ['nadie'],
            }, requester.usuario);
            assert.equal(noEsAmiga.status, 400);
            assert.equal((await pool.query('SELECT count(*)::int AS total FROM ssot.clases')).rows[0].total, 2);
        } finally {
            await new Promise(resolve => server.close(resolve));
        }
    });
});
