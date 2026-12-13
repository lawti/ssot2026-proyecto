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
// eligenModalidades: los roles que dicen cómo dan clases (system.ts, modalidad)
export type RegistroCampos = {usuario: EntityInputColumn[]; perfiles: Record<RolRegistrable, EntityInputColumn[]>; eligenMaterias: RolRegistrable[];
    eligenModalidades: RolRegistrable[]};
/* Los datos que cada uno corrige de sí mismo (/api/perfil, #80): los del usuario y los del perfil de
   su rol, con los campos tal como los define el SSOT y sus valores actuales. */
export type PerfilCampos = {usuario: EntityInputColumn[]; perfil: EntityInputColumn[]};
export type PerfilResponse = {rol: RolRegistrable; campos: PerfilCampos; valores: {usuario: EntityRow; perfil: EntityRow}};
export type PerfilRequest = {usuario: EntityRow; perfil: EntityRow};
// materias: solo el docente, opcional; son nombres del catálogo (GET /api/registro/materias)
export type RegistroRequest = {rol: RolRegistrable; usuario: EntityRow; perfil: EntityRow; materias?: string[]; modalidades?: Modalidad[]};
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
    // el barrio o la localidad donde da clases (system.ts, docente.zona); la dirección exacta no viaja
    zona: string | null;
    materias: string[];
};
export type DocentesBusquedaResponse = {docentes: DocenteBusqueda[]};
export type DuracionClaseConfig = {minimoMinutos: number; maximoMinutos: number; pasoMinutos: number};
export type CalendarioConfig = {fechaHoy: string; semanasVisibles: number};
export type ConfiguracionBusquedaHorario = DuracionClaseConfig & CalendarioConfig &
    Pick<typeof browsing, 'largoBusqueda'> & {frecuenciasSemanas: number[]};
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
/* Para reservar con un docente. Su dirección no viaja: el alumno solo sabe si tiene una cargada, y
   la ve cuando el docente acepta la clase (protección de datos: es un dato personal). */
// cómo da clases un docente (system.ts, modalidad)
export type Modalidad = (typeof appTypeDefs)['modalidad']['values'][number];
export type DocenteReservaResponse = {tieneDireccion: boolean; disponibilidad: string | null; modalidades: Modalidad[]; zona: string | null};
export type DocenteMateriasResponse = {materias: string[]};
export type DocenteModalidadesResponse = {modalidades: Modalidad[]; tieneDireccion: boolean; zona: string | null};
export type DocenteSolicitudDisponible = {id: string; materia: string};
export type DocenteSolicitudesDisponiblesResponse = {solicitudes: DocenteSolicitudDisponible[]};
export type DocenteSolicitudPendiente = {id: string; materia: string; aprobada: boolean};
export type DocenteSolicitudesPendientesResponse = {solicitudes: DocenteSolicitudPendiente[]};
export type SolicitudDocenteSolicitante = {nombre: string; apellido: string; usuario: string};
export type SolicitudSolicitantesResponse = {solicitantes: SolicitudDocenteSolicitante[]};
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
// un alumno que va a faltar a una fecha (de hoy en adelante); la clase sigue para los demás
export type DocenteClaseAusencia = {fecha: string; alumno: string; nombre: string; apellido: string; motivo: string | null};
export type DocenteClaseHorario = {
    fechaInicio: string;
    horaInicio: string;
    horaFin: string;
    intervalo: number;
    repeticiones: number | null;
    cancelaciones: DocenteClaseCancelacion[];
    ausencias: DocenteClaseAusencia[];
};
// los estados de una clase, como los define el SSOT (value-types.ts)
export type EstadoClase = (typeof appTypeDefs)['estadoClase']['values'][number];
// los estados de un alumno en una clase (value-types.ts)
export type EstadoParticipante = (typeof appTypeDefs)['estadoParticipante']['values'][number];
// por qué terminó una clase rechazada, cancelada o retirada (value-types.ts)
export type CausaCierre = (typeof appTypeDefs)['causaCierre']['values'][number];
export type DocenteClase = {
    id: string;
    estado: EstadoClase;
    materia: string;
    presencial: boolean;
    ubicacion: string | null;
    motivoCancelacion: string | null;
    causaCierre: CausaCierre | null;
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
    /* null: la pone el docente al aceptar (la URL de una virtual; su dirección, si la presencial
       es en su lugar) */
    ubicacion: string | null;
    invitados?: string[];
};
export type ReservaClaseResponse = {
    clase: string;
    estado: 'pendiente';
    estadoParticipante: 'aceptado';
};
export type InvitacionClase = {
    clase: string;
    materia: string;
    docenteUsuario: string;
    docenteNombre: string;
    docenteApellido: string;
    fechaInicio: string;
    horaInicio: string;
    horaFin: string;
    intervalo: number;
    repeticiones: number | null;
};
export type InvitacionesClaseResponse = {invitaciones: InvitacionClase[]};
export type RespuestaInvitacionClase = 'aceptado' | 'rechazado';
export type RespuestaInvitacionClaseRequest = {estado: RespuestaInvitacionClase};

/* Las clases del alumno (/api/alumnos/clases): las solicitudes pendientes y las clases aceptadas en
   que está aceptado. De una solicitud cualquiera de sus participantes se puede bajar; nadie la retira
   para todos. A las repeticiones de una clase aceptada puede faltar (/:clase/ausencias). */
export type AlumnoClaseCompanero = {usuario: string; nombre: string; apellido: string; estado: 'aceptado' | 'pendiente'};
// cancelaciones: las fechas que no se dan; ausencias: las fechas a las que falta el alumno
export type AlumnoClaseHorario = Omit<DocenteClaseHorario, 'cancelaciones' | 'ausencias'> & {cancelaciones: string[]; ausencias: string[]};
export type AlumnoClase = {
    id: string;
    // los que lista /api/alumnos/clases
    estado: Extract<EstadoClase, 'pendiente' | 'aceptada' | 'cancelada' | 'cerrada'>;
    materia: string;
    docenteUsuario: string;
    docenteNombre: string;
    docenteApellido: string;
    presencial: boolean;
    ubicacion: string | null;
    motivoCancelacion: string | null;
    causaCierre: CausaCierre | null;
    horarios: AlumnoClaseHorario[];
    // los demás alumnos que siguen en la clase: aceptados e invitados que todavía no respondieron
    companeros: AlumnoClaseCompanero[];
};
export type AlumnoClasesResponse = {clases: AlumnoClase[]};
// faltar a las repeticiones entre desde y hasta (incluidas)
export type AusenciaRequest = {desde: string; hasta: string; motivo?: string | null};
// las fechas nuevas a las que falta, y las que se cancelaron porque nadie más iba
export type AusenciaResponse = {fechas: string[]; canceladas: string[]};

/* Avisos de clases en la campanita (/api/clases/avisos), para alumnos y docentes. motivo baja: el
   alumno se bajó; choque: salió porque se aceptó otra clase suya en ese horario; ausencia: va a
   faltar entre desde y hasta; sin_alumnos: nadie va a ir el día desde (= hasta) y esa repetición se
   canceló. paraMi: el alumno del aviso es quien lo recibe. estadoClase: cómo quedó la clase;
   motivoCancelacion: motivo de cancelación cuando el aviso es por cancelación de la clase o puntual. */
export type MotivoAvisoClase = (typeof appTypeDefs)['motivoAviso']['values'][number];
export type AvisoClase = {
    id: string;
    motivo: MotivoAvisoClase;
    clase: string;
    materia: string;
    estadoClase: EstadoClase;
    motivoCancelacion: string | null;
    docenteNombre: string;
    docenteApellido: string;
    alumnoUsuario: string;
    alumnoNombre: string;
    alumnoApellido: string;
    paraMi: boolean;
    desde: string | null;
    hasta: string | null;
};
export type AvisosClaseResponse = {avisos: AvisoClase[]};
export type AvisosClaseVistosRequest = {ids: string[]};

/* Amistades entre alumnos (/api/alumnos/amistades). Al otro alumno se lo nombra por su usuario,
   como a los docentes; los estados son los del SSOT (estadoAmistad). */
export type EstadoAmistad = (typeof appTypeDefs)['estadoAmistad']['values'][number];
export type RespuestaAmistad = Exclude<EstadoAmistad, 'pendiente'>;
export type AlumnoAmistad = {usuario: string; nombre: string; apellido: string};
// amistad: la fila que ya hay con ese alumno, si hay una; enviadaPorMi: si la envió quien busca
export type AlumnoBusqueda = AlumnoAmistad & {amistad: {estado: EstadoAmistad; enviadaPorMi: boolean} | null};
export type AlumnosBusquedaResponse = {alumnos: AlumnoBusqueda[]};
export type SolicitudAmistadRequest = {usuario: string};
export type RespuestaAmistadRequest = {estado: RespuestaAmistad};
/* solicitudes: las pendientes que recibí; bloqueados: los que bloqueé yo.
   largoBusqueda: el tope del buscador de alumnos, el mismo que valida el servidor */
export type AmistadesResponse = {solicitudes: AlumnoAmistad[]; amigos: AlumnoAmistad[]; bloqueados: AlumnoAmistad[]} &
    Pick<typeof browsing, 'largoBusqueda'>;
export type AmistadesDisponiblesResponse = {amigos: AlumnoAmistad[]};
// las respuestas a solicitudes que envié y que todavía no vi
export type AvisoAmistad = AlumnoAmistad & {estado: RespuestaAmistad};
export type AvisosAmistadResponse = {avisos: AvisoAmistad[]};
export type AvisosVistosRequest = {usuarios: string[]};
