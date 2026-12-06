/* Las clases del alumno y los avisos de clases de la campanita. De una solicitud pendiente cualquiera
   de sus alumnos se puede bajar; nadie la retira para todos. A las repeticiones de una clase
   aceptada se puede faltar, una fecha o un rango, y volver a una fecha. Las reglas las aplica el
   servidor (clases-alumnos.ts, participaciones.ts y ausencias.ts). */

import type {AlumnoClase, AlumnoClaseHorario, AvisoClase, EstadoClase} from '../backend/browser-contract.js';
import {bajarseDeClase, faltarAClase, listarAvisosClase, listarClasesAlumno, marcarAvisosClaseVistos, volverAClase} from './api.js';
import {confirmAction} from './confirm.js';
import {element} from './dom.js';
import type {Campanita, FuenteNotificaciones} from './notificaciones.js';

const mensajeDeError = (error: unknown, otro: string): string => error instanceof Error ? error.message : otro;
const nombre = (persona: {nombre: string; apellido: string}): string => `${persona.nombre} ${persona.apellido}`;
// cuántas fechas próximas se muestran de una clase aceptada
const fechasVisibles = 8;
const DIA_MS = 86_400_000;

const formatoFecha = new Intl.DateTimeFormat('es-AR', {dateStyle: 'full', timeZone: 'UTC'});
const formatoFechaCorta = new Intl.DateTimeFormat('es-AR', {weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC'});
const fechaLarga = (fecha: string): string => formatoFecha.format(new Date(`${fecha}T00:00:00.000Z`));
const fechaCorta = (fecha: string): string => formatoFechaCorta.format(new Date(`${fecha}T00:00:00.000Z`));
// hoy como YYYY-MM-DD, en la fecha local de quien usa la página
function hoy(): string {
    const ahora = new Date();
    return new Date(Date.UTC(ahora.getFullYear(), ahora.getMonth(), ahora.getDate())).toISOString().slice(0, 10);
}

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

// las próximas fechas de un horario, desde hoy
function proximasFechas(horario: AlumnoClaseHorario, desde: string, cantidad: number): string[] {
    const inicio = Date.parse(`${horario.fechaInicio}T00:00:00Z`);
    const paso = horario.intervalo * 7 * DIA_MS;
    let indice = Math.max(0, Math.ceil((Date.parse(`${desde}T00:00:00Z`) - inicio) / paso));
    const fechas: string[] = [];
    while (fechas.length < cantidad && (horario.repeticiones === null || indice < horario.repeticiones)) {
        fechas.push(new Date(inicio + indice * paso).toISOString().slice(0, 10));
        indice++;
    }
    return fechas;
}

export function crearClasesAlumno(container: HTMLElement): void {
    const status = element('p');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    const aceptadas = element('ul');
    aceptadas.className = 'dependency-list';
    const solicitudes = element('ul');
    solicitudes.className = 'dependency-list';

    function datosDeClase(clase: AlumnoClase): HTMLElement[] {
        return [
            element('p', `${clase.materia} · ${nombre({nombre: clase.docenteNombre, apellido: clase.docenteApellido})} ` +
                `(@${clase.docenteUsuario}) · ${clase.presencial ? 'presencial' : 'virtual'}` +
                (clase.estado === 'aceptada' && clase.ubicacion ? ` · ${clase.ubicacion}` : '')),
            element('p', resumenHorarios(clase)),
            element('p', resumenCompaneros(clase)),
        ];
    }

    function crearSolicitud(clase: AlumnoClase): HTMLLIElement {
        const fila = element('li');
        fila.append(...datosDeClase(clase));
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

        // las próximas fechas: si va, si falta (con la opción de volver) o si se canceló
        const fechas = element('ul');
        const desde = hoy();
        for (const horario of clase.horarios) {
            for (const fecha of proximasFechas(horario, desde, fechasVisibles)) {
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

        // faltar a una fecha (desde = hasta) o a un rango
        const formulario = element('form');
        formulario.className = 'actions';
        const campoDesde = element('input');
        campoDesde.type = 'date';
        campoDesde.required = true;
        campoDesde.min = desde;
        campoDesde.value = desde;
        const campoHasta = element('input');
        campoHasta.type = 'date';
        campoHasta.required = true;
        campoHasta.min = desde;
        campoHasta.value = desde;
        // un solo día salvo que se elija otro hasta
        campoDesde.onchange = () => {
            if (!campoHasta.value || campoHasta.value < campoDesde.value) campoHasta.value = campoDesde.value;
            campoHasta.min = campoDesde.value;
        };
        const campoMotivo = element('input');
        campoMotivo.type = 'text';
        campoMotivo.maxLength = 200;
        campoMotivo.placeholder = 'Motivo (opcional)';
        const faltar = element('button', 'Faltar');
        faltar.type = 'submit';
        faltar.className = 'danger';
        const etiqueta = (texto: string, campo: HTMLInputElement): HTMLLabelElement => {
            const label = element('label', `${texto} `);
            label.append(campo);
            return label;
        };
        formulario.append(etiqueta('Faltar desde', campoDesde), etiqueta('hasta', campoHasta), campoMotivo, faltar);
        formulario.onsubmit = event => {
            event.preventDefault();
            void faltarA(clase, campoDesde.value, campoHasta.value, campoMotivo.value, faltar);
        };
        fila.append(formulario);
        return fila;
    }

    async function cargar(): Promise<boolean> {
        status.textContent = 'Cargando tus clases…';
        try {
            const {clases} = await listarClasesAlumno();
            const deEstado = (estado: AlumnoClase['estado']) => clases.filter(clase => clase.estado === estado);
            aceptadas.replaceChildren(...(deEstado('aceptada').length ? deEstado('aceptada').map(crearAceptada)
                : [element('li', 'No tenés clases aceptadas.')]));
            solicitudes.replaceChildren(...(deEstado('pendiente').length ? deEstado('pendiente').map(crearSolicitud)
                : [element('li', 'No tenés solicitudes de clase pendientes.')]));
            status.textContent = '';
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
            confirmText: 'Faltar',
            message: `Vas a faltar a ${clase.materia} ${rango}. La clase sigue para los demás; a ellos y al docente les llega ` +
                'un aviso. Si nadie más va a ir a una fecha, esa fecha se cancela.',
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

    container.replaceChildren(
        element('h1', 'Mis clases'), status,
        element('h2', 'Clases aceptadas'), aceptadas,
        element('h2', 'Solicitudes pendientes'), solicitudes,
    );
    void cargar();
}

const cierres: Partial<Record<EstadoClase, string>> = {
    retirada: ' La solicitud se quedó sin alumnos y se retiró.',
    rechazada: ' La solicitud se quedó sin alumnos y se cerró.',
};

/** El texto de un aviso, según quién lo lee: el alumno del aviso, otro alumno o el docente. */
export function textoAvisoClase(aviso: AvisoClase, esDocente: boolean): string {
    const tipo = aviso.estadoClase === 'pendiente' || aviso.motivo === 'baja' || aviso.motivo === 'choque' ? 'la solicitud' : 'la clase';
    const clase = esDocente ? `${tipo} de ${aviso.materia}`
        : `${tipo} de ${aviso.materia} con ${nombre({nombre: aviso.docenteNombre, apellido: aviso.docenteApellido})}`;
    const alumno = `${nombre({nombre: aviso.alumnoNombre, apellido: aviso.alumnoApellido})} (@${aviso.alumnoUsuario})`;
    const rango = aviso.desde === null || aviso.hasta === null ? ''
        : aviso.desde === aviso.hasta ? `el ${fechaLarga(aviso.desde)}` : `del ${fechaLarga(aviso.desde)} al ${fechaLarga(aviso.hasta)}`;
    switch (aviso.motivo) {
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
