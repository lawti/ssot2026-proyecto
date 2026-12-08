import type {Pool} from 'pg';
import {completeEntity} from 'system-definition';
import {authenticationEntity, materiaLibre, myContext, myEntities} from './system.js';
import {entityTable, insertPreparedRow, prepareEntityWrite} from './entity-write.js';
import {createRecoveryCodes} from './credentials.js';
import type {EntityCreate, StoredRow} from './api-contract.js';

export type BootstrapResult = {created: false} | {created: true; usuario: string; codes: string[]};
type BootstrapCredentials = {username: string | undefined; password: string | undefined};

export async function initializeUsers(pool: Pool, credentials: BootstrapCredentials = {
    username: process.env['AUTH_ADMIN_USERNAME'], password: process.env['AUTH_ADMIN_PASSWORD'],
}): Promise<BootstrapResult> {
    const entity = completeEntity(myContext, myEntities[authenticationEntity]);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`${entityTable(entity.name)}:bootstrap`]);
        const existing = await client.query(`SELECT 1 FROM ${entityTable(entity.name)} LIMIT 1`);
        if (existing.rows.length) {
            await client.query('COMMIT');
            return {created: false};
        }
        if (!credentials.username || !credentials.password) {
            throw new Error('Configurá AUTH_ADMIN_USERNAME y AUTH_ADMIN_PASSWORD para inicializar la tabla de usuarios vacía.');
        }
        // El primer usuario es el administrador: un rol sin fila de subtipo (no es alumno ni docente).
        const input = {
            usuario: credentials.username, contrasena: credentials.password,
            nombre: 'Administrador', apellido: credentials.username, rol: 'administrador',
            email: null, telefono: null, fecha_nacimiento: null,
        } satisfies EntityCreate<typeof authenticationEntity>;
        const row = await prepareEntityWrite(entity, input, 'create');
        const recovery = createRecoveryCodes();
        Object.assign(row, {recuperacion_hashes: recovery.hashes} satisfies Partial<StoredRow<typeof authenticationEntity>>);
        await insertPreparedRow(client, entity, row);
        await client.query('COMMIT');
        return {created: true, usuario: String(row[entity.fields.usuario.name]), codes: recovery.codes};
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
}

/** La materia especial "Libre" (system.ts) está siempre en el catálogo: si falta, se crea. */
export async function asegurarMateriaLibre(pool: Pick<Pool, 'query'>): Promise<void> {
    const materias = completeEntity(myContext, myEntities.materias);
    const row = await prepareEntityWrite(materias, {materia: materiaLibre}, 'create');
    await pool.query(`INSERT INTO ${entityTable(materias.name)} (materia) VALUES ($1) ON CONFLICT DO NOTHING`, [row['materia']]);
}

export function reportInitialization(result: BootstrapResult): void {
    if (result.created) console.log(`Usuario inicial creado: ${result.usuario}. Guardá estos códigos de recuperación; no se mostrarán de nuevo:\n${result.codes.join('\n')}`);
}
