/* La pantalla de amigos del alumno: buscar a otros alumnos y pedirles amistad, responder las
   solicitudes recibidas, ver amigos y bloqueados. Las reglas las aplica el servidor (amistades.ts). */

import type {AlumnoAmistad, AlumnoBusqueda, AvisoAmistad, RespuestaAmistad} from '../backend/browser-contract.js';
import {avisosAmistad, borrarAmistad, buscarAlumnos, enviarSolicitudAmistad, listarAmistades, marcarAvisosVistos, responderAmistad} from './api.js';
import {crearBuscadorPorNombre, nombreVisible} from './buscador-nombre.js';
import {confirmAction} from './confirm.js';
import {element} from './dom.js';
import {crearTarjetaPersona} from './tarjeta-persona.js';
import type {Campanita, FuenteNotificaciones} from './notificaciones.js';

const mensajeDeError = (error: unknown, otro: string): string => error instanceof Error ? error.message : otro;

export type PestanaAmigos = 'buscar' | 'solicitudes' | 'amigos' | 'bloqueados';
/** pestana: la que se abre, por ejemplo al llegar desde una notificación (#67). */
export function crearAmistades(container: HTMLElement, opciones: {pestana?: PestanaAmigos} = {}): void {
    const status = element('p');
    status.setAttribute('role', 'status');
    status.dataset['temporal'] = ''; // el aviso de cada acción se borra solo (mensajes-temporales.ts)
    status.setAttribute('aria-live', 'polite');

    /* Un botón que hace algo con el servidor: se deshabilita mientras tanto, puede pedir
       confirmación antes y, si sale bien, vuelve a cargar las listas. */
    function boton(texto: string, accion: () => Promise<void>, exito: string,
        confirmacion?: Parameters<typeof confirmAction>[0]): HTMLButtonElement {
        const button = element('button', texto);
        button.type = 'button';
        button.onclick = async () => {
            if (confirmacion && !await confirmAction(confirmacion)) return;
            button.disabled = true;
            try {
                await accion();
                status.textContent = exito;
                await cargar();
            } catch (error) {
                status.textContent = mensajeDeError(error, 'No se pudo completar la acción.');
                button.disabled = false;
            }
        };
        return button;
    }

    function estadoDeshabilitado(texto: string): HTMLButtonElement {
        const button = element('button', texto);
        button.type = 'button';
        button.disabled = true;
        return button;
    }

    const buscador = crearBuscadorPorNombre<AlumnoBusqueda>({
        id: 'alumno',
        etiqueta: 'Nombre o usuario del alumno',
        buscar: async (q, limite) => (await buscarAlumnos(q, limite)).alumnos,
        nombreVisible,
        acciones: alumno => {
            const amistad = alumno.amistad;
            if (amistad?.estado === 'pendiente') {
                return [estadoDeshabilitado(amistad.enviadaPorMi ? 'Solicitud enviada' : 'Te envió una solicitud')];
            }
            if (amistad?.estado === 'aceptada') return [estadoDeshabilitado('Ya son amigos')];
            // sin solicitud previa, o rechazada: se puede (volver a) enviar
            const solicitar = element('button', 'Solicitar amistad');
            solicitar.type = 'button';
            solicitar.onclick = async () => {
                solicitar.disabled = true;
                try {
                    await enviarSolicitudAmistad(alumno.usuario);
                    buscador.actualizar({...alumno, amistad: {estado: 'pendiente', enviadaPorMi: true}});
                    status.textContent = `Le enviaste una solicitud a ${nombreVisible(alumno)}.`;
                } catch (error) {
                    status.textContent = mensajeDeError(error, 'No se pudo enviar la solicitud.');
                    solicitar.disabled = false;
                }
            };
            return [solicitar];
        },
        mensajes: {
            vacio: 'Escribí el nombre de un alumno para buscar.',
            buscando: 'Buscando alumnos…',
            sinResultados: 'No hay alumnos que coincidan con tu búsqueda.',
            elegido: 'Alumno seleccionado.',
            encontrados: cantidad => `Se encontraron ${cantidad} alumnos.`,
        },
    });

    const responder = (alumno: AlumnoAmistad, estado: RespuestaAmistad) => () => responderAmistad(alumno.usuario, estado);
    const secciones = {
        solicitudes: {
            titulo: 'Solicitudes de amistad', vacia: 'No tenés solicitudes pendientes.',
            acciones: (alumno: AlumnoAmistad) => [
                boton('Aceptar', responder(alumno, 'aceptada'), `Ahora sos amigo de ${nombreVisible(alumno)}.`),
                boton('Rechazar', responder(alumno, 'rechazada'), `Rechazaste la solicitud de ${nombreVisible(alumno)}.`),
                boton('Bloquear', responder(alumno, 'bloqueada'), `Bloqueaste a ${nombreVisible(alumno)}.`, {
                    title: 'Bloquear alumno', confirmText: 'Bloquear',
                    message: `${nombreVisible(alumno)} no va a poder volver a enviarte solicitudes ni encontrarte en la búsqueda.`,
                }),
            ],
        },
        amigos: {
            titulo: 'Mis amigos', vacia: 'Todavía no tenés amigos.',
            acciones: (alumno: AlumnoAmistad) => [
                boton('Eliminar amigo', () => borrarAmistad(alumno.usuario), `Eliminaste a ${nombreVisible(alumno)} de tus amigos.`, {
                    title: 'Eliminar amigo', confirmText: 'Eliminar',
                    message: `¿Eliminar a ${nombreVisible(alumno)} de tus amigos?`,
                }),
            ],
        },
        bloqueados: {
            titulo: 'Bloqueados', vacia: 'No bloqueaste a nadie.',
            acciones: (alumno: AlumnoAmistad) => [
                boton('Desbloquear', () => borrarAmistad(alumno.usuario), `Desbloqueaste a ${nombreVisible(alumno)}.`, {
                    title: 'Desbloquear alumno', confirmText: 'Desbloquear', danger: false,
                    message: `${nombreVisible(alumno)} va a poder encontrarte y enviarte solicitudes de nuevo.`,
                }),
            ],
        },
    };
    type Seccion = keyof typeof secciones;
    const nombresSecciones = Object.keys(secciones) as Seccion[];
    const listas = Object.fromEntries(nombresSecciones.map(nombre => {
        const lista = element('ul');
        lista.className = 'tarjetas-personas';
        return [nombre, lista];
    })) as Record<Seccion, HTMLUListElement>;

    async function cargar(): Promise<void> {
        try {
            const amistades = await listarAmistades();
            buscador.input.maxLength = amistades.largoBusqueda; // el mismo tope que valida el servidor
            for (const nombre of nombresSecciones) {
                const alumnos = amistades[nombre];
                const vacia = element('li', secciones[nombre].vacia);
                vacia.className = 'sin-resultados';
                listas[nombre].replaceChildren(...(alumnos.length ? alumnos.map(alumno => {
                    const item = element('li');
                    item.append(crearTarjetaPersona({...alumno, acciones: secciones[nombre].acciones(alumno)}));
                    return item;
                }) : [vacia]));
            }
        } catch (error) {
            status.textContent = mensajeDeError(error, 'No se pudieron cargar tus amistades.');
        }
    }

    const busqueda = element('section');
    busqueda.append(element('h2', 'Buscar alumnos'), ...buscador.elementos);

    const tablist = element('div');
    tablist.className = 'docente-pasos';
    tablist.setAttribute('role', 'tablist');
    tablist.setAttribute('aria-label', 'Amigos');

    const panelBusqueda = element('div');
    panelBusqueda.id = 'amigos-panel-buscar';
    panelBusqueda.setAttribute('role', 'tabpanel');
    panelBusqueda.append(busqueda);

    const panelSolicitudes = element('div');
    panelSolicitudes.id = 'amigos-panel-solicitudes';
    panelSolicitudes.setAttribute('role', 'tabpanel');
    panelSolicitudes.append(element('h2', secciones.solicitudes.titulo), listas.solicitudes);
    panelSolicitudes.hidden = true;

    const panelAmigos = element('div');
    panelAmigos.id = 'amigos-panel-amigos';
    panelAmigos.setAttribute('role', 'tabpanel');
    panelAmigos.append(element('h2', secciones.amigos.titulo), listas.amigos);
    panelAmigos.hidden = true;

    const panelBloqueados = element('div');
    panelBloqueados.id = 'amigos-panel-bloqueados';
    panelBloqueados.setAttribute('role', 'tabpanel');
    panelBloqueados.append(element('h2', secciones.bloqueados.titulo), listas.bloqueados);
    panelBloqueados.hidden = true;

    const tabs = [
        {label: 'Buscar', panel: panelBusqueda, nombre: 'buscar'},
        {label: 'Solicitudes', panel: panelSolicitudes, nombre: 'solicitudes'},
        {label: 'Mis amigos', panel: panelAmigos, nombre: 'amigos'},
        {label: 'Bloqueados', panel: panelBloqueados, nombre: 'bloqueados'},
    ] as const satisfies readonly {label: string; panel: HTMLDivElement; nombre: PestanaAmigos}[];
    tabs.forEach(({label, panel, nombre}, index) => {
        const tab = element('button', label);
        tab.type = 'button';
        tab.id = `amigos-tab-${index}`;
        tab.setAttribute('role', 'tab');
        tab.setAttribute('aria-controls', panel.id);
        tab.setAttribute('aria-selected', index === 0 ? 'true' : 'false');
        tab.onclick = () => {
            tablist.querySelectorAll('[role=tab]').forEach(control => control.setAttribute('aria-selected', 'false'));
            tab.setAttribute('aria-selected', 'true');
            panelBusqueda.hidden = panel !== panelBusqueda;
            panelSolicitudes.hidden = panel !== panelSolicitudes;
            panelAmigos.hidden = panel !== panelAmigos;
            panelBloqueados.hidden = panel !== panelBloqueados;
        };
        tablist.append(tab);
        if (nombre === opciones.pestana) tab.click();
    });

    container.replaceChildren(
        element('h1', 'Amigos'), status, tablist,
        panelBusqueda, panelSolicitudes, panelAmigos, panelBloqueados,
    );
    void cargar();
}

const avisos = {
    aceptada: 'aceptó tu solicitud de amistad.',
    rechazada: 'rechazó tu solicitud de amistad.',
    bloqueada: 'te bloqueó.',
} satisfies Record<RespuestaAmistad, string>;

const accionesNotificacion = [
    {estado: 'aceptada', icono: '✓', clase: 'accept', texto: 'Aceptar'},
    {estado: 'rechazada', icono: '✕', clase: 'reject', texto: 'Rechazar'},
    {estado: 'bloqueada', icono: '⊘', clase: 'block', texto: 'Bloquear'},
] as const satisfies readonly {estado: RespuestaAmistad; icono: string; clase: string; texto: string}[];

/** Las notificaciones del alumno: las solicitudes de amistad que recibió, para responderlas ahí
    mismo, y las respuestas a las que envió, que se marcan como vistas al cerrar el diálogo. */
/** irAAmigos: la pantalla de amigos en la pestaña de esa notificación, adonde lleva tocarla (#67): una
    solicitud recibida, a Solicitudes; una aceptada, a Mis amigos; rechazada o bloqueada, a Buscar. */
export function notificacionesAmistad(campanita: Campanita, status: HTMLElement, irAAmigos: (pestana: PestanaAmigos) => void): FuenteNotificaciones {
    let solicitudes: AlumnoAmistad[] = [];
    let respuestas: AvisoAmistad[] = [];

    function renderizarSolicitud(solicitud: AlumnoAmistad): HTMLLIElement {
        const item = element('li');
        item.className = 'notification-request';
        const name = campanita.enlace(nombreVisible(solicitud), () => irAAmigos('solicitudes'));
        name.classList.add('notification-name');
        const actions = element('div');
        actions.className = 'notification-actions';
        for (const {estado, icono, clase, texto} of accionesNotificacion) {
            const action = element('button', icono);
            action.type = 'button';
            action.className = `notification-action ${clase}`;
            action.setAttribute('aria-label', `${texto} solicitud de ${nombreVisible(solicitud)}`);
            action.title = texto;
            action.onclick = () => { void responderSolicitud(solicitud, estado, item); };
            actions.append(action);
        }
        item.append(name, actions);
        return item;
    }

    async function responderSolicitud(solicitud: AlumnoAmistad, estado: RespuestaAmistad, item: HTMLLIElement): Promise<void> {
        if (estado === 'bloqueada' && !await confirmAction({
            title: 'Bloquear alumno',
            confirmText: 'Bloquear',
            message: `${nombreVisible(solicitud)} no va a poder volver a enviarte solicitudes ni encontrarte en la búsqueda.`,
        })) return;
        const buttons = item.querySelectorAll<HTMLButtonElement>('button');
        buttons.forEach(action => { action.disabled = true; });
        campanita.informar('');
        try {
            await responderAmistad(solicitud.usuario, estado);
            solicitudes = solicitudes.filter(alumno => alumno.usuario !== solicitud.usuario);
            campanita.refrescar();
            if (estado === 'rechazada') campanita.informar(`Rechazaste la solicitud de ${nombreVisible(solicitud)}.`);
            if (estado === 'bloqueada') campanita.informar(`Bloqueaste a ${nombreVisible(solicitud)}.`);
        } catch (error) {
            campanita.informar(mensajeDeError(error, 'No se pudo responder la solicitud.'));
            buttons.forEach(action => { action.disabled = false; });
        }
    }

    return {
        async cargar() {
            const [amistades, avisos] = await Promise.all([listarAmistades(), avisosAmistad()]);
            solicitudes = amistades.solicitudes;
            respuestas = avisos.avisos;
        },
        hayNovedades: () => solicitudes.length > 0 || respuestas.length > 0,
        secciones() {
            const secciones: HTMLElement[] = [];
            if (solicitudes.length) {
                const section = element('section');
                section.append(element('h3', 'Solicitudes de amistad'));
                const list = element('ul');
                list.className = 'notification-list';
                list.append(...solicitudes.map(renderizarSolicitud));
                section.append(list);
                secciones.push(section);
            }
            if (respuestas.length) {
                const section = element('section');
                const list = element('ul');
                list.className = 'notification-list';
                list.append(...respuestas.map(aviso => {
                    const item = element('li');
                    item.append(campanita.enlace(`${nombreVisible(aviso)} ${avisos[aviso.estado]}`,
                        () => irAAmigos(aviso.estado === 'aceptada' ? 'amigos' : 'buscar')));
                    item.className = 'notification-response';
                    return item;
                }));
                section.append(list);
                secciones.push(section);
            }
            return secciones;
        },
        alCerrar() {
            const usuariosVistos = respuestas.map(aviso => aviso.usuario);
            if (!usuariosVistos.length) return;
            void marcarAvisosVistos(usuariosVistos).then(() => {
                const vistos = new Set(usuariosVistos);
                respuestas = respuestas.filter(aviso => !vistos.has(aviso.usuario));
                campanita.refrescar();
            }).catch(error => { status.textContent = mensajeDeError(error, 'No se pudieron marcar las notificaciones como vistas.'); });
        },
    };
}
