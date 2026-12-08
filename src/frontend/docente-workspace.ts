import {element} from './dom.js';
import {elementoMateria, ordenarMaterias} from './materia-libre.js';
import {esFechaDelHorario, hoy, proximaFecha, sumarDias} from './fechas.js';
import type {createTableNavigation} from './table-navigation.js';
import type {DocenteClase, DocenteClaseHorario, DocenteDatosPersonalesResponse, DocenteSolicitudPendiente} from '../backend/browser-contract.js';
import {actualizarDisponibilidadDocente, agregarMateriasDocente, cancelarClaseDocente, cancelarOcurrenciaDocente, eliminarMateriasDocente, guardarDatosPersonalesDocente, guardarDecisionesSolicitudesDocente, obtenerClasesDocente, obtenerClasesFinalizadasDocente, obtenerDatosPersonalesDocente, obtenerHorariosDocente, obtenerMateriasDisponiblesDocente, obtenerMateriasDocente, obtenerSolicitudesClasesDocente, obtenerSolicitudesDisponiblesDocente, obtenerSolicitudesPendientesDocente, responderSolicitudClaseDocente, retirarSolicitudesDocente, solicitarMateriasDocente} from './api.js';
import {crearGrilla} from './disponibilidad.js';
import {crearSelectorMaterias} from './selector-materias.js';
import {crearSelectorSolicitudes} from './selector-solicitudes.js';
import {confirmAction} from './confirm.js';
import type {Campanita, FuenteNotificaciones} from './notificaciones.js';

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
type CampoPerfil = HTMLInputElement | HTMLTextAreaElement;

function crearCampoPerfil(
    labelText: string,
    name: string,
    value: string | null,
    type: string,
    maxLength: number,
    required = false,
    multiline = false,
): {field: HTMLElement; control: CampoPerfil} {
    const field = element('div');
    field.className = multiline ? 'field docente-descripcion-field' : 'field';
    const label = element('label', labelText);
    const control = multiline ? element('textarea') : element('input');
    control.id = `docente-dato-${name}`;
    control.name = name;
    control.value = value ?? '';
    control.maxLength = maxLength;
    control.required = required;
    if (control instanceof HTMLInputElement) control.type = type;
    else control.rows = 6;
    label.htmlFor = control.id;
    field.append(label, control);
    return {field, control};
}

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

/** Devuelve cómo abrir sus pantallas desde afuera (la campanita): las solicitudes de materias
    aprobadas en Configuración y las clases. */
export function createDocenteWorkspace(
    content: HTMLElement, navigation: DocenteNavigation, onAprobacionesPendientes: (hay: boolean) => void = () => {},
): {abrirSolicitudesAprobadas: () => Promise<void>; abrirClases: () => void} {
    const clases = element('section');
    clases.className = 'docente-view';
    clases.append(element('h2', 'Clases'));
    const listadoClases = element('div');
    listadoClases.className = 'docente-clases';
    listadoClases.setAttribute('aria-live', 'polite');
    const solicitudesDeClases = element('section');
    solicitudesDeClases.className = 'docente-clases-solicitudes';
    solicitudesDeClases.append(element('h2', 'Solicitudes de clases'));
    const listadoSolicitudesClases = element('div');
    listadoSolicitudesClases.className = 'docente-clases';
    listadoSolicitudesClases.setAttribute('aria-live', 'polite');
    solicitudesDeClases.append(listadoSolicitudesClases);
    const clasesFinalizadas = element('section');
    clasesFinalizadas.className = 'docente-clases-solicitudes';
    clasesFinalizadas.append(element('h2', 'Clases finalizadas'));
    const listadoClasesFinalizadas = element('div');
    listadoClasesFinalizadas.className = 'docente-clases';
    listadoClasesFinalizadas.setAttribute('aria-live', 'polite');
    clasesFinalizadas.append(listadoClasesFinalizadas);
    const clasesTablist = element('div');
    clasesTablist.className = 'docente-pasos';
    clasesTablist.setAttribute('role', 'tablist');
    clasesTablist.setAttribute('aria-label', 'Clases del docente');
    const panelAceptadas = element('div');
    panelAceptadas.id = 'docente-clases-aceptadas';
    panelAceptadas.setAttribute('role', 'tabpanel');
    panelAceptadas.append(listadoClases);
    const panelSolicitudes = element('div');
    panelSolicitudes.id = 'docente-clases-solicitudes';
    panelSolicitudes.setAttribute('role', 'tabpanel');
    panelSolicitudes.append(solicitudesDeClases);
    panelSolicitudes.hidden = true;
    const panelFinalizadas = element('div');
    panelFinalizadas.id = 'docente-clases-finalizadas';
    panelFinalizadas.setAttribute('role', 'tabpanel');
    panelFinalizadas.append(clasesFinalizadas);
    panelFinalizadas.hidden = true;
    let pestanaClasesElegida = false;
    let tabSolicitudesClases: HTMLButtonElement | undefined;
    [{label: 'Clases aceptadas', panel: panelAceptadas}, {label: 'Solicitudes', panel: panelSolicitudes}, {label: 'Finalizadas', panel: panelFinalizadas}]
        .forEach(({label, panel}, index) => {
            const tab = element('button', label);
            tab.type = 'button';
            tab.id = `docente-clases-tab-${index}`;
            tab.setAttribute('role', 'tab');
            tab.setAttribute('aria-controls', panel.id);
            tab.setAttribute('aria-selected', index === 0 ? 'true' : 'false');
            tab.onclick = () => {
                pestanaClasesElegida = true;
                clasesTablist.querySelectorAll('[role=tab]').forEach(control => control.setAttribute('aria-selected', 'false'));
                tab.setAttribute('aria-selected', 'true');
                panelAceptadas.hidden = panel !== panelAceptadas;
                panelSolicitudes.hidden = panel !== panelSolicitudes;
                panelFinalizadas.hidden = panel !== panelFinalizadas;
                if (panel === panelSolicitudes) marcarSolicitudesVistas();
            };
            clasesTablist.append(tab);
            if (panel === panelSolicitudes) tabSolicitudesClases = tab;
        });
    clases.append(clasesTablist, panelAceptadas, panelSolicitudes, panelFinalizadas);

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
    const panelDatosPersonales = configTabElements.find(({id}) => id === 'datos-personales')!.panel;
    const panelHorarios = configTabElements.find(({id}) => id === 'horarios')!.panel;
    const panelMaterias = configTabElements.find(({id}) => id === 'materias')!.panel;
    let clasesActuales: DocenteClase[] = [];
    let solicitudesClasesActuales: DocenteClase[] = [];
    let clasesFinalizadasActuales: DocenteClase[] = [];
    let filtroFinalizadas = 'todos';
    const solicitudesVistasKey = 'ssot2026-solicitudes-clases-vistas';
    const leerSolicitudesVistas = (): Set<string> => {
        try {
            const value = JSON.parse(localStorage.getItem(solicitudesVistasKey) ?? '[]');
            return new Set(Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : []);
        } catch { return new Set(); }
    };
    let solicitudesVistas = leerSolicitudesVistas();
    /* Las solicitudes que se están mostrando quedan vistas para la próxima vez. No se redibuja: así
       las nuevas siguen resaltadas mientras la pestaña está abierta. */
    const marcarSolicitudesVistas = (): void => {
        let cambio = false;
        for (const clase of solicitudesClasesActuales) {
            if (!solicitudesVistas.has(clase.id)) {
                solicitudesVistas.add(clase.id);
                cambio = true;
            }
        }
        if (!cambio) return;
        try {
            localStorage.setItem(solicitudesVistasKey, JSON.stringify([...solicitudesVistas]));
        } catch { /* sin almacenamiento: se resaltan de nuevo la próxima vez */ }
    };
    let clasesCargadas = false;
    let clasesCargando = false;

    function nombreParticipante({nombre, apellido}: DocenteClase['participantes'][number]): string {
        return `${nombre} ${apellido}`.trim();
    }

    function fechaLegible(fecha: string): string {
        const [year, month, day] = fecha.split('-').map(Number);
        return new Intl.DateTimeFormat('es-AR', {weekday: 'long', year: 'numeric', month: 'long', day: 'numeric'})
            .format(new Date(year!, month! - 1, day!));
    }

    function textoHorario(horario: DocenteClaseHorario): string {
        const frecuencia = horario.intervalo === 1 ? 'cada semana' : `cada ${horario.intervalo} semanas`;
        const repeticiones = horario.repeticiones === null
            ? 'sin fecha de finalización'
            : `${horario.repeticiones} ${horario.repeticiones === 1 ? 'repetición' : 'repeticiones'}`;
        return `${fechaLegible(horario.fechaInicio)}, de ${horario.horaInicio.slice(0, 5)} a ${horario.horaFin.slice(0, 5)}, ${frecuencia}, ${repeticiones}.`;
    }

    function crearDialogo(tituloTexto: string, claseCss: string): {dialog: HTMLDialogElement; contenido: HTMLElement; estado: HTMLElement} {
        const dialog = element('dialog');
        dialog.className = `docente-clases-dialog ${claseCss}`;
        const encabezado = element('div');
        encabezado.className = 'dialog-header';
        const titulo = element('h2', tituloTexto);
        const cerrar = element('button', '×');
        cerrar.type = 'button';
        cerrar.className = 'close-btn';
        cerrar.setAttribute('aria-label', 'Cerrar');
        cerrar.onclick = () => dialog.close();
        encabezado.append(titulo, cerrar);
        const contenido = element('div');
        const estado = element('p');
        estado.className = 'docente-clases-dialog-estado';
        estado.setAttribute('role', 'status');
        estado.setAttribute('aria-live', 'polite');
        dialog.addEventListener('close', () => dialog.remove(), {once: true});
        dialog.append(encabezado, contenido, estado);
        document.body.append(dialog);
        dialog.showModal();
        return {dialog, contenido, estado};
    }

    function renderizarParticipantes(clase: DocenteClase): HTMLElement {
        const lista = element('ul');
        lista.className = 'docente-clases-participantes-lista';
        for (const participante of clase.participantes) {
            const item = element('li');
            const nombre = element('span', nombreParticipante(participante));
            item.append(nombre);
            lista.append(item);
        }
        if (!clase.participantes.length) lista.append(element('li', 'No hay participantes activos.'));
        return lista;
    }

    function crearDetalleHorarios(clase: DocenteClase): HTMLElement {
        const horarios = element('div');
        horarios.className = 'docente-clases-horarios';
        if (!clase.horarios.length) {
            horarios.append(element('p', 'No hay horarios registrados.'));
            return horarios;
        }
        for (const horario of clase.horarios) {
            horarios.append(element('p', textoHorario(horario)));
            if (horario.cancelaciones.length) {
                const encabezado = element('p');
                encabezado.append(element('strong', 'Cancelaciones puntuales'));
                const lista = element('ul');
                lista.className = 'docente-clases-cancelaciones';
                for (const cancelacion of horario.cancelaciones) {
                    lista.append(element('li', `${fechaLegible(cancelacion.fecha)}: ${cancelacion.motivo}`));
                }
                horarios.append(encabezado, lista);
            }
            // la próxima fecha que se da, con o sin cancelaciones, en la fecha local (no la de UTC)
            const siguiente = proximaFecha(horario, hoy(), new Set(horario.cancelaciones.map(cancelacion => cancelacion.fecha)));
            if (siguiente && clase.estado === 'aceptada') horarios.append(element('p', `Próxima fecha: ${fechaLegible(siguiente)}`));
            if (horario.ausencias.length) {
                const encabezado = element('p');
                encabezado.append(element('strong', 'Ausencias'));
                const lista = element('ul');
                lista.className = 'docente-clases-ausencias';
                const porFecha = new Map<string, string[]>();
                for (const {fecha, nombre, apellido, motivo} of horario.ausencias) {
                    const alumno = motivo ? `${nombre} ${apellido} (${motivo})` : `${nombre} ${apellido}`;
                    porFecha.set(fecha, [...porFecha.get(fecha) ?? [], alumno]);
                }
                for (const [fecha, alumnos] of porFecha) {
                    lista.append(element('li', `${fechaLegible(fecha)}: ${alumnos.join(', ')}`));
                }
                horarios.append(encabezado, lista);
            }
        }
        return horarios;
    }

    function abrirDialogoCancelacionPuntual(clase: DocenteClase): void {
        const {dialog, contenido, estado} = crearDialogo('Agregar cancelación puntual', 'docente-clases-cancelacion-dialog');
        const formulario = element('form');
        const horarioLabel = element('label', 'Horario');
        horarioLabel.className = 'field';
        const horarioSelect = element('select');
        horarioSelect.required = true;
        horarioSelect.name = 'horario';
        for (const horario of clase.horarios) {
            const opcion = element('option', `${fechaLegible(horario.fechaInicio)} · ${horario.horaInicio.slice(0, 5)}–${horario.horaFin.slice(0, 5)}`);
            opcion.value = `${horario.fechaInicio}|${horario.horaInicio}`;
            horarioSelect.append(opcion);
        }
        horarioLabel.append(horarioSelect);
        const fechaLabel = element('div');
        fechaLabel.className = 'field';
        const fechaLabelTexto = element('span', 'Fecha a cancelar');
        const fechaSelect = element('input');
        fechaSelect.type = 'hidden';
        fechaSelect.name = 'fecha';
        const elegirFecha = element('button', 'Elegir fecha');
        elegirFecha.type = 'button';
        elegirFecha.setAttribute('aria-label', 'Elegir fecha a cancelar');
        const calendarioEstado = element('p');
        calendarioEstado.setAttribute('role', 'status');
        calendarioEstado.setAttribute('aria-live', 'polite');
        const calendarioDialog = element('dialog');
        calendarioDialog.className = 'fecha-calendario-dialog';
        const encabezadoCalendario = element('div');
        encabezadoCalendario.className = 'fecha-calendario-encabezado';
        const mesAnterior = element('button', '‹');
        mesAnterior.type = 'button';
        mesAnterior.setAttribute('aria-label', 'Mes anterior');
        const tituloMes = element('h2');
        tituloMes.id = `docente-cancelacion-mes-${clase.id}`;
        const mesSiguiente = element('button', '›');
        mesSiguiente.type = 'button';
        mesSiguiente.setAttribute('aria-label', 'Mes siguiente');
        encabezadoCalendario.append(mesAnterior, tituloMes, mesSiguiente);
        const tablaCalendario = element('table');
        tablaCalendario.className = 'fecha-calendario-grilla';
        tablaCalendario.setAttribute('role', 'grid');
        const encabezadoTabla = tablaCalendario.createTHead().insertRow();
        for (const dia of ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom']) {
            const celda = element('th', dia);
            celda.scope = 'col';
            encabezadoTabla.append(celda);
        }
        const cuerpoCalendario = tablaCalendario.createTBody();
        const cerrarCalendario = element('button', 'Cerrar calendario');
        cerrarCalendario.type = 'button';
        cerrarCalendario.className = 'fecha-calendario-cerrar';
        calendarioDialog.id = `docente-cancelacion-calendario-${clase.id}`;
        calendarioDialog.setAttribute('aria-labelledby', tituloMes.id);
        calendarioDialog.append(encabezadoCalendario, tablaCalendario, cerrarCalendario);
        elegirFecha.setAttribute('aria-haspopup', 'dialog');
        elegirFecha.setAttribute('aria-controls', calendarioDialog.id);
        fechaLabel.append(fechaLabelTexto, elegirFecha, fechaSelect, calendarioDialog);
        const fechaHoy = hoy();
        const mesConDesplazamiento = (mes: string, desplazamiento: number): string => {
            const [yearText, monthText] = mes.split('-');
            const fecha = new Date(Date.UTC(Number(yearText), Number(monthText) - 1 + desplazamiento, 1));
            return `${fecha.getUTCFullYear()}-${String(fecha.getUTCMonth() + 1).padStart(2, '0')}`;
        };
        const formatoFechaCompleta = (fecha: string): string => new Intl.DateTimeFormat('es-AR', {
            dateStyle: 'full', timeZone: 'UTC',
        }).format(new Date(`${fecha}T00:00:00.000Z`));
        const fechaDePrimeraOcurrencia = (horario: DocenteClaseHorario | undefined): string | null =>
            horario
                ? proximaFecha(horario, sumarDias(fechaHoy, 1), new Set(horario.cancelaciones.map(cancelacion => cancelacion.fecha)))
                : null;
        // se puede cancelar una fecha del horario, desde mañana y que no esté cancelada ya
        const ocurrenciaValida = (fecha: string, horario: DocenteClaseHorario): boolean =>
            fecha > fechaHoy && esFechaDelHorario(horario, fecha) &&
            !horario.cancelaciones.some(cancelacion => cancelacion.fecha === fecha);
        const horarioSeleccionado = (): DocenteClaseHorario | undefined => {
            const [fechaInicio, horaInicio] = horarioSelect.value.split('|');
            return clase.horarios.find(item =>
                item.fechaInicio === fechaInicio && item.horaInicio.slice(0, 5) === horaInicio?.slice(0, 5));
        };
        let mesCalendario = (fechaDePrimeraOcurrencia(horarioSeleccionado()) ?? fechaHoy).slice(0, 7);
        const actualizarCalendario = (): void => {
            const horario = horarioSeleccionado();
            if (!horario) return;
            const [yearText, monthText] = mesCalendario.split('-');
            const year = Number(yearText);
            const month = Number(monthText);
            const primerDiaMes = new Date(Date.UTC(year, month - 1, 1));
            tituloMes.textContent = new Intl.DateTimeFormat('es-AR', {
                month: 'long', year: 'numeric', timeZone: 'UTC',
            }).format(primerDiaMes);
            mesAnterior.disabled = mesCalendario <= fechaHoy.slice(0, 7);
            mesSiguiente.disabled = false;
            cuerpoCalendario.replaceChildren();
            const desplazamiento = (primerDiaMes.getUTCDay() + 6) % 7;
            const diasDelMes = new Date(Date.UTC(year, month, 0)).getUTCDate();
            const filas = Math.ceil((desplazamiento + diasDelMes) / 7);
            for (let fila = 0; fila < filas; fila++) {
                const tr = cuerpoCalendario.insertRow();
                for (let columna = 0; columna < 7; columna++) {
                    const dia = fila * 7 + columna - desplazamiento + 1;
                    const celda = tr.insertCell();
                    celda.setAttribute('role', 'gridcell');
                    if (dia < 1 || dia > diasDelMes) {
                        celda.setAttribute('aria-hidden', 'true');
                        continue;
                    }
                    const fecha = `${mesCalendario}-${String(dia).padStart(2, '0')}`;
                    const botonFecha = element('button', String(dia));
                    botonFecha.type = 'button';
                    botonFecha.dataset['fecha'] = fecha;
                    botonFecha.disabled = !ocurrenciaValida(fecha, horario);
                    botonFecha.setAttribute('aria-label', formatoFechaCompleta(fecha));
                    botonFecha.setAttribute('aria-pressed', String(fecha === fechaSelect.value));
                    botonFecha.addEventListener('click', () => {
                        fechaSelect.value = fecha;
                        elegirFecha.textContent = formatoFechaCompleta(fecha);
                        elegirFecha.setAttribute('aria-label', `Fecha a cancelar: ${formatoFechaCompleta(fecha)}. Cambiar fecha.`);
                        calendarioDialog.close();
                        elegirFecha.focus();
                    });
                    celda.append(botonFecha);
                }
            }
        };
        elegirFecha.addEventListener('click', () => {
            actualizarCalendario();
            calendarioDialog.showModal();
            (calendarioDialog.querySelector<HTMLButtonElement>(`button[data-fecha="${fechaSelect.value}"]:not(:disabled)`) ??
                calendarioDialog.querySelector<HTMLButtonElement>('button[data-fecha]:not(:disabled)'))?.focus();
        });
        mesAnterior.addEventListener('click', () => {
            mesCalendario = mesConDesplazamiento(mesCalendario, -1);
            actualizarCalendario();
        });
        mesSiguiente.addEventListener('click', () => {
            mesCalendario = mesConDesplazamiento(mesCalendario, 1);
            actualizarCalendario();
        });
        cerrarCalendario.addEventListener('click', () => calendarioDialog.close());
        calendarioDialog.addEventListener('close', () => elegirFecha.focus());
        const actualizarHorarioSeleccionado = (): void => {
            const primeraOcurrencia = fechaDePrimeraOcurrencia(horarioSeleccionado());
            fechaSelect.value = primeraOcurrencia ?? '';
            elegirFecha.textContent = primeraOcurrencia ? formatoFechaCompleta(primeraOcurrencia) : 'Elegir fecha';
            elegirFecha.setAttribute('aria-label', primeraOcurrencia
                ? `Fecha a cancelar: ${formatoFechaCompleta(primeraOcurrencia)}. Cambiar fecha.`
                : 'Elegir fecha a cancelar');
            calendarioEstado.textContent = primeraOcurrencia
                ? ''
                : 'No hay ocurrencias futuras sin cancelar para este horario.';
            mesCalendario = (primeraOcurrencia ?? fechaHoy).slice(0, 7);
            actualizarCalendario();
        };
        horarioSelect.onchange = actualizarHorarioSeleccionado;
        actualizarHorarioSeleccionado();
        const motivoLabel = element('label', 'Motivo');
        motivoLabel.className = 'field';
        const motivoInput = element('input');
        motivoInput.type = 'text';
        motivoInput.maxLength = 200;
        motivoInput.required = true;
        motivoLabel.append(motivoInput);
        const acciones = element('div');
        acciones.className = 'docente-clases-dialog-acciones';
        const guardar = element('button', 'Guardar cancelación');
        guardar.type = 'submit';
        guardar.className = 'primary';
        const cancelar = element('button', 'Cerrar');
        cancelar.type = 'button';
        cancelar.onclick = () => dialog.close();
        acciones.append(cancelar, guardar);
        formulario.append(horarioLabel, fechaLabel, calendarioEstado, motivoLabel, acciones);
        formulario.onsubmit = event => {
            event.preventDefault();
            if (!formulario.reportValidity()) return;
            const [fechaInicio, horaInicio] = horarioSelect.value.split('|');
            const horario = horarioSeleccionado();
            if (!fechaInicio || !horaInicio || !horario || !ocurrenciaValida(fechaSelect.value, horario)) {
                calendarioEstado.textContent = 'Elegí una fecha futura válida dentro de este horario.';
                return;
            }
            guardar.disabled = true;
            cancelar.disabled = true;
            estado.textContent = 'Guardando cancelación…';
            void cancelarOcurrenciaDocente(clase.id, {
                fecha_inicio: fechaInicio,
                hora_inicio: horaInicio,
                fecha: fechaSelect.value,
                motivo: motivoInput.value,
            }).then(async () => {
                await cargarClases(true);
                dialog.close();
            }).catch(error => {
                estado.textContent = error instanceof Error ? error.message : 'No se pudo guardar la cancelación.';
                guardar.disabled = false;
                cancelar.disabled = false;
            });
        };
        contenido.append(formulario);
    }

    function abrirDialogoCancelarClase(clase: DocenteClase): void {
        const {dialog, contenido, estado} = crearDialogo(`Cancelar clase de ${clase.materia}`, 'docente-clases-cancelacion-dialog');
        const formulario = element('form');
        formulario.append(element('p', 'La clase dejará de estar aceptada. Podés indicar un motivo para la cancelación.'));
        const motivoLabel = element('label', 'Motivo (opcional)');
        motivoLabel.className = 'field';
        const motivo = element('textarea');
        motivo.maxLength = 200;
        motivo.rows = 3;
        motivoLabel.append(motivo);
        const acciones = element('div');
        acciones.className = 'docente-clases-dialog-acciones';
        const confirmar = element('button', 'Cancelar clase');
        confirmar.type = 'submit';
        confirmar.className = 'danger primary';
        const cerrar = element('button', 'Volver');
        cerrar.type = 'button';
        cerrar.onclick = () => dialog.close();
        acciones.append(cerrar, confirmar);
        formulario.append(motivoLabel, acciones);
        formulario.onsubmit = event => {
            event.preventDefault();
            confirmar.disabled = true;
            cerrar.disabled = true;
            estado.textContent = 'Cancelando clase…';
            void cancelarClaseDocente(clase.id, motivo.value.trim() || null).then(async () => {
                await cargarClases(true);
                dialog.close();
            }).catch(error => {
                estado.textContent = error instanceof Error ? error.message : 'No se pudo cancelar la clase.';
                confirmar.disabled = false;
                cerrar.disabled = false;
            });
        };
        contenido.append(formulario);
    }

    function abrirDialogoRechazarSolicitud(clase: DocenteClase): void {
        const {dialog, contenido, estado} = crearDialogo(
            `Rechazar solicitud de ${clase.materia}`, 'docente-clases-rechazo-dialog',
        );
        const formulario = element('form');
        formulario.append(element('p', 'Podés indicar un motivo para rechazar esta solicitud.'));
        const motivoLabel = element('label', 'Motivo del rechazo (opcional)');
        motivoLabel.className = 'field';
        const motivo = element('textarea');
        motivo.maxLength = 200;
        motivo.rows = 3;
        motivoLabel.append(motivo);
        const acciones = element('div');
        acciones.className = 'docente-clases-dialog-acciones';
        const cancelar = element('button', 'Volver');
        cancelar.type = 'button';
        cancelar.onclick = () => dialog.close();
        const rechazar = element('button', 'Rechazar');
        rechazar.type = 'submit';
        rechazar.className = 'danger primary';
        acciones.append(cancelar, rechazar);
        formulario.append(motivoLabel, acciones);
        formulario.onsubmit = event => {
            event.preventDefault();
            cancelar.disabled = true;
            rechazar.disabled = true;
            estado.textContent = 'Rechazando solicitud…';
            void responderSolicitudClaseDocente(clase.id, 'rechazar', motivo.value.trim() || null).then(async () => {
                await cargarClases(true);
                dialog.close();
            }).catch(error => {
                estado.textContent = error instanceof Error ? error.message : 'No se pudo rechazar la solicitud.';
                cancelar.disabled = false;
                rechazar.disabled = false;
            });
        };
        contenido.append(formulario);
    }

    // una clase virtual se acepta con su URL: el SSOT no deja aceptarla sin ella (ubicacionSegunModalidad)
    function abrirDialogoAceptarVirtual(clase: DocenteClase): void {
        const {dialog, contenido, estado} = crearDialogo(
            `Aceptar solicitud de ${clase.materia}`, 'docente-clases-aceptar-dialog',
        );
        const formulario = element('form');
        formulario.append(element('p', 'Es una clase virtual: indicá el enlace para que los alumnos puedan entrar.'));
        const urlLabel = element('label', 'Enlace de la clase');
        urlLabel.className = 'field';
        const url = element('input');
        url.type = 'url';
        url.required = true;
        url.placeholder = 'https://…';
        urlLabel.append(url);
        const acciones = element('div');
        acciones.className = 'docente-clases-dialog-acciones';
        const volver = element('button', 'Volver');
        volver.type = 'button';
        volver.onclick = () => dialog.close();
        const aceptar = element('button', 'Aceptar');
        aceptar.type = 'submit';
        aceptar.className = 'primary';
        acciones.append(volver, aceptar);
        formulario.append(urlLabel, acciones);
        formulario.onsubmit = event => {
            event.preventDefault();
            volver.disabled = true;
            aceptar.disabled = true;
            estado.textContent = 'Aceptando solicitud…';
            void responderSolicitudClaseDocente(clase.id, 'aceptar', null, url.value.trim()).then(async () => {
                await cargarClases(true);
                dialog.close();
            }).catch(error => {
                estado.textContent = error instanceof Error ? error.message : 'No se pudo aceptar la solicitud.';
                volver.disabled = false;
                aceptar.disabled = false;
            });
        };
        contenido.append(formulario);
        url.focus();
    }

    function crearTablaClases(filasClases: DocenteClase[], esSolicitud: boolean, esFinalizada = false): HTMLElement {
        const scroll = element('div');
        scroll.className = 'docente-clases-scroll';
        const tabla = element('table');
        const encabezado = element('thead');
        const filaEncabezado = element('tr');
        const encabezados = ['Materia', 'Participantes', 'Horarios', 'Modalidad',
            esSolicitud ? 'Aceptar/Rechazar' : 'Cancelaciones'];
        for (const texto of encabezados) {
            filaEncabezado.append(element('th', texto));
        }
        encabezado.append(filaEncabezado);
        const cuerpo = element('tbody');
        for (const clase of filasClases) {
            const fila = element('tr');
            if (esSolicitud && !solicitudesVistas.has(clase.id)) fila.className = 'docente-solicitud-clase-nueva';
            fila.append(elementoMateria('td', clase.materia));

            const participantes = element('td');
            participantes.append(renderizarParticipantes(clase));
            fila.append(participantes);

            const horarios = element('td');
            horarios.append(crearDetalleHorarios(clase));
            fila.append(horarios);

            const modalidad = element('td');
            modalidad.append(element('strong', clase.presencial ? 'Presencial' : 'Virtual'));
            modalidad.append(element('br'));
            if (clase.ubicacion) {
                if (!clase.presencial) {
                    try {
                        const url = new URL(clase.ubicacion);
                        if (url.protocol === 'https:' || url.protocol === 'http:') {
                            const enlace = element('a', clase.ubicacion);
                            enlace.href = url.href;
                            enlace.target = '_blank';
                            enlace.rel = 'noopener noreferrer';
                            modalidad.append(enlace);
                        } else modalidad.append(document.createTextNode(clase.ubicacion));
                    } catch { modalidad.append(document.createTextNode(clase.ubicacion)); }
                } else modalidad.append(document.createTextNode(clase.ubicacion));
            }
            fila.append(modalidad);

            if (esSolicitud) {
                const decisiones = element('td');
                decisiones.className = 'docente-clases-solicitud-acciones';
                const aceptar = element('button', 'Aceptar');
                aceptar.type = 'button';
                aceptar.className = 'primary';
                const rechazar = element('button', 'Rechazar');
                rechazar.type = 'button';
                rechazar.className = 'danger primary';
                const estado = element('span');
                estado.className = 'docente-clases-solicitud-estado';
                estado.setAttribute('role', 'status');
                estado.hidden = true;
                aceptar.onclick = () => {
                    if (!clase.presencial && !clase.ubicacion) {
                        abrirDialogoAceptarVirtual(clase);
                        return;
                    }
                    aceptar.disabled = true;
                    rechazar.disabled = true;
                    estado.textContent = 'Aceptando solicitud…';
                    estado.hidden = false;
                    void responderSolicitudClaseDocente(clase.id, 'aceptar').then(() => cargarClases(true)).catch(error => {
                        aceptar.disabled = false;
                        rechazar.disabled = false;
                        estado.textContent = error instanceof Error ? error.message : 'No se pudo aceptar la solicitud.';
                    });
                };
                rechazar.onclick = () => abrirDialogoRechazarSolicitud(clase);
                decisiones.append(aceptar, rechazar, estado);
                fila.append(decisiones);
            } else if (!esFinalizada) {
                const herramientas = element('td');
                herramientas.className = 'docente-clases-herramientas';
                const puntual = element('button', 'Cancelación puntual');
                puntual.type = 'button';
                puntual.disabled = !clase.horarios.length;
                puntual.onclick = () => abrirDialogoCancelacionPuntual(clase);
                const cancelar = element('button', 'Cancelar clase');
                cancelar.type = 'button';
                cancelar.className = 'danger';
                cancelar.onclick = () => abrirDialogoCancelarClase(clase);
                herramientas.append(puntual, cancelar);
                fila.append(herramientas);
            } else {
                const porAusencia = clase.causaCierre === 'sin_alumnos';
                const estado = porAusencia
                    ? 'Ausencia alumnos'
                    : clase.estado === 'cancelada' ? 'Cancelada' : clase.estado === 'cerrada' ? 'Terminada' : 'Historial';
                const celda = element('td', estado);
                celda.className = porAusencia
                    ? 'docente-clase-ausencia'
                    : clase.estado === 'cancelada' ? 'docente-clase-cancelada'
                    : clase.estado === 'cerrada' ? 'docente-clase-terminada' : 'docente-clase-historial';
                if (porAusencia) fila.className = 'docente-clase-fila-ausencia';
                else if (clase.estado === 'cancelada') fila.className = 'docente-clase-fila-cancelada';
                else if (clase.estado === 'cerrada') fila.className = 'docente-clase-fila-terminada';
                fila.append(celda);
            }
            cuerpo.append(fila);
        }
        tabla.append(encabezado, cuerpo);
        scroll.append(tabla);
        return scroll;
    }

    function renderizarClases(): void {
        listadoClases.replaceChildren(...clasesActuales.length
            ? [crearTablaClases(clasesActuales, false)]
            : [element('p', 'No tenés clases aceptadas.')]);
    }

    function renderizarSolicitudesClases(): void {
        listadoSolicitudesClases.replaceChildren(...solicitudesClasesActuales.length
            ? [crearTablaClases(solicitudesClasesActuales, true)]
            : [element('p', 'No hay solicitudes de clases pendientes.')]);
    }

    function renderizarClasesFinalizadas(): void {
        const claveHorario = (clase: DocenteClase): string => {
            const horarios = [...clase.horarios].sort((a, b) =>
                `${a.fechaInicio}|${a.horaInicio}`.localeCompare(`${b.fechaInicio}|${b.horaInicio}`));
            const primero = horarios[0];
            return primero ? `${primero.fechaInicio}|${primero.horaInicio}` : '9999-12-31|23:59';
        };
        const filtradas = [...clasesFinalizadasActuales]
            .filter(clase => filtroFinalizadas === 'todos' ||
                (filtroFinalizadas === 'cancelada' && clase.estado === 'cancelada') ||
                (filtroFinalizadas === 'cerrada' && clase.estado === 'cerrada'))
            .sort((a, b) => claveHorario(a).localeCompare(claveHorario(b)));
        const filtroLabel = element('label', 'Mostrar ');
        const filtro = element('select');
        for (const [valor, texto] of [['todos', 'Todas'], ['cancelada', 'Canceladas'], ['cerrada', 'Terminadas']] as const) {
            const opcion = element('option', texto);
            opcion.value = valor;
            filtro.append(opcion);
        }
        filtro.value = filtroFinalizadas;
        filtro.onchange = () => {
            filtroFinalizadas = filtro.value;
            renderizarClasesFinalizadas();
        };
        filtroLabel.append(filtro);
        listadoClasesFinalizadas.replaceChildren(
            filtroLabel,
            ...(filtradas.length
                ? [crearTablaClases(filtradas, false, true)]
                : [element('p', 'No hay clases que coincidan con ese filtro.')]),
        );
    }

    async function cargarClases(forzar = false): Promise<void> {
        if (clasesCargando || (clasesCargadas && !forzar)) return;
        clasesCargando = true;
        listadoClases.replaceChildren(element('p', 'Cargando clases…'));
        listadoSolicitudesClases.replaceChildren(element('p', 'Cargando solicitudes de clases…'));
        try {
            const [aceptadas, solicitudes, finalizadas] = await Promise.all([
                obtenerClasesDocente(),
                obtenerSolicitudesClasesDocente(),
                obtenerClasesFinalizadasDocente(),
            ]);
            clasesActuales = aceptadas;
            solicitudesClasesActuales = solicitudes;
            clasesFinalizadasActuales = finalizadas;
            clasesCargadas = true;
            // primero se dibujan, con las nuevas resaltadas; recién después se marcan como vistas
            renderizarClases();
            renderizarSolicitudesClases();
            renderizarClasesFinalizadas();
            if (solicitudes.length && !pestanaClasesElegida) tabSolicitudesClases?.click();
            else if (!panelSolicitudes.hidden) marcarSolicitudesVistas();
        } catch (error) {
            const mensaje = error instanceof Error ? error.message : 'No se pudieron cargar las clases.';
            listadoClases.replaceChildren(element('p', mensaje));
            listadoSolicitudesClases.replaceChildren(element('p', mensaje));
        } finally {
            clasesCargando = false;
        }
    }

    const camposPerfil = [
        'nombre', 'apellido', 'email', 'telefono', 'fecha_nacimiento', 'descripcion', 'direccion',
    ] as const;
    let datosPersonalesGuardados: DocenteDatosPersonalesResponse | undefined;
    let controlesPerfil: Record<typeof camposPerfil[number], CampoPerfil> | undefined;
    let botonGuardarPerfil: HTMLButtonElement | undefined;
    let estadoPerfil: HTMLElement | undefined;
    let perfilCargado = false;
    let perfilCargando = false;
    let perfilGuardando = false;
    let pestanaActual: ConfigTab = 'datos-personales';

    function leerPerfilActual(): DocenteDatosPersonalesResponse | undefined {
        if (!controlesPerfil) return undefined;
        const nullable = (value: string): string | null => value === '' ? null : value;
        return {
            nombre: controlesPerfil.nombre.value,
            apellido: controlesPerfil.apellido.value,
            email: nullable(controlesPerfil.email.value),
            telefono: nullable(controlesPerfil.telefono.value),
            fecha_nacimiento: nullable(controlesPerfil.fecha_nacimiento.value),
            descripcion: nullable(controlesPerfil.descripcion.value),
            direccion: nullable(controlesPerfil.direccion.value),
        };
    }

    function perfilModificado(): boolean {
        const actual = leerPerfilActual();
        const guardados = datosPersonalesGuardados;
        return !!actual && !!guardados &&
            camposPerfil.some(campo => (actual[campo] ?? '') !== (guardados[campo] ?? ''));
    }

    function actualizarEstadoPerfil(): void {
        if (!botonGuardarPerfil) return;
        botonGuardarPerfil.hidden = !perfilModificado();
        if (perfilModificado() && estadoPerfil) estadoPerfil.textContent = '';
    }

    function descartarDatosPersonales(): void {
        if (!datosPersonalesGuardados || !controlesPerfil) return;
        for (const campo of camposPerfil) controlesPerfil[campo].value = datosPersonalesGuardados[campo] ?? '';
        if (estadoPerfil) estadoPerfil.textContent = '';
        actualizarEstadoPerfil();
    }

    function renderizarDatosPersonales(datos: DocenteDatosPersonalesResponse): void {
        datosPersonalesGuardados = datos;
        const formulario = element('form');
        formulario.className = 'docente-datos-personales';
        const nombre = crearCampoPerfil('Nombre', 'nombre', datos.nombre, 'text', 100, true);
        const apellido = crearCampoPerfil('Apellido', 'apellido', datos.apellido, 'text', 100, true);
        const email = crearCampoPerfil('Email', 'email', datos.email, 'email', 100);
        const telefono = crearCampoPerfil('Teléfono', 'telefono', datos.telefono, 'tel', 100);
        const fechaNacimiento = crearCampoPerfil(
            'Fecha de nacimiento', 'fecha_nacimiento', datos.fecha_nacimiento, 'date', 10,
        );
        const descripcion = crearCampoPerfil(
            'Descripción', 'descripcion', datos.descripcion, 'text', 500, false, true,
        );
        const direccion = crearCampoPerfil('Dirección', 'direccion', datos.direccion, 'text', 100);
        controlesPerfil = {
            nombre: nombre.control,
            apellido: apellido.control,
            email: email.control,
            telefono: telefono.control,
            fecha_nacimiento: fechaNacimiento.control,
            descripcion: descripcion.control,
            direccion: direccion.control,
        };
        formulario.append(
            nombre.field, apellido.field, email.field, telefono.field,
            fechaNacimiento.field, descripcion.field, direccion.field,
        );
        botonGuardarPerfil = element('button', 'Guardar cambios');
        botonGuardarPerfil.type = 'submit';
        botonGuardarPerfil.className = 'primary';
        botonGuardarPerfil.hidden = true;
        const acciones = element('div');
        acciones.className = 'docente-datos-personales-acciones';
        acciones.append(botonGuardarPerfil);
        formulario.append(acciones);
        estadoPerfil = element('p');
        estadoPerfil.className = 'docente-perfil-estado';
        estadoPerfil.setAttribute('role', 'status');
        estadoPerfil.dataset['temporal'] = '';
        estadoPerfil.setAttribute('aria-live', 'polite');
        formulario.onsubmit = event => {
            event.preventDefault();
            void guardarPerfil(formulario);
        };
        for (const control of Object.values(controlesPerfil)) {
            control.addEventListener('input', actualizarEstadoPerfil);
            control.addEventListener('change', actualizarEstadoPerfil);
        }
        panelDatosPersonales.replaceChildren(formulario, estadoPerfil);
    }

    async function guardarPerfil(formulario: HTMLFormElement): Promise<void> {
        if (!formulario.reportValidity()) return;
        const datos = leerPerfilActual();
        if (!datos || !perfilModificado() || !botonGuardarPerfil || !estadoPerfil) return;
        perfilGuardando = true;
        botonGuardarPerfil.disabled = true;
        for (const control of Object.values(controlesPerfil ?? {})) control.disabled = true;
        estadoPerfil.textContent = 'Guardando cambios…';
        try {
            await guardarDatosPersonalesDocente(datos);
            datosPersonalesGuardados = datos;
            actualizarEstadoPerfil();
            estadoPerfil.textContent = 'Cambios guardados.';
        } catch (error) {
            estadoPerfil.textContent = error instanceof Error ? error.message : 'No se pudieron guardar los datos personales.';
        } finally {
            perfilGuardando = false;
            botonGuardarPerfil.disabled = false;
            for (const control of Object.values(controlesPerfil ?? {})) control.disabled = false;
        }
    }

    async function cargarDatosPersonales(): Promise<void> {
        if (perfilCargado || perfilCargando) return;
        perfilCargando = true;
        panelDatosPersonales.replaceChildren(element('p', 'Cargando datos personales…'));
        try {
            const datos = await obtenerDatosPersonalesDocente();
            renderizarDatosPersonales(datos);
            perfilCargado = true;
        } catch (error) {
            panelDatosPersonales.replaceChildren(element('p',
                error instanceof Error ? error.message : 'No se pudieron cargar los datos personales.'));
        } finally {
            perfilCargando = false;
        }
    }

    let horariosActuales: Awaited<ReturnType<typeof obtenerHorariosDocente>> | undefined;
    let editandoHorarios = false;
    let grillaHorarios: ReturnType<typeof crearGrilla> | undefined;
    let disponibilidadInicialEdicion: string | undefined;
    let horariosGuardando = false;

    function horariosModificados(): boolean {
        return editandoHorarios && disponibilidadInicialEdicion !== undefined &&
            grillaHorarios?.valor() !== disponibilidadInicialEdicion;
    }

    async function puedeAbandonarBorrador(): Promise<boolean> {
        if (perfilGuardando || eliminacionMateriasEnCurso || retiroSolicitudesEnCurso ||
            decisionesSolicitudesEnCurso || horariosGuardando) return false;
        const perfilPendiente = perfilModificado();
        const materiasPendientes = materiasSeleccionadas.size > 0;
        const solicitudesPendientes = solicitudesSeleccionadas.size > 0;
        const decisionesPendientes = decisionesSolicitudes.size > 0;
        const horariosPendientes = horariosModificados();
        if (!perfilPendiente && !materiasPendientes && !solicitudesPendientes &&
            !decisionesPendientes && !horariosPendientes) {
            descartarSeleccionMaterias();
            descartarSeleccionSolicitudes();
            if (editandoHorarios) descartarCambiosHorarios();
            return true;
        }
        const descartar = await confirmAction({
            title: 'Descartar borrador',
            message: 'Cambiar de vista descartará los cambios sin guardar. ¿Continuar?',
            confirmText: 'Descartar',
            danger: true,
        });
        if (descartar) {
            if (perfilPendiente) descartarDatosPersonales();
            descartarSeleccionMaterias();
            descartarSeleccionSolicitudes();
            if (decisionesPendientes) descartarDecisionesSolicitudes();
            if (horariosPendientes) descartarCambiosHorarios();
        }
        return descartar;
    }

    let horariosCargados = false;
    let horariosCargando = false;
    let materiasCargando = false;
    let materiasActuales: string[] = [];
    let seleccionandoMaterias = false;
    let materiasSeleccionadas = new Set<string>();
    let eliminacionMateriasEnCurso = false;
    let solicitudesActuales: DocenteSolicitudPendiente[] = [];
    let seleccionandoSolicitudes = false;
    let solicitudesSeleccionadas = new Set<string>();
    let retiroSolicitudesEnCurso = false;
    let decisionesSolicitudes = new Map<string, 'aceptar' | 'rechazar'>();
    let decisionesSolicitudesEnCurso = false;
    let estadoSolicitudes = '';
    let botonConfirmarRetiroSolicitudes: HTMLButtonElement | undefined;
    let estadoMaterias = '';
    let botonConfirmarEliminacion: HTMLButtonElement | undefined;

    function ordenarSolicitudes(solicitudes: DocenteSolicitudPendiente[]): DocenteSolicitudPendiente[] {
        return [...solicitudes].sort((a, b) =>
            Number(b.aprobada) - Number(a.aprobada) || a.materia.localeCompare(b.materia, 'es'));
    }

    function renderizarSolicitudesPendientes(): HTMLElement | undefined {
        if (!solicitudesActuales.length) return undefined;
        const abiertas = solicitudesActuales.filter(solicitud => !solicitud.aprobada);
        const bloque = element('section');
        bloque.className = 'docente-solicitudes-bloque';
        bloque.append(element('h3', 'Solicitudes pendientes'));

        if (abiertas.length) {
            const acciones = element('div');
            acciones.className = 'docente-materias-acciones';
            const retirar = element('button', '- Retirar solicitudes');
            retirar.type = 'button';
            retirar.disabled = retiroSolicitudesEnCurso || decisionesSolicitudesEnCurso ||
                eliminacionMateriasEnCurso || seleccionandoMaterias || seleccionandoSolicitudes;
            retirar.setAttribute('aria-pressed', String(seleccionandoSolicitudes));
            retirar.onclick = () => {
                seleccionandoSolicitudes = true;
                solicitudesSeleccionadas.clear();
                estadoSolicitudes = '';
                renderizarMaterias();
            };
            acciones.append(retirar);
            bloque.append(acciones);
        }

        const lista = element('ul');
        lista.className = 'docente-materias-lista';
        lista.setAttribute('aria-label', 'Solicitudes pendientes');
        for (const solicitud of solicitudesActuales) {
            const item = element('li');
            if (solicitud.aprobada) {
                item.className = 'docente-solicitud-aprobada';
                const nueva = element('span', '(NUEVA)');
                nueva.className = 'docente-solicitud-nueva';
                const materia = element('span', solicitud.materia);
                materia.className = 'docente-solicitud-materia';
                const acciones = element('div');
                acciones.className = 'docente-solicitud-decisiones';
                for (const [decision, icono, etiqueta] of [
                    ['aceptar', '✓', `Aceptar ${solicitud.materia}`],
                    ['rechazar', '×', `Rechazar ${solicitud.materia}`],
                ] as const) {
                    const boton = element('button', icono);
                    boton.type = 'button';
                    boton.className = `docente-solicitud-decision ${decision}`;
                    boton.setAttribute('aria-label', etiqueta);
                    boton.setAttribute('aria-pressed', String(decisionesSolicitudes.get(solicitud.id) === decision));
                    boton.disabled = decisionesSolicitudesEnCurso;
                    boton.onclick = () => {
                        if (decisionesSolicitudesEnCurso) return;
                        if (decisionesSolicitudes.get(solicitud.id) === decision) {
                            decisionesSolicitudes.delete(solicitud.id);
                        } else {
                            decisionesSolicitudes.set(solicitud.id, decision);
                        }
                        estadoSolicitudes = '';
                        renderizarMaterias();
                    };
                    acciones.append(boton);
                }
                item.append(nueva, materia, acciones);
            } else if (seleccionandoSolicitudes) {
                const opcion = element('label');
                const checkbox = element('input');
                checkbox.type = 'checkbox';
                checkbox.checked = solicitudesSeleccionadas.has(solicitud.id);
                checkbox.disabled = retiroSolicitudesEnCurso || decisionesSolicitudesEnCurso || eliminacionMateriasEnCurso;
                checkbox.addEventListener('change', () => {
                    if (checkbox.checked) solicitudesSeleccionadas.add(solicitud.id);
                    else solicitudesSeleccionadas.delete(solicitud.id);
                    if (botonConfirmarRetiroSolicitudes) {
                        botonConfirmarRetiroSolicitudes.disabled =
                            !solicitudesSeleccionadas.size || retiroSolicitudesEnCurso;
                    }
                });
                opcion.append(checkbox, element('span', solicitud.materia));
                item.append(opcion);
            } else {
                item.append(element('span', solicitud.materia));
            }
            lista.append(item);
        }
        bloque.append(lista);

        if (seleccionandoSolicitudes) {
            const confirmacion = element('div');
            confirmacion.className = 'docente-materias-confirmacion';
            botonConfirmarRetiroSolicitudes = element('button', 'Confirmar eliminación');
            botonConfirmarRetiroSolicitudes.type = 'button';
            botonConfirmarRetiroSolicitudes.className = 'danger primary';
            botonConfirmarRetiroSolicitudes.disabled =
                !solicitudesSeleccionadas.size || retiroSolicitudesEnCurso || decisionesSolicitudesEnCurso;
            botonConfirmarRetiroSolicitudes.onclick = () => { void confirmarRetiroSolicitudes(); };
            const descartar = element('button', 'Descartar cambios');
            descartar.type = 'button';
            descartar.className = 'docente-materias-descartar';
            descartar.disabled = retiroSolicitudesEnCurso || decisionesSolicitudesEnCurso;
            descartar.onclick = descartarSeleccionSolicitudes;
            confirmacion.append(botonConfirmarRetiroSolicitudes, descartar);
            bloque.append(confirmacion);
        } else {
            botonConfirmarRetiroSolicitudes = undefined;
        }
        if (decisionesSolicitudes.size) {
            const confirmacion = element('div');
            confirmacion.className = 'docente-materias-confirmacion';
            const confirmar = element('button', 'Confirmar cambios');
            confirmar.type = 'button';
            confirmar.className = 'primary';
            confirmar.disabled = decisionesSolicitudesEnCurso;
            confirmar.onclick = () => { void confirmarDecisionesSolicitudes(); };
            const descartar = element('button', 'Descartar cambios');
            descartar.type = 'button';
            descartar.className = 'docente-materias-descartar';
            descartar.disabled = decisionesSolicitudesEnCurso;
            descartar.onclick = descartarDecisionesSolicitudes;
            confirmacion.append(confirmar, descartar);
            bloque.append(confirmacion);
        }
        if (estadoSolicitudes) {
            const estado = element('p', estadoSolicitudes);
            estado.className = 'docente-materias-estado';
            estado.setAttribute('role', 'status');
            estado.dataset['temporal'] = '';
            estado.setAttribute('aria-live', 'polite');
            bloque.append(estado);
        }
        return bloque;
    }

    function renderizarMaterias(): void {
        const bloque = element('div');
        bloque.className = 'docente-materias-bloque';
        const titulo = element('h3', 'Materias conocidas');
        const acciones = element('div');
        acciones.className = 'docente-materias-acciones';
        const agregar = element('button', '+ Agregar materias');
        agregar.type = 'button';
        agregar.disabled = seleccionandoMaterias || seleccionandoSolicitudes ||
            eliminacionMateriasEnCurso || retiroSolicitudesEnCurso;
        agregar.onclick = abrirDialogoAgregarMaterias;
        const eliminar = element('button', '- Eliminar materias');
        eliminar.type = 'button';
        eliminar.disabled = eliminacionMateriasEnCurso || retiroSolicitudesEnCurso ||
            seleccionandoMaterias || seleccionandoSolicitudes || !materiasActuales.length;
        eliminar.setAttribute('aria-pressed', String(seleccionandoMaterias));
        eliminar.onclick = () => {
            seleccionandoMaterias = true;
            materiasSeleccionadas.clear();
            estadoMaterias = '';
            renderizarMaterias();
        };
        acciones.append(agregar, eliminar);

        const elementos: HTMLElement[] = [titulo, acciones];
        if (materiasActuales.length) {
            const lista = element('ul');
            lista.className = 'docente-materias-lista';
            lista.setAttribute('aria-label', 'Materias que ofrecés');
            for (const materia of ordenarMaterias(materiasActuales)) {
                const item = element('li');
                if (seleccionandoMaterias) {
                    const opcion = element('label');
                    const checkbox = element('input');
                    checkbox.type = 'checkbox';
                    checkbox.checked = materiasSeleccionadas.has(materia);
                    checkbox.disabled = eliminacionMateriasEnCurso || retiroSolicitudesEnCurso;
                    checkbox.addEventListener('change', () => {
                        if (checkbox.checked) materiasSeleccionadas.add(materia);
                        else materiasSeleccionadas.delete(materia);
                        if (botonConfirmarEliminacion) {
                            botonConfirmarEliminacion.disabled = !materiasSeleccionadas.size || eliminacionMateriasEnCurso;
                        }
                    });
                    opcion.append(checkbox, elementoMateria('span', materia));
                    item.append(opcion);
                } else {
                    item.append(elementoMateria('span', materia));
                }
                lista.append(item);
            }
            elementos.push(lista);
        } else {
            const vacio = element('p', 'No tenés materias registradas.');
            vacio.className = 'docente-materias-vacio';
            elementos.push(vacio);
        }

        if (seleccionandoMaterias) {
            const confirmacion = element('div');
            confirmacion.className = 'docente-materias-confirmacion';
            botonConfirmarEliminacion = element('button', 'Confirmar eliminación');
            botonConfirmarEliminacion.type = 'button';
            botonConfirmarEliminacion.className = 'danger primary';
            botonConfirmarEliminacion.disabled = !materiasSeleccionadas.size || eliminacionMateriasEnCurso;
            botonConfirmarEliminacion.onclick = () => { void confirmarEliminacionMaterias(); };
            const descartar = element('button', 'Descartar cambios');
            descartar.type = 'button';
            descartar.className = 'docente-materias-descartar';
            descartar.disabled = eliminacionMateriasEnCurso;
            descartar.onclick = descartarSeleccionMaterias;
            confirmacion.append(botonConfirmarEliminacion, descartar);
            elementos.push(confirmacion);
        } else {
            botonConfirmarEliminacion = undefined;
        }
        if (estadoMaterias) {
            const estado = element('p', estadoMaterias);
            estado.className = 'docente-materias-estado';
            estado.setAttribute('role', 'status');
            estado.dataset['temporal'] = '';
            estado.setAttribute('aria-live', 'polite');
            elementos.push(estado);
        }
        bloque.replaceChildren(...elementos);
        const solicitudes = renderizarSolicitudesPendientes();
        if (solicitudes) bloque.append(solicitudes);
        panelMaterias.replaceChildren(bloque);
    }

    function descartarSeleccionMaterias(): void {
        if (!seleccionandoMaterias && !materiasSeleccionadas.size) return;
        seleccionandoMaterias = false;
        materiasSeleccionadas.clear();
        estadoMaterias = '';
        renderizarMaterias();
    }

    function descartarSeleccionSolicitudes(): void {
        if (!seleccionandoSolicitudes && !solicitudesSeleccionadas.size) return;
        seleccionandoSolicitudes = false;
        solicitudesSeleccionadas.clear();
        estadoSolicitudes = '';
        renderizarMaterias();
    }

    function descartarDecisionesSolicitudes(): void {
        if (!decisionesSolicitudes.size) return;
        decisionesSolicitudes.clear();
        estadoSolicitudes = '';
        renderizarMaterias();
    }

    async function confirmarEliminacionMaterias(): Promise<void> {
        if (!materiasSeleccionadas.size || eliminacionMateriasEnCurso) return;
        const seleccion = [...materiasSeleccionadas];
        eliminacionMateriasEnCurso = true;
        estadoMaterias = 'Eliminando materias…';
        renderizarMaterias();
        try {
            await eliminarMateriasDocente(seleccion);
            materiasActuales = materiasActuales.filter(materia => !materiasSeleccionadas.has(materia));
            materiasSeleccionadas.clear();
            seleccionandoMaterias = false;
            estadoMaterias = 'Materias eliminadas.';
        } catch (error) {
            estadoMaterias = error instanceof Error ? error.message : 'No se pudieron eliminar las materias.';
        } finally {
            eliminacionMateriasEnCurso = false;
            renderizarMaterias();
        }
    }

    async function confirmarRetiroSolicitudes(): Promise<void> {
        if (!solicitudesSeleccionadas.size || retiroSolicitudesEnCurso) return;
        const seleccion = [...solicitudesSeleccionadas];
        retiroSolicitudesEnCurso = true;
        estadoSolicitudes = 'Retirando solicitudes…';
        renderizarMaterias();
        try {
            await retirarSolicitudesDocente(seleccion);
            solicitudesActuales = solicitudesActuales.filter(({id}) => !solicitudesSeleccionadas.has(id));
            solicitudesSeleccionadas.clear();
            seleccionandoSolicitudes = false;
            estadoSolicitudes = solicitudesActuales.some(solicitud => !solicitud.aprobada) ? 'Solicitudes retiradas.' : '';
        } catch (error) {
            estadoSolicitudes = error instanceof Error ? error.message : 'No se pudieron retirar las solicitudes.';
        } finally {
            retiroSolicitudesEnCurso = false;
            renderizarMaterias();
        }
    }

    async function confirmarDecisionesSolicitudes(): Promise<void> {
        if (!decisionesSolicitudes.size || decisionesSolicitudesEnCurso) return;
        const decisiones = new Map(decisionesSolicitudes);
        const aceptar = [...decisiones].filter(([, decision]) => decision === 'aceptar').map(([id]) => id);
        const rechazar = [...decisiones].filter(([, decision]) => decision === 'rechazar').map(([id]) => id);
        decisionesSolicitudesEnCurso = true;
        estadoSolicitudes = 'Guardando decisiones…';
        renderizarMaterias();
        try {
            await guardarDecisionesSolicitudesDocente(aceptar, rechazar);
            const aceptadas = solicitudesActuales.filter(solicitud => aceptar.includes(solicitud.id));
            materiasActuales = [...new Set([...materiasActuales, ...aceptadas.map(({materia}) => materia)])]
                .sort((a, b) => a.localeCompare(b, 'es'));
            solicitudesActuales = solicitudesActuales.filter(solicitud => !decisiones.has(solicitud.id));
            decisionesSolicitudes.clear();
            onAprobacionesPendientes(solicitudesActuales.some(solicitud => solicitud.aprobada));
            estadoSolicitudes = solicitudesActuales.length ? 'Decisiones guardadas.' : '';
        } catch (error) {
            estadoSolicitudes = error instanceof Error ? error.message : 'No se pudieron guardar las decisiones.';
        } finally {
            decisionesSolicitudesEnCurso = false;
            renderizarMaterias();
        }
    }

    async function cargarMaterias(): Promise<void> {
        if (materiasCargando) return;
        materiasCargando = true;
        panelMaterias.replaceChildren(element('p', 'Cargando materias y solicitudes…'));
        try {
            const [{materias}, {solicitudes}] = await Promise.all([
                obtenerMateriasDocente(),
                obtenerSolicitudesPendientesDocente(),
            ]);
            materiasActuales = materias;
            solicitudesActuales = ordenarSolicitudes(solicitudes);
            onAprobacionesPendientes(solicitudesActuales.some(solicitud => solicitud.aprobada));
            renderizarMaterias();
        } catch (error) {
            panelMaterias.replaceChildren(element('p',
                error instanceof Error ? error.message : 'No se pudieron cargar las materias.'));
        } finally {
            materiasCargando = false;
        }
    }

    function abrirDialogoAgregarMaterias(): void {
        const dialog = element('dialog');
        dialog.className = 'docente-materias-dialog';
        const titulo = element('h2', 'Agregar materias');
        titulo.id = 'docente-agregar-materias-titulo';
        dialog.setAttribute('aria-labelledby', titulo.id);

        const estado = element('p');
        estado.className = 'docente-materias-dialog-estado';
        estado.setAttribute('role', 'status');
        estado.setAttribute('aria-live', 'polite');
        const acciones = element('div');
        acciones.className = 'docente-materias-dialog-acciones';
        const confirmar = element('button', 'Agregar materias');
        confirmar.type = 'button';
        confirmar.className = 'primary';
        confirmar.disabled = true;
        const descartar = element('button', 'Descartar cambios');
        descartar.type = 'button';
        descartar.className = 'docente-materias-descartar';
        acciones.append(confirmar, descartar);
        const solicitar = element('button', 'Solicitar nueva materia');
        solicitar.type = 'button';
        const pregunta = element('div', '¿No encontraste la que buscas?');
        const enlaceSolicitud = element('div');
        enlaceSolicitud.className = 'docente-materias-dialog-solicitar';
        enlaceSolicitud.append(pregunta, solicitar);
        const pie = element('div');
        pie.className = 'docente-materias-dialog-pie';
        pie.append(enlaceSolicitud, acciones);

        let guardando = false;
        let selector: ReturnType<typeof crearSelectorMaterias> | undefined;
        selector = crearSelectorMaterias(async q => {
            const catalogo = await obtenerMateriasDisponiblesDocente(q);
            return {
                ...catalogo,
                maximo: Math.max(0, catalogo.maximo - materiasActuales.length),
            };
        }, 'Seleccioná las materias que querés agregar.', () => {
            if (selector) confirmar.disabled = guardando || !selector.elegidas().length;
        });
        confirmar.onclick = () => { void guardar(); };
        descartar.onclick = () => cerrar();
        solicitar.onclick = () => {
            const busquedaInicial = selector?.busquedaActual() ?? '';
            cerrar();
            abrirDialogoSolicitarMaterias(busquedaInicial);
        };
        dialog.addEventListener('cancel', event => {
            if (guardando) event.preventDefault();
        });
        dialog.addEventListener('close', () => dialog.remove());
        dialog.append(titulo, selector.elemento, estado, pie);
        document.body.append(dialog);
        dialog.showModal();
        selector.mostrar();

        function cerrar(): void {
            if (dialog.open) dialog.close();
            dialog.remove();
        }

        async function guardar(): Promise<void> {
            if (!selector || guardando) return;
            const seleccionadas = selector.elegidas();
            if (!seleccionadas.length) return;
            guardando = true;
            confirmar.disabled = true;
            descartar.disabled = true;
            solicitar.disabled = true;
            estado.textContent = 'Agregando materias…';
            try {
                await agregarMateriasDocente(seleccionadas);
                materiasActuales = [...materiasActuales, ...seleccionadas]
                    .sort((a, b) => a.localeCompare(b, 'es'));
                estadoMaterias = 'Materias agregadas.';
                renderizarMaterias();
                cerrar();
            } catch (error) {
                estado.textContent = error instanceof Error ? error.message : 'No se pudieron agregar las materias.';
            } finally {
                guardando = false;
                confirmar.disabled = !selector.elegidas().length;
                descartar.disabled = false;
                solicitar.disabled = false;
            }
        }
    }

    function abrirDialogoSolicitarMaterias(busquedaInicial: string): void {
        const dialog = element('dialog');
        dialog.className = 'docente-materias-dialog';
        const titulo = element('h2', 'Solicitar materias');
        titulo.id = 'docente-solicitar-materias-titulo';
        dialog.setAttribute('aria-labelledby', titulo.id);
        const descripcion = element('p', 'Podes crear una nueva solicitud de materia o adherirte a un pedido ya existente');
        descripcion.className = 'docente-materias-dialog-descripcion';

        const estado = element('p');
        estado.className = 'docente-materias-dialog-estado';
        estado.setAttribute('role', 'status');
        estado.setAttribute('aria-live', 'polite');
        const acciones = element('div');
        acciones.className = 'docente-materias-dialog-acciones';
        const confirmar = element('button', 'Solicitar materias');
        confirmar.type = 'button';
        confirmar.className = 'primary';
        confirmar.disabled = true;
        const descartar = element('button', 'Descartar cambios');
        descartar.type = 'button';
        descartar.className = 'docente-materias-descartar';
        acciones.append(confirmar, descartar);

        let guardando = false;
        let selector: ReturnType<typeof crearSelectorSolicitudes> | undefined;
        selector = crearSelectorSolicitudes(async q => {
            const resultado = await obtenerSolicitudesDisponiblesDocente(q);
            return resultado.solicitudes;
        }, busquedaInicial, () => {
            if (!selector) return;
            const seleccion = selector.elegidas();
            confirmar.disabled = guardando || (!seleccion.ids.length && !seleccion.nuevaMateria);
            estado.textContent = '';
        });
        confirmar.onclick = () => { void guardar(); };
        descartar.onclick = () => cerrar();
        dialog.addEventListener('cancel', event => {
            if (guardando) event.preventDefault();
        });
        dialog.addEventListener('close', () => {
            selector?.cancelar();
            dialog.remove();
        });
        dialog.append(titulo, descripcion, selector.elemento, estado, acciones);
        document.body.append(dialog);
        dialog.showModal();

        function cerrar(): void {
            if (dialog.open) dialog.close();
            dialog.remove();
        }

        async function guardar(): Promise<void> {
            if (!selector || guardando) return;
            const seleccion = selector.elegidas();
            if (!seleccion.ids.length && !seleccion.nuevaMateria) return;
            guardando = true;
            confirmar.disabled = true;
            descartar.disabled = true;
            selector.bloquear(true);
            estado.textContent = 'Enviando solicitudes…';
            try {
                const resultado = await solicitarMateriasDocente(seleccion.ids, seleccion.nuevaMateria);
                const solicitudesPorId = new Map(solicitudesActuales.map(solicitud => [solicitud.id, solicitud]));
                for (const solicitud of resultado.solicitudes) solicitudesPorId.set(solicitud.id, solicitud);
                solicitudesActuales = ordenarSolicitudes([...solicitudesPorId.values()]);
                estadoSolicitudes = 'Solicitudes enviadas.';
                renderizarMaterias();
                cerrar();
            } catch (error) {
                estado.textContent = error instanceof Error ? error.message : 'No se pudieron enviar las solicitudes.';
            } finally {
                guardando = false;
                if (selector) {
                    selector.bloquear(false);
                    const seleccion = selector.elegidas();
                    confirmar.disabled = !seleccion.ids.length && !seleccion.nuevaMateria;
                }
                descartar.disabled = false;
            }
        }
    }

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
        grillaHorarios = grilla;
        disponibilidadInicialEdicion = editandoHorarios ? grilla.valor() : undefined;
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
        estado.dataset['temporal'] = '';
        estado.setAttribute('aria-live', 'polite');
        confirmar.onclick = () => { void guardarHorarios(grilla, confirmar, descartar, estado); };
        descartar.onclick = descartarCambiosHorarios;

        const bloque = element('div');
        bloque.className = 'docente-horarios-bloque';
        bloque.append(contenido, acciones, estado);
        panelHorarios.replaceChildren(bloque);
        grilla.mostrar();
    }

    function descartarCambiosHorarios(): void {
        editandoHorarios = false;
        disponibilidadInicialEdicion = undefined;
        renderizarHorarios();
    }

    async function guardarHorarios(
        grilla: ReturnType<typeof crearGrilla>,
        confirmar: HTMLButtonElement,
        descartar: HTMLButtonElement,
        estado: HTMLElement,
    ): Promise<void> {
        if (horariosGuardando) return;
        const horariosGuardados = horariosActuales;
        if (!horariosGuardados) {
            estado.textContent = 'No se pudieron cargar los horarios.';
            return;
        }
        horariosGuardando = true;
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
        } finally {
            horariosGuardando = false;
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
        pestanaActual = name;
        for (const {id, button, panel} of configTabElements) {
            const active = id === name;
            button.setAttribute('aria-selected', String(active));
            panel.hidden = !active;
        }
        if (name === 'datos-personales') void cargarDatosPersonales();
        if (name === 'horarios' && !horariosCargados && !horariosCargando) void cargarHorarios();
        if (name === 'materias') void cargarMaterias();
    };
    async function seleccionarPestanaConfiguracion(name: ConfigTab): Promise<void> {
        if (name === pestanaActual) {
            navigation.activate('configuracion');
            return;
        }
        if (!await puedeAbandonarBorrador()) return;
        navigation.activate('configuracion');
        showConfigTab(name);
    }
    for (const {id, button} of configTabElements) button.onclick = () => {
        void seleccionarPestanaConfiguracion(id);
    };

    let seccionActual: DocenteSection | undefined;
    async function showSection(name: string): Promise<void> {
        if (name !== 'clases' && name !== 'configuracion') return;
        const section: DocenteSection = name;
        if (section !== seccionActual && !await puedeAbandonarBorrador()) return;
        if (section === seccionActual) {
            navigation.activate(section);
            if (section === 'clases') void cargarClases();
            return;
        }
        seccionActual = section;
        navigation.activate(section);
        content.replaceChildren(views[section]);
        if (section === 'clases') void cargarClases();
        if (section === 'configuracion') showConfigTab('datos-personales');
    }

    navigation.sections('Menú docente', sections, name => { void showSection(name); });
    void showSection('clases');
    return {
        async abrirSolicitudesAprobadas() {
            await showSection('configuracion');
            if (seccionActual === 'configuracion') await seleccionarPestanaConfiguracion('materias');
        },
        abrirClases: () => { void showSection('clases'); },
    };
}

/** Las notificaciones del docente: avisa que tiene solicitudes de materias aprobadas para confirmar.
    Tocarla lleva a Configuración, donde se confirman o rechazan. */
export function notificacionesDocente(campanita: Campanita, abrirSolicitudesAprobadas: () => Promise<void>) {
    let hayAprobadas = false;
    const fuente: FuenteNotificaciones = {
        async cargar() {
            const {solicitudes} = await obtenerSolicitudesPendientesDocente();
            hayAprobadas = solicitudes.some(solicitud => solicitud.aprobada);
        },
        hayNovedades: () => hayAprobadas,
        secciones() {
            if (!hayAprobadas) return [];
            const notificacion = element('div');
            notificacion.className = 'notification-item';
            notificacion.append(campanita.enlace('Tenés solicitudes de materias aprobadas', () => { void abrirSolicitudesAprobadas(); }));
            return [notificacion];
        },
    };
    return {
        fuente,
        /** Lo avisa Configuración cuando el docente confirma o rechaza solicitudes. */
        aprobacionesPendientes(hay: boolean): void {
            hayAprobadas = hay;
            campanita.refrescar();
        },
    };
}
