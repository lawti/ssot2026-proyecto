/* El perfil del docente (/api/docentes): sus datos personales, su disponibilidad (con las clases
   que ya la ocupan) y las materias que ofrece. Comparte con la búsqueda de docentes el join del
   docente con su usuario y las reglas horarias de sus clases (busqueda-docentes.ts). */

import express, {type Express} from 'express';
import {Temporal} from '@js-temporal/polyfill';
import type {Pool} from 'pg';
import {completeEntity, instanceProblems} from 'system-definition';
import {principal, type Authentication} from './auth.js';
import {ApiFailure, apiErrorHandler, readObject} from './api-errors.js';
import {entitySql} from './entity-sql.js';
import {textoBuscable} from './entity-query.js';
import {leerBusqueda} from './busqueda-nombre.js';
import {docenteConUsuario, hoy, minutosDeHora, semanaDe, sqlReglasDeClases, type ReglaClaseRow} from './busqueda-docentes.js';
import {leerMaterias, maximoMaterias} from './materias.js';
import {appTypeBehaviours, minutosPorSlot, slotsPorDia, slotsPorSemana} from './value-types.js';
import type {DocenteDatosPersonalesResponse, DocenteHorariosResponse, DocenteMateriasResponse, RegistroMaterias} from './browser-contract.js';
import type {EntityName} from './api-contract.js';
import {myContext, myEntities} from './system.js';

const usuarios = entitySql('usuarios');
const docentes = entitySql('docentes');
const dictados = entitySql('dictados');
const clases = entitySql('clases');
const catalogoMaterias = entitySql('materias');
const usuarioEntity = completeEntity(myContext, myEntities.usuarios);
const docenteEntity = completeEntity(myContext, myEntities.docentes);

const usuarioDatosPersonalesFields = {
    nombre: usuarioEntity.fields['nombre']!,
    apellido: usuarioEntity.fields['apellido']!,
    email: usuarioEntity.fields['email']!,
    telefono: usuarioEntity.fields['telefono']!,
    fecha_nacimiento: usuarioEntity.fields['fecha_nacimiento']!,
};
const docenteDatosPersonalesFields = {
    descripcion: docenteEntity.fields['descripcion']!,
    direccion: docenteEntity.fields['direccion']!,
};
const camposDatosPersonales = [
    'nombre', 'apellido', 'email', 'telefono', 'fecha_nacimiento', 'descripcion', 'direccion',
] as const;
export function leerTexto(value: unknown, campo: string): string;
export function leerTexto(value: unknown, campo: string, nullable: true): string | null;
export function leerTexto(value: unknown, campo: string, nullable = false): string | null {
    if (nullable && value === null) return null;
    if (typeof value !== 'string') throw new ApiFailure(400, `El campo ${campo} es inválido.`);
    return value;
}

function leerDatosPersonalesDocente(value: unknown): DocenteDatosPersonalesResponse {
    const body = readObject(value, camposDatosPersonales);
    const datos = {
        nombre: leerTexto(body['nombre'], 'nombre'),
        apellido: leerTexto(body['apellido'], 'apellido'),
        email: leerTexto(body['email'], 'email', true),
        telefono: leerTexto(body['telefono'], 'telefono', true),
        fecha_nacimiento: leerTexto(body['fecha_nacimiento'], 'fecha_nacimiento', true),
        descripcion: leerTexto(body['descripcion'], 'descripcion', true),
        direccion: leerTexto(body['direccion'], 'direccion', true),
    };
    const problemas = [
        ...instanceProblems(myContext, usuarioDatosPersonalesFields, {
            nombre: datos.nombre,
            apellido: datos.apellido,
            email: datos.email,
            telefono: datos.telefono,
            fecha_nacimiento: datos.fecha_nacimiento,
        }),
        ...instanceProblems(myContext, docenteDatosPersonalesFields, {
            descripcion: datos.descripcion,
            direccion: datos.direccion,
        }),
    ];
    if (problemas.length) {
        throw new ApiFailure(400, problemas.map(problem => `${problem.field ?? ''}: ${problem.messageKey}`).join('; '), problemas);
    }
    return datos;
}

function reglaTieneOcurrenciaFutura(row: ReglaClaseRow, fechaHoy: Temporal.PlainDate): boolean {
    const fechaInicio = Temporal.PlainDate.from(row.fechaInicio);
    const semanaInicio = semanaDe(fechaInicio);
    const semanaHoy = semanaDe(fechaHoy);
    const intervalo = BigInt(row.intervalo);
    const repeticiones = row.repeticiones === null ? null : BigInt(row.repeticiones);
    let indice = semanaHoy <= semanaInicio ? 0n : (semanaHoy - semanaInicio + intervalo - 1n) / intervalo;

    if (semanaInicio + indice * intervalo === semanaHoy &&
        fechaInicio.dayOfWeek < fechaHoy.dayOfWeek) {
        indice++;
    }

    const semanasCanceladas = new Set(row.cancelaciones.map(fecha => semanaDe(Temporal.PlainDate.from(fecha))));
    while (repeticiones === null || indice < repeticiones) {
        const semana = semanaInicio + indice * intervalo;
        if (!semanasCanceladas.has(semana)) return true;
        indice++;
    }
    return false;
}

function mascaraClases(
    rows: readonly ReglaClaseRow[],
    estado: ReglaClaseRow['estado'],
    fechaHoy: Temporal.PlainDate,
): string {
    const mascara = new Array<string>(slotsPorSemana).fill('0');
    for (const row of rows) {
        if (row.estado !== estado || !reglaTieneOcurrenciaFutura(row, fechaHoy)) continue;
        const dia = Temporal.PlainDate.from(row.fechaInicio).dayOfWeek - 1;
        const primerSlot = Math.floor(minutosDeHora(row.horaInicio) / minutosPorSlot);
        const ultimoSlot = Math.ceil(minutosDeHora(row.horaFin) / minutosPorSlot);
        for (let slot = primerSlot; slot < ultimoSlot; slot++) {
            mascara[dia * slotsPorDia + slot] = '1';
        }
    }
    return mascara.join('');
}

export function registerPerfilDocenteApi(
    app: Express,
    pool: Pick<Pool, 'query' | 'connect'>,
    auth: Authentication,
    publish: (name: EntityName) => void = () => {},
): void {
    const docenteRouter = express.Router();
    docenteRouter.use(auth.requireUser, auth.requireRol('docente'));
    docenteRouter.use(express.json({limit: '8kb'}));
    docenteRouter.get('/materias/disponibles', async (req, res) => {
        const busqueda = leerBusqueda(req.query['q']);
        const materia = `catalogo.${catalogoMaterias.column('materia')}`;
        const materiaDictada = `dictado.${dictados.column('materia')}`;
        const {rows} = await pool.query<{materia: string}>(
            `SELECT ${materia} AS materia FROM ${catalogoMaterias.table} AS catalogo ` +
            `WHERE strpos(${textoBuscable(materia)}, ${textoBuscable('$2')}) > 0 ` +
            `AND NOT EXISTS (SELECT 1 FROM ${dictados.table} AS dictado ` +
            `WHERE dictado.${dictados.column('docente')} = $1 AND ${materiaDictada} = ${materia}) ` +
            `ORDER BY ${materia}`,
            [principal(res).id, busqueda],
        );
        res.json({
            materias: rows.map(({materia: nombre}) => nombre),
            completo: true,
            maximo: maximoMaterias,
        } satisfies RegistroMaterias);
    });
    docenteRouter.get('/materias', async (_req, res) => {
        const {rows} = await pool.query<{materia: string}>(
            `SELECT dictado.${dictados.column('materia')} AS materia FROM ${dictados.table} AS dictado ` +
            `WHERE dictado.${dictados.column('docente')} = $1 ORDER BY dictado.${dictados.column('materia')}`,
            [principal(res).id],
        );
        res.json({materias: rows.map(({materia}) => materia)} satisfies DocenteMateriasResponse);
    });
    docenteRouter.post('/materias', async (req, res) => {
        const body = readObject(req.body, ['materias']);
        const materias = leerMaterias(body['materias']);
        if (!materias.length) throw new ApiFailure(400, 'Seleccioná al menos una materia para agregar.');
        const id = principal(res).id;
        const client = await pool.connect();
        let transactionStarted = false;
        try {
            await client.query('BEGIN');
            transactionStarted = true;
            const docente = await client.query<{id: string}>(
                `SELECT ${docentes.column('id')} AS id FROM ${docentes.table} ` +
                `WHERE ${docentes.column('id')} = $1 FOR UPDATE`,
                [id],
            );
            if (!docente.rows[0]) throw new ApiFailure(404, 'No se encontró el perfil del docente.');
            const actuales = await client.query<{materia: string}>(
                `SELECT ${dictados.column('materia')} AS materia FROM ${dictados.table} ` +
                `WHERE ${dictados.column('docente')} = $1`,
                [id],
            );
            const existentes = new Set(actuales.rows.map(({materia}) => materia));
            if (materias.some(materia => existentes.has(materia))) {
                throw new ApiFailure(409, 'Una o más materias seleccionadas ya son dictadas por este docente.');
            }
            if (actuales.rows.length + materias.length > maximoMaterias) {
                throw new ApiFailure(400, `No se pueden ofrecer más de ${maximoMaterias} materias.`);
            }
            for (const materia of materias) {
                await client.query(
                    `INSERT INTO ${dictados.table} (${dictados.column('docente')}, ${dictados.column('materia')}) ` +
                    `VALUES ($1, $2)`,
                    [id, materia],
                );
            }
            await client.query('COMMIT');
            transactionStarted = false;
        } catch (error) {
            if (transactionStarted) await client.query('ROLLBACK');
            if (error instanceof Error && 'code' in error && error.code === '23503') {
                throw new ApiFailure(400, 'Alguna de las materias seleccionadas no existe.');
            }
            if (error instanceof Error && 'code' in error && error.code === '23505') {
                throw new ApiFailure(409, 'Una o más materias seleccionadas ya son dictadas por este docente.');
            }
            throw error;
        } finally {
            client.release();
        }
        publish('dictados');
        res.sendStatus(204);
    });
    docenteRouter.delete('/materias', async (req, res) => {
        const body = readObject(req.body, ['materias']);
        const materias = leerMaterias(body['materias']);
        if (!materias.length) throw new ApiFailure(400, 'Seleccioná al menos una materia para eliminar.');
        const id = principal(res).id;
        const client = await pool.connect();
        let transactionStarted = false;
        try {
            await client.query('BEGIN');
            transactionStarted = true;
            const deleted = await client.query<{materia: string}>(
                `DELETE FROM ${dictados.table} WHERE ${dictados.column('docente')} = $1 ` +
                `AND ${dictados.column('materia')} = ANY($2::text[]) ` +
                `RETURNING ${dictados.column('materia')}`,
                [id, materias],
            );
            if (deleted.rowCount !== materias.length) {
                throw new ApiFailure(409, 'Una o más materias seleccionadas ya no están asociadas a tu perfil.');
            }
            await client.query('COMMIT');
            transactionStarted = false;
        } catch (error) {
            if (transactionStarted) await client.query('ROLLBACK');
            if (error instanceof Error && 'code' in error && error.code === '23503') {
                throw new ApiFailure(409, 'No se pueden eliminar las materias seleccionadas porque hay clases registradas que las utilizan.');
            }
            throw error;
        } finally {
            client.release();
        }
        publish('dictados');
        res.sendStatus(204);
    });
    docenteRouter.get('/perfil', async (_req, res) => {
        const {rows} = await pool.query<DocenteDatosPersonalesResponse>(
            `SELECT usuario.${usuarios.column('nombre')} AS nombre, ` +
            `usuario.${usuarios.column('apellido')} AS apellido, ` +
            `usuario.${usuarios.column('email')} AS email, ` +
            `usuario.${usuarios.column('telefono')} AS telefono, ` +
            `usuario.${usuarios.column('fecha_nacimiento')}::text AS fecha_nacimiento, ` +
            `docente.${docentes.column('descripcion')} AS descripcion, ` +
            `docente.${docentes.column('direccion')} AS direccion FROM ${docenteConUsuario} ` +
            `WHERE usuario.${usuarios.column('id')} = $1`,
            [principal(res).id],
        );
        if (!rows[0]) throw new ApiFailure(404, 'No se encontró el perfil del docente.');
        res.json(rows[0]);
    });
    docenteRouter.put('/perfil', async (req, res) => {
        const datos = leerDatosPersonalesDocente(req.body);
        const id = principal(res).id;
        const client = await pool.connect();
        let transactionStarted = false;
        try {
            await client.query('BEGIN');
            transactionStarted = true;
            const selected = await client.query<{id: string}>(
                `SELECT usuario.${usuarios.column('id')} AS id FROM ${docenteConUsuario} ` +
                `WHERE usuario.${usuarios.column('id')} = $1 FOR UPDATE OF usuario, docente`,
                [id],
            );
            if (!selected.rows[0]) throw new ApiFailure(404, 'No se encontró el perfil del docente.');
            await client.query(
                `UPDATE ${usuarios.table} SET ${usuarios.column('nombre')} = $1, ` +
                `${usuarios.column('apellido')} = $2, ${usuarios.column('email')} = $3, ` +
                `${usuarios.column('telefono')} = $4, ${usuarios.column('fecha_nacimiento')} = $5 ` +
                `WHERE ${usuarios.column('id')} = $6`,
                [datos.nombre, datos.apellido, datos.email, datos.telefono, datos.fecha_nacimiento, id],
            );
            await client.query(
                `UPDATE ${docentes.table} SET ${docentes.column('descripcion')} = $1, ` +
                `${docentes.column('direccion')} = $2 WHERE ${docentes.column('id')} = $3`,
                [datos.descripcion, datos.direccion, id],
            );
            await client.query('COMMIT');
            transactionStarted = false;
        } catch (error) {
            if (transactionStarted) await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
        publish('docentes');
        publish('usuarios');
        res.sendStatus(204);
    });
    docenteRouter.get('/horarios', async (_req, res) => {
        const id = principal(res).id;
        const {rows: perfiles} = await pool.query<{disponibilidad: string | null}>(
            `SELECT ${docentes.column('disponibilidad')} AS disponibilidad FROM ${docentes.table} ` +
            `WHERE ${docentes.column('id')} = $1`,
            [id],
        );
        const perfil = perfiles[0];
        if (!perfil) throw new ApiFailure(404, 'No se encontró el perfil del docente.');

        const {rows: reglas} = await pool.query<ReglaClaseRow>(
            sqlReglasDeClases(`clase.${clases.column('docente')} = $1 ` +
                `AND clase.${clases.column('estado')} IN ('pendiente', 'aceptada')`),
            [id],
        );
        res.json({
            disponibilidad: perfil.disponibilidad,
            disponibilidadPendiente: mascaraClases(reglas, 'pendiente', hoy()),
            disponibilidadConfirmada: mascaraClases(reglas, 'aceptada', hoy()),
        } satisfies DocenteHorariosResponse);
    });
    docenteRouter.put('/horarios', async (req, res) => {
        const body = readObject(req.body, ['disponibilidad']);
        const disponibilidad = body['disponibilidad'];
        if (!appTypeBehaviours.disponibilidad.check(disponibilidad)) {
            throw new ApiFailure(400, 'La máscara de disponibilidad es inválida.');
        }
        const {rowCount} = await pool.query(
            `UPDATE ${docentes.table} SET ${docentes.column('disponibilidad')} = $1 ` +
            `WHERE ${docentes.column('id')} = $2`,
            [disponibilidad, principal(res).id],
        );
        if (!rowCount) throw new ApiFailure(404, 'No se encontró el perfil del docente.');
        publish('docentes');
        res.sendStatus(204);
    });
    docenteRouter.use(apiErrorHandler);
    app.use('/api/docentes', docenteRouter);
}
