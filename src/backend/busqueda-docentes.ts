import express, {type Express} from 'express';
import type {Pool} from 'pg';
import type {Authentication} from './auth.js';
import {ApiFailure, apiErrorHandler} from './api-errors.js';
import {entitySql} from './entity-sql.js';
import {textoBuscable} from './entity-query.js';
import type {DocentesBusquedaResponse, StoredRow} from './api-contract.js';

type DocenteBusquedaRow = Pick<StoredRow<'usuarios'>, 'nombre' | 'apellido'> &
    Pick<StoredRow<'docentes'>, 'descripcion'>;

const usuarios = entitySql('usuarios');
const docentes = entitySql('docentes');
const largoMaximoBusqueda = 64;

function leerBusqueda(value: unknown): string {
    if (value !== undefined && (typeof value !== 'string' || value.length > largoMaximoBusqueda)) {
        throw new ApiFailure(400, 'Búsqueda inválida.');
    }
    return typeof value === 'string' ? value.trim() : '';
}

export function registerDocenteSearchApi(app: Express, pool: Pick<Pool, 'query'>, auth: Authentication): void {
    const router = express.Router();
    router.use(auth.requireUser, auth.requireRol('alumno'));
    router.get('/docentes', async (req, res) => {
        const busqueda = leerBusqueda(req.query['q']);
        if (!busqueda) {
            res.json({docentes: []} satisfies DocentesBusquedaResponse);
            return;
        }

        const nombre = `usuario.${usuarios.column('nombre')}`;
        const apellido = `usuario.${usuarios.column('apellido')}`;
        const nombreCompleto = `concat_ws(' ', ${nombre}::text, ${apellido}::text)`;
        const rolUsuario = `usuario.${usuarios.column('rol')}`;
        const idUsuario = `usuario.${usuarios.column('id')}`;
        const idDocente = `docente.${docentes.column('id')}`;
        const rolDocente = `docente.${docentes.column('rol')}`;
        const {rows} = await pool.query<DocenteBusquedaRow>(
            `SELECT ${nombre} AS nombre, ${apellido} AS apellido, ` +
            `docente.${docentes.column('descripcion')} AS descripcion ` +
            `FROM ${docentes.table} AS docente JOIN ${usuarios.table} AS usuario ` +
            `ON ${idDocente} = ${idUsuario} AND ${rolDocente} = ${rolUsuario} ` +
            `WHERE strpos(${textoBuscable(nombreCompleto)}, ${textoBuscable('$1')}) > 0 ` +
            `ORDER BY ${apellido} COLLATE "C", ${nombre} COLLATE "C", ${idUsuario}`,
            [busqueda],
        );
        res.json({docentes: rows} satisfies DocentesBusquedaResponse);
    });
    router.use(apiErrorHandler);
    app.use('/api/alumnos', router);
}
