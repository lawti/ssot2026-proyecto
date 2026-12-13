import express, {type Express} from 'express';
import {Temporal} from '@js-temporal/polyfill';
import type {Pool} from 'pg';
import {completeEntity} from 'system-definition';
import {principal, type Authentication} from './auth.js';
import {ApiFailure, apiErrorHandler, readObject} from './api-errors.js';
import {entitySql} from './entity-sql.js';
import {sqlCuentaActiva} from './cuenta-activa.js';
import {cambiarFilas, insertPreparedRow, prepareEntityWrite} from './entity-write.js';
import {leerBusqueda, leerLimite, sqlCoincideNombre, sqlOrdenPorNombre} from './busqueda-nombre.js';
import {browsing} from './browsing.js';
import {readUsername} from './credentials.js';
import {leerMaterias} from './materias.js';
import {leerModalidades, modalidadDeReserva, modalidadesDe, sqlOfreceAlguna} from './modalidades.js';
import {appTypeBehaviours, appTypeDefs, diasPorSemana, minutosPorSlot, slotsPorDia, slotsPorSemana, zonaHoraria} from './value-types.js';
import type {AmistadesDisponiblesResponse, ConfiguracionBusquedaHorario, EstadoAmistad, DocenteReservaResponse, DocentesBusquedaHorarioResponse, DuracionClaseConfig, InvitacionClase, InvitacionesClaseResponse, PeriodicidadClase, RespuestaInvitacionClase, ReservaClaseResponse} from './browser-contract.js';
import type {DocentesBusquedaResponse, StoredRow} from './api-contract.js';
import {avisar, bloquearAlumnos, cerrarSiQuedaVacia} from './participaciones.js';
import {myContext, myEntities} from './system.js';

type DocenteBusquedaRow = Pick<StoredRow<'usuarios'>, 'usuario' | 'nombre' | 'apellido'> &
    Pick<StoredRow<'docentes'>, 'descripcion' | 'zona'> & {materias: string[]};
type DocenteBusquedaHorarioRow = DocenteBusquedaRow & {
    idDocente: string;
    duracionDisponibleMinutos: number;
    disponibilidadCoincidente: string;
};
type DocenteReservaRow = Pick<StoredRow<'docentes'>, 'id' | 'direccion' | 'disponibilidad'>;
export type ReglaClaseRow = {
    clase: string;
    docente: string;
    estado: 'aceptada' | 'pendiente';
    fechaInicio: string;
    horaInicio: string;
    horaFin: string;
    intervalo: number;
    repeticiones: number | null;
    cancelaciones: string[];
};
type ReglaAlumnoRow = Omit<ReglaClaseRow, 'clase' | 'docente'> & {alumno: string};
type AmigoReservaRow = {id: string; usuario: string; nombre: string; apellido: string};
export type ReglaAceptada = {
    fechaInicio: Temporal.PlainDate;
    horaInicio: number;
    horaFin: number;
    intervalo: bigint;
    repeticiones: bigint | null;
    cancelaciones: Set<bigint>;
};
type ReglasDocente = {aceptadas: ReglaAceptada[]; pendientes: ReglaAceptada[]};
type DisponibilidadPuntaje = {
    cantidadBloquesCompletos: number;
    maximoTramo: number;
    totalBloques: number;
    duracionDisponibleMinutos: number;
};

const usuarios = entitySql('usuarios');
const docentes = entitySql('docentes');
const dictados = entitySql('dictados');
const clases = entitySql('clases');
const reglasHorarias = entitySql('reglas_horarias');
const cancelaciones = entitySql('cancelaciones');
const ausencias = entitySql('ausencias');
const amistades = entitySql('amistades');
const alumnos = entitySql('alumnos');
const participantes = entitySql('participantes');
const claseEntity = completeEntity(myContext, myEntities.clases);
const reglaHorariaEntity = completeEntity(myContext, myEntities.reglas_horarias);
const participanteEntity = completeEntity(myContext, myEntities.participantes);

/* Los joins siguen las fks del SSOT (entitySql().joinFk): el docente con su usuario por (id, rol),
   la regla con su clase, la cancelación con su regla. */
export const docenteConUsuario = `${docentes.table} AS docente JOIN ${usuarios.table} AS usuario ` +
    `ON ${docentes.joinFk('usuario', 'docente', 'usuario')} ` +
    `AND ${sqlCuentaActiva('usuario')}`;
// las materias que ofrece cada docente (alias docente), como subconsulta correlacionada
const dictadosDelDocente = `${dictados.table} AS dictado WHERE ${dictados.joinFk('docente', 'dictado', 'docente')}`;
/* Las reglas horarias de las clases que cumplen `filtro` (sobre el alias clase), con las fechas
   canceladas de cada regla. La usan la reserva y la búsqueda por horario. */
export const sqlReglasDeClases = (filtro: string): string =>
    `SELECT clase.${clases.column('id')} AS clase, clase.${clases.column('docente')} AS docente, ` +
    `clase.${clases.column('estado')} AS estado, ` +
    `regla.${reglasHorarias.column('fecha_inicio')}::text AS "fechaInicio", ` +
    `regla.${reglasHorarias.column('hora_inicio')} AS "horaInicio", ` +
    `regla.${reglasHorarias.column('hora_fin')} AS "horaFin", ` +
    `regla.${reglasHorarias.column('intervalo')} AS intervalo, ` +
    `regla.${reglasHorarias.column('repeticiones')} AS repeticiones, ` +
    `ARRAY(SELECT cancelacion.${cancelaciones.column('fecha')}::text FROM ${cancelaciones.table} AS cancelacion ` +
    `WHERE ${cancelaciones.joinFk('regla', 'cancelacion', 'regla')}) AS cancelaciones ` +
    `FROM ${clases.table} AS clase JOIN ${reglasHorarias.table} AS regla ON ${reglasHorarias.joinFk('clase', 'regla', 'clase')} ` +
    `WHERE ${filtro}`;
/* Las fechas en que el alumno de la participación (alias participante) no ocupa la regla (alias
   regla): las canceladas para todos y las que él falta. Para él son horario libre. */
export const sqlFechasLibresDelAlumno =
    `ARRAY(SELECT cancelacion.${cancelaciones.column('fecha')}::text FROM ${cancelaciones.table} AS cancelacion ` +
    `WHERE ${cancelaciones.joinFk('regla', 'cancelacion', 'regla')} ` +
    `UNION SELECT ausencia.${ausencias.column('fecha')}::text FROM ${ausencias.table} AS ausencia ` +
    `WHERE ${ausencias.joinFk('regla', 'ausencia', 'regla')} ` +
    `AND ${ausencias.joinFk('participante', 'ausencia', 'participante')})`;
const sqlReglasDeParticipantes =
    `SELECT participante.${participantes.column('alumno')} AS alumno, clase.${clases.column('estado')} AS estado, ` +
    `regla.${reglasHorarias.column('fecha_inicio')}::text AS "fechaInicio", ` +
    `regla.${reglasHorarias.column('hora_inicio')} AS "horaInicio", ` +
    `regla.${reglasHorarias.column('hora_fin')} AS "horaFin", ` +
    `regla.${reglasHorarias.column('intervalo')} AS intervalo, ` +
    `regla.${reglasHorarias.column('repeticiones')} AS repeticiones, ` +
    `${sqlFechasLibresDelAlumno} AS cancelaciones ` +
    `FROM ${participantes.table} AS participante ` +
    `JOIN ${clases.table} AS clase ON ${participantes.joinFk('clase', 'participante', 'clase')} ` +
    `JOIN ${reglasHorarias.table} AS regla ON ${reglasHorarias.joinFk('clase', 'regla', 'clase')} ` +
    `WHERE participante.${participantes.column('alumno')} = ANY($1::text[]) ` +
    `AND participante.${participantes.column('estado')} IN ('aceptado', 'pendiente') ` +
    `AND clase.${clases.column('estado')} IN ('aceptada', 'pendiente')`;
// posInteger se guarda como integer de Postgres: este es su tope, no una regla del negocio
const maximoEnteroSql = 2_147_483_647;
const maximoInvitados = 100;
const semanasVisibles = 2;
// las frecuencias que se pueden elegir: las del tipo intervaloSemanas del SSOT
const {minimum: frecuenciaMinima, maximum: frecuenciaMaxima} = appTypeDefs.intervaloSemanas;
const frecuenciasSemanas = Array.from({length: frecuenciaMaxima - frecuenciaMinima + 1}, (_, indice) => frecuenciaMinima + indice);
const duracionClaseConfig = {
    minimoMinutos: 30,
    maximoMinutos: 240,
    pasoMinutos: minutosPorSlot,
} as const satisfies DuracionClaseConfig;
const lunesEpoca = Temporal.PlainDate.from('1970-01-05');
// "hoy" en la zona de los usuarios (value-types.ts), no en la del servidor
export const hoy = (): Temporal.PlainDate => Temporal.Now.plainDateISO(zonaHoraria);
// el mismo orden alfabético que la base, sin mandar los acentos al final
const compararTexto = new Intl.Collator('es').compare;

function leerDisponibilidad(value: unknown): string {
    if (!appTypeBehaviours.disponibilidad.check(value)) throw new ApiFailure(400, 'Horario de búsqueda inválido.');
    return value;
}

function leerDuracion(value: unknown): number {
    if (typeof value !== 'string' || !/^\d+$/.test(value)) {
        throw new ApiFailure(400, 'Duración de clase inválida.');
    }
    const duracion = Number(value);
    if (!Number.isSafeInteger(duracion) || duracion < duracionClaseConfig.minimoMinutos ||
        duracion > duracionClaseConfig.maximoMinutos || duracion % duracionClaseConfig.pasoMinutos !== 0) {
        throw new ApiFailure(400, 'Duración de clase inválida.');
    }
    return duracion;
}

// la forma la decide el tipo fecha del SSOT; acá solo la regla de la reserva: empieza después de hoy
function leerFechaInicio(value: unknown, fechaHoy: Temporal.PlainDate): Temporal.PlainDate {
    if (!appTypeBehaviours.fecha.check(value)) throw new ApiFailure(400, 'Fecha de inicio inválida.');
    const fecha = Temporal.PlainDate.from(value);
    if (Temporal.PlainDate.compare(fecha, fechaHoy) <= 0) {
        throw new ApiFailure(400, 'La fecha de inicio debe ser posterior a hoy.');
    }
    return fecha;
}

// un posInteger del SSOT que llega como texto (query string)
function leerEnteroPositivo(value: unknown, mensaje: string): number {
    const leido = typeof value === 'string' ? appTypeBehaviours.posInteger.deserialize(value) : undefined;
    if (!leido?.ok || leido.value > maximoEnteroSql) throw new ApiFailure(400, mensaje);
    return leido.value;
}

// la frecuencia la valida su tipo del SSOT (intervaloSemanas), igual que al guardar la regla
function leerIntervalo(value: unknown): bigint {
    const leido = typeof value === 'string' ? appTypeBehaviours.intervaloSemanas.deserialize(value) : undefined;
    if (!leido?.ok) throw new ApiFailure(400, 'Frecuencia de repetición inválida.');
    return BigInt(leido.value);
}

function leerRepeticiones(value: unknown): bigint | null {
    return value === 'null' ? null : BigInt(leerEnteroPositivo(value, 'Cantidad de repeticiones inválida.'));
}

// en la query string una sola materia llega como texto y varias como lista; la regla es la común
const materiasDeConsulta = (value: unknown): string[] =>
    leerMaterias(value === undefined ? [] : typeof value === 'string' ? [value] : value);
// lo mismo con las modalidades: ninguna es "cualquiera"
const modalidadesDeConsulta = (value: unknown) =>
    leerModalidades(value === undefined ? [] : typeof value === 'string' ? [value] : value);

// un posInteger del SSOT que llega en JSON
function leerEnteroPositivoJson(value: unknown, mensaje: string): number {
    if (!appTypeBehaviours.posInteger.check(value) || value > maximoEnteroSql) throw new ApiFailure(400, mensaje);
    return value;
}

/* Lo propio de la reserva: a qué docente, cuándo empieza, cuánto dura y cada cuánto se repite.
   Los datos de la clase (materia, modalidad, ubicación) no se revisan acá: llegan tal cual a
   prepareEntityWrite, que aplica los tipos y el validador ubicacionSegunModalidad del SSOT y
   devuelve los problemas por campo, como en el registro. La hora se lee con el tipo hora del SSOT
   porque hace falta antes, para calcular el fin y los choques. */
function leerReservaClase(value: unknown, fechaHoy: Temporal.PlainDate) {
    const body = readObject(value, [
        'docenteUsuario', 'materia', 'fechaInicio', 'horaInicio', 'duracionMinutos',
        'periodicidad', 'presencial', 'ubicacion',
    ], ['invitados']);
    const fechaInicio = leerFechaInicio(body['fechaInicio'], fechaHoy);
    if (Temporal.PlainDate.compare(fechaInicio, fechaHoy.add({weeks: semanasVisibles})) > 0) {
        throw new ApiFailure(400, 'La fecha de inicio está fuera del calendario disponible.');
    }
    const horaInicio = body['horaInicio'];
    if (!appTypeBehaviours.hora.check(horaInicio)) throw new ApiFailure(400, 'Hora de inicio inválida.');
    const inicioMinutos = minutosDeHora(horaInicio);
    const duracionMinutos = leerEnteroPositivoJson(body['duracionMinutos'], 'Duración de clase inválida.');
    if (duracionMinutos < duracionClaseConfig.minimoMinutos ||
        duracionMinutos > duracionClaseConfig.maximoMinutos ||
        duracionMinutos % duracionClaseConfig.pasoMinutos !== 0 ||
        inicioMinutos + duracionMinutos > 24 * 60) {
        throw new ApiFailure(400, 'Duración de clase inválida.');
    }
    const periodicidad = readObject(body['periodicidad'], ['intervaloSemanas', 'repeticiones']);
    const intervaloSemanas = periodicidad['intervaloSemanas'];
    if (!appTypeBehaviours.intervaloSemanas.check(intervaloSemanas)) {
        throw new ApiFailure(400, 'Frecuencia de repetición inválida.');
    }
    const repeticionesValue = periodicidad['repeticiones'];
    const repeticiones = repeticionesValue === null
        ? null : leerEnteroPositivoJson(repeticionesValue, 'Cantidad de repeticiones inválida.');
    return {
        docenteUsuario: readUsername(body['docenteUsuario']),
        clase: {materia: body['materia'], presencial: body['presencial'], ubicacion: body['ubicacion']},
        fechaInicio,
        horaInicio,
        inicioMinutos,
        finMinutos: inicioMinutos + duracionMinutos,
        duracionMinutos,
        periodicidad: {intervaloSemanas, repeticiones} satisfies PeriodicidadClase,
        intervalo: BigInt(intervaloSemanas),
        repeticiones: repeticiones === null ? null : BigInt(repeticiones),
        invitados: leerInvitados(body['invitados'] === undefined ? [] : body['invitados']),
    };
}

function leerInvitados(value: unknown): string[] {
    if (!Array.isArray(value) || value.length > maximoInvitados) {
        throw new ApiFailure(400, `Se pueden invitar hasta ${maximoInvitados} amigos.`);
    }
    const invitados = value.map(readUsername);
    if (new Set(invitados).size !== invitados.length) {
        throw new ApiFailure(400, 'No se puede invitar dos veces al mismo amigo.');
    }
    return invitados;
}

async function buscarAmigosInvitados(
    db: Pick<Pool, 'query'>,
    alumno: string,
    usuariosInvitados: readonly string[],
): Promise<{id: string; usuario: string}[]> {
    if (!usuariosInvitados.length) return [];
    const {rows} = await db.query<{id: string; usuario: string}>(
        `SELECT usuario.${usuarios.column('id')} AS id, usuario.${usuarios.column('usuario')} AS usuario ` +
        `FROM ${amistades.table} AS amistad ` +
        `JOIN ${alumnos.table} AS alumno ON (` +
        `(amistad.${amistades.column('alumno_a')} = $1 AND ${amistades.joinFk('alumno_b', 'amistad', 'alumno')}) OR ` +
        `(amistad.${amistades.column('alumno_b')} = $1 AND ${amistades.joinFk('alumno_a', 'amistad', 'alumno')})) ` +
        `JOIN ${usuarios.table} AS usuario ON ${alumnos.joinFk('usuario', 'alumno', 'usuario')} ` +
        `WHERE amistad.${amistades.column('estado')} = $3 ` +
        `AND ${sqlCuentaActiva('usuario')} ` +
        `AND usuario.${usuarios.column('usuario')} = ANY($2::text[]) FOR SHARE OF amistad`,
        [alumno, usuariosInvitados, 'aceptada' satisfies EstadoAmistad],
    );
    if (rows.length !== usuariosInvitados.length) {
        throw new ApiFailure(400, 'Solo podés invitar a alumnos que sean tus amigos.');
    }
    return rows;
}

const respuestasInvitacion = appTypeDefs.estadoParticipante.values.filter(
    (estado): estado is RespuestaInvitacionClase => estado === 'aceptado' || estado === 'rechazado',
);

function leerRespuestaInvitacion(value: unknown): RespuestaInvitacionClase {
    const {estado} = readObject(value, ['estado']);
    const respuesta = respuestasInvitacion.find(opcion => opcion === estado);
    if (!respuesta) throw new ApiFailure(400, `La respuesta debe ser una de estas: ${respuestasInvitacion.join(', ')}.`);
    return respuesta;
}

async function validarDisponibilidadReserva(
    db: Pick<Pool, 'query'>,
    reserva: ReturnType<typeof leerReservaClase>,
): Promise<DocenteReservaRow> {
    const {rows: docentesEncontrados} = await db.query<DocenteReservaRow>(
        `SELECT docente.${docentes.column('id')} AS id, docente.${docentes.column('direccion')} AS direccion, ` +
        `docente.${docentes.column('disponibilidad')} AS disponibilidad FROM ${docenteConUsuario} ` +
        `WHERE usuario.${usuarios.column('usuario')} = $1 FOR UPDATE OF docente`,
        [reserva.docenteUsuario],
    );
    const docente = docentesEncontrados[0];
    if (!docente) throw new ApiFailure(404, 'No se encontró ese docente.');
    if (!appTypeBehaviours.disponibilidad.check(docente.disponibilidad)) {
        throw new ApiFailure(409, 'El docente ya no tiene disponibilidad para ese horario.');
    }
    const dia = reserva.fechaInicio.dayOfWeek - 1;
    const bloqueInicio = dia * slotsPorDia + reserva.inicioMinutos / minutosPorSlot;
    const cantidadBloques = reserva.duracionMinutos / minutosPorSlot;
    if (docente.disponibilidad.slice(bloqueInicio, bloqueInicio + cantidadBloques) !== '1'.repeat(cantidadBloques)) {
        throw new ApiFailure(409, 'El docente ya no tiene disponibilidad para ese horario.');
    }

    const {rows: reglasExistentes} = await db.query<ReglaClaseRow>(
        sqlReglasDeClases(`clase.${clases.column('docente')} = $1 AND clase.${clases.column('estado')} = 'aceptada'`),
        [docente.id],
    );
    const reglasAceptadas = prepararReglasDocente(reglasExistentes).get(docente.id)?.aceptadas ?? [];
    if (reglasAceptadas.some(regla => serieChocaConRegla(
        reserva.fechaInicio,
        dia,
        reserva.inicioMinutos,
        reserva.finMinutos,
        reserva.intervalo,
        reserva.repeticiones,
        regla,
    ))) {
        throw new ApiFailure(409, 'Ese horario ya no está disponible. Hacé una nueva búsqueda.');
    }
    return docente;
}

export function minutosDeHora(value: string): number {
    const match = /^([01]\d|2[0-3]):([0-5]\d)(?::00(?:\.0+)?)?$/.exec(value);
    if (!match) throw new Error('La base devolvió una hora inválida para una regla horaria.');
    return Number(match[1]) * 60 + Number(match[2]);
}

export function semanaDe(fecha: Temporal.PlainDate): bigint {
    const dias = lunesEpoca.until(fecha, {largestUnit: 'days'}).days;
    return BigInt(Math.floor(dias / 7));
}

function moduloPositivo(valor: bigint, modulo: bigint): bigint {
    return (valor % modulo + modulo) % modulo;
}

function maximoBigInt(a: bigint, b: bigint): bigint {
    return a > b ? a : b;
}

function minimoBigInt(a: bigint, b: bigint): bigint {
    return a < b ? a : b;
}

function inversoModulo(valor: bigint, modulo: bigint): bigint {
    if (modulo === 1n) return 0n;
    let anteriorR = valor;
    let actualR = modulo;
    let anteriorX = 1n;
    let actualX = 0n;
    while (actualR !== 0n) {
        const cociente = anteriorR / actualR;
        [anteriorR, actualR] = [actualR, anteriorR - cociente * actualR];
        [anteriorX, actualX] = [actualX, anteriorX - cociente * actualX];
    }
    if (anteriorR !== 1n) throw new Error('No se pudo calcular el período de una regla horaria.');
    return moduloPositivo(anteriorX, modulo);
}

function serieTieneOcurrenciaComunNoCancelada(
    fechaCandidata: Temporal.PlainDate,
    intervaloCandidato: bigint,
    repeticionesCandidatas: bigint | null,
    regla: ReglaAceptada,
): boolean {
    const semanaCandidata = semanaDe(fechaCandidata);
    const semanaExistente = semanaDe(regla.fechaInicio);
    const diferencia = semanaExistente - semanaCandidata;
    const mcd = (a: bigint, b: bigint): bigint => b === 0n ? a : mcd(b, a % b);
    const divisor = mcd(intervaloCandidato, regla.intervalo);
    if (diferencia % divisor !== 0n) return false;

    const modulo = regla.intervalo / divisor;
    const indiceInicial = modulo === 1n ? 0n : moduloPositivo(
        diferencia / divisor * inversoModulo(intervaloCandidato / divisor, modulo),
        modulo,
    );
    const periodoComun = intervaloCandidato * modulo;
    let primeraComun = semanaCandidata + indiceInicial * intervaloCandidato;
    const primeraPosible = maximoBigInt(semanaCandidata, semanaExistente);
    if (primeraComun < primeraPosible) {
        const distancia = primeraPosible - primeraComun;
        primeraComun += ((distancia + periodoComun - 1n) / periodoComun) * periodoComun;
    }

    const ultimaCandidata = repeticionesCandidatas === null
        ? null : semanaCandidata + (repeticionesCandidatas - 1n) * intervaloCandidato;
    const ultimaExistente = regla.repeticiones === null
        ? null : semanaExistente + (regla.repeticiones - 1n) * regla.intervalo;
    const ultimaComun = ultimaCandidata === null ? ultimaExistente
        : ultimaExistente === null ? ultimaCandidata : minimoBigInt(ultimaCandidata, ultimaExistente);
    if (ultimaComun !== null && primeraComun > ultimaComun) return false;
    if (ultimaComun === null) return true;

    const cantidadComunes = (ultimaComun - primeraComun) / periodoComun + 1n;
    let cancelacionesComunes = 0n;
    for (const semanaCancelada of regla.cancelaciones) {
        if (semanaCancelada >= primeraComun && semanaCancelada <= ultimaComun &&
            (semanaCancelada - primeraComun) % periodoComun === 0n) {
            cancelacionesComunes++;
        }
    }
    return cantidadComunes > cancelacionesComunes;
}

function serieChocaConRegla(
    fechaCandidata: Temporal.PlainDate,
    dia: number,
    inicioMinutos: number,
    finMinutos: number,
    intervalo: bigint,
    repeticiones: bigint | null,
    regla: ReglaAceptada,
): boolean {
    if (regla.fechaInicio.dayOfWeek - 1 !== dia ||
        inicioMinutos >= regla.horaFin || regla.horaInicio >= finMinutos) {
        return false;
    }
    return serieTieneOcurrenciaComunNoCancelada(fechaCandidata, intervalo, repeticiones, regla);
}

/* Dos reglas guardadas se pisan si comparten al menos una ocurrencia que ninguna de las dos canceló:
   las cancelaciones de las dos se juntan en la regla contra la que se compara. */
export function reglasChocan(una: ReglaAceptada, otra: ReglaAceptada): boolean {
    return serieChocaConRegla(una.fechaInicio, una.fechaInicio.dayOfWeek - 1, una.horaInicio, una.horaFin,
        una.intervalo, una.repeticiones, {...otra, cancelaciones: new Set([...otra.cancelaciones, ...una.cancelaciones])});
}

function filtrarDisponibilidadAceptada(
    disponibilidad: string,
    fechaInicio: Temporal.PlainDate,
    intervalo: bigint,
    repeticiones: bigint | null,
    reglas: readonly ReglaAceptada[],
): string {
    const resultado = [...disponibilidad];
    const fechasPrimerDia = Array.from({length: diasPorSemana}, (_, dia) => {
        const diaInicio = fechaInicio.dayOfWeek - 1;
        return fechaInicio.add({days: (dia - diaInicio + diasPorSemana) % diasPorSemana});
    });

    for (let dia = 0; dia < diasPorSemana; dia++) {
        for (let hora = 0; hora < slotsPorDia; hora++) {
            const indice = dia * slotsPorDia + hora;
            if (resultado[indice] !== '1') continue;
            const inicioMinutos = hora * minutosPorSlot;
            const finMinutos = inicioMinutos + minutosPorSlot;
            if (reglas.some(regla => serieChocaConRegla(
                fechasPrimerDia[dia]!, dia, inicioMinutos, finMinutos, intervalo, repeticiones, regla,
            ))) {
                resultado[indice] = '0';
            }
        }
    }
    return resultado.join('');
}

function marcarDisponibilidadPendiente(
    disponibilidad: string,
    fechaInicio: Temporal.PlainDate,
    intervalo: bigint,
    repeticiones: bigint | null,
    reglas: readonly ReglaAceptada[],
): string {
    const resultado = [...'0'.repeat(slotsPorSemana)];
    const fechasPrimerDia = Array.from({length: diasPorSemana}, (_, dia) => {
        const diaInicio = fechaInicio.dayOfWeek - 1;
        return fechaInicio.add({days: (dia - diaInicio + diasPorSemana) % diasPorSemana});
    });

    for (let dia = 0; dia < diasPorSemana; dia++) {
        for (let hora = 0; hora < slotsPorDia; hora++) {
            const indice = dia * slotsPorDia + hora;
            if (disponibilidad[indice] !== '1') continue;
            const inicioMinutos = hora * minutosPorSlot;
            const finMinutos = inicioMinutos + minutosPorSlot;
            if (reglas.some(regla => serieChocaConRegla(
                fechasPrimerDia[dia]!, dia, inicioMinutos, finMinutos, intervalo, repeticiones, regla,
            ))) {
                resultado[indice] = '1';
            }
        }
    }
    return resultado.join('');
}

function puntuarDisponibilidad(disponibilidad: string, duracionBloques: number): DisponibilidadPuntaje {
    let cantidadBloquesCompletos = 0;
    let maximoTramo = 0;
    let totalBloques = 0;
    for (let dia = 0; dia < diasPorSemana; dia++) {
        let tramo = 0;
        for (let hora = 0; hora < slotsPorDia; hora++) {
            const indice = dia * slotsPorDia + hora;
            if (disponibilidad[indice] === '1') {
                totalBloques++;
                tramo++;
                maximoTramo = Math.max(maximoTramo, tramo);
                if (hora <= slotsPorDia - duracionBloques &&
                    disponibilidad.slice(indice, indice + duracionBloques) === '1'.repeat(duracionBloques)) {
                    cantidadBloquesCompletos++;
                }
            } else {
                tramo = 0;
            }
        }
    }
    return {
        cantidadBloquesCompletos,
        maximoTramo,
        totalBloques,
        duracionDisponibleMinutos: Math.min(maximoTramo, duracionBloques) * minutosPorSlot,
    };
}

function prepararReglasDocente(rows: readonly ReglaClaseRow[]): Map<string, ReglasDocente> {
    const reglasPorDocente = new Map<string, ReglasDocente>();
    for (const row of rows) {
        const grupo = reglasPorDocente.get(row.docente) ?? {aceptadas: [], pendientes: []};
        const regla = prepararRegla(row);
        (row.estado === 'aceptada' ? grupo.aceptadas : grupo.pendientes).push(regla);
        reglasPorDocente.set(row.docente, grupo);
    }
    return reglasPorDocente;
}

export function prepararRegla(row: Pick<ReglaClaseRow, 'fechaInicio' | 'horaInicio' | 'horaFin' | 'intervalo' | 'repeticiones' | 'cancelaciones'>): ReglaAceptada {
    return {
        fechaInicio: Temporal.PlainDate.from(row.fechaInicio),
        horaInicio: minutosDeHora(row.horaInicio),
        horaFin: minutosDeHora(row.horaFin),
        intervalo: BigInt(row.intervalo),
        repeticiones: row.repeticiones === null ? null : BigInt(row.repeticiones),
        cancelaciones: new Set(row.cancelaciones.map(fecha => semanaDe(Temporal.PlainDate.from(fecha)))),
    };
}

/** Si el alumno tiene alguna clase o solicitud activa que se pise con la regla, contando como
    libres sus ausencias. */
export async function alumnoOcupadoEn(db: Pick<Pool, 'query'>, alumno: string, regla: ReglaAceptada): Promise<boolean> {
    const {rows} = await db.query<ReglaAlumnoRow>(sqlReglasDeParticipantes, [[alumno]]);
    return rows.some(row => reglasChocan(regla, prepararRegla(row)));
}

async function alumnosConChoque(
    db: Pick<Pool, 'query'>,
    ids: readonly string[],
    reserva: ReturnType<typeof leerReservaClase>,
    // solo las clases ya aceptadas: las solicitudes superpuestas se permiten, gana la primera que se acepta
    soloAceptadas = false,
): Promise<Set<string>> {
    if (!ids.length) return new Set();
    const {rows} = await db.query<ReglaAlumnoRow>(sqlReglasDeParticipantes, [ids]);
    const dia = reserva.fechaInicio.dayOfWeek - 1;
    const ocupados = new Set<string>();
    for (const row of rows) {
        if (soloAceptadas && row.estado !== 'aceptada') continue;
        if (serieChocaConRegla(
            reserva.fechaInicio,
            dia,
            reserva.inicioMinutos,
            reserva.finMinutos,
            reserva.intervalo,
            reserva.repeticiones,
            prepararRegla(row),
        )) {
            ocupados.add(row.alumno);
        }
    }
    return ocupados;
}

async function buscarAmigosDisponibles(
    db: Pick<Pool, 'query'>,
    alumno: string,
    reserva: ReturnType<typeof leerReservaClase>,
): Promise<AmistadesDisponiblesResponse> {
    const {rows: amigos} = await db.query<AmigoReservaRow>(
        `SELECT usuario.${usuarios.column('id')} AS id, usuario.${usuarios.column('usuario')} AS usuario, ` +
        `usuario.${usuarios.column('nombre')} AS nombre, usuario.${usuarios.column('apellido')} AS apellido ` +
        `FROM ${amistades.table} AS amistad JOIN ${alumnos.table} AS amigo ON (` +
        `(amistad.${amistades.column('alumno_a')} = $1 AND ${amistades.joinFk('alumno_b', 'amistad', 'amigo')}) OR ` +
        `(amistad.${amistades.column('alumno_b')} = $1 AND ${amistades.joinFk('alumno_a', 'amistad', 'amigo')})) ` +
        `JOIN ${usuarios.table} AS usuario ON ${alumnos.joinFk('usuario', 'amigo', 'usuario')} ` +
        `WHERE amistad.${amistades.column('estado')} = $2 ` +
        `AND ${sqlCuentaActiva('usuario')} ` +
        `ORDER BY usuario.${usuarios.column('apellido')}, usuario.${usuarios.column('nombre')}, usuario.${usuarios.column('usuario')}`,
        [alumno, 'aceptada' satisfies EstadoAmistad],
    );
    const ocupados = await alumnosConChoque(db, amigos.map(amigo => amigo.id), reserva);
    return {amigos: amigos.filter(amigo => !ocupados.has(amigo.id))
        .map(({usuario, nombre, apellido}) => ({usuario, nombre, apellido}))};
}

export function registerDocenteSearchApi(app: Express, pool: Pick<Pool, 'query' | 'connect'>, auth: Authentication): void {
    const router = express.Router();
    router.use(auth.requireUser, auth.requireRol('alumno'));
    router.use(express.json({limit: '8kb'}));
    router.post('/amistades/disponibles', async (req, res) => {
        const reserva = leerReservaClase(req.body, hoy());
        res.json(await buscarAmigosDisponibles(pool, principal(res).id, reserva));
    });
    router.get('/docentes/:usuario/reserva', async (req, res) => {
        // el nombre de usuario se lee con la misma regla con que se guarda (transform 'username')
        const usuario = readUsername(req.params['usuario']);
        const {rows} = await pool.query<DocenteReservaRow>(
            `SELECT docente.${docentes.column('id')} AS id, docente.${docentes.column('direccion')} AS direccion, ` +
            `docente.${docentes.column('disponibilidad')} AS disponibilidad FROM ${docenteConUsuario} ` +
            `WHERE usuario.${usuarios.column('usuario')} = $1`,
            [usuario],
        );
        if (!rows[0]) throw new ApiFailure(404, 'No se encontró ese docente.');
        // lo que se le puede pedir: "en su lugar" solo si tiene dirección (modalidades.ts)
        const {modalidades, tieneDireccion, zona} = await modalidadesDe(pool, rows[0].id);
        res.json({
            tieneDireccion,
            disponibilidad: rows[0].disponibilidad,
            modalidades: modalidades.filter(modalidad => modalidad !== 'en_su_lugar' || tieneDireccion),
            zona,
        } satisfies DocenteReservaResponse);
    });
    router.post('/reservas', async (req, res) => {
        const reserva = leerReservaClase(req.body, hoy());
        const client = await pool.connect();
        let transactionStarted = false;
        try {
            await client.query('BEGIN');
            transactionStarted = true;
            const docente = await validarDisponibilidadReserva(client, reserva);

            /* Se reserva de una forma que el docente ofrece (modalidades.ts). Presencial sin dirección
               es en su lugar: la pone al aceptar (ubicacionSegunModalidad), y hace falta que tenga una. */
            const ofrecidas = await modalidadesDe(client, docente.id);
            const pedida = modalidadDeReserva(reserva.clase);
            if (pedida === 'en_su_lugar' && !ofrecidas.tieneDireccion) {
                throw new ApiFailure(409, 'El docente no tiene una dirección cargada. Elegí otra ubicación.');
            }
            if (!ofrecidas.modalidades.includes(pedida)) {
                throw new ApiFailure(409, 'Ese docente no da clases de esa forma. Elegí otra modalidad.');
            }
            // la clase la valida el SSOT (tipos y ubicacionSegunModalidad), con problemas por campo
            const clase = await prepareEntityWrite(claseEntity, {
                ...reserva.clase,
                docente: docente.id, estado: 'pendiente', motivo_cancelacion: null, causa_cierre: null,
            }, 'create');
            if (typeof clase['id'] !== 'string') throw new Error('La clase no recibió su id generado.');
            const oferta = await client.query(
                `SELECT 1 FROM ${dictados.table} WHERE ${dictados.column('docente')} = $1 ` +
                `AND ${dictados.column('materia')} = $2`,
                [docente.id, clase['materia']],
            );
            if (!oferta.rowCount) throw new ApiFailure(400, 'Ese docente no ofrece la materia elegida.');

            const horaFin = `${String(Math.floor(reserva.finMinutos / 60)).padStart(2, '0')}:` +
                `${String(reserva.finMinutos % 60).padStart(2, '0')}`;
            const reglaHoraria = await prepareEntityWrite(reglaHorariaEntity, {
                clase: clase['id'],
                fecha_inicio: reserva.fechaInicio.toString(),
                hora_inicio: reserva.horaInicio,
                hora_fin: horaFin,
                intervalo: reserva.periodicidad.intervaloSemanas,
                repeticiones: reserva.periodicidad.repeticiones,
            }, 'create');
            const alumnoActual = principal(res).id;
            const invitados = await buscarAmigosInvitados(client, alumnoActual, reserva.invitados);
            await bloquearAlumnos(client, [alumnoActual, ...invitados.map(invitado => invitado.id)]);
            if ((await alumnosConChoque(client, [alumnoActual], reserva, true)).size) {
                throw new ApiFailure(409, 'Ya tenés una clase aceptada en ese horario.');
            }
            const ocupados = await alumnosConChoque(client, invitados.map(invitado => invitado.id), reserva);
            if (ocupados.size) {
                throw new ApiFailure(409, 'Uno de los amigos ya tiene una clase o una invitación pendiente en ese horario. Volvé a cargar la lista e intentá de nuevo.');
            }
            const participante = await prepareEntityWrite(participanteEntity, {
                clase: clase['id'],
                alumno: alumnoActual,
                estado: 'aceptado',
            }, 'create');
            await insertPreparedRow(client, claseEntity, clase);
            await insertPreparedRow(client, reglaHorariaEntity, reglaHoraria);
            await insertPreparedRow(client, participanteEntity, participante);
            for (const invitado of invitados) {
                const participanteInvitado = await prepareEntityWrite(participanteEntity, {
                    clase: clase['id'],
                    alumno: invitado.id,
                    estado: 'pendiente',
                }, 'create');
                await insertPreparedRow(client, participanteEntity, participanteInvitado);
            }
            if (!invitados.length) {
                await avisar(client, [docente.id], clase['id'], alumnoActual, 'solicitud');
            }
            await client.query('COMMIT');
            transactionStarted = false;
            res.status(201).json({
                clase: clase['id'],
                estado: 'pendiente',
                estadoParticipante: 'aceptado',
            } satisfies ReservaClaseResponse);
        } catch (error) {
            if (transactionStarted) await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
    });
    router.get('/invitaciones', async (_req, res) => {
        const {rows} = await pool.query<InvitacionClase>(
            `SELECT clase.${clases.column('id')} AS clase, clase.${clases.column('materia')} AS materia, ` +
            `usuario.${usuarios.column('usuario')} AS "docenteUsuario", ` +
            `usuario.${usuarios.column('nombre')} AS "docenteNombre", ` +
            `usuario.${usuarios.column('apellido')} AS "docenteApellido", ` +
            `regla.${reglasHorarias.column('fecha_inicio')}::text AS "fechaInicio", ` +
            `regla.${reglasHorarias.column('hora_inicio')}::text AS "horaInicio", ` +
            `regla.${reglasHorarias.column('hora_fin')}::text AS "horaFin", ` +
            `regla.${reglasHorarias.column('intervalo')} AS intervalo, ` +
            `regla.${reglasHorarias.column('repeticiones')} AS repeticiones ` +
            `FROM ${participantes.table} AS participante ` +
            `JOIN ${clases.table} AS clase ON ${participantes.joinFk('clase', 'participante', 'clase')} ` +
            `JOIN ${reglasHorarias.table} AS regla ON ${reglasHorarias.joinFk('clase', 'regla', 'clase')} ` +
            `JOIN ${dictados.table} AS dictado ON ${clases.joinFk('dictado', 'clase', 'dictado')} ` +
            `JOIN ${docentes.table} AS docente ON ${dictados.joinFk('docente', 'dictado', 'docente')} ` +
            `JOIN ${usuarios.table} AS usuario ON ${docentes.joinFk('usuario', 'docente', 'usuario')} ` +
            `WHERE participante.${participantes.column('alumno')} = $1 ` +
            `AND participante.${participantes.column('estado')} = 'pendiente' ` +
            `AND clase.${clases.column('estado')} = 'pendiente' ` +
            `ORDER BY regla.${reglasHorarias.column('fecha_inicio')}, regla.${reglasHorarias.column('hora_inicio')}`,
            [principal(res).id],
        );
        res.json({invitaciones: rows} satisfies InvitacionesClaseResponse);
    });
    router.put('/invitaciones/:clase', async (req, res) => {
        const estado = leerRespuestaInvitacion(req.body);
        const alumno = principal(res).id;
        const clase = req.params['clase'] ?? '';
        const client = await pool.connect();
        let transactionStarted = false;
        try {
            await client.query('BEGIN');
            transactionStarted = true;
            // el alumno y después la clase: el orden de bloqueos de participaciones.ts
            await bloquearAlumnos(client, [alumno]);
            const solicitud = await client.query(
                `SELECT 1 FROM ${clases.table} WHERE ${clases.column('id')} = $1 ` +
                `AND ${clases.column('estado')} = 'pendiente' FOR UPDATE`,
                [clase],
            );
            if (!solicitud.rowCount) throw new ApiFailure(409, 'Esa invitación ya no está pendiente.');
            const respondidas = await cambiarFilas(client, 'participantes', {
                donde: `fila.${participantes.column('clase')} = $1 AND fila.${participantes.column('alumno')} = $2 ` +
                    `AND fila.${participantes.column('estado')} = 'pendiente'`,
                valores: [clase, alumno],
            }, {estado});
            if (!respondidas.length) throw new ApiFailure(409, 'Esa invitación ya no está pendiente.');
            // si quien la pidió ya se bajó y este era el último invitado, la solicitud se queda sin nadie
            if (estado === 'rechazado') await cerrarSiQuedaVacia(client, clase, 'retirada');
            const armada = await client.query<{docente: string; alumno: string}>(
                `SELECT clase.${clases.column('docente')} AS docente, ` +
                `participante.${participantes.column('alumno')} AS alumno ` +
                `FROM ${clases.table} AS clase ` +
                `JOIN ${participantes.table} AS participante ON ${participantes.joinFk('clase', 'participante', 'clase')} ` +
                `WHERE clase.${clases.column('id')} = $1 ` +
                `AND clase.${clases.column('estado')} = 'pendiente' ` +
                `AND participante.${participantes.column('estado')} = 'aceptado' ` +
                `AND NOT EXISTS (SELECT 1 FROM ${participantes.table} AS pendiente ` +
                `WHERE pendiente.${participantes.column('clase')} = clase.${clases.column('id')} ` +
                `AND pendiente.${participantes.column('estado')} = 'pendiente') LIMIT 1`,
                [clase],
            );
            if (armada.rows[0]) {
                await avisar(client, [armada.rows[0].docente], clase, armada.rows[0].alumno, 'solicitud');
            }
            await client.query('COMMIT');
            transactionStarted = false;
        } catch (error) {
            if (transactionStarted) await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
        res.sendStatus(204);
    });
    router.get('/docentes/horarios/configuracion', (_req, res) => {
        res.json({
            ...duracionClaseConfig,
            fechaHoy: hoy().toString(),
            semanasVisibles,
            frecuenciasSemanas,
            largoBusqueda: browsing.largoBusqueda,
        } satisfies ConfiguracionBusquedaHorario);
    });
    router.get('/docentes/horarios', async (req, res) => {
        const fechaInicio = leerFechaInicio(req.query['fechaInicio'], hoy());
        const disponibilidad = leerDisponibilidad(req.query['disponibilidad']);
        const duracion = leerDuracion(req.query['duracion']);
        const materias = materiasDeConsulta(req.query['materia']);
        const modalidades = modalidadesDeConsulta(req.query['modalidad']);
        const intervalo = leerIntervalo(req.query['intervaloSemanas']);
        const repeticiones = leerRepeticiones(req.query['repeticiones']);
        // opcional: solo ese docente, para reservar desde su perfil sin calcular todos los demás
        const soloDocente = req.query['docente'] === undefined ? null : readUsername(req.query['docente']);
        if (!disponibilidad.includes('1')) {
            res.json({docentes: []} satisfies DocentesBusquedaHorarioResponse);
            return;
        }

        const nombre = `usuario.${usuarios.column('nombre')}`;
        const apellido = `usuario.${usuarios.column('apellido')}`;
        const nombreUsuario = `usuario.${usuarios.column('usuario')}`;
        const idDocente = `docente.${docentes.column('id')}`;
        const disponibilidadDocente = `docente.${docentes.column('disponibilidad')}`;
        const dictadoMateria = `dictado.${dictados.column('materia')}`;
        const mascara = `bit(${slotsPorSemana})`;
        const interseccion = `(${disponibilidadDocente}::${mascara} & $1::${mascara})`;
        const materiasDocente = `ARRAY(SELECT ${dictadoMateria} FROM ${dictadosDelDocente} AND (cardinality($3::text[]) = 0 OR ` +
            `${dictadoMateria} = ANY($3::text[])) ORDER BY ${dictadoMateria})`;
        const {rows} = await pool.query<DocenteBusquedaHorarioRow>(
            `WITH candidatos AS (` +
            `SELECT ${idDocente} AS "idDocente", ${nombreUsuario} AS usuario, ${nombre} AS nombre, ${apellido} AS apellido, ` +
            `docente.${docentes.column('descripcion')} AS descripcion, docente.${docentes.column('zona')} AS zona, ` +
            `${interseccion}::text AS interseccion, ` +
            `${materiasDocente} AS materias ` +
            `FROM ${docenteConUsuario} ` +
            `WHERE ${disponibilidadDocente} IS NOT NULL AND bit_count(${interseccion}) > 0 ` +
            `AND ($4::text IS NULL OR ${nombreUsuario} = $4::text) ` +
            `AND (cardinality($3::text[]) = 0 OR EXISTS (` +
            `SELECT 1 FROM ${dictadosDelDocente} AND ${dictadoMateria} = ANY($3::text[]))) ` +
            // de alguna de las formas pedidas (modalidades.ts)
            `AND (cardinality($5::text[]) = 0 OR ${sqlOfreceAlguna('docente', '$5')})` +
            `), clasificados AS (` +
            `SELECT candidato.*, ` +
            `(SELECT count(*) FROM generate_series(0, ${slotsPorSemana} - $2::integer) AS inicio(slot) ` +
            `WHERE inicio.slot % ${slotsPorDia} <= ${slotsPorDia} - $2::integer ` +
            `AND substring(candidato.interseccion FROM inicio.slot + 1 FOR $2::integer) = repeat('1', $2::integer)` +
            `) AS cantidad_bloques_completos, ` +
            `(SELECT coalesce(max(length(tramo.coincidencia[1])), 0) ` +
            `FROM generate_series(0, ${diasPorSemana - 1}) AS dia(indice) ` +
            `CROSS JOIN LATERAL regexp_matches(` +
            `substring(candidato.interseccion FROM dia.indice * ${slotsPorDia} + 1 FOR ${slotsPorDia}), '1+', 'g'` +
            `) AS tramo(coincidencia)` +
            `) AS maximo_tramo_bloques, bit_count(candidato.interseccion::${mascara}) AS total_bloques ` +
            `FROM candidatos AS candidato` +
            `) SELECT "idDocente", usuario, nombre, apellido, descripcion, zona, materias, ` +
            `interseccion AS "disponibilidadCoincidente", ` +
            `LEAST(maximo_tramo_bloques, $2::integer) * ${duracionClaseConfig.pasoMinutos} AS "duracionDisponibleMinutos" ` +
            `FROM clasificados ORDER BY cantidad_bloques_completos DESC, maximo_tramo_bloques DESC, ` +
            `total_bloques DESC, apellido, nombre, usuario`,
            [disponibilidad, duracion / duracionClaseConfig.pasoMinutos, materias, soloDocente, modalidades],
        );
        const idsDocentes = rows.map(row => row.idDocente);
        const reglasAceptadas = idsDocentes.length ? await pool.query<ReglaClaseRow>(
            sqlReglasDeClases(`clase.${clases.column('docente')} = ANY($1::text[]) ` +
                `AND clase.${clases.column('estado')} IN ('aceptada', 'pendiente')`),
            [idsDocentes],
        ) : {rows: [], rowCount: 0};
        const reglasPorDocente = prepararReglasDocente(reglasAceptadas.rows);
        const docentesConDisponibilidad = rows.map((row, orden) => {
            const reglas = reglasPorDocente.get(row.idDocente) ?? {aceptadas: [], pendientes: []};
            const disponibilidadCoincidente = filtrarDisponibilidadAceptada(
                row.disponibilidadCoincidente,
                fechaInicio,
                intervalo,
                repeticiones,
                reglas.aceptadas,
            );
            const disponibilidadPendiente = marcarDisponibilidadPendiente(
                disponibilidadCoincidente, fechaInicio, intervalo, repeticiones, reglas.pendientes,
            );
            const puntaje = puntuarDisponibilidad(disponibilidadCoincidente, duracion / duracionClaseConfig.pasoMinutos);
            return {row, orden, disponibilidadCoincidente, disponibilidadPendiente, puntaje};
        }).filter(resultado => resultado.disponibilidadCoincidente.includes('1'));
        docentesConDisponibilidad.sort((a, b) =>
            b.puntaje.cantidadBloquesCompletos - a.puntaje.cantidadBloquesCompletos ||
            b.puntaje.maximoTramo - a.puntaje.maximoTramo ||
            b.puntaje.totalBloques - a.puntaje.totalBloques ||
            compararTexto(a.row.apellido, b.row.apellido) ||
            compararTexto(a.row.nombre, b.row.nombre) ||
            compararTexto(a.row.usuario, b.row.usuario) ||
            a.orden - b.orden);
        res.json({
            docentes: docentesConDisponibilidad.map(({row, disponibilidadCoincidente, disponibilidadPendiente, puntaje}) => ({
                usuario: row.usuario,
                nombre: row.nombre,
                apellido: row.apellido,
                descripcion: row.descripcion,
                zona: row.zona,
                materias: row.materias,
                disponibilidadCoincidente,
                disponibilidadPendiente,
                duracionDisponibleMinutos: puntaje.duracionDisponibleMinutos,
            })),
        } satisfies DocentesBusquedaHorarioResponse);
    });
    router.get('/docentes', async (req, res) => {
        const busqueda = leerBusqueda(req.query['q']);
        const limite = leerLimite(req.query['limit']);
        if (!busqueda) {
            res.json({docentes: []} satisfies DocentesBusquedaResponse);
            return;
        }

        const dictadoMateria = `dictado.${dictados.column('materia')}`;
        const {rows} = await pool.query<DocenteBusquedaRow>(
            `SELECT usuario.${usuarios.column('usuario')} AS usuario, usuario.${usuarios.column('nombre')} AS nombre, ` +
            `usuario.${usuarios.column('apellido')} AS apellido, ` +
            `docente.${docentes.column('descripcion')} AS descripcion, docente.${docentes.column('zona')} AS zona, ` +
            `ARRAY(SELECT ${dictadoMateria} FROM ${dictadosDelDocente} ORDER BY ${dictadoMateria}) AS materias ` +
            `FROM ${docenteConUsuario} ` +
            `WHERE ${sqlCoincideNombre('usuario', '$1')} ` +
            `ORDER BY ${sqlOrdenPorNombre('usuario')}` +
            (limite === undefined ? '' : ' LIMIT $2'),
            limite === undefined ? [busqueda] : [busqueda, limite],
        );
        res.json({docentes: rows} satisfies DocentesBusquedaResponse);
    });
    router.use(apiErrorHandler);
    app.use('/api/alumnos', router);

}
