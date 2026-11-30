/* Las materias que se eligen de a varias (las que ofrece un docente al registrarse, las que filtra
   un alumno al buscar): una sola regla para leerlas y un solo tope, que el catálogo le manda al
   navegador (RegistroMaterias.maximo) para que no tenga su propia copia. */

import {ApiFailure} from './api-errors.js';

export const maximoMaterias = 30;

/** Una lista de nombres de materia no vacíos, sin repetir y hasta `maximoMaterias`. Que existan
    en el catálogo lo verifica la base (la fk de dictados) o la consulta que las usa. */
export function leerMaterias(value: unknown): string[] {
    if (!Array.isArray(value) || value.some(materia => typeof materia !== 'string' || !materia.trim()) ||
        new Set(value).size !== value.length) {
        throw new ApiFailure(400, 'Las materias se envían como una lista de nombres, sin repetir.');
    }
    if (value.length > maximoMaterias) throw new ApiFailure(400, `Se pueden elegir hasta ${maximoMaterias} materias.`);
    return value;
}
