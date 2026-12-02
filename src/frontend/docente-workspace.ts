import {element} from './dom.js';
import type {createTableNavigation} from './table-navigation.js';
import {actualizarDisponibilidadDocente, obtenerHorariosDocente} from './api.js';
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
    let horariosCargando = false;
    let horariosActuales: Awaited<ReturnType<typeof obtenerHorariosDocente>> | undefined;
    let editandoHorarios = false;

    function renderizarHorarios(mensaje = ''): void {
        if (!horariosActuales) return;
        const grilla = crearGrilla(horariosActuales.disponibilidad, {
            soloLectura: !editandoHorarios,
            disponibilidadPendiente: horariosActuales.disponibilidadPendiente,
            disponibilidadConfirmada: horariosActuales.disponibilidadConfirmada,
            mensajeAyuda: editandoHorarios
                ? 'Marcá o desmarcá los bloques disponibles y confirmá los cambios.'
                : 'Vista semanal de disponibilidad y clases recurrentes.',
        });
        const contenido = element('div');
        contenido.className = 'docente-horarios';
        grilla.elemento.classList.add('docente-horarios-grilla');
        contenido.append(grilla.elemento, crearLeyendaHorarios());

        const acciones = element('div');
        acciones.className = 'docente-horarios-acciones';
        const editar = element('button', 'Editar horarios');
        editar.type = 'button';
        editar.className = 'docente-horarios-editar';
        editar.hidden = editandoHorarios;
        editar.onclick = () => {
            editandoHorarios = true;
            renderizarHorarios();
        };
        const confirmar = element('button', 'Confirmar cambios');
        confirmar.type = 'button';
        confirmar.className = 'primary';
        confirmar.hidden = !editandoHorarios;
        const descartar = element('button', 'Descartar cambios');
        descartar.type = 'button';
        descartar.className = 'danger primary';
        descartar.hidden = !editandoHorarios;
        const accionesEdicion = element('div');
        accionesEdicion.className = 'actions';
        accionesEdicion.hidden = !editandoHorarios;
        accionesEdicion.append(confirmar, descartar);
        acciones.append(editar, accionesEdicion);

        const estado = element('p', mensaje);
        estado.className = 'docente-horarios-estado';
        estado.setAttribute('role', 'status');
        estado.setAttribute('aria-live', 'polite');
        confirmar.onclick = () => { void guardarHorarios(grilla, confirmar, descartar, estado); };
        descartar.onclick = () => {
            editandoHorarios = false;
            renderizarHorarios();
        };

        const bloque = element('div');
        bloque.className = 'docente-horarios-bloque';
        bloque.append(contenido, acciones, estado);
        panelHorarios.replaceChildren(bloque);
        grilla.mostrar();
    }

    async function guardarHorarios(
        grilla: ReturnType<typeof crearGrilla>,
        confirmar: HTMLButtonElement,
        descartar: HTMLButtonElement,
        estado: HTMLElement,
    ): Promise<void> {
        const horariosGuardados = horariosActuales;
        if (!horariosGuardados) {
            estado.textContent = 'No se pudieron cargar los horarios.';
            return;
        }
        confirmar.disabled = true;
        descartar.disabled = true;
        estado.textContent = 'Guardando cambios…';
        try {
            const disponibilidad = grilla.valor();
            await actualizarDisponibilidadDocente(disponibilidad);
            horariosActuales = {...horariosGuardados, disponibilidad};
            editandoHorarios = false;
            renderizarHorarios('Cambios guardados.');
        } catch (error) {
            estado.textContent = error instanceof Error ? error.message : 'No se pudieron guardar los horarios.';
            confirmar.disabled = false;
            descartar.disabled = false;
        }
    }

    async function cargarHorarios(): Promise<void> {
        if (horariosCargando) return;
        horariosCargando = true;
        panelHorarios.replaceChildren(element('p', 'Cargando horarios…'));
        try {
            horariosActuales = await obtenerHorariosDocente();
            horariosCargados = true;
            renderizarHorarios();
        } catch (error) {
            panelHorarios.replaceChildren(element('p',
                error instanceof Error ? error.message : 'No se pudieron cargar los horarios.'));
        } finally {
            horariosCargando = false;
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
        navigation.activate('configuracion');
        showConfigTab(id);
        if (id === 'horarios' && !horariosCargados && !horariosCargando) void cargarHorarios();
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
