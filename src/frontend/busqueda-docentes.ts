import type {DocenteBusqueda, DocenteBusquedaHorario, ReservaClaseRequest} from '../backend/browser-contract.js';
import type {PeriodicidadClase} from '../backend/browser-contract.js';
import {buscarDocentes, buscarDocentesPorHorario, listarAmistadesDisponibles, obtenerDireccionDocenteReserva, obtenerDuracionClaseConfig, registroMaterias, reservarClase} from './api.js';
import {element} from './dom.js';
import {crearGrilla, diasPorSemana, formatoHora, minutosPorSlot, slotsPorDia, type Grilla} from './disponibilidad.js';
import {crearSelectorMaterias} from './selector-materias.js';
import {crearBuscadorPorNombre, nombreVisible} from './buscador-nombre.js';

type ContextoReserva = {fechaInicio: string; duracionMinutos: number; periodicidad: PeriodicidadClase};
const maximoInvitadosEnPantalla = 100;
const sumarDiasIso = (fechaIso: string, dias: number): string => {
    const fecha = new Date(`${fechaIso}T00:00:00.000Z`);
    fecha.setUTCDate(fecha.getUTCDate() + dias);
    return fecha.toISOString().slice(0, 10);
};
const formatoDuracion = (minutos: number): string => {
    const horas = Math.floor(minutos / 60);
    const resto = minutos % 60;
    return `${horas ? `${horas} h` : ''}${horas && resto ? ' ' : ''}${resto ? `${resto} min` : ''}`;
};
const etiquetaFrecuencia = (semanas: number): string =>
    semanas === 1 ? 'Semanal' : `Cada ${semanas} semanas`;
const diasSemana = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
const fechaPrimeraOcurrencia = (fechaInicio: string, dia: number): string => {
    const fecha = new Date(`${fechaInicio}T00:00:00.000Z`);
    const diaInicio = (fecha.getUTCDay() + 6) % 7;
    return sumarDiasIso(fechaInicio, (dia - diaInicio + 7) % 7);
};

export function crearBuscadorDocentes(container: HTMLElement): void {
    const heading = element('h1', 'Buscar docentes');
    const crearBotonVolver = (etiqueta: string, clase = ''): HTMLButtonElement => {
        const boton = element('button');
        boton.type = 'button';
        boton.className = ['busqueda-docentes-volver', clase].filter(Boolean).join(' ');
        boton.setAttribute('aria-label', etiqueta);
        boton.title = etiqueta;
        const icono = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        icono.setAttribute('viewBox', '0 0 24 24');
        icono.setAttribute('width', '20');
        icono.setAttribute('height', '20');
        icono.setAttribute('aria-hidden', 'true');
        const flecha = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        flecha.setAttribute('d', 'M19 12H5m7 7-7-7 7-7');
        flecha.setAttribute('fill', 'none');
        flecha.setAttribute('stroke', 'currentColor');
        flecha.setAttribute('stroke-width', '2');
        flecha.setAttribute('stroke-linecap', 'round');
        flecha.setAttribute('stroke-linejoin', 'round');
        icono.append(flecha);
        boton.append(icono);
        return boton;
    };
    const buscador = crearBuscadorPorNombre({
        id: 'docente',
        etiqueta: 'Nombre o usuario del docente',
        buscar: async (q, limite) => (await buscarDocentes(q, limite)).docentes,
        nombreVisible,
        acciones: docente => {
            const verDocente = element('button', 'Ver docente');
            verDocente.type = 'button';
            verDocente.onclick = () => mostrarDetalleDocente(docente);
            return [verDocente];
        },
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
    const duracionField = element('div');
    duracionField.className = 'field';
    const duracionLabel = element('label', 'Duración de clase');
    const duracion = element('select');
    duracion.id = 'docente-duration';
    duracion.disabled = true;
    duracionLabel.htmlFor = duracion.id;
    duracionField.append(duracionLabel, duracion);
    const frecuenciaField = element('div');
    frecuenciaField.className = 'field';
    const frecuenciaLabel = element('label', 'Frecuencia');
    const frecuenciaSemanas = element('select');
    frecuenciaSemanas.id = 'docente-interval-weeks';
    frecuenciaSemanas.name = 'intervaloSemanas';
    frecuenciaSemanas.required = true;
    frecuenciaSemanas.disabled = true;
    frecuenciaLabel.htmlFor = frecuenciaSemanas.id;
    frecuenciaField.append(frecuenciaLabel, frecuenciaSemanas);
    const repeticionesField = element('div');
    repeticionesField.className = 'field';
    const repeticionesLabel = element('label', 'Cantidad total de encuentros');
    const repeticiones = element('input');
    repeticiones.type = 'number';
    repeticiones.id = 'docente-repetitions';
    repeticiones.name = 'repeticiones';
    repeticiones.min = '1';
    repeticiones.max = '2147483647';
    repeticiones.step = '1';
    repeticiones.value = '1';
    repeticiones.required = true;
    repeticiones.disabled = true;
    repeticionesLabel.htmlFor = repeticiones.id;
    repeticionesField.append(repeticionesLabel, repeticiones);
    const sinFinField = element('div');
    sinFinField.className = 'field';
    const sinFin = element('input');
    sinFin.type = 'checkbox';
    sinFin.id = 'docente-no-end';
    sinFin.name = 'sinFin';
    sinFin.disabled = true;
    const sinFinLabel = element('label', 'Sin fecha de fin');
    sinFinLabel.htmlFor = sinFin.id;
    sinFinField.append(sinFin, sinFinLabel);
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
            resultadosStatus.textContent = '';
        },
    );
    const indicadorPasos = element('ol');
    indicadorPasos.className = 'busqueda-docentes-pasos';
    indicadorPasos.setAttribute('aria-label', 'Pasos de búsqueda por horario');
    const titulosPasos = ['Materia', 'Horarios', 'Inicio', 'Repetición'];
    const elementosPasos = titulosPasos.map(titulo => {
        const paso = element('li', titulo);
        indicadorPasos.append(paso);
        return paso;
    });
    const crearEncabezadoPaso = (titulo: string): HTMLElement => {
        const encabezado = element('h3', titulo);
        encabezado.tabIndex = -1;
        return encabezado;
    };
    const encabezadoMateria = crearEncabezadoPaso('1. Elegí la materia');
    const encabezadoHorarios = crearEncabezadoPaso('2. Elegí los días y horarios');
    const encabezadoInicio = crearEncabezadoPaso('3. Elegí el día de inicio');
    const encabezadoRepeticion = crearEncabezadoPaso('4. Elegí la repetición');
    const encabezadosPasos = [encabezadoMateria, encabezadoHorarios, encabezadoInicio, encabezadoRepeticion];
    const pasoMateria = element('section');
    pasoMateria.className = 'busqueda-docentes-paso';
    pasoMateria.append(encabezadoMateria, selectorMaterias.elemento);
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
    camposRepeticion.append(frecuenciaField, repeticionesField, sinFinField);
    pasoRepeticion.append(camposRepeticion);
    const volverInicio = crearBotonVolver('Volver a elegir el día de inicio');
    horarioActions.prepend(volverInicio);
    horarioActions.classList.add('busqueda-docentes-paso-acciones');
    pasoRepeticion.append(horarioActions);

    const pasosBusqueda = [pasoMateria, pasoHorarios, pasoInicio, pasoRepeticion];
    horarioForm.append(indicadorPasos, ...pasosBusqueda);
    const pantallaResultados = element('section');
    pantallaResultados.className = 'busqueda-docentes-resultados-pantalla';
    pantallaResultados.hidden = true;
    const volverFiltros = crearBotonVolver('Volver a los filtros de búsqueda');
    pantallaResultados.append(volverFiltros, horarioResultsTitle, resultadosStatus, horarioResults);
    horarioSection.append(horarioTitle, horarioForm, horarioStatus);
    horarioSection.className = 'busqueda-docentes-panel busqueda-docentes-horarios';
    horarioResults.className = 'busqueda-docentes-resultados';
    let pasoBusquedaActual = 1;
    const mostrarPasoBusqueda = (paso: number): void => {
        pasoBusquedaActual = paso;
        pasosBusqueda.forEach((elemento, indice) => { elemento.hidden = indice !== paso - 1; });
        elementosPasos.forEach((elemento, indice) => {
            elemento.classList.toggle('completado', indice < paso - 1);
            if (indice === paso - 1) elemento.setAttribute('aria-current', 'step');
            else elemento.removeAttribute('aria-current');
        });
        horarioStatus.textContent = '';
        if (horarioForm.isConnected) encabezadosPasos[paso - 1]?.focus();
        if (paso === 2 && !horarioSection.hidden) grilla?.mostrar();
    };
    mostrarPasoBusqueda(1);
    continuarMateria.addEventListener('click', () => mostrarPasoBusqueda(2));
    volverMateria.addEventListener('click', () => mostrarPasoBusqueda(1));
    continuarInicio.addEventListener('click', () => {
        if (!grilla || grilla.vacia()) {
            horarioStatus.textContent = 'Marcá al menos un horario para continuar.';
            grillaContainer.querySelector<HTMLInputElement>('input')?.focus();
            return;
        }
        mostrarPasoBusqueda(3);
    });
    volverHorarios.addEventListener('click', () => mostrarPasoBusqueda(2));
    continuarRepeticion.addEventListener('click', () => {
        if (!fechaInicio.value || fechaInicio.value < fechaInicioMinima || fechaInicio.value > fechaInicioMaxima) {
            horarioStatus.textContent = 'Elegí una fecha de inicio válida dentro del calendario disponible.';
            elegirFecha.focus();
            return;
        }
        mostrarPasoBusqueda(4);
    });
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
        encabezadoPerfil.append(identidad);
        detalle.append(volver, encabezadoPerfil);

        const descripcion = element('section');
        descripcion.append(element('h2', 'Descripción'));
        descripcion.append(element('p', docente.descripcion || 'Este docente todavía no agregó una descripción.'));
        detalle.append(descripcion);

        const seccionMaterias = element('section');
        seccionMaterias.className = 'docente-detalle-materias';
        seccionMaterias.append(element('h2', 'Materias que puede dar'));
        const listaMaterias = element('ul');
        listaMaterias.replaceChildren(...docente.materias.map(materia => element('li', materia)));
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
        }

        const acciones = element('div');
        acciones.className = 'actions';
        const solicitar = element('button', 'Solicitar clase');
        solicitar.type = 'button';
        if (contextoReserva === undefined) solicitar.title = 'Elegí la fecha y el horario de este docente para reservar.';
        acciones.append(solicitar);
        detalle.append(acciones);
        const estadoReserva = element('p');
        estadoReserva.setAttribute('role', 'status');
        estadoReserva.setAttribute('aria-live', 'polite');
        if (contextoReserva === undefined) {
            estadoReserva.textContent = 'Desde acá también podés elegir un horario y solicitar una clase.';
        }
        detalle.append(estadoReserva);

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
                resumen.replaceChildren(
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
                const {direccion, disponibilidad} = await obtenerDireccionDocenteReserva(docente.usuario);
                if (!panel.isConnected) return;
                const lugarDocente = direccion?.trim() || null;
                const formulario = element('form');
                formulario.addEventListener('submit', event => event.preventDefault());
                const pasosReserva = element('ol');
                pasosReserva.className = 'busqueda-docentes-pasos';
                pasosReserva.setAttribute('aria-label', 'Pasos de reserva');
                const titulosPasosReserva = ['Materia', 'Horarios', 'Inicio', 'Repetición'];
                const indicadoresPasosReserva = titulosPasosReserva.map(titulo => {
                    const paso = element('li', titulo);
                    pasosReserva.append(paso);
                    return paso;
                });
                const crearEncabezadoReserva = (titulo: string): HTMLElement => {
                    const encabezado = element('h3', titulo);
                    encabezado.tabIndex = -1;
                    return encabezado;
                };
                const pasoMateria = element('section');
                pasoMateria.className = 'busqueda-docentes-paso';
                pasoMateria.append(crearEncabezadoReserva('1. Elegí la materia'));
                const materiaField = element('div');
                materiaField.className = 'field';
                const materiaLabel = element('label', 'Materia de la clase');
                const materiaSelect = element('select');
                materiaSelect.required = true;
                const materiaVacia = element('option', 'Elegí una materia');
                materiaVacia.value = '';
                materiaVacia.disabled = true;
                materiaVacia.selected = true;
                materiaSelect.append(materiaVacia, ...docente.materias.map(materia => {
                    const opcion = element('option', materia);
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
                modalidadSelect.append(modalidadVacia, presencialOption, virtualOption);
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
                    if (lugarDocente) {
                        const lugarLabel = element('label', 'Dónde será la clase');
                        const lugarSelect = element('select');
                        lugarSelect.required = true;
                        const lugarVacio = element('option', 'Elegí una ubicación');
                        lugarVacio.value = '';
                        lugarVacio.disabled = true;
                        lugarVacio.selected = true;
                        const lugarDelDocente = element('option', `En la dirección del docente: ${lugarDocente}`);
                        lugarDelDocente.value = 'docente';
                        const otroLugar = element('option', 'En otra dirección');
                        otroLugar.value = 'alumno';
                        lugarSelect.append(lugarVacio, lugarDelDocente, otroLugar);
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
                        lugarSelect.addEventListener('change', () => {
                            otraDireccion.hidden = lugarSelect.value !== 'alumno';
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
                formulario.append(modalidadField, ubicacionField);
                const pasoModalidad = element('section');
                pasoModalidad.className = 'busqueda-docentes-paso';
                pasoModalidad.hidden = true;
                pasoModalidad.append(crearEncabezadoReserva('6. Elegí modalidad y ubicación'));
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
                pasoHorarios.append(crearEncabezadoReserva('2. Elegí la duración de la clase'));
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
                pasoInicio.append(crearEncabezadoReserva('3. Elegí el día de inicio'));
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
                pasoRepeticion.append(crearEncabezadoReserva('4. Elegí la repetición'));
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
                const tituloResultados = crearEncabezadoReserva('5. Elegí un horario disponible');
                pasoResultados.append(volverFiltros, tituloResultados);

                const mostrarPasoReserva = (paso: number): void => {
                    const elementos = [pasoMateria, pasoHorarios, pasoInicio, pasoRepeticion];
                    elementos.forEach((elemento, indice) => { elemento.hidden = indice !== paso - 1; });
                    indicadoresPasosReserva.forEach((indicador, indice) => {
                        indicador.classList.toggle('completado', indice < paso - 1);
                        if (indice === paso - 1) indicador.setAttribute('aria-current', 'step');
                        else indicador.removeAttribute('aria-current');
                    });
                    pasosReserva.hidden = false;
                    pasoResultados.hidden = true;
                    pasoModalidad.hidden = true;
                    elementos[paso - 1]?.querySelector('h3')?.focus();
                };
                const mostrarResultadosReserva = (): void => {
                    pasosReserva.hidden = true;
                    pasoMateria.hidden = true;
                    pasoHorarios.hidden = true;
                    pasoInicio.hidden = true;
                    pasoRepeticion.hidden = true;
                    pasoResultados.hidden = false;
                    pasoModalidad.hidden = true;
                    tituloResultados.focus();
                };
                panel.append(
                    pasosReserva, pasoMateria, pasoHorarios, pasoInicio, pasoRepeticion,
                    pasoResultados, pasoModalidad,
                );

                let fechaFinReserva = fechaInicioMaxima;
                let fechaInicioInput: HTMLInputElement | undefined;
                let duracionSelect: HTMLSelectElement | undefined;
                let frecuenciaSelect: HTMLSelectElement | undefined;
                let repeticionesInput: HTMLInputElement | undefined;
                let sinFinInput: HTMLInputElement | undefined;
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

                    const duracionField = element('div');
                    duracionField.className = 'field';
                    const duracionLabel = element('label', 'Duración de cada encuentro');
                    duracionSelect = element('select');
                    duracionSelect.required = true;
                    duracionLabel.htmlFor = 'reserva-duracion';
                    duracionSelect.id = 'reserva-duracion';
                    for (let minutos = config.minimoMinutos; minutos <= config.maximoMinutos; minutos += config.pasoMinutos) {
                        const opcion = element('option', formatoDuracion(minutos));
                        opcion.value = String(minutos);
                        duracionSelect.append(opcion);
                    }
                    duracionField.append(duracionLabel, duracionSelect);
                    pasoHorarios.append(duracionField);
                    if (!tieneHorariosDocente) {
                        continuarHorarios.disabled = true;
                        pasoHorarios.append(element('p',
                            'Este docente todavía no tiene horarios disponibles cargados.'));
                    } else {
                        pasoHorarios.append(element('p',
                            'Los días y horarios disponibles del docente se muestran al final, después de elegir la fecha y la frecuencia.'));
                    }

                    const frecuenciaField = element('div');
                    frecuenciaField.className = 'field';
                    const frecuenciaLabel = element('label', 'Frecuencia');
                    frecuenciaSelect = element('select');
                    frecuenciaSelect.required = true;
                    frecuenciaLabel.htmlFor = 'reserva-frecuencia';
                    frecuenciaSelect.id = 'reserva-frecuencia';
                    for (const semanas of config.frecuenciasSemanas) {
                        const opcion = element('option', etiquetaFrecuencia(semanas));
                        opcion.value = String(semanas);
                        frecuenciaSelect.append(opcion);
                    }
                    frecuenciaField.append(frecuenciaLabel, frecuenciaSelect);

                    const repeticionesField = element('div');
                    repeticionesField.className = 'field';
                    const repeticionesLabel = element('label', 'Cantidad total de encuentros');
                    repeticionesInput = element('input');
                    repeticionesInput.type = 'number';
                    repeticionesInput.min = '1';
                    repeticionesInput.max = '2147483647';
                    repeticionesInput.step = '1';
                    repeticionesInput.value = '1';
                    repeticionesInput.required = true;
                    repeticionesLabel.htmlFor = 'reserva-repeticiones';
                    repeticionesInput.id = 'reserva-repeticiones';
                    repeticionesField.append(repeticionesLabel, repeticionesInput);

                    const sinFinField = element('div');
                    sinFinField.className = 'field';
                    sinFinInput = element('input');
                    sinFinInput.type = 'checkbox';
                    const sinFinLabel = element('label', 'Sin fecha de fin');
                    sinFinLabel.htmlFor = 'reserva-sin-fin';
                    sinFinInput.id = 'reserva-sin-fin';
                    sinFinField.append(sinFinInput, sinFinLabel);
                    sinFinInput.addEventListener('change', () => {
                        if (repeticionesInput) repeticionesInput.disabled = sinFinInput!.checked;
                    });
                    pasoInicio.append(fechaField);
                    camposRepeticion.append(frecuenciaField, repeticionesField, sinFinField);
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
                    estadoResultados.textContent = cantidadOpciones
                        ? `Hay ${cantidadOpciones} horarios disponibles en ${cantidadDiasDisponibles} días. Abrí un día para elegir.`
                        : 'No hay horarios libres para esa selección.';
                };
                const invalidarDisponibilidad = (): void => {
                    generacionDisponibilidad++;
                    buscarHorarios.disabled = false;
                    contextoSeleccionado = undefined;
                    resumen.replaceChildren();
                    resumen.hidden = true;
                    opciones.replaceChildren();
                    botonesReserva.length = 0;
                    estadoResultados.textContent = '';
                    mostrarEstadoReserva('');
                };
                const consultarDisponibilidad = async (): Promise<void> => {
                    if (!tieneHorariosDocente || !disponibilidad || !fechaInicioInput || !duracionSelect ||
                        !frecuenciaSelect || !repeticionesInput || !sinFinInput) return;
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
                    if (!frecuenciaSelect.checkValidity() || (!sinFinInput.checked && !repeticionesInput.checkValidity())) {
                        mostrarEstadoReserva('Revisá la frecuencia y la cantidad de encuentros.');
                        return;
                    }
                    const contexto: ContextoReserva = {
                        fechaInicio: fechaInicioInput.value,
                        duracionMinutos: Number(duracionSelect.value),
                        periodicidad: {
                            intervaloSemanas: Number(frecuenciaSelect.value),
                            repeticiones: sinFinInput.checked ? null : Number(repeticionesInput.value),
                        },
                    };
                    const generacion = ++generacionDisponibilidad;
                    buscarHorarios.disabled = true;
                    mostrarEstadoReserva('Buscando horarios libres…');
                    mostrarResultadosReserva();
                    estadoResultados.textContent = 'Buscando horarios disponibles…';
                    try {
                        const resultado = await buscarDocentesPorHorario(
                            disponibilidad, contexto.duracionMinutos, [materiaSelect.value],
                            contexto.periodicidad, contexto.fechaInicio,
                        );
                        if (!panel.isConnected || generacion !== generacionDisponibilidad) return;
                        const horariosDocente = resultado.docentes.find(resultadoDocente =>
                            resultadoDocente.usuario === docente.usuario);
                        if (!horariosDocente) {
                            contextoSeleccionado = contexto;
                            actualizarResumen(contexto);
                            opciones.replaceChildren();
                            estadoResultados.textContent = 'No hay horarios libres para esa selección.';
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
                            estadoResultados.textContent = mensaje;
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
                            disponibilidadPendiente ?? '0'.repeat(336),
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
                for (const control of [fechaInicioInput, frecuenciaSelect, repeticionesInput, sinFinInput, materiaSelect]) {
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
                    if (presencial) {
                        const lugarSelect = formulario.querySelector<HTMLSelectElement>('select#reserva-lugar');
                        const direccionOtra = formulario.querySelector<HTMLInputElement>('#reserva-otra-direccion');
                        const lugarInput = formulario.querySelector<HTMLInputElement>('input#reserva-lugar');
                        if (lugarSelect && lugarSelect.value === 'docente') ubicacion = lugarDocente;
                        else if (direccionOtra && !direccionOtra.hidden) ubicacion = direccionOtra.value.trim();
                        else if (lugarInput && !lugarSelect) ubicacion = lugarInput.value.trim();
                        if (!ubicacion) {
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
                            progreso.dataset['paso'] = '1';
                            progreso.setAttribute('aria-busy', 'true');
                            const tituloProgreso = element('h2', 'Datos verificados');
                            tituloProgreso.id = 'reserva-exito-titulo';
                            const estadoProgreso = element('p', 'Preparando tu solicitud…');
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
                            const inicioProgreso = performance.now();
                            const esperar = (ms: number): Promise<void> =>
                                new Promise(resolve => window.setTimeout(resolve, ms));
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
                                await esperar(350);
                                actualizarPaso(2, 'Guardando la solicitud…', 'El servidor está registrando la clase y sus horarios.');
                                const creada = await reservarClase({...reserva, invitados});
                                const mensajeExito = invitados.length
                                    ? `Solicitud enviada. La clase está ${creada.estado}; ` +
                                        `se agregó${invitados.length === 1 ? '' : 'n'} ${invitados.length} amigo${invitados.length === 1 ? '' : 's'} ` +
                                        `como participante${invitados.length === 1 ? '' : 's'} pendiente${invitados.length === 1 ? '' : 's'}.`
                                    : `Solicitud enviada. La clase está ${creada.estado}.`;
                                const tiempoRestante = Math.max(0, 1500 - (performance.now() - inicioProgreso));
                                if (tiempoRestante) await esperar(tiempoRestante);
                                estadoReserva.textContent = mensajeExito;
                                actualizarPaso(3, '¡Solicitud enviada!', mensajeExito);
                                await esperar(800);
                                panelReserva = undefined;
                                solicitar.disabled = true;
                                progreso.close();
                                progreso.remove();
                                container.replaceChildren(...vistaAnterior);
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
            item.className = 'busqueda-docentes-resultado';
            const principal = element('div');
            principal.className = 'busqueda-docentes-resultado-principal';
            const encabezado = element('h3', nombreVisible(docente));
            const usuario = element('p', `@${docente.usuario}`);
            usuario.className = 'busqueda-docentes-usuario';
            principal.append(encabezado, usuario);
            const alcanzaDuracion = docente.duracionDisponibleMinutos >= contextoReserva.duracionMinutos;
            const detalleDuracion = element('p', alcanzaDuracion
                ? `Hasta ${formatoDuracion(docente.duracionDisponibleMinutos)} · Coincide con tu búsqueda`
                : `Máximo ${formatoDuracion(docente.duracionDisponibleMinutos)} · Menor que la duración elegida`);
            detalleDuracion.className = `duracion-disponibilidad ${alcanzaDuracion ? 'alcanza' : 'menor'}`;
            const verDocente = element('button', 'Ver horarios');
            verDocente.type = 'button';
            verDocente.className = 'primary';
            verDocente.onclick = () => mostrarDetalleDocente(
                docente, docente.disponibilidadCoincidente, docente.disponibilidadPendiente,
                contextoReserva,
            );
            item.append(principal, detalleDuracion, verDocente);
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
        resultadosStatus.textContent = '';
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
    sinFin.addEventListener('change', () => {
        repeticiones.disabled = sinFin.checked;
        if (!sinFin.checked && !repeticiones.value) repeticiones.value = '1';
        invalidarBusquedaHorario();
    });

    async function searchBySchedule(): Promise<void> {
        if (!grilla) return;
        const generation = ++generacionBusquedaHorario;
        const disponibilidad = grilla.valor();
        const duracionMinutos = Number(duracion.value);
        const materias = selectorMaterias.elegidas();
        const fechaInicioElegida = fechaInicio.value;
        const intervaloElegido = Number(frecuenciaSemanas.value);
        const repeticionesElegidas = sinFin.checked ? null : Number(repeticiones.value);
        horarioResults.replaceChildren();
        resultadosStatus.textContent = '';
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
        resultadosStatus.textContent = 'Buscando docentes con esos horarios…';
        horarioResultsTitle.focus();
        try {
            const response = await buscarDocentesPorHorario(
                disponibilidad, duracionMinutos, materias, periodicidad, fechaInicioElegida,
            );
            if (generation !== generacionBusquedaHorario || grilla.valor() !== disponibilidad ||
                Number(duracion.value) !== duracionMinutos || fechaInicio.value !== fechaInicioElegida ||
                Number(frecuenciaSemanas.value) !== intervaloElegido ||
                (sinFin.checked ? null : Number(repeticiones.value)) !== repeticionesElegidas) return;
            if (!response.docentes.length) {
                resultadosStatus.textContent = 'No hay docentes disponibles en los horarios marcados.';
                return;
            }
            resultadosStatus.textContent = `Se encontraron ${response.docentes.length} docentes compatibles.`;
            renderHorarioResults(response.docentes, {
                fechaInicio: fechaInicioElegida,
                duracionMinutos,
                periodicidad,
            });
        } catch (error) {
            resultadosStatus.textContent = error instanceof Error ? error.message : 'No se pudo completar la búsqueda por horario.';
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
        resultadosStatus.textContent = '';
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
            for (let minutos = config.minimoMinutos; minutos <= config.maximoMinutos; minutos += config.pasoMinutos) {
                const opcion = element('option', formatoDuracion(minutos));
                opcion.value = String(minutos);
                duracion.append(opcion);
            }
            frecuenciaSemanas.replaceChildren(...config.frecuenciasSemanas.map(semanas => {
                const opcion = element('option', etiquetaFrecuencia(semanas));
                opcion.value = String(semanas);
                return opcion;
            }));
            duracion.value = String(config.minimoMinutos);
            grilla = crearGrilla(undefined, {
                duracionMinutos: config.minimoMinutos,
                seleccionarBloques: true,
                duracionClaseConfig: config,
            });
            grillaContainer.replaceChildren(grilla.elemento);
            if (pasoBusquedaActual === 2 && !horarioSection.hidden) grilla.mostrar();
            accionesHorarios.insertBefore(grilla.limpiar, volverMateria);
            fechaInicio.disabled = false;
            elegirFecha.disabled = false;
            duracion.disabled = false;
            frecuenciaSemanas.disabled = false;
            repeticiones.disabled = false;
            sinFin.disabled = false;
            buscarHorario.disabled = false;
            continuarInicio.disabled = false;
            horarioStatus.textContent = '';
        } catch (error) {
            horarioStatus.textContent = error instanceof Error ? error.message : 'No se pudieron cargar las opciones de duración.';
        }
    }
}
