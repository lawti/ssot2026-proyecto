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
    const {schedule: layout, setHidden} = observeSheetLayout(panel, toggle);
    const fijo = () => workspace.classList.contains('docked');
    // fijo al costado: se esconde; escondido: vuelve (fijo si entra, si no encima de la planilla)
    toggle.onclick = () => {
        if (fijo()) return setHidden(true);
        setHidden(false);
        if (fijo()) return;
        panel.showModal();
        toggle.setAttribute('aria-expanded', 'true');
    };
    close.onclick = () => { if (fijo()) setHidden(true); else panel.close(); };
    panel.addEventListener('close', () => { if (!fijo()) toggle.setAttribute('aria-expanded', 'false'); });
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
        // las planillas del admin
        catalog(entries: readonly {name: string; label: string}[]) {
            toggle.hidden = entries.length === 0;
            panel.hidden = entries.length === 0;
            toggle.setAttribute('aria-label', 'Abrir planillas');
            toggle.title = 'Abrir planillas';
            toggle.textContent = '☰';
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
        // las pantallas de un rol (alumno, docente), con el título de su menú
        sections(titulo: string, entries: readonly {name: string; label: string}[], select: (name: string) => void) {
            toggle.hidden = entries.length === 0;
            panel.hidden = entries.length === 0;
            toggle.setAttribute('aria-label', `Abrir ${titulo.toLocaleLowerCase()}`);
            toggle.title = `Abrir ${titulo.toLocaleLowerCase()}`;
            toggle.textContent = 'Menú';
            title.textContent = titulo;
            close.setAttribute('aria-label', `Cerrar ${titulo.toLocaleLowerCase()}`);
            search.hidden = true;
            search.value = '';
            list.setAttribute('aria-label', titulo);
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
