/* Las piezas que comparten la búsqueda por horario y la reserva desde el perfil de un docente:
   el botón de volver, el indicador de pasos, la duración y la periodicidad (frecuencia, cantidad de
   encuentros, sin fin). Las opciones salen de la configuración del backend. */

import type {DuracionClaseConfig, PeriodicidadClase} from '../backend/browser-contract.js';
import {element} from './dom.js';

export const formatoDuracion = (minutos: number): string => {
    const horas = Math.floor(minutos / 60);
    const resto = minutos % 60;
    return `${horas ? `${horas} h` : ''}${horas && resto ? ' ' : ''}${resto ? `${resto} min` : ''}`;
};

export const etiquetaFrecuencia = (semanas: number): string =>
    semanas === 1 ? 'Semanal' : `Cada ${semanas} semanas`;

/** Un botón redondo con una flecha hacia atrás; la etiqueta es su nombre accesible. */
export function crearBotonVolver(etiqueta: string, clase = ''): HTMLButtonElement {
    const boton = element('button');
    boton.type = 'button';
    boton.className = ['busqueda-docentes-volver', clase].filter(Boolean).join(' ');
    boton.setAttribute('aria-label', etiqueta);
    boton.title = etiqueta;
    const icono = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icono.setAttribute('viewBox', '0 0 24 24');
    icono.setAttribute('width', '20');
    icono.setAttribute('height', '20');
    icono.setAttribute('aria-hidden', 'true');
    const flecha = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    flecha.setAttribute('d', 'M19 12H5m7 7-7-7 7-7');
    flecha.setAttribute('fill', 'none');
    flecha.setAttribute('stroke', 'currentColor');
    flecha.setAttribute('stroke-width', '2');
    flecha.setAttribute('stroke-linecap', 'round');
    flecha.setAttribute('stroke-linejoin', 'round');
    icono.append(flecha);
    boton.append(icono);
    return boton;
}

/** El título de un paso: recibe el foco al llegar a él. */
export function crearEncabezadoPaso(titulo: string): HTMLElement {
    const encabezado = element('h3', titulo);
    encabezado.tabIndex = -1;
    return encabezado;
}

/** La lista numerada de pasos; `marcar(n)` deja completos los anteriores y actual el n (desde 1).
    Con `ir`, cada título es un botón (#62): `habilitar(hasta)` prende los pasos a los que ya se puede
    ir, del 1 al `hasta`, y apaga los demás. */
export function crearIndicadorPasos(titulos: readonly string[], etiqueta: string, ir?: (paso: number) => void): {
    elemento: HTMLOListElement; marcar(paso: number): void; habilitar(hasta: number): void;
} {
    const elemento = element('ol');
    elemento.className = 'busqueda-docentes-pasos';
    elemento.setAttribute('aria-label', etiqueta);
    const botones: HTMLButtonElement[] = [];
    const pasos = titulos.map((titulo, indice) => {
        const paso = element('li', ir ? '' : titulo);
        if (ir) {
            const boton = element('button', titulo);
            boton.type = 'button';
            boton.onclick = () => ir(indice + 1);
            paso.append(boton);
            botones.push(boton);
        }
        elemento.append(paso);
        return paso;
    });
    return {
        elemento,
        marcar(paso) {
            pasos.forEach((item, indice) => {
                item.classList.toggle('completado', indice < paso - 1);
                if (indice === paso - 1) item.setAttribute('aria-current', 'step');
                else item.removeAttribute('aria-current');
            });
        },
        habilitar(hasta) {
            botones.forEach((boton, indice) => {
                boton.disabled = indice >= hasta;
                pasos[indice]!.classList.toggle('habilitado', indice < hasta);
            });
        },
    };
}

/** Un select con su etiqueta, dentro de un .field. */
export function crearCampoSelect(id: string, etiqueta: string): {campo: HTMLDivElement; select: HTMLSelectElement} {
    const campo = element('div');
    campo.className = 'field';
    const label = element('label', etiqueta);
    const select = element('select');
    select.id = id;
    label.htmlFor = id;
    campo.append(label, select);
    return {campo, select};
}

/** Las duraciones posibles de un encuentro, de la configuración del backend; elige la mínima. */
export function llenarDuraciones(select: HTMLSelectElement, config: DuracionClaseConfig): void {
    const opciones: HTMLOptionElement[] = [];
    for (let minutos = config.minimoMinutos; minutos <= config.maximoMinutos; minutos += config.pasoMinutos) {
        const opcion = element('option', formatoDuracion(minutos));
        opcion.value = String(minutos);
        opciones.push(opcion);
    }
    select.replaceChildren(...opciones);
    select.value = String(config.minimoMinutos);
}

export type CamposPeriodicidad = {
    frecuencia: HTMLSelectElement;
    repeticiones: HTMLInputElement;
    sinFin: HTMLInputElement;
    /** Los tres campos, en orden, para agregarlos al formulario. */
    campos: HTMLElement[];
    /** Las frecuencias que ofrece el backend (configuración, tipo intervaloSemanas del SSOT). */
    llenarFrecuencias(semanas: readonly number[]): void;
    /** Si la frecuencia y la cantidad de encuentros son válidas. */
    valida(): boolean;
    leer(): PeriodicidadClase;
};

/** Frecuencia, cantidad total de encuentros y "sin fecha de fin" (que desactiva la cantidad). */
export function crearCamposPeriodicidad(ids: {frecuencia: string; repeticiones: string; sinFin: string}): CamposPeriodicidad {
    const {campo: campoFrecuencia, select: frecuencia} = crearCampoSelect(ids.frecuencia, 'Frecuencia');
    frecuencia.name = 'intervaloSemanas';
    frecuencia.required = true;

    const campoRepeticiones = element('div');
    campoRepeticiones.className = 'field';
    const repeticionesLabel = element('label', 'Cantidad total de encuentros');
    const repeticiones = element('input');
    repeticiones.type = 'number';
    repeticiones.id = ids.repeticiones;
    repeticiones.name = 'repeticiones';
    repeticiones.min = '1';
    repeticiones.max = '2147483647'; // posInteger se guarda como integer de Postgres
    repeticiones.step = '1';
    repeticiones.value = '1';
    repeticiones.required = true;
    repeticionesLabel.htmlFor = repeticiones.id;
    campoRepeticiones.append(repeticionesLabel, repeticiones);

    const campoSinFin = element('div');
    campoSinFin.className = 'field';
    const sinFin = element('input');
    sinFin.type = 'checkbox';
    sinFin.id = ids.sinFin;
    sinFin.name = 'sinFin';
    const sinFinLabel = element('label', 'Sin fecha de fin');
    sinFinLabel.htmlFor = sinFin.id;
    campoSinFin.append(sinFin, sinFinLabel);
    sinFin.addEventListener('change', () => {
        repeticiones.disabled = sinFin.checked;
        if (!sinFin.checked && !repeticiones.value) repeticiones.value = '1';
    });

    return {
        frecuencia, repeticiones, sinFin,
        campos: [campoFrecuencia, campoRepeticiones, campoSinFin],
        llenarFrecuencias(semanas) {
            frecuencia.replaceChildren(...semanas.map(valor => {
                const opcion = element('option', etiquetaFrecuencia(valor));
                opcion.value = String(valor);
                return opcion;
            }));
        },
        valida: () => frecuencia.checkValidity() && (sinFin.checked || repeticiones.checkValidity()),
        leer: () => ({
            intervaloSemanas: Number(frecuencia.value),
            repeticiones: sinFin.checked ? null : Number(repeticiones.value),
        }),
    };
}
