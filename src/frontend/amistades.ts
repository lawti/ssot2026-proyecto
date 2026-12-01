/* La pantalla de amigos del alumno: buscar a otros alumnos y pedirles amistad, responder las
   solicitudes recibidas, ver amigos y bloqueados. Y los avisos de las respuestas a las solicitudes
   que envió, que se muestran una vez al entrar. Las reglas las aplica el servidor (amistades.ts). */

import type {AlumnoAmistad, AlumnoBusqueda, RespuestaAmistad} from '../backend/browser-contract.js';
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

/** Muestra una vez las respuestas a las solicitudes que envió el alumno. */
export async function mostrarAvisosAmistad(): Promise<void> {
    const dialog = document.querySelector<HTMLDialogElement>('#avisos-amistad');
    const list = document.querySelector<HTMLUListElement>('#avisos-amistad-list');
    const closeButton = document.querySelector<HTMLButtonElement>('#close-avisos-amistad');
    if (!dialog || !list || !closeButton) throw new Error('No se encontró el diálogo de avisos de amistad.');
    let respuesta;
    try { respuesta = await avisosAmistad(); } catch { return; } // sin avisos no se pierde nada: se piden la próxima vez
    if (!respuesta.avisos.length) return;
    list.replaceChildren(...respuesta.avisos.map(aviso => element('li', `${nombreVisible(aviso)} ${avisos[aviso.estado]}`)));
    const usuarios = respuesta.avisos.map(aviso => aviso.usuario);
    closeButton.onclick = () => dialog.close();
    await new Promise<void>(resolve => {
        dialog.onclose = () => {
            dialog.onclose = null;
            void marcarAvisosVistos(usuarios).catch(() => {}); // si falla, se vuelven a mostrar al entrar
            resolve();
        };
        dialog.showModal();
    });
}
