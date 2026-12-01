import type {EntityNamesResponse} from '../backend/browser-contract.js';
import {element} from './dom.js';
import {observeSheetLayout} from './sheet-layout.js';

export function createTableNavigation(select: (name: string) => void) {
    const toggle = document.querySelector<HTMLButtonElement>('#open-tables')!;
    const panel = document.querySelector<HTMLDialogElement>('#tables-panel')!;
    const search = document.querySelector<HTMLInputElement>('#table-search')!;
    const list = document.querySelector<HTMLElement>('#table-list')!;
    const workspace = document.querySelector<HTMLElement>('#workspace')!;
    const title = document.querySelector<HTMLElement>('#tables-title')!;
    const close = document.querySelector<HTMLButtonElement>('#close-tables')!;
    const layout = observeSheetLayout(panel, toggle);
    toggle.onclick = () => { panel.showModal(); toggle.setAttribute('aria-expanded', 'true'); };
    close.onclick = () => panel.close();
    panel.addEventListener('close', () => toggle.setAttribute('aria-expanded', 'false'));
    search.oninput = () => {
        const filter = search.value.trim().toLocaleLowerCase();
        for (const item of list.children) {
            (item as HTMLElement).hidden = !item.textContent!.toLocaleLowerCase().includes(filter);
        }
        layout();
    };
    const renderItems = (entries: readonly {name: string; label: string}[], select: (name: string) => void) => {
        list.replaceChildren(...entries.map(({name, label}) => {
            const button = element('button', label);
            button.type = 'button';
            button.dataset['entity'] = name;
            button.onclick = () => select(name);
            return button;
        }));
    };
    return {
        catalog(entries: EntityNamesResponse) {
            toggle.hidden = entries.length === 0;
            panel.hidden = entries.length === 0;
            toggle.setAttribute('aria-label', 'Abrir planillas');
            toggle.title = 'Abrir planillas';
            title.textContent = 'Planillas';
            close.setAttribute('aria-label', 'Cerrar planillas');
            search.hidden = false;
            search.value = '';
            list.setAttribute('aria-label', 'Planillas disponibles');
            panel.close();
            if (entries.length === 0) workspace.classList.remove('docked');
            renderItems(entries, select);
            layout();
        },
        sections(entries: readonly {name: string; label: string}[], select: (name: string) => void) {
            toggle.hidden = entries.length === 0;
            panel.hidden = entries.length === 0;
            toggle.setAttribute('aria-label', 'Abrir menú docente');
            toggle.title = 'Abrir menú docente';
            title.textContent = 'Menú docente';
            close.setAttribute('aria-label', 'Cerrar menú docente');
            search.hidden = true;
            search.value = '';
            list.setAttribute('aria-label', 'Navegación docente');
            panel.close();
            renderItems(entries, select);
            layout();
        },
        activate(name: string) {
            for (const item of list.children) {
                const button = item as HTMLButtonElement;
                button.setAttribute('aria-current', String(button.dataset['entity'] === name));
            }
            if (panel.matches(':modal')) panel.close();
            layout();
        },
    };
}
