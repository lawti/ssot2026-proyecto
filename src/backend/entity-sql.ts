import type {Pool} from 'pg';
import {completeEntity, type EntityInfo} from 'system-definition';
import {quotePgIdentifier as quote} from '@system-definition/postgres-migrations';
import type {EntityName, StoredRow} from './api-contract.js';
import {entityTable} from './entity-write.js';
import {myContext, myEntities} from './system.js';

/** La condición de un join por una fk del SSOT: cada campo de la fk (en `desde`) contra el campo
    que referencia (en `hacia`). Los alias van sin comillas; los campos, con. */
export function condicionFk(fields: Readonly<Record<string, string>>, desde: string, hacia: string): string {
    return Object.entries(fields).map(([source, target]) => `${desde}.${quote(source)} = ${hacia}.${quote(target)}`).join(' AND ');
}

/** Static backend queries use SSOT field names; values remain SQL parameters. */
export function entitySql<E extends EntityName>(name: E) {
    type Field = keyof StoredRow<E> & string;
    const table = entityTable(name);
    const column = (field: Field): string => quote(field);
    const definition: (typeof myEntities)[EntityName] = myEntities[name];
    const {fks}: EntityInfo<typeof myContext> = completeEntity(myContext, definition);
    return {
        table, column,
        /** El `ON` de un join de esta entidad (alias `alias`) con la que referencia su fk `fk`
            (alias `destino`), con los campos que declara el SSOT para esa fk. */
        joinFk(fk: keyof (typeof myEntities)[E]['fks'] & string, alias: string, destino: string): string {
            return condicionFk(fks[fk]!.fields, alias, destino);
        },
        select<const Fields extends readonly [Field, ...Field[]]>(...fields: Fields) {
            return {
                fields,
                query(db: Pick<Pool, 'query'>, suffix = '', values: unknown[] = []) {
                    return db.query<Pick<StoredRow<E>, Fields[number]>>(
                        `SELECT ${fields.map(column).join(', ')} FROM ${table} ${suffix}`, values);
                },
            };
        },
    };
}
