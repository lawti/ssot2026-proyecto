import type {DocenteBusqueda} from '../backend/browser-contract.js';
import {buscarDocentes, buscarDocentesPorHorario} from './api.js';
import {element} from './dom.js';
import {crearGrilla} from './disponibilidad.js';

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
    const horarioSection = element('section');
    const horarioTitle = element('h2', 'Buscar por horario');
    const horarioForm = element('form');
    const grilla = crearGrilla();
    const horarioActions = element('div');
    horarioActions.className = 'actions';
    const buscarHorario = element('button', 'Buscar por horario');
    buscarHorario.type = 'submit';
    buscarHorario.className = 'primary';
    horarioActions.append(grilla.limpiar, buscarHorario);
    horarioForm.append(grilla.elemento, horarioActions);
    const horarioStatus = element('p');
    horarioStatus.setAttribute('role', 'status');
    horarioStatus.setAttribute('aria-live', 'polite');
    const horarioResultsTitle = element('h3', 'Docentes compatibles');
    const horarioResults = element('ul');
    horarioSection.append(horarioTitle, horarioForm, horarioStatus, horarioResultsTitle, horarioResults);
    let suggestionTimer: number | undefined;
    let requestGeneration = 0;

    function clearSuggestionTimer(): void {
        if (suggestionTimer !== undefined) window.clearTimeout(suggestionTimer);
        suggestionTimer = undefined;
    }

    function renderResults(target: HTMLUListElement, docentes: readonly DocenteBusqueda[]): void {
        target.replaceChildren(...docentes.map(docente => {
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
        renderResults(results, [docente]);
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
        renderResults(results, []);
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
            renderResults(results, response.docentes);
        } catch (error) {
            if (generation !== requestGeneration) return;
            status.textContent = error instanceof Error ? error.message : 'No se pudo completar la búsqueda.';
        } finally {
            if (generation === requestGeneration) submit.disabled = false;
        }
    }

    horarioForm.addEventListener('submit', event => {
        event.preventDefault();
        void searchBySchedule();
    });

    async function searchBySchedule(): Promise<void> {
        const disponibilidad = grilla.valor();
        horarioResults.replaceChildren();
        if (grilla.vacia()) {
            horarioStatus.textContent = 'Marcá al menos una casilla del calendario para buscar.';
            return;
        }

        buscarHorario.disabled = true;
        horarioStatus.textContent = 'Buscando docentes con esos horarios…';
        try {
            const response = await buscarDocentesPorHorario(disponibilidad);
            if (grilla.valor() !== disponibilidad) return;
            if (!response.docentes.length) {
                horarioStatus.textContent = 'No hay docentes disponibles en los horarios marcados.';
                return;
            }
            horarioStatus.textContent = `Se encontraron ${response.docentes.length} docentes compatibles.`;
            renderResults(horarioResults, response.docentes);
        } catch (error) {
            horarioStatus.textContent = error instanceof Error ? error.message : 'No se pudo completar la búsqueda por horario.';
        } finally {
            buscarHorario.disabled = false;
        }
    }

    container.replaceChildren(heading, form, status, resultsTitle, results, horarioSection);
}
