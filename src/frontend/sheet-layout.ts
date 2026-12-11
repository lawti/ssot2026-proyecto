import {updateScrollCues} from './sheet-scroll.js';

// Fit actual content instead of choosing a screen-width breakpoint.
/* El menú de planillas del admin queda fijo al costado (fixedNavigation) siempre que al lado entre una
   planilla usable, del ancho de un celular. Si no entra (un celular), el menú se abre encima con ☰,
   como el de los otros roles: fijo, le dejaría a la planilla unos pocos píxeles y la página desbordaría. */
const anchoMinimoPlanilla = 360;
export function observeSheetLayout(panel: HTMLDialogElement, toggle: HTMLButtonElement, fixedNavigation: () => boolean): {
    schedule(): void; fitNow(): void; setHidden(hidden: boolean): void;
} {
    let escondido = false;
    const workspace = document.querySelector<HTMLElement>('#workspace')!;
    const close = panel.querySelector<HTMLButtonElement>('#close-tables');
    const content = document.querySelector<HTMLElement>('#content')!;
    let frame = 0;
    let observedTable: HTMLTableElement | null = null;
    function fit() {
        frame = 0;
        // la planilla, no otras tablas de la pantalla (la grilla de disponibilidad, el calendario)
        const table = content.querySelector<HTMLTableElement>('.table-scroll table');
        if (table !== observedTable) {
            resize.disconnect();
            resize.observe(workspace);
            if (table) resize.observe(table);
            observedTable = table;
        }
        if (workspace.hidden || panel.matches(':modal')) return;
        const panelStyle = panel.getAttribute('style');
        panel.style.cssText = 'display: block; visibility: hidden; width: max-content; max-width: none';
        const panelWidth = panel.getBoundingClientRect().width;
        if (panelStyle === null) panel.removeAttribute('style');
        else panel.setAttribute('style', panelStyle);
        const gap = parseFloat(getComputedStyle(workspace).columnGap) || 0;
        // fijo de verdad solo si entra: si no, se comporta como cualquier menú que se abre con ☰
        const fixed = fixedNavigation() && panelWidth + gap + anchoMinimoPlanilla <= workspace.clientWidth;
        toggle.hidden = fixed || panel.hidden;
        if (close) close.hidden = fixed;
        if (!table) {
            const docked = fixed && !panel.hidden;
            workspace.classList.toggle('docked', docked);
            if (docked && !panel.open) panel.show();
            if (!docked && panel.open) panel.close();
            toggle.setAttribute('aria-expanded', String(docked));
            return;
        }
        const tableWidth = table.style.width;
        table.style.width = 'max-content';
        content.classList.remove('roomy-actions');
        const docked = !panel.hidden && (fixed || (!fixedNavigation() && !escondido && panelWidth + table.getBoundingClientRect().width + gap <= workspace.clientWidth));
        workspace.classList.toggle('docked', docked);
        if (docked && !panel.open) panel.show();
        if (!docked && panel.open) panel.close();
        toggle.setAttribute('aria-expanded', String(docked));
        content.classList.add('roomy-actions');
        const available = workspace.clientWidth - (docked ? panelWidth + gap : 0);
        content.classList.toggle('roomy-actions', table.getBoundingClientRect().width <= available);
        table.style.width = tableWidth;
        const scroll = content.querySelector<HTMLElement>('.table-scroll')!;
        const selectionWidth = table.querySelector('.selection-col')!.getBoundingClientRect().width;
        const actionsWidth = table.querySelector('.row-actions')!.getBoundingClientRect().width;
        table.style.setProperty('--selection-width', `${selectionWidth}px`);
        // Share the remaining viewport between the pinned column and scrolling data.
        table.style.setProperty('--pinned-width', `${Math.max(0, (scroll.clientWidth - selectionWidth - actionsWidth) / 2)}px`);
        updateScrollCues(scroll);
    }
    const schedule = () => { if (!frame) frame = requestAnimationFrame(fit); };
    const resize = new ResizeObserver(schedule);
    resize.observe(workspace);
    // Row editors, translated labels and new table metadata can change intrinsic widths.
    const changes = new MutationObserver(schedule);
    changes.observe(content, {childList: true, subtree: true, characterData: true});
    changes.observe(panel, {childList: true, subtree: true, characterData: true});
    panel.addEventListener('close', schedule);
    document.fonts.ready.then(schedule);
    const fitNow = () => { if (frame) cancelAnimationFrame(frame); fit(); };
    return {schedule, fitNow, setHidden(hidden) { if (!fixedNavigation()) escondido = hidden; fitNow(); }};
}
