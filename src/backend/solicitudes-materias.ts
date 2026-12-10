/* Las solicitudes de materias: los docentes pueden pedirlas, sumarse y retirarse; el administrador
   puede consultar quiénes siguen adheridos. Las solicitudes y sus solicitantes quedan como historial. */

import express, {type Express} from 'express';
import type {Pool} from 'pg';
import {completeEntity} from 'system-definition';
import {principal, type Authentication} from './auth.js';
import {ApiFailure, apiErrorHandler, readObject} from './api-errors.js';
import {entitySql} from './entity-sql.js';
import {sqlCuentaActiva} from './cuenta-activa.js';
import {insertPreparedRow, prepareEntityWrite} from './entity-write.js';
import {textoBuscable} from './entity-query.js';
import {leerBusqueda} from './busqueda-nombre.js';
import {leerTexto} from './perfil-docente.js';
import {maximoMaterias} from './materias.js';
import type {DocenteSolicitudesDisponiblesResponse, DocenteSolicitudesPendientesResponse, SolicitudSolicitantesResponse} from './browser-contract.js';
import type {EntityName} from './api-contract.js';
import {myContext, myEntities} from './system.js';

const docentes = entitySql('docentes');
const dictados = entitySql('dictados');
const catalogoMaterias = entitySql('materias');
const solicitudes = entitySql('solicitudes');
const solicitantes = entitySql('solicitantes');
const usuarios = entitySql('usuarios');
const solicitudEntity = completeEntity(myContext, myEntities.solicitudes);
const solicitanteEntity = completeEntity(myContext, myEntities.solicitantes);
const dictadoEntity = completeEntity(myContext, myEntities.dictados);

export async function retirarAdhesionesActivas(db: Pick<Pool, 'query'>, idDocente: string): Promise<boolean> {
    const {rows} = await db.query<{id: string}>(
        `SELECT solicitud.${solicitudes.column('id')} AS id ` +
        `FROM ${solicitantes.table} AS solicitante ` +
        `JOIN ${solicitudes.table} AS solicitud ON ${solicitantes.joinFk('solicitud', 'solicitante', 'solicitud')} ` +
        `WHERE solicitante.${solicitantes.column('docente')} = $1 ` +
        `AND solicitante.${solicitantes.column('estado')} = 'activo' ` +
        `ORDER BY solicitud.${solicitudes.column('id')} ` +
        `FOR UPDATE OF solicitante, solicitud`,
        [idDocente],
    );
    const ids = rows.map(({id}) => id);
    if (!ids.length) return false;
    const retired = await db.query(
        `UPDATE ${solicitantes.table} SET ${solicitantes.column('estado')} = 'retirado' ` +
        `WHERE ${solicitantes.column('docente')} = $1 ` +
        `AND ${solicitantes.column('solicitud')} = ANY($2::text[]) ` +
        `AND ${solicitantes.column('estado')} = 'activo'`,
        [idDocente, ids],
    );
    if (retired.rowCount !== ids.length) {
        throw new ApiFailure(409, 'Las solicitudes cambiaron. Volvé a intentar la eliminación.');
    }
    await db.query(
        `UPDATE ${solicitudes.table} AS solicitud ` +
        `SET ${solicitudes.column('estado')} = 'retirada', ${solicitudes.column('fecha_cierre')} = now() ` +
        `WHERE solicitud.${solicitudes.column('id')} = ANY($1::text[]) ` +
        `AND solicitud.${solicitudes.column('estado')} = 'abierta' ` +
        `AND NOT EXISTS (SELECT 1 FROM ${solicitantes.table} AS solicitante ` +
        `WHERE solicitante.${solicitantes.column('solicitud')} = solicitud.${solicitudes.column('id')} ` +
        `AND solicitante.${solicitantes.column('estado')} = 'activo')`,
        [ids],
    );
    return true;
}

function leerIdsSolicitudes(value: unknown, permitirVacio = false): string[] {
    if (!Array.isArray(value)) throw new ApiFailure(400, 'La selección de solicitudes es inválida.');
    if (!permitirVacio && !value.length) throw new ApiFailure(400, 'Seleccioná al menos una solicitud.');
    const ids: string[] = [];
    for (const id of value) {
        if (typeof id !== 'string' || !id || id.trim() !== id || id.length > 100 || ids.includes(id)) {
            throw new ApiFailure(400, 'La selección de solicitudes es inválida.');
        }
        ids.push(id);
    }
    return ids;
}

export function registerSolicitudesMateriasApi(
    app: Express,
    pool: Pick<Pool, 'query' | 'connect'>,
    auth: Authentication,
    publish: (name: EntityName) => void = () => {},
): void {
    const adminRouter = express.Router();
    adminRouter.use(auth.requireUser, auth.requireRol('administrador'));
    adminRouter.get('/:id/solicitantes', async (req, res) => {
        const id = req.params['id'];
        if (!id || id.trim() !== id || id.length > 100) {
            throw new ApiFailure(400, 'La solicitud indicada no es válida.');
        }
        const {rows} = await pool.query<{nombre: string; apellido: string; usuario: string}>(
            `SELECT usuario.${usuarios.column('nombre')} AS nombre, usuario.${usuarios.column('apellido')} AS apellido, ` +
            `usuario.${usuarios.column('usuario')} AS usuario ` +
            `FROM ${solicitantes.table} AS solicitante ` +
            `JOIN ${docentes.table} AS docente ON ${solicitantes.joinFk('docente', 'solicitante', 'docente')} ` +
            `JOIN ${usuarios.table} AS usuario ON ${docentes.joinFk('usuario', 'docente', 'usuario')} ` +
            `WHERE solicitante.${solicitantes.column('solicitud')} = $1 ` +
            `AND solicitante.${solicitantes.column('estado')} = 'activo' ` +
            `AND ${sqlCuentaActiva('usuario')} ` +
            `ORDER BY usuario.${usuarios.column('apellido')} COLLATE "C", usuario.${usuarios.column('nombre')} COLLATE "C", ` +
            `usuario.${usuarios.column('usuario')} COLLATE "C"`,
            [id],
        );
        res.json({solicitantes: rows} satisfies SolicitudSolicitantesResponse);
    });
    adminRouter.use(apiErrorHandler);
    app.use('/api/admin/solicitudes', adminRouter);

    const router = express.Router();
    router.use(auth.requireUser, auth.requireRol('docente'));
    router.use(express.json({limit: '8kb'}));
    router.get('/', async (_req, res) => {
        const {rows} = await pool.query<{id: string; materia: string; aprobada: boolean}>(
            `SELECT solicitud.${solicitudes.column('id')} AS id, solicitud.${solicitudes.column('materia')} AS materia, ` +
            `(solicitud.${solicitudes.column('estado')} = 'aceptada') AS aprobada ` +
            `FROM ${solicitantes.table} AS solicitante JOIN ${solicitudes.table} AS solicitud ` +
            `ON ${solicitantes.joinFk('solicitud', 'solicitante', 'solicitud')} ` +
            `WHERE solicitante.${solicitantes.column('docente')} = $1 ` +
            `AND solicitante.${solicitantes.column('estado')} = 'activo' ` +
            `AND solicitud.${solicitudes.column('estado')} IN ('abierta', 'aceptada') ` +
            `AND (solicitud.${solicitudes.column('estado')} = 'abierta' OR NOT EXISTS (` +
            `SELECT 1 FROM ${dictados.table} AS dictado WHERE dictado.${dictados.column('docente')} = $1 ` +
            `AND dictado.${dictados.column('materia')} = solicitud.${solicitudes.column('materia')})) ` +
            `ORDER BY aprobada DESC, solicitud.${solicitudes.column('materia')}, solicitud.${solicitudes.column('id')}`,
            [principal(res).id],
        );
        res.json({solicitudes: rows} satisfies DocenteSolicitudesPendientesResponse);
    });
    router.get('/disponibles', async (req, res) => {
        const busqueda = leerBusqueda(req.query['q']);
        const materia = `solicitud.${solicitudes.column('materia')}`;
        const {rows} = await pool.query<{id: string; materia: string}>(
            `SELECT solicitud.${solicitudes.column('id')} AS id, ${materia} AS materia ` +
            `FROM ${solicitudes.table} AS solicitud ` +
            `WHERE solicitud.${solicitudes.column('estado')} = 'abierta' ` +
            `AND NOT EXISTS (SELECT 1 FROM ${solicitantes.table} AS solicitante ` +
            `WHERE solicitante.${solicitantes.column('solicitud')} = solicitud.${solicitudes.column('id')} ` +
            `AND solicitante.${solicitantes.column('docente')} = $1 ` +
            `AND solicitante.${solicitantes.column('estado')} = 'activo') ` +
            `AND strpos(${textoBuscable(materia)}, ${textoBuscable('$2')}) > 0 ` +
            `ORDER BY ${materia}, solicitud.${solicitudes.column('id')}`,
            [principal(res).id, busqueda],
        );
        res.json({solicitudes: rows} satisfies DocenteSolicitudesDisponiblesResponse);
    });
    router.post('/', async (req, res) => {
        const body = readObject(req.body, ['solicitudes', 'nuevaMateria']);
        const ids = leerIdsSolicitudes(body['solicitudes'], true);
        const nuevaMateriaLeida = body['nuevaMateria'] === null
            ? null
            : leerTexto(body['nuevaMateria'], 'nuevaMateria').trim();
        const nuevaMateria = nuevaMateriaLeida === '' ? null : nuevaMateriaLeida;
        if (!ids.length && nuevaMateria === null) {
            throw new ApiFailure(400, 'Seleccioná solicitudes o escribí una materia nueva.');
        }

        const idDocente = principal(res).id;
        const nuevaSolicitud = nuevaMateria === null ? undefined : await prepareEntityWrite(
            solicitudEntity,
            {materia: nuevaMateria, estado: 'abierta', fecha_cierre: null},
            'create',
        );

        const client = await pool.connect();
        let transactionStarted = false;
        let solicitudesActualizadas: {id: string; materia: string; aprobada: boolean}[] = [];
        try {
            await client.query('BEGIN');
            transactionStarted = true;

            if (nuevaMateria !== null) {
                await client.query(
                    `SELECT pg_advisory_xact_lock(hashtext(${textoBuscable('$1')}))`,
                    [nuevaMateria],
                );
                const yaExisteEnCatalogo = await client.query(
                    `SELECT 1 FROM ${catalogoMaterias.table} AS catalogo ` +
                    `WHERE ${textoBuscable(`catalogo.${catalogoMaterias.column('materia')}`)} = ${textoBuscable('$1')} LIMIT 1`,
                    [nuevaMateria],
                );
                if (yaExisteEnCatalogo.rowCount) {
                    throw new ApiFailure(409, 'Esa materia ya existe en el catálogo. Podés agregarla desde la lista de materias.');
                }
                const yaHaySolicitud = await client.query(
                    `SELECT solicitud.${solicitudes.column('id')} FROM ${solicitudes.table} AS solicitud ` +
                    `WHERE solicitud.${solicitudes.column('estado')} = 'abierta' ` +
                    `AND ${textoBuscable(`solicitud.${solicitudes.column('materia')}`)} = ${textoBuscable('$1')} ` +
                    `FOR UPDATE`,
                    [nuevaMateria],
                );
                if (yaHaySolicitud.rowCount) {
                    throw new ApiFailure(409, 'Ya hay una solicitud activa para esa materia. Seleccionala de la lista.');
                }
            }

            if (ids.length) {
                const seleccionadas = await client.query<{id: string; materia: string}>(
                    `SELECT solicitud.${solicitudes.column('id')} AS id, solicitud.${solicitudes.column('materia')} AS materia ` +
                    `FROM ${solicitudes.table} AS solicitud ` +
                    `WHERE solicitud.${solicitudes.column('id')} = ANY($1::text[]) ` +
                    `AND solicitud.${solicitudes.column('estado')} = 'abierta' ` +
                    `ORDER BY solicitud.${solicitudes.column('id')} FOR UPDATE`,
                    [ids],
                );
                if (seleccionadas.rowCount !== ids.length) {
                    throw new ApiFailure(409, 'Una o más solicitudes ya no están activas.');
                }
                const relaciones = await client.query<{solicitud: string; estado: string}>(
                    `SELECT ${solicitantes.column('solicitud')} AS solicitud, ${solicitantes.column('estado')} AS estado ` +
                    `FROM ${solicitantes.table} WHERE ${solicitantes.column('docente')} = $1 ` +
                    `AND ${solicitantes.column('solicitud')} = ANY($2::text[]) FOR UPDATE`,
                    [idDocente, ids],
                );
                const relacionesPorSolicitud = new Map(relaciones.rows.map(relacion => [relacion.solicitud, relacion.estado]));
                if (ids.some(id => relacionesPorSolicitud.get(id) === 'activo')) {
                    throw new ApiFailure(409, 'Ya participás en una o más de las solicitudes seleccionadas.');
                }
                for (const id of ids) {
                    if (relacionesPorSolicitud.get(id) === 'retirado') {
                        const reactivada = await client.query(
                            `UPDATE ${solicitantes.table} SET ${solicitantes.column('estado')} = 'activo' ` +
                            `WHERE ${solicitantes.column('solicitud')} = $1 AND ${solicitantes.column('docente')} = $2 ` +
                            `AND ${solicitantes.column('estado')} = 'retirado'`,
                            [id, idDocente],
                        );
                        if (reactivada.rowCount !== 1) {
                            throw new ApiFailure(409, 'Una o más solicitudes cambiaron. Actualizá la lista e intentá de nuevo.');
                        }
                    } else {
                        const relacion = await prepareEntityWrite(solicitanteEntity, {
                            solicitud: id,
                            docente: idDocente,
                            estado: 'activo',
                        }, 'create');
                        await insertPreparedRow(client, solicitanteEntity, relacion);
                    }
                }
                solicitudesActualizadas = seleccionadas.rows.map(solicitud => ({...solicitud, aprobada: false}));
            }

            if (nuevaSolicitud) {
                const idNuevaSolicitud = nuevaSolicitud['id'];
                const materiaNueva = nuevaSolicitud['materia'];
                if (typeof idNuevaSolicitud !== 'string' || typeof materiaNueva !== 'string') {
                    throw new Error('La solicitud no recibió sus datos generados correctamente.');
                }
                await insertPreparedRow(client, solicitudEntity, nuevaSolicitud);
                const relacion = await prepareEntityWrite(solicitanteEntity, {
                    solicitud: idNuevaSolicitud,
                    docente: idDocente,
                    estado: 'activo',
                }, 'create');
                await insertPreparedRow(client, solicitanteEntity, relacion);
                solicitudesActualizadas.push({id: idNuevaSolicitud, materia: materiaNueva, aprobada: false});
            }

            await client.query('COMMIT');
            transactionStarted = false;
        } catch (error) {
            if (transactionStarted) await client.query('ROLLBACK');
            if (error instanceof Error && 'code' in error && error.code === '23505') {
                throw new ApiFailure(409, 'Ya participás en esa solicitud o alguien la creó al mismo tiempo.');
            }
            throw error;
        } finally {
            client.release();
        }
        publish('solicitantes');
        if (nuevaSolicitud) publish('solicitudes');
        res.status(nuevaSolicitud ? 201 : 200).json({
            solicitudes: solicitudesActualizadas,
        } satisfies DocenteSolicitudesPendientesResponse);
    });
    router.post('/decisiones', async (req, res) => {
        const body = readObject(req.body, ['aceptar', 'rechazar']);
        const aceptar = leerIdsSolicitudes(body['aceptar'], true);
        const rechazar = leerIdsSolicitudes(body['rechazar'], true);
        if (!aceptar.length && !rechazar.length) {
            throw new ApiFailure(400, 'Seleccioná al menos una decisión para confirmar.');
        }
        if (rechazar.some(id => aceptar.includes(id))) {
            throw new ApiFailure(400, 'Una solicitud no puede aceptarse y rechazarse a la vez.');
        }

        const idDocente = principal(res).id;
        const ids = [...aceptar, ...rechazar].sort();
        const client = await pool.connect();
        let transactionStarted = false;
        try {
            await client.query('BEGIN');
            transactionStarted = true;
            const docente = await client.query<{id: string}>(
                `SELECT ${docentes.column('id')} AS id FROM ${docentes.table} ` +
                `WHERE ${docentes.column('id')} = $1 FOR UPDATE`,
                [idDocente],
            );
            if (!docente.rows[0]) throw new ApiFailure(404, 'No se encontró el perfil del docente.');
            const seleccionadas = await client.query<{id: string; materia: string}>(
                `SELECT solicitud.${solicitudes.column('id')} AS id, solicitud.${solicitudes.column('materia')} AS materia ` +
                `FROM ${solicitantes.table} AS solicitante JOIN ${solicitudes.table} AS solicitud ` +
                `ON ${solicitantes.joinFk('solicitud', 'solicitante', 'solicitud')} ` +
                `WHERE solicitante.${solicitantes.column('docente')} = $1 ` +
                `AND solicitud.${solicitudes.column('id')} = ANY($2::text[]) ` +
                `AND solicitante.${solicitantes.column('estado')} = 'activo' ` +
                `AND solicitud.${solicitudes.column('estado')} = 'aceptada' ` +
                `ORDER BY solicitud.${solicitudes.column('id')} FOR UPDATE OF solicitante, solicitud`,
                [idDocente, ids],
            );
            if (seleccionadas.rowCount !== ids.length) {
                throw new ApiFailure(409, 'Una o más solicitudes ya no están aprobadas para tu perfil. Actualizá la lista e intentá de nuevo.');
            }
            if (aceptar.length) {
                const {rows: conteo} = await client.query<{cantidad: number | string}>(
                    `SELECT count(*)::int AS cantidad FROM ${dictados.table} WHERE ${dictados.column('docente')} = $1`,
                    [idDocente],
                );
                if (Number(conteo[0]?.cantidad ?? 0) + aceptar.length > maximoMaterias) {
                    throw new ApiFailure(409, `No podés ofrecer más de ${maximoMaterias} materias.`);
                }
                const solicitudesPorId = new Map(seleccionadas.rows.map(solicitud => [solicitud.id, solicitud]));
                for (const id of aceptar) {
                    const solicitud = solicitudesPorId.get(id);
                    if (!solicitud) throw new Error('A confirmed request was not returned by the database.');
                    const dictado = await prepareEntityWrite(dictadoEntity, {
                        docente: idDocente,
                        materia: solicitud.materia,
                    }, 'create');
                    await insertPreparedRow(client, dictadoEntity, dictado);
                }
            }
            if (rechazar.length) {
                const retiradas = await client.query(
                    `UPDATE ${solicitantes.table} SET ${solicitantes.column('estado')} = 'retirado' ` +
                    `WHERE ${solicitantes.column('docente')} = $1 ` +
                    `AND ${solicitantes.column('solicitud')} = ANY($2::text[]) ` +
                    `AND ${solicitantes.column('estado')} = 'activo'`,
                    [idDocente, rechazar],
                );
                if (retiradas.rowCount !== rechazar.length) {
                    throw new ApiFailure(409, 'Una o más solicitudes cambiaron. Actualizá la lista e intentá de nuevo.');
                }
            }
            await client.query('COMMIT');
            transactionStarted = false;
        } catch (error) {
            if (transactionStarted) await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
        if (aceptar.length) publish('dictados');
        if (rechazar.length) publish('solicitantes');
        res.sendStatus(204);
    });
    router.delete('/', async (req, res) => {
        const body = readObject(req.body, ['ids']);
        const ids = leerIdsSolicitudes(body['ids']);
        const idDocente = principal(res).id;
        const client = await pool.connect();
        let transactionStarted = false;
        try {
            await client.query('BEGIN');
            transactionStarted = true;
            const seleccionadas = await client.query<{id: string}>(
                `SELECT solicitud.${solicitudes.column('id')} AS id ` +
                `FROM ${solicitantes.table} AS solicitante JOIN ${solicitudes.table} AS solicitud ` +
                `ON ${solicitantes.joinFk('solicitud', 'solicitante', 'solicitud')} ` +
                `WHERE solicitante.${solicitantes.column('docente')} = $1 ` +
                `AND solicitud.${solicitudes.column('id')} = ANY($2::text[]) ` +
                `AND solicitante.${solicitantes.column('estado')} = 'activo' ` +
                `AND solicitud.${solicitudes.column('estado')} = 'abierta' ` +
                `ORDER BY solicitud.${solicitudes.column('id')} ` +
                `FOR UPDATE OF solicitante, solicitud`,
                [idDocente, ids],
            );
            if (seleccionadas.rowCount !== ids.length) {
                throw new ApiFailure(409, 'Una o más solicitudes ya no están pendientes para tu perfil.');
            }
            const retiradas = await client.query(
                `UPDATE ${solicitantes.table} SET ${solicitantes.column('estado')} = 'retirado' ` +
                `WHERE ${solicitantes.column('docente')} = $1 ` +
                `AND ${solicitantes.column('solicitud')} = ANY($2::text[]) ` +
                `AND ${solicitantes.column('estado')} = 'activo'`,
                [idDocente, ids],
            );
            if (retiradas.rowCount !== ids.length) {
                throw new ApiFailure(409, 'Una o más solicitudes ya no están pendientes para tu perfil.');
            }
            await client.query(
                `UPDATE ${solicitudes.table} AS solicitud ` +
                `SET ${solicitudes.column('estado')} = 'retirada', ${solicitudes.column('fecha_cierre')} = now() ` +
                `WHERE solicitud.${solicitudes.column('id')} = ANY($1::text[]) ` +
                `AND solicitud.${solicitudes.column('estado')} = 'abierta' ` +
                `AND NOT EXISTS (SELECT 1 FROM ${solicitantes.table} AS solicitante ` +
                `WHERE solicitante.${solicitantes.column('solicitud')} = solicitud.${solicitudes.column('id')} ` +
                `AND solicitante.${solicitantes.column('estado')} = 'activo')`,
                [ids],
            );
            await client.query('COMMIT');
            transactionStarted = false;
        } catch (error) {
            if (transactionStarted) await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
        publish('solicitantes');
        publish('solicitudes');
        res.sendStatus(204);
    });
    router.use(apiErrorHandler);
    app.use('/api/docentes/solicitudes', router);
}
