import {element} from './dom.js';
import {observeSheetLayout} from './sheet-layout.js';

export function createTableNavigation(select: (name: string) => void, notificationsButton: HTMLButtonElement) {
    const toggle = document.querySelector<HTMLButtonElement>('#open-tables')!;
    const panel = document.querySelector<HTMLDialogElement>('#tables-panel')!;
    const search = document.querySelector<HTMLInputElement>('#table-search')!;
    const list = document.querySelector<HTMLElement>('#table-list')!;
    const workspace = document.querySelector<HTMLElement>('#workspace')!;
    const title = document.querySelector<HTMLElement>('#tables-title')!;
    const header = panel.querySelector<HTMLElement>('.dialog-header')!;
    const close = document.querySelector<HTMLButtonElement>('#close-tables')!;
    const notificationsParent = notificationsButton.parentElement!;
    const notificationsNextSibling = notificationsButton.nextSibling;
    let fixedNavigation = false;
    const {schedule: layout, setHidden} = observeSheetLayout(panel, toggle, () => fixedNavigation);
    toggle.onclick = () => {
        if (fixedNavigation) return;
        if (workspace.classList.contains('docked')) return setHidden(true);
        setHidden(false);
        if (workspace.classList.contains('docked')) return;
        panel.showModal();
        toggle.setAttribute('aria-expanded', 'true');
    };
    close.onclick = () => {
        if (fixedNavigation) return;
        if (workspace.classList.contains('docked')) setHidden(true);
        else panel.close();
    };
    panel.addEventListener('close', () => {
        if (!workspace.classList.contains('docked')) toggle.setAttribute('aria-expanded', 'false');
    });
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
            fixedNavigation = true;
            toggle.hidden = true;
            notificationsButton.hidden = entries.length === 0;
            header.insertBefore(notificationsButton, close);
            panel.hidden = entries.length === 0;
            close.hidden = true;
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
            fixedNavigation = false;
            notificationsParent.insertBefore(notificationsButton, notificationsNextSibling);
            toggle.hidden = entries.length === 0;
            panel.hidden = entries.length === 0;
            close.hidden = false;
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
