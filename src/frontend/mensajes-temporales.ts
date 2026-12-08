/* Los avisos que deja una acción ("Guardado", "Le enviaste una solicitud a…", "Solicitud enviada")
   se borran solos después de unos segundos (issue #30). Vale para los elementos marcados con
   data-temporal; los que muestran resultados (cuántos docentes se encontraron, qué horarios hay)
   no lo llevan y quedan. Un mensaje de progreso, que termina en "…", no se borra: lo reemplaza el
   resultado, y ese sí se borra. */

export const segundosVisibles = 6;

type ConTexto = {textContent: string | null};
type Temporizador = {
    esperar(accion: () => void, ms: number): number;
    cancelar(id: number): void;
};

const temporizadorDelNavegador: Temporizador = {
    esperar: (accion, ms) => window.setTimeout(accion, ms),
    cancelar: id => window.clearTimeout(id),
};

/** Devuelve `programar(elemento)`: vuelve a contar desde cero y, si el texto sigue igual cuando se
    cumple el tiempo, lo borra. Un texto nuevo en el mismo elemento reinicia la cuenta. */
export function crearBorradoTemporal(
    temporizador: Temporizador = temporizadorDelNavegador, ms = segundosVisibles * 1000,
): (elemento: ConTexto) => void {
    const pendientes = new WeakMap<ConTexto, number>();
    return elemento => {
        const anterior = pendientes.get(elemento);
        if (anterior !== undefined) temporizador.cancelar(anterior);
        pendientes.delete(elemento);
        const texto = elemento.textContent?.trim() ?? '';
        if (!texto || texto.endsWith('…')) return;
        pendientes.set(elemento, temporizador.esperar(() => {
            pendientes.delete(elemento);
            if (elemento.textContent?.trim() === texto) elemento.textContent = '';
        }, ms));
    };
}

/** Mira toda la página: cada vez que cambia el texto de un elemento data-temporal (o aparece uno
    con texto), programa su borrado. Se llama una vez, al arrancar. */
export function iniciarMensajesTemporales(raiz: HTMLElement = document.body): void {
    const programar = crearBorradoTemporal();
    new MutationObserver(mutaciones => {
        const cambiados = new Set<HTMLElement>();
        for (const mutacion of mutaciones) {
            const nodo = mutacion.target instanceof HTMLElement ? mutacion.target : mutacion.target.parentElement;
            const temporal = nodo?.closest<HTMLElement>('[data-temporal]');
            if (temporal) cambiados.add(temporal);
            for (const agregado of mutacion.addedNodes) {
                if (!(agregado instanceof HTMLElement)) continue;
                if (agregado.matches('[data-temporal]')) cambiados.add(agregado);
                agregado.querySelectorAll<HTMLElement>('[data-temporal]').forEach(elemento => cambiados.add(elemento));
            }
        }
        cambiados.forEach(programar);
    }).observe(raiz, {childList: true, subtree: true, characterData: true});
}
