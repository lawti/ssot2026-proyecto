import {element} from './dom.js';
import type {createTableNavigation} from './table-navigation.js';
import {obtenerHorariosDocente} from './api.js';
import {crearGrilla} from './disponibilidad.js';

const sections = [
    {name: 'clases', label: 'Clases'},
    {name: 'configuracion', label: 'Configuración'},
] as const;

const configTabs = [
    {id: 'datos-personales', label: 'Datos personales'},
    {id: 'horarios', label: 'Horarios'},
    {id: 'materias', label: 'Materias'},
] as const;

type DocenteNavigation = Pick<ReturnType<typeof createTableNavigation>, 'sections' | 'activate'>;
type DocenteSection = typeof sections[number]['name'];
type ConfigTab = typeof configTabs[number]['id'];

function crearLeyendaHorarios(): HTMLElement {
    const leyenda = element('ul');
    leyenda.className = 'docente-horarios-leyenda';
    const estados = [
        ['disponible', 'Disponible'],
        ['confirmada', 'Clase confirmada'],
        ['pendiente', 'Clase pendiente'],
        ['no-disponible', 'No disponible'],
    ] as const;
    for (const [estado, texto] of estados) {
        const item = element('li');
        const muestra = element('span');
        muestra.className = `docente-horarios-color ${estado}`;
        muestra.setAttribute('aria-hidden', 'true');
        item.append(muestra, element('span', texto));
        leyenda.append(item);
    }
    return leyenda;
}

export function createDocenteWorkspace(content: HTMLElement, navigation: DocenteNavigation): void {
    const clases = element('section');
    clases.className = 'docente-view';
    clases.append(element('h2', 'Clases'));

    const configuracion = element('section');
    configuracion.className = 'docente-view';
    configuracion.append(element('h2', 'Configuración'));

    const tablist = element('div');
    tablist.className = 'docente-pasos';
    tablist.setAttribute('role', 'tablist');
    tablist.setAttribute('aria-label', 'Configuración del docente');
    const configTabElements = configTabs.map(({id, label}) => {
        const button = element('button', label);
        button.type = 'button';
        button.id = `docente-tab-${id}`;
        button.setAttribute('role', 'tab');
        button.setAttribute('aria-controls', `docente-panel-${id}`);

        const panel = element('div');
        panel.id = `docente-panel-${id}`;
        panel.setAttribute('role', 'tabpanel');
        panel.setAttribute('aria-labelledby', button.id);
        panel.tabIndex = 0;
        panel.hidden = true;
        tablist.append(button);
        return {id, button, panel};
    });
    configuracion.append(tablist, ...configTabElements.map(({panel}) => panel));

    const views = {clases, configuracion} satisfies Record<DocenteSection, HTMLElement>;
    const panelHorarios = configTabElements.find(({id}) => id === 'horarios')!.panel;
    let horariosCargados = false;
    async function cargarHorarios(): Promise<void> {
        panelHorarios.replaceChildren(element('p', 'Cargando horarios…'));
        try {
            const horarios = await obtenerHorariosDocente();
            const grilla = crearGrilla(horarios.disponibilidad, {
                soloLectura: true,
                disponibilidadPendiente: horarios.disponibilidadPendiente,
                disponibilidadConfirmada: horarios.disponibilidadConfirmada,
                mensajeAyuda: 'Vista semanal de disponibilidad y clases recurrentes.',
            });
            const contenido = element('div');
            contenido.className = 'docente-horarios';
            grilla.elemento.classList.add('docente-horarios-grilla');
            contenido.append(grilla.elemento, crearLeyendaHorarios());
            panelHorarios.replaceChildren(contenido);
            horariosCargados = true;
        } catch (error) {
            panelHorarios.replaceChildren(element('p',
                error instanceof Error ? error.message : 'No se pudieron cargar los horarios.'));
        }
    }
    const showConfigTab = (name: ConfigTab) => {
        for (const {id, button, panel} of configTabElements) {
            const active = id === name;
            button.setAttribute('aria-selected', String(active));
            panel.hidden = !active;
        }
    };
    for (const {id, button} of configTabElements) button.onclick = () => {
        showConfigTab(id);
        if (id === 'horarios' && !horariosCargados) void cargarHorarios();
    };

    const showSection = (name: string) => {
        if (name !== 'clases' && name !== 'configuracion') return;
        const section: DocenteSection = name;
        navigation.activate(section);
        content.replaceChildren(views[section]);
        if (section === 'configuracion') showConfigTab('datos-personales');
    };

    navigation.sections(sections, showSection);
    showSection('clases');
}
