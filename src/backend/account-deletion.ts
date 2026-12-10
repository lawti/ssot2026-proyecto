import express, {type Express} from 'express';
import type {Pool} from 'pg';
import {randomBytes, randomUUID} from 'node:crypto';
import {ApiFailure, apiErrorHandler, readObject} from './api-errors.js';
import {authenticationLimit, principal, type Authentication} from './auth.js';
import {hashPassword, readPassword, verifyPassword} from './credentials.js';
import {entitySql} from './entity-sql.js';
import {cuentaActiva, sqlCuentaActiva} from './cuenta-activa.js';
import type {EntityName} from './api-contract.js';
import type {EstadoClase, EstadoParticipante} from './browser-contract.js';
import {avisar, bloquearAlumnos, estadosActivos, participantesActivos, sacarDeSolicitud} from './participaciones.js';
import {retirarAdhesionesActivas} from './solicitudes-materias.js';
import {quotePgIdentifier as quote} from '@system-definition/postgres-migrations';
import {entityTable} from './entity-write.js';
import {subtipos, usuarios, valoresAnonimos, type Entidad} from './datos-personales.js';

const confirmacionRequerida = 'Deseo eliminar mi cuenta y entiendo que esta acción es irreversible';
const adminsLock = 'ssot2026:account-deletion';
const cuentas = entitySql('usuarios');
const amistades = entitySql('amistades');
const clases = entitySql('clases');
const participantes = entitySql('participantes');

/* Borra los datos personales de la cuenta en esa entidad (el usuario o su subtipo): qué datos son y
   qué queda en cada uno lo define datos-personales.ts desde el SSOT. `extra`: otros campos a vaciar. */
async function anonimizar(db: Pick<Pool, 'query'>, entity: Entidad, id: string, extra: Record<string, null> = {}): Promise<number> {
    const valores = {...valoresAnonimos(entity), ...extra};
    const nombres = Object.keys(valores);
    const {rowCount} = await db.query(
        `UPDATE ${entityTable(entity.name)} SET ${nombres.map((nombre, i) => `${quote(nombre)} = $${i + 1}`).join(', ')} ` +
        `WHERE ${quote('id')} = $${nombres.length + 1}`,
        [...nombres.map(nombre => valores[nombre]), id],
    );
    return rowCount ?? 0;
}

async function retirarClasesAlumno(db: Pick<Pool, 'query'>, idAlumno: string): Promise<boolean> {
    await bloquearAlumnos(db, [idAlumno]);
    const {rows} = await db.query<{id: string; docente: string; estado: 'pendiente' | 'aceptada'}>(
        `SELECT clase.${clases.column('id')} AS id, clase.${clases.column('docente')} AS docente, ` +
        `clase.${clases.column('estado')} AS estado ` +
        `FROM ${participantes.table} AS participante ` +
        `JOIN ${clases.table} AS clase ON ${participantes.joinFk('clase', 'participante', 'clase')} ` +
        `WHERE participante.${participantes.column('alumno')} = $1 ` +
        `AND participante.${participantes.column('estado')} = ANY($2::text[]) ` +
        `AND clase.${clases.column('estado')} = ANY($3::text[]) ` +
        `ORDER BY clase.${clases.column('id')} FOR UPDATE OF clase`,
        [idAlumno, estadosActivos, ['pendiente', 'aceptada'] satisfies EstadoClase[]],
    );
    for (const clase of rows) {
        if (clase.estado === 'pendiente') {
            await sacarDeSolicitud(db, clase.id, clase.docente, idAlumno, 'baja', 'retirada');
            continue;
        }

        const activos = await participantesActivos(db, clase.id);
        const propio = activos.find(({alumno}) => alumno === idAlumno);
        if (!propio) continue;
        const restantes = activos.filter(({alumno}) => alumno !== idAlumno);
        const update = await db.query(
            `UPDATE ${participantes.table} SET ${participantes.column('estado')} = $1 ` +
            `WHERE ${participantes.column('clase')} = $2 AND ${participantes.column('alumno')} = $3 ` +
            `AND ${participantes.column('estado')} = $4`,
            [(propio.estado === 'aceptado' ? 'baja' : 'rechazado') satisfies EstadoParticipante, clase.id, idAlumno, propio.estado],
        );
        if (update.rowCount !== 1) throw new ApiFailure(409, 'Una clase cambió. Volvé a intentar la eliminación.');
        if (restantes.length) {
            await avisar(db, [...restantes.map(({alumno}) => alumno), clase.docente], clase.id, idAlumno, 'baja');
            continue;
        }

        const closed = await db.query(
            `UPDATE ${clases.table} SET ${clases.column('estado')} = 'cancelada', ` +
            `${clases.column('motivo_cancelacion')} = $1, ${clases.column('causa_cierre')} = 'sin_alumnos' ` +
            `WHERE ${clases.column('id')} = $2 AND ${clases.column('estado')} = 'aceptada'`,
            ['El último alumno eliminó su cuenta.', clase.id],
        );
        if (closed.rowCount !== 1) throw new ApiFailure(409, 'Una clase cambió. Volvé a intentar la eliminación.');
        await avisar(db, [clase.docente], clase.id, idAlumno, 'baja');
    }
    return rows.length > 0;
}

async function cancelarClasesDocente(db: Pick<Pool, 'query'>, idDocente: string): Promise<boolean> {
    const activeStudents = await db.query<{alumno: string}>(
        `SELECT DISTINCT participante.${participantes.column('alumno')} AS alumno ` +
        `FROM ${clases.table} AS clase ` +
        `JOIN ${participantes.table} AS participante ON ${participantes.joinFk('clase', 'participante', 'clase')} ` +
        `WHERE clase.${clases.column('docente')} = $1 ` +
        `AND clase.${clases.column('estado')} = ANY($2::text[]) ` +
        `AND participante.${participantes.column('estado')} = ANY($3::text[]) ` +
        `ORDER BY participante.${participantes.column('alumno')}`,
        [idDocente, ['pendiente', 'aceptada'] satisfies EstadoClase[], estadosActivos],
    );
    await bloquearAlumnos(db, activeStudents.rows.map(({alumno}) => alumno));

    const {rows} = await db.query<{id: string; estado: 'pendiente' | 'aceptada'}>(
        `SELECT ${clases.column('id')} AS id, ${clases.column('estado')} AS estado ` +
        `FROM ${clases.table} WHERE ${clases.column('docente')} = $1 ` +
        `AND ${clases.column('estado')} = ANY($2::text[]) ` +
        `ORDER BY ${clases.column('id')} FOR UPDATE`,
        [idDocente, ['pendiente', 'aceptada'] satisfies EstadoClase[]],
    );
    for (const clase of rows) {
        const estado = clase.estado === 'aceptada' ? 'cancelada' : 'rechazada';
        const updated = await db.query(
            `UPDATE ${clases.table} SET ${clases.column('estado')} = $1, ` +
            `${clases.column('motivo_cancelacion')} = $2, ${clases.column('causa_cierre')} = 'docente' ` +
            `WHERE ${clases.column('id')} = $3 AND ${clases.column('estado')} = $4`,
            [estado, 'El docente eliminó su cuenta.', clase.id, clase.estado],
        );
        if (updated.rowCount !== 1) throw new ApiFailure(409, 'Una clase cambió. Volvé a intentar la eliminación.');
        const alumnosActivos = await participantesActivos(db, clase.id);
        for (const participante of alumnosActivos) {
            await avisar(db, [participante.alumno], clase.id, participante.alumno, 'cancelacion');
        }
    }
    return rows.length > 0;
}

export function registerAccountDeletionApi(
    app: Express, pool: Pick<Pool, 'query' | 'connect'>, auth: Authentication,
    publish: (name: EntityName) => void = () => {},
): void {
    const router = express.Router();
    router.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
    router.use(express.json({limit: '8kb'}));
    const limit = authenticationLimit();

    router.delete('/', auth.requireUser, limit, async (req, res) => {
        const body = readObject(req.body, ['confirmacion', 'contrasena']);
        if (body['confirmacion'] !== confirmacionRequerida) {
            throw new ApiFailure(400, 'La frase de confirmación no coincide.');
        }
        const password = readPassword(body['contrasena']);
        const identity = principal(res);
        const client = await pool.connect();
        let transactionStarted = false;
        let entitiesToPublish = new Set<EntityName>();
        try {
            await client.query('BEGIN');
            transactionStarted = true;
            await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [adminsLock]);

            const {rows} = await cuentas.select('id', 'rol', 'contrasena_hash', 'eliminada')
                .query(client, `WHERE ${cuentas.column('id')} = $1 FOR UPDATE`, [identity.id]);
            const account = rows[0];
            if (!account || !cuentaActiva(account)) throw new ApiFailure(401, 'La sesión ya no es válida.');
            if (!await verifyPassword(password, account.contrasena_hash)) {
                throw new ApiFailure(403, 'La contraseña actual es incorrecta.');
            }

            if (account.rol === 'administrador') {
                const admins = await client.query(
                    `SELECT ${cuentas.column('id')} FROM ${cuentas.table} ` +
                    `WHERE ${cuentas.column('rol')} = 'administrador' AND ${sqlCuentaActiva()} ` +
                    `ORDER BY ${cuentas.column('id')} FOR UPDATE`,
                );
                if (admins.rows.length <= 1) {
                    throw new ApiFailure(409, 'No se puede eliminar la última cuenta administradora.');
                }
            }

            if (account.rol === 'alumno') {
                await retirarClasesAlumno(client, identity.id);
                await client.query(
                    `DELETE FROM ${amistades.table} WHERE ${amistades.column('alumno_a')} = $1 OR ${amistades.column('alumno_b')} = $1`,
                    [identity.id],
                );
                if (await anonimizar(client, subtipos.alumno, identity.id) !== 1) {
                    throw new ApiFailure(409, 'No se encontró el perfil de alumno de esta cuenta.');
                }
                entitiesToPublish = new Set(['participantes', 'amistades', 'clases', 'avisos', 'alumnos']);
            } else if (account.rol === 'docente') {
                await cancelarClasesDocente(client, identity.id);
                await retirarAdhesionesActivas(client, identity.id);
                // la agenda no es un dato personal, pero sin ella el docente deja de aparecer en las búsquedas
                if (await anonimizar(client, subtipos.docente, identity.id, {disponibilidad: null} satisfies Partial<Record<keyof typeof subtipos.docente.fields, null>>) !== 1) {
                    throw new ApiFailure(409, 'No se encontró el perfil de docente de esta cuenta.');
                }
                entitiesToPublish = new Set(['clases', 'avisos', 'solicitantes', 'solicitudes', 'docentes']);
            }

            const username = `eliminada-${identity.id}`;
            const passwordHash = await hashPassword(randomBytes(32).toString('hex'));
            await anonimizar(client, usuarios, identity.id);
            const updated = await client.query(
                `UPDATE ${cuentas.table} SET ${cuentas.column('usuario')} = $1, ` +
                `${cuentas.column('contrasena_hash')} = $2, ` +
                `${cuentas.column('recuperacion_hashes')} = '[]', ${cuentas.column('version_sesion')} = $3, ` +
                `${cuentas.column('eliminada')} = TRUE WHERE ${cuentas.column('id')} = $4 ` +
                `AND ${sqlCuentaActiva()}`,
                [username, passwordHash, randomUUID(), identity.id],
            );
            if (updated.rowCount !== 1) throw new ApiFailure(409, 'La cuenta cambió. Volvé a intentar.');

            await client.query('COMMIT');
            transactionStarted = false;
        } catch (error) {
            if (transactionStarted) await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }

        entitiesToPublish.add('usuarios');
        for (const entity of entitiesToPublish) publish(entity);
        res.sendStatus(204);
    });

    router.use(apiErrorHandler);
    app.use('/api/account', router);
}
