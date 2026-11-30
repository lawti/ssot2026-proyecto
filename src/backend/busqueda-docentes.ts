import express, {type Express} from 'express';
import {Temporal} from '@js-temporal/polyfill';
import type {Pool} from 'pg';
import {completeEntity} from 'system-definition';
import {principal, type Authentication} from './auth.js';
import {ApiFailure, apiErrorHandler, readObject} from './api-errors.js';
import {entitySql} from './entity-sql.js';
import {insertPreparedRow, prepareEntityWrite} from './entity-write.js';
import {textoBuscable} from './entity-query.js';
import type {ConfiguracionBusquedaHorario, DocenteReservaResponse, DocentesBusquedaHorarioResponse, DuracionClaseConfig, ReservaClaseRequest, ReservaClaseResponse} from './browser-contract.js';
import type {DocentesBusquedaResponse, StoredRow} from './api-contract.js';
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
const clases = entitySql('clases');
const reglasHorarias = entitySql('reglas_horarias');
const cancelaciones = entitySql('cancelaciones');
const claseEntity = completeEntity(myContext, myEntities.clases);
const reglaHorariaEntity = completeEntity(myContext, myEntities.reglas_horarias);
const participanteEntity = completeEntity(myContext, myEntities.participantes);
const largoMaximoBusqueda = 64;
const maximoSugerencias = 3;
const maximoMateriasBusqueda = 30;
const largoDisponibilidad = 336;
const maximoEnteroSql = 2_147_483_647;
const semanasVisibles = 2;
const duracionClaseConfig = {
    minimoMinutos: 30,
    maximoMinutos: 240,
    pasoMinutos: 30,
} as const satisfies DuracionClaseConfig;
const lunesEpoca = Temporal.PlainDate.from('1970-01-05');

function leerBusqueda(value: unknown): string {
    if (value !== undefined && (typeof value !== 'string' || value.length > largoMaximoBusqueda)) {
        throw new ApiFailure(400, 'Búsqueda inválida.');
    }
    return typeof value === 'string' ? value.trim() : '';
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
    if (typeof value !== 'string' || value.length !== largoDisponibilidad || !/^[01]{336}$/.test(value)) {
        throw new ApiFailure(400, 'Horario de búsqueda inválido.');
    }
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

function leerFechaInicio(value: unknown, fechaHoy: Temporal.PlainDate): Temporal.PlainDate {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) {
        throw new ApiFailure(400, 'Fecha de inicio inválida.');
    }

    let fecha: Temporal.PlainDate;
    try {
        fecha = Temporal.PlainDate.from(value);
    } catch (error) {
        if (error instanceof RangeError || error instanceof TypeError) {
            throw new ApiFailure(400, 'Fecha de inicio inválida.');
        }
        throw error;
    }
    if (fecha.toString() !== value) throw new ApiFailure(400, 'Fecha de inicio inválida.');
    if (Temporal.PlainDate.compare(fecha, fechaHoy) <= 0) {
        throw new ApiFailure(400, 'La fecha de inicio debe ser posterior a hoy.');
    }
    return fecha;
}

function leerEnteroPositivo(value: unknown, mensaje: string): number {
    if (typeof value !== 'string' || !/^\d+$/.test(value)) throw new ApiFailure(400, mensaje);
    const numero = Number(value);
    if (!Number.isSafeInteger(numero) || numero < 1 || numero > maximoEnteroSql) {
        throw new ApiFailure(400, mensaje);
    }
    return numero;
}

function leerIntervalo(value: unknown): bigint {
    return BigInt(leerEnteroPositivo(value, 'Intervalo de repetición inválido.'));
}

function leerRepeticiones(value: unknown): bigint | null {
    return value === 'null' ? null : BigInt(leerEnteroPositivo(value, 'Cantidad de repeticiones inválida.'));
}

function leerMaterias(value: unknown): string[] {
    let materias: string[];
    if (value === undefined) materias = [];
    else if (typeof value === 'string') materias = [value];
    else if (Array.isArray(value) && value.every((materia): materia is string => typeof materia === 'string')) materias = value;
    else throw new ApiFailure(400, 'Materias de búsqueda inválidas.');

    if (materias.length > maximoMateriasBusqueda || materias.some(materia => !materia.trim()) ||
        new Set(materias).size !== materias.length) {
        throw new ApiFailure(400, 'Materias de búsqueda inválidas.');
    }
    return materias;
}

function leerEnteroPositivoJson(value: unknown, mensaje: string): number {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > maximoEnteroSql) {
        throw new ApiFailure(400, mensaje);
    }
    return value;
}

function leerReservaClase(value: unknown, fechaHoy: Temporal.PlainDate): {
    solicitud: ReservaClaseRequest;
    fechaInicio: Temporal.PlainDate;
    inicioMinutos: number;
    finMinutos: number;
    intervalo: bigint;
    repeticiones: bigint | null;
} {
    const body = readObject(value, [
        'docenteUsuario', 'materia', 'fechaInicio', 'horaInicio', 'duracionMinutos',
        'periodicidad', 'presencial', 'ubicacion',
    ]);
    if (typeof body['docenteUsuario'] !== 'string' || !body['docenteUsuario'].trim() ||
        body['docenteUsuario'].length > largoMaximoBusqueda) {
        throw new ApiFailure(400, 'Docente inválido.');
    }
    if (typeof body['materia'] !== 'string' || !body['materia'].trim()) {
        throw new ApiFailure(400, 'Materia inválida.');
    }
    const fechaInicio = leerFechaInicio(body['fechaInicio'], fechaHoy);
    if (Temporal.PlainDate.compare(fechaInicio, fechaHoy.add({days: semanasVisibles * 7})) > 0) {
        throw new ApiFailure(400, 'La fecha de inicio está fuera del calendario disponible.');
    }
    if (typeof body['horaInicio'] !== 'string') throw new ApiFailure(400, 'Hora de inicio inválida.');
    const hora = /^([01]\d|2[0-3]):(00|30)$/.exec(body['horaInicio']);
    if (!hora) throw new ApiFailure(400, 'Hora de inicio inválida.');
    const inicioMinutos = Number(hora[1]) * 60 + Number(hora[2]);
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
    if (typeof body['presencial'] !== 'boolean' ||
        (body['ubicacion'] !== null && typeof body['ubicacion'] !== 'string') ||
        (body['presencial'] && (typeof body['ubicacion'] !== 'string' || !body['ubicacion'].trim())) ||
        (!body['presencial'] && body['ubicacion'] !== null)) {
        throw new ApiFailure(400, 'Modalidad o ubicación inválida.');
    }
    const solicitud = {
        docenteUsuario: body['docenteUsuario'],
        materia: body['materia'],
        fechaInicio: fechaInicio.toString(),
        horaInicio: body['horaInicio'],
        duracionMinutos,
        periodicidad: {intervaloSemanas, repeticiones},
        presencial: body['presencial'],
        ubicacion: body['ubicacion'],
    } satisfies ReservaClaseRequest;
    return {
        solicitud,
        fechaInicio,
        inicioMinutos,
        finMinutos: inicioMinutos + duracionMinutos,
        intervalo: BigInt(intervaloSemanas),
        repeticiones: repeticiones === null ? null : BigInt(repeticiones),
    };
}

async function validarDisponibilidadReserva(
    db: Pick<Pool, 'query'>,
    reserva: ReturnType<typeof leerReservaClase>,
): Promise<DocenteReservaRow> {
    const idDocente = `docente.${docentes.column('id')}`;
    const idUsuario = `usuario.${usuarios.column('id')}`;
    const rolUsuario = `usuario.${usuarios.column('rol')}`;
    const nombreUsuario = `usuario.${usuarios.column('usuario')}`;
    const {rows: docentesEncontrados} = await db.query<DocenteReservaRow>(
        `SELECT docente.${docentes.column('id')} AS id, docente.${docentes.column('direccion')} AS direccion, ` +
        `docente.${docentes.column('disponibilidad')} AS disponibilidad FROM ${docentes.table} AS docente ` +
        `JOIN ${usuarios.table} AS usuario ON ${idDocente} = ${idUsuario} ` +
        `WHERE ${nombreUsuario} = $1 AND ${rolUsuario} = 'docente'` +
        ' FOR UPDATE OF docente',
        [reserva.solicitud.docenteUsuario],
    );
    const docente = docentesEncontrados[0];
    if (!docente) throw new ApiFailure(404, 'No se encontró ese docente.');
    if (docente.disponibilidad === null || !/^[01]{336}$/.test(docente.disponibilidad)) {
        throw new ApiFailure(409, 'El docente ya no tiene disponibilidad para ese horario.');
    }
    const dia = reserva.fechaInicio.dayOfWeek - 1;
    const bloqueInicio = dia * 48 + reserva.inicioMinutos / duracionClaseConfig.pasoMinutos;
    const cantidadBloques = reserva.solicitud.duracionMinutos / duracionClaseConfig.pasoMinutos;
    if (docente.disponibilidad.slice(bloqueInicio, bloqueInicio + cantidadBloques) !== '1'.repeat(cantidadBloques)) {
        throw new ApiFailure(409, 'El docente ya no tiene disponibilidad para ese horario.');
    }

    const docenteClase = `clase.${clases.column('docente')}`;
    const reglaClase = `regla.${reglasHorarias.column('clase')}`;
    const fechaRegla = `regla.${reglasHorarias.column('fecha_inicio')}`;
    const horaRegla = `regla.${reglasHorarias.column('hora_inicio')}`;
    const {rows: reglasExistentes} = await db.query<ReglaClaseRow>(
        `SELECT ${docenteClase} AS docente, clase.${clases.column('estado')} AS estado, ` +
        `regla.${reglasHorarias.column('fecha_inicio')}::text AS "fechaInicio", ` +
        `regla.${reglasHorarias.column('hora_inicio')} AS "horaInicio", ` +
        `regla.${reglasHorarias.column('hora_fin')} AS "horaFin", ` +
        `regla.${reglasHorarias.column('intervalo')} AS intervalo, ` +
        `regla.${reglasHorarias.column('repeticiones')} AS repeticiones, ` +
        `ARRAY(SELECT cancelacion.${cancelaciones.column('fecha')}::text FROM ${cancelaciones.table} AS cancelacion ` +
        `WHERE cancelacion.${cancelaciones.column('clase')} = ${reglaClase} ` +
        `AND cancelacion.${cancelaciones.column('fecha_inicio')} = ${fechaRegla} ` +
        `AND cancelacion.${cancelaciones.column('hora_inicio')} = ${horaRegla}) AS cancelaciones ` +
        `FROM ${clases.table} AS clase JOIN ${reglasHorarias.table} AS regla ` +
        `ON ${clases.column('id')} = ${reglaClase} ` +
        `WHERE ${docenteClase} = $1 AND clase.${clases.column('estado')} = 'aceptada'`,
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
    const fechasPrimerDia = Array.from({length: 7}, (_, dia) => {
        const diaInicio = fechaInicio.dayOfWeek - 1;
        return fechaInicio.add({days: (dia - diaInicio + 7) % 7});
    });

    for (let dia = 0; dia < 7; dia++) {
        for (let hora = 0; hora < 48; hora++) {
            const indice = dia * 48 + hora;
            if (resultado[indice] !== '1') continue;
            const inicioMinutos = hora * duracionClaseConfig.pasoMinutos;
            const finMinutos = inicioMinutos + duracionClaseConfig.pasoMinutos;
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
    const resultado = [...'0'.repeat(largoDisponibilidad)];
    const fechasPrimerDia = Array.from({length: 7}, (_, dia) => {
        const diaInicio = fechaInicio.dayOfWeek - 1;
        return fechaInicio.add({days: (dia - diaInicio + 7) % 7});
    });

    for (let dia = 0; dia < 7; dia++) {
        for (let hora = 0; hora < 48; hora++) {
            const indice = dia * 48 + hora;
            if (disponibilidad[indice] !== '1') continue;
            const inicioMinutos = hora * duracionClaseConfig.pasoMinutos;
            const finMinutos = inicioMinutos + duracionClaseConfig.pasoMinutos;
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
    for (let dia = 0; dia < 7; dia++) {
        let tramo = 0;
        for (let hora = 0; hora < 48; hora++) {
            const indice = dia * 48 + hora;
            if (disponibilidad[indice] === '1') {
                totalBloques++;
                tramo++;
                maximoTramo = Math.max(maximoTramo, tramo);
                if (hora <= 48 - duracionBloques &&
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
        duracionDisponibleMinutos: Math.min(maximoTramo, duracionBloques) * duracionClaseConfig.pasoMinutos,
    };
}

function compararTexto(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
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

export function registerDocenteSearchApi(app: Express, pool: Pick<Pool, 'query' | 'connect'>, auth: Authentication): void {
    const router = express.Router();
    router.use(auth.requireUser, auth.requireRol('alumno'));
    router.use(express.json({limit: '8kb'}));
    router.get('/docentes/:usuario/reserva', async (req, res) => {
        const usuario = req.params['usuario'];
        if (!usuario || usuario.length > largoMaximoBusqueda) throw new ApiFailure(400, 'Docente inválido.');
        const idDocente = `docente.${docentes.column('id')}`;
        const idUsuario = `usuario.${usuarios.column('id')}`;
        const rolUsuario = `usuario.${usuarios.column('rol')}`;
        const nombreUsuario = `usuario.${usuarios.column('usuario')}`;
        const {rows} = await pool.query<DocenteReservaRow>(
            `SELECT docente.${docentes.column('direccion')} AS direccion FROM ${docentes.table} AS docente ` +
            `JOIN ${usuarios.table} AS usuario ON ${idDocente} = ${idUsuario} ` +
            `WHERE ${nombreUsuario} = $1 AND ${rolUsuario} = 'docente'`,
            [usuario],
        );
        if (!rows[0]) throw new ApiFailure(404, 'No se encontró ese docente.');
        res.json({direccion: rows[0].direccion} satisfies DocenteReservaResponse);
    });
    router.post('/reservas', async (req, res) => {
        const fechaHoy = Temporal.Now.plainDateISO();
        const reserva = leerReservaClase(req.body, fechaHoy);
        const client = await pool.connect();
        let transactionStarted = false;
        try {
            await client.query('BEGIN');
            transactionStarted = true;
            const docente = await validarDisponibilidadReserva(client, reserva);

            const oferta = await client.query(
                `SELECT 1 FROM ${dictados.table} WHERE ${dictados.column('docente')} = $1 ` +
                `AND ${dictados.column('materia')} = $2`,
                [docente.id, reserva.solicitud.materia],
            );
            if (!oferta.rowCount) throw new ApiFailure(400, 'Ese docente no ofrece la materia elegida.');

            const horaFin = `${String(Math.floor(reserva.finMinutos / 60)).padStart(2, '0')}:` +
                `${String(reserva.finMinutos % 60).padStart(2, '0')}`;
            const clase = await prepareEntityWrite(claseEntity, {
                docente: docente.id,
                materia: reserva.solicitud.materia,
                presencial: reserva.solicitud.presencial,
                ubicacion: reserva.solicitud.ubicacion,
                estado: 'pendiente',
            }, 'create');
            if (typeof clase['id'] !== 'string') throw new Error('La clase no recibió su id generado.');
            const reglaHoraria = await prepareEntityWrite(reglaHorariaEntity, {
                clase: clase['id'],
                fecha_inicio: reserva.fechaInicio.toString(),
                hora_inicio: reserva.solicitud.horaInicio,
                hora_fin: horaFin,
                intervalo: reserva.solicitud.periodicidad.intervaloSemanas,
                repeticiones: reserva.solicitud.periodicidad.repeticiones,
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
            fechaHoy: Temporal.Now.plainDateISO().toString(),
            semanasVisibles,
        } satisfies ConfiguracionBusquedaHorario);
    });
    router.get('/docentes/horarios', async (req, res) => {
        const fechaInicio = leerFechaInicio(req.query['fechaInicio'], Temporal.Now.plainDateISO());
        const disponibilidad = leerDisponibilidad(req.query['disponibilidad']);
        const duracion = leerDuracion(req.query['duracion']);
        const materias = leerMaterias(req.query['materia']);
        const intervalo = leerIntervalo(req.query['intervaloSemanas']);
        const repeticiones = leerRepeticiones(req.query['repeticiones']);
        if (!disponibilidad.includes('1')) {
            res.json({docentes: []} satisfies DocentesBusquedaHorarioResponse);
            return;
        }

        const nombre = `usuario.${usuarios.column('nombre')}`;
        const apellido = `usuario.${usuarios.column('apellido')}`;
        const nombreUsuario = `usuario.${usuarios.column('usuario')}`;
        const rolUsuario = `usuario.${usuarios.column('rol')}`;
        const idUsuario = `usuario.${usuarios.column('id')}`;
        const idDocente = `docente.${docentes.column('id')}`;
        const rolDocente = `docente.${docentes.column('rol')}`;
        const disponibilidadDocente = `docente.${docentes.column('disponibilidad')}`;
        const docenteClase = `clase.${clases.column('docente')}`;
        const dictadoDocente = `dictado.${dictados.column('docente')}`;
        const dictadoMateria = `dictado.${dictados.column('materia')}`;
        const interseccion = `(${disponibilidadDocente}::bit(336) & $1::bit(336))`;
        const materiasDocente = `ARRAY(SELECT ${dictadoMateria} FROM ${dictados.table} AS dictado ` +
            `WHERE ${dictadoDocente} = ${idDocente} AND (cardinality($3::text[]) = 0 OR ` +
            `${dictadoMateria} = ANY($3::text[])) ORDER BY ${dictadoMateria} COLLATE "C")`;
        const {rows} = await pool.query<DocenteBusquedaHorarioRow>(
            `WITH candidatos AS (` +
            `SELECT ${idDocente} AS "idDocente", ${nombreUsuario} AS usuario, ${nombre} AS nombre, ${apellido} AS apellido, ` +
            `docente.${docentes.column('descripcion')} AS descripcion, ${interseccion}::text AS interseccion, ` +
            `${materiasDocente} AS materias ` +
            `FROM ${docentes.table} AS docente JOIN ${usuarios.table} AS usuario ` +
            `ON ${idDocente} = ${idUsuario} AND ${rolDocente} = ${rolUsuario} ` +
            `WHERE ${disponibilidadDocente} IS NOT NULL AND bit_count(${interseccion}) > 0 ` +
            `AND (cardinality($3::text[]) = 0 OR EXISTS (` +
            `SELECT 1 FROM ${dictados.table} AS dictado WHERE ${dictadoDocente} = ${idDocente} ` +
            `AND ${dictadoMateria} = ANY($3::text[])))` +
            `), clasificados AS (` +
            `SELECT candidato.*, ` +
            `(SELECT count(*) FROM generate_series(0, 336 - $2::integer) AS inicio(slot) ` +
            `WHERE inicio.slot % 48 <= 48 - $2::integer ` +
            `AND substring(candidato.interseccion FROM inicio.slot + 1 FOR $2::integer) = repeat('1', $2::integer)` +
            `) AS cantidad_bloques_completos, ` +
            `(SELECT coalesce(max(length(tramo.coincidencia[1])), 0) ` +
            `FROM generate_series(0, 6) AS dia(indice) ` +
            `CROSS JOIN LATERAL regexp_matches(` +
            `substring(candidato.interseccion FROM dia.indice * 48 + 1 FOR 48), '1+', 'g'` +
            `) AS tramo(coincidencia)` +
            `) AS maximo_tramo_bloques, bit_count(candidato.interseccion::bit(336)) AS total_bloques ` +
            `FROM candidatos AS candidato` +
            `) SELECT "idDocente", usuario, nombre, apellido, descripcion, materias, ` +
            `interseccion AS "disponibilidadCoincidente", ` +
            `LEAST(maximo_tramo_bloques, $2::integer) * ${duracionClaseConfig.pasoMinutos} AS "duracionDisponibleMinutos" ` +
            `FROM clasificados ORDER BY cantidad_bloques_completos DESC, maximo_tramo_bloques DESC, ` +
            `total_bloques DESC, apellido COLLATE "C", nombre COLLATE "C", usuario`,
            [disponibilidad, duracion / duracionClaseConfig.pasoMinutos, materias],
        );
        const idsDocentes = rows.map(row => row.idDocente);
        const reglasAceptadas = idsDocentes.length ? await pool.query<ReglaClaseRow>(
            `SELECT ${docenteClase} AS docente, clase.${clases.column('estado')} AS estado, ` +
            `regla.${reglasHorarias.column('fecha_inicio')}::text AS "fechaInicio", ` +
            `regla.${reglasHorarias.column('hora_inicio')} AS "horaInicio", ` +
            `regla.${reglasHorarias.column('hora_fin')} AS "horaFin", ` +
            `regla.${reglasHorarias.column('intervalo')} AS intervalo, ` +
            `regla.${reglasHorarias.column('repeticiones')} AS repeticiones, ` +
            `ARRAY(SELECT cancelacion.${cancelaciones.column('fecha')}::text ` +
            `FROM ${cancelaciones.table} AS cancelacion ` +
            `WHERE cancelacion.${cancelaciones.column('clase')} = regla.${reglasHorarias.column('clase')} ` +
            `AND cancelacion.${cancelaciones.column('fecha_inicio')} = regla.${reglasHorarias.column('fecha_inicio')} ` +
            `AND cancelacion.${cancelaciones.column('hora_inicio')} = regla.${reglasHorarias.column('hora_inicio')}` +
            `) AS cancelaciones ` +
            `FROM ${clases.table} AS clase JOIN ${reglasHorarias.table} AS regla ` +
            `ON ${clases.column('id')} = regla.${reglasHorarias.column('clase')} ` +
            `WHERE ${docenteClase} = ANY($1::text[]) ` +
            `AND clase.${clases.column('estado')} IN ('aceptada', 'pendiente')`,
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
        const rolUsuario = `usuario.${usuarios.column('rol')}`;
        const idUsuario = `usuario.${usuarios.column('id')}`;
        const idDocente = `docente.${docentes.column('id')}`;
        const rolDocente = `docente.${docentes.column('rol')}`;
        const dictadoDocente = `dictado.${dictados.column('docente')}`;
        const dictadoMateria = `dictado.${dictados.column('materia')}`;
        const {rows} = await pool.query<DocenteBusquedaRow>(
            `SELECT ${nombreUsuario} AS usuario, ${nombre} AS nombre, ${apellido} AS apellido, ` +
            `docente.${docentes.column('descripcion')} AS descripcion, ` +
            `ARRAY(SELECT ${dictadoMateria} FROM ${dictados.table} AS dictado ` +
            `WHERE ${dictadoDocente} = ${idDocente} ORDER BY ${dictadoMateria} COLLATE "C") AS materias ` +
            `FROM ${docentes.table} AS docente JOIN ${usuarios.table} AS usuario ` +
            `ON ${idDocente} = ${idUsuario} AND ${rolDocente} = ${rolUsuario} ` +
            `WHERE (strpos(${textoBuscable(nombreCompleto)}, ${textoBuscable('$1')}) > 0 ` +
            `OR strpos(${textoBuscable(nombreUsuario)}, ${textoBuscable('$1')}) > 0) ` +
            `ORDER BY ${apellido} COLLATE "C", ${nombre} COLLATE "C", ${idUsuario}` +
            (limite === undefined ? '' : ' LIMIT $2'),
            limite === undefined ? [busqueda] : [busqueda, limite],
        );
        res.json({docentes: rows} satisfies DocentesBusquedaResponse);
    });
    router.use(apiErrorHandler);
    app.use('/api/alumnos', router);
}
