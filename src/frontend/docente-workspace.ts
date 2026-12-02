import {element} from './dom.js';
import type {createTableNavigation} from './table-navigation.js';
import type {DocenteClase, DocenteClaseHorario, DocenteDatosPersonalesResponse} from '../backend/browser-contract.js';
import {actualizarDisponibilidadDocente, agregarMateriasDocente, cancelarClaseDocente, cancelarOcurrenciaDocente, decidirParticipanteDocente, eliminarMateriasDocente, guardarDatosPersonalesDocente, obtenerClasesDocente, obtenerDatosPersonalesDocente, obtenerHorariosDocente, obtenerMateriasDocente, obtenerMateriasDisponiblesDocente, obtenerSolicitudesClasesDocente, responderSolicitudClaseDocente} from './api.js';
import {crearGrilla} from './disponibilidad.js';
import {crearSelectorMaterias} from './selector-materias.js';
import {confirmAction} from './confirm.js';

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

export function createDocenteWorkspace(content: HTMLElement, navigation: DocenteNavigation): void {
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
    clases.append(listadoClases, solicitudesDeClases);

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
            : `${horario.repeticiones} repetición${horario.repeticiones === 1 ? '' : 'es'}`;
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

    function renderizarParticipantes(clase: DocenteClase, solicitud = false): HTMLElement {
        const lista = element('ul');
        lista.className = 'docente-clases-participantes-lista';
        for (const participante of clase.participantes) {
            const item = element('li');
            const nombre = element('span', nombreParticipante(participante));
            item.append(nombre);
            if (participante.estado === 'pendiente' && !solicitud) {
                const acciones = element('div');
                acciones.className = 'docente-clases-participante-acciones';
                const aceptar = element('button', '✓');
                aceptar.type = 'button';
                aceptar.className = 'primary';
                aceptar.setAttribute('aria-label', `Aceptar a ${nombreParticipante(participante)}`);
                const rechazar = element('button', '×');
                rechazar.type = 'button';
                rechazar.className = 'danger';
                rechazar.setAttribute('aria-label', `Rechazar a ${nombreParticipante(participante)}`);
                const estado = element('span');
                estado.className = 'docente-clases-participante-estado';
                estado.setAttribute('role', 'status');
                const decidir = async (decision: 'aceptado' | 'rechazado'): Promise<void> => {
                    if (decision === 'rechazado' && !await confirmAction({
                        title: 'Rechazar alumno',
                        message: `¿Querés rechazar a ${nombreParticipante(participante)}?`,
                        confirmText: 'Rechazar',
                        danger: true,
                    })) return;
                    for (const accion of acciones.querySelectorAll('button')) accion.disabled = true;
                    estado.textContent = 'Guardando…';
                    try {
                        await decidirParticipanteDocente(clase.id, participante.alumno, decision);
                        await cargarClases(true);
                    } catch (error) {
                        for (const accion of acciones.querySelectorAll('button')) accion.disabled = false;
                        estado.textContent = error instanceof Error ? error.message : 'No se pudo actualizar al participante.';
                    }
                };
                aceptar.onclick = () => { void decidir('aceptado'); };
                rechazar.onclick = () => { void decidir('rechazado'); };
                acciones.append(aceptar, rechazar, estado);
                item.append(acciones);
                item.classList.add('pendiente');
            }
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
        const fechaLabel = element('label', 'Fecha a cancelar');
        fechaLabel.className = 'field';
        const fechaInput = element('input');
        fechaInput.type = 'date';
        fechaInput.required = true;
        fechaInput.value = clase.horarios[0]?.fechaInicio ?? '';
        fechaLabel.append(fechaInput);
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
        formulario.append(horarioLabel, fechaLabel, motivoLabel, acciones);
        formulario.onsubmit = event => {
            event.preventDefault();
            if (!formulario.reportValidity()) return;
            const [fechaInicio, horaInicio] = horarioSelect.value.split('|');
            if (!fechaInicio || !horaInicio) return;
            guardar.disabled = true;
            cancelar.disabled = true;
            estado.textContent = 'Guardando cancelación…';
            void cancelarOcurrenciaDocente(clase.id, {
                fecha_inicio: fechaInicio,
                hora_inicio: horaInicio,
                fecha: fechaInput.value,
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

    function crearTablaClases(filasClases: DocenteClase[], esSolicitud: boolean): HTMLElement {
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
            fila.append(element('td', clase.materia));

            const participantes = element('td');
            participantes.append(renderizarParticipantes(clase, esSolicitud));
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
            } else {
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

    async function cargarClases(forzar = false): Promise<void> {
        if (clasesCargando || (clasesCargadas && !forzar)) return;
        clasesCargando = true;
        listadoClases.replaceChildren(element('p', 'Cargando clases…'));
        listadoSolicitudesClases.replaceChildren(element('p', 'Cargando solicitudes de clases…'));
        try {
            const [aceptadas, solicitudes] = await Promise.all([
                obtenerClasesDocente(),
                obtenerSolicitudesClasesDocente(),
            ]);
            clasesActuales = aceptadas;
            solicitudesClasesActuales = solicitudes;
            clasesCargadas = true;
            renderizarClases();
            renderizarSolicitudesClases();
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
        if (perfilGuardando || eliminacionMateriasEnCurso || horariosGuardando) return false;
        const perfilPendiente = perfilModificado();
        const materiasPendientes = materiasSeleccionadas.size > 0;
        const horariosPendientes = horariosModificados();
        if (!perfilPendiente && !materiasPendientes && !horariosPendientes) {
            descartarSeleccionMaterias();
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
            if (horariosPendientes) descartarCambiosHorarios();
        }
        return descartar;
    }

    let horariosCargados = false;
    let horariosCargando = false;
    let materiasCargadas = false;
    let materiasCargando = false;
    let materiasActuales: string[] = [];
    let seleccionandoMaterias = false;
    let materiasSeleccionadas = new Set<string>();
    let eliminacionMateriasEnCurso = false;
    let estadoMaterias = '';
    let botonConfirmarEliminacion: HTMLButtonElement | undefined;

    function renderizarMaterias(): void {
        const bloque = element('div');
        bloque.className = 'docente-materias-bloque';
        const acciones = element('div');
        acciones.className = 'docente-materias-acciones';
        const agregar = element('button', '+ Agregar materias');
        agregar.type = 'button';
        agregar.disabled = seleccionandoMaterias || eliminacionMateriasEnCurso;
        agregar.onclick = abrirDialogoAgregarMaterias;
        const eliminar = element('button', '- Eliminar materias');
        eliminar.type = 'button';
        eliminar.disabled = eliminacionMateriasEnCurso || seleccionandoMaterias || !materiasActuales.length;
        eliminar.setAttribute('aria-pressed', String(seleccionandoMaterias));
        eliminar.onclick = () => {
            seleccionandoMaterias = true;
            materiasSeleccionadas.clear();
            estadoMaterias = '';
            renderizarMaterias();
        };
        acciones.append(agregar, eliminar);

        const elementos: HTMLElement[] = [acciones];
        if (materiasActuales.length) {
            const lista = element('ul');
            lista.className = 'docente-materias-lista';
            lista.setAttribute('aria-label', 'Materias que ofrecés');
            for (const materia of materiasActuales) {
                const item = element('li');
                if (seleccionandoMaterias) {
                    const opcion = element('label');
                    const checkbox = element('input');
                    checkbox.type = 'checkbox';
                    checkbox.checked = materiasSeleccionadas.has(materia);
                    checkbox.disabled = eliminacionMateriasEnCurso;
                    checkbox.addEventListener('change', () => {
                        if (checkbox.checked) materiasSeleccionadas.add(materia);
                        else materiasSeleccionadas.delete(materia);
                        if (botonConfirmarEliminacion) {
                            botonConfirmarEliminacion.disabled = !materiasSeleccionadas.size || eliminacionMateriasEnCurso;
                        }
                    });
                    opcion.append(checkbox, element('span', materia));
                    item.append(opcion);
                } else {
                    item.append(element('span', materia));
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
            estado.setAttribute('aria-live', 'polite');
            elementos.push(estado);
        }
        bloque.replaceChildren(...elementos);
        panelMaterias.replaceChildren(bloque);
    }

    function descartarSeleccionMaterias(): void {
        if (!seleccionandoMaterias && !materiasSeleccionadas.size) return;
        seleccionandoMaterias = false;
        materiasSeleccionadas.clear();
        estadoMaterias = '';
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

    async function cargarMaterias(): Promise<void> {
        if (materiasCargadas || materiasCargando) return;
        materiasCargando = true;
        panelMaterias.replaceChildren(element('p', 'Cargando materias…'));
        try {
            const {materias} = await obtenerMateriasDocente();
            materiasActuales = materias;
            renderizarMaterias();
            materiasCargadas = true;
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
        dialog.addEventListener('cancel', event => {
            if (guardando) event.preventDefault();
        });
        dialog.addEventListener('close', () => dialog.remove());
        dialog.append(titulo, selector.elemento, estado, acciones);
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
        if (name !== pestanaActual && !await puedeAbandonarBorrador()) return;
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

    navigation.sections(sections, name => { void showSection(name); });
    void showSection('clases');
}
