/* "Libre", la materia especial: una clase con tema a convenir (system.ts, materiaLibre). El front
   no importa el back; test/materia-libre.test.mjs verifica que el nombre sea el mismo. Se muestra
   aparte: con su aclaración, al final de las listas y con su propio estilo. */
import {element} from './dom.js';

export const materiaLibre = 'Libre';

export const esMateriaLibre = (materia: string): boolean => materia === materiaLibre;

/** El nombre para mostrar: "Libre" lleva su aclaración. */
export const nombreMateria = (materia: string): string =>
    esMateriaLibre(materia) ? 'Libre (tema a convenir)' : materia;

/** Las mismas materias, con "Libre" al final. */
export const ordenarMaterias = (materias: readonly string[]): string[] =>
    [...materias.filter(materia => !esMateriaLibre(materia)), ...materias.filter(esMateriaLibre)];

/** Un elemento con el nombre de la materia; "Libre" lleva además la clase materia-libre. */
export function elementoMateria<K extends keyof HTMLElementTagNameMap>(etiqueta: K, materia: string): HTMLElementTagNameMap[K] {
    const elemento = element(etiqueta, nombreMateria(materia));
    if (esMateriaLibre(materia)) elemento.classList.add('materia-libre');
    return elemento;
}
