/* Las clases del alumno y los avisos de clases de la campanita. De una solicitud pendiente cualquiera
   de sus alumnos se puede bajar; nadie la retira para todos. A las repeticiones de una clase
   aceptada se puede faltar, una fecha o un rango, y volver a una fecha. Las reglas las aplica el
   servidor (clases-alumnos.ts, participaciones.ts y ausencias.ts). */

import type {AlumnoClase, AvisoClase, EstadoClase} from '../backend/browser-contract.js';
import {bajarseDeClase, faltarAClase, listarAvisosClase, listarClasesAlumno, marcarAvisosClaseVistos, obtenerDuracionClaseConfig, volverAClase} from './api.js';
import {confirmAction} from './confirm.js';
import {element} from './dom.js';
import {crearCalendarioClases, invitadosSinResponder} from './calendario-clases.js';
import {nombreMateria} from './materia-libre.js';
import {hoy, proximaFecha, proximasFechas, sumarDias} from './fechas.js';
import {enfocarDestino, type Campanita, type FuenteNotificaciones} from './notificaciones.js';

const mensajeDeError = (error: unknown, otro: string): string => error instanceof Error ? error.message : otro;
const nombre = (persona: {nombre: string; apellido: string}): string => `${persona.nombre} ${persona.apellido}`;

const formatoFecha = new Intl.DateTimeFormat('es-AR', {dateStyle: 'full', timeZone: 'UTC'});
const formatoFechaCorta = new Intl.DateTimeFormat('es-AR', {weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC'});
const fechaLarga = (fecha: string): string => formatoFecha.format(new Date(`${fecha}T00:00:00.000Z`));
const fechaCorta = (fecha: string): string => formatoFechaCorta.format(new Date(`${fecha}T00:00:00.000Z`));

function resumenHorarios(clase: AlumnoClase): string {
    return clase.horarios.map(horario => {
        const cada = `cada ${horario.intervalo} semana${horario.intervalo === 1 ? '' : 's'}`;
        const repeticion = horario.repeticiones === null ? `${cada}, sin fecha de fin`
            : `${horario.repeticiones} encuentro${horario.repeticiones === 1 ? '' : 's'}, ${cada}`;
        return `${fechaLarga(horario.fechaInicio)}, ${horario.horaInicio.slice(0, 5)}–${horario.horaFin.slice(0, 5)} · ${repeticion}`;
    }).join(' / ');
}

function resumenCompaneros(clase: AlumnoClase): string {
    if (!clase.companeros.length) return 'Sin otros alumnos.';
    return `Con ${clase.companeros.map(companero =>
        `${nombre(companero)}${companero.estado === 'pendiente' ? ' (invitado, sin responder)' : ''}`).join(', ')}.`;
}


/** Mis clases. `semana`: la fecha cuya semana muestra el calendario al entrar (#68); `buscarDocente`:
    lleva a la búsqueda, que desde la vista principal tiene que estar a mano. */
export type PestanaClasesAlumno = 'clases' | 'historial';
/** Adónde lleva un aviso de clase al alumno: las que siguen están en Clases; las terminadas, en Historial. */
export const destinoAvisoAlumno = (aviso: AvisoClase): {pestana: PestanaClasesAlumno; enfocar: string} => ({
    pestana: aviso.estadoClase === 'cerrada' || aviso.estadoClase === 'cancelada' ? 'historial' : 'clases',
    enfocar: aviso.clase,
});

/** pestana y enfocar: al llegar desde una notificación, la pestaña que se abre y la clase que se muestra. */
export function crearClasesAlumno(container: HTMLElement, opciones: {semana?: string; buscarDocente?: () => void;
    pestana?: PestanaClasesAlumno; enfocar?: string} = {}): void {
    const status = element('p');
    status.setAttribute('role', 'status');
    status.dataset['temporal'] = ''; // el aviso de cada acción se borra solo (mensajes-temporales.ts)
    status.setAttribute('aria-live', 'polite');
    const aceptadas = element('ul');
    aceptadas.className = 'dependency-list';
    const solicitudes = element('ul');
    solicitudes.className = 'dependency-list';
    const cerradas = element('ul');
    cerradas.className = 'dependency-list';
    let semanasVisibles = 2;
    /* A qué fechas se puede faltar: con repeticiones fijas, a todas las que quedan; sin fin, a las de
       las próximas semanasParaFaltar (unos tres meses). El servidor no pone horizonte a una fecha. */
    const semanasParaFaltar = 12;
    const maximoFechasParaFaltar = 100;
    const fechasParaFaltar = (horario: AlumnoClase['horarios'][number], desde: string): string[] => {
        const fechas = proximasFechas(horario, desde, maximoFechasParaFaltar);
        if (horario.repeticiones !== null) return fechas;
        const limite = sumarDias(desde, semanasParaFaltar * 7);
        return fechas.filter(fecha => fecha <= limite);
    };
    let filtroHistorial = 'todos';

    function datosDeClase(clase: AlumnoClase): HTMLElement[] {
        return [
            element('p', `${nombreMateria(clase.materia)} · ${nombre({nombre: clase.docenteNombre, apellido: clase.docenteApellido})} ` +
                `(@${clase.docenteUsuario}) · ${clase.presencial ? 'presencial' : 'virtual'}` +
                (clase.estado === 'aceptada' && clase.ubicacion ? ` · ${clase.ubicacion}` : '') +
                // en su lugar: la dirección llega cuando el docente acepta
                (clase.estado === 'pendiente' && clase.presencial && !clase.ubicacion ? ' · en el lugar del docente' : '')),
            element('p', resumenHorarios(clase)),
            element('p', resumenCompaneros(clase)),
        ];
    }

    function crearSolicitud(clase: AlumnoClase): HTMLLIElement {
        const fila = element('li');
        fila.append(...datosDeClase(clase));
        // a quién espera: a los amigos que no respondieron o, con el grupo armado, al docente
        const faltan = invitadosSinResponder(clase);
        const espera = element('p', faltan.length
            ? `Esperando que ${faltan.length === 1 ? 'responda' : 'respondan'} ${faltan.map(nombre).join(', ')}. ` +
                'El docente la va a ver cuando respondan todos los invitados.'
            : 'Esperando que el docente la acepte.');
        espera.className = 'muted';
        fila.append(espera);
        const acciones = element('div');
        acciones.className = 'actions';
        const bajarme = element('button', 'Bajarme');
        bajarme.type = 'button';
        bajarme.className = 'danger';
        bajarme.onclick = () => { void bajarse(clase, bajarme); };
        acciones.append(bajarme);
        fila.append(acciones);
        return fila;
    }

    function crearAceptada(clase: AlumnoClase): HTMLLIElement {
        const fila = element('li');
        fila.append(...datosDeClase(clase));

        const desde = hoy();
        // la próxima a la que va: sin las canceladas ni a las que falta, en cualquiera de sus horarios
        const [siguiente] = clase.horarios.flatMap(horario => {
            const fecha = proximaFecha(horario, desde, new Set([...horario.cancelaciones, ...horario.ausencias]));
            return fecha ? [{fecha, hora: horario.horaInicio.slice(0, 5)}] : [];
        }).sort((a, b) => `${a.fecha} ${a.hora}`.localeCompare(`${b.fecha} ${b.hora}`));
        if (siguiente) fila.append(element('p', `Próxima clase: ${fechaLarga(siguiente.fecha)}, ${siguiente.hora}`));

        // las próximas fechas: si va, si falta (con la opción de volver) o si se canceló
        const fechas = element('ul');
        const limite = sumarDias(desde, semanasVisibles * 7);
        for (const horario of clase.horarios) {
            // las de las próximas semanas, y más adelante las que falta, para poder volver a ellas
            for (const fecha of fechasParaFaltar(horario, desde)
                .filter(fecha => fecha <= limite || horario.ausencias.includes(fecha))) {
                const item = element('li');
                const texto = `${fechaCorta(fecha)}, ${horario.horaInicio.slice(0, 5)}`;
                if (horario.cancelaciones.includes(fecha)) {
                    item.textContent = `${texto} · cancelada`;
                } else if (horario.ausencias.includes(fecha)) {
                    item.append(document.createTextNode(`${texto} · no vas `));
                    const volver = element('button', 'Voy a ir');
                    volver.type = 'button';
                    volver.onclick = () => { void volverA(clase, fecha, volver); };
                    item.append(volver);
                } else {
                    item.textContent = `${texto} · vas`;
                }
                fechas.append(item);
            }
        }
        if (fechas.childElementCount) fila.append(element('p', 'Próximas fechas:'), fechas);

        const acciones = element('div');
        acciones.className = 'actions';
        const faltar = element('button', 'Faltar');
        faltar.type = 'button';
        faltar.className = 'danger';
        faltar.onclick = () => abrirDialogoFaltas(clase);
        acciones.append(faltar);
        fila.append(acciones);
        return fila;
    }

    function abrirDialogoFaltas(clase: AlumnoClase): void {
        const dialog = element('dialog');
        dialog.className = 'fecha-calendario-dialog';
        dialog.append(element('h2', `Faltar a ${clase.materia}`));
        const desde = hoy();
        const fechas = [...new Set(clase.horarios.flatMap(horario =>
            fechasParaFaltar(horario, desde)
                .filter(fecha => !horario.cancelaciones.includes(fecha) && !horario.ausencias.includes(fecha)),
        ))].sort();
        if (clase.horarios.some(horario => horario.repeticiones === null)) {
            dialog.append(element('p', `Como la clase no tiene fecha de fin, se muestran las próximas ${semanasParaFaltar} semanas.`));
        }
        const lista = element('div');
        lista.className = 'actions faltas-lista';
        if (!fechas.length) {
            lista.append(element('p', 'No quedan fechas a las que puedas faltar.'));
        } else {
            for (const fecha of fechas) {
                const boton = element('button', fechaLarga(fecha));
                boton.type = 'button';
                boton.className = 'danger';
                boton.onclick = () => {
                    dialog.close();
                    void faltarA(clase, fecha, fecha, '', boton);
                };
                lista.append(boton);
            }
        }
        const cerrar = element('button', 'Cerrar');
        cerrar.type = 'button';
        cerrar.onclick = () => dialog.close();
        dialog.append(lista, cerrar);
        document.body.append(dialog);
        dialog.showModal();
        dialog.addEventListener('close', () => dialog.remove(), {once: true});
    }

    async function cargar(): Promise<boolean> {
        status.textContent = 'Cargando tus clases…';
        try {
            const [{clases}, config] = await Promise.all([listarClasesAlumno(), obtenerDuracionClaseConfig()]);
            semanasVisibles = config.semanasVisibles;
            calendario.mostrar(clases);
            const deEstado = (estado: AlumnoClase['estado']) => clases.filter(clase => clase.estado === estado);
            // cada fila sabe de qué clase es, para resaltarla junto con el calendario (#64)
            const conClase = (crear: (clase: AlumnoClase) => HTMLLIElement) => (clase: AlumnoClase): HTMLLIElement => {
                const fila = crear(clase);
                fila.dataset['clase'] = clase.id;
                return fila;
            };
            aceptadas.replaceChildren(...(deEstado('aceptada').length ? deEstado('aceptada').map(conClase(crearAceptada))
                : [element('li', 'No tenés clases aceptadas.')]));
            solicitudes.replaceChildren(...(deEstado('pendiente').length ? deEstado('pendiente').map(conClase(crearSolicitud))
                : [element('li', 'No tenés solicitudes de clase pendientes.')]));
            const finalizadas = clases.filter(clase => clase.estado === 'cerrada' || clase.estado === 'cancelada');
            const finalizadasOrdenadas = [...finalizadas].sort((a, b) => {
                const ultima = (clase: AlumnoClase): string => clase.horarios.reduce((maxima, horario) => {
                    if (horario.repeticiones === null) return maxima;
                    const fin = sumarDias(horario.fechaInicio, (horario.repeticiones - 1) * horario.intervalo * 7);
                    return fin > maxima ? fin : maxima;
                }, '');
                return ultima(b).localeCompare(ultima(a));
            });
            const filtradas = finalizadasOrdenadas.filter(clase => filtroHistorial === 'todos' || clase.estado === filtroHistorial);
            cerradas.replaceChildren(...(filtradas.length
                ? filtradas.map(clase => {
                    const fila = element('li');
                    fila.dataset['clase'] = clase.id;
                    // la causa es un dato del SSOT (causa_cierre), no una frase del motivo
                    const porAusencia = clase.causaCierre === 'sin_alumnos';
                    fila.className = porAusencia
                        ? 'clase-historial-ausencia'
                        : clase.estado === 'cancelada' ? 'clase-historial-cancelada' : 'clase-historial-cerrada';
                    fila.append(element('p', porAusencia ? 'AUSENCIA ALUMNOS' : clase.estado === 'cancelada' ? 'CANCELADA' : 'TERMINADA'), ...datosDeClase(clase));
                    return fila;
                })
                : [element('li', 'No hay clases que coincidan con ese filtro.') ]));            status.textContent = '';
            return true;
        } catch (error) {
            status.textContent = mensajeDeError(error, 'No se pudieron cargar tus clases.');
            return false;
        }
    }

    async function bajarse(clase: AlumnoClase, boton: HTMLButtonElement): Promise<void> {
        const conOtros = clase.companeros.length > 0;
        if (!await confirmAction({
            title: 'Bajarte de la solicitud',
            confirmText: 'Bajarme',
            message: conOtros
                ? `Vas a dejar la solicitud de ${clase.materia}. Sigue para los demás alumnos; a ellos y al docente les llega un aviso.`
                : `Vas a dejar la solicitud de ${clase.materia}. Como no queda nadie más, la solicitud se retira y al docente le llega un aviso.`,
        })) return;
        boton.disabled = true;
        status.textContent = 'Guardando…';
        try {
            await bajarseDeClase(clase.id);
            if (await cargar()) status.textContent = `Te bajaste de la solicitud de ${clase.materia}.`;
        } catch (error) {
            status.textContent = mensajeDeError(error, 'No se pudo guardar la baja.');
            boton.disabled = false;
        }
    }

    async function faltarA(clase: AlumnoClase, desde: string, hasta: string, motivo: string, boton: HTMLButtonElement): Promise<void> {
        const rango = desde === hasta ? `el ${fechaLarga(desde)}` : `del ${fechaLarga(desde)} al ${fechaLarga(hasta)}`;
        if (!await confirmAction({
            title: 'Faltar a la clase',
            confirmText: 'Confirmar falta',
            danger: true,
            message: `Vas a faltar a ${clase.materia} ${rango}. Si cambiás de idea, podés volver con "Voy a ir". ` +
                'Pero si nadie más va a ir, esa fecha se cancela para todos y eso ya no se puede deshacer.',
        })) return;
        boton.disabled = true;
        status.textContent = 'Guardando…';
        try {
            const {fechas, canceladas} = await faltarAClase(clase.id, {desde, hasta, motivo: motivo.trim() || null});
            if (await cargar()) {
                status.textContent = `Vas a faltar a ${fechas.length} fecha${fechas.length === 1 ? '' : 's'} de ${clase.materia}.` +
                    (canceladas.length ? ` Como nadie más iba, se cancel${canceladas.length === 1 ? 'ó' : 'aron'}: ` +
                        `${canceladas.map(fechaCorta).join(', ')}.` : '');
            }
        } catch (error) {
            status.textContent = mensajeDeError(error, 'No se pudo guardar la ausencia.');
            boton.disabled = false;
        }
    }

    async function volverA(clase: AlumnoClase, fecha: string, boton: HTMLButtonElement): Promise<void> {
        boton.disabled = true;
        status.textContent = 'Guardando…';
        try {
            await volverAClase(clase.id, fecha);
            if (await cargar()) status.textContent = `Vas a ir a ${clase.materia} el ${fechaLarga(fecha)}.`;
        } catch (error) {
            status.textContent = mensajeDeError(error, 'No se pudo guardar.');
            boton.disabled = false;
        }
    }

    const tablist = element('div');
    tablist.className = 'docente-pasos';
    tablist.setAttribute('role', 'tablist');
    tablist.setAttribute('aria-label', 'Mis clases');
    const panelClases = element('div');
    const panelHistorial = element('div');
    const calendario = crearCalendarioClases(opciones.semana);
    panelHistorial.hidden = true;
    // el calendario y la lista son una sola pestaña, en dos columnas (#64)
    const tabs = [
        {label: 'Clases', panel: panelClases, id: 'alumno-clases-panel'},
        {label: 'Historial', panel: panelHistorial, id: 'alumno-historial-panel'},
    ];
    tabs.forEach(({label, panel, id}, index) => {
        const tab = element('button', label);
        tab.type = 'button';
        tab.id = `alumno-clases-tab-${index}`;
        tab.setAttribute('role', 'tab');
        tab.setAttribute('aria-controls', id);
        tab.onclick = () => {
            tablist.querySelectorAll('[role=tab]').forEach(control => control.setAttribute('aria-selected', 'false'));
            tab.setAttribute('aria-selected', 'true');
            panelClases.hidden = panel !== panelClases;
            panelHistorial.hidden = panel !== panelHistorial;
        };
        tab.setAttribute('aria-selected', index === 0 ? 'true' : 'false');
        tablist.append(tab);
        if (opciones.pestana === 'historial' && panel === panelHistorial) tab.click();
    });
    panelClases.id = 'alumno-clases-panel';
    panelClases.setAttribute('role', 'tabpanel');
    panelClases.className = 'mis-clases-columnas';
    const columnaCalendario = element('section');
    columnaCalendario.className = 'mis-clases-calendario';
    columnaCalendario.append(element('h2', 'Calendario'), calendario.elemento);
    const columnaLista = element('section');
    columnaLista.className = 'mis-clases-lista';
    columnaLista.append(element('h2', 'Clases aceptadas'), aceptadas, element('h2', 'Solicitudes pendientes'), solicitudes);
    panelClases.append(columnaCalendario, columnaLista);
    /* Resaltado cruzado: al pasar el mouse o el foco por una clase, en el calendario o en la lista, se
       marca también su contraparte (data-clase en los dos lados). */
    // un bloque del calendario con varias clases que se pisan las nombra en data-clases
    const resaltar = (objetivo: EventTarget | null): void => {
        const origen = objetivo instanceof Element ? objetivo.closest<HTMLElement>('[data-clase], [data-clases]') : null;
        const ids = (origen?.dataset['clases'] ?? origen?.dataset['clase'] ?? '').split(' ').filter(Boolean);
        const marcar = new Set(ids.flatMap(id => [...panelClases.querySelectorAll(
            `[data-clase="${CSS.escape(id)}"], [data-clases~="${CSS.escape(id)}"]`)]));
        panelClases.querySelectorAll('.resaltada').forEach(otro => { if (!marcar.has(otro)) otro.classList.remove('resaltada'); });
        marcar.forEach(otro => otro.classList.add('resaltada'));
        llevarALaLista(origen, ids);
    };
    /* Desde el calendario, la clase de la lista de al lado se desplaza a la vista. Solo con las dos
       columnas lado a lado: apiladas, desplazar sacaría de la vista al calendario que se está mirando. */
    const ladoALado = window.matchMedia('(min-width: 901px)');
    const sinAnimacion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let ultimaLlevada = '';
    /* Lado a lado, las dos columnas ocupan lo que queda de ventana debajo del encabezado y cada una
       tiene su propio scroll (style.css): la rueda sobre el calendario mueve el calendario, sobre la
       lista mueve la lista, y la página queda quieta. El alto se recalcula si cambia la ventana o lo
       de arriba (un mensaje de estado, otra pestaña). Con poca altura, un mínimo, y la página se mueve. */
    const altoMinimoColumnas = 360;
    const ajustarAltoColumnas = (): void => {
        if (!panelClases.isConnected) {
            window.removeEventListener('resize', ajustarAltoColumnas);
            observador.disconnect();
            return;
        }
        if (!ladoALado.matches || panelClases.hidden) {
            panelClases.style.height = '';
            return;
        }
        const arribaEnLaPagina = panelClases.getBoundingClientRect().top + window.scrollY;
        panelClases.style.height = `${Math.max(altoMinimoColumnas, window.innerHeight - arribaEnLaPagina - 8)}px`;
    };
    const observador = new ResizeObserver(ajustarAltoColumnas);
    observador.observe(container);
    window.addEventListener('resize', ajustarAltoColumnas);
    requestAnimationFrame(ajustarAltoColumnas);
    const llevarALaLista = (origen: HTMLElement | null, ids: readonly string[]): void => {
        if (!origen) { ultimaLlevada = ''; return; }
        if (!columnaCalendario.contains(origen) || !ladoALado.matches) return;
        const clave = ids.join(' ');
        if (clave === ultimaLlevada) return;
        ultimaLlevada = clave;
        const fila = ids.map(id => columnaLista.querySelector<HTMLElement>(`[data-clase="${CSS.escape(id)}"]`)).find(Boolean);
        if (!fila) return;
        /* se desplaza solo la lista, que tiene su propio scroll al lado del calendario: scrollIntoView
           movería también la página, y con ella el calendario que está bajo el mouse */
        // lo que se ve de la lista: la caja, recortada por la ventana (arriba de todo, la lista empieza más abajo)
        const caja = columnaLista.getBoundingClientRect();
        const arriba = Math.max(caja.top, 0);
        const abajo = Math.min(caja.bottom, window.innerHeight);
        const destino = fila.getBoundingClientRect();
        const margen = 8;
        let desplazar = 0;
        if (destino.top < arriba || destino.height > abajo - arriba) desplazar = destino.top - arriba - margen;
        else if (destino.bottom > abajo) desplazar = destino.bottom - abajo + margen;
        if (desplazar) columnaLista.scrollBy({top: desplazar, behavior: sinAnimacion.matches ? 'auto' : 'smooth'});
    };
    panelClases.addEventListener('pointerover', event => resaltar(event.target));
    panelClases.addEventListener('pointerleave', () => resaltar(null));
    panelClases.addEventListener('focusin', event => resaltar(event.target));
    panelClases.addEventListener('focusout', event => { if (!panelClases.contains(event.relatedTarget as Node | null)) resaltar(null); });
    panelHistorial.id = 'alumno-historial-panel';
    panelHistorial.setAttribute('role', 'tabpanel');
    const filtroLabel = element('label', 'Mostrar ');
    const filtro = element('select');
    for (const [valor, texto] of [['todos', 'Todas'], ['cerrada', 'Terminadas'], ['cancelada', 'Canceladas']] as const) {
        const opcion = element('option', texto);
        opcion.value = valor;
        filtro.append(opcion);
    }
    filtro.onchange = () => {
        filtroHistorial = filtro.value;
        void cargar();
    };
    filtroLabel.append(filtro);
    panelHistorial.append(element('h2', 'Historial de clases'), filtroLabel, cerradas);
    const encabezado = element('div');
    encabezado.className = 'mis-clases-encabezado';
    encabezado.append(element('h1', 'Mis clases'));
    if (opciones.buscarDocente) {
        const buscar = element('button', 'Buscar docente');
        buscar.type = 'button';
        buscar.className = 'primary';
        buscar.onclick = opciones.buscarDocente;
        encabezado.append(buscar);
    }
    container.replaceChildren(encabezado, status, tablist, panelClases, panelHistorial);
    void cargar().then(cargadas => {
        const enfocar = opciones.enfocar;
        if (cargadas && enfocar) enfocarDestino(opciones.pestana === 'historial' ? panelHistorial : columnaLista, enfocar);
    });
}

const cierres: Partial<Record<EstadoClase, string>> = {
    retirada: ' La solicitud se quedó sin alumnos y se retiró.',
    rechazada: ' La solicitud se quedó sin alumnos y se cerró.',
};

function textoPrincipalAvisoClase(aviso: AvisoClase, esDocente: boolean): string {
    const tipo = aviso.estadoClase === 'pendiente' || aviso.motivo === 'baja' || aviso.motivo === 'choque' ? 'la solicitud' : 'la clase';
    const clase = esDocente ? `${tipo} de ${aviso.materia}`
        : `${tipo} de ${aviso.materia} con ${nombre({nombre: aviso.docenteNombre, apellido: aviso.docenteApellido})}`;
    const alumno = `${nombre({nombre: aviso.alumnoNombre, apellido: aviso.alumnoApellido})} (@${aviso.alumnoUsuario})`;
    const rango = aviso.desde === null || aviso.hasta === null ? ''
        : aviso.desde === aviso.hasta ? `el ${fechaLarga(aviso.desde)}` : `del ${fechaLarga(aviso.desde)} al ${fechaLarga(aviso.hasta)}`;
    switch (aviso.motivo) {
    case 'aceptacion':
        return `El docente aceptó ${clase}.`;
    case 'cancelacion':
        return `${nombre({nombre: aviso.docenteNombre, apellido: aviso.docenteApellido})} canceló ${tipo} de ${aviso.materia}.`;
    case 'cancelacion_puntual':
        return `Se canceló una fecha de ${clase} ${rango}.`;
    case 'asistencia':
        return `${alumno} volvió a confirmar que va a ir a ${clase} ${rango}.`;
    case 'solicitud':
        // la solicitud es la clase que se pide: no "una solicitud para la solicitud de…"
        return `${alumno} pidió una clase de ${aviso.materia}.`;
    case 'ausencia':
        return `${alumno} no va a ir a ${clase} ${rango}.`;
    case 'sin_alumnos':
        return `Nadie va a ir a ${clase} ${rango}: esa fecha se canceló.`;
    case 'choque':
        return aviso.paraMi
            ? `Saliste de ${clase} porque se aceptó otra clase tuya en ese horario.`
            : `${alumno} salió de ${clase} porque se aceptó otra clase suya en ese horario.` + (cierres[aviso.estadoClase] ?? '');
    case 'baja':
        return `${alumno} se bajó de ${clase}.` + (cierres[aviso.estadoClase] ?? '');
    }
}

function motivoCancelacionAviso(aviso: AvisoClase): string | null {
    if (aviso.motivo !== 'cancelacion' && aviso.motivo !== 'cancelacion_puntual') return null;
    const motivo = aviso.motivoCancelacion?.trim();
    return motivo || null;
}

/** El texto de un aviso, según quién lo lee: el alumno del aviso, otro alumno o el docente. */
export function textoAvisoClase(aviso: AvisoClase, esDocente: boolean): string {
    const principal = textoPrincipalAvisoClase(aviso, esDocente);
    const motivo = motivoCancelacionAviso(aviso);
    return motivo ? `${principal}\nMotivo: ${motivo}` : principal;
}

/** Los nodos de un aviso para la campanita: el motivo de cancelación va en nueva línea, con "Motivo" en negrita y el detalle en cursiva. */
export function contenidoAvisoClase(aviso: AvisoClase, esDocente: boolean): (string | Node)[] {
    const principal = textoPrincipalAvisoClase(aviso, esDocente);
    const motivo = motivoCancelacionAviso(aviso);
    if (!motivo) return [principal];
    return [principal, element('br'), element('strong', 'Motivo'), ': ', element('em', motivo)];
}

/** Los avisos de clases en la campanita; se marcan como vistos al cerrarla. */
/** irAClases: Mis clases del alumno o las clases del docente, en la pestaña de esa clase, adonde lleva
    tocar un aviso (#67). */
export function notificacionesAvisosClase(campanita: Campanita, status: HTMLElement, esDocente: boolean,
    irAClases: (aviso: AvisoClase) => void): FuenteNotificaciones {
    let avisos: AvisoClase[] = [];
    return {
        async cargar() { avisos = (await listarAvisosClase()).avisos; },
        hayNovedades: () => avisos.length > 0,
        secciones() {
            if (!avisos.length) return [];
            const section = element('section');
            section.append(element('h3', 'Cambios en clases'));
            const list = element('ul');
            list.className = 'notification-list';
            list.append(...avisos.map(aviso => {
                const item = element('li');
                item.append(campanita.enlace(contenidoAvisoClase(aviso, esDocente), () => irAClases(aviso)));
                item.className = 'notification-response';
                return item;
            }));
            section.append(list);
            return [section];
        },
        alCerrar() {
            const ids = avisos.map(aviso => aviso.id);
            if (!ids.length) return;
            void marcarAvisosClaseVistos(ids).then(() => {
                const vistos = new Set(ids);
                avisos = avisos.filter(aviso => !vistos.has(aviso.id));
                campanita.refrescar();
            }).catch((error: unknown) => {
                status.textContent = mensajeDeError(error, 'No se pudieron marcar los avisos como vistos.');
            });
        },
    };
}
