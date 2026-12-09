import {loadEntity, updateRow} from './api.js';
import {element} from './dom.js';
import type {Campanita, FuenteNotificaciones} from './notificaciones.js';

type SolicitudAbierta = {id: string; materia: string; version: string};

export function notificacionesAdministrador(campanita: Campanita, abrirSolicitudesMaterias: () => Promise<void>): FuenteNotificaciones {
    let solicitudes: SolicitudAbierta[] = [];

    async function resolver(solicitud: SolicitudAbierta, estado: 'aceptada' | 'rechazada', actions: HTMLButtonElement[]): Promise<void> {
        actions.forEach(action => { action.disabled = true; });
        try {
            await updateRow('solicitudes', {
                key: {id: solicitud.id},
                row: {materia: solicitud.materia, estado, fecha_cierre: null},
                version: solicitud.version,
            });
            solicitudes = solicitudes.filter(({id}) => id !== solicitud.id);
            campanita.refrescar();
        } catch (error) {
            campanita.informar(error instanceof Error ? error.message : 'No se pudo resolver la solicitud.');
            actions.forEach(action => { action.disabled = false; });
        }
    }

    function renderizarSolicitud(solicitud: SolicitudAbierta): HTMLLIElement {
        const item = element('li');
        item.className = 'notification-request';
        const materia = element('span', solicitud.materia);
        materia.className = 'notification-name';
        const actions = element('div');
        actions.className = 'admin-notification-actions';
        const aceptar = element('button', 'Aceptar');
        aceptar.type = 'button';
        aceptar.className = 'admin-notification-action accept';
        aceptar.onclick = () => { void resolver(solicitud, 'aceptada', [aceptar, rechazar]); };
        const rechazar = element('button', 'rechazar');
        rechazar.type = 'button';
        rechazar.className = 'admin-notification-action reject';
        rechazar.onclick = () => { void resolver(solicitud, 'rechazada', [aceptar, rechazar]); };
        actions.append(aceptar, rechazar);
        item.append(materia, actions);
        return item;
    }

    return {
        async cargar() {
            const abiertas: SolicitudAbierta[] = [];
            let page = 1;
            while (true) {
                const response = await loadEntity('solicitudes', {where: {estado: 'abierta'}, page});
                response.rows.forEach((row, index) => {
                    if (row['estado'] !== 'abierta') return;
                    const version = response.versions[index];
                    if (typeof row['id'] !== 'string' || typeof row['materia'] !== 'string' || typeof version !== 'string') {
                        throw new Error('El servidor devolvió una solicitud de materia inválida.');
                    }
                    abiertas.push({id: row['id'], materia: row['materia'], version});
                });
                if (response.window.kind === 'complete' ||
                    response.window.page * response.browsing.pageSize >= response.window.matched) break;
                page = response.window.page + 1;
            }
            solicitudes = abiertas;
        },
        hayNovedades: () => solicitudes.length > 0,
        secciones() {
            const section = element('section');
            section.append(element('h3', 'Solicitudes de materias'));
            if (solicitudes.length) {
                const list = element('ul');
                list.className = 'notification-list';
                list.append(...solicitudes.map(renderizarSolicitud));
                section.append(list);
                const footer = element('div');
                footer.className = 'admin-notification-footer';
                const more = element('button', 'Más información');
                more.type = 'button';
                more.className = 'admin-notification-more';
                more.onclick = () => {
                    campanita.cerrar();
                    void abrirSolicitudesMaterias();
                };
                footer.append(more);
                section.append(footer);
            } else {
                section.append(element('p', 'No tienes notificaciones'));
            }
            return [section];
        },
    };
}
