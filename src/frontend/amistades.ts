/* La pantalla de amigos del alumno: buscar a otros alumnos y pedirles amistad, responder las
   solicitudes recibidas, ver amigos y bloqueados. Las reglas las aplica el servidor (amistades.ts). */

import type {AlumnoAmistad, AlumnoBusqueda, AvisoAmistad, RespuestaAmistad} from '../backend/browser-contract.js';
import {avisosAmistad, borrarAmistad, buscarAlumnos, enviarSolicitudAmistad, listarAmistades, marcarAvisosVistos, responderAmistad} from './api.js';
import {crearBuscadorPorNombre, nombreVisible} from './buscador-nombre.js';
import {confirmAction} from './confirm.js';
import {element} from './dom.js';

const mensajeDeError = (error: unknown, otro: string): string => error instanceof Error ? error.message : otro;

export function crearAmistades(container: HTMLElement): void {
    const status = element('p');
    status.setAttribute('role', 'status');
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
    const listas = Object.fromEntries(nombresSecciones.map(nombre => [nombre, element('ul')])) as Record<Seccion, HTMLUListElement>;

    async function cargar(): Promise<void> {
        try {
            const amistades = await listarAmistades();
            buscador.input.maxLength = amistades.largoBusqueda; // el mismo tope que valida el servidor
            for (const nombre of nombresSecciones) {
                const alumnos = amistades[nombre];
                listas[nombre].replaceChildren(...(alumnos.length ? alumnos.map(alumno => {
                    const item = element('li');
                    item.append(element('span', nombreVisible(alumno)), ...secciones[nombre].acciones(alumno));
                    return item;
                }) : [element('li', secciones[nombre].vacia)]));
            }
        } catch (error) {
            status.textContent = mensajeDeError(error, 'No se pudieron cargar tus amistades.');
        }
    }

    const busqueda = element('section');
    busqueda.append(element('h2', 'Buscar alumnos'), ...buscador.elementos);
    container.replaceChildren(element('h1', 'Amigos'), status, busqueda, ...nombresSecciones.map(nombre => {
        const section = element('section');
        section.className = 'amistades-lista';
        section.append(element('h2', secciones[nombre].titulo), listas[nombre]);
        return section;
    }));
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

const nombreConUsuario = (alumno: AlumnoAmistad): string => `${alumno.nombre} ${alumno.apellido} (${alumno.usuario})`;

export function crearNotificacionesAmistad(button: HTMLButtonElement, status: HTMLElement) {
    const dialog = document.querySelector<HTMLDialogElement>('#notifications-dialog')!;
    const contenido = document.querySelector<HTMLElement>('#notifications-content')!;
    const dialogStatus = document.querySelector<HTMLElement>('#notifications-status')!;
    let solicitudes: AlumnoAmistad[] = [];
    let respuestas: AvisoAmistad[] = [];

    function actualizarBoton(): void {
        const hayNotificaciones = solicitudes.length > 0 || respuestas.length > 0;
        button.classList.toggle('has-notifications', hayNotificaciones);
        button.setAttribute('aria-label', hayNotificaciones ? 'Notificaciones nuevas' : 'Notificaciones');
    }

    function renderizar(): void {
        if (!dialog.open) return;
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
                const item = element('li', `${nombreConUsuario(aviso)} ${avisos[aviso.estado]}`);
                item.className = 'notification-response';
                return item;
            }));
            section.append(list);
            secciones.push(section);
        }
        if (!secciones.length) secciones.push(element('p', 'No tienes notificaciones'));
        contenido.replaceChildren(...secciones);
    }

    function renderizarSolicitud(solicitud: AlumnoAmistad): HTMLLIElement {
        const item = element('li');
        item.className = 'notification-request';
        item.dataset['usuario'] = solicitud.usuario;
        const name = element('span', nombreConUsuario(solicitud));
        name.className = 'notification-name';
        const actions = element('div');
        actions.className = 'notification-actions';
        for (const {estado, icono, clase, texto} of accionesNotificacion) {
            const action = element('button', icono);
            action.type = 'button';
            action.className = `notification-action ${clase}`;
            action.dataset['estado'] = estado;
            action.setAttribute('aria-label', `${texto} solicitud de ${nombreConUsuario(solicitud)}`);
            action.title = texto;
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
        dialogStatus.textContent = '';
        try {
            await responderAmistad(solicitud.usuario, estado);
            solicitudes = solicitudes.filter(alumno => alumno.usuario !== solicitud.usuario);
            actualizarBoton();
            renderizar();
            if (estado === 'rechazada') dialogStatus.textContent = `Rechazaste la solicitud de ${nombreVisible(solicitud)}.`;
            if (estado === 'bloqueada') dialogStatus.textContent = `Bloqueaste a ${nombreVisible(solicitud)}.`;
        } catch (error) {
            dialogStatus.textContent = mensajeDeError(error, 'No se pudo responder la solicitud.');
            buttons.forEach(action => { action.disabled = false; });
        }
    }

    contenido.onclick = event => {
        if (!(event.target instanceof Element)) return;
        const action = event.target.closest<HTMLButtonElement>('.notification-action');
        const item = action?.closest<HTMLLIElement>('.notification-request');
        const solicitud = solicitudes.find(alumno => alumno.usuario === item?.dataset['usuario']);
        const opcion = accionesNotificacion.find(({estado}) => estado === action?.dataset['estado']);
        if (solicitud && item && opcion) void responderSolicitud(solicitud, opcion.estado, item);
    };

    async function actualizar(): Promise<void> {
        const [amistades, avisos] = await Promise.all([listarAmistades(), avisosAmistad()]);
        solicitudes = amistades.solicitudes;
        respuestas = avisos.avisos;
        actualizarBoton();
        renderizar();
    }

    function cerrarDesdeUsuario(): void {
        if (!dialog.open) return;
        const usuariosVistos = respuestas.map(aviso => aviso.usuario);
        dialog.close();
        if (usuariosVistos.length) {
            void marcarAvisosVistos(usuariosVistos).then(() => {
                const vistos = new Set(usuariosVistos);
                respuestas = respuestas.filter(aviso => !vistos.has(aviso.usuario));
                actualizarBoton();
            }).catch(error => { status.textContent = mensajeDeError(error, 'No se pudieron marcar las notificaciones como vistas.'); });
        }
    }

    dialog.querySelector<HTMLButtonElement>('.close-btn')!.onclick = cerrarDesdeUsuario;
    dialog.oncancel = event => {
        event.preventDefault();
        cerrarDesdeUsuario();
    };
    button.onclick = () => {
        if (button.hidden || dialog.open) return;
        contenido.replaceChildren();
        dialogStatus.textContent = 'Cargando notificaciones…';
        dialog.showModal();
        void actualizar().then(() => { dialogStatus.textContent = ''; }).catch(error => {
            dialogStatus.textContent = mensajeDeError(error, 'No se pudieron cargar las notificaciones.');
        });
    };

    actualizarBoton();
    return {
        actualizar,
        cerrar(): void {
            if (dialog.open) dialog.close();
        },
    };
}
