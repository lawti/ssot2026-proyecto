import type {DocenteBusqueda, DocenteBusquedaHorario, ReservaClaseRequest} from '../backend/browser-contract.js';
import type {Modalidad, PeriodicidadClase} from '../backend/browser-contract.js';
import {modalidadesParaAlumno, todasLasModalidades} from './modalidades.js';
import {buscarDocentes, buscarDocentesPorHorario, listarAmistadesDisponibles, obtenerDatosReservaDocente, obtenerDuracionClaseConfig, registroMaterias, reservarClase} from './api.js';
import {element, mostrarEstado} from './dom.js';
import {crearTarjetaPersona, lineaTarjeta} from './tarjeta-persona.js';
import {elementoMateria, nombreMateria, ordenarMaterias} from './materia-libre.js';
import {crearGrilla, diasPorSemana, formatoHora, largoDisponibilidad, minutosPorSlot, slotsPorDia, type Grilla} from './disponibilidad.js';
import {crearSelectorMaterias} from './selector-materias.js';
import {crearBuscadorPorNombre, nombreVisible} from './buscador-nombre.js';
import {crearBotonVolver, crearCampoSelect, crearCamposPeriodicidad, crearEncabezadoPaso, crearIndicadorPasos, etiquetaFrecuencia, formatoDuracion, llenarDuraciones, type CamposPeriodicidad} from './campos-clase.js';

/* duracionPedidaMinutos: la que eligió el alumno en la búsqueda, cuando el docente no llega a darla
   y la reserva se ofrece con la que sí tiene (duracionMinutos). */
type ContextoReserva = {fechaInicio: string; duracionMinutos: number; periodicidad: PeriodicidadClase;
    duracionPedidaMinutos?: number};
const maximoInvitadosEnPantalla = 100;
// cuánto queda a la vista la confirmación de una solicitud enviada (se puede cerrar antes)
const segundosConfirmacion = 3;
const sumarDiasIso = (fechaIso: string, dias: number): string => {
    const fecha = new Date(`${fechaIso}T00:00:00.000Z`);
    fecha.setUTCDate(fecha.getUTCDate() + dias);
    return fecha.toISOString().slice(0, 10);
};
const diasSemana = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
const fechaPrimeraOcurrencia = (fechaInicio: string, dia: number): string => {
    const fecha = new Date(`${fechaInicio}T00:00:00.000Z`);
    const diaInicio = (fecha.getUTCDay() + 6) % 7;
    return sumarDiasIso(fechaInicio, (dia - diaInicio + 7) % 7);
};

/** alReservar: qué hacer después de pedir una clase (con la fecha de inicio); si no se pasa, se vuelve
    al perfil del docente. */
export function crearBuscadorDocentes(container: HTMLElement, {alReservar}: {alReservar?: (fechaInicio: string) => void} = {}): void {
    const heading = element('h1', 'Buscar docentes');
    const buscador = crearBuscadorPorNombre({
        id: 'docente',
        etiqueta: 'Nombre o usuario del docente',
        buscar: async (q, limite) => (await buscarDocentes(q, limite)).docentes,
        nombreVisible,
        tarjeta: docente => ({
            detalle: detalleDocente(docente),
            abrir: () => mostrarDetalleDocente(docente),
            etiquetaAbrir: 'Ver perfil',
        }),
        mensajes: {
            vacio: 'Escribí el nombre de un docente para buscar.',
            buscando: 'Buscando docentes…',
            sinResultados: 'No hay docentes que coincidan con tu búsqueda.',
            elegido: 'Docente seleccionado.',
            encontrados: cantidad => `Se encontraron ${cantidad} docentes.`,
        },
    });
    buscador.input.placeholder = 'Ingresá el nombre del docente para buscarlo';
    const formularioNombre = buscador.elementos[0];
    const estadoBusquedaNombre = buscador.elementos[1];
    const tituloResultadosNombre = buscador.elementos[2];
    const listaResultadosNombre = buscador.elementos[3];
    const botonBuscarNombre = formularioNombre?.querySelector<HTMLButtonElement>('button[type="submit"]');
    if (!formularioNombre || !estadoBusquedaNombre || !tituloResultadosNombre ||
        !listaResultadosNombre || !botonBuscarNombre) {
        throw new Error('No se pudo preparar el buscador por nombre.');
    }
    formularioNombre.classList.add('busqueda-docentes-buscador');
    botonBuscarNombre.setAttribute('aria-label', 'Buscar docente por nombre');
    tituloResultadosNombre.textContent = 'Resultados por nombre';
    const pantallaResultadosNombre = element('section');
    pantallaResultadosNombre.className = 'busqueda-docentes-resultados-pantalla';
    pantallaResultadosNombre.hidden = true;
    const volverResultadosNombre = crearBotonVolver('Volver a la búsqueda');
    pantallaResultadosNombre.append(
        volverResultadosNombre, tituloResultadosNombre, estadoBusquedaNombre, listaResultadosNombre,
    );
    const horarioSection = element('section');
    const horarioTitle = element('h2', 'Buscar por horario');
    const horarioForm = element('form');
    horarioForm.className = 'busqueda-docentes-formulario';
    const fechaInicioField = element('div');
    fechaInicioField.className = 'field';
    const fechaInicioLabel = element('span', 'Fecha de inicio');
    fechaInicioLabel.id = 'docente-date-start-label';
    fechaInicioLabel.className = 'field-label';
    const fechaInicio = element('input');
    fechaInicio.type = 'hidden';
    fechaInicio.id = 'docente-date-start';
    fechaInicio.name = 'fechaInicio';
    fechaInicio.disabled = true;
    const elegirFecha = element('button', 'Elegir fecha');
    elegirFecha.type = 'button';
    elegirFecha.disabled = true;
    elegirFecha.setAttribute('aria-haspopup', 'dialog');
    elegirFecha.setAttribute('aria-label', 'Elegir fecha de inicio');
    const calendarioDialog = element('dialog');
    calendarioDialog.className = 'fecha-calendario-dialog';
    const encabezadoCalendario = element('div');
    encabezadoCalendario.className = 'fecha-calendario-encabezado';
    const mesAnterior = element('button', '‹');
    mesAnterior.type = 'button';
    mesAnterior.setAttribute('aria-label', 'Mes anterior');
    const tituloMes = element('h2');
    tituloMes.id = 'docente-calendar-month';
    const mesSiguiente = element('button', '›');
    mesSiguiente.type = 'button';
    mesSiguiente.setAttribute('aria-label', 'Mes siguiente');
    encabezadoCalendario.append(mesAnterior, tituloMes, mesSiguiente);
    const tablaCalendario = element('table');
    tablaCalendario.className = 'fecha-calendario-grilla';
    tablaCalendario.setAttribute('role', 'grid');
    const filaDiasCalendario = tablaCalendario.createTHead().insertRow();
    for (const dia of ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom']) {
        filaDiasCalendario.append(element('th', dia));
    }
    const cuerpoCalendario = tablaCalendario.createTBody();
    const cerrarCalendario = element('button', 'Cerrar');
    cerrarCalendario.type = 'button';
    cerrarCalendario.className = 'fecha-calendario-cerrar';
    calendarioDialog.setAttribute('aria-labelledby', tituloMes.id);
    calendarioDialog.append(encabezadoCalendario, tablaCalendario, cerrarCalendario);
    fechaInicioField.append(fechaInicioLabel, elegirFecha, fechaInicio, calendarioDialog);
    let fechaInicioMinima = '';
    let fechaInicioMaxima = '';
    let mesCalendario = '';
    const {campo: duracionField, select: duracion} = crearCampoSelect('docente-duration', 'Duración de clase');
    duracion.disabled = true;
    const periodicidadHorario = crearCamposPeriodicidad({
        frecuencia: 'docente-interval-weeks', repeticiones: 'docente-repetitions', sinFin: 'docente-no-end',
    });
    const {frecuencia: frecuenciaSemanas, repeticiones, sinFin} = periodicidadHorario;
    for (const control of [frecuenciaSemanas, repeticiones, sinFin]) control.disabled = true;
    const grillaContainer = element('div');
    let grilla: Grilla | undefined;
    const horarioActions = element('div');
    horarioActions.className = 'actions';
    const buscarHorario = element('button', 'Buscar docentes compatibles');
    buscarHorario.type = 'submit';
    buscarHorario.className = 'primary';
    buscarHorario.disabled = true;
    horarioActions.append(buscarHorario);
    const horarioStatus = element('p');
    horarioStatus.setAttribute('role', 'status');
    horarioStatus.setAttribute('aria-live', 'polite');
    horarioStatus.textContent = 'Cargando opciones de duración…';
    const resultadosStatus = element('p');
    resultadosStatus.setAttribute('role', 'status');
    resultadosStatus.setAttribute('aria-live', 'polite');
    const horarioResultsTitle = element('h3', 'Docentes compatibles');
    horarioResultsTitle.tabIndex = -1;
    const horarioResults = element('ul');
    let generacionBusquedaHorario = 0;
    let vistaBusqueda: HTMLElement[] = [];
    let vistaBusquedaActiva: HTMLElement = heading;
    const selectorMaterias = crearSelectorMaterias(
        registroMaterias,
        'Elegí una o más materias. Se incluirán docentes que puedan dar cualquiera de ellas; si no elegís ninguna, no se filtra por materia.',
        () => {
            generacionBusquedaHorario++;
            horarioResults.replaceChildren();
            horarioStatus.textContent = '';
            mostrarEstado(resultadosStatus, '');
        },
    );
    // los títulos de los pasos también llevan a ellos, con las mismas validaciones que Continuar (#62)
    const indicadorPasos = crearIndicadorPasos(['Materia', 'Horarios', 'Inicio', 'Repetición'], 'Pasos de búsqueda por horario',
        paso => irAPasoBusqueda(paso));
    const encabezadoMateria = crearEncabezadoPaso('1. Elegí la materia y la modalidad');
    /* la modalidad: ninguna marcada es "cualquiera"; varias, cualquiera de ellas (system.ts, modalidad) */
    const filtroModalidades = element('fieldset');
    filtroModalidades.className = 'filtro-modalidades';
    filtroModalidades.append(element('legend', 'Cómo querés la clase'));
    const ayudaModalidades = element('p', 'Si no marcás ninguna, se muestran docentes de cualquier modalidad.');
    ayudaModalidades.className = 'muted';
    filtroModalidades.append(ayudaModalidades);
    const casillasModalidad = todasLasModalidades.map(modalidad => {
        const casilla = element('input');
        casilla.type = 'checkbox';
        casilla.id = `busqueda-modalidad-${modalidad}`;
        casilla.value = modalidad;
        const label = element('label');
        label.htmlFor = casilla.id;
        label.append(casilla, document.createTextNode(` ${modalidadesParaAlumno[modalidad]}`));
        filtroModalidades.append(label);
        return {modalidad, casilla};
    });
    const modalidadesElegidas = (): Modalidad[] =>
        casillasModalidad.flatMap(({modalidad, casilla}) => casilla.checked ? [modalidad] : []);
    // como con las materias: cambiar el filtro invalida los resultados
    filtroModalidades.addEventListener('change', () => {
        generacionBusquedaHorario++;
        horarioResults.replaceChildren();
        horarioStatus.textContent = '';
        mostrarEstado(resultadosStatus, '');
    });
    const encabezadoHorarios = crearEncabezadoPaso('2. Elegí los días y horarios');
    const encabezadoInicio = crearEncabezadoPaso('3. Elegí el día de inicio');
    const encabezadoRepeticion = crearEncabezadoPaso('4. Elegí la repetición');
    const encabezadosPasos = [encabezadoMateria, encabezadoHorarios, encabezadoInicio, encabezadoRepeticion];
    const pasoMateria = element('section');
    pasoMateria.className = 'busqueda-docentes-paso';
    pasoMateria.append(encabezadoMateria, selectorMaterias.elemento, filtroModalidades);
    const accionesMateria = element('div');
    accionesMateria.className = 'actions busqueda-docentes-paso-acciones';
    const continuarMateria = element('button', 'Continuar');
    continuarMateria.type = 'button';
    continuarMateria.className = 'primary';
    accionesMateria.append(continuarMateria);
    pasoMateria.append(accionesMateria);

    const pasoHorarios = element('section');
    pasoHorarios.className = 'busqueda-docentes-paso';
    pasoHorarios.append(encabezadoHorarios, duracionField, grillaContainer);
    const accionesHorarios = element('div');
    accionesHorarios.className = 'actions busqueda-docentes-paso-acciones';
    const volverMateria = crearBotonVolver('Volver a elegir materia');
    const continuarInicio = element('button', 'Continuar');
    continuarInicio.type = 'button';
    continuarInicio.className = 'primary';
    continuarInicio.disabled = true;
    accionesHorarios.append(volverMateria, continuarInicio);
    pasoHorarios.append(accionesHorarios);

    const pasoInicio = element('section');
    pasoInicio.className = 'busqueda-docentes-paso';
    pasoInicio.append(encabezadoInicio, fechaInicioField);
    const accionesInicio = element('div');
    accionesInicio.className = 'actions busqueda-docentes-paso-acciones';
    const volverHorarios = crearBotonVolver('Volver a elegir días y horarios');
    const continuarRepeticion = element('button', 'Continuar');
    continuarRepeticion.type = 'button';
    continuarRepeticion.className = 'primary';
    accionesInicio.append(volverHorarios, continuarRepeticion);
    pasoInicio.append(accionesInicio);

    const pasoRepeticion = element('section');
    pasoRepeticion.className = 'busqueda-docentes-paso';
    pasoRepeticion.append(encabezadoRepeticion);
    const camposRepeticion = element('div');
    camposRepeticion.className = 'busqueda-docentes-repeticion';
    camposRepeticion.append(...periodicidadHorario.campos);
    pasoRepeticion.append(camposRepeticion);
    const volverInicio = crearBotonVolver('Volver a elegir el día de inicio');
    horarioActions.prepend(volverInicio);
    horarioActions.classList.add('busqueda-docentes-paso-acciones');
    pasoRepeticion.append(horarioActions);

    const pasosBusqueda = [pasoMateria, pasoHorarios, pasoInicio, pasoRepeticion];
    horarioForm.append(indicadorPasos.elemento, ...pasosBusqueda);
    const pantallaResultados = element('section');
    pantallaResultados.className = 'busqueda-docentes-resultados-pantalla';
    pantallaResultados.hidden = true;
    const volverFiltros = crearBotonVolver('Volver a los filtros de búsqueda');
    pantallaResultados.append(volverFiltros, horarioResultsTitle, resultadosStatus, horarioResults);
    horarioSection.append(horarioTitle, horarioForm, horarioStatus);
    horarioSection.className = 'busqueda-docentes-panel busqueda-docentes-horarios';
    horarioResults.className = 'tarjetas-personas';
    let pasoBusquedaActual = 1;
    const mostrarPasoBusqueda = (paso: number): void => {
        pasoBusquedaActual = paso;
        pasosBusqueda.forEach((elemento, indice) => { elemento.hidden = indice !== paso - 1; });
        indicadorPasos.marcar(paso);
        horarioStatus.textContent = '';
        if (horarioForm.isConnected) encabezadosPasos[paso - 1]?.focus();
        if (paso === 2 && !horarioSection.hidden) grilla?.mostrar();
    };
    const hayHorarios = (): boolean => !!grilla && !grilla.vacia();
    const fechaValida = (): boolean =>
        !!fechaInicio.value && fechaInicio.value >= fechaInicioMinima && fechaInicio.value <= fechaInicioMaxima;
    // hasta qué paso se puede llegar: las materias son opcionales; después, horarios y una fecha válida
    const pasoAlcanzable = (): number => !hayHorarios() ? 2 : !fechaValida() ? 3 : 4;
    const actualizarPasosHabilitados = (): void => indicadorPasos.habilitar(pasoAlcanzable());
    function irAPasoBusqueda(paso: number): void {
        if (paso >= 3 && !hayHorarios()) {
            mostrarPasoBusqueda(2);
            horarioStatus.textContent = 'Marcá al menos un horario para continuar.';
            grillaContainer.querySelector<HTMLInputElement>('input')?.focus();
            return;
        }
        if (paso >= 4 && !fechaValida()) {
            mostrarPasoBusqueda(3);
            horarioStatus.textContent = 'Elegí una fecha de inicio válida dentro del calendario disponible.';
            elegirFecha.focus();
            return;
        }
        mostrarPasoBusqueda(paso);
    }
    // la grilla cambia con el mouse, el dedo o el teclado: después de cada uno se recalcula
    for (const evento of ['pointerup', 'keyup', 'click']) grillaContainer.addEventListener(evento, actualizarPasosHabilitados);
    mostrarPasoBusqueda(1);
    actualizarPasosHabilitados();
    continuarMateria.addEventListener('click', () => irAPasoBusqueda(2));
    volverMateria.addEventListener('click', () => mostrarPasoBusqueda(1));
    continuarInicio.addEventListener('click', () => irAPasoBusqueda(3));
    volverHorarios.addEventListener('click', () => mostrarPasoBusqueda(2));
    continuarRepeticion.addEventListener('click', () => irAPasoBusqueda(4));
    volverInicio.addEventListener('click', () => mostrarPasoBusqueda(3));
    function mostrarDetalleDocente(
        docente: DocenteBusqueda,
        disponibilidadCoincidente?: string,
        disponibilidadPendiente?: string,
        contextoReserva?: ContextoReserva,
    ): void {
        const detalle = element('section');
        detalle.className = 'docente-detalle';
        const volver = crearBotonVolver('Volver a resultados', 'docente-detalle-volver');
        volver.onclick = () => mostrarVistaBusqueda(vistaBusquedaActiva);
        const encabezadoPerfil = element('header');
        encabezadoPerfil.className = 'docente-detalle-perfil';
        const identidad = element('div');
        identidad.append(element('h1', `${docente.nombre} ${docente.apellido}`), element('p', `@${docente.usuario}`));
        // lo primero que se ve: reservar, al lado del nombre y con el color de la acción principal (#59)
        const solicitar = element('button', 'Reservar clase');
        solicitar.type = 'button';
        solicitar.className = 'primary docente-detalle-reservar';
        if (contextoReserva === undefined) solicitar.title = 'Elegí la fecha y el horario de este docente para reservar.';
        encabezadoPerfil.append(identidad, solicitar);
        const estadoReserva = element('p');
        estadoReserva.setAttribute('role', 'status');
        estadoReserva.setAttribute('aria-live', 'polite');
        estadoReserva.className = 'docente-detalle-estado-reserva';
        detalle.append(volver, encabezadoPerfil, estadoReserva);

        const descripcion = element('section');
        descripcion.append(element('h2', 'Descripción'));
        descripcion.append(element('p', docente.descripcion || 'Este docente todavía no agregó una descripción.'));
        // dónde da clases, sin la dirección exacta: esa la ve el alumno cuando el docente acepta
        if (docente.zona?.trim()) descripcion.append(element('p', `Zona: ${docente.zona.trim()}`));
        detalle.append(descripcion);

        const seccionMaterias = element('section');
        seccionMaterias.className = 'docente-detalle-materias';
        seccionMaterias.append(element('h2', 'Materias que puede dar'));
        const listaMaterias = element('ul');
        listaMaterias.replaceChildren(...ordenarMaterias(docente.materias).map(materia => elementoMateria('li', materia)));
        if (!docente.materias.length) listaMaterias.append(element('li', 'No tiene materias registradas.'));
        seccionMaterias.append(listaMaterias);
        detalle.append(seccionMaterias);

        let grilla: Grilla | undefined;
        if (disponibilidadCoincidente !== undefined) {
            detalle.append(element('h2', 'Coincidencia de horarios'));
            grilla = crearGrilla(disponibilidadCoincidente, disponibilidadPendiente === undefined
                ? {soloLectura: true}
                : {soloLectura: true, disponibilidadPendiente});
            detalle.append(grilla.elemento);
        } else {
            // desde la búsqueda por nombre: en qué horarios suele dar clases (#58)
            const seccionDisponibilidad = element('section');
            seccionDisponibilidad.className = 'docente-detalle-disponibilidad';
            const estadoDisponibilidad = element('p', 'Cargando su disponibilidad…');
            estadoDisponibilidad.className = 'muted';
            seccionDisponibilidad.append(element('h2', 'Disponibilidad semanal'), estadoDisponibilidad);
            detalle.append(seccionDisponibilidad);
            void obtenerDatosReservaDocente(docente.usuario).then(({disponibilidad}) => {
                if (!seccionDisponibilidad.isConnected) return;
                if (!disponibilidad || !disponibilidad.includes('1')) {
                    estadoDisponibilidad.textContent = 'Este docente todavía no cargó sus horarios.';
                    return;
                }
                const grillaDisponibilidad = crearGrilla(disponibilidad, {soloLectura: true,
                    mensajeAyuda: 'En verde, los horarios en los que da clases. Al reservar elegís uno que esté libre en tus fechas.'});
                estadoDisponibilidad.replaceWith(grillaDisponibilidad.elemento);
                grillaDisponibilidad.mostrar();
            }).catch((error: unknown) => {
                estadoDisponibilidad.textContent = error instanceof Error ? error.message : 'No se pudo cargar su disponibilidad.';
            });
        }


        container.replaceChildren(detalle);
        grilla?.mostrar();

        solicitar.addEventListener('click', () => { void abrirOpcionesReserva(); });

        let panelReserva: HTMLElement | undefined;
        async function abrirOpcionesReserva(): Promise<void> {
            if (panelReserva?.isConnected) {
                panelReserva.scrollIntoView({block: 'nearest'});
                return;
            }
            solicitar.disabled = true;
            estadoReserva.textContent = 'Cargando opciones de reserva…';
            const vistaAnterior = [...container.childNodes];
            const panel = element('section');
            panel.className = 'reserva-clase reserva-clase-pantalla';
            const volverReserva = crearBotonVolver('Volver al docente', 'reserva-volver-sticky');
            volverReserva.onclick = () => {
                panelReserva = undefined;
                container.replaceChildren(...vistaAnterior);
            };
            panelReserva = panel;
            container.replaceChildren(panel);
            panel.append(volverReserva, element('h1', `Reservar con ${docente.nombre} ${docente.apellido}`));
            const estadoReservaPantalla = element('p');
            estadoReservaPantalla.className = 'reserva-pantalla-estado';
            estadoReservaPantalla.setAttribute('role', 'status');
            estadoReservaPantalla.setAttribute('aria-live', 'polite');
            panel.append(estadoReservaPantalla);
            const mostrarEstadoReserva = (texto: string): void => {
                estadoReservaPantalla.textContent = texto;
                estadoReserva.textContent = texto;
            };
            let contextoSeleccionado = contextoReserva;
            const resumen = element('div');
            resumen.className = 'reserva-resumen';
            resumen.hidden = true;
            const actualizarResumen = (contexto: ContextoReserva): void => {
                resumen.hidden = false;
                const advertencia = contexto.duracionPedidaMinutos === undefined ? [] : [lineaTarjeta(
                    `Buscaste ${formatoDuracion(contexto.duracionPedidaMinutos)}, pero en esos horarios este docente puede ` +
                    `hasta ${formatoDuracion(contexto.duracionMinutos)}: la clase se reserva de ` +
                    `${formatoDuracion(contexto.duracionMinutos)}.`, 'duracion-disponibilidad menor')];
                resumen.replaceChildren(
                    ...advertencia,
                    element('p', `${formatoDuracion(contexto.duracionMinutos)} por encuentro`),
                    element('p', `Frecuencia: ${etiquetaFrecuencia(contexto.periodicidad.intervaloSemanas)}`),
                    element('p', contexto.periodicidad.repeticiones === null
                        ? 'Sin fecha de fin'
                        : `${contexto.periodicidad.repeticiones} encuentros`),
                );
            };
            if (contextoSeleccionado) actualizarResumen(contextoSeleccionado);
            panel.append(resumen);

            try {
                // ofrecidas: cómo da clases, ya sin "en su lugar" si no tiene dirección (modalidades.ts)
                const {disponibilidad, modalidades: ofrecidas, zona} = await obtenerDatosReservaDocente(docente.usuario);
                const enSuLugar = ofrecidas.includes('en_su_lugar');
                const aDomicilio = ofrecidas.includes('a_domicilio');
                if (!panel.isConnected) return;
                const formulario = element('form');
                formulario.addEventListener('submit', event => event.preventDefault());
                const pasosReserva = crearIndicadorPasos(['Materia', 'Horarios', 'Inicio', 'Repetición'], 'Pasos de reserva');
                const pasoMateria = element('section');
                pasoMateria.className = 'busqueda-docentes-paso';
                pasoMateria.append(crearEncabezadoPaso('1. Elegí la materia'));
                const materiaField = element('div');
                materiaField.className = 'field';
                const materiaLabel = element('label', 'Materia de la clase');
                const materiaSelect = element('select');
                materiaSelect.required = true;
                const materiaVacia = element('option', 'Elegí una materia');
                materiaVacia.value = '';
                materiaVacia.disabled = true;
                materiaVacia.selected = true;
                materiaSelect.append(materiaVacia, ...ordenarMaterias(docente.materias).map(materia => {
                    const opcion = element('option', nombreMateria(materia));
                    opcion.value = materia;
                    return opcion;
                }));
                if (docente.materias.length === 1) materiaSelect.value = docente.materias[0]!;
                materiaLabel.htmlFor = 'reserva-materia';
                materiaSelect.id = 'reserva-materia';
                materiaField.append(materiaLabel, materiaSelect);
                pasoMateria.append(materiaField);
                const continuarMateria = element('button', 'Continuar');
                continuarMateria.type = 'button';
                continuarMateria.className = 'primary';
                const accionesMateria = element('div');
                accionesMateria.className = 'actions busqueda-docentes-paso-acciones';
                accionesMateria.append(continuarMateria);
                pasoMateria.append(accionesMateria);
                if (!docente.materias.length) {
                    continuarMateria.disabled = true;
                    pasoMateria.append(element('p', 'Este docente todavía no tiene materias para reservar.'));
                }

                const modalidadField = element('div');
                modalidadField.className = 'field';
                const modalidadLabel = element('label', 'Modalidad');
                const modalidadSelect = element('select');
                modalidadSelect.id = 'reserva-modalidad';
                modalidadSelect.required = true;
                const modalidadVacia = element('option', 'Elegí una modalidad');
                modalidadVacia.value = '';
                modalidadVacia.disabled = true;
                modalidadVacia.selected = true;
                const presencialOption = element('option', 'Presencial');
                presencialOption.value = 'presencial';
                const virtualOption = element('option', 'Virtual');
                virtualOption.value = 'virtual';
                modalidadSelect.append(modalidadVacia,
                    ...(enSuLugar || aDomicilio ? [presencialOption] : []),
                    ...(ofrecidas.includes('virtual') ? [virtualOption] : []));
                // si da clases de una sola forma, ya queda elegida
                if (modalidadSelect.options.length === 2) modalidadSelect.selectedIndex = 1;
                modalidadLabel.htmlFor = modalidadSelect.id;
                modalidadField.append(modalidadLabel, modalidadSelect);

                const ubicacionField = element('div');
                ubicacionField.className = 'field';
                const renderizarUbicacion = (): void => {
                    ubicacionField.replaceChildren();
                    if (modalidadSelect.value === 'virtual') {
                        ubicacionField.append(element('p', 'El docente te facilitará la URL cuando acepte la clase.'));
                        return;
                    }
                    if (modalidadSelect.value !== 'presencial') return;
                    if (enSuLugar) {
                        const lugarLabel = element('label', 'Dónde será la clase');
                        const lugarSelect = element('select');
                        lugarSelect.required = true;
                        const lugarVacio = element('option', 'Elegí una ubicación');
                        lugarVacio.value = '';
                        lugarVacio.disabled = true;
                        lugarVacio.selected = true;
                        // la dirección la ve cuando el docente acepta la clase
                        // la zona sí se ve antes de reservar; la dirección exacta, cuando acepta
                        const lugarDelDocente = element('option', `En la dirección del docente${zona ? `, en ${zona}` : ''} ` +
                            '(la dirección exacta la vas a ver cuando acepte la clase)');
                        lugarDelDocente.value = 'docente';
                        const otroLugar = element('option', 'En otra dirección');
                        otroLugar.value = 'alumno';
                        // a domicilio solo si lo ofrece; si no, la única opción ya queda elegida
                        lugarSelect.append(lugarVacio, lugarDelDocente, ...(aDomicilio ? [otroLugar] : []));
                        if (!aDomicilio) lugarDelDocente.selected = true;
                        lugarLabel.htmlFor = 'reserva-lugar';
                        lugarSelect.id = 'reserva-lugar';
                        const otraDireccionField = element('div');
                        const otraDireccionLabel = element('label', 'Dirección de la clase');
                        const otraDireccion = element('input');
                        otraDireccion.type = 'text';
                        otraDireccion.maxLength = 500;
                        otraDireccion.hidden = true;
                        otraDireccionLabel.htmlFor = 'reserva-otra-direccion';
                        otraDireccion.id = 'reserva-otra-direccion';
                        otraDireccionField.append(otraDireccionLabel, otraDireccion);
                        // el campo entero (con su etiqueta) aparece solo al elegir otra dirección
                        otraDireccionField.hidden = true;
                        lugarSelect.addEventListener('change', () => {
                            otraDireccion.hidden = otraDireccionField.hidden = lugarSelect.value !== 'alumno';
                            otraDireccion.required = lugarSelect.value === 'alumno';
                        });
                        ubicacionField.append(lugarLabel, lugarSelect, otraDireccionField);
                    } else {
                        const lugarLabel = element('label', 'Dirección donde será la clase');
                        const lugarInput = element('input');
                        lugarInput.type = 'text';
                        lugarInput.maxLength = 500;
                        lugarInput.required = true;
                        lugarLabel.htmlFor = 'reserva-lugar';
                        lugarInput.id = 'reserva-lugar';
                        ubicacionField.append(lugarLabel, lugarInput);
                    }
                };
                modalidadSelect.addEventListener('change', renderizarUbicacion);
                renderizarUbicacion();
                formulario.append(modalidadField, ubicacionField);
                const pasoModalidad = element('section');
                pasoModalidad.className = 'busqueda-docentes-paso';
                pasoModalidad.hidden = true;
                pasoModalidad.append(crearEncabezadoPaso('6. Elegí modalidad y ubicación'));
                formulario.classList.add('busqueda-docentes-formulario');
                pasoModalidad.append(formulario);
                const continuarModalidad = element('button', 'Continuar a invitados');
                continuarModalidad.type = 'button';
                continuarModalidad.className = 'primary';
                const accionesModalidad = element('div');
                accionesModalidad.className = 'actions busqueda-docentes-paso-acciones';
                const volverModalidad = crearBotonVolver('Volver a los horarios');
                accionesModalidad.append(volverModalidad, continuarModalidad);
                pasoModalidad.append(accionesModalidad);

                const pasoHorarios = element('section');
                pasoHorarios.className = 'busqueda-docentes-paso';
                pasoHorarios.hidden = true;
                pasoHorarios.append(crearEncabezadoPaso('2. Elegí la duración de la clase'));
                const accionesHorarios = element('div');
                accionesHorarios.className = 'actions busqueda-docentes-paso-acciones';
                const volverMateria = crearBotonVolver('Volver a elegir materia');
                const continuarHorarios = element('button', 'Continuar');
                continuarHorarios.type = 'button';
                continuarHorarios.className = 'primary';
                accionesHorarios.append(volverMateria, continuarHorarios);
                pasoHorarios.append(accionesHorarios);

                const pasoInicio = element('section');
                pasoInicio.className = 'busqueda-docentes-paso';
                pasoInicio.hidden = true;
                pasoInicio.append(crearEncabezadoPaso('3. Elegí el día de inicio'));
                const accionesInicio = element('div');
                accionesInicio.className = 'actions busqueda-docentes-paso-acciones';
                const volverHorarios = crearBotonVolver('Volver a elegir días y horarios');
                const continuarInicio = element('button', 'Continuar');
                continuarInicio.type = 'button';
                continuarInicio.className = 'primary';
                accionesInicio.append(volverHorarios, continuarInicio);
                pasoInicio.append(accionesInicio);

                const pasoRepeticion = element('section');
                pasoRepeticion.className = 'busqueda-docentes-paso';
                pasoRepeticion.hidden = true;
                pasoRepeticion.append(crearEncabezadoPaso('4. Elegí la repetición'));
                const camposRepeticion = element('div');
                camposRepeticion.className = 'busqueda-docentes-repeticion';
                pasoRepeticion.append(camposRepeticion);
                const accionesRepeticion = element('div');
                accionesRepeticion.className = 'actions busqueda-docentes-paso-acciones';
                const volverInicio = crearBotonVolver('Volver a elegir el día de inicio');
                const buscarHorarios = element('button', 'Buscar horarios disponibles');
                buscarHorarios.type = 'button';
                buscarHorarios.className = 'primary';
                accionesRepeticion.append(volverInicio, buscarHorarios);
                pasoRepeticion.append(accionesRepeticion);

                const pasoResultados = element('section');
                pasoResultados.className = 'busqueda-docentes-resultados-pantalla';
                pasoResultados.hidden = true;
                const volverFiltros = crearBotonVolver('Volver a los pasos de reserva');
                const tituloResultados = crearEncabezadoPaso('5. Elegí un horario disponible');
                pasoResultados.append(volverFiltros, tituloResultados);

                const mostrarPasoReserva = (paso: number): void => {
                    const elementos = [pasoMateria, pasoHorarios, pasoInicio, pasoRepeticion];
                    elementos.forEach((elemento, indice) => { elemento.hidden = indice !== paso - 1; });
                    pasosReserva.marcar(paso);
                    pasosReserva.elemento.hidden = false;
                    pasoResultados.hidden = true;
                    pasoModalidad.hidden = true;
                    elementos[paso - 1]?.querySelector('h3')?.focus();
                };
                const mostrarResultadosReserva = (): void => {
                    pasosReserva.elemento.hidden = true;
                    pasoMateria.hidden = true;
                    pasoHorarios.hidden = true;
                    pasoInicio.hidden = true;
                    pasoRepeticion.hidden = true;
                    pasoResultados.hidden = false;
                    pasoModalidad.hidden = true;
                    tituloResultados.focus();
                };
                panel.append(
                    pasosReserva.elemento, pasoMateria, pasoHorarios, pasoInicio, pasoRepeticion,
                    pasoResultados, pasoModalidad,
                );

                let fechaFinReserva = fechaInicioMaxima;
                let fechaInicioInput: HTMLInputElement | undefined;
                let duracionSelect: HTMLSelectElement | undefined;
                let periodicidadReserva: CamposPeriodicidad | undefined;
                const tieneHorariosDocente = disponibilidad?.includes('1') ?? false;
                if (!contextoSeleccionado) {
                    const config = await obtenerDuracionClaseConfig();
                    if (!panel.isConnected) return;
                    const fechaMinima = sumarDiasIso(config.fechaHoy, 1);
                    fechaFinReserva = sumarDiasIso(config.fechaHoy, config.semanasVisibles * 7);

                    const fechaField = element('div');
                    fechaField.className = 'field';
                    const fechaLabel = element('label', 'Fecha desde la que empezar');
                    fechaInicioInput = element('input');
                    fechaInicioInput.type = 'date';
                    fechaInicioInput.min = fechaMinima;
                    fechaInicioInput.max = fechaFinReserva;
                    fechaInicioInput.value = fechaMinima;
                    fechaInicioInput.required = true;
                    fechaLabel.htmlFor = 'reserva-fecha-inicio';
                    fechaInicioInput.id = 'reserva-fecha-inicio';
                    fechaField.append(fechaLabel, fechaInicioInput);

                    const duracionCampo = crearCampoSelect('reserva-duracion', 'Duración de cada encuentro');
                    const duracionField = duracionCampo.campo;
                    duracionSelect = duracionCampo.select;
                    duracionSelect.required = true;
                    llenarDuraciones(duracionSelect, config);
                    pasoHorarios.append(duracionField);
                    if (!tieneHorariosDocente) {
                        continuarHorarios.disabled = true;
                        pasoHorarios.append(element('p',
                            'Este docente todavía no tiene horarios disponibles cargados.'));
                    } else {
                        pasoHorarios.append(element('p',
                            'Los días y horarios disponibles del docente se muestran al final, después de elegir la fecha y la frecuencia.'));
                    }

                    periodicidadReserva = crearCamposPeriodicidad({
                        frecuencia: 'reserva-frecuencia', repeticiones: 'reserva-repeticiones', sinFin: 'reserva-sin-fin',
                    });
                    periodicidadReserva.llenarFrecuencias(config.frecuenciasSemanas);
                    pasoInicio.append(fechaField);
                    camposRepeticion.append(...periodicidadReserva.campos);
                }

                const opciones = element('div');
                opciones.className = 'reserva-horarios';
                const estadoResultados = element('p');
                estadoResultados.setAttribute('role', 'status');
                estadoResultados.setAttribute('aria-live', 'polite');
                pasoResultados.append(estadoResultados);
                pasoResultados.append(opciones);
                const seleccionInvitados = element('section');
                seleccionInvitados.className = 'reserva-invitaciones';
                seleccionInvitados.hidden = true;
                pasoModalidad.append(seleccionInvitados);
                const botonesReserva: HTMLButtonElement[] = [];
                let generacionDisponibilidad = 0;
                const renderizarOpciones = (
                    mascara: string, pendientes: string, contexto: ContextoReserva,
                ): void => {
                    mostrarResultadosReserva();
                    contextoSeleccionado = contexto;
                    actualizarResumen(contexto);
                    opciones.replaceChildren();
                    botonesReserva.length = 0;
                    const bloques = contexto.duracionMinutos / minutosPorSlot;
                    let cantidadOpciones = 0;
                    let cantidadDiasDisponibles = 0;
                    for (let dia = 0; dia < diasPorSemana; dia++) {
                        const fecha = fechaPrimeraOcurrencia(contexto.fechaInicio, dia);
                        if (!fechaFinReserva || fecha > fechaFinReserva || fecha < contexto.fechaInicio) continue;
                        const seccionDia = element('section');
                        const desplegable = element('details');
                        desplegable.setAttribute('name', 'turnos-disponibles');
                        const nombreDia = element('summary', diasSemana[dia]!);
                        const turnosDia = element('div');
                        let cantidadHorariosDia = 0;
                        for (let inicio = 0; inicio + bloques <= slotsPorDia; inicio++) {
                            const indice = dia * slotsPorDia + inicio;
                            if (mascara.slice(indice, indice + bloques) !== '1'.repeat(bloques)) continue;
                            if (!cantidadHorariosDia) {
                                turnosDia.append(element('h4', formatoFechaCompleta(fecha)));
                            }
                            const fin = inicio + bloques;
                            const hayPendiente = pendientes.slice(indice, indice + bloques).includes('1');
                            const reservar = element('button');
                            reservar.type = 'button';
                            reservar.className = `reserva-horario${hayPendiente ? ' pendiente' : ''}`;
                            const horario = element('strong', `${formatoHora(inicio * minutosPorSlot)}–${formatoHora(fin * minutosPorSlot)}`);
                            const accion = element('span', hayPendiente ? 'Solicitud pendiente · Elegir' : 'Reservar');
                            reservar.append(horario, accion);
                            reservar.addEventListener('click', () => { void confirmarReserva(fecha, inicio); });
                            botonesReserva.push(reservar);
                            turnosDia.append(reservar);
                            cantidadOpciones++;
                            cantidadHorariosDia++;
                        }
                        if (cantidadHorariosDia) {
                            desplegable.append(nombreDia, turnosDia);
                            seccionDia.append(desplegable);
                            opciones.append(seccionDia);
                            cantidadDiasDisponibles++;
                        }
                    }
                    mostrarEstado(estadoResultados, cantidadOpciones
                        ? `Hay ${cantidadOpciones} horarios disponibles en ${cantidadDiasDisponibles} días. Abrí un día para elegir.`
                        : 'No hay horarios libres para esa selección.', !cantidadOpciones);
                };
                const invalidarDisponibilidad = (): void => {
                    generacionDisponibilidad++;
                    buscarHorarios.disabled = false;
                    contextoSeleccionado = undefined;
                    resumen.replaceChildren();
                    resumen.hidden = true;
                    opciones.replaceChildren();
                    botonesReserva.length = 0;
                    mostrarEstado(estadoResultados, '');
                    mostrarEstadoReserva('');
                };
                const consultarDisponibilidad = async (): Promise<void> => {
                    if (!tieneHorariosDocente || !disponibilidad || !fechaInicioInput || !duracionSelect ||
                        !periodicidadReserva) return;
                    if (!materiaSelect.value) {
                        mostrarEstadoReserva('Elegí una materia para ver los horarios disponibles.');
                        materiaSelect.focus();
                        return;
                    }
                    if (!fechaInicioInput.checkValidity() || fechaInicioInput.value < fechaInicioInput.min ||
                        fechaInicioInput.value > fechaInicioInput.max) {
                        mostrarEstadoReserva('Elegí una fecha válida dentro del calendario disponible.');
                        fechaInicioInput.focus();
                        return;
                    }
                    if (!periodicidadReserva.valida()) {
                        mostrarEstadoReserva('Revisá la frecuencia y la cantidad de encuentros.');
                        return;
                    }
                    const contexto: ContextoReserva = {
                        fechaInicio: fechaInicioInput.value,
                        duracionMinutos: Number(duracionSelect.value),
                        periodicidad: periodicidadReserva.leer(),
                    };
                    const generacion = ++generacionDisponibilidad;
                    buscarHorarios.disabled = true;
                    mostrarEstadoReserva('Buscando horarios libres…');
                    mostrarResultadosReserva();
                    mostrarEstado(estadoResultados, 'Buscando horarios disponibles…');
                    try {
                        const resultado = await buscarDocentesPorHorario(
                            disponibilidad, contexto.duracionMinutos, [materiaSelect.value],
                            contexto.periodicidad, contexto.fechaInicio, docente.usuario,
                        );
                        if (!panel.isConnected || generacion !== generacionDisponibilidad) return;
                        const horariosDocente = resultado.docentes.find(resultadoDocente =>
                            resultadoDocente.usuario === docente.usuario);
                        if (!horariosDocente) {
                            contextoSeleccionado = contexto;
                            actualizarResumen(contexto);
                            opciones.replaceChildren();
                            mostrarEstado(estadoResultados, 'No hay horarios libres para esa selección.', true);
                        } else {
                            renderizarOpciones(
                                horariosDocente.disponibilidadCoincidente,
                                horariosDocente.disponibilidadPendiente,
                                contexto,
                            );
                        }
                        mostrarEstadoReserva('');
                    } catch (error) {
                        if (panel.isConnected && generacion === generacionDisponibilidad) {
                            const mensaje = error instanceof Error
                                ? error.message : 'No se pudieron buscar horarios libres.';
                            mostrarEstado(estadoResultados, mensaje);
                            mostrarEstadoReserva(mensaje);
                        }
                    } finally {
                        if (buscarHorarios?.isConnected && generacion === generacionDisponibilidad) {
                            buscarHorarios.disabled = false;
                        }
                    }
                };
                buscarHorarios.addEventListener('click', () => { void consultarDisponibilidad(); });
                continuarMateria.addEventListener('click', () => {
                    if (!materiaSelect.value) {
                        mostrarEstadoReserva('Elegí una materia para continuar.');
                        materiaSelect.focus();
                        return;
                    }
                    if (contextoReserva && disponibilidadCoincidente !== undefined) {
                        renderizarOpciones(
                            disponibilidadCoincidente,
                            disponibilidadPendiente ?? '0'.repeat(largoDisponibilidad),
                            contextoReserva,
                        );
                        mostrarEstadoReserva('');
                    } else {
                        mostrarPasoReserva(2);
                    }
                });
                volverMateria.addEventListener('click', () => mostrarPasoReserva(1));
                continuarHorarios.addEventListener('click', () => {
                    if (!tieneHorariosDocente) {
                        mostrarEstadoReserva('Este docente todavía no tiene horarios disponibles cargados.');
                        return;
                    }
                    mostrarPasoReserva(3);
                });
                volverHorarios.addEventListener('click', () => mostrarPasoReserva(2));
                continuarInicio.addEventListener('click', () => {
                    if (!fechaInicioInput || !fechaInicioInput.checkValidity() ||
                        fechaInicioInput.value < fechaInicioInput.min || fechaInicioInput.value > fechaInicioInput.max) {
                        mostrarEstadoReserva('Elegí una fecha válida dentro del calendario disponible.');
                        fechaInicioInput?.focus();
                        return;
                    }
                    mostrarPasoReserva(4);
                });
                volverInicio.addEventListener('click', () => mostrarPasoReserva(3));
                volverFiltros.onclick = () => {
                    invalidarDisponibilidad();
                    mostrarPasoReserva(contextoReserva ? 1 : 4);
                };
                for (const control of [fechaInicioInput, periodicidadReserva?.frecuencia, periodicidadReserva?.repeticiones,
                    periodicidadReserva?.sinFin, materiaSelect]) {
                    control?.addEventListener('input', invalidarDisponibilidad);
                    control?.addEventListener('change', invalidarDisponibilidad);
                }
                duracionSelect?.addEventListener('change', () => {
                    invalidarDisponibilidad();
                });
                mostrarPasoReserva(1);
                let fechaReservaSeleccionada: string | undefined;
                let inicioReservaSeleccionado: number | undefined;
                const confirmarReserva = (fecha: string, inicioBloque: number): void => {
                    const contexto = contextoSeleccionado;
                    if (!contexto) {
                        mostrarEstadoReserva('Volvé a buscar horarios antes de elegir una opción.');
                        return;
                    }
                    fechaReservaSeleccionada = fecha;
                    inicioReservaSeleccionado = inicioBloque;
                    formulario.hidden = false;
                    accionesModalidad.hidden = false;
                    seleccionInvitados.hidden = true;
                    pasoResultados.hidden = true;
                    pasoModalidad.hidden = false;
                    pasoModalidad.querySelector('h3')?.focus();
                    mostrarEstadoReserva('');
                };
                const continuarConInvitados = async (): Promise<void> => {
                    const contexto = contextoSeleccionado;
                    const fecha = fechaReservaSeleccionada;
                    const inicioBloque = inicioReservaSeleccionado;
                    if (!contexto || !fecha || inicioBloque === undefined) {
                        mostrarEstadoReserva('Elegí primero un horario disponible.');
                        return;
                    }
                    if (!materiaSelect.value) {
                        mostrarEstadoReserva('Elegí una materia para la clase.');
                        mostrarPasoReserva(1);
                        return;
                    }
                    if (!formulario.reportValidity()) return;
                    const bloques = contexto.duracionMinutos / minutosPorSlot;
                    const presencial = modalidadSelect.value === 'presencial';
                    let ubicacion: string | null = null;
                    let enLugarDelDocente = false;
                    if (presencial) {
                        const lugarSelect = formulario.querySelector<HTMLSelectElement>('select#reserva-lugar');
                        const direccionOtra = formulario.querySelector<HTMLInputElement>('#reserva-otra-direccion');
                        const lugarInput = formulario.querySelector<HTMLInputElement>('input#reserva-lugar');
                        if (lugarSelect && lugarSelect.value === 'docente') enLugarDelDocente = true;
                        else if (direccionOtra && !direccionOtra.hidden) ubicacion = direccionOtra.value.trim();
                        else if (lugarInput && !lugarSelect) ubicacion = lugarInput.value.trim();
                        if (!ubicacion && !enLugarDelDocente) {
                            mostrarEstadoReserva('Indicá dónde será la clase presencial.');
                            return;
                        }
                    } else if (modalidadSelect.value !== 'virtual') {
                        mostrarEstadoReserva('Elegí una modalidad para la clase.');
                        return;
                    }
                    continuarModalidad.disabled = true;
                    mostrarEstadoReserva('Cargando tus amigos…');
                    try {
                        const reserva = {
                            docenteUsuario: docente.usuario,
                            materia: materiaSelect.value,
                            fechaInicio: fecha,
                            horaInicio: formatoHora(inicioBloque * minutosPorSlot),
                            duracionMinutos: contexto.duracionMinutos,
                            periodicidad: contexto.periodicidad,
                            presencial,
                            // en el lugar del docente va sin dirección: la pone él al aceptar
                            ubicacion,
                        } satisfies ReservaClaseRequest;
                        const amistades = await listarAmistadesDisponibles(reserva);
                        if (!panel.isConnected) return;

                        seleccionInvitados.replaceChildren(
                            element('h3', '7. Invitá amigos a la clase'),
                            element('p', 'Solo aparecen amigos sin clases ni invitaciones pendientes que se superpongan con algún encuentro. Los que invites se agregarán como participantes pendientes.'),
                        );
                        const listaInvitados = element('fieldset');
                        listaInvitados.append(element('legend', 'Elegí a quién invitar (opcional)'));
                        if (!amistades.amigos.length) {
                            listaInvitados.append(element('p', 'No tenés amigos disponibles para ese horario.'));
                        } else {
                            const casillas: HTMLInputElement[] = [];
                            for (const amigo of amistades.amigos) {
                                const etiqueta = element('label');
                                const casilla = element('input');
                                casilla.type = 'checkbox';
                                casilla.name = 'invitados';
                                casilla.value = amigo.usuario;
                                etiqueta.append(
                                    casilla,
                                    document.createTextNode(` ${amigo.nombre} ${amigo.apellido} (@${amigo.usuario})`),
                                );
                                listaInvitados.append(etiqueta);
                                casillas.push(casilla);
                            }
                            const actualizarLimiteInvitados = (): void => {
                                const seleccionados = casillas.filter(casilla => casilla.checked).length;
                                casillas.forEach(casilla => {
                                    casilla.disabled = !casilla.checked && seleccionados >= maximoInvitadosEnPantalla;
                                });
                                mostrarEstadoReserva(seleccionados >= maximoInvitadosEnPantalla
                                    ? `Podés invitar hasta ${maximoInvitadosEnPantalla} amigos por clase.`
                                    : '');
                            };
                            for (const casilla of casillas) {
                                casilla.addEventListener('change', actualizarLimiteInvitados);
                            }
                        }
                        const resumenHorario = element('p',
                            `${formatoFechaCompleta(fecha)} · ${formatoHora(inicioBloque * minutosPorSlot)}–` +
                            `${formatoHora((inicioBloque + bloques) * minutosPorSlot)}`);
                        const accionesInvitados = element('div');
                        accionesInvitados.className = 'actions reserva-invitaciones-acciones';
                        const volver = crearBotonVolver('Volver a modalidad');
                        volver.onclick = () => {
                            seleccionInvitados.hidden = true;
                            formulario.hidden = false;
                            accionesModalidad.hidden = false;
                            mostrarEstadoReserva('');
                        };
                        const enviar = element('button', 'Enviar solicitud');
                        enviar.type = 'button';
                        enviar.className = 'primary';
                        enviar.onclick = () => { void enviarSolicitud(); };
                        accionesInvitados.append(volver, enviar);
                        seleccionInvitados.append(resumenHorario, listaInvitados, accionesInvitados);
                        formulario.hidden = true;
                        accionesModalidad.hidden = true;
                        seleccionInvitados.hidden = false;
                        mostrarEstadoReserva('');

                        async function enviarSolicitud(): Promise<void> {
                            enviar.disabled = true;
                            volver.disabled = true;
                            mostrarEstadoReserva('Enviando la solicitud…');
                            const progreso = element('dialog');
                            progreso.className = 'reserva-exito-dialog';
                            // el progreso muestra lo que de verdad pasa: enviando, enviada (o el error)
                            progreso.dataset['paso'] = '2';
                            progreso.setAttribute('aria-busy', 'true');
                            const tituloProgreso = element('h2', 'Enviando la solicitud…');
                            tituloProgreso.id = 'reserva-exito-titulo';
                            const estadoProgreso = element('p', 'El servidor está registrando la clase y sus horarios.');
                            estadoProgreso.id = 'reserva-exito-estado';
                            estadoProgreso.setAttribute('role', 'status');
                            estadoProgreso.setAttribute('aria-live', 'polite');
                            progreso.setAttribute('aria-labelledby', tituloProgreso.id);
                            progreso.setAttribute('aria-describedby', estadoProgreso.id);
                            const iconoProgreso = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
                            iconoProgreso.classList.add('reserva-exito-icono');
                            iconoProgreso.setAttribute('viewBox', '0 0 24 24');
                            iconoProgreso.setAttribute('aria-hidden', 'true');
                            const anilloFondo = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
                            anilloFondo.classList.add('reserva-exito-anillo-fondo');
                            anilloFondo.setAttribute('cx', '12');
                            anilloFondo.setAttribute('cy', '12');
                            anilloFondo.setAttribute('r', '10');
                            const anilloProgreso = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
                            anilloProgreso.classList.add('reserva-exito-anillo');
                            anilloProgreso.setAttribute('cx', '12');
                            anilloProgreso.setAttribute('cy', '12');
                            anilloProgreso.setAttribute('r', '10');
                            anilloProgreso.setAttribute('pathLength', '100');
                            anilloProgreso.setAttribute('stroke-dasharray', '100');
                            anilloProgreso.setAttribute('stroke-dashoffset', '100');
                            anilloProgreso.setAttribute('transform', 'rotate(-90 12 12)');
                            const tick = document.createElementNS('http://www.w3.org/2000/svg', 'path');
                            tick.classList.add('reserva-exito-tick');
                            tick.setAttribute('d', 'm5 12 4 4L19 6');
                            tick.setAttribute('pathLength', '100');
                            tick.setAttribute('stroke-dasharray', '100');
                            tick.setAttribute('stroke-dashoffset', '100');
                            progreso.append(iconoProgreso, tituloProgreso, estadoProgreso);
                            iconoProgreso.append(anilloFondo, anilloProgreso, tick);
                            progreso.addEventListener('cancel', event => event.preventDefault());
                            document.body.append(progreso);
                            progreso.showModal();
                            const actualizarPaso = (paso: number, titulo: string, mensaje: string): void => {
                                progreso.dataset['paso'] = String(paso);
                                progreso.setAttribute('aria-busy', String(paso < 3));
                                tituloProgreso.textContent = titulo;
                                estadoProgreso.textContent = mensaje;
                            };
                            try {
                                const invitados = [...seleccionInvitados.querySelectorAll<HTMLInputElement>(
                                    'input[name="invitados"]:checked',
                                )].map(casilla => casilla.value);
                                const creada = await reservarClase({...reserva, invitados});
                                const mensajeExito = invitados.length
                                    ? `Solicitud enviada. La clase está ${creada.estado}; ` +
                                        `se agregó${invitados.length === 1 ? '' : 'n'} ${invitados.length} amigo${invitados.length === 1 ? '' : 's'} ` +
                                        `como participante${invitados.length === 1 ? '' : 's'} pendiente${invitados.length === 1 ? '' : 's'}.`
                                    : `Solicitud enviada. La clase está ${creada.estado}.`;
                                estadoReserva.textContent = mensajeExito;
                                actualizarPaso(3, '¡Solicitud enviada!', mensajeExito);
                                // la confirmación queda unos segundos, o hasta que la persona la cierra
                                const listo = element('button', 'Listo');
                                listo.type = 'button';
                                listo.className = 'primary';
                                progreso.append(listo);
                                listo.focus();
                                await new Promise<void>(resolve => {
                                    const temporizador = window.setTimeout(resolve, segundosConfirmacion * 1000);
                                    const cerrar = (): void => { window.clearTimeout(temporizador); resolve(); };
                                    listo.addEventListener('click', cerrar);
                                    progreso.addEventListener('cancel', cerrar);
                                });
                                panelReserva = undefined;
                                solicitar.disabled = true;
                                progreso.close();
                                progreso.remove();
                                if (alReservar) alReservar(reserva.fechaInicio);
                                else container.replaceChildren(...vistaAnterior);
                            } catch (error) {
                                if (progreso.open) progreso.close();
                                progreso.remove();
                                mostrarEstadoReserva(error instanceof Error
                                    ? error.message : 'No se pudo enviar la solicitud de clase.');
                                enviar.disabled = false;
                                volver.disabled = false;
                            }
                        }
                    } catch (error) {
                        mostrarEstadoReserva(error instanceof Error
                            ? error.message : 'No se pudieron cargar tus amigos.');
                    } finally {
                        continuarModalidad.disabled = false;
                    }
                };
                continuarModalidad.addEventListener('click', () => { void continuarConInvitados(); });
                volverModalidad.addEventListener('click', () => {
                    pasoModalidad.hidden = true;
                    pasoResultados.hidden = false;
                    tituloResultados.focus();
                    mostrarEstadoReserva('');
                });
            } catch (error) {
                mostrarEstadoReserva(error instanceof Error
                    ? error.message : 'No se pudieron cargar las opciones de reserva.');
                panelReserva = undefined;
            } finally {
                if (panel.isConnected) solicitar.disabled = false;
            }
        }
    }

    function renderHorarioResults(
        docentes: readonly DocenteBusquedaHorario[],
        contextoReserva: ContextoReserva,
    ): void {
        horarioResults.replaceChildren(...docentes.map(docente => {
            const item = element('li');
            const alcanzaDuracion = docente.duracionDisponibleMinutos >= contextoReserva.duracionMinutos;
            const detalleDuracion = lineaTarjeta(alcanzaDuracion
                ? `Hasta ${formatoDuracion(docente.duracionDisponibleMinutos)} · Coincide con tu búsqueda`
                : `Máximo ${formatoDuracion(docente.duracionDisponibleMinutos)} · Menor que la duración elegida`,
            `duracion-disponibilidad ${alcanzaDuracion ? 'alcanza' : 'menor'}`);
            item.append(crearTarjetaPersona({
                ...docente,
                detalle: [...detalleDocente(docente), detalleDuracion],
                // si no llega a la duración buscada, se le reserva la que tiene, con la advertencia
                abrir: () => mostrarDetalleDocente(
                    docente, docente.disponibilidadCoincidente, docente.disponibilidadPendiente,
                    alcanzaDuracion ? contextoReserva : {
                        ...contextoReserva,
                        duracionMinutos: docente.duracionDisponibleMinutos,
                        duracionPedidaMinutos: contextoReserva.duracionMinutos,
                    },
                ),
                etiquetaAbrir: 'Ver horarios',
            }));
            return item;
        }));
    }

    horarioForm.addEventListener('submit', event => {
        event.preventDefault();
        if (pasoBusquedaActual === 4) void searchBySchedule();
    });
    duracion.addEventListener('change', () => {
        grilla?.setDuracion(Number(duracion.value));
        invalidarBusquedaHorario();
    });
    const invalidarBusquedaHorario = (): void => {
        generacionBusquedaHorario++;
        horarioResults.replaceChildren();
        horarioStatus.textContent = '';
        mostrarEstado(resultadosStatus, '');
    };
    const formatoFechaCompleta = (fechaIso: string): string =>
        new Intl.DateTimeFormat('es-AR', {dateStyle: 'full', timeZone: 'UTC'})
            .format(new Date(`${fechaIso}T00:00:00.000Z`));
    const mesConDesplazamiento = (mes: string, desplazamiento: number): string => {
        const [yearText, monthText] = mes.split('-');
        const fecha = new Date(Date.UTC(Number(yearText), Number(monthText) - 1 + desplazamiento, 1));
        return `${fecha.getUTCFullYear()}-${String(fecha.getUTCMonth() + 1).padStart(2, '0')}`;
    };
    const renderizarCalendario = (): void => {
        if (!mesCalendario || !fechaInicioMinima || !fechaInicioMaxima) return;
        const [yearText, monthText] = mesCalendario.split('-');
        const year = Number(yearText);
        const month = Number(monthText);
        const primerDiaMes = new Date(Date.UTC(year, month - 1, 1));
        tituloMes.textContent = new Intl.DateTimeFormat('es-AR', {
            month: 'long', year: 'numeric', timeZone: 'UTC',
        }).format(primerDiaMes);
        mesAnterior.disabled = mesCalendario <= fechaInicioMinima.slice(0, 7);
        mesSiguiente.disabled = mesCalendario >= fechaInicioMaxima.slice(0, 7);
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
                const fechaIso = `${mesCalendario}-${String(dia).padStart(2, '0')}`;
                const fecha = element('button', String(dia));
                fecha.type = 'button';
                fecha.dataset['fecha'] = fechaIso;
                fecha.disabled = fechaIso < fechaInicioMinima || fechaIso > fechaInicioMaxima;
                fecha.setAttribute('aria-label', formatoFechaCompleta(fechaIso));
                fecha.setAttribute('aria-pressed', String(fechaIso === fechaInicio.value));
                fecha.addEventListener('click', () => {
                    fechaInicio.value = fechaIso;
                    elegirFecha.textContent = formatoFechaCompleta(fechaIso);
                    elegirFecha.setAttribute('aria-label', `Fecha de inicio: ${formatoFechaCompleta(fechaIso)}. Cambiar fecha.`);
                    calendarioDialog.close();
                    invalidarBusquedaHorario();
                    actualizarPasosHabilitados();
                    elegirFecha.focus();
                });
                celda.append(fecha);
            }
        }
    };
    elegirFecha.addEventListener('click', () => {
        renderizarCalendario();
        calendarioDialog.showModal();
        calendarioDialog.querySelector<HTMLButtonElement>(`button[data-fecha="${fechaInicio.value}"]`)?.focus();
    });
    mesAnterior.addEventListener('click', () => {
        mesCalendario = mesConDesplazamiento(mesCalendario, -1);
        renderizarCalendario();
    });
    mesSiguiente.addEventListener('click', () => {
        mesCalendario = mesConDesplazamiento(mesCalendario, 1);
        renderizarCalendario();
    });
    cerrarCalendario.addEventListener('click', () => calendarioDialog.close());
    calendarioDialog.addEventListener('close', () => elegirFecha.focus());
    frecuenciaSemanas.addEventListener('change', invalidarBusquedaHorario);
    repeticiones.addEventListener('input', invalidarBusquedaHorario);
    // desactivar la cantidad con "sin fin" lo hace crearCamposPeriodicidad
    sinFin.addEventListener('change', invalidarBusquedaHorario);

    async function searchBySchedule(): Promise<void> {
        if (!grilla) return;
        const generation = ++generacionBusquedaHorario;
        const disponibilidad = grilla.valor();
        const duracionMinutos = Number(duracion.value);
        const materias = selectorMaterias.elegidas();
        const modalidades = modalidadesElegidas();
        const fechaInicioElegida = fechaInicio.value;
        const intervaloElegido = Number(frecuenciaSemanas.value);
        const repeticionesElegidas = sinFin.checked ? null : Number(repeticiones.value);
        horarioResults.replaceChildren();
        mostrarEstado(resultadosStatus, '');
        if (!fechaInicioElegida || fechaInicioElegida < fechaInicioMinima || fechaInicioElegida > fechaInicioMaxima) {
            horarioStatus.textContent = 'Elegí una fecha de inicio válida dentro del calendario disponible.';
            elegirFecha.focus();
            return;
        }
        if (!frecuenciaSemanas.checkValidity()) {
            horarioStatus.textContent = 'Elegí una frecuencia válida.';
            frecuenciaSemanas.focus();
            return;
        }
        if (!sinFin.checked && !repeticiones.checkValidity()) {
            horarioStatus.textContent = 'Elegí una cantidad válida de encuentros.';
            repeticiones.focus();
            return;
        }
        if (grilla.vacia()) {
            horarioStatus.textContent = 'Marcá al menos una casilla del calendario para buscar.';
            return;
        }
        const periodicidad: PeriodicidadClase = {
            intervaloSemanas: intervaloElegido,
            repeticiones: repeticionesElegidas,
        };
        buscarHorario.disabled = true;
        mostrarVistaBusqueda(pantallaResultados);
        horarioStatus.textContent = '';
        mostrarEstado(resultadosStatus, 'Buscando docentes con esos horarios…');
        horarioResultsTitle.focus();
        try {
            const response = await buscarDocentesPorHorario(
                disponibilidad, duracionMinutos, materias, periodicidad, fechaInicioElegida, undefined, modalidades,
            );
            if (generation !== generacionBusquedaHorario || grilla.valor() !== disponibilidad ||
                Number(duracion.value) !== duracionMinutos || fechaInicio.value !== fechaInicioElegida ||
                Number(frecuenciaSemanas.value) !== intervaloElegido ||
                (sinFin.checked ? null : Number(repeticiones.value)) !== repeticionesElegidas) return;
            if (!response.docentes.length) {
                mostrarEstado(resultadosStatus, 'No hay docentes disponibles en los horarios marcados.', true);
                return;
            }
            mostrarEstado(resultadosStatus, `Se encontraron ${response.docentes.length} docentes compatibles.`);
            renderHorarioResults(response.docentes, {
                fechaInicio: fechaInicioElegida,
                duracionMinutos,
                periodicidad,
            });
        } catch (error) {
            mostrarEstado(resultadosStatus, error instanceof Error ? error.message : 'No se pudo completar la búsqueda por horario.');
        } finally {
            if (generation === generacionBusquedaHorario) buscarHorario.disabled = false;
        }
    }

    const nombreSection = element('section');
    nombreSection.className = 'busqueda-docentes-panel';
    nombreSection.append(element('h2', 'Buscar por nombre'), formularioNombre);
    const paginaPrincipalBusqueda = element('div');
    paginaPrincipalBusqueda.className = 'busqueda-docentes-inicio';
    paginaPrincipalBusqueda.append(heading, nombreSection, horarioSection);

    vistaBusqueda = [paginaPrincipalBusqueda, pantallaResultadosNombre, pantallaResultados];
    function mostrarVistaBusqueda(pantalla: HTMLElement): void {
        vistaBusquedaActiva = pantalla;
        vistaBusqueda.forEach(vista => { vista.hidden = vista !== pantalla; });
        container.replaceChildren(...vistaBusqueda);
    }

    formularioNombre.addEventListener('submit', () => {
        if (buscador.input.value.trim()) mostrarVistaBusqueda(pantallaResultadosNombre);
    });
    formularioNombre.addEventListener('click', event => {
        if (event.target instanceof Element && event.target.closest('.sugerencias button')) {
            mostrarVistaBusqueda(pantallaResultadosNombre);
        }
    });
    volverResultadosNombre.onclick = () => mostrarVistaBusqueda(paginaPrincipalBusqueda);
    volverFiltros.onclick = () => {
        generacionBusquedaHorario++;
        buscarHorario.disabled = false;
        horarioResults.replaceChildren();
        mostrarEstado(resultadosStatus, '');
        mostrarVistaBusqueda(paginaPrincipalBusqueda);
        mostrarPasoBusqueda(4);
    };
    mostrarVistaBusqueda(paginaPrincipalBusqueda);
    void loadScheduleOptions();
    selectorMaterias.mostrar();

    async function loadScheduleOptions(): Promise<void> {
        try {
            const config = await obtenerDuracionClaseConfig();
            buscador.input.maxLength = config.largoBusqueda; // el mismo tope que valida el servidor
            fechaInicioMinima = sumarDiasIso(config.fechaHoy, 1);
            fechaInicioMaxima = sumarDiasIso(config.fechaHoy, config.semanasVisibles * 7);
            mesCalendario = fechaInicioMinima.slice(0, 7);
            fechaInicio.value = fechaInicioMinima;
            elegirFecha.textContent = formatoFechaCompleta(fechaInicioMinima);
            elegirFecha.setAttribute('aria-label', `Fecha de inicio: ${formatoFechaCompleta(fechaInicioMinima)}. Cambiar fecha.`);
            llenarDuraciones(duracion, config);
            periodicidadHorario.llenarFrecuencias(config.frecuenciasSemanas);
            grilla = crearGrilla(undefined, {
                duracionMinutos: config.minimoMinutos,
                seleccionarBloques: true,
                duracionClaseConfig: config,
            });
            grillaContainer.replaceChildren(grilla.elemento);
            if (pasoBusquedaActual === 2 && !horarioSection.hidden) grilla.mostrar();
            accionesHorarios.insertBefore(grilla.limpiar, volverMateria);
            grilla.limpiar.addEventListener('click', actualizarPasosHabilitados);
            fechaInicio.disabled = false;
            elegirFecha.disabled = false;
            duracion.disabled = false;
            frecuenciaSemanas.disabled = false;
            repeticiones.disabled = false;
            sinFin.disabled = false;
            buscarHorario.disabled = false;
            continuarInicio.disabled = false;
            horarioStatus.textContent = '';
            actualizarPasosHabilitados();
        } catch (error) {
            horarioStatus.textContent = error instanceof Error ? error.message : 'No se pudieron cargar las opciones de duración.';
        }
    }
}

/** Lo que la tarjeta de un docente dice de él: sus materias (Libre al final), su zona y el comienzo de su descripción. */
function detalleDocente(docente: {materias: readonly string[]; descripcion: string | null; zona: string | null}): HTMLElement[] {
    const detalle: HTMLElement[] = [];
    if (docente.materias.length) {
        const materias = element('ul');
        materias.className = 'tarjeta-persona-materias';
        materias.append(...ordenarMaterias(docente.materias).map(materia => {
            const chip = elementoMateria('li', materia);
            chip.classList.add('materia-chip');
            return chip;
        }));
        detalle.push(materias);
    }
    if (docente.zona?.trim()) detalle.push(lineaTarjeta(`Zona: ${docente.zona.trim()}`, 'tarjeta-persona-zona'));
    if (docente.descripcion?.trim()) detalle.push(lineaTarjeta(docente.descripcion.trim(), 'tarjeta-persona-descripcion'));
    return detalle;
}
