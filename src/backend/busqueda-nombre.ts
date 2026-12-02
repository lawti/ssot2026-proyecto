/* La búsqueda de personas por nombre (docentes, alumnos): una sola regla para leer lo que se
   escribe, para decidir qué coincide y para ordenar. Las consultas eligen la tabla; esto pone el
   criterio sobre su alias de usuarios. */

import {ApiFailure} from './api-errors.js';
import {browsing} from './browsing.js';
import {entitySql} from './entity-sql.js';
import {textoBuscable} from './entity-query.js';

const usuarios = entitySql('usuarios');
export const maximoSugerencias = 3;

export function leerBusqueda(value: unknown): string {
    if (value !== undefined && (typeof value !== 'string' || value.length > browsing.largoBusqueda)) {
        throw new ApiFailure(400, 'Búsqueda inválida.');
    }
    return typeof value === 'string' ? value.trim() : '';
}

export function leerLimite(value: unknown): number | undefined {
    if (value === undefined) return undefined;
    if (typeof value !== 'string' || !/^\d+$/.test(value)) {
        throw new ApiFailure(400, 'Límite de sugerencias inválido.');
    }
    const limite = Number(value);
    if (!Number.isSafeInteger(limite) || limite < 1 || limite > maximoSugerencias) {
        throw new ApiFailure(400, 'Límite de sugerencias inválido.');
    }
    return limite;
}

/** Coincide si lo buscado (el parámetro `parametro`) aparece, sin importar acentos ni mayúsculas,
    en el nombre completo o en el nombre de usuario del usuario con alias `alias`. */
export function sqlCoincideNombre(alias: string, parametro: string): string {
    const nombreCompleto = `concat_ws(' ', ${alias}.${usuarios.column('nombre')}::text, ${alias}.${usuarios.column('apellido')}::text)`;
    return `(strpos(${textoBuscable(nombreCompleto)}, ${textoBuscable(parametro)}) > 0 ` +
        `OR strpos(${textoBuscable(`${alias}.${usuarios.column('usuario')}`)}, ${textoBuscable(parametro)}) > 0)`;
}

// por apellido y nombre; el id desempata para que el orden sea estable
export function sqlOrdenPorNombre(alias: string): string {
    return (['apellido', 'nombre', 'id'] as const).map(campo => `${alias}.${usuarios.column(campo)}`).join(', ');
}
