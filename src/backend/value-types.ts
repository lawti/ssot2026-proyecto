import {boxType, commonTypeBehaviours, commonTypeDefs, notParsed, parsed, type TypeBehaviour, type TypeProvider} from 'system-definition';

const rolValues = ['alumno', 'docente', 'administrador'] as const;
const nivelAcademicoValues = ['inicial', 'primario', 'secundario', 'terciario', 'universitario', 'posgrado', 'otro'] as const;
// retirada: se bajaron todos sus alumnos mientras era una solicitud
const estadoClaseValues = ['pendiente', 'aceptada', 'rechazada', 'cancelada', 'cerrada', 'retirada'] as const;
/* por qué terminó una clase que no llegó a su fin natural (cerrada): la rechazó o canceló el docente,
   nadie iba a ir a lo que quedaba, se bajaron todos sus alumnos, o sus alumnos tienen otra clase
   aceptada en ese horario */
const causaCierreValues = ['docente', 'sin_alumnos', 'bajas', 'choque'] as const;
const estadoSolicitudValues = ['abierta', 'aceptada', 'rechazada', 'retirada'] as const;
const estadoSolicitanteValues = ['activo', 'retirado'] as const;
const estadoAmistadValues = ['pendiente', 'aceptada', 'rechazada', 'bloqueada'] as const;
const estadoParticipanteValues = ['pendiente', 'aceptado', 'rechazado', 'baja'] as const;
/* de qué avisa un aviso de clase: un alumno se bajó, salió porque se aceptó otra clase suya en ese
   horario, va a faltar a algunas fechas, o nadie va a ir a una fecha y esa repetición se canceló */
/* cómo da clases un docente: en su dirección, en un lugar que propone el alumno (a domicilio), o
   virtual. Ofrece una o más (system.ts, modalidad) */
const modalidadValues = ['en_su_lugar', 'a_domicilio', 'virtual'] as const;
const motivoAvisoValues = ['baja', 'choque', 'ausencia', 'sin_alumnos', 'aceptacion', 'cancelacion', 'cancelacion_puntual', 'asistencia', 'solicitud'] as const;

/* Disponibilidad: un carácter '0'/'1' por media hora de la semana, de lunes 00:00 a domingo 23:30.
   El bit i corresponde a dia*48 + hora*2 + (minutos >= 30 ? 1 : 0), con lunes = 0.
   Se guarda como text porque el framework no ofrece bit(n), pero en SQL se castea sin costo
   apreciable: `disponibilidad::bit(336) & mascara = mascara` dice si cubre un horario entero.
   Estas constantes son la única descripción de esa forma: el SQL y los recorridos por día salen de acá. */
export const diasPorSemana = 7;
export const minutosPorSlot = 30;
export const slotsPorDia = 24 * 60 / minutosPorSlot;
export const slotsPorSemana = diasPorSemana * slotsPorDia;

/* Las fechas y horas del sistema (los tipos fecha y hora) no guardan zona: se leen en la de los
   usuarios. "Hoy" se calcula en esta zona, no en la del servidor, que en el contenedor es UTC. */
export const zonaHoraria = 'America/Argentina/Buenos_Aires';

export const appTypeDefs = {
    ...commonTypeDefs,
    posInteger: {...commonTypeDefs.integer, minimum: 1},
    /** Cada cuántas semanas se repite una regla horaria: de todas las semanas a una vez por mes. */
    intervaloSemanas: {...commonTypeDefs.integer, minimum: 1, maximum: 4},
    rol: {tsType: boxType<typeof rolValues[number]>(), values: rolValues},
    nivelAcademico: {tsType: boxType<typeof nivelAcademicoValues[number]>(), values: nivelAcademicoValues},
    estadoClase: {tsType: boxType<typeof estadoClaseValues[number]>(), values: estadoClaseValues},
    causaCierre: {tsType: boxType<typeof causaCierreValues[number]>(), values: causaCierreValues},
    estadoSolicitud: {tsType: boxType<typeof estadoSolicitudValues[number]>(), values: estadoSolicitudValues},
    estadoAmistad: {tsType: boxType<typeof estadoAmistadValues[number]>(), values: estadoAmistadValues},
    estadoSolicitante: {tsType: boxType<typeof estadoSolicitanteValues[number]>(), values: estadoSolicitanteValues},
    estadoParticipante: {tsType: boxType<typeof estadoParticipanteValues[number]>(), values: estadoParticipanteValues},
    motivoAviso: {tsType: boxType<typeof motivoAvisoValues[number]>(), values: motivoAvisoValues},
    modalidad: {tsType: boxType<typeof modalidadValues[number]>(), values: modalidadValues},
    /** Fecha de calendario, serializada como YYYY-MM-DD. */
    fecha: {tsType: boxType<string>()},
    /** Hora del día HH:MM en múltiplos de media hora, alineada con la disponibilidad. */
    hora: {tsType: boxType<string>()},
    /** Instante absoluto, serializado como ISO 8601 en UTC. */
    instante: {tsType: boxType<string>()},
    disponibilidad: {tsType: boxType<string>(), length: slotsPorSemana},
    password: {...commonTypeDefs.text, minLength: 12, maxLength: 128},
    /** Una dirección de email: algo@dominio.algo, sin espacios. */
    email: {tsType: boxType<string>()},
    /** Un texto de varias líneas (una descripción): se guarda igual que text, se edita en un área de texto. */
    textoLargo: {...commonTypeDefs.text},
};

// un entero entre minimum y maximum (sin tope si no tiene maximum)
function integerEntre(name: string, {minimum, maximum}: {minimum: number; maximum?: number}): TypeBehaviour<number> {
    const check = (value: unknown): value is number => commonTypeBehaviours.integer.check(value) &&
        value >= minimum && (maximum === undefined || value <= maximum);
    return {
        check,
        deserialize: text => {
            const result = commonTypeBehaviours.integer.deserialize(text);
            return result.ok && check(result.value) ? result : notParsed(`type.${name}`);
        },
        serialize: commonTypeBehaviours.integer.serialize,
    };
}
const posIntegerBehaviour = integerEntre('posInteger', appTypeDefs.posInteger);

function enumBehaviour<T extends readonly string[]>(values: T, name: string): TypeBehaviour<T[number]> {
    const check = (value: unknown): value is T[number] => typeof value === 'string' && values.includes(value);
    return {
        check,
        deserialize: text => check(text) ? parsed(text) : notParsed(`type.${name}`),
        serialize: value => value,
    };
}

// Un string con forma propia: se lee y se escribe tal cual, y la forma es lo que se verifica.
function shapedTextBehaviour(name: string, valid: (value: string) => boolean): TypeBehaviour<string> {
    const check = (value: unknown): value is string => typeof value === 'string' && valid(value);
    return {
        check,
        deserialize: text => check(text) ? parsed(text) : notParsed(`type.${name}`),
        serialize: value => value,
    };
}

function fechaValida(value: string): boolean {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

// Postgres devuelve time como HH:MM:SS; los segundos, si vienen, son siempre :00
const horaValida = (value: string): boolean => /^([01]\d|2[0-3]):(00|30)(:00)?$/.test(value);

const instanteValido = (value: string): boolean =>
    // ISO 8601 con zona: Z al escribir, +00:00 como lo devuelve Postgres al leer
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/.test(value) && !Number.isNaN(new Date(value).getTime());

// la forma de una dirección de email: alcanza para detectar un error de tipeo, no para saber si existe
const emailValido = (value: string): boolean => value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

const disponibilidadValida = (value: string): boolean =>
    value.length === appTypeDefs.disponibilidad.length && /^[01]*$/.test(value);

export const passwordBehaviour: TypeBehaviour<string> = {
    check: (value): value is string => typeof value === 'string' &&
        value.length >= appTypeDefs.password.minLength && value.length <= appTypeDefs.password.maxLength,
    deserialize: text => passwordBehaviour.check(text) ? parsed(text) : notParsed('type.password'),
    serialize: value => value,
};

export const appTypeBehaviours = {
    ...commonTypeBehaviours,
    posInteger: posIntegerBehaviour,
    intervaloSemanas: integerEntre('intervaloSemanas', appTypeDefs.intervaloSemanas),
    rol: enumBehaviour(appTypeDefs.rol.values, 'rol'),
    nivelAcademico: enumBehaviour(appTypeDefs.nivelAcademico.values, 'nivelAcademico'),
    estadoClase: enumBehaviour(appTypeDefs.estadoClase.values, 'estadoClase'),
    causaCierre: enumBehaviour(appTypeDefs.causaCierre.values, 'causaCierre'),
    estadoSolicitud: enumBehaviour(appTypeDefs.estadoSolicitud.values, 'estadoSolicitud'),
    estadoAmistad: enumBehaviour(appTypeDefs.estadoAmistad.values, 'estadoAmistad'),
    estadoSolicitante: enumBehaviour(appTypeDefs.estadoSolicitante.values, 'estadoSolicitante'),
    estadoParticipante: enumBehaviour(appTypeDefs.estadoParticipante.values, 'estadoParticipante'),
    motivoAviso: enumBehaviour(appTypeDefs.motivoAviso.values, 'motivoAviso'),
    modalidad: enumBehaviour(appTypeDefs.modalidad.values, 'modalidad'),
    fecha: shapedTextBehaviour('fecha', fechaValida),
    hora: shapedTextBehaviour('hora', horaValida),
    instante: shapedTextBehaviour('instante', instanteValido),
    disponibilidad: shapedTextBehaviour('disponibilidad', disponibilidadValida),
    password: passwordBehaviour,
    email: shapedTextBehaviour('email', emailValido),
    textoLargo: commonTypeBehaviours.text,
} satisfies TypeProvider<typeof appTypeDefs>;

export type InputConstraints = {
    minLength: number | null;
    maxLength: number | null;
    minimum?: number;
    maximum?: number;
    options?: readonly string[];
};

export const inputConstraints = {
    text: {minLength: null, maxLength: null},
    integer: {minLength: null, maxLength: null},
    boolean: {minLength: null, maxLength: null},
    posInteger: {minLength: null, maxLength: null, minimum: appTypeDefs.posInteger.minimum},
    intervaloSemanas: {minLength: null, maxLength: null,
        minimum: appTypeDefs.intervaloSemanas.minimum, maximum: appTypeDefs.intervaloSemanas.maximum},
    rol: {minLength: null, maxLength: null, options: appTypeDefs.rol.values},
    nivelAcademico: {minLength: null, maxLength: null, options: appTypeDefs.nivelAcademico.values},
    estadoClase: {minLength: null, maxLength: null, options: appTypeDefs.estadoClase.values},
    causaCierre: {minLength: null, maxLength: null, options: appTypeDefs.causaCierre.values},
    estadoSolicitud: {minLength: null, maxLength: null, options: appTypeDefs.estadoSolicitud.values},
    estadoAmistad: {minLength: null, maxLength: null, options: appTypeDefs.estadoAmistad.values},
    estadoSolicitante: {minLength: null, maxLength: null, options: appTypeDefs.estadoSolicitante.values},
    estadoParticipante: {minLength: null, maxLength: null, options: appTypeDefs.estadoParticipante.values},
    motivoAviso: {minLength: null, maxLength: null, options: appTypeDefs.motivoAviso.values},
    modalidad: {minLength: null, maxLength: null, options: appTypeDefs.modalidad.values},
    fecha: {minLength: 10, maxLength: 10},
    hora: {minLength: 5, maxLength: 5},
    instante: {minLength: null, maxLength: null},
    disponibilidad: {minLength: appTypeDefs.disponibilidad.length, maxLength: appTypeDefs.disponibilidad.length},
    password: {minLength: appTypeDefs.password.minLength, maxLength: appTypeDefs.password.maxLength},
    email: {minLength: null, maxLength: 254},
    textoLargo: {minLength: null, maxLength: null},
} satisfies Record<keyof typeof appTypeDefs, InputConstraints>;
