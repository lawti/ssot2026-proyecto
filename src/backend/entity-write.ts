import {randomUUID} from 'node:crypto';
import type {Pool} from 'pg';
import {completeEntity, instanceProblems, validateInstance, type EntityInfo} from 'system-definition';
import {quotePgIdentifier as quote} from '@system-definition/postgres-migrations';
import {myContext, myEntities} from './system.js';
import type {EntityName, StoredRow} from './api-contract.js';
import {databaseSettings} from './database.js';
import {ApiFailure, readObject} from './api-errors.js';
import {allowedFields} from './column-security.js';
import {hashPassword, readPassword, readUsername} from './credentials.js';

export const entityTable = (name: string): string => `${quote(databaseSettings.database.schema)}.${quote(name)}`;

export async function prepareEntityWrite(entity: EntityInfo<typeof myContext>, body: unknown, operation: 'create' | 'update'): Promise<Record<string, unknown>> {
    const fields = Object.values(allowedFields(entity, 'write'));
    const optional = fields.filter(field => operation === 'update' && field.transform === 'password');
    const required = fields.filter(field => !optional.includes(field));
    const input = readObject(body, required.map(field => field.inputName), optional.map(field => field.inputName));
    const supplied = fields.filter(field => Object.hasOwn(input, field.inputName));
    const row = Object.fromEntries(supplied.map(field => [field.name, input[field.inputName]]));
    const problems = instanceProblems(myContext, Object.fromEntries(supplied.map(field => [field.name, {...field, type: field.inputType}])), row)
        .map(problem => ({...problem, field: problem.field === null ? null : entity.fields[problem.field]?.inputName ?? problem.field}));
    if (problems.length) throw new ApiFailure(400, problems.map(p => `${p.field ?? ''}: ${p.messageKey}`).join('; '), problems);
    const validation = validateInstance(myContext.validators, entity.validators, row);
    if (validation.length) throw new ApiFailure(400, validation.map(p => p.messageKey).join('; '), validation);
    for (const field of supplied) {
        if (field.transform === 'username') row[field.name] = readUsername(row[field.name]);
        if (field.transform === 'password') row[field.name] = await hashPassword(readPassword(row[field.name]));
    }
    const passwordChanged = supplied.some(field => field.transform === 'password');
    for (const field of Object.values(entity.fields)) {
        const generated = operation === 'create' ? field.onCreate : field.onUpdate;
        if (generated !== null) row[field.name] = generated === 'uuid' ? randomUUID() : generated === 'now' ? new Date().toISOString() : '[]';
        if (passwordChanged && field.onPasswordChange === 'empty-array') row[field.name] = '[]';
    }
    return row;
}

export async function insertPreparedRow(db: Pick<Pool, 'query'>, entity: EntityInfo<typeof myContext>, row: Record<string, unknown>): Promise<void> {
    const names = Object.keys(row);
    await db.query(`INSERT INTO ${entityTable(entity.name)} (${names.map(quote).join(', ')}) VALUES (${names.map((_, i) => `$${i + 1}`).join(', ')})`, names.map(name => row[name]));
}

type Cambios<E extends EntityName> = Partial<StoredRow<E>>;

/* Un cambio sobre filas que ya existen (un cambio de estado, una marca de visto) pasa por el SSOT
   como cualquier otra escritura. Se bloquean las filas de `nombre` que cumplen `donde` (sobre el
   alias `alias`), a cada una se le aplican sus cambios, se valida la fila entera (los tipos y las
   reglas de fila, con todos sus campos) y recién ahí se escribe. La escritura repite `donde`: si no
   hay una transacción que sostenga el bloqueo y otro cambió la fila en el medio, la que ya no lo
   cumple queda afuera, como con un UPDATE condicional. Devuelve las filas como quedaron. */
export async function cambiarFilas<E extends EntityName>(
    db: Pick<Pool, 'query'>,
    nombre: E,
    {donde, valores = [], alias = 'fila'}: {donde: string; valores?: readonly unknown[]; alias?: string},
    cambios: Cambios<E> | ((fila: StoredRow<E>) => Cambios<E>),
): Promise<StoredRow<E>[]> {
    const definicion: (typeof myEntities)[EntityName] = myEntities[nombre];
    const entity: EntityInfo<typeof myContext> = completeEntity(myContext, definicion);
    const tabla = `${entityTable(nombre)} AS ${alias}`;
    const clave = entity.pk.map(campo => `${alias}.${quote(campo)}`);
    const {rows} = await db.query<{fila: StoredRow<E>}>(
        `SELECT to_jsonb(${alias}) AS fila FROM ${tabla} WHERE ${donde} ORDER BY ${clave.join(', ')} FOR UPDATE OF ${alias}`,
        [...valores],
    );
    const cambiadas: StoredRow<E>[] = [];
    for (const {fila} of rows) {
        const cambio: Record<string, unknown> = {...(typeof cambios === 'function' ? cambios(fila) : cambios)};
        for (const field of Object.values(entity.fields)) {
            if (field.onUpdate !== null) cambio[field.name] = randomUUID();
        }
        const nueva = {...fila, ...cambio} as StoredRow<E>;
        const problems = [
            ...instanceProblems(myContext, entity.fields, nueva),
            ...validateInstance(myContext.validators, entity.validators, nueva as Record<string, unknown>),
        ];
        if (problems.length) throw new ApiFailure(400, problems.map(p => `${p.field ?? ''}: ${p.messageKey}`).join('; '), problems);
        const nombres = Object.keys(cambio);
        const desde = valores.length + 1;
        const {rowCount} = await db.query(
            `UPDATE ${tabla} SET ${nombres.map((campo, i) => `${quote(campo)} = $${desde + i}`).join(', ')} ` +
            `WHERE ${clave.map((columna, i) => `${columna} = $${desde + nombres.length + i}`).join(' AND ')} AND (${donde})`,
            [...valores, ...nombres.map(campo => cambio[campo]), ...entity.pk.map(campo => (fila as Record<string, unknown>)[campo])],
        );
        if (rowCount === 1) cambiadas.push(nueva);
    }
    return cambiadas;
}
