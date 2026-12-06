/* Las solicitudes de clase del alumno y los avisos de clases de la campanita. Cualquier alumno de
   una solicitud se puede bajar; nadie la retira para todos. Las reglas las aplica el servidor
   (clases-alumnos.ts y participaciones.ts). */

import type {AlumnoClase, AvisoClase, EstadoClase} from '../backend/browser-contract.js';
import {bajarseDeClase, listarAvisosClase, listarClasesAlumno, marcarAvisosClaseVistos} from './api.js';
import {confirmAction} from './confirm.js';
import {element} from './dom.js';
import type {Campanita, FuenteNotificaciones} from './notificaciones.js';

const mensajeDeError = (error: unknown, otro: string): string => error instanceof Error ? error.message : otro;
const nombre = (persona: {nombre: string; apellido: string}): string => `${persona.nombre} ${persona.apellido}`;

function resumenHorarios(clase: AlumnoClase): string {
    const formato = new Intl.DateTimeFormat('es-AR', {dateStyle: 'full', timeZone: 'UTC'});
    return clase.horarios.map(horario => {
        const fecha = formato.format(new Date(`${horario.fechaInicio}T00:00:00.000Z`));
        const cada = `cada ${horario.intervalo} semana${horario.intervalo === 1 ? '' : 's'}`;
        const repeticion = horario.repeticiones === null ? `${cada}, sin fecha de fin`
            : `${horario.repeticiones} encuentro${horario.repeticiones === 1 ? '' : 's'}, ${cada}`;
        return `${fecha}, ${horario.horaInicio.slice(0, 5)}–${horario.horaFin.slice(0, 5)} · ${repeticion}`;
    }).join(' / ');
}

function resumenCompaneros(clase: AlumnoClase): string {
    if (!clase.companeros.length) return 'Sin otros alumnos.';
    return `Con ${clase.companeros.map(companero =>
        `${nombre(companero)}${companero.estado === 'pendiente' ? ' (invitado, sin responder)' : ''}`).join(', ')}.`;
}

export function crearClasesAlumno(container: HTMLElement): void {
    const status = element('p');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    const lista = element('ul');
    lista.className = 'dependency-list';

    function crearFila(clase: AlumnoClase): HTMLLIElement {
        const fila = element('li');
        fila.append(
            element('p', `${clase.materia} · ${nombre({nombre: clase.docenteNombre, apellido: clase.docenteApellido})} ` +
                `(@${clase.docenteUsuario}) · ${clase.presencial ? 'presencial' : 'virtual'}`),
            element('p', resumenHorarios(clase)),
            element('p', resumenCompaneros(clase)),
        );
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

    async function cargar(): Promise<boolean> {
        status.textContent = 'Cargando tus solicitudes…';
        try {
            const {clases} = await listarClasesAlumno();
            lista.replaceChildren(...(clases.length ? clases.map(crearFila)
                : [element('li', 'No tenés solicitudes de clase pendientes.')]));
            status.textContent = '';
            return true;
        } catch (error) {
            status.textContent = mensajeDeError(error, 'No se pudieron cargar tus solicitudes.');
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

    container.replaceChildren(element('h1', 'Mis solicitudes de clase'), status, lista);
    void cargar();
}

const cierres: Partial<Record<EstadoClase, string>> = {
    retirada: ' La solicitud se quedó sin alumnos y se retiró.',
    rechazada: ' La solicitud se quedó sin alumnos y se cerró.',
};

/** El texto de un aviso, según quién lo lee: el alumno que salió, otro alumno o el docente. */
export function textoAvisoClase(aviso: AvisoClase, esDocente: boolean): string {
    const clase = esDocente ? `la solicitud de ${aviso.materia}`
        : `la clase de ${aviso.materia} con ${nombre({nombre: aviso.docenteNombre, apellido: aviso.docenteApellido})}`;
    const alumno = `${nombre({nombre: aviso.alumnoNombre, apellido: aviso.alumnoApellido})} (@${aviso.alumnoUsuario})`;
    const texto = aviso.paraMi
        ? `Saliste de ${clase} porque se aceptó otra clase tuya en ese horario.`
        : aviso.motivo === 'choque'
            ? `${alumno} salió de ${clase} porque se aceptó otra clase suya en ese horario.`
            : `${alumno} se bajó de ${clase}.`;
    // al alumno que salió no le importa cómo quedó la clase que dejó
    return texto + (aviso.paraMi ? '' : cierres[aviso.estadoClase] ?? '');
}

/** Los avisos de clases en la campanita; se marcan como vistos al cerrarla. */
export function notificacionesAvisosClase(campanita: Campanita, status: HTMLElement, esDocente: boolean): FuenteNotificaciones {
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
                const item = element('li', textoAvisoClase(aviso, esDocente));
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
