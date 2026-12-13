/* Los datos personales de quien inició sesión (#80): el formulario que usan Mis datos del alumno y la
   Configuración del docente. Los campos y las reglas salen del SSOT (GET /api/perfil, que usa
   datos-personales.ts) y se dibujan con el mismo editor de valores que el registro y la planilla;
   el servidor valida igual que en el alta. El usuario y la contraseña no van acá: la contraseña se
   cambia en Mi cuenta. "Guardar" aparece cuando hay cambios, y quien lo usa puede preguntar si los hay
   (modificado) o tirarlos (descartar), por ejemplo antes de salir de la pantalla. */

import type {EntityInputColumn, EntityRow, FieldValue, PerfilResponse} from '../backend/browser-contract.js';
import {ApiRequestError, guardarPerfil, obtenerPerfil} from './api.js';
import {element} from './dom.js';
import {messageOf} from './messages.js';
import {createValueField} from './value-field.js';

type Campo = {column: EntityInputColumn; field: HTMLElement; error: HTMLElement; read: () => FieldValue | undefined};
type Partes = {usuario: Campo[]; perfil: Campo[]};

export type FormularioPerfil = {
    elemento: HTMLElement;
    /** Pide los datos al servidor y dibuja el formulario. */
    cargar(): Promise<void>;
    /** Si hay cambios sin guardar. */
    modificado(): boolean;
    /** Vuelve a lo último guardado. */
    descartar(): void;
};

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
const leerPartes = (partes: Partes): PerfilResponse['valores'] => ({usuario: leer(partes.usuario), perfil: leer(partes.perfil)});

/** alGuardar: después de guardar, por ejemplo para releer lo que depende de estos datos. */
export function crearFormularioPerfil({alGuardar}: {alGuardar?: () => void} = {}): FormularioPerfil {
    const elemento = element('div');
    elemento.className = 'mis-datos-contenedor';
    const status = element('p');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    status.dataset['temporal'] = ''; // el aviso de cada acción se borra solo (mensajes-temporales.ts)
    const form = element('form');
    form.className = 'mis-datos';
    form.noValidate = true;
    elemento.append(status, form);

    let perfil: PerfilResponse | undefined;
    let partes: Partes = {usuario: [], perfil: []};
    let guardados = '';
    let guardar: HTMLButtonElement | undefined;
    const actual = (): string => JSON.stringify(leerPartes(partes));
    const modificado = (): boolean => !!perfil && actual() !== guardados;
    const actualizarBoton = (): void => { if (guardar) guardar.hidden = !modificado(); };

    function dibujar(datos: PerfilResponse): void {
        perfil = datos;
        const usuario = element('fieldset');
        usuario.append(element('legend', 'Tus datos'));
        const propios = element('fieldset');
        propios.append(element('legend', datos.rol === 'docente' ? 'Como docente' : 'Como alumno'));
        partes = {
            usuario: crearCampos(datos.campos.usuario, datos.valores.usuario, usuario),
            perfil: crearCampos(datos.campos.perfil, datos.valores.perfil, propios),
        };
        guardados = actual();
        const acciones = element('div');
        acciones.className = 'actions';
        guardar = element('button', 'Guardar cambios');
        guardar.type = 'submit';
        guardar.className = 'primary';
        guardar.hidden = true;
        acciones.append(guardar);
        form.replaceChildren(usuario, ...(datos.campos.perfil.length ? [propios] : []), acciones);
    }
    form.addEventListener('input', actualizarBoton);
    form.addEventListener('change', actualizarBoton);

    // cada problema del servidor va al campo que nombra (los nombres no se repiten entre las dos partes)
    function mostrarProblemas(problems: ApiRequestError['problems']): boolean {
        let ubicados = false;
        for (const campo of [...partes.usuario, ...partes.perfil]) {
            campo.error.textContent = problems.filter(problem => problem.field === campo.column.name)
                .map(problem => messageOf(problem, campo.column.constraints)).join('; ');
            campo.field.classList.toggle('has-error', !!campo.error.textContent);
            ubicados ||= !!campo.error.textContent;
        }
        return ubicados;
    }

    form.addEventListener('submit', event => {
        event.preventDefault();
        if (!form.reportValidity() || !modificado()) return;
        mostrarProblemas([]);
        const datos = leerPartes(partes);
        if (guardar) guardar.disabled = true;
        status.textContent = 'Guardando…';
        void guardarPerfil(datos)
            .then(() => {
                guardados = JSON.stringify(datos);
                actualizarBoton();
                status.textContent = 'Tus datos se guardaron.';
                alGuardar?.();
            })
            .catch((error: unknown) => {
                const ubicados = error instanceof ApiRequestError && mostrarProblemas(error.problems);
                status.textContent = ubicados ? 'Revisá los campos marcados.'
                    : error instanceof Error ? error.message : 'No se pudieron guardar tus datos.';
            })
            .finally(() => { if (guardar) guardar.disabled = false; });
    });

    return {
        elemento,
        async cargar() {
            status.textContent = 'Cargando tus datos…';
            try {
                dibujar(await obtenerPerfil());
                status.textContent = '';
            } catch (error) {
                status.textContent = error instanceof Error ? error.message : 'No se pudieron cargar tus datos.';
            }
        },
        modificado,
        descartar() {
            if (!perfil) return;
            mostrarProblemas([]);
            // se dibuja de nuevo con lo último guardado
            dibujar({...perfil, valores: JSON.parse(guardados) as PerfilResponse['valores']});
            status.textContent = '';
        },
    };
}

/** Mis datos del alumno: la pantalla con el formulario. */
export function crearMisDatos(container: HTMLElement): void {
    const titulo = element('h1', 'Mis datos');
    const ayuda = element('p', 'Corregí tus datos personales. El usuario no se cambia; la contraseña, desde Mi cuenta.');
    ayuda.className = 'muted';
    const formulario = crearFormularioPerfil();
    container.replaceChildren(titulo, ayuda, formulario.elemento);
    void formulario.cargar();
}
