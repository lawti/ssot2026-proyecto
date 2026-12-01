import type {InvitacionClase, RespuestaInvitacionClase} from '../backend/browser-contract.js';
import {listarInvitacionesClase, responderInvitacionClase} from './api.js';
import {element} from './dom.js';

function resumen(invitacion: InvitacionClase): string {
    const fecha = new Intl.DateTimeFormat('es-AR', {dateStyle: 'full', timeZone: 'UTC'})
        .format(new Date(`${invitacion.fechaInicio}T00:00:00.000Z`));
    const repeticion = invitacion.repeticiones === null
        ? `cada ${invitacion.intervalo} semana${invitacion.intervalo === 1 ? '' : 's'}, sin fecha de fin`
        : `${invitacion.repeticiones} encuentro${invitacion.repeticiones === 1 ? '' : 's'}, cada ${invitacion.intervalo} semana${invitacion.intervalo === 1 ? '' : 's'}`;
    return `${invitacion.materia} · ${invitacion.docenteNombre} ${invitacion.docenteApellido} (@${invitacion.docenteUsuario}) · ${fecha}, ${invitacion.horaInicio.slice(0, 5)}–${invitacion.horaFin.slice(0, 5)} · ${repeticion}`;
}

function crearFila(
    invitacion: InvitacionClase,
    responder: (estado: RespuestaInvitacionClase, botones: HTMLButtonElement[]) => void,
): HTMLLIElement {
    const fila = element('li');
    fila.append(element('p', resumen(invitacion)));
    const acciones = element('div');
    acciones.className = 'actions';
    const aceptar = element('button', 'Aceptar');
    aceptar.type = 'button';
    aceptar.className = 'primary';
    const rechazar = element('button', 'Rechazar');
    rechazar.type = 'button';
    rechazar.className = 'danger';
    aceptar.onclick = () => responder('aceptado', [aceptar, rechazar]);
    rechazar.onclick = () => responder('rechazado', [aceptar, rechazar]);
    acciones.append(aceptar, rechazar);
    fila.append(acciones);
    return fila;
}

function textoError(error: unknown): string {
    return error instanceof Error ? error.message : 'No se pudieron procesar las invitaciones.';
}

export function crearInvitacionesClase(container: HTMLElement): void {
    const status = element('p');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    const lista = element('ul');
    lista.className = 'dependency-list';

    async function cargar(): Promise<boolean> {
        status.textContent = 'Cargando invitaciones…';
        try {
            const {invitaciones} = await listarInvitacionesClase();
            lista.replaceChildren(...(invitaciones.length
                ? invitaciones.map(invitacion => crearFila(invitacion, (estado, botones) => {
                    void responder(invitacion, estado, botones);
                }))
                : [element('li', 'No tenés invitaciones pendientes.')]));
            status.textContent = '';
            return true;
        } catch (error) {
            status.textContent = textoError(error);
            return false;
        }
    }

    async function responder(
        invitacion: InvitacionClase,
        estado: RespuestaInvitacionClase,
        botones: HTMLButtonElement[],
    ): Promise<void> {
        botones.forEach(boton => { boton.disabled = true; });
        status.textContent = 'Guardando tu respuesta…';
        try {
            await responderInvitacionClase(invitacion.clase, estado);
            botones[0]?.closest('li')?.remove();
            if (await cargar()) {
                status.textContent = estado === 'aceptado' ? 'Aceptaste la invitación.' : 'Rechazaste la invitación.';
            }
        } catch (error) {
            status.textContent = textoError(error);
            botones.forEach(boton => { boton.disabled = false; });
        }
    }

    container.replaceChildren(element('h1', 'Invitaciones a clases'), status, lista);
    void cargar();
}

/** Presenta las invitaciones pendientes al entrar y permite responder sin salir del aviso. */
export async function mostrarAvisosInvitacionClase(): Promise<void> {
    const dialog = document.querySelector<HTMLDialogElement>('#avisos-invitaciones-clase');
    const list = document.querySelector<HTMLUListElement>('#avisos-invitaciones-clase-list');
    const status = document.querySelector<HTMLElement>('#avisos-invitaciones-clase-status');
    const closeButton = document.querySelector<HTMLButtonElement>('#close-avisos-invitaciones-clase');
    const globalStatus = document.querySelector<HTMLElement>('#status');
    if (!dialog || !list || !status || !closeButton || !globalStatus) {
        throw new Error('No se encontró el diálogo de invitaciones a clases.');
    }

    try {
        const {invitaciones} = await listarInvitacionesClase();
        if (!invitaciones.length) return;
        let pendientes = [...invitaciones];
        const render = (): void => {
            list.replaceChildren(...pendientes.map(invitacion => crearFila(invitacion, (estado, botones) => {
                void (async () => {
                    botones.forEach(boton => { boton.disabled = true; });
                    status.textContent = 'Guardando tu respuesta…';
                    try {
                        await responderInvitacionClase(invitacion.clase, estado);
                        pendientes = pendientes.filter(item => item.clase !== invitacion.clase);
                        status.textContent = estado === 'aceptado' ? 'Aceptaste la invitación.' : 'Rechazaste la invitación.';
                        if (pendientes.length) render();
                        else list.replaceChildren(element('li', 'Ya respondiste todas las invitaciones.'));
                    } catch (error) {
                        status.textContent = textoError(error);
                        botones.forEach(boton => { boton.disabled = false; });
                    }
                })();
            })));
        };
        render();
        status.textContent = '';
        closeButton.onclick = () => dialog.close();
        dialog.showModal();
    } catch (error) {
        globalStatus.className = 'error';
        globalStatus.textContent = textoError(error);
    }
}
