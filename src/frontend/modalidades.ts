/* Cómo da clases un docente (system.ts, modalidad): los nombres para la pantalla y el selector que
   usan el registro y la Configuración. Los nombres están tipados contra los valores del SSOT: una
   modalidad nueva sin nombre no compila. "En su lugar" necesita una dirección y una zona
   (modalidades.ts en el backend): sin ellas, esa opción queda desactivada. */

import type {Modalidad} from '../backend/browser-contract.js';
import {element} from './dom.js';

// como las elige el docente
export const modalidadesDelDocente = {
    en_su_lugar: 'En mi dirección',
    a_domicilio: 'A domicilio, en un lugar que propone el alumno',
    virtual: 'Virtual',
} as const satisfies Record<Modalidad, string>;

// como las ve el alumno
export const modalidadesParaAlumno = {
    en_su_lugar: 'En la dirección del docente',
    a_domicilio: 'A domicilio',
    virtual: 'Virtual',
} as const satisfies Record<Modalidad, string>;

export const todasLasModalidades = Object.keys(modalidadesDelDocente) as Modalidad[];
export const esModalidad = (value: unknown): value is Modalidad => todasLasModalidades.includes(value as Modalidad);

export type SelectorModalidades = {
    elemento: HTMLFieldSetElement;
    elegidas(): Modalidad[];
    /** Habilita "en mi dirección" según haya dirección y zona cargadas. La primera vez, la marca. */
    ponerDireccion(tiene: boolean): void;
    /** Vuelve a estas modalidades, como si recién se cargaran. Con `marcarAlTenerDireccion`, "en mi
        dirección" se marca sola cuando aparece una dirección (el registro: de entrada, todas). */
    reiniciar(modalidades: readonly Modalidad[], tieneDireccion: boolean, marcarAlTenerDireccion?: boolean): void;
};

export function crearSelectorModalidades(idPrefix: string, leyenda = 'Cómo das clases'): SelectorModalidades {
    const elemento = element('fieldset');
    elemento.className = 'selector-modalidades';
    elemento.append(element('legend', leyenda));
    const ayuda = element('p', 'Elegí una o más. Los alumnos solo pueden reservarte de estas formas.');
    ayuda.className = 'muted';
    elemento.append(ayuda);
    const casillas = Object.fromEntries(todasLasModalidades.map(modalidad => {
        const casilla = element('input');
        casilla.type = 'checkbox';
        casilla.id = `${idPrefix}-${modalidad}`;
        casilla.value = modalidad;
        const label = element('label');
        label.htmlFor = casilla.id;
        label.append(casilla, document.createTextNode(` ${modalidadesDelDocente[modalidad]}`));
        elemento.append(label);
        return [modalidad, casilla];
    })) as Record<Modalidad, HTMLInputElement>;
    const sinDireccion = element('p', 'Para ofrecer clases en tu dirección, cargá tu dirección y tu zona para clases.');
    sinDireccion.className = 'muted';
    elemento.append(sinDireccion);

    // si el docente ya tocó "en mi dirección", habilitarla no la vuelve a marcar
    let tocada = false;
    casillas.en_su_lugar.addEventListener('change', () => { tocada = true; });
    const ponerDireccion = (tiene: boolean): void => {
        const enSuLugar = casillas.en_su_lugar;
        if (tiene && enSuLugar.disabled && !tocada) enSuLugar.checked = true;
        enSuLugar.disabled = !tiene;
        if (!tiene) enSuLugar.checked = false;
        sinDireccion.hidden = tiene;
    };
    return {
        elemento,
        elegidas: () => todasLasModalidades.filter(modalidad => casillas[modalidad].checked),
        ponerDireccion,
        reiniciar(modalidades, tieneDireccion, marcarAlTenerDireccion = false) {
            for (const modalidad of todasLasModalidades) casillas[modalidad].checked = modalidades.includes(modalidad);
            tocada = !marcarAlTenerDireccion;
            casillas.en_su_lugar.disabled = !tieneDireccion;
            /* en el registro, sin dirección no se ofrece; en la Configuración queda como estaba guardada
               (al guardar, el servidor dice qué falta) */
            if (!tieneDireccion && marcarAlTenerDireccion) casillas.en_su_lugar.checked = false;
            sinDireccion.hidden = tieneDireccion;
        },
    };
}
