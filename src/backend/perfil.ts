/* Mis datos (#80): cada uno corrige sus datos personales, el usuario y la fila del subtipo de su rol.
   Qué es un dato personal lo define datos-personales.ts, desde el SSOT (lo mismo que borra la
   eliminación de cuentas). El usuario y la contraseña no van acá: la contraseña se cambia en Mi
   cuenta con la actual (auth.ts); la disponibilidad del docente, en su grilla.
   Al guardar, la fila actual se completa con lo que cambió y se valida entera con prepareEntityWrite,
   con los mismos tipos y validadores que el alta y la planilla. */

import express, {type Express} from 'express';
import type {Pool, PoolClient} from 'pg';
import {quotePgIdentifier as quote} from '@system-definition/postgres-migrations';
import {ApiFailure, apiErrorHandler, readObject} from './api-errors.js';
import {principal, type Authentication} from './auth.js';
import {entityInputs} from './column-security.js';
import {entityTable, prepareEntityWrite} from './entity-write.js';
import {verificarModalidades} from './modalidades.js';
import {datosPersonales as editables, escribibles, esRolRegistrable, subtipos, usuarios, type Entidad} from './datos-personales.js';
import type {EntityName} from './api-contract.js';
import type {EntityRow, LoginResponse, PerfilCampos, PerfilResponse, RolRegistrable} from './browser-contract.js';

const noEditables = (entity: Entidad): string[] => {
    const nombres = new Set(editables(entity).map(field => field.name));
    return escribibles(entity).map(field => field.name).filter(name => !nombres.has(name));
};
const campos = (rol: RolRegistrable): PerfilCampos => ({
    usuario: entityInputs(usuarios, noEditables(usuarios)),
    perfil: entityInputs(subtipos[rol], noEditables(subtipos[rol])),
});

// la fila tal como la ve el navegador (to_jsonb: fechas como texto ISO, como en la planilla)
async function filaActual(db: Pick<Pool, 'query'>, entity: Entidad, id: string, bloquear = false): Promise<Record<string, unknown>> {
    const {rows} = await db.query<{fila: Record<string, unknown>}>(
        `SELECT to_jsonb(fila) AS fila FROM ${entityTable(entity.name)} AS fila WHERE ${quote('id')} = $1${bloquear ? ' FOR UPDATE' : ''}`, [id]);
    if (!rows[0]) throw new ApiFailure(404, 'No se encontró tu perfil.');
    return rows[0].fila;
}
const valores = (entity: Entidad, fila: Record<string, unknown>): EntityRow =>
    Object.fromEntries(editables(entity).map(field => [field.inputName, fila[field.name] ?? null])) as EntityRow;

/* Lo que manda el navegador: exactamente los campos editables. Se completa con el resto de los
   escribibles de la fila actual (sin la contraseña, que en una actualización es optativa). */
function filaCompleta(entity: Entidad, actual: Record<string, unknown>, enviado: unknown): Record<string, unknown> {
    const cambios = readObject(enviado, editables(entity).map(field => field.inputName));
    const resto = escribibles(entity).filter(field => field.transform !== 'password' && !Object.hasOwn(cambios, field.inputName));
    return {...Object.fromEntries(resto.map(field => [field.inputName, actual[field.name] ?? null])), ...cambios};
}

async function actualizar(client: PoolClient, entity: Entidad, fila: Record<string, unknown>, id: string): Promise<void> {
    const nombres = Object.keys(fila).filter(nombre => nombre !== 'id');
    await client.query(
        `UPDATE ${entityTable(entity.name)} SET ${nombres.map((nombre, i) => `${quote(nombre)} = $${i + 1}`).join(', ')} ` +
        `WHERE ${quote('id')} = $${nombres.length + 1}`, [...nombres.map(nombre => fila[nombre]), id]);
}

export function registerPerfilApi(app: Express, pool: Pick<Pool, 'connect' | 'query'>, auth: Authentication,
    publish: (name: EntityName) => void = () => {}): void {
    const router = express.Router();
    router.use(auth.requireUser);
    router.use(express.json({limit: '8kb'}));
    const rolDe = (rol: string): RolRegistrable => {
        if (!esRolRegistrable(rol)) throw new ApiFailure(404, 'Tu cuenta no tiene datos de perfil para editar.');
        return rol;
    };

    router.get('/', async (_req, res) => {
        const {id, rol: rolSesion} = principal(res);
        const rol = rolDe(rolSesion);
        const [usuario, perfil] = await Promise.all([filaActual(pool, usuarios, id), filaActual(pool, subtipos[rol], id)]);
        res.json({rol, campos: campos(rol), valores: {usuario: valores(usuarios, usuario), perfil: valores(subtipos[rol], perfil)}} satisfies PerfilResponse);
    });

    router.put('/', async (req, res) => {
        const {id, rol: rolSesion} = principal(res);
        const rol = rolDe(rolSesion);
        const body = readObject(req.body, ['usuario', 'perfil']);
        const client = await pool.connect();
        let sesion: Parameters<Authentication['issueToken']>[0];
        try {
            await client.query('BEGIN');
            // las dos filas bloqueadas: nadie las cambia entre que se leen y se escriben
            const actualUsuario = await filaActual(client, usuarios, id, true);
            const actualPerfil = await filaActual(client, subtipos[rol], id, true);
            const filaUsuario = await prepareEntityWrite(usuarios, filaCompleta(usuarios, actualUsuario, body['usuario']), 'update');
            const filaPerfil = await prepareEntityWrite(subtipos[rol], filaCompleta(subtipos[rol], actualPerfil, body['perfil']), 'update');
            await actualizar(client, usuarios, filaUsuario, id);
            await actualizar(client, subtipos[rol], filaPerfil, id);
            // sin dirección no puede seguir ofreciendo clases en su lugar (modalidades.ts)
            if (rol === 'docente') await verificarModalidades(client, id);
            await client.query('COMMIT');
            sesion = {...actualUsuario, ...filaUsuario} as typeof sesion;
        } catch (error) {
            await client.query('ROLLBACK');
            if (error instanceof Error && 'code' in error && error.code === '23505') throw new ApiFailure(409, 'Ese email ya lo usa otra cuenta.');
            throw error;
        } finally {
            client.release();
        }
        publish(usuarios.name as EntityName);
        publish(subtipos[rol].name as EntityName);
        /* Cambiar el usuario renueva su version_sesion (onUpdate del SSOT): las demás sesiones de la
           cuenta se cierran. Quien hizo el cambio sigue adentro con un token nuevo. */
        res.json(await auth.issueToken(sesion) satisfies LoginResponse);
    });
    router.use(apiErrorHandler);
    app.use('/api/perfil', router);
}
