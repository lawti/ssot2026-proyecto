import {element} from './dom.js';
import type {createTableNavigation} from './table-navigation.js';
import type {DocenteDatosPersonalesResponse, DocenteSolicitudPendiente} from '../backend/browser-contract.js';
import {actualizarDisponibilidadDocente, agregarMateriasDocente, eliminarMateriasDocente, guardarDecisionesSolicitudesDocente, guardarDatosPersonalesDocente, obtenerDatosPersonalesDocente, obtenerHorariosDocente, obtenerMateriasDocente, obtenerMateriasDisponiblesDocente, obtenerSolicitudesDisponiblesDocente, obtenerSolicitudesPendientesDocente, retirarSolicitudesDocente, solicitarMateriasDocente} from './api.js';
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

export function createDocenteWorkspace(
    content: HTMLElement, navigation: DocenteNavigation, onAprobacionesPendientes: (hay: boolean) => void = () => {},
): () => Promise<void> {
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
    const panelDatosPersonales = configTabElements.find(({id}) => id === 'datos-personales')!.panel;
    const panelHorarios = configTabElements.find(({id}) => id === 'horarios')!.panel;
    const panelMaterias = configTabElements.find(({id}) => id === 'materias')!.panel;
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
            for (const materia of materiasActuales) {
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
            return;
        }
        seccionActual = section;
        navigation.activate(section);
        content.replaceChildren(views[section]);
        if (section === 'configuracion') showConfigTab('datos-personales');
    }

    navigation.sections('Menú docente', sections, name => { void showSection(name); });
    void showSection('clases');
    return async () => {
        await showSection('configuracion');
        if (seccionActual === 'configuracion') await seleccionarPestanaConfiguracion('materias');
    };
}

/** Las notificaciones del docente: avisa que tiene solicitudes de materias aprobadas para confirmar.
    "Ver" lo lleva a Configuración, donde se confirman o rechazan. */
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
            notificacion.append(element('span', 'Tenes solicitudes de materias aprobadas'));
            const ver = element('button', 'Ver');
            ver.type = 'button';
            ver.onclick = () => {
                campanita.cerrar();
                void abrirSolicitudesAprobadas();
            };
            notificacion.append(ver);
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
