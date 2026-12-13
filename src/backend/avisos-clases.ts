/* Los avisos de clases en la campanita, para alumnos y docentes: un alumno dejó una clase (se bajó,
   o salió porque se aceptó otra clase suya en ese horario). Los crea participaciones.ts; acá se
   leen los que el usuario no vio y se marcan como vistos. */

import express, {type Express} from 'express';
import type {Pool} from 'pg';
import {principal, type Authentication} from './auth.js';
import {ApiFailure, apiErrorHandler, readObject} from './api-errors.js';
import {browsing} from './browsing.js';
import {entitySql} from './entity-sql.js';
import {cambiarFilas} from './entity-write.js';
import type {AvisoClase, AvisosClaseResponse} from './browser-contract.js';

const usuarios = entitySql('usuarios');
const alumnos = entitySql('alumnos');
const docentes = entitySql('docentes');
const dictados = entitySql('dictados');
const clases = entitySql('clases');
const cancelaciones = entitySql('cancelaciones');
const avisos = entitySql('avisos');

// los ids de los avisos ya mostrados: sin repetir y hasta browsing.clientRows
function leerIdsVistos(value: unknown): string[] {
    const {ids} = readObject(value, ['ids']);
    if (!Array.isArray(ids) || ids.length > browsing.clientRows ||
        ids.some(id => typeof id !== 'string' || !id || id.length > 100)) {
        throw new ApiFailure(400, `Se envían hasta ${browsing.clientRows} avisos.`);
    }
    if (new Set(ids).size !== ids.length) throw new ApiFailure(400, 'Los avisos no se repiten.');
    return ids as string[];
}

export function registerAvisosClasesApi(app: Express, pool: Pick<Pool, 'query'>, auth: Authentication): void {
    const router = express.Router();
    router.use(auth.requireUser, auth.requireRol('alumno', 'docente'));
    router.use(express.json({limit: '8kb'}));

    router.get('/', async (_req, res) => {
        const columna = (campo: 'id' | 'usuario' | 'clase' | 'alumno' | 'motivo' | 'desde' | 'hasta' | 'creado' | 'visto') =>
            `aviso.${avisos.column(campo)}`;
        const {rows} = await pool.query<AvisoClase>(
            `SELECT ${columna('id')} AS id, ${columna('motivo')} AS motivo, clase.${clases.column('id')} AS clase, ` +
            `clase.${clases.column('materia')} AS materia, clase.${clases.column('estado')} AS "estadoClase", ` +
            `CASE ` +
            `WHEN ${columna('motivo')} = 'cancelacion' THEN clase.${clases.column('motivo_cancelacion')} ` +
            `WHEN ${columna('motivo')} = 'cancelacion_puntual' THEN (` +
            `SELECT cancelacion.${cancelaciones.column('motivo')} FROM ${cancelaciones.table} AS cancelacion ` +
            `WHERE cancelacion.${cancelaciones.column('clase')} = ${columna('clase')} ` +
            `AND cancelacion.${cancelaciones.column('fecha')} = ${columna('desde')} ` +
            `ORDER BY cancelacion.${cancelaciones.column('creada')} DESC, ` +
            `cancelacion.${cancelaciones.column('hora_inicio')} DESC LIMIT 1) ` +
            `END AS "motivoCancelacion", ` +
            `profe.${usuarios.column('nombre')} AS "docenteNombre", profe.${usuarios.column('apellido')} AS "docenteApellido", ` +
            `quien.${usuarios.column('usuario')} AS "alumnoUsuario", quien.${usuarios.column('nombre')} AS "alumnoNombre", ` +
            `quien.${usuarios.column('apellido')} AS "alumnoApellido", ${columna('alumno')} = ${columna('usuario')} AS "paraMi", ` +
            `${columna('desde')}::text AS desde, ${columna('hasta')}::text AS hasta ` +
            `FROM ${avisos.table} AS aviso ` +
            `JOIN ${clases.table} AS clase ON ${avisos.joinFk('clase', 'aviso', 'clase')} ` +
            `JOIN ${dictados.table} AS dictado ON ${clases.joinFk('dictado', 'clase', 'dictado')} ` +
            `JOIN ${docentes.table} AS docente ON ${dictados.joinFk('docente', 'dictado', 'docente')} ` +
            `JOIN ${usuarios.table} AS profe ON ${docentes.joinFk('usuario', 'docente', 'profe')} ` +
            `JOIN ${alumnos.table} AS alumno ON ${avisos.joinFk('alumno', 'aviso', 'alumno')} ` +
            `JOIN ${usuarios.table} AS quien ON ${alumnos.joinFk('usuario', 'alumno', 'quien')} ` +
            `WHERE ${columna('usuario')} = $1 AND ${columna('visto')} IS NULL ` +
            `ORDER BY ${columna('creado')}, ${columna('id')} LIMIT $2`,
            [principal(res).id, browsing.clientRows],
        );
        res.json({avisos: rows} satisfies AvisosClaseResponse);
    });

    // los avisos que ya se mostraron no vuelven a aparecer; solo los propios
    router.post('/vistos', async (req, res) => {
        const ids = leerIdsVistos(req.body);
        if (ids.length) {
            await cambiarFilas(pool, 'avisos', {
                donde: `fila.${avisos.column('usuario')} = $1 AND fila.${avisos.column('id')} = ANY($2::text[]) ` +
                    `AND fila.${avisos.column('visto')} IS NULL`,
                valores: [principal(res).id, ids],
            }, {visto: new Date().toISOString()});
        }
        res.sendStatus(204);
    });

    router.use(apiErrorHandler);
    app.use('/api/clases/avisos', router);
}
