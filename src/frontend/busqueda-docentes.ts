import {buscarDocentes} from './api.js';
import {element} from './dom.js';

export function crearBuscadorDocentes(container: HTMLElement): void {
    const heading = element('h1', 'Buscar docentes');
    const form = element('form');
    const field = element('div');
    field.className = 'field';
    const label = element('label', 'Nombre del docente');
    const input = element('input');
    input.type = 'search';
    input.id = 'docente-search';
    input.name = 'q';
    input.maxLength = 64;
    input.required = true;
    label.htmlFor = input.id;
    field.append(label, input);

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

    form.addEventListener('submit', event => {
        event.preventDefault();
        void search();
    });

    async function search(): Promise<void> {
        const query = input.value.trim();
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
            if (!response.docentes.length) {
                status.textContent = 'No hay docentes que coincidan con tu búsqueda.';
                return;
            }
            status.textContent = `Se encontraron ${response.docentes.length} docentes.`;
            results.replaceChildren(...response.docentes.map(docente => {
                const item = element('li');
                item.append(element('h3', `${docente.nombre} ${docente.apellido}`));
                if (docente.descripcion) item.append(element('p', docente.descripcion));
                return item;
            }));
        } catch (error) {
            status.textContent = error instanceof Error ? error.message : 'No se pudo completar la búsqueda.';
        } finally {
            submit.disabled = false;
        }
    }

    container.replaceChildren(heading, form, status, resultsTitle, results);
}
