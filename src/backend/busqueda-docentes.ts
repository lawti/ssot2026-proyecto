import express, {type Express} from 'express';
import type {Pool} from 'pg';
import type {Authentication} from './auth.js';
import {ApiFailure, apiErrorHandler} from './api-errors.js';
import {entitySql} from './entity-sql.js';
import {textoBuscable} from './entity-query.js';
import type {DocentesBusquedaHorarioResponse, DuracionClaseConfig} from './browser-contract.js';
import type {DocentesBusquedaResponse, StoredRow} from './api-contract.js';

type DocenteBusquedaRow = Pick<StoredRow<'usuarios'>, 'usuario' | 'nombre' | 'apellido'> &
    Pick<StoredRow<'docentes'>, 'descripcion'> & {materias: string[]};
type DocenteBusquedaHorarioRow = DocenteBusquedaRow & {
    duracionDisponibleMinutos: number;
    disponibilidadCoincidente: string;
};

const usuarios = entitySql('usuarios');
const docentes = entitySql('docentes');
const dictados = entitySql('dictados');
const largoMaximoBusqueda = 64;
const maximoSugerencias = 3;
const maximoMateriasBusqueda = 30;
const largoDisponibilidad = 336;
const duracionClaseConfig = {
    minimoMinutos: 30,
    maximoMinutos: 240,
    pasoMinutos: 30,
} as const satisfies DuracionClaseConfig;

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

function leerDuracion(value: unknown): number {
    if (typeof value !== 'string' || !/^\d+$/.test(value)) {
        throw new ApiFailure(400, 'Duración de clase inválida.');
    }
    const duracion = Number(value);
    if (!Number.isSafeInteger(duracion) || duracion < duracionClaseConfig.minimoMinutos ||
        duracion > duracionClaseConfig.maximoMinutos || duracion % duracionClaseConfig.pasoMinutos !== 0) {
        throw new ApiFailure(400, 'Duración de clase inválida.');
    }
    return duracion;
}

function leerMaterias(value: unknown): string[] {
    let materias: string[];
    if (value === undefined) materias = [];
    else if (typeof value === 'string') materias = [value];
    else if (Array.isArray(value) && value.every((materia): materia is string => typeof materia === 'string')) materias = value;
    else throw new ApiFailure(400, 'Materias de búsqueda inválidas.');

    if (materias.length > maximoMateriasBusqueda || materias.some(materia => !materia.trim()) ||
        new Set(materias).size !== materias.length) {
        throw new ApiFailure(400, 'Materias de búsqueda inválidas.');
    }
    return materias;
}

export function registerDocenteSearchApi(app: Express, pool: Pick<Pool, 'query'>, auth: Authentication): void {
    const router = express.Router();
    router.use(auth.requireUser, auth.requireRol('alumno'));
    router.get('/docentes/horarios/configuracion', (_req, res) => {
        res.json(duracionClaseConfig satisfies DuracionClaseConfig);
    });
    router.get('/docentes/horarios', async (req, res) => {
        const disponibilidad = leerDisponibilidad(req.query['disponibilidad']);
        const duracion = leerDuracion(req.query['duracion']);
        const materias = leerMaterias(req.query['materia']);
        if (!disponibilidad.includes('1')) {
            res.json({docentes: []} satisfies DocentesBusquedaHorarioResponse);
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
        const dictadoDocente = `dictado.${dictados.column('docente')}`;
        const dictadoMateria = `dictado.${dictados.column('materia')}`;
        const interseccion = `(${disponibilidadDocente}::bit(336) & $1::bit(336))`;
        const materiasDocente = `ARRAY(SELECT ${dictadoMateria} FROM ${dictados.table} AS dictado ` +
            `WHERE ${dictadoDocente} = ${idDocente} AND (cardinality($3::text[]) = 0 OR ` +
            `${dictadoMateria} = ANY($3::text[])) ORDER BY ${dictadoMateria} COLLATE "C")`;
        const {rows} = await pool.query<DocenteBusquedaHorarioRow>(
            `WITH candidatos AS (` +
            `SELECT ${nombreUsuario} AS usuario, ${nombre} AS nombre, ${apellido} AS apellido, ` +
            `docente.${docentes.column('descripcion')} AS descripcion, ${interseccion}::text AS interseccion, ` +
            `${materiasDocente} AS materias ` +
            `FROM ${docentes.table} AS docente JOIN ${usuarios.table} AS usuario ` +
            `ON ${idDocente} = ${idUsuario} AND ${rolDocente} = ${rolUsuario} ` +
            `WHERE ${disponibilidadDocente} IS NOT NULL AND bit_count(${interseccion}) > 0 ` +
            `AND (cardinality($3::text[]) = 0 OR EXISTS (` +
            `SELECT 1 FROM ${dictados.table} AS dictado WHERE ${dictadoDocente} = ${idDocente} ` +
            `AND ${dictadoMateria} = ANY($3::text[])))` +
            `), clasificados AS (` +
            `SELECT candidato.*, ` +
            `(SELECT count(*) FROM generate_series(0, 336 - $2::integer) AS inicio(slot) ` +
            `WHERE inicio.slot % 48 <= 48 - $2::integer ` +
            `AND substring(candidato.interseccion FROM inicio.slot + 1 FOR $2::integer) = repeat('1', $2::integer)` +
            `) AS cantidad_bloques_completos, ` +
            `(SELECT coalesce(max(length(tramo.coincidencia[1])), 0) ` +
            `FROM generate_series(0, 6) AS dia(indice) ` +
            `CROSS JOIN LATERAL regexp_matches(` +
            `substring(candidato.interseccion FROM dia.indice * 48 + 1 FOR 48), '1+', 'g'` +
            `) AS tramo(coincidencia)` +
            `) AS maximo_tramo_bloques, bit_count(candidato.interseccion::bit(336)) AS total_bloques ` +
            `FROM candidatos AS candidato` +
            `) SELECT usuario, nombre, apellido, descripcion, materias, ` +
            `interseccion AS "disponibilidadCoincidente", ` +
            `LEAST(maximo_tramo_bloques, $2::integer) * ${duracionClaseConfig.pasoMinutos} AS "duracionDisponibleMinutos" ` +
            `FROM clasificados ORDER BY cantidad_bloques_completos DESC, maximo_tramo_bloques DESC, ` +
            `total_bloques DESC, apellido COLLATE "C", nombre COLLATE "C", usuario`,
            [disponibilidad, duracion / duracionClaseConfig.pasoMinutos, materias],
        );
        res.json({docentes: rows} satisfies DocentesBusquedaHorarioResponse);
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
        const dictadoDocente = `dictado.${dictados.column('docente')}`;
        const dictadoMateria = `dictado.${dictados.column('materia')}`;
        const {rows} = await pool.query<DocenteBusquedaRow>(
            `SELECT ${nombreUsuario} AS usuario, ${nombre} AS nombre, ${apellido} AS apellido, ` +
            `docente.${docentes.column('descripcion')} AS descripcion, ` +
            `ARRAY(SELECT ${dictadoMateria} FROM ${dictados.table} AS dictado ` +
            `WHERE ${dictadoDocente} = ${idDocente} ORDER BY ${dictadoMateria} COLLATE "C") AS materias ` +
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
