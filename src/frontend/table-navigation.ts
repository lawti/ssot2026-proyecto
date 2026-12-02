import {element} from './dom.js';
import {observeSheetLayout} from './sheet-layout.js';

export function createTableNavigation(select: (name: string) => void) {
    const toggle = document.querySelector<HTMLButtonElement>('#open-tables')!;
    const panel = document.querySelector<HTMLDialogElement>('#tables-panel')!;
    const search = document.querySelector<HTMLInputElement>('#table-search')!;
    const list = document.querySelector<HTMLElement>('#table-list')!;
    const workspace = document.querySelector<HTMLElement>('#workspace')!;
    const layout = observeSheetLayout(panel, toggle);
    toggle.onclick = () => { panel.showModal(); toggle.setAttribute('aria-expanded', 'true'); };
    document.querySelector<HTMLButtonElement>('#close-tables')!.onclick = () => panel.close();
    panel.addEventListener('close', () => toggle.setAttribute('aria-expanded', 'false'));
    search.oninput = () => {
        const filter = search.value.trim().toLocaleLowerCase();
        for (const item of list.children) {
            (item as HTMLElement).hidden = !item.textContent!.toLocaleLowerCase().includes(filter);
        }
        layout();
    };
    return {
        // las planillas del admin, o las vistas del alumno
        catalog(entries: readonly {name: string; label: string}[]) {
            toggle.hidden = entries.length === 0;
            panel.hidden = entries.length === 0;
            search.value = '';
            panel.close();
            if (entries.length === 0) workspace.classList.remove('docked');
            list.replaceChildren(...entries.map(({name, label}) => {
                const button = element('button', label);
                button.type = 'button';
                button.dataset['entity'] = name;
                button.onclick = () => select(name);
                return button;
            }));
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
