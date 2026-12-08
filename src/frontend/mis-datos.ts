/* Mis datos (#80): quien inició sesión corrige sus datos personales. Los campos y las reglas salen
   del SSOT (GET /api/perfil), y se dibujan con el mismo editor de valores que el registro y la
   planilla; el servidor valida igual que en el alta. El nombre de usuario y la contraseña no van
   acá: la contraseña se cambia en Mi cuenta. */

import type {EntityInputColumn, EntityRow, FieldValue, PerfilResponse} from '../backend/browser-contract.js';
import {ApiRequestError, guardarPerfil, obtenerPerfil} from './api.js';
import {element} from './dom.js';
import {messageOf} from './messages.js';
import {createValueField} from './value-field.js';

type Campo = {column: EntityInputColumn; field: HTMLElement; error: HTMLElement; read: () => FieldValue | undefined};

function crearCampos(columns: readonly EntityInputColumn[], valores: EntityRow, container: HTMLElement): Campo[] {
    return columns.map(column => {
        const editor = createValueField(column, valores[column.name] ?? null);
        const error = element('span');
        error.className = 'field-error';
        editor.field.append(error);
        container.append(editor.field);
        return {column, field: editor.field, error, read: editor.read as () => FieldValue | undefined};
    });
}
const leer = (campos: readonly Campo[]): EntityRow =>
    Object.fromEntries(campos.map(campo => [campo.column.name, campo.read() ?? null]));

export function crearMisDatos(container: HTMLElement): void {
    const titulo = element('h1', 'Mis datos');
    const ayuda = element('p', 'Corregí tus datos personales. El usuario no se cambia; la contraseña, desde Mi cuenta.');
    ayuda.className = 'muted';
    const status = element('p');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    status.dataset['temporal'] = ''; // el aviso de cada acción se borra solo (mensajes-temporales.ts)
    const form = element('form');
    form.className = 'mis-datos';
    form.noValidate = true;
    container.replaceChildren(titulo, ayuda, status, form);

    let campos: Campo[] = [];
    let partes: {usuario: Campo[]; perfil: Campo[]} = {usuario: [], perfil: []};

    function dibujar(perfil: PerfilResponse): void {
        const usuario = element('fieldset');
        usuario.append(element('legend', 'Tus datos'));
        const propios = element('fieldset');
        propios.append(element('legend', perfil.rol === 'docente' ? 'Como docente' : 'Como alumno'));
        partes = {
            usuario: crearCampos(perfil.campos.usuario, perfil.valores.usuario, usuario),
            perfil: crearCampos(perfil.campos.perfil, perfil.valores.perfil, propios),
        };
        campos = [...partes.usuario, ...partes.perfil];
        const acciones = element('div');
        acciones.className = 'actions';
        const guardar = element('button', 'Guardar cambios');
        guardar.type = 'submit';
        guardar.className = 'primary';
        acciones.append(guardar);
        form.replaceChildren(usuario, ...(perfil.campos.perfil.length ? [propios] : []), acciones);
    }

    // cada problema del servidor va al campo que nombra (los nombres no se repiten entre las dos partes)
    function mostrarProblemas(problems: ApiRequestError['problems']): boolean {
        let ubicados = false;
        for (const campo of campos) {
            campo.error.textContent = problems.filter(problem => problem.field === campo.column.name)
                .map(problem => messageOf(problem, campo.column.constraints)).join('; ');
            campo.field.classList.toggle('has-error', !!campo.error.textContent);
            ubicados ||= !!campo.error.textContent;
        }
        return ubicados;
    }

    form.addEventListener('submit', event => {
        event.preventDefault();
        if (!form.reportValidity()) return;
        mostrarProblemas([]);
        const boton = form.querySelector<HTMLButtonElement>('button[type=submit]');
        if (boton) boton.disabled = true;
        status.textContent = 'Guardando…';
        void guardarPerfil({usuario: leer(partes.usuario), perfil: leer(partes.perfil)})
            .then(() => { status.textContent = 'Tus datos se guardaron.'; })
            .catch((error: unknown) => {
                const ubicados = error instanceof ApiRequestError && mostrarProblemas(error.problems);
                status.textContent = ubicados ? 'Revisá los campos marcados.'
                    : error instanceof Error ? error.message : 'No se pudieron guardar tus datos.';
            })
            .finally(() => { if (boton) boton.disabled = false; });
    });

    status.textContent = 'Cargando tus datos…';
    void obtenerPerfil().then(perfil => {
        dibujar(perfil);
        status.textContent = '';
    }).catch((error: unknown) => {
        status.textContent = error instanceof Error ? error.message : 'No se pudieron cargar tus datos.';
    });
}
