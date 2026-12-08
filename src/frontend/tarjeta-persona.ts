/* Un resultado de búsqueda de una persona (#60): una tarjeta con el nombre, el usuario y algún dato
   útil. Si la tarjeta lleva a algún lado (el perfil de un docente), es un botón entero, que se
   clickea en cualquier parte y anda con teclado; si no, es un recuadro con sus acciones adentro. */

import {element} from './dom.js';

export type DatosTarjeta = {
    nombre: string;
    apellido: string;
    usuario: string;
    /** Líneas debajo del nombre: materias, descripción, duración disponible. */
    detalle?: HTMLElement[];
    /** Lo que pasa al tocar la tarjeta; con esto la tarjeta entera es un botón. */
    abrir?: () => void;
    /** El texto que invita a tocarla, por ejemplo "Ver perfil". */
    etiquetaAbrir?: string;
    /** Botones propios, para una tarjeta que no se abre (por ejemplo, la amistad). */
    acciones?: HTMLElement[];
};

export function crearTarjetaPersona(datos: DatosTarjeta): HTMLElement {
    const tarjeta = datos.abrir ? element('button') : element('div');
    tarjeta.className = `tarjeta-persona${datos.abrir ? ' clickeable' : ''}`;
    const encabezado = element('div');
    encabezado.className = 'tarjeta-persona-encabezado';
    const nombre = element('strong', `${datos.nombre} ${datos.apellido}`);
    nombre.className = 'tarjeta-persona-nombre';
    const usuario = element('span', `@${datos.usuario}`);
    usuario.className = 'tarjeta-persona-usuario';
    encabezado.append(nombre, usuario);
    tarjeta.append(encabezado, ...(datos.detalle ?? []));
    if (tarjeta instanceof HTMLButtonElement && datos.abrir) {
        tarjeta.type = 'button';
        tarjeta.onclick = datos.abrir;
        const ir = element('span', `${datos.etiquetaAbrir ?? 'Ver'} ›`);
        ir.className = 'tarjeta-persona-ir';
        tarjeta.append(ir);
    } else if (datos.acciones?.length) {
        const acciones = element('div');
        acciones.className = 'actions tarjeta-persona-acciones';
        acciones.append(...datos.acciones);
        tarjeta.append(acciones);
    }
    return tarjeta;
}

/** Una línea de detalle de la tarjeta, atenuada y con el largo acotado. */
export function lineaTarjeta(texto: string, clase = ''): HTMLParagraphElement {
    const linea = element('p', texto);
    linea.className = ['tarjeta-persona-detalle', clase].filter(Boolean).join(' ');
    return linea;
}
