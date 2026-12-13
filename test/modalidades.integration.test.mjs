/* Cómo da clases cada docente (system.ts, modalidad), contra PostgreSQL de punta a punta: lo que
   completa el arranque, la Configuración del docente, el filtro de la búsqueda, la reserva y las
   reglas entre tablas (al menos una; "en su lugar" solo con dirección). */
import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import {Temporal} from '@js-temporal/polyfill';
import {createAuthentication} from '../dist/backend/auth.js';
import {registerDocenteSearchApi} from '../dist/backend/busqueda-docentes.js';
import {registerPerfilDocenteApi} from '../dist/backend/perfil-docente.js';
import {registerPerfilApi} from '../dist/backend/perfil.js';
import {completarModalidades} from '../dist/backend/modalidades.js';
import {slotsPorDia, slotsPorSemana, zonaHoraria} from '../dist/backend/value-types.js';
import {withTestDatabase} from './helpers/database.mjs';

const secret = 'integration-test-secret-with-at-least-32-bytes';
const alumno = {id: '00000000-0000-4000-8000-000000000001', usuario: 'juan', nombre: 'Juan', apellido: 'Pérez', rol: 'alumno', version_sesion: 'v1'};
const pia = {id: '00000000-0000-4000-8000-000000000003', usuario: 'pia.rios', nombre: 'Pía', apellido: 'Ríos', rol: 'docente', version_sesion: 'v1'};
const leo = {id: '00000000-0000-4000-8000-000000000004', usuario: 'leo', nombre: 'Leo', apellido: 'Sanz', rol: 'docente', version_sesion: 'v1'};

test('PostgreSQL: teachers say how they teach, and students search and book only that way', {timeout: 30000}, async () => {
    await withTestDatabase(async ({pool}) => {
        const fechaInicio = Temporal.Now.plainDateISO(zonaHoraria).add({days: 1});
        // los dos docentes dan clase ese día de 18 a 19
        const disponibilidad = [...'0'.repeat(slotsPorSemana)];
        for (const bloque of [36, 37]) disponibilidad[(fechaInicio.dayOfWeek - 1) * slotsPorDia + bloque] = '1';
        for (const user of [alumno, pia, leo]) {
            await pool.query(
                `INSERT INTO ssot.usuarios (id, usuario, nombre, apellido, rol, contrasena_hash, recuperacion_hashes, version_sesion) ` +
                `VALUES ($1, $2, $3, $4, $5, 'test-hash', '[]', $6)`,
                [user.id, user.usuario, user.nombre, user.apellido, user.rol, user.version_sesion],
            );
        }
        await pool.query('INSERT INTO ssot.alumnos (id, rol, nivel_academico) VALUES ($1, $2, NULL)', [alumno.id, alumno.rol]);
        // Pía tiene dirección y zona; Leo, solo zona
        for (const [docente, direccion, zona] of [[pia, 'Av. Siempre Viva 742', 'Palermo, CABA'], [leo, null, 'Flores, CABA']]) {
            await pool.query('INSERT INTO ssot.docentes (id, rol, disponibilidad, descripcion, direccion, zona) VALUES ($1, $2, $3, NULL, $4, $5)',
                [docente.id, docente.rol, disponibilidad.join(''), direccion, zona]);
        }
        await pool.query('INSERT INTO ssot.materias (materia) VALUES ($1)', ['Álgebra']);
        for (const docente of [pia, leo]) await pool.query('INSERT INTO ssot.dictados (docente, materia) VALUES ($1, $2)', [docente.id, 'Álgebra']);

        // el arranque completa a los que no tenían: todas las que pueden
        await completarModalidades(pool);
        const ofrece = async docente => (await pool.query(
            'SELECT modalidad FROM ssot.modalidades WHERE docente = $1 ORDER BY modalidad', [docente.id])).rows.map(({modalidad}) => modalidad);
        assert.deepEqual(await ofrece(pia), ['a_domicilio', 'en_su_lugar', 'virtual']);
        assert.deepEqual(await ofrece(leo), ['a_domicilio', 'virtual']);
        await completarModalidades(pool);
        assert.deepEqual(await ofrece(leo), ['a_domicilio', 'virtual']);

        const app = express();
        const auth = createAuthentication(pool, secret);
        registerDocenteSearchApi(app, pool, auth);
        registerPerfilDocenteApi(app, pool, auth);
        registerPerfilApi(app, pool, auth);
        const server = await new Promise(resolve => {
            const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
        });
        try {
            const base = `http://127.0.0.1:${server.address().port}`;
            const tokens = new Map(await Promise.all([alumno, pia, leo].map(async user => [user.usuario, (await auth.issueToken(user)).token])));
            const request = (path, usuario, method = 'GET', body) => fetch(base + path, {
                method,
                headers: {'Content-Type': 'application/json', Authorization: `Bearer ${tokens.get(usuario)}`},
                ...(body === undefined ? {} : {body: JSON.stringify(body)}),
            });
            const buscar = async (...modalidades) => {
                const query = new URLSearchParams({fechaInicio: fechaInicio.toString(), disponibilidad: disponibilidad.join(''),
                    duracion: '60', intervaloSemanas: '1', repeticiones: '1'});
                for (const modalidad of modalidades) query.append('modalidad', modalidad);
                const response = await request(`/api/alumnos/docentes/horarios?${query}`, alumno.usuario);
                assert.equal(response.status, 200, await response.clone().text());
                const {docentes} = await response.json();
                // cada uno con su zona, que es pública; la dirección no viaja
                for (const docente of docentes) assert.equal(docente.zona, docente.usuario === 'leo' ? 'Flores, CABA' : 'Palermo, CABA');
                assert.ok(!JSON.stringify(docentes).includes('Siempre Viva'));
                return docentes.map(({usuario}) => usuario).sort();
            };
            const reservar = (docente, lugar) => request('/api/alumnos/reservas', alumno.usuario, 'POST', {
                docenteUsuario: docente.usuario, materia: 'Álgebra', fechaInicio: fechaInicio.toString(), horaInicio: '18:00',
                duracionMinutos: 60, periodicidad: {intervaloSemanas: 1, repeticiones: 1}, ...lugar,
            });
            const guardar = (docente, modalidades) => request('/api/docentes/modalidades', docente.usuario, 'PUT', {modalidades});

            // sin filtro, los dos; en su lugar, solo quien tiene dirección
            assert.deepEqual(await buscar(), ['leo', 'pia.rios']);
            assert.deepEqual(await buscar('en_su_lugar'), ['pia.rios']);

            // Pía pasa a dar solo virtual
            const soloVirtual = await guardar(pia, ['virtual']);
            assert.equal(soloVirtual.status, 200);
            assert.deepEqual(await soloVirtual.json(), {modalidades: ['virtual'], tieneDireccion: true, zona: 'Palermo, CABA'});
            assert.deepEqual(await (await request('/api/docentes/modalidades', pia.usuario)).json(),
                {modalidades: ['virtual'], tieneDireccion: true, zona: 'Palermo, CABA'});
            assert.deepEqual(await buscar('a_domicilio'), ['leo']);
            assert.deepEqual(await buscar('virtual', 'a_domicilio'), ['leo', 'pia.rios']);

            // el alumno ve solo eso al reservar, y el servidor rechaza otra forma
            assert.deepEqual((await (await request(`/api/alumnos/docentes/${pia.usuario}/reserva`, alumno.usuario)).json()).modalidades, ['virtual']);
            const aDomicilio = await reservar(pia, {presencial: true, ubicacion: 'Mi casa 1'});
            assert.equal(aDomicilio.status, 409);
            assert.match((await aDomicilio.json()).error, /no da clases de esa forma/);
            assert.equal((await reservar(pia, {presencial: false, ubicacion: null})).status, 201);

            // las reglas entre tablas: al menos una, y en su lugar solo con dirección
            assert.equal((await guardar(pia, [])).status, 400);
            const sinDireccion = await guardar(leo, ['en_su_lugar']);
            assert.equal(sinDireccion.status, 400);
            assert.match((await sinDireccion.json()).error, /tu dirección y tu zona/);
            assert.deepEqual(await ofrece(leo), ['a_domicilio', 'virtual']);

            // Pía da en su lugar: no puede borrar su dirección mientras tanto
            assert.equal((await guardar(pia, ['en_su_lugar'])).status, 200);
            const perfil = await (await request('/api/perfil', pia.usuario)).json();
            const borrar = await request('/api/perfil', pia.usuario, 'PUT', {usuario: perfil.valores.usuario, perfil: {...perfil.valores.perfil, direccion: null}});
            assert.equal(borrar.status, 400);
            assert.match((await borrar.json()).error, /tu dirección y tu zona/);
            // tampoco la zona: es lo que ven los alumnos antes de pedirle una clase en su casa
            const sinZona = await request('/api/perfil', pia.usuario, 'PUT', {usuario: perfil.valores.usuario, perfil: {...perfil.valores.perfil, zona: null}});
            assert.equal(sinZona.status, 400);
            assert.deepEqual((await pool.query('SELECT direccion, zona FROM ssot.docentes WHERE id = $1', [pia.id])).rows[0],
                {direccion: 'Av. Siempre Viva 742', zona: 'Palermo, CABA'});
        } finally {
            await new Promise(resolve => server.close(resolve));
        }
    });
});
