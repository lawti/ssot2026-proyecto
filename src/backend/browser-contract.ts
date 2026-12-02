// Public protocol: table names and field names are discovered through the API.
import type {Problem} from 'system-definition';
import type {appTypeDefs, InputConstraints} from './value-types.js';
import type {browsing} from './browsing.js';

export type EntityName = string;
export type FieldType = keyof typeof appTypeDefs;
export type FieldValue = (typeof appTypeDefs)[FieldType]['tsType'] | null;
export type EntityRow = Record<string, FieldValue>;
export type EntityKey = Record<string, NonNullable<FieldValue>>;
export type EntityCreate = EntityRow;
export type EntityInput = EntityRow;
export type EntityUpdate = {key: EntityKey; row: EntityInput; version: string};
export type EntityNamesResponse = {name: EntityName; label: string}[];
export type EntityQuery = {
    filter?: string; sort?: string; direction?: 'asc' | 'desc'; page?: number;
    where?: Readonly<Partial<EntityRow>>;
};
export type EntityWindow = {kind: 'complete'} | {kind: 'page'; total: number; matched: number; page: number};
export type EntityColumn = {name: string; label: string; type: FieldType; nullable: boolean; writable: boolean; constraints: InputConstraints};
export type EntityInputColumn = Omit<EntityColumn, 'writable'> & {optionalOnUpdate: boolean};
export type EntityForeignKey = {name: string; entity: EntityName; fields: Readonly<Record<string, string>>; displayFields: readonly string[]};
export type EntityResponse = {
    name: EntityName;
    label: string;
    browsing: typeof browsing;
    pk: readonly string[];
    columns: EntityColumn[];
    inputs: EntityInputColumn[];
    foreignKeys: EntityForeignKey[];
    rows: EntityRow[];
    versions: string[];
    window: EntityWindow;
};
export type DeleteDependencyBlocker = {entity: EntityName; relationship: string; count: number; keys: EntityKey[]};
export type DeleteDependencyCheck = {blockers: DeleteDependencyBlocker[]};
export type ApiError = {error: string; problems?: readonly Problem[]};
export type AuthenticatedUser = {id: string; usuario: string; rol: (typeof appTypeDefs.rol)['tsType']};
export type LoginResponse = {token: string; expiresIn: number; user: AuthenticatedUser};
export type RecoveryCodesResponse = {codes: string[]};
// Alta pública: los campos que pide cada parte del formulario, el pedido y la sesión que abre.
export type RolRegistrable = 'alumno' | 'docente';
// los campos del usuario, los del perfil de cada rol, y qué roles eligen además sus materias
export type RegistroCampos = {usuario: EntityInputColumn[]; perfiles: Record<RolRegistrable, EntityInputColumn[]>; eligenMaterias: RolRegistrable[]};
// materias: solo el docente, opcional; son nombres del catálogo (GET /api/registro/materias)
export type RegistroRequest = {rol: RolRegistrable; usuario: EntityRow; perfil: EntityRow; materias?: string[]};
/* completo: vino el catálogo entero y se filtra en el navegador; si no, son las coincidencias de
   la búsqueda `q` (hasta browsing.clientRows) y hay que volver a pedir al cambiarla.
   maximo: cuántas materias se pueden elegir a la vez; el servidor rechaza más */
export type RegistroMaterias = {materias: string[]; completo: boolean; maximo: number};
export type RegistroResponse = LoginResponse & RecoveryCodesResponse;
export type DocenteBusqueda = {
    usuario: string;
    nombre: string;
    apellido: string;
    descripcion: string | null;
    materias: string[];
};
export type DocentesBusquedaResponse = {docentes: DocenteBusqueda[]};
export type DuracionClaseConfig = {minimoMinutos: number; maximoMinutos: number; pasoMinutos: number};
export type CalendarioConfig = {fechaHoy: string; semanasVisibles: number};
export type ConfiguracionBusquedaHorario = DuracionClaseConfig & CalendarioConfig & Pick<typeof browsing, 'largoBusqueda'>;
export type PeriodicidadClase = {intervaloSemanas: number; repeticiones: number | null};
export type DocentesBusquedaHorarioRequest = {
    fechaInicio: string;
    disponibilidad: string;
    duracionMinutos: number;
    materias: string[];
    periodicidad: PeriodicidadClase;
};
export type DocenteBusquedaHorario = DocenteBusqueda & {
    duracionDisponibleMinutos: number;
    disponibilidadCoincidente: string;
    disponibilidadPendiente: string;
};
export type DocentesBusquedaHorarioResponse = {docentes: DocenteBusquedaHorario[]};
export type DocenteReservaResponse = {direccion: string | null};
export type DocenteMateriasResponse = {materias: string[]};
export type DocenteDatosPersonalesResponse = {
    nombre: string;
    apellido: string;
    email: string | null;
    telefono: string | null;
    fecha_nacimiento: string | null;
    descripcion: string | null;
    direccion: string | null;
};
export type DocenteHorariosResponse = {
    disponibilidad: string | null;
    disponibilidadPendiente: string;
    disponibilidadConfirmada: string;
};
export type DocenteClaseParticipante = {
    alumno: string;
    nombre: string;
    apellido: string;
    estado: 'aceptado' | 'pendiente';
};
export type DocenteClaseCancelacion = {fecha: string; motivo: string};
export type DocenteClaseHorario = {
    fechaInicio: string;
    horaInicio: string;
    horaFin: string;
    intervalo: number;
    repeticiones: number | null;
    cancelaciones: DocenteClaseCancelacion[];
};
export type DocenteClase = {
    id: string;
    materia: string;
    presencial: boolean;
    ubicacion: string | null;
    motivoCancelacion: string | null;
    participantes: DocenteClaseParticipante[];
    horarios: DocenteClaseHorario[];
};
export type DocenteClasesResponse = {clases: DocenteClase[]};
export type ReservaClaseRequest = {
    docenteUsuario: string;
    materia: string;
    fechaInicio: string;
    horaInicio: string;
    duracionMinutos: number;
    periodicidad: PeriodicidadClase;
    presencial: boolean;
    ubicacion: string | null;
};
export type ReservaClaseResponse = {
    clase: string;
    estado: 'pendiente';
    estadoParticipante: 'aceptado';
};
