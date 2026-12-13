/* Plataforma que conecta docentes particulares con alumnos.

   Este archivo describe: no declara comportamiento. Los tipos y su lectura/escritura están en
   value-types.ts y las reglas en validators.ts; acá solo se las nombra. Cada etapa withRecords
   es un nivel de profundidad del modelo: un record que hereda la pk de una entidad no puede
   existir antes que ella. */

import { defineTypes, type CoreFieldDef, completeCoreField, defineRecord,
    withRecords, defineEntity, defineEntities, extractPk, captureSystemSnapshot,
    sqlTypes, type SqlTypeMapping,
    type HumanProvider,
    withValidators
} from 'system-definition'
import { humanBehaviours } from "system-definition/examples";
import {appTypeDefs, appTypeBehaviours, inputConstraints, slotsPorSemana} from './value-types.js';
import {validadores} from './validators.js';
export {migrationAuthoring} from './migration-authoring.js';

const myHumanBehaviours: HumanProvider<typeof appTypeDefs> = {...humanBehaviours};

type MyFieldDef = CoreFieldDef<typeof appTypeDefs> & {
    isName?: boolean
    label?: string
    description?: string
    maxLength?: number
    readable?: boolean
    visible?: boolean
    writable?: boolean
    inputName?: string
    inputType?: keyof typeof appTypeDefs
    transform?: 'username' | 'password' | null
    onCreate?: 'uuid' | 'now' | 'empty-array' | null
    onUpdate?: 'uuid' | null
    onPasswordChange?: 'empty-array' | null
    // en un campo de fk: toda fila referida tiene que tener al menos una fila de esta entidad
    requeridoPorReferido?: boolean
}

const myTypes = defineTypes({
    types: appTypeDefs,
    behaviours: appTypeBehaviours,
    human: myHumanBehaviours,
    completeField: (fieldDef: MyFieldDef, name: string) => ({
        ...completeCoreField(fieldDef, name),
        isName     : fieldDef.isName ?? false,
        label      : fieldDef.label ?? name.replace(/_/g,' '),
        description: fieldDef.description ?? '',
        maxLength  : fieldDef.maxLength ?? 100,
        readable   : fieldDef.readable ?? true,
        visible    : fieldDef.visible ?? true,
        writable   : fieldDef.writable ?? true,
        inputName  : fieldDef.inputName ?? name,
        inputType  : fieldDef.inputType ?? fieldDef.type,
        inputConstraints: inputConstraints[fieldDef.inputType ?? fieldDef.type],
        transform  : fieldDef.transform ?? null,
        onCreate   : fieldDef.onCreate ?? null,
        onUpdate   : fieldDef.onUpdate ?? null,
        onPasswordChange: fieldDef.onPasswordChange ?? null,
        requeridoPorReferido: fieldDef.requeridoPorReferido ?? false,
    }),
})

// las reglas entran al contexto antes que las entidades, porque son las entidades las que las nombran
const myTypesConReglas = withValidators(myTypes, validadores)

/* Las pks propias que son uuid se generan al crear y nadie las escribe. Cuando otra entidad las
   hereda con extractPk pasan a ser una referencia: se eligen, se ven, y no se generan. */
const comoReferencia = {writable: true as const, visible: true as const, onCreate: null};

/* NIVEL 1: lo que no depende de nada */

const usuario = defineRecord(myTypes, {
    id: {type: 'text', nullable: false, writable: false as const, visible: false as const, onCreate: 'uuid' as const},
    usuario: {type: 'text', label: 'Usuario', nullable: false, transform: 'username' as const},
    nombre: {type: 'text', label: 'Nombre', nullable: false, isName: true},
    apellido: {type: 'text', label: 'Apellido', nullable: false, isName: true},
    email: {type: 'email', label: 'Email'},
    telefono: {type: 'text', label: 'Teléfono'},
    fecha_nacimiento: {type: 'fecha', label: 'Fecha de nacimiento'},
    rol: {type: 'rol', label: 'Rol', nullable: false,
        description: 'alumno y docente requieren además su fila en alumnos o docentes'},
    contrasena_hash: {type: 'text', nullable: false, label: 'Contraseña', readable: false as const,
        inputName: 'contrasena' as const, inputType: 'password' as const, transform: 'password' as const},
    recuperacion_hashes: {type: 'text', nullable: false, readable: false as const, writable: false as const,
        onCreate: 'empty-array' as const, onPasswordChange: 'empty-array' as const},
    version_sesion: {type: 'text', nullable: false, readable: false as const, writable: false as const,
        onCreate: 'uuid' as const, onUpdate: 'uuid' as const},
    eliminada: {type: 'boolean', label: 'Cuenta eliminada', nullable: true as const, readable: false as const, visible: false as const,
        writable: false as const},
});

// catálogo descriptivo, administrado por el admin: sirve para categorizar y buscar docentes
/* "Libre" es la materia especial: una clase con tema a convenir. Es una fila más del catálogo, así
   sirven igual las fks de dictados y clases. Pero la crea el arranque (asegurarMateriaLibre), nadie
   la borra ni la renombra (filasDelSistema) y la app la muestra aparte. La ofrece el docente que la
   elige; quien se registra sin materias la recibe, así se lo puede reservar desde el primer día. */
export const materiaLibre = 'Libre';

const materia = defineRecord(myTypes, {
    // nullable:false acá y no solo por ser pk: quien la herede con extractPk (dictados → clases)
    // tiene que recibirla obligatoria
    materia: {type: 'text', label: 'Materia', nullable: false, isName: true},
});

/* Un administrador la acepta (crea la materia en el catálogo) o la rechaza.
   Cada docente solicitante decide luego si la incorpora a sus dictados.
   Se cierra sola como retirada cuando se retira el último solicitante activo.
   abierta ⇔ sin fecha_cierre: redundancia lineal, la controla cierreSegunEstado. */
const solicitud = defineRecord(myTypes, {
    id: {type: 'text', nullable: false, writable: false as const, visible: false as const, onCreate: 'uuid' as const},
    materia: {type: 'text', label: 'Materia solicitada', nullable: false, isName: true},
    estado: {type: 'estadoSolicitud', label: 'Estado', nullable: false},
    creada: {type: 'instante', label: 'Creada', nullable: false, writable: false as const, onCreate: 'now' as const},
    fecha_cierre: {type: 'instante', label: 'Fecha de cierre', description: 'vacía mientras la solicitud está abierta'},
});

const ctx1 = withRecords(myTypesConReglas, {usuario, materia, solicitud})

// Required by authentication, including the narrowly scoped anonymous login/recovery operations.
export const authenticationEntity = 'usuarios';
const usuarios = defineEntity(ctx1, {
    name: authenticationEntity,
    record: 'usuario',
    pk: ['id'],
    // id_rol es el destino de las fks de los subtipos: lo que hace disjunta a la jerarquía
    uks: {usuario_unico: ['usuario'], email_unico: ['email'], id_rol: ['id', 'rol']},
    validators: ['fechaNacimientoPasada'],
});

const materias = defineEntity(ctx1, {
    name: 'materias',
    record: 'materia',
    pk: ['materia'],
});

const solicitudes = defineEntity(ctx1, {
    name: 'solicitudes',
    record: 'solicitud',
    pk: ['id'],
    /* Sin uk sobre materia, para conservar las rechazadas: que haya a lo sumo una abierta por
       materia (los demás docentes se suman como solicitantes) es una regla entre filas, de la app. */
    validators: ['cierrePosterior', 'cierreSegunEstado'],
});

/* NIVEL 2: los subtipos de usuario */

const alumno = defineRecord(myTypes, {
    id: {...extractPk(usuarios).id, ...comoReferencia, label: 'Usuario'},
    rol: {...usuario.rol, description: 'siempre alumno'},
    nivel_academico: {type: 'nivelAcademico', label: 'Nivel académico'},
});

const docente = defineRecord(myTypes, {
    id: {...extractPk(usuarios).id, ...comoReferencia, label: 'Usuario'},
    rol: {...usuario.rol, description: 'siempre docente'},
    disponibilidad: {type: 'disponibilidad', label: 'Disponibilidad', maxLength: slotsPorSemana,
        description: "un '0'/'1' por media hora de la semana, desde el lunes 00:00"},
    descripcion: {type: 'textoLargo', label: 'Descripción', maxLength: 500},
    direccion: {type: 'text', label: 'Dirección para clases',
        description: 'ubicación donde el docente puede dar clases presenciales; el alumno la ve recién cuando acepta la clase'},
    /* lo que el alumno sí ve antes de reservar: para dar clases en su dirección hace falta, así nadie
       pide a ciegas (modalidades.ts) */
    zona: {type: 'text', label: 'Zona para clases',
        description: 'barrio o localidad, por ejemplo Palermo, CABA; la ven los alumnos antes de reservar'},
});

const ctx2 = withRecords(ctx1, {alumno, docente})

const alumnos = defineEntity(ctx2, {
    name: 'alumnos',
    record: 'alumno',
    pk: ['id'],
    fks: {usuario: {entity: 'usuarios', fields: ['id', 'rol']}},
    validators: ['rolAlumno'],
});

const docentes = defineEntity(ctx2, {
    name: 'docentes',
    record: 'docente',
    pk: ['id'],
    fks: {usuario: {entity: 'usuarios', fields: ['id', 'rol']}},
    validators: ['rolDocente'],
});

/* NIVEL 3: relaciones entre subtipos y catálogos */

/* Simétrica: cada par se guarda una sola vez, ordenado (ver amistadOrdenada), sin importar quién
   la envió. Empieza como solicitud: el destinatario es el otro integrante, y solo él la acepta,
   la rechaza o la bloquea mientras está pendiente. Rechazada, se puede volver a enviar (la misma
   fila vuelve a pendiente); pendiente, aceptada o bloqueada, no. Bloquea el destinatario, y solo
   él desbloquea, borrando la fila; mientras tanto ninguno aparece en la búsqueda del otro.
   Eliminar una amistad aceptada también borra la fila, y lo puede hacer cualquiera de los dos. */
const amistad = defineRecord(myTypes, {
    alumno_a: {...extractPk(alumnos).id, label: 'Alumno'},
    alumno_b: {...extractPk(alumnos).id, label: 'Amigo'},
    // sin fk propia: enviadaPorIntegrante exige que sea uno del par, y esos ya tienen la suya
    enviada_por: {...extractPk(alumnos).id, label: 'Enviada por'},
    estado: {type: 'estadoAmistad', label: 'Estado', nullable: false},
    creada: {type: 'instante', label: 'Creada', nullable: false, writable: false as const, onCreate: 'now' as const},
    /* el aviso a quien la envió: hay uno sin ver si ya no está pendiente y esto está vacío.
       Cada cambio de estado la vuelve a vaciar */
    respuesta_vista: {type: 'instante', label: 'Respuesta vista', writable: false as const,
        description: 'cuándo vio quien la envió que se la respondieron; vacía mientras no la vio'},
});

// DocenteDictaMateria: el docente sabe/ofrece la materia
const dictado = defineRecord(myTypes, {
    docente: {...extractPk(docentes).id, label: 'Docente'},
    ...extractPk(materias),
});

/* Retirarse no borra la fila: así queda el historial y la solicitud sigue teniendo quien la pidió.
   Mientras esté abierta, un retirado puede volver a activo. */
const solicitante = defineRecord(myTypes, {
    // no hay solicitud sin quien la pida
    solicitud: {...extractPk(solicitudes).id, ...comoReferencia, label: 'Solicitud', requeridoPorReferido: true},
    docente: {...extractPk(docentes).id, label: 'Docente'},
    estado: {type: 'estadoSolicitante', label: 'Estado', nullable: false},
});

/* Cómo da clases el docente: una fila por cada forma que ofrece (los valores del tipo modalidad).
   Ofrece al menos una, y "en su lugar" solo con una dirección cargada: son reglas entre tablas, de la
   app (modalidades.ts). Al registrarse ofrece todas las que puede, y después lo cambia en su
   Configuración. El alumno reserva solo de alguna de estas formas. */
const modalidad = defineRecord(myTypes, {
    docente: {...extractPk(docentes).id, label: 'Docente', requeridoPorReferido: true},
    modalidad: {type: 'modalidad', label: 'Modalidad', nullable: false},
});

const ctx3 = withRecords(ctx2, {amistad, dictado, solicitante, modalidad})

const amistades = defineEntity(ctx3, {
    name: 'amistades',
    record: 'amistad',
    pk: ['alumno_a', 'alumno_b'],
    fks: {
        alumno_a: {entity: 'alumnos', fields: {alumno_a: 'id'}},
        alumno_b: {entity: 'alumnos', fields: {alumno_b: 'id'}},
    },
    validators: ['amistadOrdenada', 'enviadaPorIntegrante'],
});

const dictados = defineEntity(ctx3, {
    name: 'dictados',
    record: 'dictado',
    pk: ['docente', 'materia'],
    fks: {
        docente: {entity: 'docentes', fields: {docente: 'id'}},
        materia: {entity: 'materias', fields: materias.pk},
    },
});

const modalidades = defineEntity(ctx3, {
    name: 'modalidades',
    record: 'modalidad',
    pk: ['docente', 'modalidad'],
    fks: {docente: {entity: 'docentes', fields: {docente: 'id'}}},
});

const solicitantes = defineEntity(ctx3, {
    name: 'solicitantes',
    record: 'solicitante',
    pk: ['solicitud', 'docente'],
    fks: {
        solicitud: {entity: 'solicitudes', fields: {solicitud: 'id'}},
        docente: {entity: 'docentes', fields: {docente: 'id'}},
    },
});

/* NIVEL 4: la clase se da sobre una materia que el docente ofrece.
   Cuándo se reúne lo dicen sus reglas horarias; las ocurrencias se derivan de ellas. */

const clase = defineRecord(myTypes, {
    id: {type: 'text', nullable: false, writable: false as const, visible: false as const, onCreate: 'uuid' as const},
    ...extractPk(dictados),
    presencial: {type: 'boolean', label: 'Presencial', nullable: false},
    /* Vacía mientras la clase está pendiente si la pone el docente al aceptarla: la URL de una
       virtual, o su dirección de ese momento si la presencial es en su lugar. Así la dirección del
       docente no se copia antes del acuerdo, y si se muda mientras tanto vale la nueva. */
    ubicacion: {type: 'text', label: 'Ubicación', nullable: true, isName: true,
        description: 'dirección si es presencial, URL si es virtual; vacía mientras está pendiente si la pone el docente al aceptar'},
    // lo maneja el docente: acepta, rechaza o cancela. Una clase confirmada es una aceptada
    estado: {type: 'estadoClase', label: 'Estado', nullable: false},
    motivo_cancelacion: {type: 'text', label: 'Motivo de cancelación', nullable: true, maxLength: 200},
    // el dato de por qué terminó; motivo_cancelacion es el texto que lo explica (causaSegunEstado)
    causa_cierre: {type: 'causaCierre', label: 'Causa del cierre',
        description: 'vacía mientras la clase sigue o si terminó sola; si no, quién o qué la cerró'},
});

const ctx4 = withRecords(ctx3, {clase})

const clases = defineEntity(ctx4, {
    name: 'clases',
    record: 'clase',
    pk: ['id'],
    fks: {dictado: {entity: 'dictados', fields: dictados.pk}},
    validators: ['ubicacionSegunModalidad', 'causaSegunEstado'],
});

/* NIVEL 5: una clase no existe sin cuándo ni sin quién */

/* fecha_inicio es el primer día en que se da, y su día de la semana es el de la regla: no se guarda
   aparte para que no puedan contradecirse. Desde ahí se repite cada `intervalo` semanas,
   `repeticiones` veces: con 4 repeticiones e intervalo 2 abarca 8 semanas. Sin repeticiones
   sigue indefinidamente. */
const regla_horaria = defineRecord(myTypes, {
    clase: {...extractPk(clases).id, ...comoReferencia, label: 'Clase', requeridoPorReferido: true},
    fecha_inicio: {type: 'fecha', label: 'Fecha de inicio', nullable: false},
    hora_inicio: {type: 'hora', label: 'Hora de inicio', nullable: false},
    hora_fin: {type: 'hora', label: 'Hora de fin', nullable: false},
    intervalo: {type: 'intervaloSemanas', label: 'Cada cuántas semanas', nullable: false,
        description: '1 todas las semanas, 2 semana por medio…'},
    repeticiones: {type: 'posInteger', label: 'Repeticiones', description: 'vacío: sin fin'},
});

/* Quien pide la clase entra aceptado: el pedido es la clase misma. Los amigos que invita entran
   pendientes y cada uno acepta o rechaza. El docente no decide por alumno: ve la solicitud recién
   cuando ningún participante está pendiente y la acepta o la rechaza entera, con los que aceptaron.
   Después de pedirla no hay diferencia entre quien la pidió y los invitados: nadie la retira para
   todos, cada uno se baja solo. Si no queda ningún participante aceptado ni pendiente, la solicitud
   queda retirada. La baja la da el alumno; la fila queda, así que sigue contando para el mínimo
   de participantes.
   Un alumno puede tener solicitudes superpuestas con distintos docentes: la primera que se acepta
   gana, y de las otras sale él solo (baja si estaba aceptado, rechazado si era invitado). Esas
   siguen para los demás; la que se queda sin nadie pasa a rechazada. */
const participante = defineRecord(myTypes, {
    clase: {...extractPk(clases).id, ...comoReferencia, label: 'Clase', requeridoPorReferido: true},
    alumno: {...extractPk(alumnos).id, label: 'Alumno'},
    estado: {type: 'estadoParticipante', label: 'Estado', nullable: false},
});

/* Un aviso en la campanita: un alumno dejó una clase o va a faltar a algunas fechas, sin que el
   destinatario lo decidiera. Le llega a los demás participantes, al docente y, si salió por un
   choque, al alumno mismo. Si nadie va a ir a una fecha, esa repetición se cancela y se le avisa al
   docente. El estado de la clase se lee de la clase: no se copia acá. Visto vacío: todavía no lo vio. */
const aviso = defineRecord(myTypes, {
    id: {type: 'text', nullable: false, writable: false as const, visible: false as const, onCreate: 'uuid' as const},
    usuario: {...extractPk(usuarios).id, ...comoReferencia, label: 'Para'},
    clase: {...extractPk(clases).id, ...comoReferencia, label: 'Clase'},
    alumno: {...extractPk(alumnos).id, label: 'Alumno'},
    motivo: {type: 'motivoAviso', label: 'Motivo', nullable: false},
    desde: {type: 'fecha', label: 'Desde', description: 'en ausencias y repeticiones sin alumnos: la primera fecha'},
    hasta: {type: 'fecha', label: 'Hasta', description: 'en ausencias y repeticiones sin alumnos: la última fecha'},
    creado: {type: 'instante', label: 'Creado', nullable: false, writable: false as const, onCreate: 'now' as const},
    visto: {type: 'instante', label: 'Visto', writable: false as const,
        description: 'cuándo lo vio el destinatario; vacío mientras no lo vio'},
});

const ctx5 = withRecords(ctx4, {regla_horaria, participante, aviso})

const reglas_horarias = defineEntity(ctx5, {
    name: 'reglas_horarias',
    record: 'regla_horaria',
    // con fecha_inicio en la pk, dos grupos pueden alternar semanas en el mismo horario
    pk: ['clase', 'fecha_inicio', 'hora_inicio'],
    fks: {clase: {entity: 'clases', fields: {clase: 'id'}}},
    validators: ['horaFinPosterior'],
});

const participantes = defineEntity(ctx5, {
    name: 'participantes',
    record: 'participante',
    pk: ['clase', 'alumno'],
    fks: {
        clase: {entity: 'clases', fields: {clase: 'id'}},
        alumno: {entity: 'alumnos', fields: {alumno: 'id'}},
    },
});

const avisos = defineEntity(ctx5, {
    name: 'avisos',
    record: 'aviso',
    pk: ['id'],
    fks: {
        usuario: {entity: 'usuarios', fields: {usuario: 'id'}},
        clase: {entity: 'clases', fields: {clase: 'id'}},
        alumno: {entity: 'alumnos', fields: {alumno: 'id'}},
    },
    validators: ['fechasSegunMotivo'],
});

/* NIVEL 6: una repetición puntual que no se da. La cancela el docente o un alumno de la clase,
   con motivo; borrar la fila la descancela. Cancelar la clase entera es su estado.
   Una ausencia es una repetición a la que un alumno de una clase aceptada no va: la clase sigue
   para los demás. Si con ella nadie va a ir, esa repetición se cancela. Para ese alumno libera el
   horario: puede usarlo para otra clase, y entonces no puede volver a esa fecha. Borrar la fila
   la deshace. */

const reglaCancelada = extractPk(reglas_horarias);
const cancelacion = defineRecord(myTypes, {
    // la clase de la regla es requeridoPorReferido para las reglas, no para las cancelaciones
    clase: {...reglaCancelada.clase, requeridoPorReferido: false},
    fecha_inicio: reglaCancelada.fecha_inicio,
    hora_inicio: reglaCancelada.hora_inicio,
    fecha: {type: 'fecha', label: 'Fecha cancelada', nullable: false},
    motivo: {type: 'text', label: 'Motivo', nullable: false, maxLength: 200},
    cancelada_por: {...extractPk(usuarios).id, ...comoReferencia, label: 'Cancelada por'},
    creada: {type: 'instante', label: 'Creada', nullable: false, writable: false as const, onCreate: 'now' as const},
});

const ausencia = defineRecord(myTypes, {
    clase: {...reglaCancelada.clase, requeridoPorReferido: false},
    fecha_inicio: reglaCancelada.fecha_inicio,
    hora_inicio: reglaCancelada.hora_inicio,
    alumno: {...extractPk(alumnos).id, label: 'Alumno'},
    fecha: {type: 'fecha', label: 'Fecha a la que falta', nullable: false},
    motivo: {type: 'text', label: 'Motivo', maxLength: 200},
    creada: {type: 'instante', label: 'Creada', nullable: false, writable: false as const, onCreate: 'now' as const},
});

const ctx6 = withRecords(ctx5, {cancelacion, ausencia})

const cancelaciones = defineEntity(ctx6, {
    name: 'cancelaciones',
    record: 'cancelacion',
    pk: ['clase', 'fecha_inicio', 'hora_inicio', 'fecha'],
    fks: {
        regla: {entity: 'reglas_horarias', fields: reglas_horarias.pk},
        cancelada_por: {entity: 'usuarios', fields: {cancelada_por: 'id'}},
    },
    validators: ['fechaEsOcurrencia'],
});

const ausencias = defineEntity(ctx6, {
    name: 'ausencias',
    record: 'ausencia',
    pk: ['clase', 'fecha_inicio', 'hora_inicio', 'alumno', 'fecha'],
    fks: {
        regla: {entity: 'reglas_horarias', fields: reglas_horarias.pk},
        // solo falta quien participa de la clase
        participante: {entity: 'participantes', fields: participantes.pk},
    },
    validators: ['fechaEsOcurrencia'],
});

// la última etapa es el sistema entero
export const myContext = ctx6
export const myRecords = ctx6

export const myEntities = defineEntities({
    usuarios, materias, solicitudes, alumnos, docentes,
    amistades, dictados, modalidades, solicitantes, clases, reglas_horarias, participantes, avisos, cancelaciones, ausencias,
})

// Presentation is app-owned metadata; browsers receive it through the API.
export const entityLabels = {
    usuarios: 'Usuarios', materias: 'Materias', solicitudes: 'Solicitudes de materia',
    alumnos: 'Alumnos', docentes: 'Docentes', amistades: 'Amistades',
    dictados: 'Materias que ofrece cada docente', modalidades: 'Cómo da clases cada docente', solicitantes: 'Solicitantes',
    clases: 'Clases', reglas_horarias: 'Reglas horarias', participantes: 'Participantes',
    avisos: 'Avisos de clases',
    cancelaciones: 'Repeticiones canceladas',
    ausencias: 'Ausencias a repeticiones',
} satisfies Record<keyof typeof myEntities, string>;

/* Filas que define el sistema, no los datos: el CRUD genérico no deja borrarlas ni cambiarles la
   clave (api.ts). Se nombran por su clave primaria. */
export const filasDelSistema: Partial<Record<keyof typeof myEntities, readonly Readonly<Record<string, unknown>>[]>> = {
    materias: [{materia: materiaLibre}],
};

const snapshot = captureSystemSnapshot(myContext, {
    systemId: 'ssot2026',
    entities: myEntities,
    records: myContext.records,
});
if (!snapshot.ok) throw new Error(JSON.stringify(snapshot.problems));
export const ssot = snapshot.value;

export const sqlMapping = {
    text: sqlTypes.text,
    integer: sqlTypes.integer,
    posInteger: sqlTypes.integer,
    intervaloSemanas: sqlTypes.integer,
    boolean: sqlTypes.boolean,
    rol: sqlTypes.text,
    nivelAcademico: sqlTypes.text,
    estadoClase: sqlTypes.text,
    causaCierre: sqlTypes.text,
    estadoSolicitud: sqlTypes.text,
    estadoAmistad: sqlTypes.text,
    estadoSolicitante: sqlTypes.text,
    estadoParticipante: sqlTypes.text,
    motivoAviso: sqlTypes.text,
    modalidad: sqlTypes.text,
    fecha: sqlTypes.date,
    hora: sqlTypes.time,
    instante: sqlTypes.timestampWithTimeZone,
    disponibilidad: sqlTypes.text,
    password: sqlTypes.text,
    email: sqlTypes.text,
    textoLargo: sqlTypes.text,
} satisfies SqlTypeMapping<typeof ssot>;
