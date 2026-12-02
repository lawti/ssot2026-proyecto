import type {DocenteSolicitudDisponible} from '../backend/browser-contract.js';
import {element} from './dom.js';

type SeleccionSolicitudes = {ids: string[]; nuevaMateria?: string};

export function crearSelectorSolicitudes(
    buscar: (q?: string) => Promise<DocenteSolicitudDisponible[]>,
    busquedaInicial: string,
    alCambiar: () => void,
) {
    const elemento = element('div');
    elemento.className = 'selector-materias';
    const busqueda = element('input');
    busqueda.type = 'search';
    busqueda.value = busquedaInicial;
    busqueda.placeholder = 'Nombre de la nueva materia / buscar materia...';
    busqueda.setAttribute('aria-label', 'Buscar solicitudes de materias');
    const lista = element('div');
    lista.className = 'materias-lista';
    lista.setAttribute('role', 'group');
    lista.setAttribute('aria-label', 'Solicitudes de materias');
    const estado = element('p');
    estado.className = 'muted';
    estado.setAttribute('role', 'status');
    estado.setAttribute('aria-live', 'polite');
    elemento.append(busqueda, lista, estado);

    const elegidas = new Set<string>();
    let nuevaMateriaSeleccionada = false;
    let resultados: DocenteSolicitudDisponible[] = [];
    let cargando = false;
    let errorBusqueda = '';
    let bloqueado = false;
    let pedido = 0;
    let espera: ReturnType<typeof setTimeout> | undefined;

    function dibujarOpcion(
        texto: string,
        marcada: boolean,
        deshabilitada: boolean,
        cambiar: (marcada: boolean) => void,
    ): HTMLLabelElement {
        const casilla = element('input');
        casilla.type = 'checkbox';
        casilla.checked = marcada;
        casilla.disabled = deshabilitada;
        casilla.onchange = () => cambiar(casilla.checked);
        const label = element('label');
        label.append(casilla, document.createTextNode(` ${texto}`));
        return label;
    }

    function dibujar(): void {
        const nombre = busqueda.value;
        const opciones = resultados.map(solicitud => dibujarOpcion(
            solicitud.materia,
            elegidas.has(solicitud.id),
            bloqueado,
            marcada => {
                if (marcada) elegidas.add(solicitud.id);
                else elegidas.delete(solicitud.id);
                alCambiar();
            },
        ));
        if (nombre.trim()) {
            opciones.unshift(dibujarOpcion(
                `[NUEVA SOLICITUD] ${nombre}`,
                nuevaMateriaSeleccionada,
                bloqueado,
                marcada => {
                    nuevaMateriaSeleccionada = marcada;
                    alCambiar();
                },
            ));
        } else {
            nuevaMateriaSeleccionada = false;
        }
        lista.replaceChildren(...opciones);
        estado.textContent = errorBusqueda || (cargando ? 'Buscando solicitudes activas…'
            : !resultados.length ? 'No hay solicitudes activas que coincidan.' : '');
    }

    async function actualizar(): Promise<void> {
        const actual = ++pedido;
        cargando = true;
        errorBusqueda = '';
        dibujar();
        try {
            const respuesta = await buscar(busqueda.value.trim() || undefined);
            if (actual !== pedido) return;
            resultados = respuesta;
        } catch (error) {
            if (actual !== pedido) return;
            errorBusqueda = error instanceof Error ? error.message : 'No se pudieron cargar las solicitudes activas.';
        } finally {
            if (actual === pedido) {
                cargando = false;
                dibujar();
            }
        }
    }

    busqueda.onkeydown = event => { if (event.key === 'Enter') event.preventDefault(); };
    busqueda.disabled = bloqueado;
    busqueda.oninput = () => {
        pedido++;
        nuevaMateriaSeleccionada = false;
        resultados = [];
        cargando = true;
        errorBusqueda = '';
        alCambiar();
        dibujar();
        clearTimeout(espera);
        espera = setTimeout(() => { void actualizar(); }, 250);
    };
    dibujar();
    void actualizar();

    return {
        elemento,
        elegidas(): SeleccionSolicitudes {
            return {
                ids: [...elegidas],
                ...(nuevaMateriaSeleccionada ? {nuevaMateria: busqueda.value.trim()} : {}),
            };
        },
        cancelar(): void {
            clearTimeout(espera);
            pedido++;
        },
        bloquear(valor: boolean): void {
            bloqueado = valor;
            busqueda.disabled = valor;
            dibujar();
        },
    };
}
