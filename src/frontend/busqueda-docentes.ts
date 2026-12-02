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
const fechaPrimeraOcurrencia = (fechaInicio: string, dia: number): string => {
    const fecha = new Date(`${fechaInicio}T00:00:00.000Z`);
    const diaInicio = (fecha.getUTCDay() + 6) % 7;
    return sumarDiasIso(fechaInicio, (dia - diaInicio + 7) % 7);
};

export function crearBuscadorDocentes(container: HTMLElement): void {
    const heading = element('h1', 'Buscar docentes');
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
    const horarioSection = element('section');
    const horarioTitle = element('h2', 'Buscar por horario');
    const horarioForm = element('form');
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
    const intervaloField = element('div');
    intervaloField.className = 'field';
    const intervaloLabel = element('label', 'Repetir cada cuántas semanas');
    const intervaloSemanas = element('input');
    intervaloSemanas.type = 'number';
    intervaloSemanas.id = 'docente-interval-weeks';
    intervaloSemanas.name = 'intervaloSemanas';
    intervaloSemanas.min = '1';
    intervaloSemanas.max = '2147483647';
    intervaloSemanas.step = '1';
    intervaloSemanas.value = '1';
    intervaloSemanas.required = true;
    intervaloSemanas.disabled = true;
    intervaloLabel.htmlFor = intervaloSemanas.id;
    intervaloField.append(intervaloLabel, intervaloSemanas);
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
    horarioForm.append(
        selectorMaterias.elemento, fechaInicioField, duracionField, intervaloField,
        repeticionesField, sinFinField, grillaContainer, horarioActions,
    );
    horarioSection.append(horarioTitle, horarioForm, horarioStatus, horarioResultsTitle, horarioResults);
    function mostrarDetalleDocente(
        docente: DocenteBusqueda,
        disponibilidadCoincidente?: string,
        disponibilidadPendiente?: string,
        contextoReserva?: ContextoReserva,
    ): void {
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
            grilla = crearGrilla(disponibilidadCoincidente, disponibilidadPendiente === undefined
                ? {soloLectura: true}
                : {soloLectura: true, disponibilidadPendiente});
            detalle.append(grilla.elemento);
        }

        const acciones = element('div');
        acciones.className = 'actions';
        const solicitar = element('button', 'Solicitar clase');
        solicitar.type = 'button';
        solicitar.disabled = contextoReserva === undefined;
        if (contextoReserva === undefined) solicitar.title = 'Para reservar, primero buscá por horario.';
        acciones.append(solicitar);
        detalle.append(acciones);
        const estadoReserva = element('p');
        estadoReserva.setAttribute('role', 'status');
        estadoReserva.setAttribute('aria-live', 'polite');
        if (contextoReserva === undefined) {
            estadoReserva.textContent = 'Para reservar una clase, primero buscá por horario.';
        }
        detalle.append(estadoReserva);

        container.replaceChildren(detalle);
        grilla?.mostrar();

        if (contextoReserva) solicitar.addEventListener('click', () => { void abrirOpcionesReserva(); });

        let panelReserva: HTMLElement | undefined;
        async function abrirOpcionesReserva(): Promise<void> {
            if (!contextoReserva) return;
            if (panelReserva) {
                panelReserva.scrollIntoView({block: 'nearest'});
                return;
            }
            solicitar.disabled = true;
            estadoReserva.textContent = 'Cargando opciones de reserva…';
            const panel = element('section');
            panel.className = 'reserva-clase';
            panelReserva = panel;
            detalle.append(panel);
            panel.append(element('h2', 'Elegí una opción para reservar'));
            panel.append(element('p',
                `La clase dura ${formatoDuracion(contextoReserva.duracionMinutos)} y se repetirá ` +
                `${contextoReserva.periodicidad.intervaloSemanas === 1 ? 'cada semana' : `cada ${contextoReserva.periodicidad.intervaloSemanas} semanas`}` +
                `${contextoReserva.periodicidad.repeticiones === null ? ' sin fecha de fin.' : `, ${contextoReserva.periodicidad.repeticiones} veces.`}`));

            try {
                const {direccion} = await obtenerDireccionDocenteReserva(docente.usuario);
                if (!detalle.isConnected) return;
                const lugarDocente = direccion?.trim() || null;
                const formulario = element('form');
                formulario.addEventListener('submit', event => event.preventDefault());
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
                formulario.append(materiaField, modalidadField, ubicacionField);
                panel.append(formulario);

                const opciones = element('div');
                opciones.className = 'reserva-horarios';
                panel.append(element('h3', 'Fechas y horarios disponibles'), opciones);
                const seleccionInvitados = element('section');
                seleccionInvitados.className = 'reserva-invitaciones';
                seleccionInvitados.hidden = true;
                panel.append(seleccionInvitados);
                const bloques = contextoReserva.duracionMinutos / minutosPorSlot;
                let cantidadOpciones = 0;
                const botonesReserva: HTMLButtonElement[] = [];
                for (let dia = 0; dia < diasPorSemana; dia++) {
                    const fecha = fechaPrimeraOcurrencia(contextoReserva.fechaInicio, dia);
                    if (!fechaInicioMaxima || fecha > fechaInicioMaxima ||
                        fecha < contextoReserva.fechaInicio) continue;
                    let grupo: HTMLElement | undefined;
                    for (let inicio = 0; inicio + bloques <= slotsPorDia; inicio++) {
                        const indice = dia * slotsPorDia + inicio;
                        if (disponibilidadCoincidente?.slice(indice, indice + bloques) !== '1'.repeat(bloques)) continue;
                        if (!grupo) {
                            grupo = element('section');
                            grupo.append(element('h4', formatoFechaCompleta(fecha)));
                            opciones.append(grupo);
                        }
                        const fin = inicio + bloques;
                        const hayPendiente = disponibilidadPendiente?.slice(indice, indice + bloques).includes('1') ?? false;
                        const reservar = element('button',
                            `${formatoHora(inicio * minutosPorSlot)}–${formatoHora(fin * minutosPorSlot)} · Reservar${hayPendiente ? ' (hay una solicitud pendiente)' : ''}`);
                        reservar.type = 'button';
                        reservar.className = `reserva-horario${hayPendiente ? ' pendiente' : ''}`;
                        reservar.addEventListener('click', () => { void confirmarReserva(fecha, inicio); });
                        botonesReserva.push(reservar);
                        grupo.append(reservar);
                        cantidadOpciones++;
                    }
                }
                if (!cantidadOpciones) opciones.append(element('p', 'No hay inicios de clase disponibles para la duración elegida.'));
                const confirmarReserva = async (fecha: string, inicioBloque: number): Promise<void> => {
                    if (!formulario.reportValidity()) return;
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
                            estadoReserva.textContent = 'Indicá dónde será la clase presencial.';
                            return;
                        }
                    } else if (modalidadSelect.value !== 'virtual') {
                        estadoReserva.textContent = 'Elegí una modalidad para la clase.';
                        return;
                    }
                    botonesReserva.forEach(opcion => { opcion.disabled = true; });
                    estadoReserva.textContent = 'Cargando tus amigos…';
                    try {
                        const reserva = {
                            docenteUsuario: docente.usuario,
                            materia: materiaSelect.value,
                            fechaInicio: fecha,
                            horaInicio: formatoHora(inicioBloque * minutosPorSlot),
                            duracionMinutos: contextoReserva.duracionMinutos,
                            periodicidad: contextoReserva.periodicidad,
                            presencial,
                            ubicacion,
                        } satisfies ReservaClaseRequest;
                        const amistades = await listarAmistadesDisponibles(reserva);
                        if (!detalle.isConnected) return;

                        seleccionInvitados.replaceChildren(
                            element('h3', 'Invitá amigos a la clase'),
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
                                estadoReserva.textContent = seleccionados >= maximoInvitadosEnPantalla
                                    ? `Podés invitar hasta ${maximoInvitadosEnPantalla} amigos por clase.`
                                    : '';
                            };
                            for (const casilla of casillas) {
                                casilla.addEventListener('change', actualizarLimiteInvitados);
                            }
                        }
                        const resumenHorario = element('p',
                            `${formatoFechaCompleta(fecha)} · ${formatoHora(inicioBloque * minutosPorSlot)}–` +
                            `${formatoHora((inicioBloque + bloques) * minutosPorSlot)}`);
                        const accionesInvitados = element('div');
                        accionesInvitados.className = 'actions';
                        const volver = element('button', 'Volver a horarios');
                        volver.type = 'button';
                        volver.onclick = () => {
                            seleccionInvitados.hidden = true;
                            formulario.hidden = false;
                            opciones.hidden = false;
                            botonesReserva.forEach(opcion => { opcion.disabled = false; });
                            estadoReserva.textContent = '';
                        };
                        const enviar = element('button', 'Enviar solicitud');
                        enviar.type = 'button';
                        enviar.className = 'primary';
                        enviar.onclick = () => { void enviarSolicitud(); };
                        accionesInvitados.append(volver, enviar);
                        seleccionInvitados.append(resumenHorario, listaInvitados, accionesInvitados);
                        formulario.hidden = true;
                        opciones.hidden = true;
                        seleccionInvitados.hidden = false;
                        estadoReserva.textContent = '';

                        async function enviarSolicitud(): Promise<void> {
                            enviar.disabled = true;
                            volver.disabled = true;
                            estadoReserva.textContent = 'Enviando la solicitud…';
                            try {
                                const invitados = [...seleccionInvitados.querySelectorAll<HTMLInputElement>(
                                    'input[name="invitados"]:checked',
                                )].map(casilla => casilla.value);
                                const creada = await reservarClase({...reserva, invitados});
                                estadoReserva.textContent = invitados.length
                                    ? `Solicitud enviada. La clase está ${creada.estado}; ` +
                                        `se agregó${invitados.length === 1 ? '' : 'n'} ${invitados.length} amigo${invitados.length === 1 ? '' : 's'} ` +
                                        `como participante${invitados.length === 1 ? '' : 's'} pendiente${invitados.length === 1 ? '' : 's'}.`
                                    : `Solicitud enviada. La clase está ${creada.estado}.`;
                                panel.remove();
                                panelReserva = undefined;
                                solicitar.disabled = true;
                            } catch (error) {
                                estadoReserva.textContent = error instanceof Error
                                    ? error.message : 'No se pudo enviar la solicitud de clase.';
                                enviar.disabled = false;
                                volver.disabled = false;
                            }
                        }
                    } catch (error) {
                        estadoReserva.textContent = error instanceof Error
                            ? error.message : 'No se pudieron cargar tus amigos.';
                        botonesReserva.forEach(opcion => { opcion.disabled = false; });
                    }
                };
                estadoReserva.textContent = '';
            } catch (error) {
                if (detalle.isConnected) {
                    estadoReserva.textContent = error instanceof Error
                        ? error.message : 'No se pudieron cargar las opciones de reserva.';
                    panel.remove();
                    panelReserva = undefined;
                }
            } finally {
                if (detalle.isConnected) solicitar.disabled = false;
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
            const detalleDuracion = element('span', alcanzaDuracion
                ? `Duración de clase: ${formatoDuracion(docente.duracionDisponibleMinutos)} (alcanza lo elegido)`
                : `Duración máxima: ${formatoDuracion(docente.duracionDisponibleMinutos)} (menor a lo elegido)`);
            detalleDuracion.className = `duracion-disponibilidad ${alcanzaDuracion ? 'alcanza' : 'menor'}`;
            const encabezado = element('h3', nombreVisible(docente));
            encabezado.append(document.createTextNode(' — '), detalleDuracion);
            item.append(encabezado);
            const verDocente = element('button', 'Ver docente');
            verDocente.type = 'button';
            verDocente.onclick = () => mostrarDetalleDocente(
                docente, docente.disponibilidadCoincidente, docente.disponibilidadPendiente,
                contextoReserva,
            );
            item.append(verDocente);
            return item;
        }));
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
    const invalidarBusquedaHorario = (): void => {
        generacionBusquedaHorario++;
        horarioResults.replaceChildren();
        horarioStatus.textContent = '';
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
    intervaloSemanas.addEventListener('input', invalidarBusquedaHorario);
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
        const intervaloElegido = Number(intervaloSemanas.value);
        const repeticionesElegidas = sinFin.checked ? null : Number(repeticiones.value);
        horarioResults.replaceChildren();
        if (!fechaInicioElegida || fechaInicioElegida < fechaInicioMinima || fechaInicioElegida > fechaInicioMaxima) {
            horarioStatus.textContent = 'Elegí una fecha de inicio válida dentro del calendario disponible.';
            elegirFecha.focus();
            return;
        }
        if (!intervaloSemanas.checkValidity()) {
            horarioStatus.textContent = 'Elegí un intervalo válido en semanas.';
            intervaloSemanas.focus();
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
        horarioStatus.textContent = 'Buscando docentes con esos horarios…';
        try {
            const response = await buscarDocentesPorHorario(
                disponibilidad, duracionMinutos, materias, periodicidad, fechaInicioElegida,
            );
            if (generation !== generacionBusquedaHorario || grilla.valor() !== disponibilidad ||
                Number(duracion.value) !== duracionMinutos || fechaInicio.value !== fechaInicioElegida ||
                Number(intervaloSemanas.value) !== intervaloElegido ||
                (sinFin.checked ? null : Number(repeticiones.value)) !== repeticionesElegidas) return;
            if (!response.docentes.length) {
                horarioStatus.textContent = 'No hay docentes disponibles en los horarios marcados.';
                return;
            }
            horarioStatus.textContent = `Se encontraron ${response.docentes.length} docentes compatibles.`;
            renderHorarioResults(response.docentes, {
                fechaInicio: fechaInicioElegida,
                duracionMinutos,
                periodicidad,
            });
        } catch (error) {
            horarioStatus.textContent = error instanceof Error ? error.message : 'No se pudo completar la búsqueda por horario.';
        } finally {
            buscarHorario.disabled = false;
        }
    }

    vistaBusqueda = [heading, ...buscador.elementos, horarioSection];
    container.replaceChildren(...vistaBusqueda);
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
            duracion.value = String(config.minimoMinutos);
            grilla = crearGrilla(undefined, {
                duracionMinutos: config.minimoMinutos,
                seleccionarBloques: true,
                duracionClaseConfig: config,
            });
            grillaContainer.replaceChildren(grilla.elemento);
            horarioActions.insertBefore(grilla.limpiar, buscarHorario);
            fechaInicio.disabled = false;
            elegirFecha.disabled = false;
            duracion.disabled = false;
            intervaloSemanas.disabled = false;
            repeticiones.disabled = false;
            sinFin.disabled = false;
            buscarHorario.disabled = false;
            horarioStatus.textContent = '';
        } catch (error) {
            horarioStatus.textContent = error instanceof Error ? error.message : 'No se pudieron cargar las opciones de duración.';
        }
    }
}
