import type {InvitacionClase, RespuestaInvitacionClase} from '../backend/browser-contract.js';
import {listarInvitacionesClase, responderInvitacionClase} from './api.js';
import {element} from './dom.js';
import {nombreMateria} from './materia-libre.js';
import type {Campanita, FuenteNotificaciones} from './notificaciones.js';

function resumen(invitacion: InvitacionClase): string {
    const fecha = new Intl.DateTimeFormat('es-AR', {dateStyle: 'full', timeZone: 'UTC'})
        .format(new Date(`${invitacion.fechaInicio}T00:00:00.000Z`));
    const repeticion = invitacion.repeticiones === null
        ? `cada ${invitacion.intervalo} semana${invitacion.intervalo === 1 ? '' : 's'}, sin fecha de fin`
        : `${invitacion.repeticiones} encuentro${invitacion.repeticiones === 1 ? '' : 's'}, cada ${invitacion.intervalo} semana${invitacion.intervalo === 1 ? '' : 's'}`;
    return `${nombreMateria(invitacion.materia)} · ${invitacion.docenteNombre} ${invitacion.docenteApellido} (@${invitacion.docenteUsuario}) · ${fecha}, ${invitacion.horaInicio.slice(0, 5)}–${invitacion.horaFin.slice(0, 5)} · ${repeticion}`;
}

function crearFila(
    invitacion: InvitacionClase,
    responder: (estado: RespuestaInvitacionClase, botones: HTMLButtonElement[]) => void,
    // en la campanita, el resumen lleva a la pantalla de invitaciones (#67)
    enlace?: (texto: string) => HTMLElement,
): HTMLLIElement {
    const fila = element('li');
    fila.append(enlace ? enlace(resumen(invitacion)) : element('p', resumen(invitacion)));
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
    status.dataset['temporal'] = ''; // el aviso de cada acción se borra solo (mensajes-temporales.ts)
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

/** Las invitaciones a clases en la campanita del alumno: aceptarlas o rechazarlas ahí mismo. */
export function notificacionesInvitacionesClase(campanita: Campanita, irAInvitaciones: () => void): FuenteNotificaciones {
    let pendientes: InvitacionClase[] = [];

    async function responder(invitacion: InvitacionClase, estado: RespuestaInvitacionClase, botones: HTMLButtonElement[]): Promise<void> {
        botones.forEach(boton => { boton.disabled = true; });
        campanita.informar('Guardando tu respuesta…');
        try {
            await responderInvitacionClase(invitacion.clase, estado);
            pendientes = pendientes.filter(item => item.clase !== invitacion.clase);
            campanita.refrescar();
            campanita.informar(estado === 'aceptado' ? 'Aceptaste la invitación.' : 'Rechazaste la invitación.');
        } catch (error) {
            campanita.informar(textoError(error));
            botones.forEach(boton => { boton.disabled = false; });
        }
    }

    return {
        async cargar() { pendientes = (await listarInvitacionesClase()).invitaciones; },
        hayNovedades: () => pendientes.length > 0,
        secciones() {
            if (!pendientes.length) return [];
            const section = element('section');
            section.append(element('h3', 'Invitaciones a clases'));
            const list = element('ul');
            list.className = 'notification-list';
            list.append(...pendientes.map(invitacion => crearFila(invitacion, (estado, botones) => {
                void responder(invitacion, estado, botones);
            }, texto => campanita.enlace(texto, irAInvitaciones))));
            section.append(list);
            return [section];
        },
    };
}
