import {obtenerSolicitantesSolicitud} from './api.js';
import {element} from './dom.js';

let siguienteDialogId = 0;

export async function mostrarSolicitantesSolicitud(id: string, materia: string): Promise<void> {
    const dialog = element('dialog');
    dialog.className = 'solicitantes-dialog';
    const heading = element('h2');
    const label = element('strong', 'Docentes que solicitan:');
    const subject = element('em', materia);
    subject.className = 'solicitantes-materia';
    heading.append(label, element('br'), subject);
    const header = element('div');
    header.className = 'dialog-header';
    const close = element('button', '✕');
    close.type = 'button';
    close.className = 'close-btn';
    close.setAttribute('aria-label', 'Cerrar solicitantes');
    close.onclick = () => dialog.close();
    header.append(heading, close);

    const list = element('ul');
    list.className = 'solicitantes-list';
    const status = element('p', 'Cargando solicitantes…');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    const headingId = `solicitantes-dialog-title-${++siguienteDialogId}`;
    dialog.setAttribute('aria-labelledby', headingId);
    heading.id = headingId;
    dialog.append(header, list, status);
    dialog.onclose = () => dialog.remove();
    document.body.append(dialog);
    dialog.showModal();

    try {
        const {solicitantes} = await obtenerSolicitantesSolicitud(id);
        if (!dialog.open) return;
        if (!solicitantes.length) {
            status.textContent = 'No hay docentes adheridos a esta solicitud.';
            return;
        }
        list.append(...solicitantes.map(({nombre, apellido, usuario}) =>
            element('li', `${nombre} ${apellido} (${usuario})`)));
        status.textContent = '';
    } catch (error) {
        if (dialog.open) status.textContent = error instanceof Error
            ? error.message : 'No se pudieron cargar los docentes solicitantes.';
    }
}
