/* Las ausencias de un alumno a repeticiones de una clase aceptada (system.ts, ausencia): falta a
   una fecha o a un rango, y la clase sigue para los demás. Si con su ausencia nadie va a ir a una
   fecha, esa repetición se cancela y se le avisa al docente. Para él la fecha queda libre: puede
   usarla para otra clase, y entonces no puede volver a ella.

   Mismo orden de bloqueos que participaciones.ts: el alumno y después la clase. */

import {Temporal} from '@js-temporal/polyfill';
import type {Pool} from 'pg';
import {completeEntity} from 'system-definition';
import {ApiFailure, readObject} from './api-errors.js';
import {entitySql} from './entity-sql.js';
import {insertPreparedRow, prepareEntityWrite} from './entity-write.js';
import {alumnoOcupadoEn, hoy, minutosDeHora, prepararRegla, sqlReglasDeClases, type ReglaClaseRow} from './busqueda-docentes.js';
import {avisar, bloquearAlumnos} from './participaciones.js';
import {ocurrenciasEntre as calcularOcurrenciasEntre, ultimaOcurrencia} from './ocurrencias.js';
import {appTypeBehaviours} from './value-types.js';
import {myContext, myEntities} from './system.js';

type Db = Pick<Pool, 'query'>;
type Regla = Pick<ReglaClaseRow, 'fechaInicio' | 'horaInicio' | 'horaFin' | 'intervalo' | 'repeticiones' | 'cancelaciones'>;

const clases = entitySql('clases');
const participantes = entitySql('participantes');
const ausencias = entitySql('ausencias');
const ausenciaEntity = completeEntity(myContext, myEntities.ausencias);
const cancelacionEntity = completeEntity(myContext, myEntities.cancelaciones);

// un rango de ausencia abarca a lo sumo un año: acota cuántas filas crea un pedido
const maximoSemanasAusencia = 52;
const motivoSinAlumnos = 'Ningún alumno va a ir a esta repetición.';

function leerFecha(value: unknown, campo: string): Temporal.PlainDate {
    if (!appTypeBehaviours.fecha.check(value)) throw new ApiFailure(400, `La fecha ${campo} es inválida.`);
    return Temporal.PlainDate.from(value);
}

/** El pedido de ausencia: desde y hasta (incluidas), desde hoy y en un rango de hasta un año. */
export function leerAusencia(value: unknown): {desde: Temporal.PlainDate; hasta: Temporal.PlainDate; motivo: string | null} {
    const body = readObject(value, ['desde', 'hasta'], ['motivo']);
    const desde = leerFecha(body['desde'], 'desde');
    const hasta = leerFecha(body['hasta'], 'hasta');
    if (Temporal.PlainDate.compare(desde, hoy()) < 0) throw new ApiFailure(400, 'No se puede faltar a fechas pasadas.');
    if (Temporal.PlainDate.compare(hasta, desde) < 0) throw new ApiFailure(400, 'La fecha hasta no puede ser anterior a desde.');
    if (Temporal.PlainDate.compare(hasta, desde.add({weeks: maximoSemanasAusencia})) > 0) {
        throw new ApiFailure(400, `El rango de ausencia puede abarcar hasta ${maximoSemanasAusencia} semanas.`);
    }
    const motivo = body['motivo'];
    if (motivo !== undefined && motivo !== null && (typeof motivo !== 'string' || motivo.trim().length > 200)) {
        throw new ApiFailure(400, 'El motivo puede tener hasta 200 caracteres.');
    }
    return {desde, hasta, motivo: typeof motivo === 'string' && motivo.trim() ? motivo.trim() : null};
}

/** Las fechas de la regla entre desde y hasta (incluidas), con su intervalo y repeticiones. */
export function ocurrenciasEntre(regla: Pick<Regla, 'fechaInicio' | 'intervalo' | 'repeticiones'>,
    desde: Temporal.PlainDate, hasta: Temporal.PlainDate): string[] {
    return calcularOcurrenciasEntre(regla, desde, hasta);
}

// la clase aceptada (bloqueada) y su docente; el alumno tiene que ser uno de sus aceptados
async function claseDelAlumno(db: Db, clase: string, alumno: string): Promise<string> {
    await bloquearAlumnos(db, [alumno]);
    const {rows} = await db.query<{docente: string}>(
        `SELECT ${clases.column('docente')} AS docente FROM ${clases.table} ` +
        `WHERE ${clases.column('id')} = $1 AND ${clases.column('estado')} = 'aceptada' FOR UPDATE`,
        [clase],
    );
    const docente = rows[0]?.docente;
    if (!docente) throw new ApiFailure(409, 'Solo se puede faltar a repeticiones de una clase aceptada.');
    const participa = await db.query(
        `SELECT 1 FROM ${participantes.table} WHERE ${participantes.column('clase')} = $1 ` +
        `AND ${participantes.column('alumno')} = $2 AND ${participantes.column('estado')} = 'aceptado'`,
        [clase, alumno],
    );
    if (!participa.rowCount) throw new ApiFailure(409, 'No participás de esa clase.');
    return docente;
}

async function aceptadosDe(db: Db, clase: string): Promise<string[]> {
    const {rows} = await db.query<{alumno: string}>(
        `SELECT ${participantes.column('alumno')} AS alumno FROM ${participantes.table} ` +
        `WHERE ${participantes.column('clase')} = $1 AND ${participantes.column('estado')} = 'aceptado'`,
        [clase],
    );
    return rows.map(row => row.alumno);
}

async function ausenciasDe(db: Db, clase: string): Promise<{alumno: string; fechaInicio: string; horaInicio: string; fecha: string}[]> {
    const {rows} = await db.query<{alumno: string; fechaInicio: string; horaInicio: string; fecha: string}>(
        `SELECT ${ausencias.column('alumno')} AS alumno, ${ausencias.column('fecha_inicio')}::text AS "fechaInicio", ` +
        `${ausencias.column('hora_inicio')}::text AS "horaInicio", ${ausencias.column('fecha')}::text AS fecha ` +
        `FROM ${ausencias.table} WHERE ${ausencias.column('clase')} = $1`,
        [clase],
    );
    return rows;
}

const claveFecha = (fechaInicio: string, horaInicio: string, fecha: string): string =>
    `${fechaInicio}\u0000${horaInicio.slice(0, 5)}\u0000${fecha}`;

/** El alumno falta a las repeticiones de la clase entre desde y hasta que no estén canceladas ni
    ya marcadas. Devuelve las fechas nuevas y las que quedaron canceladas porque nadie va. */
export async function crearAusencias(
    db: Db, clase: string, alumno: string, pedido: ReturnType<typeof leerAusencia>,
): Promise<{fechas: string[]; canceladas: string[]}> {
    const docente = await claseDelAlumno(db, clase, alumno);
    const {rows: reglas} = await db.query<ReglaClaseRow>(sqlReglasDeClases(`clase.${clases.column('id')} = $1`), [clase]);
    const previas = await ausenciasDe(db, clase);
    const yaFalta = new Set(previas.filter(previa => previa.alumno === alumno)
        .map(previa => claveFecha(previa.fechaInicio, previa.horaInicio, previa.fecha)));

    const nuevas: {regla: Regla; fecha: string}[] = [];
    for (const regla of reglas) {
        const canceladas = new Set(regla.cancelaciones);
        for (const fecha of ocurrenciasEntre(regla, pedido.desde, pedido.hasta)) {
            if (canceladas.has(fecha) || yaFalta.has(claveFecha(regla.fechaInicio, regla.horaInicio, fecha))) continue;
            nuevas.push({regla, fecha});
        }
    }
    if (!nuevas.length) {
        throw new ApiFailure(400, 'No hay repeticiones de la clase entre esas fechas a las que no estés faltando ya.');
    }

    for (const {regla, fecha} of nuevas) {
        // la fila la valida el SSOT: tipos y fechaEsOcurrencia; la fk a participantes, que participa
        const ausencia = await prepareEntityWrite(ausenciaEntity, {
            clase, fecha_inicio: regla.fechaInicio, hora_inicio: regla.horaInicio, alumno, fecha, motivo: pedido.motivo,
        }, 'create');
        await insertPreparedRow(db, ausenciaEntity, ausencia);
    }

    // si con esta ausencia nadie va a ir a una fecha, esa repetición se cancela
    const aceptados = await aceptadosDe(db, clase);
    const todas = await ausenciasDe(db, clase);
    const canceladas: string[] = [];
    for (const {regla, fecha} of nuevas) {
        const clave = claveFecha(regla.fechaInicio, regla.horaInicio, fecha);
        const faltan = new Set(todas.filter(ausencia => claveFecha(ausencia.fechaInicio, ausencia.horaInicio, ausencia.fecha) === clave)
            .map(ausencia => ausencia.alumno));
        if (aceptados.some(otro => !faltan.has(otro))) continue;
        const cancelacion = await prepareEntityWrite(cancelacionEntity, {
            clase, fecha_inicio: regla.fechaInicio, hora_inicio: regla.horaInicio, fecha,
            motivo: motivoSinAlumnos, cancelada_por: alumno,
        }, 'create');
        await insertPreparedRow(db, cancelacionEntity, cancelacion);
        await avisar(db, [docente], clase, alumno, 'sin_alumnos', {desde: fecha, hasta: fecha});
        if (ultimaOcurrencia(regla) === fecha) {
            await db.query(
                `UPDATE ${clases.table} SET ${clases.column('estado')} = 'cancelada', ` +
                `${clases.column('motivo_cancelacion')} = $1 WHERE ${clases.column('id')} = $2`,
                [motivoSinAlumnos, clase],
            );
        }
        canceladas.push(fecha);
    }

    const fechas = nuevas.map(nueva => nueva.fecha).sort();
    await avisar(db, [docente, ...aceptados.filter(otro => otro !== alumno)], clase, alumno, 'ausencia',
        {desde: fechas[0]!, hasta: fechas.at(-1)!});
    return {fechas, canceladas: canceladas.sort()};
}

/** El alumno vuelve a una fecha a la que iba a faltar: si la repetición no se canceló y ese
    horario no lo usa ya en otra clase o solicitud. */
export async function borrarAusencia(db: Db, clase: string, alumno: string, fecha: Temporal.PlainDate): Promise<void> {
    if (Temporal.PlainDate.compare(fecha, hoy()) < 0) throw new ApiFailure(400, 'No se puede cambiar una fecha pasada.');
    const docente = await claseDelAlumno(db, clase, alumno);
    const {rows: reglas} = await db.query<ReglaClaseRow>(sqlReglasDeClases(`clase.${clases.column('id')} = $1`), [clase]);
    const propias = (await ausenciasDe(db, clase)).filter(ausencia => ausencia.alumno === alumno && ausencia.fecha === fecha.toString());
    if (!propias.length) throw new ApiFailure(404, 'No estás faltando a esa fecha.');
    for (const propia of propias) {
        const regla = reglas.find(candidata => candidata.fechaInicio === propia.fechaInicio &&
            minutosDeHora(candidata.horaInicio) === minutosDeHora(propia.horaInicio));
        if (!regla) throw new Error('La ausencia no tiene su regla horaria.');
        if (regla.cancelaciones.includes(propia.fecha)) throw new ApiFailure(409, 'Esa repetición se canceló.');
        // esa sola fecha, como una regla de una repetición
        const ocurrencia = prepararRegla({...regla, fechaInicio: propia.fecha, intervalo: 1, repeticiones: 1, cancelaciones: []});
        if (await alumnoOcupadoEn(db, alumno, ocurrencia)) {
            throw new ApiFailure(409, 'Ese horario ya lo usás en otra clase o solicitud.');
        }
    }
    await db.query(
        `DELETE FROM ${ausencias.table} WHERE ${ausencias.column('clase')} = $1 ` +
        `AND ${ausencias.column('alumno')} = $2 AND ${ausencias.column('fecha')} = $3`,
        [clase, alumno, fecha.toString()],
    );
    await avisar(db, [docente], clase, alumno, 'asistencia', {desde: fecha.toString(), hasta: fecha.toString()});
}
