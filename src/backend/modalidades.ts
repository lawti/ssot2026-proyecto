/* Cómo da clases cada docente (system.ts, modalidad): en su dirección, en un lugar que propone el
   alumno (a domicilio) o virtual. Acá están las reglas entre tablas que no caben en una fila (ofrece
   al menos una; "en su lugar" solo con su dirección y su zona cargadas: la dirección es privada hasta
   que acepta, y la zona es lo que el alumno ve antes) y lo que comparten el registro, la
   Configuración, la búsqueda y la reserva. */

import type {Pool} from 'pg';
import {completeEntity} from 'system-definition';
import {ApiFailure} from './api-errors.js';
import {entitySql} from './entity-sql.js';
import {insertPreparedRow, prepareEntityWrite} from './entity-write.js';
import {myContext, myEntities} from './system.js';
import {appTypeDefs} from './value-types.js';
import type {Modalidad} from './browser-contract.js';

export type {Modalidad};
export const todasLasModalidades: readonly Modalidad[] = appTypeDefs.modalidad.values;

const modalidades = entitySql('modalidades');
const docentes = entitySql('docentes');
const modalidadEntity = completeEntity(myContext, myEntities.modalidades);
type Db = Pick<Pool, 'query'>;

/** La forma de una clase al reservarla: virtual; presencial sin dirección, en el lugar del docente
    (que la pone al aceptar, system.ts clase.ubicacion); o con la dirección que propone el alumno. */
export function modalidadDeReserva({presencial, ubicacion}: {presencial: unknown; ubicacion: unknown}): Modalidad {
    if (presencial !== true) return 'virtual';
    return ubicacion === null ? 'en_su_lugar' : 'a_domicilio';
}

/** Las que puede ofrecer un docente: "en su lugar" solo si tiene dirección y zona. Es lo que ofrece
    de entrada, al registrarse o si no tenía ninguna. */
export const modalidadesPosibles = (tieneLugar: boolean): Modalidad[] =>
    todasLasModalidades.filter(modalidad => modalidad !== 'en_su_lugar' || tieneLugar);

const tieneTexto = (valor: string | null | undefined): boolean => !!valor?.trim();

/** Una lista de modalidades: valores del tipo del SSOT, sin repetir. */
export function leerModalidades(value: unknown): Modalidad[] {
    if (!Array.isArray(value) || new Set(value).size !== value.length ||
        value.some(modalidad => !appTypeDefs.modalidad.values.includes(modalidad as Modalidad))) {
        throw new ApiFailure(400, `Las modalidades se envían como una lista sin repetir de: ${todasLasModalidades.join(', ')}.`);
    }
    return value as Modalidad[];
}

/** Lo que ofrece el docente, si tiene dirección (sin decir cuál) y su zona, que es pública. */
export async function modalidadesDe(db: Db, docente: string): Promise<{modalidades: Modalidad[]; tieneDireccion: boolean; zona: string | null}> {
    const {rows} = await db.query<{modalidad: Modalidad | null; direccion: string | null; zona: string | null}>(
        `SELECT ofrecida.${modalidades.column('modalidad')} AS modalidad, docente.${docentes.column('direccion')} AS direccion, ` +
        `docente.${docentes.column('zona')} AS zona ` +
        `FROM ${docentes.table} AS docente ` +
        `LEFT JOIN ${modalidades.table} AS ofrecida ON ${modalidades.joinFk('docente', 'ofrecida', 'docente')} ` +
        `WHERE docente.${docentes.column('id')} = $1`,
        [docente],
    );
    if (!rows.length) throw new ApiFailure(404, 'No se encontró ese docente.');
    const ofrecidas = new Set(rows.flatMap(({modalidad}) => modalidad ? [modalidad] : []));
    const {direccion, zona} = rows[0]!;
    return {modalidades: todasLasModalidades.filter(modalidad => ofrecidas.has(modalidad)), tieneDireccion: tieneTexto(direccion),
        zona: tieneTexto(zona) ? zona!.trim() : null};
}

/** Las reglas entre tablas, dentro de la transacción que cambió las modalidades o la dirección. */
export async function verificarModalidades(db: Db, docente: string): Promise<void> {
    const {modalidades: ofrecidas, tieneDireccion, zona} = await modalidadesDe(db, docente);
    if (!ofrecidas.length) throw new ApiFailure(400, 'Elegí al menos una forma de dar clases.');
    if (ofrecidas.includes('en_su_lugar') && (!tieneDireccion || zona === null)) {
        throw new ApiFailure(400, 'Para dar clases en tu dirección, cargá tu dirección y tu zona en tus datos personales.');
    }
}

/** Las modalidades nuevas del docente, cada fila por el SSOT; quien llama verifica las reglas. */
export async function insertarModalidades(db: Db, docente: string, elegidas: readonly Modalidad[]): Promise<void> {
    for (const modalidad of elegidas) {
        await insertPreparedRow(db, modalidadEntity, await prepareEntityWrite(modalidadEntity, {docente, modalidad}, 'create'));
    }
}

/** Reemplaza lo que ofrece el docente, dentro de una transacción. */
export async function guardarModalidades(db: Db, docente: string, elegidas: readonly Modalidad[]): Promise<void> {
    await db.query(`DELETE FROM ${modalidades.table} WHERE ${modalidades.column('docente')} = $1`, [docente]);
    await insertarModalidades(db, docente, elegidas);
    await verificarModalidades(db, docente);
}

/** SQL: el docente `alias` ofrece alguna de las modalidades del parámetro (una lista); "en su
    lugar" cuenta solo si tiene dirección. */
export function sqlOfreceAlguna(alias: string, parametro: string): string {
    const modalidad = `ofrecida.${modalidades.column('modalidad')}`;
    return `EXISTS (SELECT 1 FROM ${modalidades.table} AS ofrecida WHERE ${modalidades.joinFk('docente', 'ofrecida', alias)} ` +
        `AND ${modalidad} = ANY(${parametro}::text[]) ` +
        `AND (${modalidad} <> 'en_su_lugar' OR btrim(coalesce(${alias}.${docentes.column('direccion')}, '')) <> ''))`;
}

/** Al arrancar: un docente sin ninguna (los de antes de que existieran) ofrece todas las que puede. */
export async function completarModalidades(db: Db): Promise<void> {
    const {rows} = await db.query<{id: string; direccion: string | null; zona: string | null}>(
        `SELECT docente.${docentes.column('id')} AS id, docente.${docentes.column('direccion')} AS direccion, ` +
        `docente.${docentes.column('zona')} AS zona ` +
        `FROM ${docentes.table} AS docente WHERE NOT EXISTS (SELECT 1 FROM ${modalidades.table} AS ofrecida ` +
        `WHERE ${modalidades.joinFk('docente', 'ofrecida', 'docente')})`,
    );
    for (const {id, direccion, zona} of rows) await insertarModalidades(db, id, modalidadesPosibles(tieneTexto(direccion) && tieneTexto(zona)));
}
