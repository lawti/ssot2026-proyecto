import type {DocenteBusqueda} from '../backend/browser-contract.js';
import {buscarDocentes} from './api.js';
import {element} from './dom.js';

const minimoCaracteresSugerencia = 3;
const esperaSugerencias = 250;
const maximoSugerencias = 3;
const nombreVisible = (docente: DocenteBusqueda): string =>
    `${docente.nombre} ${docente.apellido} (${docente.usuario})`;

export function crearBuscadorDocentes(container: HTMLElement): void {
    const heading = element('h1', 'Buscar docentes');
    const form = element('form');
    const field = element('div');
    field.className = 'field';
    const label = element('label', 'Nombre o usuario del docente');
    const input = element('input');
    input.type = 'search';
    input.id = 'docente-search';
    input.name = 'q';
    input.maxLength = 64;
    input.required = true;
    label.htmlFor = input.id;
    const suggestions = element('ul');
    suggestions.id = 'docente-suggestions';
    suggestions.className = 'docente-sugerencias';
    suggestions.hidden = true;
    input.setAttribute('aria-controls', suggestions.id);
    field.append(label, input, suggestions);

    const actions = element('div');
    actions.className = 'actions';
    const submit = element('button', 'Buscar');
    submit.type = 'submit';
    submit.className = 'primary';
    actions.append(submit);
    form.append(field, actions);

    const status = element('p');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    const resultsTitle = element('h2', 'Resultados');
    const results = element('ul');
    let suggestionTimer: number | undefined;
    let requestGeneration = 0;

    function clearSuggestionTimer(): void {
        if (suggestionTimer !== undefined) window.clearTimeout(suggestionTimer);
        suggestionTimer = undefined;
    }

    function renderResults(docentes: readonly DocenteBusqueda[]): void {
        results.replaceChildren(...docentes.map(docente => {
            const item = element('li');
            item.append(element('h3', nombreVisible(docente)));
            if (docente.descripcion) item.append(element('p', docente.descripcion));
            return item;
        }));
    }

    function chooseSuggestion(docente: DocenteBusqueda): void {
        clearSuggestionTimer();
        requestGeneration++;
        suggestions.replaceChildren();
        suggestions.hidden = true;
        input.value = docente.usuario;
        renderResults([docente]);
        status.textContent = 'Docente seleccionado.';
    }

    async function showSuggestions(query: string, generation: number): Promise<void> {
        status.textContent = 'Buscando opciones…';
        try {
            const response = await buscarDocentes(query, maximoSugerencias);
            if (generation !== requestGeneration || input.value.trim() !== query) return;
            if (!response.docentes.length) {
                status.textContent = 'No hay docentes que coincidan con tu búsqueda.';
                return;
            }
            suggestions.replaceChildren(...response.docentes.map(docente => {
                const item = element('li');
                const option = element('button', nombreVisible(docente));
                option.type = 'button';
                option.addEventListener('click', () => chooseSuggestion(docente));
                item.append(option);
                return item;
            }));
            suggestions.hidden = false;
            status.textContent = `${response.docentes.length} sugerencias disponibles.`;
        } catch (error) {
            if (generation !== requestGeneration) return;
            status.textContent = error instanceof Error ? error.message : 'No se pudieron cargar las sugerencias.';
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
        status.textContent = '';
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
        results.replaceChildren();
        if (!query) {
            status.textContent = 'Escribí el nombre de un docente para buscar.';
            input.focus();
            return;
        }

        submit.disabled = true;
        status.textContent = 'Buscando docentes…';
        try {
            const response = await buscarDocentes(query);
            if (generation !== requestGeneration || input.value.trim() !== query) return;
            if (!response.docentes.length) {
                status.textContent = 'No hay docentes que coincidan con tu búsqueda.';
                return;
            }
            status.textContent = `Se encontraron ${response.docentes.length} docentes.`;
            renderResults(response.docentes);
        } catch (error) {
            if (generation !== requestGeneration) return;
            status.textContent = error instanceof Error ? error.message : 'No se pudo completar la búsqueda.';
        } finally {
            if (generation === requestGeneration) submit.disabled = false;
        }
    }

    container.replaceChildren(heading, form, status, resultsTitle, results);
}
