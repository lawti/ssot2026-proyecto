/* El calendario semanal de "Mis clases" (issue #34): en qué horarios está ocupado el alumno. Muestra
   las clases aceptadas y las solicitudes pendientes; de cada fecha, si se canceló o si el alumno va
   a faltar. Las fechas salen de los horarios con fechas.ts, como en el resto del front. */

import type {AlumnoClase, AlumnoClaseCompanero} from '../backend/browser-contract.js';
import {element} from './dom.js';
import {hoy, proximasFechas, sumarDias} from './fechas.js';
import {elementoMateria} from './materia-libre.js';

export type EventoCalendario = {
    clase: string;
    materia: string;
    docente: string;
    fecha: string;
    /** 0 = lunes … 6 = domingo */
    dia: number;
    inicioMinutos: number;
    finMinutos: number;
    tipo: 'aceptada' | 'pendiente';
    /** una solicitud compartida que espera a amigos invitados: el docente todavía no la ve (#56) */
    esperandoAmigos: boolean;
    /** cancelada: esa fecha no se da; falta: el alumno avisó que no va */
    fechaEstado: 'normal' | 'cancelada' | 'falta';
    /** columna dentro del día, para los eventos que se pisan, y cuántas hay */
    carril: number;
    carriles: number;
};

/* Los amigos invitados a una solicitud que todavía no respondieron. Mientras haya alguno, el docente no
   la ve (grupoArmado en clases-docentes.ts): no se puede mandar sin ellos y la invitación no vence. */
export const invitadosSinResponder = (clase: AlumnoClase): AlumnoClaseCompanero[] =>
    clase.estado === 'pendiente' ? clase.companeros.filter(companero => companero.estado === 'pendiente') : [];

const minutos = (hora: string): number => Number(hora.slice(0, 2)) * 60 + Number(hora.slice(3, 5));

/** El lunes de la semana de `fecha` (YYYY-MM-DD). */
export function lunesDe(fecha: string): string {
    const dia = (new Date(`${fecha}T00:00:00Z`).getUTCDay() + 6) % 7;
    return sumarDias(fecha, -dia);
}

/** Los eventos de la semana que empieza el lunes `lunes`, ordenados y con su carril si se pisan. */
export function eventosDeLaSemana(clases: readonly AlumnoClase[], lunes: string): EventoCalendario[] {
    const domingo = sumarDias(lunes, 6);
    const eventos: Omit<EventoCalendario, 'carril' | 'carriles'>[] = [];
    for (const clase of clases) {
        if (clase.estado !== 'aceptada' && clase.estado !== 'pendiente') continue;
        for (const horario of clase.horarios) {
            // cada horario se repite cada una o más semanas: cae a lo sumo una vez por semana
            const [fecha] = proximasFechas(horario, lunes, 1);
            if (!fecha || fecha > domingo) continue;
            eventos.push({
                clase: clase.id,
                materia: clase.materia,
                docente: `${clase.docenteNombre} ${clase.docenteApellido}`,
                fecha,
                dia: (new Date(`${fecha}T00:00:00Z`).getUTCDay() + 6) % 7,
                inicioMinutos: minutos(horario.horaInicio),
                finMinutos: minutos(horario.horaFin),
                tipo: clase.estado,
                esperandoAmigos: invitadosSinResponder(clase).length > 0,
                fechaEstado: horario.cancelaciones.includes(fecha) ? 'cancelada'
                    : horario.ausencias.includes(fecha) ? 'falta' : 'normal',
            });
        }
    }
    eventos.sort((a, b) => a.dia - b.dia || a.inicioMinutos - b.inicioMinutos || a.finMinutos - b.finMinutos);
    // los que se pisan (un mismo día, horarios superpuestos) van uno al lado del otro
    const conCarril: EventoCalendario[] = [];
    let grupo: EventoCalendario[] = [];
    let finGrupo = -1;
    const cerrarGrupo = (): void => {
        const carriles = Math.max(1, ...grupo.map(evento => evento.carril + 1));
        for (const evento of grupo) conCarril.push({...evento, carriles});
        grupo = [];
    };
    for (const evento of eventos) {
        const previo = grupo[0];
        if (previo && (previo.dia !== evento.dia || evento.inicioMinutos >= finGrupo)) cerrarGrupo();
        if (!grupo.length) finGrupo = -1;
        const ocupados = new Set(grupo.filter(otro => otro.finMinutos > evento.inicioMinutos).map(otro => otro.carril));
        let carril = 0;
        while (ocupados.has(carril)) carril++;
        grupo.push({...evento, carril, carriles: 1});
        finGrupo = Math.max(finGrupo, evento.finMinutos);
    }
    if (grupo.length) cerrarGrupo();
    return conCarril;
}

const diasSemana = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
const formatoDia = new Intl.DateTimeFormat('es-AR', {day: 'numeric', month: 'short', timeZone: 'UTC'});
const formatoSemana = new Intl.DateTimeFormat('es-AR', {day: 'numeric', month: 'long', timeZone: 'UTC'});
const fechaUtc = (fecha: string): Date => new Date(`${fecha}T00:00:00Z`);
const hora = (total: number): string => `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
const pixelesPorHora = 60;
// cada línea de texto de un evento (font-size .75rem, line-height 1.25) y el relleno de arriba y abajo
const pixelesPorLinea = 15;
const rellenoEvento = 8;

/** Las horas que muestra la grilla: de una hora antes de la primera clase a una después de la última,
    y al menos `minimoHoras` (una sola clase no queda apretada en una franja); sin clases, una tarde típica. */
export function franjaVisible(eventos: readonly Pick<EventoCalendario, 'inicioMinutos' | 'finMinutos'>[], minimoHoras = 6): {desde: number; hasta: number} {
    if (!eventos.length) return {desde: 8 * 60, hasta: 20 * 60};
    let desde = Math.max(0, Math.floor(Math.min(...eventos.map(evento => evento.inicioMinutos)) / 60) * 60 - 60);
    let hasta = Math.min(24 * 60, Math.ceil(Math.max(...eventos.map(evento => evento.finMinutos)) / 60) * 60 + 60);
    // si no llega al mínimo, se agranda hacia los dos lados sin salirse del día
    while (hasta - desde < minimoHoras * 60) {
        if (desde > 0) desde -= 60;
        if (hasta - desde < minimoHoras * 60 && hasta < 24 * 60) hasta += 60;
        if (desde === 0 && hasta === 24 * 60) break;
    }
    return {desde, hasta};
}

/** Cuántas líneas entran en un evento de esa duración: con lo que no entra se arma una versión corta. */
export const lineasQueEntran = (minutos: number): number =>
    Math.max(1, Math.floor((minutos / 60 * pixelesPorHora - rellenoEvento) / pixelesPorLinea));

/** El calendario: una semana con navegación. `mostrar` lo redibuja con las clases que se cargaron;
    `semana` arranca en la semana de esa fecha (por ejemplo, la de una clase recién pedida, #68). */
export function crearCalendarioClases(semana?: string): {elemento: HTMLElement; mostrar(clases: readonly AlumnoClase[]): void} {
    const elemento = element('section');
    elemento.className = 'calendario-clases';
    const navegacion = element('div');
    navegacion.className = 'calendario-navegacion';
    const anterior = element('button', '‹ Semana anterior');
    anterior.type = 'button';
    const actual = element('button', 'Esta semana');
    actual.type = 'button';
    const siguiente = element('button', 'Semana siguiente ›');
    siguiente.type = 'button';
    const titulo = element('h3');
    titulo.setAttribute('aria-live', 'polite');
    navegacion.append(anterior, actual, siguiente);
    const leyenda = element('p', 'Lleno: clase aceptada · punteado: solicitud pendiente · tachado: fecha cancelada · atenuado: vas a faltar');
    leyenda.className = 'muted calendario-leyenda';
    const grilla = element('div');
    grilla.className = 'calendario-grilla';
    elemento.append(titulo, navegacion, leyenda, grilla);

    let lunes = lunesDe(semana ?? hoy());
    let ultimas: readonly AlumnoClase[] = [];

    function dibujar(): void {
        titulo.textContent = `Semana del ${formatoSemana.format(fechaUtc(lunes))} al ${formatoSemana.format(fechaUtc(sumarDias(lunes, 6)))}`;
        const eventos = eventosDeLaSemana(ultimas, lunes);
        const {desde, hasta} = franjaVisible(eventos);
        const alto = (hasta - desde) / 60 * pixelesPorHora;
        grilla.style.setProperty('--hora', `${pixelesPorHora}px`);

        const horas = element('ol');
        horas.className = 'calendario-horas';
        horas.setAttribute('aria-hidden', 'true');
        horas.style.height = `${alto}px`;
        for (let minuto = desde; minuto < hasta; minuto += 60) horas.append(element('li', hora(minuto)));

        const dias = diasSemana.map((nombre, indice) => {
            const fecha = sumarDias(lunes, indice);
            const columna = element('section');
            columna.className = `calendario-dia${fecha === hoy() ? ' hoy' : ''}`;
            columna.append(element('h4', `${nombre} ${formatoDia.format(fechaUtc(fecha))}`));
            const lista = element('ol');
            lista.style.height = `${alto}px`;
            for (const evento of eventos.filter(otro => otro.dia === indice)) {
                const item = element('li');
                item.className = `calendario-evento ${evento.tipo} ${evento.fechaEstado}`;
                item.dataset['clase'] = evento.clase; // para resaltarla junto con la lista (#64)
                item.tabIndex = 0;
                item.style.top = `${(evento.inicioMinutos - desde) / 60 * pixelesPorHora}px`;
                item.style.height = `${(evento.finMinutos - evento.inicioMinutos) / 60 * pixelesPorHora}px`;
                item.style.left = `${evento.carril / evento.carriles * 100}%`;
                item.style.width = `${100 / evento.carriles}%`;
                const nota = evento.fechaEstado === 'cancelada' ? ' · cancelada'
                    : evento.fechaEstado === 'falta' ? ' · faltás' : evento.esperandoAmigos ? ' · esperando a tus amigos'
                    : evento.tipo === 'pendiente' ? ' · pendiente' : '';
                const horario = `${hora(evento.inicioMinutos)}–${hora(evento.finMinutos)}`;
                const materia = elementoMateria('strong', evento.materia);
                // el texto completo, al pasar el mouse y para los lectores de pantalla
                item.title = `${materia.textContent} · ${horario}${nota} · ${evento.docente}`;
                item.setAttribute('aria-label', item.title);
                /* cada línea entra entera o termina en "…"; si no entran las tres, primero se va el
                   docente, y en una clase muy corta queda una sola línea: la hora y la materia */
                const lineas = lineasQueEntran(evento.finMinutos - evento.inicioMinutos);
                if (lineas === 1) {
                    materia.prepend(`${hora(evento.inicioMinutos)} `);
                    item.classList.add('una-linea');
                    item.append(materia);
                } else {
                    // el estado ya lo dice el estilo (punteado, tachado, atenuado, con su leyenda); el texto, en el title
                    item.append(materia, element('span', horario));
                    if (lineas >= 3) item.append(element('span', evento.docente));
                }
                lista.append(item);
            }
            if (!lista.childElementCount) lista.setAttribute('aria-label', 'Sin clases');
            columna.append(lista);
            return columna;
        });
        grilla.replaceChildren(horas, ...dias);
        if (!eventos.length) grilla.append(element('p', 'No tenés clases ni solicitudes esta semana.'));
        ajustarEventos();
    }

    /* Ya dibujado, cada evento se mide: si lo que tiene no entra en su alto (una materia larga que ocupa
       dos líneas, una columna angosta), se saca lo último (el docente, después el horario) hasta que entre.
       Lo que queda se ve entero; el texto completo sigue en el title. */
    function ajustarEventos(): void {
        for (const evento of grilla.querySelectorAll<HTMLElement>('.calendario-evento')) {
            while (evento.childElementCount > 1 && evento.scrollHeight > evento.clientHeight + 1) evento.lastElementChild!.remove();
        }
    }
    // si cambia el ancho (otra ventana, el panel), se vuelve a dibujar para recuperar lo que ahora entra
    let anchoAnterior = 0;
    new ResizeObserver(([entrada]) => {
        const ancho = Math.round(entrada?.contentRect.width ?? 0);
        if (ancho && ancho !== anchoAnterior) {
            const primeraVez = anchoAnterior === 0;
            anchoAnterior = ancho;
            if (!primeraVez) dibujar(); else ajustarEventos();
        }
    }).observe(grilla);

    anterior.onclick = () => { lunes = sumarDias(lunes, -7); dibujar(); };
    siguiente.onclick = () => { lunes = sumarDias(lunes, 7); dibujar(); };
    actual.onclick = () => { lunes = lunesDe(hoy()); dibujar(); };
    dibujar();
    return {elemento, mostrar(clases) { ultimas = clases; dibujar(); }};
}
