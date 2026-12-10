/* Cómo deja un alumno una solicitud de clase, y qué pasa con sus otras solicitudes cuando se acepta
   una. Las reglas están descritas en el SSOT (system.ts, participante y aviso); acá se aplican las
   que son entre filas.

   Orden de los bloqueos, para que dos operaciones no se esperen en círculo: primero las filas de
   los alumnos (alumnos FOR UPDATE, en orden de id), después las clases (FOR UPDATE, en orden de
   id). Toda operación que cambia los participantes de una clase tiene bloqueada esa clase, así que
   lo que lee de sus participantes no cambia hasta que termina. */

import type {Pool} from 'pg';
import {completeEntity} from 'system-definition';
import {ApiFailure} from './api-errors.js';
import {entitySql} from './entity-sql.js';
import {insertPreparedRow, prepareEntityWrite} from './entity-write.js';
import type {CausaCierre, EstadoParticipante, MotivoAvisoClase} from './browser-contract.js';
import {myContext, myEntities} from './system.js';

type Db = Pick<Pool, 'query'>;
type EstadoActivo = 'aceptado' | 'pendiente';

const alumnos = entitySql('alumnos');
const clases = entitySql('clases');
const participantes = entitySql('participantes');
const avisoEntity = completeEntity(myContext, myEntities.avisos);

// los estados de participante con que alguien sigue en la clase
export const estadosActivos: readonly EstadoActivo[] = ['aceptado', 'pendiente'];

/** Bloquea las filas de esos alumnos, en orden de id. Falla si alguno no existe. */
export async function bloquearAlumnos(db: Db, ids: readonly string[]): Promise<void> {
    const unicos = [...new Set(ids)].sort();
    if (!unicos.length) return;
    const {rows} = await db.query<{id: string}>(
        `SELECT alumno.${alumnos.column('id')} AS id FROM ${alumnos.table} AS alumno ` +
        `WHERE alumno.${alumnos.column('id')} = ANY($1::text[]) ` +
        `ORDER BY alumno.${alumnos.column('id')} FOR UPDATE OF alumno`,
        [unicos],
    );
    if (rows.length !== unicos.length) {
        throw new ApiFailure(409, 'No se pudo confirmar la disponibilidad de los participantes.');
    }
}

/** Los participantes que siguen en la clase (aceptados y pendientes). */
export async function participantesActivos(db: Db, clase: string): Promise<{alumno: string; estado: EstadoActivo}[]> {
    const {rows} = await db.query<{alumno: string; estado: EstadoActivo}>(
        `SELECT ${participantes.column('alumno')} AS alumno, ${participantes.column('estado')} AS estado ` +
        `FROM ${participantes.table} WHERE ${participantes.column('clase')} = $1 ` +
        `AND ${participantes.column('estado')} = ANY($2::text[]) ORDER BY ${participantes.column('alumno')}`,
        [clase, estadosActivos],
    );
    return rows;
}

/* Una solicitud que se quedó sin participantes activos se cierra: retirada si se fueron solos,
   rechazada si salieron porque se aceptó otra clase suya. El motivo lo ve el docente. */
const motivosDeCierre = {
    retirada: {motivo: 'Todos los alumnos se bajaron de la solicitud.', causa: 'bajas'},
    rechazada: {motivo: 'Sus alumnos ya tienen otra clase aceptada en ese horario.', causa: 'choque'},
} as const satisfies Record<string, {motivo: string; causa: CausaCierre}>;
export type CierreSinAlumnos = keyof typeof motivosDeCierre;

/** Si la solicitud (bloqueada por quien llama) ya no tiene participantes activos, la cierra. */
export async function cerrarSiQuedaVacia(db: Db, clase: string, cierre: CierreSinAlumnos): Promise<boolean> {
    if ((await participantesActivos(db, clase)).length) return false;
    await db.query(
        `UPDATE ${clases.table} SET ${clases.column('estado')} = $1, ${clases.column('motivo_cancelacion')} = $2, ` +
        `${clases.column('causa_cierre')} = $4 ` +
        `WHERE ${clases.column('id')} = $3 AND ${clases.column('estado')} = 'pendiente'`,
        [cierre, motivosDeCierre[cierre].motivo, clase, motivosDeCierre[cierre].causa],
    );
    return true;
}

/** Un aviso para cada destinatario (sin repetir). Las fechas van solo en los de ausencia y de
    repetición sin alumnos (fechasSegunMotivo). */
export async function avisar(
    db: Db, destinatarios: readonly string[], clase: string, alumno: string, motivo: MotivoAvisoClase,
    fechas: {desde: string; hasta: string} | null = null,
): Promise<void> {
    for (const usuario of new Set(destinatarios)) {
        // la fila la valida el SSOT: tipos, motivo y fechasSegunMotivo
        const aviso = await prepareEntityWrite(avisoEntity, {
            usuario, clase, alumno, motivo, desde: fechas?.desde ?? null, hasta: fechas?.hasta ?? null,
        }, 'create');
        await insertPreparedRow(db, avisoEntity, aviso);
    }
}

/** Saca al alumno de la solicitud `clase`, que quien llama ya bloqueó (junto con el alumno).
    Si estaba aceptado queda de baja; si era un invitado sin responder, rechazado. Avisa a los que
    siguen en la clase, al docente y, si salió por un choque, al alumno mismo. Si la solicitud se
    queda sin nadie, la cierra con `cierre`. */
export async function sacarDeSolicitud(
    db: Db, clase: string, docente: string, alumno: string, motivo: MotivoAvisoClase, cierre: CierreSinAlumnos,
): Promise<void> {
    const activos = await participantesActivos(db, clase);
    const propio = activos.find(participante => participante.alumno === alumno);
    if (!propio) throw new ApiFailure(409, 'Ese alumno ya no participa de la clase.');
    await db.query(
        `UPDATE ${participantes.table} SET ${participantes.column('estado')} = $1 ` +
        `WHERE ${participantes.column('clase')} = $2 AND ${participantes.column('alumno')} = $3`,
        [(propio.estado === 'aceptado' ? 'baja' : 'rechazado') satisfies EstadoParticipante, clase, alumno],
    );
    await cerrarSiQuedaVacia(db, clase, cierre);
    const siguen = activos.filter(participante => participante.alumno !== alumno).map(participante => participante.alumno);
    await avisar(db, [...siguen, docente, ...(motivo === 'choque' ? [alumno] : [])], clase, alumno, motivo);
}

