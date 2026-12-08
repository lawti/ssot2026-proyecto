/* El buscador de personas por nombre o usuario (docentes, alumnos): un campo con sugerencias
   mientras se escribe, la búsqueda completa al enviarlo y la lista de resultados. Cada pantalla
   dice qué buscar, cómo nombrar a cada uno y qué acciones van al lado de cada resultado. */

import {element, mostrarEstado} from './dom.js';
import {crearTarjetaPersona, type DatosTarjeta} from './tarjeta-persona.js';

const minimoCaracteresSugerencia = 3;
const esperaSugerencias = 250;
// el mismo tope que acepta el servidor (busqueda-nombre.ts)
const maximoSugerencias = 3;

// cómo se nombra a una persona en los resultados, las sugerencias y los mensajes
export const nombreVisible = (persona: {usuario: string; nombre: string; apellido: string}): string =>
    `${persona.nombre} ${persona.apellido} (${persona.usuario})`;

export type BuscadorPorNombre<T> = {
    /** El formulario, el estado y los resultados, para agregar a la pantalla. */
    elementos: HTMLElement[];
    /** El campo: la pantalla le pone el maxLength que manda el servidor. */
    input: HTMLInputElement;
    /** Vuelve a dibujar un resultado (por ejemplo, después de una acción sobre él). */
    actualizar(persona: T): void;
};

type Persona = {usuario: string; nombre: string; apellido: string};

export function crearBuscadorPorNombre<T extends Persona>(opciones: {
    /** Prefijo de los ids: `${id}-search` y `${id}-suggestions`. */
    id: string;
    etiqueta: string;
    buscar: (q: string, limite?: number) => Promise<readonly T[]>;
    nombreVisible: (persona: T) => string;
    /** Cómo se ve cada resultado: su detalle y si se abre o tiene acciones (tarjeta-persona.ts). */
    tarjeta?: (persona: T) => Omit<DatosTarjeta, 'nombre' | 'apellido' | 'usuario'>;
    /** Atajo: solo botones dentro de la tarjeta. */
    acciones?: (persona: T) => HTMLElement[];
    mensajes: {vacio: string; buscando: string; sinResultados: string; elegido: string; encontrados: (cantidad: number) => string};
}): BuscadorPorNombre<T> {
    const {mensajes} = opciones;
    const form = element('form');
    const field = element('div');
    field.className = 'field';
    const label = element('label', opciones.etiqueta);
    const input = element('input');
    input.type = 'search';
    input.id = `${opciones.id}-search`;
    input.name = 'q';
    input.required = true;
    label.htmlFor = input.id;
    const suggestions = element('ul');
    suggestions.id = `${opciones.id}-suggestions`;
    suggestions.className = 'sugerencias';
    suggestions.hidden = true;
    input.setAttribute('aria-controls', suggestions.id);
    field.append(label, input, suggestions);

    const actions = element('div');
    actions.className = 'actions';
    const submit = element('button', 'Buscar');
    submit.type = 'submit';
    submit.className = 'primary';
    const iconoBusqueda = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    iconoBusqueda.setAttribute('viewBox', '0 0 24 24');
    iconoBusqueda.setAttribute('width', '18');
    iconoBusqueda.setAttribute('height', '18');
    iconoBusqueda.setAttribute('aria-hidden', 'true');
    const lente = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    lente.setAttribute('cx', '10');
    lente.setAttribute('cy', '10');
    lente.setAttribute('r', '7');
    lente.setAttribute('fill', 'none');
    lente.setAttribute('stroke', 'currentColor');
    lente.setAttribute('stroke-width', '2');
    const mango = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    mango.setAttribute('d', 'm15 15 6 6');
    mango.setAttribute('fill', 'none');
    mango.setAttribute('stroke', 'currentColor');
    mango.setAttribute('stroke-width', '2');
    mango.setAttribute('stroke-linecap', 'round');
    iconoBusqueda.append(lente, mango);
    submit.prepend(iconoBusqueda, document.createTextNode(' '));
    actions.append(submit);
    form.append(field, actions);

    const status = element('p');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    const resultsTitle = element('h2', 'Resultados');
    const results = element('ul');
    results.className = 'tarjetas-personas';
    const items = new Map<string, HTMLLIElement>();

    let suggestionTimer: number | undefined;
    let requestGeneration = 0;

    function clearSuggestionTimer(): void {
        if (suggestionTimer !== undefined) window.clearTimeout(suggestionTimer);
        suggestionTimer = undefined;
    }

    function dibujar(item: HTMLLIElement, persona: T): void {
        item.replaceChildren(crearTarjetaPersona({
            ...(opciones.tarjeta?.(persona) ?? {acciones: opciones.acciones?.(persona) ?? []}), nombre: persona.nombre, apellido: persona.apellido, usuario: persona.usuario}));
    }

    function renderResults(personas: readonly T[]): void {
        items.clear();
        results.replaceChildren(...personas.map(persona => {
            const item = element('li');
            dibujar(item, persona);
            items.set(persona.usuario, item);
            return item;
        }));
    }

    function chooseSuggestion(persona: T): void {
        clearSuggestionTimer();
        requestGeneration++;
        suggestions.replaceChildren();
        suggestions.hidden = true;
        input.value = persona.usuario;
        renderResults([persona]);
        mostrarEstado(status, mensajes.elegido);
    }

    async function showSuggestions(query: string, generation: number): Promise<void> {
        mostrarEstado(status, 'Buscando opciones…');
        try {
            const personas = await opciones.buscar(query, maximoSugerencias);
            if (generation !== requestGeneration || input.value.trim() !== query) return;
            if (!personas.length) {
                mostrarEstado(status, mensajes.sinResultados);
                return;
            }
            suggestions.replaceChildren(...personas.map(persona => {
                const item = element('li');
                const option = element('button', opciones.nombreVisible(persona));
                option.type = 'button';
                option.addEventListener('click', () => chooseSuggestion(persona));
                item.append(option);
                return item;
            }));
            suggestions.hidden = false;
            mostrarEstado(status, `${personas.length} sugerencias disponibles.`);
        } catch (error) {
            if (generation !== requestGeneration) return;
            mostrarEstado(status, error instanceof Error ? error.message : 'No se pudieron cargar las sugerencias.');
        }
    }

    input.addEventListener('input', () => {
        clearSuggestionTimer();
        const generation = ++requestGeneration;
        submit.disabled = false;
        const query = input.value.trim();
        suggestions.replaceChildren();
        suggestions.hidden = true;
        renderResults([]);
        mostrarEstado(status, '');
        if (query.length < minimoCaracteresSugerencia) return;
        suggestionTimer = window.setTimeout(() => {
            suggestionTimer = undefined;
            void showSuggestions(query, generation);
        }, esperaSugerencias);
    });

    form.addEventListener('submit', event => {
        event.preventDefault();
        void search();
    });

    async function search(): Promise<void> {
        clearSuggestionTimer();
        const generation = ++requestGeneration;
        const query = input.value.trim();
        suggestions.replaceChildren();
        suggestions.hidden = true;
        renderResults([]);
        if (!query) {
            mostrarEstado(status, mensajes.vacio);
            input.focus();
            return;
        }

        submit.disabled = true;
        mostrarEstado(status, mensajes.buscando);
        try {
            const personas = await opciones.buscar(query);
            if (generation !== requestGeneration || input.value.trim() !== query) return;
            if (!personas.length) {
                mostrarEstado(status, mensajes.sinResultados, true);
                return;
            }
            mostrarEstado(status, mensajes.encontrados(personas.length));
            renderResults(personas);
        } catch (error) {
            if (generation !== requestGeneration) return;
            mostrarEstado(status, error instanceof Error ? error.message : 'No se pudo completar la búsqueda.');
        } finally {
            if (generation === requestGeneration) submit.disabled = false;
        }
    }

    return {
        elementos: [form, status, resultsTitle, results],
        input,
        actualizar(persona) {
            const item = items.get(persona.usuario);
            if (item) dibujar(item, persona);
        },
    };
}
