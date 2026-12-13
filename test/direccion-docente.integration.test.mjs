/* La dirección del docente es un dato personal: entra a la clase recién cuando el docente la acepta,
   y es la que tiene en ese momento. Una dirección que puso el alumno la ve siempre. Contra
   PostgreSQL, de punta a punta. */
import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import {Temporal} from '@js-temporal/polyfill';
import {createAuthentication} from '../dist/backend/auth.js';
import {completarModalidades} from '../dist/backend/modalidades.js';
import {registerDocenteSearchApi} from '../dist/backend/busqueda-docentes.js';
import {registerAlumnoClassesApi} from '../dist/backend/clases-alumnos.js';
import {registerDocenteClassesApi} from '../dist/backend/clases-docentes.js';
import {slotsPorDia, slotsPorSemana, zonaHoraria} from '../dist/backend/value-types.js';
import {withTestDatabase} from './helpers/database.mjs';

const secret = 'integration-test-secret-with-at-least-32-bytes';
const alumno = {id: '00000000-0000-4000-8000-000000000001', usuario: 'juan', nombre: 'Juan', apellido: 'Pérez', rol: 'alumno', version_sesion: 'v1'};
const docente = {id: '00000000-0000-4000-8000-000000000003', usuario: 'pia.rios', nombre: 'Pía', apellido: 'Ríos', rol: 'docente', version_sesion: 'v1'};
const direccion = 'Av. Siempre Viva 742';

test('PostgreSQL: the teacher address reaches the student only once the class is accepted', {timeout: 30000}, async () => {
    await withTestDatabase(async ({pool}) => {
        const fechaInicio = Temporal.Now.plainDateISO(zonaHoraria).add({days: 1});
        // la docente da clase ese día de 18 a 20
        const disponibilidad = [...'0'.repeat(slotsPorSemana)];
        for (const bloque of [36, 37, 38, 39]) disponibilidad[(fechaInicio.dayOfWeek - 1) * slotsPorDia + bloque] = '1';
        for (const user of [alumno, docente]) {
            await pool.query(
                `INSERT INTO ssot.usuarios (id, usuario, nombre, apellido, rol, contrasena_hash, recuperacion_hashes, version_sesion) ` +
                `VALUES ($1, $2, $3, $4, $5, 'test-hash', '[]', $6)`,
                [user.id, user.usuario, user.nombre, user.apellido, user.rol, user.version_sesion],
            );
        }
        await pool.query('INSERT INTO ssot.alumnos (id, rol, nivel_academico) VALUES ($1, $2, NULL)', [alumno.id, alumno.rol]);
        // con zona: es lo que el alumno ve antes de pedirle una clase en su dirección (modalidades.ts)
        await pool.query('INSERT INTO ssot.docentes (id, rol, disponibilidad, descripcion, direccion, zona) VALUES ($1, $2, $3, NULL, $4, $5)',
            [docente.id, docente.rol, disponibilidad.join(''), direccion, 'Springfield']);
        await pool.query('INSERT INTO ssot.materias (materia) VALUES ($1)', ['Álgebra']);
        await pool.query('INSERT INTO ssot.dictados (docente, materia) VALUES ($1, $2)', [docente.id, 'Álgebra']);

        // lo que hace el arranque: los docentes ofrecen todas las modalidades que pueden (modalidades.ts)
        await completarModalidades(pool);
        const app = express();
        const auth = createAuthentication(pool, secret);
        registerAlumnoClassesApi(app, pool, auth);
        registerDocenteSearchApi(app, pool, auth);
        registerDocenteClassesApi(app, pool, auth);
        const server = await new Promise(resolve => {
            const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
        });
        try {
            const base = `http://127.0.0.1:${server.address().port}`;
            const tokens = new Map(await Promise.all([alumno, docente].map(async user => [user.usuario, (await auth.issueToken(user)).token])));
            const request = (path, usuario, method = 'GET', body) => fetch(base + path, {
                method,
                headers: {'Content-Type': 'application/json', Authorization: `Bearer ${tokens.get(usuario)}`},
                ...(body === undefined ? {} : {body: JSON.stringify(body)}),
            });
            const reservar = (horaInicio, lugar) => request('/api/alumnos/reservas', alumno.usuario, 'POST', {
                docenteUsuario: docente.usuario, materia: 'Álgebra', fechaInicio: fechaInicio.toString(), horaInicio,
                duracionMinutos: 60, periodicidad: {intervaloSemanas: 1, repeticiones: 1}, presencial: true, ...lugar,
            });
            const clasesDelAlumno = async () => {
                const response = await request('/api/alumnos/clases', alumno.usuario);
                assert.equal(response.status, 200);
                return response.text();
            };

            // al reservar, el alumno sabe que hay dirección pero no cuál es
            const datos = await request(`/api/alumnos/docentes/${docente.usuario}/reserva`, alumno.usuario);
            const textoDatos = await datos.text();
            assert.equal(JSON.parse(textoDatos).tieneDireccion, true);
            assert.ok(!textoDatos.includes(direccion));

            // presencial sin dirección: en el lugar del docente
            const enSuLugar = await reservar('18:00', {ubicacion: null});
            assert.equal(enSuLugar.status, 201, await enSuLugar.clone().text());
            const {clase} = await enSuLugar.json();
            const propia = await reservar('19:00', {ubicacion: 'Mi casa 1'});
            assert.equal(propia.status, 201, await propia.clone().text());

            // pendiente: la dirección del docente no está en la clase; la propia, sí
            const ubicacionGuardada = async () =>
                (await pool.query('SELECT ubicacion FROM ssot.clases WHERE id = $1', [clase])).rows[0].ubicacion;
            assert.equal(await ubicacionGuardada(), null);
            const pendientes = await clasesDelAlumno();
            assert.ok(!pendientes.includes(direccion));
            assert.equal(JSON.parse(pendientes).clases.find(({id}) => id === clase).ubicacion, null);
            assert.ok(pendientes.includes('Mi casa 1'));
            const solicitudes = await (await request('/api/docentes/clases/solicitudes', docente.usuario)).json();
            assert.equal(solicitudes.clases.find(({id}) => id === clase).ubicacion, null);

            // la docente se muda antes de aceptar: vale la dirección nueva, y la vieja no aparece nunca
            const nueva = 'Calle Nueva 100';
            await pool.query('UPDATE ssot.docentes SET direccion = $1 WHERE id = $2', [nueva, docente.id]);
            const aceptar = await request(`/api/docentes/clases/solicitudes/${clase}`, docente.usuario, 'PUT', {decision: 'aceptar'});
            assert.equal(aceptar.status, 204, await aceptar.clone().text());
            assert.equal(await ubicacionGuardada(), nueva);
            const aceptadas = await clasesDelAlumno();
            assert.equal(JSON.parse(aceptadas).clases.find(({id}) => id === clase).ubicacion, nueva);
            assert.ok(!aceptadas.includes(direccion));
        } finally {
            await new Promise(resolve => server.close(resolve));
        }
    });
});
