/* Amistades entre alumnos: buscar a otros alumnos, enviarles solicitudes, responder las recibidas,
   ver amigos y bloqueados, y los avisos de respuesta. Las reglas están descritas en el SSOT
   (system.ts, amistad); acá se aplican las que son entre filas o dependen de quién pide. */

import express, {type Express} from 'express';
import type {Pool} from 'pg';
import {completeEntity} from 'system-definition';
import {principal, type Authentication} from './auth.js';
import {ApiFailure, apiErrorHandler, readObject} from './api-errors.js';
import {browsing} from './browsing.js';
import {leerBusqueda, leerLimite, sqlCoincideNombre, sqlOrdenPorNombre} from './busqueda-nombre.js';
import {readUsername} from './credentials.js';
import {entitySql} from './entity-sql.js';
import {sqlCuentaActiva} from './cuenta-activa.js';
import {insertPreparedRow, prepareEntityWrite} from './entity-write.js';
import {parDeAmistad} from './validators.js';
import {appTypeDefs} from './value-types.js';
import {myContext, myEntities} from './system.js';
import type {AlumnoAmistad, AlumnosBusquedaResponse, AmistadesResponse, AvisosAmistadResponse, EstadoAmistad, RespuestaAmistad} from './browser-contract.js';

type AmistadRow = AlumnoAmistad & {estado: EstadoAmistad; enviadaPorMi: boolean; respuestaVista: string | null};
type Db = Pick<Pool, 'query'>;

const usuarios = entitySql('usuarios');
const alumnos = entitySql('alumnos');
const amistades = entitySql('amistades');
const amistadEntity = completeEntity(myContext, myEntities.amistades);

// los estados con que responde el destinatario: todos los del SSOT salvo el inicial
const pendiente: EstadoAmistad = 'pendiente';
const respuestas = appTypeDefs.estadoAmistad.values.filter((estado): estado is RespuestaAmistad => estado !== pendiente);
const aceptada: RespuestaAmistad = 'aceptada';
const bloqueada: RespuestaAmistad = 'bloqueada';

// los alumnos (alias alumno) con su usuario activo (alias usuario), por la fk del SSOT
const alumnoConUsuario = `${alumnos.table} AS alumno JOIN ${usuarios.table} AS usuario ` +
    `ON ${alumnos.joinFk('usuario', 'alumno', 'usuario')} ` +
    `AND ${sqlCuentaActiva('usuario')}`;
const datosDelUsuario = `usuario.${usuarios.column('usuario')} AS usuario, ` +
    `usuario.${usuarios.column('nombre')} AS nombre, usuario.${usuarios.column('apellido')} AS apellido`;
// la condición sobre el par (alias amistad) guardado en orden: $1 y $2 son parDeAmistad
const delPar = `amistad.${amistades.column('alumno_a')} = $1 AND amistad.${amistades.column('alumno_b')} = $2`;

/* Las amistades del alumno $1, vistas desde él: una fila por cada par en que está, con el otro
   integrante y su usuario. Las dos mitades siguen las fks alumno_a y alumno_b del SSOT. Las
   columnas del usuario conservan sus nombres, así que el resultado (alias usuario) se ordena con
   sqlOrdenPorNombre. */
function sqlAmistadesDe(filtro: string): string {
    const mitad = (yo: 'alumno_a' | 'alumno_b', otro: 'alumno_a' | 'alumno_b') =>
        `SELECT ${datosDelUsuario}, usuario.${usuarios.column('id')} AS id, ` +
        `amistad.${amistades.column('estado')} AS estado, ` +
        `amistad.${amistades.column('enviada_por')} = amistad.${amistades.column(yo)} AS "enviadaPorMi", ` +
        `amistad.${amistades.column('respuesta_vista')} AS "respuestaVista" ` +
        `FROM ${amistades.table} AS amistad JOIN ${alumnoConUsuario} ON ${amistades.joinFk(otro, 'amistad', 'alumno')} ` +
        `WHERE amistad.${amistades.column(yo)} = $1`;
    return `SELECT usuario, nombre, apellido, estado, "enviadaPorMi", "respuestaVista" ` +
        `FROM (${mitad('alumno_a', 'alumno_b')} UNION ALL ${mitad('alumno_b', 'alumno_a')}) AS usuario ` +
        `WHERE ${filtro} ORDER BY ${sqlOrdenPorNombre('usuario')}`;
}

const soloDatos = ({usuario, nombre, apellido}: AlumnoAmistad): AlumnoAmistad => ({usuario, nombre, apellido});

async function alumnoPorUsuario(db: Db, value: unknown): Promise<string> {
    const {rows} = await db.query<{id: string}>(
        `SELECT alumno.${alumnos.column('id')} AS id FROM ${alumnoConUsuario} WHERE usuario.${usuarios.column('usuario')} = $1`,
        [readUsername(value)],
    );
    if (!rows[0]) throw new ApiFailure(404, 'No se encontró ese alumno.');
    return rows[0].id;
}

function leerRespuesta(value: unknown): RespuestaAmistad {
    const {estado} = readObject(value, ['estado']);
    const respuesta = respuestas.find(opcion => opcion === estado);
    if (!respuesta) throw new ApiFailure(400, `La respuesta debe ser una de estas: ${respuestas.join(', ')}.`);
    return respuesta;
}

// los usuarios de los avisos ya mostrados: sin repetir y hasta browsing.clientRows
function leerUsuariosVistos(value: unknown): string[] {
    const {usuarios: lista} = readObject(value, ['usuarios']);
    if (!Array.isArray(lista) || lista.length > browsing.clientRows) {
        throw new ApiFailure(400, `Se envían hasta ${browsing.clientRows} usuarios.`);
    }
    const leidos = lista.map(readUsername);
    if (new Set(leidos).size !== leidos.length) throw new ApiFailure(400, 'Los usuarios no se repiten.');
    return leidos;
}

// por qué no se puede enviar una solicitud cuando ya hay una fila con ese estado
function motivoParaNoEnviar(estado: EstadoAmistad, enviadaPorMi: boolean): string | undefined {
    if (estado === 'pendiente') {
        return enviadaPorMi ? 'Ya le enviaste una solicitud a ese alumno.'
            : 'Ese alumno ya te envió una solicitud: respondela en tus solicitudes.';
    }
    if (estado === 'aceptada') return 'Ya son amigos.';
    if (estado === 'bloqueada') return 'No se puede enviar una solicitud a ese alumno.';
    return undefined;
}

export function registerAmistadesApi(app: Express, pool: Pick<Pool, 'query' | 'connect'>, auth: Authentication): void {
    const router = express.Router();
    router.use(auth.requireUser, auth.requireRol('alumno'));
    router.use(express.json({limit: '8kb'}));

    // los demás alumnos que coinciden por nombre o usuario; no aparecen los pares bloqueados
    router.get('/busqueda', async (req, res) => {
        const busqueda = leerBusqueda(req.query['q']);
        const limite = leerLimite(req.query['limit']);
        if (!busqueda) {
            res.json({alumnos: []} satisfies AlumnosBusquedaResponse);
            return;
        }
        const yo = principal(res).id;
        const columna = (campo: 'alumno_a' | 'alumno_b' | 'estado' | 'enviada_por') => `amistad.${amistades.column(campo)}`;
        const {rows} = await pool.query<AlumnoAmistad & {estado: EstadoAmistad | null; enviadaPorMi: boolean | null}>(
            `SELECT ${datosDelUsuario}, ${columna('estado')} AS estado, ${columna('enviada_por')} = $2 AS "enviadaPorMi" ` +
            `FROM ${alumnoConUsuario} LEFT JOIN ${amistades.table} AS amistad ` +
            // el par con quien busca, sin depender del orden en que se guardó
            `ON ${columna('alumno_a')} IN ($2, alumno.${alumnos.column('id')}) ` +
            `AND ${columna('alumno_b')} IN ($2, alumno.${alumnos.column('id')}) ` +
            `WHERE alumno.${alumnos.column('id')} <> $2 AND ${columna('estado')} IS DISTINCT FROM $3 ` +
            `AND ${sqlCoincideNombre('usuario', '$1')} ` +
            `ORDER BY ${sqlOrdenPorNombre('usuario')}` +
            (limite === undefined ? '' : ' LIMIT $4'),
            limite === undefined ? [busqueda, yo, bloqueada] : [busqueda, yo, bloqueada, limite],
        );
        res.json({
            alumnos: rows.map(row => ({
                ...soloDatos(row),
                amistad: row.estado === null ? null : {estado: row.estado, enviadaPorMi: row.enviadaPorMi === true},
            })),
        } satisfies AlumnosBusquedaResponse);
    });

    // enviar una solicitud: crea el par, o vuelve a pendiente uno rechazado
    router.post('/', async (req, res) => {
        const yo = principal(res).id;
        const {usuario} = readObject(req.body, ['usuario']);
        const client = await pool.connect();
        let transactionStarted = false;
        try {
            await client.query('BEGIN');
            transactionStarted = true;
            const otro = await alumnoPorUsuario(client, usuario);
            if (otro === yo) throw new ApiFailure(400, 'No podés enviarte una solicitud a vos mismo.');
            const par = parDeAmistad(yo, otro);
            const actual = await client.query<{estado: EstadoAmistad; enviadaPorMi: boolean}>(
                `SELECT ${amistades.column('estado')} AS estado, ${amistades.column('enviada_por')} = $3 AS "enviadaPorMi" ` +
                `FROM ${amistades.table} AS amistad WHERE ${delPar} FOR UPDATE`,
                [par.alumno_a, par.alumno_b, yo],
            );
            const previa = actual.rows[0];
            const motivo = previa && motivoParaNoEnviar(previa.estado, previa.enviadaPorMi);
            if (motivo) throw new ApiFailure(409, motivo);
            // la fila la valida el SSOT: tipos, amistadOrdenada y enviadaPorIntegrante
            const solicitud = {...par, enviada_por: yo, estado: pendiente};
            if (!previa) {
                await insertPreparedRow(client, amistadEntity, await prepareEntityWrite(amistadEntity, solicitud, 'create'));
            } else {
                const fila = await prepareEntityWrite(amistadEntity, solicitud, 'update');
                await client.query(
                    `UPDATE ${amistades.table} AS amistad SET ${amistades.column('estado')} = $3, ` +
                    `${amistades.column('enviada_por')} = $4, ${amistades.column('respuesta_vista')} = NULL WHERE ${delPar}`,
                    [par.alumno_a, par.alumno_b, fila['estado'], fila['enviada_por']],
                );
            }
            await client.query('COMMIT');
            transactionStarted = false;
            res.sendStatus(201);
        } catch (error) {
            if (transactionStarted) await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
    });

    router.get('/', async (_req, res) => {
        const {rows} = await pool.query<AmistadRow>(sqlAmistadesDe('true'), [principal(res).id]);
        res.json({
            solicitudes: rows.filter(row => row.estado === 'pendiente' && !row.enviadaPorMi).map(soloDatos),
            amigos: rows.filter(row => row.estado === 'aceptada').map(soloDatos),
            bloqueados: rows.filter(row => row.estado === 'bloqueada' && !row.enviadaPorMi).map(soloDatos),
            largoBusqueda: browsing.largoBusqueda,
        } satisfies AmistadesResponse);
    });

    // responder una solicitud recibida: solo el destinatario, y solo mientras está pendiente
    router.put('/:usuario', async (req, res) => {
        const estado = leerRespuesta(req.body);
        const yo = principal(res).id;
        const otro = await alumnoPorUsuario(pool, req.params['usuario']);
        const par = parDeAmistad(yo, otro);
        const result = await pool.query(
            `UPDATE ${amistades.table} AS amistad SET ${amistades.column('estado')} = $3, ` +
            `${amistades.column('respuesta_vista')} = NULL ` +
            `WHERE ${delPar} AND amistad.${amistades.column('estado')} = $4 AND amistad.${amistades.column('enviada_por')} = $5`,
            [par.alumno_a, par.alumno_b, estado, pendiente, otro],
        );
        if (!result.rowCount) throw new ApiFailure(409, 'Esa solicitud ya no está pendiente.');
        res.sendStatus(204);
    });

    // eliminar un amigo (cualquiera de los dos) o desbloquear (solo quien bloqueó: el destinatario)
    router.delete('/:usuario', async (req, res) => {
        const yo = principal(res).id;
        const otro = await alumnoPorUsuario(pool, req.params['usuario']);
        const par = parDeAmistad(yo, otro);
        const estado = `amistad.${amistades.column('estado')}`;
        const result = await pool.query(
            `DELETE FROM ${amistades.table} AS amistad WHERE ${delPar} ` +
            `AND (${estado} = $3 OR (${estado} = $4 AND amistad.${amistades.column('enviada_por')} = $5))`,
            [par.alumno_a, par.alumno_b, aceptada, bloqueada, otro],
        );
        if (!result.rowCount) throw new ApiFailure(404, 'No hay una amistad ni un bloqueo tuyo con ese alumno.');
        res.sendStatus(204);
    });

    router.get('/avisos', async (_req, res) => {
        const {rows} = await pool.query<AmistadRow>(
            sqlAmistadesDe(`"enviadaPorMi" AND estado <> $2 AND "respuestaVista" IS NULL`),
            [principal(res).id, pendiente],
        );
        res.json({
            avisos: rows.flatMap(row => row.estado === 'pendiente' ? [] : [{...soloDatos(row), estado: row.estado}]),
        } satisfies AvisosAmistadResponse);
    });

    // los avisos que ya se mostraron no vuelven a aparecer
    router.post('/avisos/vistos', async (req, res) => {
        const lista = leerUsuariosVistos(req.body);
        const yo = principal(res).id;
        const columna = (campo: 'alumno_a' | 'alumno_b' | 'estado' | 'enviada_por' | 'respuesta_vista') =>
            `amistad.${amistades.column(campo)}`;
        if (lista.length) {
            await pool.query(
                `UPDATE ${amistades.table} AS amistad SET ${amistades.column('respuesta_vista')} = $2 ` +
                `FROM ${alumnoConUsuario} ` +
                `WHERE ${columna('enviada_por')} = $1 AND ${columna('estado')} <> $3 AND ${columna('respuesta_vista')} IS NULL ` +
                `AND alumno.${alumnos.column('id')} <> $1 ` +
                `AND alumno.${alumnos.column('id')} IN (${columna('alumno_a')}, ${columna('alumno_b')}) ` +
                `AND usuario.${usuarios.column('usuario')} = ANY($4::text[])`,
                [yo, new Date().toISOString(), pendiente, lista],
            );
        }
        res.sendStatus(204);
    });

    router.use(apiErrorHandler);
    app.use('/api/alumnos/amistades', router);
}
