/* Mis datos (#80): cada uno corrige sus datos personales con los campos y reglas del SSOT. Guardar
   renueva la versión de sesión (onUpdate de version_sesion): quien guardó sigue con el token nuevo
   que le devuelve el servidor y sus otras sesiones se cierran. Contra PostgreSQL, de punta a punta. */
import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import {createAuthentication} from '../dist/backend/auth.js';
import {completarModalidades} from '../dist/backend/modalidades.js';
import {registerPerfilApi} from '../dist/backend/perfil.js';
import {withTestDatabase} from './helpers/database.mjs';

const secret = 'integration-test-secret-with-at-least-32-bytes';
const alumno = {id: '00000000-0000-4000-8000-000000000001', usuario: 'juan', nombre: 'Juan', apellido: 'Pérez', rol: 'alumno', version_sesion: 'v1'};
const docente = {id: '00000000-0000-4000-8000-000000000003', usuario: 'pia.rios', nombre: 'Pía', apellido: 'Ríos', rol: 'docente', version_sesion: 'v1'};
const otra = {id: '00000000-0000-4000-8000-000000000004', usuario: 'ana', nombre: 'Ana', apellido: 'Gómez', rol: 'alumno', version_sesion: 'v1'};

test('PostgreSQL: each user corrects their own personal data with the SSOT fields and keeps their session', {timeout: 30000}, async () => {
    await withTestDatabase(async ({pool}) => {
        for (const user of [alumno, docente, otra]) {
            await pool.query(
                `INSERT INTO ssot.usuarios (id, usuario, nombre, apellido, email, rol, contrasena_hash, recuperacion_hashes, version_sesion) ` +
                `VALUES ($1, $2, $3, $4, $5, $6, 'test-hash', '[]', $7)`,
                [user.id, user.usuario, user.nombre, user.apellido, user === otra ? 'ana@ejemplo.com' : null, user.rol, user.version_sesion],
            );
        }
        await pool.query('INSERT INTO ssot.alumnos (id, rol, nivel_academico) VALUES ($1, $2, NULL), ($3, $2, NULL)', [alumno.id, 'alumno', otra.id]);
        await pool.query('INSERT INTO ssot.docentes (id, rol, disponibilidad, descripcion, direccion) VALUES ($1, $2, $3, NULL, NULL)',
            [docente.id, docente.rol, '1'.repeat(336)]);

        // lo que hace el arranque: los docentes ofrecen todas las modalidades que pueden (modalidades.ts)
        await completarModalidades(pool);
        const app = express();
        const auth = createAuthentication(pool, secret);
        registerPerfilApi(app, pool, auth);
        const server = await new Promise(resolve => {
            const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
        });
        try {
            const base = `http://127.0.0.1:${server.address().port}`;
            const request = (path, token, method = 'GET', body) => fetch(base + path, {
                method,
                headers: {'Content-Type': 'application/json', ...(token ? {Authorization: `Bearer ${token}`} : {})},
                ...(body === undefined ? {} : {body: JSON.stringify(body)}),
            });

            // los campos: los del SSOT menos el usuario, la contraseña, lo que fija el servidor y la disponibilidad
            let token = (await auth.issueToken(alumno)).token;
            const otraSesion = (await auth.issueToken(alumno)).token;
            const leido = await (await request('/api/perfil', token)).json();
            assert.equal(leido.rol, 'alumno');
            assert.deepEqual(leido.campos.usuario.map(campo => campo.name), ['nombre', 'apellido', 'email', 'telefono', 'fecha_nacimiento']);
            assert.deepEqual(leido.campos.perfil.map(campo => campo.name), ['nivel_academico']);
            assert.deepEqual(leido.valores, {
                usuario: {nombre: 'Juan', apellido: 'Pérez', email: null, telefono: null, fecha_nacimiento: null},
                perfil: {nivel_academico: null},
            });

            const cambios = {
                usuario: {...leido.valores.usuario, nombre: 'Juan Carlos', telefono: '1155554444', fecha_nacimiento: '2001-05-04'},
                perfil: leido.valores.perfil,
            };
            const guardado = await request('/api/perfil', token, 'PUT', cambios);
            assert.equal(guardado.status, 200);
            token = (await guardado.json()).token;
            assert.deepEqual((await (await request('/api/perfil', token)).json()).valores.usuario, cambios.usuario);
            // la otra sesión de la cuenta se cerró; el usuario y la contraseña no cambiaron
            assert.equal((await request('/api/perfil', otraSesion)).status, 401);
            assert.deepEqual((await pool.query('SELECT usuario, contrasena_hash FROM ssot.usuarios WHERE id = $1', [alumno.id])).rows,
                [{usuario: 'juan', contrasena_hash: 'test-hash'}]);

            // las reglas del SSOT y del contrato: un tipo inválido, un campo de más o de menos, un email repetido
            const invalida = await request('/api/perfil', token, 'PUT', {...cambios, usuario: {...cambios.usuario, fecha_nacimiento: '31-02-2000'}});
            assert.equal(invalida.status, 400);
            assert.equal((await invalida.json()).problems[0].field, 'fecha_nacimiento');
            assert.equal((await request('/api/perfil', token, 'PUT', {...cambios, usuario: {...cambios.usuario, rol: 'docente'}})).status, 400);
            assert.equal((await request('/api/perfil', token, 'PUT', {...cambios, usuario: {...cambios.usuario, usuario: 'otro'}})).status, 400);
            const {nombre: _, ...sinNombre} = cambios.usuario;
            assert.equal((await request('/api/perfil', token, 'PUT', {...cambios, usuario: sinNombre})).status, 400);
            assert.equal((await request('/api/perfil', token, 'PUT', {...cambios, usuario: {...cambios.usuario, email: 'ana@ejemplo.com'}})).status, 409);
            assert.equal((await request('/api/perfil')).status, 401);

            // el docente corrige lo suyo; su disponibilidad (que edita en su grilla) no viaja ni cambia
            const tokenDocente = (await auth.issueToken(docente)).token;
            const delDocente = await (await request('/api/perfil', tokenDocente)).json();
            assert.deepEqual(delDocente.campos.perfil.map(campo => campo.name), ['descripcion', 'direccion', 'zona']);
            const conDireccion = {...delDocente.valores, perfil: {descripcion: 'Doy Álgebra', direccion: 'Av. Siempre Viva 742', zona: 'Palermo, CABA'}};
            assert.equal((await request('/api/perfil', tokenDocente, 'PUT', conDireccion)).status, 200);
            assert.deepEqual((await pool.query('SELECT descripcion, direccion, zona, disponibilidad FROM ssot.docentes WHERE id = $1', [docente.id])).rows,
                [{descripcion: 'Doy Álgebra', direccion: 'Av. Siempre Viva 742', zona: 'Palermo, CABA', disponibilidad: '1'.repeat(336)}]);
        } finally {
            await new Promise(resolve => server.close(resolve));
        }
    });
});
