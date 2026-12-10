/* Las clases del alumno: sus solicitudes pendientes y sus clases aceptadas, con sus compañeros.
   De una solicitud se puede bajar: nadie la retira para todos, ni quien la pidió; cada uno se baja
   solo, y si no queda nadie la solicitud queda retirada (system.ts, participante). Un invitado que
   no respondió no se baja: rechaza la invitación. A las repeticiones de una clase aceptada puede
   faltar (ausencias.ts). */

import express, {type Express} from 'express';
import {Temporal} from '@js-temporal/polyfill';
import type {Pool} from 'pg';
import {principal, type Authentication} from './auth.js';
import {ApiFailure, apiErrorHandler} from './api-errors.js';
import {entitySql} from './entity-sql.js';
import {sqlCuentaActiva} from './cuenta-activa.js';
import {bloquearAlumnos, estadosActivos, sacarDeSolicitud} from './participaciones.js';
import {borrarAusencia, crearAusencias, leerAusencia} from './ausencias.js';
import {cerrarClasesTerminadas} from './clases-docentes.js';
import {appTypeBehaviours} from './value-types.js';
import type {AlumnoClase, AlumnoClaseCompanero, AlumnoClaseHorario, AlumnoClasesResponse, AusenciaResponse} from './browser-contract.js';
import type {EntityName} from './api-contract.js';

type ClaseRow = Omit<AlumnoClase, 'horarios' | 'companeros'>;

const usuarios = entitySql('usuarios');
const alumnos = entitySql('alumnos');
const docentes = entitySql('docentes');
const dictados = entitySql('dictados');
const clases = entitySql('clases');
const participantes = entitySql('participantes');
const reglas = entitySql('reglas_horarias');
const cancelaciones = entitySql('cancelaciones');
const ausencias = entitySql('ausencias');

function leerClase(value: unknown): string {
    if (typeof value !== 'string' || !value || value.trim() !== value || value.length > 100) {
        throw new ApiFailure(400, 'El campo clase es inválido.');
    }
    return value;
}

async function listarClases(db: Pick<Pool, 'query'>, alumno: string): Promise<AlumnoClase[]> {
    const {rows: filas} = await db.query<ClaseRow>(
        `SELECT clase.${clases.column('id')} AS id, clase.${clases.column('estado')} AS estado, ` +
        `clase.${clases.column('materia')} AS materia, ` +
        `usuario.${usuarios.column('usuario')} AS "docenteUsuario", ` +
        `usuario.${usuarios.column('nombre')} AS "docenteNombre", ` +
        `usuario.${usuarios.column('apellido')} AS "docenteApellido", ` +
        `clase.${clases.column('presencial')} AS presencial, ` +
        // la dirección del docente se ve recién con la clase aceptada; una dirección propia, siempre
        `CASE WHEN clase.${clases.column('estado')} IN ('aceptada', 'cerrada') ` +
        `OR clase.${clases.column('ubicacion')} IS DISTINCT FROM docente.${docentes.column('direccion')} ` +
        `THEN clase.${clases.column('ubicacion')} END AS ubicacion, ` +
        `clase.${clases.column('motivo_cancelacion')} AS "motivoCancelacion", clase.${clases.column('causa_cierre')} AS "causaCierre" ` +
        `FROM ${participantes.table} AS participante ` +
        `JOIN ${clases.table} AS clase ON ${participantes.joinFk('clase', 'participante', 'clase')} ` +
        `JOIN ${dictados.table} AS dictado ON ${clases.joinFk('dictado', 'clase', 'dictado')} ` +
        `JOIN ${docentes.table} AS docente ON ${dictados.joinFk('docente', 'dictado', 'docente')} ` +
        `JOIN ${usuarios.table} AS usuario ON ${docentes.joinFk('usuario', 'docente', 'usuario')} ` +
        `WHERE participante.${participantes.column('alumno')} = $1 ` +
        `AND participante.${participantes.column('estado')} = 'aceptado' ` +
        `AND clase.${clases.column('estado')} IN ('pendiente', 'aceptada', 'cancelada', 'cerrada') ` +
        `ORDER BY clase.${clases.column('materia')}, clase.${clases.column('id')}`,
        [alumno],
    );
    if (!filas.length) return [];
    const ids = filas.map(fila => fila.id);
    const [filasHorarios, filasCompaneros] = await Promise.all([
        db.query<AlumnoClaseHorario & {clase: string}>(
            `SELECT regla.${reglas.column('clase')} AS clase, regla.${reglas.column('fecha_inicio')}::text AS "fechaInicio", ` +
            `regla.${reglas.column('hora_inicio')}::text AS "horaInicio", regla.${reglas.column('hora_fin')}::text AS "horaFin", ` +
            `regla.${reglas.column('intervalo')} AS intervalo, regla.${reglas.column('repeticiones')} AS repeticiones, ` +
            `ARRAY(SELECT cancelacion.${cancelaciones.column('fecha')}::text FROM ${cancelaciones.table} AS cancelacion ` +
            `WHERE ${cancelaciones.joinFk('regla', 'cancelacion', 'regla')} ORDER BY 1) AS cancelaciones, ` +
            `ARRAY(SELECT ausencia.${ausencias.column('fecha')}::text FROM ${ausencias.table} AS ausencia ` +
            `WHERE ${ausencias.joinFk('regla', 'ausencia', 'regla')} AND ausencia.${ausencias.column('alumno')} = $2 ` +
            `ORDER BY 1) AS ausencias ` +
            `FROM ${reglas.table} AS regla WHERE regla.${reglas.column('clase')} = ANY($1::text[]) ` +
            `ORDER BY regla.${reglas.column('fecha_inicio')}, regla.${reglas.column('hora_inicio')}`,
            [ids, alumno],
        ),
        db.query<AlumnoClaseCompanero & {clase: string}>(
            `SELECT participante.${participantes.column('clase')} AS clase, ` +
            `usuario.${usuarios.column('usuario')} AS usuario, usuario.${usuarios.column('nombre')} AS nombre, ` +
            `usuario.${usuarios.column('apellido')} AS apellido, participante.${participantes.column('estado')} AS estado ` +
            `FROM ${participantes.table} AS participante ` +
            `JOIN ${alumnos.table} AS alumno ON ${participantes.joinFk('alumno', 'participante', 'alumno')} ` +
            `JOIN ${usuarios.table} AS usuario ON ${alumnos.joinFk('usuario', 'alumno', 'usuario')} ` +
            `WHERE participante.${participantes.column('clase')} = ANY($1::text[]) ` +
            `AND participante.${participantes.column('alumno')} <> $2 ` +
            `AND participante.${participantes.column('estado')} = ANY($3::text[]) ` +
            `AND ${sqlCuentaActiva('usuario')} ` +
            `ORDER BY usuario.${usuarios.column('apellido')}, usuario.${usuarios.column('nombre')}`,
            [ids, alumno, estadosActivos],
        ),
    ]);
    const agrupar = <T extends {clase: string}>(rows: readonly T[]): Map<string, Omit<T, 'clase'>[]> => {
        const grupos = new Map<string, Omit<T, 'clase'>[]>();
        for (const {clase, ...resto} of rows) grupos.set(clase, [...grupos.get(clase) ?? [], resto]);
        return grupos;
    };
    const horarios = agrupar(filasHorarios.rows);
    const companeros = agrupar(filasCompaneros.rows);
    return filas.map(fila => ({
        ...fila,
        horarios: horarios.get(fila.id) ?? [],
        companeros: companeros.get(fila.id) ?? [],
    }));
}

export function registerAlumnoClassesApi(
    app: Express, pool: Pick<Pool, 'query' | 'connect'>, auth: Authentication,
    publish: (name: EntityName) => void = () => {},
): void {
    const router = express.Router();
    router.use(auth.requireUser, auth.requireRol('alumno'));
    router.use(express.json({limit: '8kb'}));

    router.get('/', async (_req, res) => {
        const alumno = principal(res).id;
        const deLaClase = `EXISTS (SELECT 1 FROM ${participantes.table} AS participante ` +
            `WHERE ${participantes.joinFk('clase', 'participante', 'clase')} ` +
            `AND participante.${participantes.column('alumno')} = $1 ` +
            `AND participante.${participantes.column('estado')} = 'aceptado')`;
        if (await cerrarClasesTerminadas(pool, deLaClase, [alumno])) publish('clases');
        res.json({clases: await listarClases(pool, alumno)} satisfies AlumnoClasesResponse);
    });

    // bajarse de una solicitud: solo el alumno mismo, y solo mientras está pendiente
    router.post('/:clase/baja', async (req, res) => {
        const clase = leerClase(req.params['clase']);
        const alumno = principal(res).id;
        const client = await pool.connect();
        let transactionStarted = false;
        try {
            await client.query('BEGIN');
            transactionStarted = true;
            // el alumno y después la clase: el orden de bloqueos de participaciones.ts
            await bloquearAlumnos(client, [alumno]);
            const {rows} = await client.query<{docente: string}>(
                `SELECT ${clases.column('docente')} AS docente FROM ${clases.table} ` +
                `WHERE ${clases.column('id')} = $1 AND ${clases.column('estado')} = 'pendiente' FOR UPDATE`,
                [clase],
            );
            const docente = rows[0]?.docente;
            if (!docente) throw new ApiFailure(409, 'Esa clase ya no es una solicitud pendiente.');
            const participa = await client.query(
                `SELECT 1 FROM ${participantes.table} WHERE ${participantes.column('clase')} = $1 ` +
                `AND ${participantes.column('alumno')} = $2 AND ${participantes.column('estado')} = 'aceptado'`,
                [clase, alumno],
            );
            if (!participa.rowCount) {
                throw new ApiFailure(409, 'No participás de esa solicitud. Si te invitaron, rechazá la invitación.');
            }
            await sacarDeSolicitud(client, clase, docente, alumno, 'baja', 'retirada');
            await client.query('COMMIT');
            transactionStarted = false;
        } catch (error) {
            if (transactionStarted) await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
        publish('participantes');
        publish('clases');
        publish('avisos');
        res.sendStatus(204);
    });

    async function enTransaccion<T>(trabajo: (db: Pick<Pool, 'query'>) => Promise<T>): Promise<T> {
        const client = await pool.connect();
        let transactionStarted = false;
        try {
            await client.query('BEGIN');
            transactionStarted = true;
            const resultado = await trabajo(client);
            await client.query('COMMIT');
            transactionStarted = false;
            return resultado;
        } catch (error) {
            if (transactionStarted) await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
    }

    // faltar a las repeticiones de una clase aceptada entre dos fechas
    router.post('/:clase/ausencias', async (req, res) => {
        const clase = leerClase(req.params['clase']);
        const pedido = leerAusencia(req.body);
        const creadas = await enTransaccion(db => crearAusencias(db, clase, principal(res).id, pedido));
        publish('ausencias');
        publish('avisos');
        if (creadas.canceladas.length) {
            publish('cancelaciones');
            publish('clases'); // si no le quedaron fechas, la clase se canceló entera
        }
        res.status(201).json(creadas satisfies AusenciaResponse);
    });

    // volver a una fecha a la que iba a faltar
    router.delete('/:clase/ausencias/:fecha', async (req, res) => {
        const clase = leerClase(req.params['clase']);
        const fecha = req.params['fecha'];
        if (!appTypeBehaviours.fecha.check(fecha)) throw new ApiFailure(400, 'La fecha es inválida.');
        await enTransaccion(db => borrarAusencia(db, clase, principal(res).id, Temporal.PlainDate.from(fecha)));
        publish('ausencias');
        res.sendStatus(204);
    });

    router.use(apiErrorHandler);
    app.use('/api/alumnos/clases', router);
}
