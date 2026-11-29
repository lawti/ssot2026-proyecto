import type {DocenteBusqueda, DocenteBusquedaHorario} from '../backend/browser-contract.js';
import {buscarDocentes, buscarDocentesPorHorario, obtenerDuracionClaseConfig, registroMaterias} from './api.js';
import {element} from './dom.js';
import {crearGrilla, type Grilla} from './disponibilidad.js';
import {crearSelectorMaterias} from './selector-materias.js';

const minimoCaracteresSugerencia = 3;
const esperaSugerencias = 250;
const maximoSugerencias = 3;
const nombreVisible = (docente: DocenteBusqueda): string =>
    `${docente.nombre} ${docente.apellido} (${docente.usuario})`;
const formatoDuracion = (minutos: number): string => {
    const horas = Math.floor(minutos / 60);
    const resto = minutos % 60;
    return `${horas ? `${horas} h` : ''}${horas && resto ? ' ' : ''}${resto ? `${resto} min` : ''}`;
};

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
    const duracionField = element('div');
    duracionField.className = 'field';
    const duracionLabel = element('label', 'Duración de clase');
    const duracion = element('select');
    duracion.id = 'docente-duration';
    duracion.disabled = true;
    duracionLabel.htmlFor = duracion.id;
    duracionField.append(duracionLabel, duracion);
    const grillaContainer = element('div');
    let grilla: Grilla | undefined;
    const horarioActions = element('div');
    horarioActions.className = 'actions';
    const buscarHorario = element('button', 'Buscar por horario');
    buscarHorario.type = 'submit';
    buscarHorario.className = 'primary';
    buscarHorario.disabled = true;
    horarioActions.append(buscarHorario);
    const horarioStatus = element('p');
    horarioStatus.setAttribute('role', 'status');
    horarioStatus.setAttribute('aria-live', 'polite');
    horarioStatus.textContent = 'Cargando opciones de duración…';
    const horarioResultsTitle = element('h3', 'Docentes compatibles');
    const horarioResults = element('ul');
    let generacionBusquedaHorario = 0;
    let vistaBusqueda: HTMLElement[] = [];
    const selectorMaterias = crearSelectorMaterias(
        registroMaterias,
        'Elegí una o más materias. Se incluirán docentes que puedan dar cualquiera de ellas; si no elegís ninguna, no se filtra por materia.',
        () => {
            generacionBusquedaHorario++;
            horarioResults.replaceChildren();
            horarioStatus.textContent = '';
        },
    );
    horarioForm.append(selectorMaterias.elemento, duracionField, grillaContainer, horarioActions);
    horarioSection.append(horarioTitle, horarioForm, horarioStatus, horarioResultsTitle, horarioResults);
    let suggestionTimer: number | undefined;
    let requestGeneration = 0;

    function clearSuggestionTimer(): void {
        if (suggestionTimer !== undefined) window.clearTimeout(suggestionTimer);
        suggestionTimer = undefined;
    }

    function mostrarDetalleDocente(docente: DocenteBusqueda, disponibilidadCoincidente?: string): void {
        const detalle = element('section');
        detalle.className = 'docente-detalle';
        const volver = element('button', 'Volver a resultados');
        volver.type = 'button';
        volver.onclick = () => container.replaceChildren(...vistaBusqueda);
        detalle.append(volver, element('h1', `${docente.nombre} ${docente.apellido}`));
        detalle.append(element('p', `Usuario: ${docente.usuario}`));

        const descripcion = element('section');
        descripcion.append(element('h2', 'Descripción'));
        descripcion.append(element('p', docente.descripcion || 'Este docente todavía no agregó una descripción.'));
        detalle.append(descripcion);

        const seccionMaterias = element('section');
        seccionMaterias.append(element('h2', 'Materias que puede dar'));
        const listaMaterias = element('ul');
        listaMaterias.replaceChildren(...docente.materias.map(materia => element('li', materia)));
        if (!docente.materias.length) listaMaterias.append(element('li', 'No tiene materias registradas.'));
        seccionMaterias.append(listaMaterias);
        detalle.append(seccionMaterias);

        let grilla: Grilla | undefined;
        if (disponibilidadCoincidente !== undefined) {
            detalle.append(element('h2', 'Coincidencia de horarios'));
            grilla = crearGrilla(disponibilidadCoincidente, {soloLectura: true});
            detalle.append(grilla.elemento);
        }

        const acciones = element('div');
        acciones.className = 'actions';
        const solicitar = element('button', 'Solicitar clase');
        solicitar.type = 'button';
        solicitar.disabled = true;
        solicitar.title = 'Esta acción estará disponible más adelante.';
        acciones.append(solicitar);
        detalle.append(acciones);

        container.replaceChildren(detalle);
        grilla?.mostrar();
    }

    function renderResults(target: HTMLUListElement, docentes: readonly DocenteBusqueda[]): void {
        target.replaceChildren(...docentes.map(docente => {
            const item = element('li');
            item.append(element('h3', nombreVisible(docente)));
            const verDocente = element('button', 'Ver docente');
            verDocente.type = 'button';
            verDocente.onclick = () => mostrarDetalleDocente(docente);
            item.append(verDocente);
            return item;
        }));
    }

    function renderHorarioResults(docentes: readonly DocenteBusquedaHorario[], duracionElegida: number): void {
        horarioResults.replaceChildren(...docentes.map(docente => {
            const item = element('li');
            const alcanzaDuracion = docente.duracionDisponibleMinutos >= duracionElegida;
            const detalleDuracion = element('span', alcanzaDuracion
                ? `Duración de clase: ${formatoDuracion(docente.duracionDisponibleMinutos)} (alcanza lo elegido)`
                : `Duración máxima: ${formatoDuracion(docente.duracionDisponibleMinutos)} (menor a lo elegido)`);
            detalleDuracion.className = `duracion-disponibilidad ${alcanzaDuracion ? 'alcanza' : 'menor'}`;
            const encabezado = element('h3', nombreVisible(docente));
            encabezado.append(document.createTextNode(' — '), detalleDuracion);
            item.append(encabezado);
            const verDocente = element('button', 'Ver docente');
            verDocente.type = 'button';
            verDocente.onclick = () => mostrarDetalleDocente(docente, docente.disponibilidadCoincidente);
            item.append(verDocente);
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
    duracion.addEventListener('change', () => {
        grilla?.setDuracion(Number(duracion.value));
        horarioResults.replaceChildren();
        horarioStatus.textContent = '';
    });

    async function searchBySchedule(): Promise<void> {
        if (!grilla) return;
        const generation = ++generacionBusquedaHorario;
        const disponibilidad = grilla.valor();
        const duracionMinutos = Number(duracion.value);
        const materias = selectorMaterias.elegidas();
        horarioResults.replaceChildren();
        if (grilla.vacia()) {
            horarioStatus.textContent = 'Marcá al menos una casilla del calendario para buscar.';
            return;
        }

        buscarHorario.disabled = true;
        horarioStatus.textContent = 'Buscando docentes con esos horarios…';
        try {
            const response = await buscarDocentesPorHorario(disponibilidad, duracionMinutos, materias);
            if (generation !== generacionBusquedaHorario || grilla.valor() !== disponibilidad ||
                Number(duracion.value) !== duracionMinutos) return;
            if (!response.docentes.length) {
                horarioStatus.textContent = 'No hay docentes disponibles en los horarios marcados.';
                return;
            }
            horarioStatus.textContent = `Se encontraron ${response.docentes.length} docentes compatibles.`;
            renderHorarioResults(response.docentes, duracionMinutos);
        } catch (error) {
            horarioStatus.textContent = error instanceof Error ? error.message : 'No se pudo completar la búsqueda por horario.';
        } finally {
            buscarHorario.disabled = false;
        }
    }

    vistaBusqueda = [heading, form, status, resultsTitle, results, horarioSection];
    container.replaceChildren(...vistaBusqueda);
    void loadScheduleOptions();
    selectorMaterias.mostrar();

    async function loadScheduleOptions(): Promise<void> {
        try {
            const config = await obtenerDuracionClaseConfig();
            for (let minutos = config.minimoMinutos; minutos <= config.maximoMinutos; minutos += config.pasoMinutos) {
                const opcion = element('option', formatoDuracion(minutos));
                opcion.value = String(minutos);
                duracion.append(opcion);
            }
            duracion.value = String(config.minimoMinutos);
            grilla = crearGrilla(undefined, {
                duracionMinutos: config.minimoMinutos,
                seleccionarBloques: true,
                duracionClaseConfig: config,
            });
            grillaContainer.replaceChildren(grilla.elemento);
            horarioActions.insertBefore(grilla.limpiar, buscarHorario);
            duracion.disabled = false;
            buscarHorario.disabled = false;
            horarioStatus.textContent = '';
        } catch (error) {
            horarioStatus.textContent = error instanceof Error ? error.message : 'No se pudieron cargar las opciones de duración.';
        }
    }
}
