import express, {type Express} from 'express';
import {Temporal} from '@js-temporal/polyfill';
import type {Pool} from 'pg';
import {completeEntity, instanceProblems} from 'system-definition';
import {principal, type Authentication} from './auth.js';
import {ApiFailure, apiErrorHandler, readObject} from './api-errors.js';
import {entitySql} from './entity-sql.js';
import {insertPreparedRow, prepareEntityWrite} from './entity-write.js';
import {textoBuscable} from './entity-query.js';
import {browsing} from './browsing.js';
import {readUsername} from './credentials.js';
import {leerMaterias, maximoMaterias} from './materias.js';
import {appTypeBehaviours, diasPorSemana, minutosPorSlot, slotsPorDia, slotsPorSemana, zonaHoraria} from './value-types.js';
import type {ConfiguracionBusquedaHorario, DocenteDatosPersonalesResponse, DocenteHorariosResponse, DocenteMateriasResponse, DocenteReservaResponse, DocenteSolicitudesDisponiblesResponse, DocenteSolicitudesPendientesResponse, DocentesBusquedaHorarioResponse, DuracionClaseConfig, PeriodicidadClase, RegistroMaterias, ReservaClaseResponse} from './browser-contract.js';
import type {DocentesBusquedaResponse, EntityName, StoredRow} from './api-contract.js';
import {myContext, myEntities} from './system.js';

type DocenteBusquedaRow = Pick<StoredRow<'usuarios'>, 'usuario' | 'nombre' | 'apellido'> &
    Pick<StoredRow<'docentes'>, 'descripcion'> & {materias: string[]};
type DocenteBusquedaHorarioRow = DocenteBusquedaRow & {
    idDocente: string;
    duracionDisponibleMinutos: number;
    disponibilidadCoincidente: string;
};
type DocenteReservaRow = Pick<StoredRow<'docentes'>, 'id' | 'direccion' | 'disponibilidad'>;
type ReglaClaseRow = {
    docente: string;
    estado: 'aceptada' | 'pendiente';
    fechaInicio: string;
    horaInicio: string;
    horaFin: string;
    intervalo: number;
    repeticiones: number | null;
    cancelaciones: string[];
};
type ReglaAceptada = {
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
const catalogoMaterias = entitySql('materias');
const solicitudes = entitySql('solicitudes');
const solicitantes = entitySql('solicitantes');
const clases = entitySql('clases');
const reglasHorarias = entitySql('reglas_horarias');
const cancelaciones = entitySql('cancelaciones');
const usuarioEntity = completeEntity(myContext, myEntities.usuarios);
const docenteEntity = completeEntity(myContext, myEntities.docentes);
const claseEntity = completeEntity(myContext, myEntities.clases);
const reglaHorariaEntity = completeEntity(myContext, myEntities.reglas_horarias);
const participanteEntity = completeEntity(myContext, myEntities.participantes);
const solicitudEntity = completeEntity(myContext, myEntities.solicitudes);
const solicitanteEntity = completeEntity(myContext, myEntities.solicitantes);
const dictadoEntity = completeEntity(myContext, myEntities.dictados);

/* Los joins siguen las fks del SSOT (entitySql().joinFk): el docente con su usuario por (id, rol),
   la regla con su clase, la cancelación con su regla. */
const docenteConUsuario = `${docentes.table} AS docente JOIN ${usuarios.table} AS usuario ` +
    `ON ${docentes.joinFk('usuario', 'docente', 'usuario')}`;
const usuarioDatosPersonalesFields = {
    nombre: usuarioEntity.fields['nombre']!,
    apellido: usuarioEntity.fields['apellido']!,
    email: usuarioEntity.fields['email']!,
    telefono: usuarioEntity.fields['telefono']!,
    fecha_nacimiento: usuarioEntity.fields['fecha_nacimiento']!,
};
const docenteDatosPersonalesFields = {
    descripcion: docenteEntity.fields['descripcion']!,
    direccion: docenteEntity.fields['direccion']!,
};
const camposDatosPersonales = [
    'nombre', 'apellido', 'email', 'telefono', 'fecha_nacimiento', 'descripcion', 'direccion',
] as const;
function leerTexto(value: unknown, campo: string): string;
function leerTexto(value: unknown, campo: string, nullable: true): string | null;
function leerTexto(value: unknown, campo: string, nullable = false): string | null {
    if (nullable && value === null) return null;
    if (typeof value !== 'string') throw new ApiFailure(400, `El campo ${campo} es inválido.`);
    return value;
}

function leerDatosPersonalesDocente(value: unknown): DocenteDatosPersonalesResponse {
    const body = readObject(value, camposDatosPersonales);
    const datos = {
        nombre: leerTexto(body['nombre'], 'nombre'),
        apellido: leerTexto(body['apellido'], 'apellido'),
        email: leerTexto(body['email'], 'email', true),
        telefono: leerTexto(body['telefono'], 'telefono', true),
        fecha_nacimiento: leerTexto(body['fecha_nacimiento'], 'fecha_nacimiento', true),
        descripcion: leerTexto(body['descripcion'], 'descripcion', true),
        direccion: leerTexto(body['direccion'], 'direccion', true),
    };
    const problemas = [
        ...instanceProblems(myContext, usuarioDatosPersonalesFields, {
            nombre: datos.nombre,
            apellido: datos.apellido,
            email: datos.email,
            telefono: datos.telefono,
            fecha_nacimiento: datos.fecha_nacimiento,
        }),
        ...instanceProblems(myContext, docenteDatosPersonalesFields, {
            descripcion: datos.descripcion,
            direccion: datos.direccion,
        }),
    ];
    if (problemas.length) {
        throw new ApiFailure(400, problemas.map(problem => `${problem.field ?? ''}: ${problem.messageKey}`).join('; '), problemas);
    }
    return datos;
}
// las materias que ofrece cada docente (alias docente), como subconsulta correlacionada
const dictadosDelDocente = `${dictados.table} AS dictado WHERE ${dictados.joinFk('docente', 'dictado', 'docente')}`;
/* Las reglas horarias de las clases que cumplen `filtro` (sobre el alias clase), con las fechas
   canceladas de cada regla. La usan la reserva y la búsqueda por horario. */
const sqlReglasDeClases = (filtro: string): string =>
    `SELECT clase.${clases.column('docente')} AS docente, clase.${clases.column('estado')} AS estado, ` +
    `regla.${reglasHorarias.column('fecha_inicio')}::text AS "fechaInicio", ` +
    `regla.${reglasHorarias.column('hora_inicio')} AS "horaInicio", ` +
    `regla.${reglasHorarias.column('hora_fin')} AS "horaFin", ` +
    `regla.${reglasHorarias.column('intervalo')} AS intervalo, ` +
    `regla.${reglasHorarias.column('repeticiones')} AS repeticiones, ` +
    `ARRAY(SELECT cancelacion.${cancelaciones.column('fecha')}::text FROM ${cancelaciones.table} AS cancelacion ` +
    `WHERE ${cancelaciones.joinFk('regla', 'cancelacion', 'regla')}) AS cancelaciones ` +
    `FROM ${clases.table} AS clase JOIN ${reglasHorarias.table} AS regla ON ${reglasHorarias.joinFk('clase', 'regla', 'clase')} ` +
    `WHERE ${filtro}`;
const maximoSugerencias = 3;
// posInteger se guarda como integer de Postgres: este es su tope, no una regla del negocio
const maximoEnteroSql = 2_147_483_647;
const semanasVisibles = 2;
const duracionClaseConfig = {
    minimoMinutos: 30,
    maximoMinutos: 240,
    pasoMinutos: minutosPorSlot,
} as const satisfies DuracionClaseConfig;
const lunesEpoca = Temporal.PlainDate.from('1970-01-05');
// "hoy" en la zona de los usuarios (value-types.ts), no en la del servidor
const hoy = (): Temporal.PlainDate => Temporal.Now.plainDateISO(zonaHoraria);
// el mismo orden alfabético que la base, sin mandar los acentos al final
const compararTexto = new Intl.Collator('es').compare;

function leerBusqueda(value: unknown): string {
    if (value !== undefined && (typeof value !== 'string' || value.length > browsing.largoBusqueda)) {
        throw new ApiFailure(400, 'Búsqueda inválida.');
    }
    return typeof value === 'string' ? value.trim() : '';
}

function leerIdsSolicitudes(value: unknown, permitirVacio = false): string[] {
    if (!Array.isArray(value)) throw new ApiFailure(400, 'La selección de solicitudes es inválida.');
    if (!permitirVacio && !value.length) throw new ApiFailure(400, 'Seleccioná al menos una solicitud.');
    const ids: string[] = [];
    for (const id of value) {
        if (typeof id !== 'string' || !id || id.trim() !== id || id.length > 100 || ids.includes(id)) {
            throw new ApiFailure(400, 'La selección de solicitudes es inválida.');
        }
        ids.push(id);
    }
    return ids;
}

function leerLimite(value: unknown): number | undefined {
    if (value === undefined) return undefined;
    if (typeof value !== 'string' || !/^\d+$/.test(value)) {
        throw new ApiFailure(400, 'Límite de sugerencias inválido.');
    }
    const limite = Number(value);
    if (!Number.isSafeInteger(limite) || limite < 1 || limite > maximoSugerencias) {
        throw new ApiFailure(400, 'Límite de sugerencias inválido.');
    }
    return limite;
}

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

function leerIntervalo(value: unknown): bigint {
    return BigInt(leerEnteroPositivo(value, 'Intervalo de repetición inválido.'));
}

function leerRepeticiones(value: unknown): bigint | null {
    return value === 'null' ? null : BigInt(leerEnteroPositivo(value, 'Cantidad de repeticiones inválida.'));
}

// en la query string una sola materia llega como texto y varias como lista; la regla es la común
const materiasDeConsulta = (value: unknown): string[] =>
    leerMaterias(value === undefined ? [] : typeof value === 'string' ? [value] : value);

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
    ]);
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
    const intervaloSemanas = leerEnteroPositivoJson(periodicidad['intervaloSemanas'], 'Intervalo de repetición inválido.');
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
    };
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

function minutosDeHora(value: string): number {
    const match = /^([01]\d|2[0-3]):([0-5]\d)(?::00(?:\.0+)?)?$/.exec(value);
    if (!match) throw new Error('La base devolvió una hora inválida para una regla horaria.');
    return Number(match[1]) * 60 + Number(match[2]);
}

function semanaDe(fecha: Temporal.PlainDate): bigint {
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
        const regla: ReglaAceptada = {
            fechaInicio: Temporal.PlainDate.from(row.fechaInicio),
            horaInicio: minutosDeHora(row.horaInicio),
            horaFin: minutosDeHora(row.horaFin),
            intervalo: BigInt(row.intervalo),
            repeticiones: row.repeticiones === null ? null : BigInt(row.repeticiones),
            cancelaciones: new Set(row.cancelaciones.map(fecha => semanaDe(Temporal.PlainDate.from(fecha)))),
        };
        (row.estado === 'aceptada' ? grupo.aceptadas : grupo.pendientes).push(regla);
        reglasPorDocente.set(row.docente, grupo);
    }
    return reglasPorDocente;
}

function reglaTieneOcurrenciaFutura(row: ReglaClaseRow, fechaHoy: Temporal.PlainDate): boolean {
    const fechaInicio = Temporal.PlainDate.from(row.fechaInicio);
    const semanaInicio = semanaDe(fechaInicio);
    const semanaHoy = semanaDe(fechaHoy);
    const intervalo = BigInt(row.intervalo);
    const repeticiones = row.repeticiones === null ? null : BigInt(row.repeticiones);
    let indice = semanaHoy <= semanaInicio ? 0n : (semanaHoy - semanaInicio + intervalo - 1n) / intervalo;

    if (semanaInicio + indice * intervalo === semanaHoy &&
        fechaInicio.dayOfWeek < fechaHoy.dayOfWeek) {
        indice++;
    }

    const semanasCanceladas = new Set(row.cancelaciones.map(fecha => semanaDe(Temporal.PlainDate.from(fecha))));
    while (repeticiones === null || indice < repeticiones) {
        const semana = semanaInicio + indice * intervalo;
        if (!semanasCanceladas.has(semana)) return true;
        indice++;
    }
    return false;
}

function mascaraClases(
    rows: readonly ReglaClaseRow[],
    estado: ReglaClaseRow['estado'],
    fechaHoy: Temporal.PlainDate,
): string {
    const mascara = new Array<string>(slotsPorSemana).fill('0');
    for (const row of rows) {
        if (row.estado !== estado || !reglaTieneOcurrenciaFutura(row, fechaHoy)) continue;
        const dia = Temporal.PlainDate.from(row.fechaInicio).dayOfWeek - 1;
        const primerSlot = Math.floor(minutosDeHora(row.horaInicio) / minutosPorSlot);
        const ultimoSlot = Math.ceil(minutosDeHora(row.horaFin) / minutosPorSlot);
        for (let slot = primerSlot; slot < ultimoSlot; slot++) {
            mascara[dia * slotsPorDia + slot] = '1';
        }
    }
    return mascara.join('');
}

export function registerDocenteSearchApi(
    app: Express,
    pool: Pick<Pool, 'query' | 'connect'>,
    auth: Authentication,
    publish: (name: EntityName) => void = () => {},
): void {
    const router = express.Router();
    router.use(auth.requireUser, auth.requireRol('alumno'));
    router.use(express.json({limit: '8kb'}));
    router.get('/docentes/:usuario/reserva', async (req, res) => {
        // el nombre de usuario se lee con la misma regla con que se guarda (transform 'username')
        const usuario = readUsername(req.params['usuario']);
        const {rows} = await pool.query<DocenteReservaRow>(
            `SELECT docente.${docentes.column('direccion')} AS direccion FROM ${docenteConUsuario} ` +
            `WHERE usuario.${usuarios.column('usuario')} = $1`,
            [usuario],
        );
        if (!rows[0]) throw new ApiFailure(404, 'No se encontró ese docente.');
        res.json({direccion: rows[0].direccion} satisfies DocenteReservaResponse);
    });
    router.post('/reservas', async (req, res) => {
        const reserva = leerReservaClase(req.body, hoy());
        const client = await pool.connect();
        let transactionStarted = false;
        try {
            await client.query('BEGIN');
            transactionStarted = true;
            const docente = await validarDisponibilidadReserva(client, reserva);

            // la clase la valida el SSOT (tipos y ubicacionSegunModalidad), con problemas por campo
            const clase = await prepareEntityWrite(claseEntity, {...reserva.clase, docente: docente.id, estado: 'pendiente'}, 'create');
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
            const participante = await prepareEntityWrite(participanteEntity, {
                clase: clase['id'],
                alumno: principal(res).id,
                estado: 'aceptado',
            }, 'create');
            await insertPreparedRow(client, claseEntity, clase);
            await insertPreparedRow(client, reglaHorariaEntity, reglaHoraria);
            await insertPreparedRow(client, participanteEntity, participante);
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
    router.get('/docentes/horarios/configuracion', (_req, res) => {
        res.json({
            ...duracionClaseConfig,
            fechaHoy: hoy().toString(),
            semanasVisibles,
            largoBusqueda: browsing.largoBusqueda,
        } satisfies ConfiguracionBusquedaHorario);
    });
    router.get('/docentes/horarios', async (req, res) => {
        const fechaInicio = leerFechaInicio(req.query['fechaInicio'], hoy());
        const disponibilidad = leerDisponibilidad(req.query['disponibilidad']);
        const duracion = leerDuracion(req.query['duracion']);
        const materias = materiasDeConsulta(req.query['materia']);
        const intervalo = leerIntervalo(req.query['intervaloSemanas']);
        const repeticiones = leerRepeticiones(req.query['repeticiones']);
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
            `docente.${docentes.column('descripcion')} AS descripcion, ${interseccion}::text AS interseccion, ` +
            `${materiasDocente} AS materias ` +
            `FROM ${docenteConUsuario} ` +
            `WHERE ${disponibilidadDocente} IS NOT NULL AND bit_count(${interseccion}) > 0 ` +
            `AND (cardinality($3::text[]) = 0 OR EXISTS (` +
            `SELECT 1 FROM ${dictadosDelDocente} AND ${dictadoMateria} = ANY($3::text[])))` +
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
            `) SELECT "idDocente", usuario, nombre, apellido, descripcion, materias, ` +
            `interseccion AS "disponibilidadCoincidente", ` +
            `LEAST(maximo_tramo_bloques, $2::integer) * ${duracionClaseConfig.pasoMinutos} AS "duracionDisponibleMinutos" ` +
            `FROM clasificados ORDER BY cantidad_bloques_completos DESC, maximo_tramo_bloques DESC, ` +
            `total_bloques DESC, apellido, nombre, usuario`,
            [disponibilidad, duracion / duracionClaseConfig.pasoMinutos, materias],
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

        const nombre = `usuario.${usuarios.column('nombre')}`;
        const apellido = `usuario.${usuarios.column('apellido')}`;
        const nombreUsuario = `usuario.${usuarios.column('usuario')}`;
        const nombreCompleto = `concat_ws(' ', ${nombre}::text, ${apellido}::text)`;
        const idUsuario = `usuario.${usuarios.column('id')}`;
        const dictadoMateria = `dictado.${dictados.column('materia')}`;
        const {rows} = await pool.query<DocenteBusquedaRow>(
            `SELECT ${nombreUsuario} AS usuario, ${nombre} AS nombre, ${apellido} AS apellido, ` +
            `docente.${docentes.column('descripcion')} AS descripcion, ` +
            `ARRAY(SELECT ${dictadoMateria} FROM ${dictadosDelDocente} ORDER BY ${dictadoMateria}) AS materias ` +
            `FROM ${docenteConUsuario} ` +
            `WHERE (strpos(${textoBuscable(nombreCompleto)}, ${textoBuscable('$1')}) > 0 ` +
            `OR strpos(${textoBuscable(nombreUsuario)}, ${textoBuscable('$1')}) > 0) ` +
            `ORDER BY ${apellido}, ${nombre}, ${idUsuario}` +
            (limite === undefined ? '' : ' LIMIT $2'),
            limite === undefined ? [busqueda] : [busqueda, limite],
        );
        res.json({docentes: rows} satisfies DocentesBusquedaResponse);
    });
    router.use(apiErrorHandler);
    app.use('/api/alumnos', router);

    const docenteRouter = express.Router();
    docenteRouter.use(auth.requireUser, auth.requireRol('docente'));
    docenteRouter.use(express.json({limit: '8kb'}));
    docenteRouter.get('/materias/disponibles', async (req, res) => {
        const busqueda = leerBusqueda(req.query['q']);
        const materia = `catalogo.${catalogoMaterias.column('materia')}`;
        const materiaDictada = `dictado.${dictados.column('materia')}`;
        const {rows} = await pool.query<{materia: string}>(
            `SELECT ${materia} AS materia FROM ${catalogoMaterias.table} AS catalogo ` +
            `WHERE strpos(${textoBuscable(materia)}, ${textoBuscable('$2')}) > 0 ` +
            `AND NOT EXISTS (SELECT 1 FROM ${dictados.table} AS dictado ` +
            `WHERE dictado.${dictados.column('docente')} = $1 AND ${materiaDictada} = ${materia}) ` +
            `ORDER BY ${materia}`,
            [principal(res).id, busqueda],
        );
        res.json({
            materias: rows.map(({materia: nombre}) => nombre),
            completo: true,
            maximo: maximoMaterias,
        } satisfies RegistroMaterias);
    });
    docenteRouter.get('/materias', async (_req, res) => {
        const {rows} = await pool.query<{materia: string}>(
            `SELECT dictado.${dictados.column('materia')} AS materia FROM ${dictados.table} AS dictado ` +
            `WHERE dictado.${dictados.column('docente')} = $1 ORDER BY dictado.${dictados.column('materia')}`,
            [principal(res).id],
        );
        res.json({materias: rows.map(({materia}) => materia)} satisfies DocenteMateriasResponse);
    });
    docenteRouter.get('/solicitudes', async (_req, res) => {
        const {rows} = await pool.query<{id: string; materia: string; aprobada: boolean}>(
            `SELECT solicitud.${solicitudes.column('id')} AS id, solicitud.${solicitudes.column('materia')} AS materia, ` +
            `(solicitud.${solicitudes.column('estado')} = 'aceptada') AS aprobada ` +
            `FROM ${solicitantes.table} AS solicitante JOIN ${solicitudes.table} AS solicitud ` +
            `ON ${solicitantes.joinFk('solicitud', 'solicitante', 'solicitud')} ` +
            `WHERE solicitante.${solicitantes.column('docente')} = $1 ` +
            `AND solicitante.${solicitantes.column('estado')} = 'activo' ` +
            `AND solicitud.${solicitudes.column('estado')} IN ('abierta', 'aceptada') ` +
            `AND (solicitud.${solicitudes.column('estado')} = 'abierta' OR NOT EXISTS (` +
            `SELECT 1 FROM ${dictados.table} AS dictado WHERE dictado.${dictados.column('docente')} = $1 ` +
            `AND dictado.${dictados.column('materia')} = solicitud.${solicitudes.column('materia')})) ` +
            `ORDER BY aprobada DESC, solicitud.${solicitudes.column('materia')}, solicitud.${solicitudes.column('id')}`,
            [principal(res).id],
        );
        res.json({solicitudes: rows} satisfies DocenteSolicitudesPendientesResponse);
    });
    docenteRouter.get('/solicitudes/disponibles', async (req, res) => {
        const busqueda = leerBusqueda(req.query['q']);
        const materia = `solicitud.${solicitudes.column('materia')}`;
        const {rows} = await pool.query<{id: string; materia: string}>(
            `SELECT solicitud.${solicitudes.column('id')} AS id, ${materia} AS materia ` +
            `FROM ${solicitudes.table} AS solicitud ` +
            `WHERE solicitud.${solicitudes.column('estado')} = 'abierta' ` +
            `AND NOT EXISTS (SELECT 1 FROM ${solicitantes.table} AS solicitante ` +
            `WHERE solicitante.${solicitantes.column('solicitud')} = solicitud.${solicitudes.column('id')} ` +
            `AND solicitante.${solicitantes.column('docente')} = $1 ` +
            `AND solicitante.${solicitantes.column('estado')} = 'activo') ` +
            `AND strpos(${textoBuscable(materia)}, ${textoBuscable('$2')}) > 0 ` +
            `ORDER BY ${materia}, solicitud.${solicitudes.column('id')}`,
            [principal(res).id, busqueda],
        );
        res.json({solicitudes: rows} satisfies DocenteSolicitudesDisponiblesResponse);
    });
    docenteRouter.post('/solicitudes', async (req, res) => {
        const body = readObject(req.body, ['solicitudes', 'nuevaMateria']);
        const ids = leerIdsSolicitudes(body['solicitudes'], true);
        const nuevaMateriaLeida = body['nuevaMateria'] === null
            ? null
            : leerTexto(body['nuevaMateria'], 'nuevaMateria').trim();
        const nuevaMateria = nuevaMateriaLeida === '' ? null : nuevaMateriaLeida;
        if (!ids.length && nuevaMateria === null) {
            throw new ApiFailure(400, 'Seleccioná solicitudes o escribí una materia nueva.');
        }

        const idDocente = principal(res).id;
        const nuevaSolicitud = nuevaMateria === null ? undefined : await prepareEntityWrite(
            solicitudEntity,
            {materia: nuevaMateria, estado: 'abierta', fecha_cierre: null},
            'create',
        );

        const client = await pool.connect();
        let transactionStarted = false;
        let solicitudesActualizadas: {id: string; materia: string; aprobada: boolean}[] = [];
        try {
            await client.query('BEGIN');
            transactionStarted = true;

            if (nuevaMateria !== null) {
                await client.query(
                    `SELECT pg_advisory_xact_lock(hashtext(${textoBuscable('$1')}))`,
                    [nuevaMateria],
                );
                const yaExisteEnCatalogo = await client.query(
                    `SELECT 1 FROM ${catalogoMaterias.table} AS catalogo ` +
                    `WHERE ${textoBuscable(`catalogo.${catalogoMaterias.column('materia')}`)} = ${textoBuscable('$1')} LIMIT 1`,
                    [nuevaMateria],
                );
                if (yaExisteEnCatalogo.rowCount) {
                    throw new ApiFailure(409, 'Esa materia ya existe en el catálogo. Podés agregarla desde la lista de materias.');
                }
                const yaHaySolicitud = await client.query(
                    `SELECT solicitud.${solicitudes.column('id')} FROM ${solicitudes.table} AS solicitud ` +
                    `WHERE solicitud.${solicitudes.column('estado')} = 'abierta' ` +
                    `AND ${textoBuscable(`solicitud.${solicitudes.column('materia')}`)} = ${textoBuscable('$1')} ` +
                    `FOR UPDATE`,
                    [nuevaMateria],
                );
                if (yaHaySolicitud.rowCount) {
                    throw new ApiFailure(409, 'Ya hay una solicitud activa para esa materia. Seleccionala de la lista.');
                }
            }

            if (ids.length) {
                const seleccionadas = await client.query<{id: string; materia: string}>(
                    `SELECT solicitud.${solicitudes.column('id')} AS id, solicitud.${solicitudes.column('materia')} AS materia ` +
                    `FROM ${solicitudes.table} AS solicitud ` +
                    `WHERE solicitud.${solicitudes.column('id')} = ANY($1::text[]) ` +
                    `AND solicitud.${solicitudes.column('estado')} = 'abierta' ` +
                    `ORDER BY solicitud.${solicitudes.column('id')} FOR UPDATE`,
                    [ids],
                );
                if (seleccionadas.rowCount !== ids.length) {
                    throw new ApiFailure(409, 'Una o más solicitudes ya no están activas.');
                }
                const relaciones = await client.query<{solicitud: string; estado: string}>(
                    `SELECT ${solicitantes.column('solicitud')} AS solicitud, ${solicitantes.column('estado')} AS estado ` +
                    `FROM ${solicitantes.table} WHERE ${solicitantes.column('docente')} = $1 ` +
                    `AND ${solicitantes.column('solicitud')} = ANY($2::text[]) FOR UPDATE`,
                    [idDocente, ids],
                );
                const relacionesPorSolicitud = new Map(relaciones.rows.map(relacion => [relacion.solicitud, relacion.estado]));
                if (ids.some(id => relacionesPorSolicitud.get(id) === 'activo')) {
                    throw new ApiFailure(409, 'Ya participás en una o más de las solicitudes seleccionadas.');
                }
                for (const id of ids) {
                    if (relacionesPorSolicitud.get(id) === 'retirado') {
                        const reactivada = await client.query(
                            `UPDATE ${solicitantes.table} SET ${solicitantes.column('estado')} = 'activo' ` +
                            `WHERE ${solicitantes.column('solicitud')} = $1 AND ${solicitantes.column('docente')} = $2 ` +
                            `AND ${solicitantes.column('estado')} = 'retirado'`,
                            [id, idDocente],
                        );
                        if (reactivada.rowCount !== 1) {
                            throw new ApiFailure(409, 'Una o más solicitudes cambiaron. Actualizá la lista e intentá de nuevo.');
                        }
                    } else {
                        const relacion = await prepareEntityWrite(solicitanteEntity, {
                            solicitud: id,
                            docente: idDocente,
                            estado: 'activo',
                        }, 'create');
                        await insertPreparedRow(client, solicitanteEntity, relacion);
                    }
                }
                solicitudesActualizadas = seleccionadas.rows.map(solicitud => ({...solicitud, aprobada: false}));
            }

            if (nuevaSolicitud) {
                const idNuevaSolicitud = nuevaSolicitud['id'];
                const materiaNueva = nuevaSolicitud['materia'];
                if (typeof idNuevaSolicitud !== 'string' || typeof materiaNueva !== 'string') {
                    throw new Error('La solicitud no recibió sus datos generados correctamente.');
                }
                await insertPreparedRow(client, solicitudEntity, nuevaSolicitud);
                const relacion = await prepareEntityWrite(solicitanteEntity, {
                    solicitud: idNuevaSolicitud,
                    docente: idDocente,
                    estado: 'activo',
                }, 'create');
                await insertPreparedRow(client, solicitanteEntity, relacion);
                solicitudesActualizadas.push({id: idNuevaSolicitud, materia: materiaNueva, aprobada: false});
            }

            await client.query('COMMIT');
            transactionStarted = false;
        } catch (error) {
            if (transactionStarted) await client.query('ROLLBACK');
            if (error instanceof Error && 'code' in error && error.code === '23505') {
                throw new ApiFailure(409, 'Ya participás en esa solicitud o alguien la creó al mismo tiempo.');
            }
            throw error;
        } finally {
            client.release();
        }
        publish('solicitantes');
        if (nuevaSolicitud) publish('solicitudes');
        res.status(nuevaSolicitud ? 201 : 200).json({
            solicitudes: solicitudesActualizadas,
        } satisfies DocenteSolicitudesPendientesResponse);
    });
    docenteRouter.post('/solicitudes/decisiones', async (req, res) => {
        const body = readObject(req.body, ['aceptar', 'rechazar']);
        const aceptar = leerIdsSolicitudes(body['aceptar'], true);
        const rechazar = leerIdsSolicitudes(body['rechazar'], true);
        if (!aceptar.length && !rechazar.length) {
            throw new ApiFailure(400, 'Seleccioná al menos una decisión para confirmar.');
        }
        if (rechazar.some(id => aceptar.includes(id))) {
            throw new ApiFailure(400, 'Una solicitud no puede aceptarse y rechazarse a la vez.');
        }

        const idDocente = principal(res).id;
        const ids = [...aceptar, ...rechazar].sort();
        const client = await pool.connect();
        let transactionStarted = false;
        try {
            await client.query('BEGIN');
            transactionStarted = true;
            const docente = await client.query<{id: string}>(
                `SELECT ${docentes.column('id')} AS id FROM ${docentes.table} ` +
                `WHERE ${docentes.column('id')} = $1 FOR UPDATE`,
                [idDocente],
            );
            if (!docente.rows[0]) throw new ApiFailure(404, 'No se encontró el perfil del docente.');
            const seleccionadas = await client.query<{id: string; materia: string}>(
                `SELECT solicitud.${solicitudes.column('id')} AS id, solicitud.${solicitudes.column('materia')} AS materia ` +
                `FROM ${solicitantes.table} AS solicitante JOIN ${solicitudes.table} AS solicitud ` +
                `ON ${solicitantes.joinFk('solicitud', 'solicitante', 'solicitud')} ` +
                `WHERE solicitante.${solicitantes.column('docente')} = $1 ` +
                `AND solicitud.${solicitudes.column('id')} = ANY($2::text[]) ` +
                `AND solicitante.${solicitantes.column('estado')} = 'activo' ` +
                `AND solicitud.${solicitudes.column('estado')} = 'aceptada' ` +
                `ORDER BY solicitud.${solicitudes.column('id')} FOR UPDATE OF solicitante, solicitud`,
                [idDocente, ids],
            );
            if (seleccionadas.rowCount !== ids.length) {
                throw new ApiFailure(409, 'Una o más solicitudes ya no están aprobadas para tu perfil. Actualizá la lista e intentá de nuevo.');
            }
            if (aceptar.length) {
                const {rows: conteo} = await client.query<{cantidad: number | string}>(
                    `SELECT count(*)::int AS cantidad FROM ${dictados.table} WHERE ${dictados.column('docente')} = $1`,
                    [idDocente],
                );
                if (Number(conteo[0]?.cantidad ?? 0) + aceptar.length > maximoMaterias) {
                    throw new ApiFailure(409, `No podés ofrecer más de ${maximoMaterias} materias.`);
                }
                const solicitudesPorId = new Map(seleccionadas.rows.map(solicitud => [solicitud.id, solicitud]));
                for (const id of aceptar) {
                    const solicitud = solicitudesPorId.get(id);
                    if (!solicitud) throw new Error('A confirmed request was not returned by the database.');
                    const dictado = await prepareEntityWrite(dictadoEntity, {
                        docente: idDocente,
                        materia: solicitud.materia,
                    }, 'create');
                    await insertPreparedRow(client, dictadoEntity, dictado);
                }
            }
            if (rechazar.length) {
                const retiradas = await client.query(
                    `UPDATE ${solicitantes.table} SET ${solicitantes.column('estado')} = 'retirado' ` +
                    `WHERE ${solicitantes.column('docente')} = $1 ` +
                    `AND ${solicitantes.column('solicitud')} = ANY($2::text[]) ` +
                    `AND ${solicitantes.column('estado')} = 'activo'`,
                    [idDocente, rechazar],
                );
                if (retiradas.rowCount !== rechazar.length) {
                    throw new ApiFailure(409, 'Una o más solicitudes cambiaron. Actualizá la lista e intentá de nuevo.');
                }
            }
            await client.query('COMMIT');
            transactionStarted = false;
        } catch (error) {
            if (transactionStarted) await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
        if (aceptar.length) publish('dictados');
        if (rechazar.length) publish('solicitantes');
        res.sendStatus(204);
    });
    docenteRouter.delete('/solicitudes', async (req, res) => {
        const body = readObject(req.body, ['ids']);
        const ids = leerIdsSolicitudes(body['ids']);
        const idDocente = principal(res).id;
        const client = await pool.connect();
        let transactionStarted = false;
        try {
            await client.query('BEGIN');
            transactionStarted = true;
            const seleccionadas = await client.query<{id: string}>(
                `SELECT solicitud.${solicitudes.column('id')} AS id ` +
                `FROM ${solicitantes.table} AS solicitante JOIN ${solicitudes.table} AS solicitud ` +
                `ON ${solicitantes.joinFk('solicitud', 'solicitante', 'solicitud')} ` +
                `WHERE solicitante.${solicitantes.column('docente')} = $1 ` +
                `AND solicitud.${solicitudes.column('id')} = ANY($2::text[]) ` +
                `AND solicitante.${solicitantes.column('estado')} = 'activo' ` +
                `AND solicitud.${solicitudes.column('estado')} = 'abierta' ` +
                `ORDER BY solicitud.${solicitudes.column('id')} ` +
                `FOR UPDATE OF solicitante, solicitud`,
                [idDocente, ids],
            );
            if (seleccionadas.rowCount !== ids.length) {
                throw new ApiFailure(409, 'Una o más solicitudes ya no están pendientes para tu perfil.');
            }
            const retiradas = await client.query(
                `UPDATE ${solicitantes.table} SET ${solicitantes.column('estado')} = 'retirado' ` +
                `WHERE ${solicitantes.column('docente')} = $1 ` +
                `AND ${solicitantes.column('solicitud')} = ANY($2::text[]) ` +
                `AND ${solicitantes.column('estado')} = 'activo'`,
                [idDocente, ids],
            );
            if (retiradas.rowCount !== ids.length) {
                throw new ApiFailure(409, 'Una o más solicitudes ya no están pendientes para tu perfil.');
            }
            await client.query(
                `UPDATE ${solicitudes.table} AS solicitud ` +
                `SET ${solicitudes.column('estado')} = 'retirada', ${solicitudes.column('fecha_cierre')} = now() ` +
                `WHERE solicitud.${solicitudes.column('id')} = ANY($1::text[]) ` +
                `AND solicitud.${solicitudes.column('estado')} = 'abierta' ` +
                `AND NOT EXISTS (SELECT 1 FROM ${solicitantes.table} AS solicitante ` +
                `WHERE solicitante.${solicitantes.column('solicitud')} = solicitud.${solicitudes.column('id')} ` +
                `AND solicitante.${solicitantes.column('estado')} = 'activo')`,
                [ids],
            );
            await client.query('COMMIT');
            transactionStarted = false;
        } catch (error) {
            if (transactionStarted) await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
        publish('solicitantes');
        publish('solicitudes');
        res.sendStatus(204);
    });
    docenteRouter.post('/materias', async (req, res) => {
        const body = readObject(req.body, ['materias']);
        const materias = leerMaterias(body['materias']);
        if (!materias.length) throw new ApiFailure(400, 'Seleccioná al menos una materia para agregar.');
        const id = principal(res).id;
        const client = await pool.connect();
        let transactionStarted = false;
        try {
            await client.query('BEGIN');
            transactionStarted = true;
            const docente = await client.query<{id: string}>(
                `SELECT ${docentes.column('id')} AS id FROM ${docentes.table} ` +
                `WHERE ${docentes.column('id')} = $1 FOR UPDATE`,
                [id],
            );
            if (!docente.rows[0]) throw new ApiFailure(404, 'No se encontró el perfil del docente.');
            const actuales = await client.query<{materia: string}>(
                `SELECT ${dictados.column('materia')} AS materia FROM ${dictados.table} ` +
                `WHERE ${dictados.column('docente')} = $1`,
                [id],
            );
            const existentes = new Set(actuales.rows.map(({materia}) => materia));
            if (materias.some(materia => existentes.has(materia))) {
                throw new ApiFailure(409, 'Una o más materias seleccionadas ya son dictadas por este docente.');
            }
            if (actuales.rows.length + materias.length > maximoMaterias) {
                throw new ApiFailure(400, `No se pueden ofrecer más de ${maximoMaterias} materias.`);
            }
            for (const materia of materias) {
                await client.query(
                    `INSERT INTO ${dictados.table} (${dictados.column('docente')}, ${dictados.column('materia')}) ` +
                    `VALUES ($1, $2)`,
                    [id, materia],
                );
            }
            await client.query('COMMIT');
            transactionStarted = false;
        } catch (error) {
            if (transactionStarted) await client.query('ROLLBACK');
            if (error instanceof Error && 'code' in error && error.code === '23503') {
                throw new ApiFailure(400, 'Alguna de las materias seleccionadas no existe.');
            }
            if (error instanceof Error && 'code' in error && error.code === '23505') {
                throw new ApiFailure(409, 'Una o más materias seleccionadas ya son dictadas por este docente.');
            }
            throw error;
        } finally {
            client.release();
        }
        publish('dictados');
        res.sendStatus(204);
    });
    docenteRouter.delete('/materias', async (req, res) => {
        const body = readObject(req.body, ['materias']);
        const materias = leerMaterias(body['materias']);
        if (!materias.length) throw new ApiFailure(400, 'Seleccioná al menos una materia para eliminar.');
        const id = principal(res).id;
        const client = await pool.connect();
        let transactionStarted = false;
        try {
            await client.query('BEGIN');
            transactionStarted = true;
            const deleted = await client.query<{materia: string}>(
                `DELETE FROM ${dictados.table} WHERE ${dictados.column('docente')} = $1 ` +
                `AND ${dictados.column('materia')} = ANY($2::text[]) ` +
                `RETURNING ${dictados.column('materia')}`,
                [id, materias],
            );
            if (deleted.rowCount !== materias.length) {
                throw new ApiFailure(409, 'Una o más materias seleccionadas ya no están asociadas a tu perfil.');
            }
            await client.query('COMMIT');
            transactionStarted = false;
        } catch (error) {
            if (transactionStarted) await client.query('ROLLBACK');
            if (error instanceof Error && 'code' in error && error.code === '23503') {
                throw new ApiFailure(409, 'No se pueden eliminar las materias seleccionadas porque hay clases registradas que las utilizan.');
            }
            throw error;
        } finally {
            client.release();
        }
        publish('dictados');
        res.sendStatus(204);
    });
    docenteRouter.get('/perfil', async (_req, res) => {
        const {rows} = await pool.query<DocenteDatosPersonalesResponse>(
            `SELECT usuario.${usuarios.column('nombre')} AS nombre, ` +
            `usuario.${usuarios.column('apellido')} AS apellido, ` +
            `usuario.${usuarios.column('email')} AS email, ` +
            `usuario.${usuarios.column('telefono')} AS telefono, ` +
            `usuario.${usuarios.column('fecha_nacimiento')}::text AS fecha_nacimiento, ` +
            `docente.${docentes.column('descripcion')} AS descripcion, ` +
            `docente.${docentes.column('direccion')} AS direccion FROM ${docenteConUsuario} ` +
            `WHERE usuario.${usuarios.column('id')} = $1`,
            [principal(res).id],
        );
        if (!rows[0]) throw new ApiFailure(404, 'No se encontró el perfil del docente.');
        res.json(rows[0]);
    });
    docenteRouter.put('/perfil', async (req, res) => {
        const datos = leerDatosPersonalesDocente(req.body);
        const id = principal(res).id;
        const client = await pool.connect();
        let transactionStarted = false;
        try {
            await client.query('BEGIN');
            transactionStarted = true;
            const selected = await client.query<{id: string}>(
                `SELECT usuario.${usuarios.column('id')} AS id FROM ${docenteConUsuario} ` +
                `WHERE usuario.${usuarios.column('id')} = $1 FOR UPDATE OF usuario, docente`,
                [id],
            );
            if (!selected.rows[0]) throw new ApiFailure(404, 'No se encontró el perfil del docente.');
            await client.query(
                `UPDATE ${usuarios.table} SET ${usuarios.column('nombre')} = $1, ` +
                `${usuarios.column('apellido')} = $2, ${usuarios.column('email')} = $3, ` +
                `${usuarios.column('telefono')} = $4, ${usuarios.column('fecha_nacimiento')} = $5 ` +
                `WHERE ${usuarios.column('id')} = $6`,
                [datos.nombre, datos.apellido, datos.email, datos.telefono, datos.fecha_nacimiento, id],
            );
            await client.query(
                `UPDATE ${docentes.table} SET ${docentes.column('descripcion')} = $1, ` +
                `${docentes.column('direccion')} = $2 WHERE ${docentes.column('id')} = $3`,
                [datos.descripcion, datos.direccion, id],
            );
            await client.query('COMMIT');
            transactionStarted = false;
        } catch (error) {
            if (transactionStarted) await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
        publish('docentes');
        publish('usuarios');
        res.sendStatus(204);
    });
    docenteRouter.get('/horarios', async (_req, res) => {
        const id = principal(res).id;
        const {rows: perfiles} = await pool.query<{disponibilidad: string | null}>(
            `SELECT ${docentes.column('disponibilidad')} AS disponibilidad FROM ${docentes.table} ` +
            `WHERE ${docentes.column('id')} = $1`,
            [id],
        );
        const perfil = perfiles[0];
        if (!perfil) throw new ApiFailure(404, 'No se encontró el perfil del docente.');

        const {rows: reglas} = await pool.query<ReglaClaseRow>(
            sqlReglasDeClases(`clase.${clases.column('docente')} = $1 ` +
                `AND clase.${clases.column('estado')} IN ('pendiente', 'aceptada')`),
            [id],
        );
        res.json({
            disponibilidad: perfil.disponibilidad,
            disponibilidadPendiente: mascaraClases(reglas, 'pendiente', hoy()),
            disponibilidadConfirmada: mascaraClases(reglas, 'aceptada', hoy()),
        } satisfies DocenteHorariosResponse);
    });
    docenteRouter.put('/horarios', async (req, res) => {
        const body = readObject(req.body, ['disponibilidad']);
        const disponibilidad = body['disponibilidad'];
        if (!appTypeBehaviours.disponibilidad.check(disponibilidad)) {
            throw new ApiFailure(400, 'La máscara de disponibilidad es inválida.');
        }
        const {rowCount} = await pool.query(
            `UPDATE ${docentes.table} SET ${docentes.column('disponibilidad')} = $1 ` +
            `WHERE ${docentes.column('id')} = $2`,
            [disponibilidad, principal(res).id],
        );
        if (!rowCount) throw new ApiFailure(404, 'No se encontró el perfil del docente.');
        publish('docentes');
        res.sendStatus(204);
    });
    docenteRouter.use(apiErrorHandler);
    app.use('/api/docentes', docenteRouter);
}
