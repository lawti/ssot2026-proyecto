import type {AlumnoClasesResponse, AusenciaRequest, CausaCierre, EstadoClase, AusenciaResponse, AvisosClaseResponse, AvisosClaseVistosRequest} from '../backend/browser-contract.js';
import type {AlumnosBusquedaResponse, AmistadesDisponiblesResponse, AmistadesResponse, AvisosAmistadResponse, AvisosVistosRequest, InvitacionesClaseResponse, RespuestaAmistad, RespuestaAmistadRequest, RespuestaInvitacionClase, RespuestaInvitacionClaseRequest, SolicitudAmistadRequest} from '../backend/browser-contract.js';
import type {ApiError, AuthenticatedUser, ConfiguracionBusquedaHorario, DeleteDependencyCheck, DocenteClase, DocenteDatosPersonalesResponse, DocenteHorariosResponse, DocenteMateriasResponse, DocenteReservaResponse, DocentesBusquedaHorarioResponse, DocentesBusquedaResponse, DocenteSolicitudesDisponiblesResponse, DocenteSolicitudesPendientesResponse, EntityCreate, EntityKey, EntityName, EntityNamesResponse, EntityResponse, EntityUpdate, LoginResponse, PerfilRequest, PerfilResponse, PeriodicidadClase, RecoveryCodesResponse, RegistroCampos, RegistroMaterias, RegistroRequest, RegistroResponse, ReservaClaseRequest, ReservaClaseResponse} from '../backend/browser-contract.js';
import type {ApiError, AuthenticatedUser, ConfiguracionBusquedaHorario, DeleteDependencyCheck, DocenteClase, DocenteDatosPersonalesResponse, DocenteHorariosResponse, DocenteMateriasResponse, DocenteReservaResponse, DocentesBusquedaHorarioResponse, DocentesBusquedaResponse, DocenteSolicitudesDisponiblesResponse, DocenteSolicitudesPendientesResponse, EntityCreate, EntityKey, EntityName, EntityNamesResponse, EntityResponse, EntityUpdate, LoginResponse, PerfilRequest, PerfilResponse, PeriodicidadClase, RecoveryCodesResponse, RegistroCampos, RegistroMaterias, RegistroRequest, RegistroResponse, ReservaClaseRequest, ReservaClaseResponse, SolicitudSolicitantesResponse} from '../backend/browser-contract.js';
import type {Problem} from 'system-definition';
import type {EntityName as ChangedEntity, EntityQuery} from '../backend/browser-contract.js';
import {messageOf} from './messages.js';
import {disponibilidadValida} from './disponibilidad.js';

export class ApiRequestError extends Error {
    readonly problems: readonly Problem[];
    constructor(message: string, problems: readonly Problem[] = []) {
        super(problems.length ? problems.map(problem => messageOf(problem)).join(' ') : message);
        this.problems = problems;
    }
}

const sessionKey = 'ssot-session-token';
let token: string | undefined;
try { token = sessionStorage.getItem(sessionKey) ?? undefined; } catch {}
function storeToken(value: string | undefined): void {
    token = value;
    try {
        if (value) sessionStorage.setItem(sessionKey, value);
        else sessionStorage.removeItem(sessionKey);
    } catch {} // Memory-only login still works when browser storage is unavailable.
}
export const isAuthenticated = (): boolean => token !== undefined;
export function clearSession(): void { storeToken(undefined); }

type RequestPolicy = {requiresAuthentication?: boolean};
async function request(path: string, method = 'GET', body?: unknown, signal?: AbortSignal, policy: RequestPolicy = {}): Promise<Response> {
    const requiresAuthentication = policy.requiresAuthentication ?? true;
    const requestToken = requiresAuthentication ? token : undefined;
    const response = await fetch(path, {
        method,
        headers: {'Content-Type': 'application/json', ...(requestToken ? {Authorization: `Bearer ${requestToken}`} : {})},
        cache: 'no-store',
        ...(signal ? {signal} : {}),
        ...(body === undefined ? {} : {body: JSON.stringify(body)}),
    });
    if (!response.ok) {
        if (response.status === 401 && requiresAuthentication && token === requestToken) {
            clearSession();
            window.dispatchEvent(new Event('sessionexpired'));
        }
        const error = await response.json() as ApiError;
        throw new ApiRequestError(error.error, error.problems ?? []);
    }
    return response;
}

const path = (name: EntityName) => `/api/entities/${encodeURIComponent(name)}`;
export async function listEntities(): Promise<EntityNamesResponse> {
    return (await request('/api/entities')).json() as Promise<EntityNamesResponse>;
}
export async function loadEntity(name: EntityName, query?: EntityQuery): Promise<EntityResponse> {
    return (await request(`${path(name)}?query=${encodeURIComponent(JSON.stringify(query ?? {}))}`)).json() as Promise<EntityResponse>;
}

export function watchEntities(changed: (name: ChangedEntity | null) => void): () => void {
    const controller = new AbortController();
    // A data request can fail while the event connection itself survives a short outage.
    window.addEventListener('online', () => changed(null), {signal: controller.signal});
    void (async () => {
        while (!controller.signal.aborted && isAuthenticated()) {
            try {
                const response = await request('/api/events', 'GET', undefined, controller.signal);
                const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
                let pending = '';
                try {
                    while (!controller.signal.aborted) {
                        const {done, value} = await reader.read();
                        if (done) break;
                        pending += value;
                        let end: number;
                        while ((end = pending.indexOf('\n')) >= 0) {
                            const line = pending.slice(0, end);
                            pending = pending.slice(end + 1);
                            if (line.startsWith('data: ')) changed(JSON.parse(line.slice(6)) as ChangedEntity | null);
                        }
                    }
                } finally { reader.releaseLock(); }
            } catch {
                if (controller.signal.aborted || !isAuthenticated()) return;
            }
            // Transport reconnect delay, not a data freshness interval.
            await new Promise<void>(resolve => {
                const cancel = () => { clearTimeout(timer); resolve(); };
                const timer = setTimeout(() => { controller.signal.removeEventListener('abort', cancel); resolve(); }, 1000);
                controller.signal.addEventListener('abort', cancel, {once: true});
            });
        }
    })();
    return () => controller.abort();
}
export async function createRow(name: EntityName, row: EntityCreate): Promise<void> {
    await request(path(name), 'POST', row);
}
export async function updateRow(name: EntityName, update: EntityUpdate): Promise<void> {
    await request(path(name), 'PUT', update);
}
export async function deleteRow(name: EntityName, key: EntityKey): Promise<void> {
    await request(path(name), 'DELETE', key);
}
export async function checkDeleteDependencies(name: EntityName, keys: EntityKey[]): Promise<DeleteDependencyCheck> {
    return (await request(`${path(name)}/delete-check`, 'POST', {keys})).json() as Promise<DeleteDependencyCheck>;
}
export async function deleteRows(name: EntityName, keys: EntityKey[]): Promise<void> {
    await request(`${path(name)}/bulk-delete`, 'POST', {keys});
}

export async function login(usuario: string, contrasena: string): Promise<LoginResponse> {
    const session = await (await request('/api/auth/login', 'POST', {usuario, contrasena}, undefined, {requiresAuthentication: false})).json() as LoginResponse;
    storeToken(session.token);
    return session;
}
export async function registroCampos(): Promise<RegistroCampos> {
    return (await request('/api/registro', 'GET', undefined, undefined, {requiresAuthentication: false})).json() as Promise<RegistroCampos>;
}
export async function registroMaterias(q?: string): Promise<RegistroMaterias> {
    return (await request(`/api/registro/materias${q ? `?q=${encodeURIComponent(q)}` : ''}`, 'GET', undefined, undefined, {requiresAuthentication: false})).json() as Promise<RegistroMaterias>;
}
function esDocenteDatosPersonalesResponse(value: unknown): value is DocenteDatosPersonalesResponse {
    if (typeof value !== 'object' || value === null ||
        !('nombre' in value) || !('apellido' in value) || !('email' in value) ||
        !('telefono' in value) || !('fecha_nacimiento' in value) || !('descripcion' in value) || !('direccion' in value)) {
        return false;
    }
    return typeof value.nombre === 'string' && typeof value.apellido === 'string' &&
        (typeof value.email === 'string' || value.email === null) &&
        (typeof value.telefono === 'string' || value.telefono === null) &&
        (typeof value.fecha_nacimiento === 'string' || value.fecha_nacimiento === null) &&
        (typeof value.descripcion === 'string' || value.descripcion === null) &&
        (typeof value.direccion === 'string' || value.direccion === null);
}
export async function obtenerDatosPersonalesDocente(): Promise<DocenteDatosPersonalesResponse> {
    const response: unknown = await (await request('/api/docentes/perfil')).json();
    if (!esDocenteDatosPersonalesResponse(response)) {
        throw new Error('El servidor devolvió datos personales de docente inválidos.');
    }
    return response;
}
export async function guardarDatosPersonalesDocente(datos: DocenteDatosPersonalesResponse): Promise<void> {
    await request('/api/docentes/perfil', 'PUT', datos);
}
function esDocenteMateriasResponse(value: unknown): value is DocenteMateriasResponse {
    return typeof value === 'object' && value !== null && 'materias' in value &&
        Array.isArray(value.materias) && value.materias.every(materia => typeof materia === 'string');
}
export async function obtenerMateriasDocente(): Promise<DocenteMateriasResponse> {
    const response: unknown = await (await request('/api/docentes/materias')).json();
    if (!esDocenteMateriasResponse(response)) {
        throw new Error('El servidor devolvió una lista de materias inválida.');
    }
    return response;
}
export async function obtenerMateriasDisponiblesDocente(q?: string): Promise<RegistroMaterias> {
    const query = new URLSearchParams();
    if (q) query.set('q', q);
    return (await request(`/api/docentes/materias/disponibles${query.size ? `?${query}` : ''}`))
        .json() as Promise<RegistroMaterias>;
}
export async function agregarMateriasDocente(materias: readonly string[]): Promise<void> {
    await request('/api/docentes/materias', 'POST', {materias});
}
export async function eliminarMateriasDocente(materias: readonly string[]): Promise<void> {
    await request('/api/docentes/materias', 'DELETE', {materias});
}
function esDocenteSolicitudesPendientesResponse(value: unknown): value is DocenteSolicitudesPendientesResponse {
    return typeof value === 'object' && value !== null && 'solicitudes' in value &&
        Array.isArray(value.solicitudes) && value.solicitudes.every(solicitud =>
            typeof solicitud === 'object' && solicitud !== null &&
            'id' in solicitud && typeof solicitud.id === 'string' &&
            'materia' in solicitud && typeof solicitud.materia === 'string' &&
            'aprobada' in solicitud && typeof solicitud.aprobada === 'boolean');
}
export async function obtenerSolicitudesPendientesDocente(): Promise<DocenteSolicitudesPendientesResponse> {
    const response: unknown = await (await request('/api/docentes/solicitudes')).json();
    if (!esDocenteSolicitudesPendientesResponse(response)) {
        throw new Error('El servidor devolvió una lista de solicitudes inválida.');
    }
    return response;
}
export async function retirarSolicitudesDocente(ids: readonly string[]): Promise<void> {
    await request('/api/docentes/solicitudes', 'DELETE', {ids});
}
export async function guardarDecisionesSolicitudesDocente(
    aceptar: readonly string[], rechazar: readonly string[],
): Promise<void> {
    await request('/api/docentes/solicitudes/decisiones', 'POST', {aceptar, rechazar});
}
function esDocenteSolicitudesDisponiblesResponse(value: unknown): value is DocenteSolicitudesDisponiblesResponse {
    return typeof value === 'object' && value !== null && 'solicitudes' in value &&
        Array.isArray(value.solicitudes) && value.solicitudes.every(solicitud =>
            typeof solicitud === 'object' && solicitud !== null &&
            'id' in solicitud && typeof solicitud.id === 'string' &&
            'materia' in solicitud && typeof solicitud.materia === 'string');
}
export async function obtenerSolicitudesDisponiblesDocente(q?: string): Promise<DocenteSolicitudesDisponiblesResponse> {
    const query = new URLSearchParams();
    if (q) query.set('q', q);
    const response: unknown = await (await request(
        `/api/docentes/solicitudes/disponibles${query.size ? `?${query}` : ''}`,
    )).json();
    if (!esDocenteSolicitudesDisponiblesResponse(response)) {
        throw new Error('El servidor devolvió una lista de solicitudes activas inválida.');
    }
    return response;
}
export async function solicitarMateriasDocente(
    ids: readonly string[], nuevaMateria?: string,
): Promise<DocenteSolicitudesPendientesResponse> {
    const response: unknown = await (await request('/api/docentes/solicitudes', 'POST', {
        solicitudes: ids,
        nuevaMateria: nuevaMateria ?? null,
    })).json();
    if (!esDocenteSolicitudesPendientesResponse(response)) {
        throw new Error('El servidor devolvió una confirmación de solicitud inválida.');
    }
    return response;
}
function esSolicitudSolicitantesResponse(value: unknown): value is SolicitudSolicitantesResponse {
    return typeof value === 'object' && value !== null && 'solicitantes' in value &&
        Array.isArray(value.solicitantes) && value.solicitantes.every(solicitante =>
            typeof solicitante === 'object' && solicitante !== null &&
            'nombre' in solicitante && typeof solicitante.nombre === 'string' &&
            'apellido' in solicitante && typeof solicitante.apellido === 'string' &&
            'usuario' in solicitante && typeof solicitante.usuario === 'string');
}
export async function obtenerSolicitantesSolicitud(id: string): Promise<SolicitudSolicitantesResponse> {
    const response: unknown = await (await request(
        `/api/admin/solicitudes/${encodeURIComponent(id)}/solicitantes`,
    )).json();
    if (!esSolicitudSolicitantesResponse(response)) {
        throw new Error('El servidor devolvió una lista de docentes solicitantes inválida.');
    }
    return response;
}
export async function buscarDocentes(q: string, limit?: number): Promise<DocentesBusquedaResponse> {
    const query = new URLSearchParams({q});
    if (limit !== undefined) query.set('limit', String(limit));
    return (await request(`/api/alumnos/docentes?${query}`)).json() as Promise<DocentesBusquedaResponse>;
}
function esDocenteHorariosResponse(value: unknown): value is DocenteHorariosResponse {
    if (typeof value !== 'object' || value === null ||
        !('disponibilidad' in value) || !('disponibilidadPendiente' in value) || !('disponibilidadConfirmada' in value)) return false;
    return (value.disponibilidad === null || (typeof value.disponibilidad === 'string' && disponibilidadValida(value.disponibilidad))) &&
        typeof value.disponibilidadPendiente === 'string' && disponibilidadValida(value.disponibilidadPendiente) &&
        typeof value.disponibilidadConfirmada === 'string' && disponibilidadValida(value.disponibilidadConfirmada);
}
export async function obtenerHorariosDocente(): Promise<DocenteHorariosResponse> {
    const response: unknown = await (await request('/api/docentes/horarios')).json();
    if (!esDocenteHorariosResponse(response)) throw new Error('El servidor devolvió horarios de docente inválidos.');
    return response;
}
export async function actualizarDisponibilidadDocente(disponibilidad: string): Promise<void> {
    await request('/api/docentes/horarios', 'PUT', {disponibilidad});
}
/* Los estados de clase del SSOT: el Record obliga a listarlos todos, así que si value-types.ts
   agrega uno el compilador avisa acá. */
const estadosClase: Record<EstadoClase, true> = {
    pendiente: true, aceptada: true, rechazada: true, cancelada: true, cerrada: true, retirada: true,
};
const causasCierre: Record<CausaCierre, true> = {docente: true, sin_alumnos: true, bajas: true, choque: true};
function esDocenteClase(value: unknown): value is DocenteClase {
    if (typeof value !== 'object' || value === null ||
        !('id' in value) || typeof value.id !== 'string' ||
        !('materia' in value) || typeof value.materia !== 'string' ||
        !('presencial' in value) || typeof value.presencial !== 'boolean' ||
        !('ubicacion' in value) || (typeof value.ubicacion !== 'string' && value.ubicacion !== null) ||
        !('motivoCancelacion' in value) || (typeof value.motivoCancelacion !== 'string' && value.motivoCancelacion !== null) ||
        !('estado' in value) || typeof value.estado !== 'string' || !Object.hasOwn(estadosClase, value.estado) ||
        !('causaCierre' in value) || (value.causaCierre !== null &&
            (typeof value.causaCierre !== 'string' || !Object.hasOwn(causasCierre, value.causaCierre))) ||
        !('participantes' in value) || !Array.isArray(value.participantes) ||
        !('horarios' in value) || !Array.isArray(value.horarios)) return false;
    return value.participantes.every(participante =>
        typeof participante === 'object' && participante !== null &&
        'alumno' in participante && typeof participante.alumno === 'string' &&
        'nombre' in participante && typeof participante.nombre === 'string' &&
        'apellido' in participante && typeof participante.apellido === 'string' &&
        'estado' in participante && (participante.estado === 'aceptado' || participante.estado === 'pendiente')) &&
        value.horarios.every((horario: unknown) =>
            typeof horario === 'object' && horario !== null &&
            'fechaInicio' in horario && typeof horario.fechaInicio === 'string' &&
            'horaInicio' in horario && typeof horario.horaInicio === 'string' &&
            'horaFin' in horario && typeof horario.horaFin === 'string' &&
            'intervalo' in horario && typeof horario.intervalo === 'number' && Number.isSafeInteger(horario.intervalo) && horario.intervalo > 0 &&
            'repeticiones' in horario && (horario.repeticiones === null ||
                (typeof horario.repeticiones === 'number' && Number.isSafeInteger(horario.repeticiones) && horario.repeticiones > 0)) &&
            'cancelaciones' in horario && Array.isArray(horario.cancelaciones) &&
            horario.cancelaciones.every((cancelacion: unknown) =>
                typeof cancelacion === 'object' && cancelacion !== null &&
                'fecha' in cancelacion && typeof cancelacion.fecha === 'string' &&
                'motivo' in cancelacion && typeof cancelacion.motivo === 'string') &&
            'ausencias' in horario && Array.isArray(horario.ausencias) &&
            horario.ausencias.every((ausencia: unknown) =>
                typeof ausencia === 'object' && ausencia !== null &&
                'fecha' in ausencia && typeof ausencia.fecha === 'string' &&
                'alumno' in ausencia && typeof ausencia.alumno === 'string' &&
                'nombre' in ausencia && typeof ausencia.nombre === 'string' &&
                'apellido' in ausencia && typeof ausencia.apellido === 'string' &&
                'motivo' in ausencia && (ausencia.motivo === null || typeof ausencia.motivo === 'string')));
}
export async function obtenerClasesDocente(): Promise<DocenteClase[]> {
    const response: unknown = await (await request('/api/docentes/clases')).json();
    if (typeof response !== 'object' || response === null || !('clases' in response) ||
        !Array.isArray(response.clases) || !response.clases.every(esDocenteClase)) {
        throw new Error('El servidor devolvió una lista de clases inválida.');
    }
    return response.clases;
}
export async function obtenerClasesFinalizadasDocente(): Promise<DocenteClase[]> {
    const response: unknown = await (await request('/api/docentes/clases/finalizadas')).json();
    if (typeof response !== 'object' || response === null || !('clases' in response) ||
        !Array.isArray(response.clases) || !response.clases.every(esDocenteClase)) {
        throw new Error('El servidor devolvió una lista de clases finalizadas inválida.');
    }
    return response.clases;
}
export async function obtenerSolicitudesClasesDocente(): Promise<DocenteClase[]> {
    const response: unknown = await (await request('/api/docentes/clases/solicitudes')).json();
    if (typeof response !== 'object' || response === null || !('clases' in response) ||
        !Array.isArray(response.clases) || !response.clases.every(esDocenteClase)) {
        throw new Error('El servidor devolvió una lista de solicitudes de clase inválida.');
    }
    return response.clases;
}
// ubicacion: la URL de una clase virtual, al aceptarla
export async function responderSolicitudClaseDocente(
    clase: string, decision: 'aceptar' | 'rechazar', motivo: string | null = null, ubicacion?: string,
): Promise<void> {
    await request(`/api/docentes/clases/solicitudes/${encodeURIComponent(clase)}`, 'PUT',
        {decision, motivo, ...(ubicacion === undefined ? {} : {ubicacion})});
}
export type CancelacionPuntualDocente = {
    fecha_inicio: string;
    hora_inicio: string;
    fecha: string;
    motivo: string;
};
export async function cancelarOcurrenciaDocente(clase: string, cancelacion: CancelacionPuntualDocente): Promise<void> {
    await request(`/api/docentes/clases/${encodeURIComponent(clase)}/cancelaciones`, 'POST', cancelacion);
}
export async function cancelarClaseDocente(clase: string, motivo: string | null): Promise<void> {
    await request(`/api/docentes/clases/${encodeURIComponent(clase)}/cancelar`, 'PUT', {motivo});
}
const amistades = '/api/alumnos/amistades';
export async function buscarAlumnos(q: string, limit?: number): Promise<AlumnosBusquedaResponse> {
    const query = new URLSearchParams({q});
    if (limit !== undefined) query.set('limit', String(limit));
    return (await request(`${amistades}/busqueda?${query}`)).json() as Promise<AlumnosBusquedaResponse>;
}
export async function enviarSolicitudAmistad(usuario: string): Promise<void> {
    await request(amistades, 'POST', {usuario} satisfies SolicitudAmistadRequest);
}
export async function listarAmistades(): Promise<AmistadesResponse> {
    return (await request(amistades)).json() as Promise<AmistadesResponse>;
}
export async function listarAmistadesDisponibles(reserva: ReservaClaseRequest): Promise<AmistadesDisponiblesResponse> {
    return (await request(`${amistades}/disponibles`, 'POST', reserva)).json() as Promise<AmistadesDisponiblesResponse>;
}
export async function responderAmistad(usuario: string, estado: RespuestaAmistad): Promise<void> {
    await request(`${amistades}/${encodeURIComponent(usuario)}`, 'PUT', {estado} satisfies RespuestaAmistadRequest);
}
export async function listarInvitacionesClase(): Promise<InvitacionesClaseResponse> {
    return (await request('/api/alumnos/invitaciones')).json() as Promise<InvitacionesClaseResponse>;
}
export async function responderInvitacionClase(clase: string, estado: RespuestaInvitacionClase): Promise<void> {
    await request(`/api/alumnos/invitaciones/${encodeURIComponent(clase)}`, 'PUT',
        {estado} satisfies RespuestaInvitacionClaseRequest);
}
// elimina un amigo o desbloquea a un alumno
export async function borrarAmistad(usuario: string): Promise<void> {
    await request(`${amistades}/${encodeURIComponent(usuario)}`, 'DELETE');
}
export async function avisosAmistad(): Promise<AvisosAmistadResponse> {
    return (await request(`${amistades}/avisos`)).json() as Promise<AvisosAmistadResponse>;
}
export async function marcarAvisosVistos(usuarios: string[]): Promise<void> {
    await request(`${amistades}/avisos/vistos`, 'POST', {usuarios} satisfies AvisosVistosRequest);
}
function esDocenteReservaResponse(value: unknown): value is DocenteReservaResponse {
    return typeof value === 'object' && value !== null && 'tieneDireccion' in value &&
        typeof value.tieneDireccion === 'boolean' &&
        'disponibilidad' in value &&
        (value.disponibilidad === null ||
            typeof value.disponibilidad === 'string' && disponibilidadValida(value.disponibilidad));
}
export async function obtenerDatosReservaDocente(usuario: string): Promise<DocenteReservaResponse> {
    const response: unknown = await (await request(
        `/api/alumnos/docentes/${encodeURIComponent(usuario)}/reserva`,
    )).json();
    if (!esDocenteReservaResponse(response)) throw new Error('El servidor devolvió datos de docente inválidos.');
    return response;
}
function esReservaClaseResponse(value: unknown): value is ReservaClaseResponse {
    return typeof value === 'object' && value !== null &&
        'clase' in value && typeof value.clase === 'string' &&
        'estado' in value && value.estado === 'pendiente' &&
        'estadoParticipante' in value && value.estadoParticipante === 'aceptado';
}
export async function reservarClase(reserva: ReservaClaseRequest): Promise<ReservaClaseResponse> {
    const response: unknown = await (await request('/api/alumnos/reservas', 'POST', reserva)).json();
    if (!esReservaClaseResponse(response)) throw new Error('El servidor devolvió una confirmación de reserva inválida.');
    return response;
}
export async function buscarDocentesPorHorario(
    disponibilidad: string, duracionMinutos: number, materias: readonly string[] = [],
    periodicidad?: PeriodicidadClase, fechaInicio?: string, docenteUsuario?: string,
): Promise<DocentesBusquedaHorarioResponse> {
    const query = new URLSearchParams({disponibilidad, duracion: String(duracionMinutos)});
    for (const materia of materias) query.append('materia', materia);
    if (periodicidad) {
        query.set('intervaloSemanas', String(periodicidad.intervaloSemanas));
        query.set('repeticiones', periodicidad.repeticiones === null ? 'null' : String(periodicidad.repeticiones));
    }
    if (fechaInicio) query.set('fechaInicio', fechaInicio);
    if (docenteUsuario) query.set('docente', docenteUsuario);
    return (await request(`/api/alumnos/docentes/horarios?${query}`)).json() as Promise<DocentesBusquedaHorarioResponse>;
}
function esDuracionClaseConfig(value: unknown): value is ConfiguracionBusquedaHorario {
    if (typeof value !== 'object' || value === null ||
        !('minimoMinutos' in value) || !('maximoMinutos' in value) || !('pasoMinutos' in value) ||
        !('fechaHoy' in value) || !('semanasVisibles' in value) || !('largoBusqueda' in value) ||
        !('frecuenciasSemanas' in value)) return false;
    const {minimoMinutos, maximoMinutos, pasoMinutos, fechaHoy, semanasVisibles, largoBusqueda, frecuenciasSemanas} = value;
    const esEnteroSeguro = (numero: unknown): numero is number =>
        typeof numero === 'number' && Number.isSafeInteger(numero);
    const esListaFrecuenciasValida = (frecuencias: unknown): frecuencias is number[] => {
        if (!Array.isArray(frecuencias) || !frecuencias.length) return false;
        let anterior = 0;
        for (const frecuencia of frecuencias) {
            if (!esEnteroSeguro(frecuencia) || frecuencia <= anterior) return false;
            anterior = frecuencia;
        }
        return true;
    };
    return esEnteroSeguro(minimoMinutos) && esEnteroSeguro(maximoMinutos) &&
        esEnteroSeguro(pasoMinutos) && minimoMinutos > 0 && maximoMinutos >= minimoMinutos &&
        pasoMinutos > 0 && minimoMinutos % pasoMinutos === 0 && (maximoMinutos - minimoMinutos) % pasoMinutos === 0 &&
        typeof fechaHoy === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(fechaHoy) && !fechaHoy.startsWith('0000') &&
        esEnteroSeguro(semanasVisibles) && semanasVisibles > 0 && esEnteroSeguro(largoBusqueda) && largoBusqueda > 0 &&
        esListaFrecuenciasValida(frecuenciasSemanas);
}
export async function obtenerDuracionClaseConfig(): Promise<ConfiguracionBusquedaHorario> {
    const config: unknown = await (await request('/api/alumnos/docentes/horarios/configuracion')).json();
    if (!esDuracionClaseConfig(config)) throw new Error('El servidor devolvió una configuración de búsqueda inválida.');
    return config;
}
// los datos personales de quien inició sesión (#80): los campos salen del SSOT, como en el alta
export async function obtenerPerfil(): Promise<PerfilResponse> {
    return (await request('/api/perfil')).json() as Promise<PerfilResponse>;
}
/* Guardar cambia el usuario, y eso renueva su versión de sesión (SSOT): el servidor devuelve un token
   nuevo para seguir adentro; las demás sesiones de la cuenta se cierran. */
export async function guardarPerfil(perfil: PerfilRequest): Promise<void> {
    const result = await (await request('/api/perfil', 'PUT', perfil)).json() as LoginResponse;
    storeToken(result.token);
}
// el alta deja la sesión iniciada, igual que login()
export async function register(registro: RegistroRequest): Promise<RegistroResponse> {
    const result = await (await request('/api/registro', 'POST', registro, undefined, {requiresAuthentication: false})).json() as RegistroResponse;
    storeToken(result.token);
    return result;
}
export async function restoreSession(): Promise<AuthenticatedUser | undefined> {
    if (!token) return undefined;
    try { return (await request('/api/auth/me')).json() as Promise<AuthenticatedUser>; }
    catch (error) { if (!token) return undefined; throw error; }
}
export async function logout(): Promise<void> {
    const pending = request('/api/auth/logout', 'POST', {});
    clearSession();
    await pending;
}
export async function recover(usuario: string, codigo: string, contrasena: string): Promise<RecoveryCodesResponse> {
    return (await request('/api/auth/recover', 'POST', {usuario, codigo, contrasena}, undefined, {requiresAuthentication: false})).json() as Promise<RecoveryCodesResponse>;
}
export async function generateRecoveryCodes(contrasena: string): Promise<RecoveryCodesResponse> {
    return (await request('/api/auth/recovery-codes', 'POST', {contrasena})).json() as Promise<RecoveryCodesResponse>;
}
export async function changePassword(contrasenaActual: string, contrasena: string): Promise<RecoveryCodesResponse> {
    const response = await request('/api/auth/password', 'POST', {contrasenaActual, contrasena});
    clearSession();
    return response.json() as Promise<RecoveryCodesResponse>;
}

// las solicitudes de clase del alumno: verlas y bajarse (nadie la retira para todos)
export async function listarClasesAlumno(): Promise<AlumnoClasesResponse> {
    return (await request('/api/alumnos/clases')).json() as Promise<AlumnoClasesResponse>;
}
export async function bajarseDeClase(clase: string): Promise<void> {
    await request(`/api/alumnos/clases/${encodeURIComponent(clase)}/baja`, 'POST', {});
}
// los avisos de clases de la campanita, para alumnos y docentes
export async function listarAvisosClase(): Promise<AvisosClaseResponse> {
    return (await request('/api/clases/avisos')).json() as Promise<AvisosClaseResponse>;
}
export async function marcarAvisosClaseVistos(ids: string[]): Promise<void> {
    await request('/api/clases/avisos/vistos', 'POST', {ids} satisfies AvisosClaseVistosRequest);
}
// faltar a las repeticiones de una clase aceptada entre dos fechas, o volver a una
export async function faltarAClase(clase: string, ausencia: AusenciaRequest): Promise<AusenciaResponse> {
    return (await request(`/api/alumnos/clases/${encodeURIComponent(clase)}/ausencias`, 'POST', ausencia)).json() as Promise<AusenciaResponse>;
}
export async function volverAClase(clase: string, fecha: string): Promise<void> {
    await request(`/api/alumnos/clases/${encodeURIComponent(clase)}/ausencias/${encodeURIComponent(fecha)}`, 'DELETE');
}
