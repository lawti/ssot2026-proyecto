/* La campanita del encabezado: un solo botón y un solo diálogo de notificaciones para todos los
   roles. Cada rol aporta una fuente (amistades para el alumno, materias aprobadas para el docente)
   que sabe qué pedir al servidor y cómo mostrarlo; la campanita se ocupa del botón, el diálogo y
   de no mezclar respuestas de una sesión anterior. */

import {element} from './dom.js';

/** Lo que un rol aporta a la campanita. */
export type FuenteNotificaciones = {
    /** Pide al servidor lo pendiente y lo guarda. */
    cargar(): Promise<void>;
    /** Si hay algo para avisar: marca el botón. */
    hayNovedades(): boolean;
    /** Las secciones del diálogo, con lo último cargado; vacío si no hay nada. */
    secciones(): HTMLElement[];
    /** Cuando la persona cierra el diálogo (por ejemplo, para marcar avisos como vistos). */
    alCerrar?(): void;
};

/** Varias fuentes de un mismo rol como una sola: sus secciones, una después de la otra. */
export function combinarFuentes(...fuentes: FuenteNotificaciones[]): FuenteNotificaciones {
    return {
        async cargar() { await Promise.all(fuentes.map(fuente => fuente.cargar())); },
        hayNovedades: () => fuentes.some(fuente => fuente.hayNovedades()),
        secciones: () => fuentes.flatMap(fuente => fuente.secciones()),
        alCerrar() { for (const fuente of fuentes) fuente.alCerrar?.(); },
    };
}

export type Campanita = {
    /** La fuente del rol que inició sesión; undefined al cerrar sesión o si el rol no tiene. */
    usar(fuente: FuenteNotificaciones | undefined): void;
    /** Vuelve a pedir al servidor y redibuja. */
    actualizar(): Promise<void>;
    /** Redibuja el botón y el diálogo con lo que la fuente ya tiene. */
    refrescar(): void;
    /** Un mensaje dentro del diálogo, para el resultado de una acción. */
    informar(texto: string): void;
    cerrar(): void;
    /** Un texto o nodos de notificación que lleva a su pantalla (#67): cierra la campanita como la
        persona (los avisos quedan vistos) y después va. */
    enlace(contenido: string | readonly (string | Node)[], ir: () => void): HTMLButtonElement;
};

export function crearCampanita(button: HTMLButtonElement): Campanita {
    const dialog = document.querySelector<HTMLDialogElement>('#notifications-dialog')!;
    const contenido = document.querySelector<HTMLElement>('#notifications-content')!;
    const dialogStatus = document.querySelector<HTMLElement>('#notifications-status')!;
    let fuente: FuenteNotificaciones | undefined;

    function refrescar(): void {
        const hayNotificaciones = fuente?.hayNovedades() ?? false;
        button.classList.toggle('has-notifications', hayNotificaciones);
        button.setAttribute('aria-label', hayNotificaciones ? 'Notificaciones nuevas' : 'Notificaciones');
        if (!dialog.open) return;
        const secciones = fuente?.secciones() ?? [];
        contenido.replaceChildren(...(secciones.length ? secciones : [element('p', 'No tienes notificaciones')]));
    }

    async function actualizar(): Promise<void> {
        const actual = fuente;
        if (!actual) return;
        await actual.cargar();
        // si mientras tanto cambió la sesión, esta respuesta ya no corresponde
        if (actual === fuente) refrescar();
    }

    function cerrarDesdeUsuario(): void {
        if (!dialog.open) return;
        dialog.close();
        fuente?.alCerrar?.();
    }
    dialog.addEventListener('close', () => button.setAttribute('aria-expanded', 'false'));

    dialog.querySelector<HTMLButtonElement>('.close-btn')!.onclick = cerrarDesdeUsuario;
    dialog.oncancel = event => {
        event.preventDefault();
        cerrarDesdeUsuario();
    };
    /* Un clic fuera del recuadro cierra (#63): el diálogo es modal y tapa la campanita, así que volver
       a tocarla es tocar afuera. Los clics de adentro (también en los bordes) no cuentan. */
    dialog.addEventListener('click', event => {
        if (event.target !== dialog) return;
        const caja = dialog.getBoundingClientRect();
        const adentro = event.clientX >= caja.left && event.clientX <= caja.right && event.clientY >= caja.top && event.clientY <= caja.bottom;
        if (!adentro) cerrarDesdeUsuario();
    });
    button.onclick = () => {
        if (button.hidden) return;
        if (dialog.open) return cerrarDesdeUsuario();
        contenido.replaceChildren();
        dialogStatus.textContent = 'Cargando notificaciones…';
        dialog.showModal();
        button.setAttribute('aria-expanded', 'true');
        void actualizar().then(() => { dialogStatus.textContent = ''; }).catch((error: unknown) => {
            dialogStatus.textContent = error instanceof Error ? error.message : 'No se pudieron cargar las notificaciones.';
        });
    };

    refrescar();
    return {
        usar(nueva) {
            fuente = nueva;
            if (dialog.open) dialog.close();
            dialogStatus.textContent = '';
            refrescar();
        },
        actualizar,
        refrescar,
        informar(texto) { dialogStatus.textContent = texto; },
        cerrar() { if (dialog.open) dialog.close(); },
        enlace(contenido, ir) {
            const enlace = element('button');
            enlace.type = 'button';
            enlace.className = 'notification-link';
            enlace.append(...(typeof contenido === 'string' ? [contenido] : contenido));
            enlace.onclick = () => {
                cerrarDesdeUsuario();
                ir();
            };
            return enlace;
        },
    };
}

/** Al llegar desde una notificación: la fila de esa clase (data-clase) se desplaza a la vista y se
    marca un momento, para que se vea dónde está lo que cambió. Devuelve si la encontró. */
export function enfocarDestino(raiz: ParentNode, clase: string): boolean {
    const destino = raiz.querySelector<HTMLElement>(`[data-clase="${CSS.escape(clase)}"]`);
    if (!destino) return false;
    destino.classList.add('notificacion-destino');
    const sinAnimacion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    destino.scrollIntoView({block: 'center', behavior: sinAnimacion ? 'auto' : 'smooth'});
    setTimeout(() => destino.classList.remove('notificacion-destino'), 2500);
    return true;
}
