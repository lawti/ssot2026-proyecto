/* El editor del tipo disponibilidad (ver value-types.ts): un '0'/'1' por media hora de la semana,
   de lunes 00:00 a domingo 23:30. Se muestra como un resumen legible y se edita en un diálogo
   con la grilla semanal, pintando con el mouse, el dedo o el teclado. */

import {element} from './dom.js';
import type {DuracionClaseConfig} from '../backend/browser-contract.js';

const dias = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'] as const;
const diasLargos = ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo'] as const;
/* La forma de la disponibilidad, igual que en value-types.ts (el navegador no importa el back):
   test/disponibilidad.test.mjs verifica que coincidan. El resto del front las toma de acá. */
export const diasPorSemana = dias.length;
export const minutosPorSlot = 30;
export const slotsPorDia = 24 * 60 / minutosPorSlot;
export const largoDisponibilidad = diasPorSemana * slotsPorDia;
export const disponibilidadValida = (value: string): boolean => value.length === largoDisponibilidad && /^[01]*$/.test(value);
const primeraVisible = 8 * 60 / minutosPorSlot; // la grilla abre mostrando las 08:00

/** "HH:MM" a partir de los minutos desde las 00:00. */
export const formatoHora = (minutos: number): string =>
    `${String(Math.floor(minutos / 60)).padStart(2, '0')}:${String(minutos % 60).padStart(2, '0')}`;
const hora = (slot: number): string => formatoHora(slot * minutosPorSlot);
type OpcionesGrilla =
    | {duracionMinutos?: number; seleccionarBloques?: false; soloLectura?: boolean; disponibilidadPendiente?: string; disponibilidadConfirmada?: string; mensajeAyuda?: string}
    | {duracionMinutos: number; seleccionarBloques: true; duracionClaseConfig: DuracionClaseConfig; soloLectura?: false; mensajeAyuda?: string};

// las franjas de un día, como "09:00–13:00, 16:00–21:00"
function franjas(value: string, dia: number): string {
    const tramos: string[] = [];
    for (let slot = 0; slot < slotsPorDia; slot++) {
        if (value[dia * slotsPorDia + slot] !== '1') continue;
        const desde = slot;
        while (slot < slotsPorDia && value[dia * slotsPorDia + slot] === '1') slot++;
        tramos.push(`${hora(desde)}–${slot === slotsPorDia ? '24:00' : hora(slot)}`);
    }
    return tramos.join(', ');
}

// días consecutivos se abrevian como rango: "Lun–Vie", "Lun, Mié"
function listaDeDias(indices: readonly number[]): string {
    const partes: string[] = [];
    for (let i = 0; i < indices.length; i++) {
        let fin = i;
        while (fin + 1 < indices.length && indices[fin + 1] === indices[fin]! + 1) fin++;
        partes.push(fin - i >= 2 ? `${dias[indices[i]!]}–${dias[indices[fin]!]}` : indices.slice(i, fin + 1).map(d => dias[d]).join(', '));
        i = fin;
    }
    return partes.join(', ');
}

/** "Lun–Vie 16:00–21:00 · Sáb 09:00–13:00"; los días con las mismas franjas se agrupan. */
export function resumenDisponibilidad(value: string): string {
    const grupos = new Map<string, number[]>();
    dias.forEach((_, dia) => {
        const texto = franjas(value, dia);
        if (texto) grupos.set(texto, [...grupos.get(texto) ?? [], dia]);
    });
    return grupos.size ? [...grupos].map(([texto, indices]) => `${listaDeDias(indices)} ${texto}`).join(' · ') : 'Sin horarios';
}

/** La grilla semanal, para dibujar en la página o en el diálogo. `mostrar` la lleva a las 08:00
    y se llama cuando ya está visible (antes no tiene tamaño). Sin valor, arranca sin horarios. */
export function crearGrilla(value?: string | null, opciones: OpcionesGrilla = {}) {
    const marcados = [...(value?.length === largoDisponibilidad ? value : '0'.repeat(largoDisponibilidad))].map(bit => bit === '1');
    const seleccionarBloques = opciones.seleccionarBloques ?? false;
    const soloLectura = opciones.soloLectura ?? false;
    const disponibilidadPendiente = 'disponibilidadPendiente' in opciones ? opciones.disponibilidadPendiente : undefined;
    const disponibilidadConfirmada = 'disponibilidadConfirmada' in opciones ? opciones.disponibilidadConfirmada : undefined;
    if (disponibilidadPendiente !== undefined &&
        !disponibilidadValida(disponibilidadPendiente)) {
        throw new RangeError('La máscara de disponibilidad pendiente es inválida.');
    }
    if (disponibilidadConfirmada !== undefined && !disponibilidadValida(disponibilidadConfirmada)) {
        throw new RangeError('La máscara de disponibilidad confirmada es inválida.');
    }
    const pendientes = [...(disponibilidadPendiente ?? '0'.repeat(largoDisponibilidad))].map(bit => bit === '1');
    const confirmadas = [...(disponibilidadConfirmada ?? '0'.repeat(largoDisponibilidad))].map(bit => bit === '1');
    const ayuda = element('p', opciones.mensajeAyuda ?? (soloLectura
        ? disponibilidadConfirmada === undefined
            ? 'En verde se muestran los horarios compatibles; en amarillo, los que coinciden con una clase pendiente.'
            : 'La grilla muestra tus horarios disponibles y las clases pendientes o en curso.'
        : seleccionarBloques
        ? 'Cada casilla es un posible inicio. Hacé clic o arrastrá para marcar bloques de la duración elegida; el área clara muestra lo que se va a marcar. Con el teclado: flechas para moverte y espacio o Enter para marcar.'
        : 'Arrastrá de una esquina a la otra para marcar un bloque de días y horarios; si empezás sobre una celda marcada, el bloque se desmarca. Con el teclado: flechas y espacio.'));
    ayuda.className = 'muted';

    const tabla = element('table');
    tabla.className = 'disponibilidad-grilla';
    tabla.classList.toggle('solo-lectura', soloLectura);
    tabla.setAttribute('role', 'grid');
    tabla.tabIndex = soloLectura ? -1 : 0;
    const filaDias = tabla.createTHead().insertRow();
    filaDias.append(element('th'));
    for (const dia of dias) filaDias.append(element('th', dia));
    const cuerpo = tabla.createTBody();
    const celdas: HTMLTableCellElement[] = new Array(largoDisponibilidad);
    for (let slot = 0; slot < slotsPorDia; slot++) {
        const fila = cuerpo.insertRow();
        const etiqueta = element('th', (slot * minutosPorSlot) % 60 ? '' : hora(slot)); // solo las horas en punto
        etiqueta.scope = 'row';
        fila.append(etiqueta);
        dias.forEach((_, dia) => {
            const celda = fila.insertCell();
            const indice = dia * slotsPorDia + slot;
            celda.dataset['slot'] = String(indice);
            celda.setAttribute('role', 'gridcell');
            celda.setAttribute('aria-label', `${diasLargos[dia]} ${hora(slot)}${
                pendientes[indice] ? ', coincide con una clase pendiente' : confirmadas[indice] ? ', clase en curso' : ''}`);
            celda.classList.toggle('no-disponible', soloLectura && !marcados[indice]);
            celdas[indice] = celda;
        });
    }
    const pintar = (indice: number, valor: boolean) => {
        marcados[indice] = valor;
        celdas[indice]!.classList.toggle('marcada', valor);
        celdas[indice]!.setAttribute('aria-selected', String(valor));
    };
    marcados.forEach((valor, indice) => pintar(indice, valor));
    pendientes.forEach((valor, indice) => celdas[indice]!.classList.toggle('pendiente', valor));
    confirmadas.forEach((valor, indice) => celdas[indice]!.classList.toggle('confirmada', valor));

    let bloquesPorClase = opciones.seleccionarBloques
        ? bloquesDesdeMinutos(opciones.duracionMinutos, opciones.duracionClaseConfig) : 1;
    let arrastre: {ancla: number; hasta: number; valor: boolean} | undefined;
    const celdaEn = (target: EventTarget | null): HTMLTableCellElement | null =>
        target instanceof Element ? target.closest<HTMLTableCellElement>('td[data-slot]') : null;
    const inicioValido = (indice: number): boolean =>
        indice % slotsPorDia + bloquesPorClase <= slotsPorDia;
    const bloqueCompleto = (indice: number): boolean =>
        inicioValido(indice) && Array.from({length: bloquesPorClase}, (_, offset) => marcados[indice + offset]).every(Boolean);
    const casillasDelArrastre = (ancla: number, hasta: number): boolean[] => {
        const seleccionadas = new Array<boolean>(largoDisponibilidad).fill(false);
        const [d0, d1] = [Math.floor(ancla / slotsPorDia), Math.floor(hasta / slotsPorDia)].sort((a, b) => a - b) as [number, number];
        const [s0, s1] = [ancla % slotsPorDia, hasta % slotsPorDia].sort((a, b) => a - b) as [number, number];
        for (let dia = d0; dia <= d1; dia++) {
            for (let inicio = s0; inicio <= s1 && inicio + bloquesPorClase <= slotsPorDia; inicio++) {
                for (let offset = 0; offset < bloquesPorClase; offset++) {
                    seleccionadas[dia * slotsPorDia + inicio + offset] = true;
                }
            }
        }
        return seleccionadas;
    };
    const limpiarPrevisualizacion = () => celdas.forEach(celda => celda.classList.remove('previsualizacion'));
    const previsualizarArrastre = (hasta: number) => {
        if (!arrastre) return;
        arrastre.hasta = hasta;
        const seleccionadas = casillasDelArrastre(arrastre.ancla, hasta);
        celdas.forEach((celda, indice) => celda.classList.toggle('previsualizacion', seleccionadas[indice]!));
    };
    const previsualizarInicio = (inicio: number) => {
        limpiarPrevisualizacion();
        if (!inicioValido(inicio)) return;
        const seleccionadas = casillasDelArrastre(inicio, inicio);
        celdas.forEach((celda, indice) => celda.classList.toggle('previsualizacion', seleccionadas[indice]!));
    };
    const aplicarSeleccion = (ancla: number, hasta: number, valor: boolean) => {
        casillasDelArrastre(ancla, hasta).forEach((seleccionada, indice) => {
            if (seleccionada) pintar(indice, valor);
        });
    };
    const soltar = (confirmar: boolean) => {
        if (!arrastre) return;
        if (confirmar) aplicarSeleccion(arrastre.ancla, arrastre.hasta, arrastre.valor);
        arrastre = undefined;
        tabla.classList.remove('borrando');
        limpiarPrevisualizacion();
    };
    let enFoco = primeraVisible;
    if (!soloLectura) {
        tabla.onpointerdown = event => {
            const celda = celdaEn(event.target);
            if (!celda) return;
            event.preventDefault();
            tabla.classList.add('con-puntero'); // con el mouse no se dibuja el foco del teclado (style.css)
            enFoco = Number(celda.dataset['slot']);
            if (!inicioValido(enFoco)) {
                limpiarPrevisualizacion();
                return;
            }
            arrastre = {ancla: enFoco, hasta: enFoco, valor: !bloqueCompleto(enFoco)};
            tabla.classList.toggle('borrando', !arrastre.valor);
            tabla.setPointerCapture(event.pointerId); // soltar fuera de la grilla también cierra el arrastre
            previsualizarArrastre(enFoco);
            tabla.focus({preventScroll: true});
        };
        tabla.onpointermove = event => {
            const celda = celdaEn(event.target) ??
                (document.elementFromPoint(event.clientX, event.clientY) as HTMLElement | null)?.closest<HTMLTableCellElement>('td[data-slot]');
            if (arrastre && celda) previsualizarArrastre(Number(celda.dataset['slot']));
            else if (!arrastre && event.pointerType === 'mouse' && celda) previsualizarInicio(Number(celda.dataset['slot']));
            else if (!arrastre) limpiarPrevisualizacion();
        };
        tabla.onpointerover = event => {
            const celda = celdaEn(event.target);
            if (!arrastre && event.pointerType === 'mouse' && celda) previsualizarInicio(Number(celda.dataset['slot']));
        };
        tabla.onpointerup = event => {
            const ultimoInicio = arrastre?.hasta;
            soltar(true);
            if (event.pointerType === 'mouse' && ultimoInicio !== undefined) previsualizarInicio(ultimoInicio);
        };
        tabla.onpointercancel = () => soltar(false);
        tabla.onpointerleave = () => { if (!arrastre) limpiarPrevisualizacion(); };
        const mostrarFoco = () => {
            celdas.forEach(celda => celda.classList.remove('foco'));
            celdas[enFoco]!.classList.add('foco');
            celdas[enFoco]!.scrollIntoView({block: 'nearest'});
            tabla.setAttribute('aria-activedescendant', celdas[enFoco]!.id ||= `slot-${crypto.randomUUID()}`);
        };
        tabla.onfocus = mostrarFoco;
        tabla.onblur = () => celdas[enFoco]!.classList.remove('foco');
        tabla.onkeydown = event => {
            tabla.classList.remove('con-puntero');
            const dia = Math.floor(enFoco / slotsPorDia), slot = enFoco % slotsPorDia;
            const destino = {ArrowUp: [dia, slot - 1], ArrowDown: [dia, slot + 1], ArrowLeft: [dia - 1, slot], ArrowRight: [dia + 1, slot]}[event.key];
            if (destino) {
                const [d, s] = destino as [number, number];
                if (d >= 0 && d < dias.length && s >= 0 && s < slotsPorDia) enFoco = d * slotsPorDia + s;
                mostrarFoco();
            } else if (event.key === ' ' || event.key === 'Enter') {
                if (inicioValido(enFoco)) {
                    aplicarSeleccion(enFoco, enFoco, !bloqueCompleto(enFoco));
                }
            } else return;
            event.preventDefault();
        };
    }

    const contenedor = element('div');
    contenedor.className = 'disponibilidad-scroll';
    contenedor.append(tabla);

    const limpiar = element('button', 'Borrar todo');
    limpiar.type = 'button';
    limpiar.onclick = () => {
        soltar(false);
        marcados.forEach((_, indice) => pintar(indice, false));
    };

    const elemento = element('div');
    elemento.className = 'disponibilidad-editor';
    elemento.append(ayuda, contenedor);
    return {
        elemento, limpiar,
        valor: () => marcados.map(valor => valor ? '1' : '0').join(''),
        vacia: () => !marcados.includes(true),
        setDuracion: (minutos: number) => {
            bloquesPorClase = opciones.seleccionarBloques
                ? bloquesDesdeMinutos(minutos, opciones.duracionClaseConfig) : 1;
            soltar(false);
        },
        mostrar: () => { contenedor.scrollTop = celdas[primeraVisible]!.offsetTop - tabla.tHead!.offsetHeight; },
    };
}
export type Grilla = ReturnType<typeof crearGrilla>;

function bloquesDesdeMinutos(minutos: number, config: DuracionClaseConfig): number {
    if (!Number.isInteger(minutos) || minutos < config.minimoMinutos ||
        minutos > config.maximoMinutos || minutos % config.pasoMinutos !== 0) {
        throw new RangeError(
            `La duración debe ser de ${config.minimoMinutos} a ${config.maximoMinutos} minutos, en múltiplos de ${config.pasoMinutos}.`,
        );
    }
    return minutos / config.pasoMinutos;
}

/** Abre la grilla en un diálogo; devuelve el valor nuevo, o undefined si se cancela. */
export function editarDisponibilidad(value: string, titulo: string): Promise<string | undefined> {
    const grilla = crearGrilla(value);
    const dialog = element('dialog');
    dialog.className = 'disponibilidad-dialog';
    dialog.setAttribute('aria-label', titulo);
    const encabezado = element('div');
    encabezado.className = 'dialog-header';
    encabezado.append(element('h2', titulo));
    const cancelar = element('button', 'Cancelar');
    cancelar.type = 'button';
    const aceptar = element('button', 'Aceptar');
    aceptar.type = 'button';
    aceptar.className = 'primary';
    const acciones = element('div');
    acciones.className = 'actions';
    acciones.append(grilla.limpiar, cancelar, aceptar);

    dialog.append(encabezado, grilla.elemento, acciones);
    document.body.append(dialog);
    dialog.showModal();
    grilla.mostrar();

    return new Promise(resolve => {
        const cerrar = (resultado: string | undefined) => { dialog.close(); dialog.remove(); resolve(resultado); };
        cancelar.onclick = () => cerrar(undefined);
        dialog.oncancel = event => { event.preventDefault(); cerrar(undefined); };
        aceptar.onclick = () => cerrar(grilla.valor());
    });
}
