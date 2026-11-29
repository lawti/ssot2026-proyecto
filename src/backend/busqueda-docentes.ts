import express, {type Express} from 'express';
import type {Pool} from 'pg';
import type {Authentication} from './auth.js';
import {ApiFailure, apiErrorHandler} from './api-errors.js';
import {entitySql} from './entity-sql.js';
import {textoBuscable} from './entity-query.js';
import type {DocentesBusquedaResponse, StoredRow} from './api-contract.js';

type DocenteBusquedaRow = Pick<StoredRow<'usuarios'>, 'usuario' | 'nombre' | 'apellido'> &
    Pick<StoredRow<'docentes'>, 'descripcion'>;

const usuarios = entitySql('usuarios');
const docentes = entitySql('docentes');
const largoMaximoBusqueda = 64;
const maximoSugerencias = 3;
const largoDisponibilidad = 336;

function leerBusqueda(value: unknown): string {
    if (value !== undefined && (typeof value !== 'string' || value.length > largoMaximoBusqueda)) {
        throw new ApiFailure(400, 'Búsqueda inválida.');
    }
    return typeof value === 'string' ? value.trim() : '';
}

function leerLimite(value: unknown): number | undefined {
    if (value === undefined) return undefined;
    if (typeof value !== 'string' || !/^\d+$/.test(value)) {
        throw new ApiFailure(400, 'Límite de sugerencias inválido.');
    }
    const limite = Number(value);
    if (!Number.isSafeInteger(limite) || limite < 1 || limite > maximoSugerencias) {
        throw new ApiFailure(400, 'Límite de sugerencias inválido.');
    }
    return limite;
}

function leerDisponibilidad(value: unknown): string {
    if (typeof value !== 'string' || value.length !== largoDisponibilidad || !/^[01]{336}$/.test(value)) {
        throw new ApiFailure(400, 'Horario de búsqueda inválido.');
    }
    return value;
}

export function registerDocenteSearchApi(app: Express, pool: Pick<Pool, 'query'>, auth: Authentication): void {
    const router = express.Router();
    router.use(auth.requireUser, auth.requireRol('alumno'));
    router.get('/docentes/horarios', async (req, res) => {
        const disponibilidad = leerDisponibilidad(req.query['disponibilidad']);
        if (!disponibilidad.includes('1')) {
            res.json({docentes: []} satisfies DocentesBusquedaResponse);
            return;
        }

        const nombre = `usuario.${usuarios.column('nombre')}`;
        const apellido = `usuario.${usuarios.column('apellido')}`;
        const nombreUsuario = `usuario.${usuarios.column('usuario')}`;
        const rolUsuario = `usuario.${usuarios.column('rol')}`;
        const idUsuario = `usuario.${usuarios.column('id')}`;
        const idDocente = `docente.${docentes.column('id')}`;
        const rolDocente = `docente.${docentes.column('rol')}`;
        const disponibilidadDocente = `docente.${docentes.column('disponibilidad')}`;
        const coincidencias = `bit_count(${disponibilidadDocente}::bit(336) & $1::bit(336))`;
        const {rows} = await pool.query<DocenteBusquedaRow>(
            `SELECT ${nombreUsuario} AS usuario, ${nombre} AS nombre, ${apellido} AS apellido, ` +
            `docente.${docentes.column('descripcion')} AS descripcion ` +
            `FROM ${docentes.table} AS docente JOIN ${usuarios.table} AS usuario ` +
            `ON ${idDocente} = ${idUsuario} AND ${rolDocente} = ${rolUsuario} ` +
            `WHERE ${disponibilidadDocente} IS NOT NULL AND ${coincidencias} > 0 ` +
            `ORDER BY ${coincidencias} DESC, ${apellido} COLLATE "C", ${nombre} COLLATE "C", ${idUsuario}`,
            [disponibilidad],
        );
        res.json({docentes: rows} satisfies DocentesBusquedaResponse);
    });
    router.get('/docentes', async (req, res) => {
        const busqueda = leerBusqueda(req.query['q']);
        const limite = leerLimite(req.query['limit']);
        if (!busqueda) {
            res.json({docentes: []} satisfies DocentesBusquedaResponse);
            return;
        }

        const nombre = `usuario.${usuarios.column('nombre')}`;
        const apellido = `usuario.${usuarios.column('apellido')}`;
        const nombreUsuario = `usuario.${usuarios.column('usuario')}`;
        const nombreCompleto = `concat_ws(' ', ${nombre}::text, ${apellido}::text)`;
        const rolUsuario = `usuario.${usuarios.column('rol')}`;
        const idUsuario = `usuario.${usuarios.column('id')}`;
        const idDocente = `docente.${docentes.column('id')}`;
        const rolDocente = `docente.${docentes.column('rol')}`;
        const {rows} = await pool.query<DocenteBusquedaRow>(
            `SELECT ${nombreUsuario} AS usuario, ${nombre} AS nombre, ${apellido} AS apellido, ` +
            `docente.${docentes.column('descripcion')} AS descripcion ` +
            `FROM ${docentes.table} AS docente JOIN ${usuarios.table} AS usuario ` +
            `ON ${idDocente} = ${idUsuario} AND ${rolDocente} = ${rolUsuario} ` +
            `WHERE (strpos(${textoBuscable(nombreCompleto)}, ${textoBuscable('$1')}) > 0 ` +
            `OR strpos(${textoBuscable(nombreUsuario)}, ${textoBuscable('$1')}) > 0) ` +
            `ORDER BY ${apellido} COLLATE "C", ${nombre} COLLATE "C", ${idUsuario}` +
            (limite === undefined ? '' : ' LIMIT $2'),
            limite === undefined ? [busqueda] : [busqueda, limite],
        );
        res.json({docentes: rows} satisfies DocentesBusquedaResponse);
    });
    router.use(apiErrorHandler);
    app.use('/api/alumnos', router);
}
