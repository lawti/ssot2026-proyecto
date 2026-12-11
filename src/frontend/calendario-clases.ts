/* El calendario semanal de "Mis clases" (issue #34): en qué horarios está ocupado el alumno. Muestra
   las clases aceptadas y las solicitudes pendientes; de cada fecha, si se canceló o si el alumno va
   a faltar. Las fechas salen de los horarios con fechas.ts, como en el resto del front. */

import type {AlumnoClase, AlumnoClaseCompanero} from '../backend/browser-contract.js';
import {element} from './dom.js';
import {hoy, proximasFechas, sumarDias} from './fechas.js';
import {elementoMateria, nombreMateria} from './materia-libre.js';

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
    /** se pisa con otra clase de esa misma fecha a la que el alumno va (ni cancelada ni con falta) */
    conflicto: boolean;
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
    const eventos: Omit<EventoCalendario, 'carril' | 'carriles' | 'conflicto'>[] = [];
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
    /* un conflicto: dos clases a las que va, el mismo día, que se pisan. Una pendiente que se pisa con
       otra la pierde si aceptan la otra primero (resolverChoques en clases-docentes.ts) */
    const vaA = (evento: typeof eventos[number]): boolean => evento.fechaEstado === 'normal';
    const conConflicto = eventos.map(evento => ({...evento, conflicto: vaA(evento) && eventos.some(otro => otro !== evento &&
        vaA(otro) && otro.fecha === evento.fecha && otro.inicioMinutos < evento.finMinutos && evento.inicioMinutos < otro.finMinutos)}));
    // los que se pisan (un mismo día, horarios superpuestos) van uno al lado del otro
    const conCarril: EventoCalendario[] = [];
    let grupo: EventoCalendario[] = [];
    let finGrupo = -1;
    const cerrarGrupo = (): void => {
        const carriles = Math.max(1, ...grupo.map(evento => evento.carril + 1));
        for (const evento of grupo) conCarril.push({...evento, carriles});
        grupo = [];
    };
    for (const evento of conConflicto) {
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
const pixelesPorHora = 80;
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

/** Los eventos de un día en grupos de los que se pisan (en orden): una clase sola es un grupo de uno.
    Los que se pisan se dibujan como un solo bloque; uno al lado del otro no se leen en una columna angosta. */
export function agruparSolapados<T extends Pick<EventoCalendario, 'inicioMinutos' | 'finMinutos'>>(eventos: readonly T[]): T[][] {
    const grupos: T[][] = [];
    let finGrupo = -1;
    for (const evento of [...eventos].sort((a, b) => a.inicioMinutos - b.inicioMinutos || a.finMinutos - b.finMinutos)) {
        const actual = grupos.at(-1);
        if (actual && evento.inicioMinutos < finGrupo) actual.push(evento);
        else grupos.push([evento]);
        finGrupo = Math.max(actual && evento.inicioMinutos < finGrupo ? finGrupo : -1, evento.finMinutos);
    }
    return grupos;
}

/* Cada evento se ve según una categoría, con su color y su ícono (la leyenda las explica):
   confirmada, esperando respuesta, en conflicto, fecha cancelada o fecha a la que falta. */
export type CategoriaEvento = 'aceptada' | 'esperando' | 'conflicto' | 'cancelada' | 'falta';
export const categoriaDe = (evento: Pick<EventoCalendario, 'fechaEstado' | 'conflicto' | 'tipo'>): CategoriaEvento =>
    evento.fechaEstado !== 'normal' ? evento.fechaEstado
        : evento.conflicto ? 'conflicto' : evento.tipo === 'pendiente' ? 'esperando' : 'aceptada';
/** La de un bloque de clases que se pisan: el conflicto manda; si no, la de la primera que no es una fecha suelta. */
export const categoriaDeGrupo = (grupo: readonly Pick<EventoCalendario, 'fechaEstado' | 'conflicto' | 'tipo'>[]): CategoriaEvento => {
    const categorias = grupo.map(categoriaDe);
    return (['conflicto', 'aceptada', 'esperando', 'falta', 'cancelada'] as const).find(una => categorias.includes(una)) ?? 'aceptada';
};
const leyendas: Record<CategoriaEvento, string> = {
    aceptada: 'Confirmada', esperando: 'Esperando respuesta', conflicto: 'Se superpone con otra',
    cancelada: 'Fecha cancelada', falta: 'Vas a faltar',
};
// íconos de 16×16 dibujados con currentColor, así toman el color del texto de cada categoría
const trazo = 'fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"';
const iconos: Record<CategoriaEvento, string> = {
    aceptada: `<path d="M3 8.5l3.2 3.2L13 4.8" ${trazo}/>`,
    esperando: `<circle cx="8" cy="8" r="6.2" ${trazo}/><path d="M8 4.6V8l2.4 1.6" ${trazo}/>`,
    conflicto: `<path d="M8 1.8L14.8 13.8H1.2Z" ${trazo}/><path d="M8 6.2v3.4" ${trazo}/><circle cx="8" cy="11.7" r="1" fill="currentColor"/>`,
    cancelada: `<path d="M4 4l8 8M12 4l-8 8" ${trazo}/>`,
    falta: `<circle cx="8" cy="8" r="6.2" ${trazo}/><path d="M3.6 12.4l8.8-8.8" ${trazo}/>`,
};
export function iconoCategoria(categoria: CategoriaEvento): HTMLSpanElement {
    const icono = element('span');
    icono.className = 'calendario-icono';
    icono.setAttribute('aria-hidden', 'true');
    icono.innerHTML = `<svg viewBox="0 0 16 16" width="12" height="12">${iconos[categoria]}</svg>`;
    return icono;
}

const notaDeEstado = (evento: EventoCalendario): string =>
    evento.fechaEstado === 'cancelada' ? ' · cancelada'
        : evento.fechaEstado === 'falta' ? ' · faltás'
        : `${evento.conflicto ? ' · se superpone con otra clase' : ''}${evento.esperandoAmigos ? ' · esperando a tus amigos'
            : evento.tipo === 'pendiente' ? ' · esperando al docente' : ''}`;
const horarioDe = (inicio: number, fin: number): string => `${hora(inicio)}–${hora(fin)}`;
const ubicar = (item: HTMLElement, inicio: number, fin: number, desde: number): void => {
    item.style.top = `${(inicio - desde) / 60 * pixelesPorHora}px`;
    item.style.height = `${(fin - inicio) / 60 * pixelesPorHora}px`;
};
// el texto completo de una clase, para el title y los lectores de pantalla
const descripcion = (evento: EventoCalendario): string =>
    `${nombreMateria(evento.materia)} · ${horarioDe(evento.inicioMinutos, evento.finMinutos)}${notaDeEstado(evento)} · ${evento.docente}`;

function crearEvento(evento: EventoCalendario, desde: number): HTMLLIElement {
    const item = element('li');
    const categoria = categoriaDe(evento);
    item.className = `calendario-evento ${evento.tipo} ${evento.fechaEstado} ${categoria}`;
    item.dataset['clase'] = evento.clase; // para resaltarla junto con la lista (#64)
    item.tabIndex = 0;
    ubicar(item, evento.inicioMinutos, evento.finMinutos, desde);
    item.title = descripcion(evento);
    item.setAttribute('aria-label', item.title);
    const materia = elementoMateria('strong', evento.materia);
    materia.prepend(iconoCategoria(categoria));
    /* cada línea entra entera o termina en "…"; si no entran las tres, primero se va el docente, y en
       una clase muy corta queda una sola línea: la hora y la materia */
    if (lineasQueEntran(evento.finMinutos - evento.inicioMinutos) === 1) {
        materia.firstElementChild!.after(`${hora(evento.inicioMinutos)} `);
        item.classList.add('una-linea');
        item.append(materia);
    } else {
        // el estado ya lo dice el estilo (punteado, tachado, atenuado, con su leyenda); el texto, en el title
        item.append(materia, element('span', horarioDe(evento.inicioMinutos, evento.finMinutos)));
        if (lineasQueEntran(evento.finMinutos - evento.inicioMinutos) >= 3) item.append(element('span', evento.docente));
    }
    return item;
}

/* Varias clases que se pisan: un bloque con cuántas son, de cuándo a cuándo y qué materias; el detalle
   de cada una en el title. Se ve lleno si alguna está aceptada. data-clases tiene todas, para que el
   resaltado con la lista las marque juntas. */
function crearGrupo(grupo: readonly EventoCalendario[], desde: number): HTMLLIElement {
    const inicio = Math.min(...grupo.map(evento => evento.inicioMinutos));
    const fin = Math.max(...grupo.map(evento => evento.finMinutos));
    const item = element('li');
    const categoria = categoriaDeGrupo(grupo);
    item.className = `calendario-evento grupo ${grupo.some(evento => evento.tipo === 'aceptada') ? 'aceptada' : 'pendiente'} ${categoria}`;
    item.dataset['clases'] = grupo.map(evento => evento.clase).join(' ');
    item.tabIndex = 0;
    ubicar(item, inicio, fin, desde);
    item.title = `${grupo.length} clases a la vez:\n${grupo.map(descripcion).join('\n')}`;
    item.setAttribute('aria-label', item.title.replace(/\n/g, '; '));
    const materias = [...new Set(grupo.map(evento => nombreMateria(evento.materia)))].join(', ');
    if (lineasQueEntran(fin - inicio) === 1) {
        item.classList.add('una-linea');
        const titulo = element('strong', `${hora(inicio)} · ${grupo.length} clases`);
        titulo.prepend(iconoCategoria(categoria));
        item.append(titulo);
    } else {
        const titulo = element('strong', `${grupo.length} clases a la vez`);
        titulo.prepend(iconoCategoria(categoria));
        item.append(titulo, element('span', horarioDe(inicio, fin)), element('span', materias));
    }
    return item;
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
    const leyenda = element('ul');
    leyenda.className = 'calendario-leyenda';
    leyenda.setAttribute('aria-label', 'Referencias');
    for (const [categoria, texto] of Object.entries(leyendas) as [CategoriaEvento, string][]) {
        const muestra = element('span');
        muestra.className = `calendario-muestra ${categoria}`;
        muestra.append(iconoCategoria(categoria));
        const item = element('li');
        item.append(muestra, texto);
        leyenda.append(item);
    }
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
            for (const grupo of agruparSolapados(eventos.filter(otro => otro.dia === indice))) {
                lista.append(grupo.length === 1 ? crearEvento(grupo[0]!, desde) : crearGrupo(grupo, desde));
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
