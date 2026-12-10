/* Eliminar una cuenta borra sus datos personales: los que define datos-personales.ts desde el SSOT
   (los mismos que se corrigen en Mis datos). Contra PostgreSQL, de punta a punta, para cada rol. */
import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import {createAuthentication} from '../dist/backend/auth.js';
import {registerAccountDeletionApi} from '../dist/backend/account-deletion.js';
import {hashPassword} from '../dist/backend/credentials.js';
import {datosPersonales, subtipos, usuarios} from '../dist/backend/datos-personales.js';
import {withTestDatabase} from './helpers/database.mjs';

const secret = 'integration-test-secret-with-at-least-32-bytes';
const password = 'una-contrasena-larga';
const confirmacion = 'Deseo eliminar mi cuenta y entiendo que esta acción es irreversible';
const alumno = {id: '00000000-0000-4000-8000-000000000001', usuario: 'juan', rol: 'alumno', version_sesion: 'v1'};
const docente = {id: '00000000-0000-4000-8000-000000000003', usuario: 'pia.rios', rol: 'docente', version_sesion: 'v1'};

test('PostgreSQL: deleting an account erases every personal field the SSOT defines, for each role', {timeout: 30000}, async () => {
    await withTestDatabase(async ({pool}) => {
        const hash = await hashPassword(password);
        for (const [user, nombre] of [[alumno, 'Juan'], [docente, 'Pía']]) {
            await pool.query(
                `INSERT INTO ssot.usuarios (id, usuario, nombre, apellido, email, telefono, fecha_nacimiento, rol, contrasena_hash, recuperacion_hashes, version_sesion) ` +
                `VALUES ($1, $2, $3, 'Pérez', $4, '1155550000', '1990-01-02', $5, $6, '[]', $7)`,
                [user.id, user.usuario, nombre, `${user.usuario}@ejemplo.com`, user.rol, hash, user.version_sesion],
            );
        }
        await pool.query(`INSERT INTO ssot.alumnos (id, rol, nivel_academico) VALUES ($1, 'alumno', 'universitario')`, [alumno.id]);
        await pool.query(`INSERT INTO ssot.docentes (id, rol, disponibilidad, descripcion, direccion) VALUES ($1, 'docente', $2, 'Doy física', 'Calle Falsa 123')`,
            [docente.id, '1'.repeat(336)]);

        const app = express();
        const auth = createAuthentication(pool, secret);
        registerAccountDeletionApi(app, pool, auth);
        const server = await new Promise(resolve => {
            const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
        });
        try {
            const base = `http://127.0.0.1:${server.address().port}`;
            const eliminar = async user => fetch(`${base}/api/account`, {
                method: 'DELETE',
                headers: {'Content-Type': 'application/json', Authorization: `Bearer ${(await auth.issueToken(user)).token}`},
                body: JSON.stringify({confirmacion, contrasena: password}),
            });
            const fila = async (tabla, id) => (await pool.query(`SELECT * FROM ssot.${tabla} WHERE id = $1`, [id])).rows[0];
            // todos los datos personales que define el SSOT quedan vacíos, o anónimos si son obligatorios
            const sinDatosPersonales = (entity, row) => {
                for (const campo of datosPersonales(entity)) {
                    if (campo.nullable) assert.equal(row[campo.name], null, `${entity.name}.${campo.name}`);
                    else assert.ok(['Cuenta', 'eliminada'].includes(row[campo.name]), `${entity.name}.${campo.name}`);
                }
            };

            for (const [user, subtipo] of [[alumno, subtipos.alumno], [docente, subtipos.docente]]) {
                assert.equal((await eliminar(user)).status, 204);
                const cuenta = await fila('usuarios', user.id);
                sinDatosPersonales(usuarios, cuenta);
                assert.equal(cuenta.usuario, `eliminada-${user.id}`);
                assert.equal(cuenta.eliminada, true);
                assert.notEqual(cuenta.contrasena_hash, hash);
                sinDatosPersonales(subtipo, await fila(subtipo.name, user.id));
                // ya no inicia sesión
                assert.equal((await eliminar(user)).status, 401);
            }
            // la agenda del docente también se vacía: deja de aparecer en las búsquedas
            assert.equal((await fila('docentes', docente.id)).disponibilidad, null);
        } finally {
            await new Promise(resolve => server.close(resolve));
        }
    });
});
