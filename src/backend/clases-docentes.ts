import express, {type Express} from 'express';
import {Temporal} from '@js-temporal/polyfill';
import type {Pool} from 'pg';
import {completeEntity} from 'system-definition';
import {principal, type Authentication} from './auth.js';
import {ApiFailure, apiErrorHandler, readObject} from './api-errors.js';
import {entitySql} from './entity-sql.js';
import {sqlCuentaActiva} from './cuenta-activa.js';
import {insertPreparedRow, prepareEntityWrite} from './entity-write.js';
import type {CausaCierre, DocenteClase, DocenteClaseAusencia, DocenteClaseHorario, DocenteClaseParticipante, DocenteClasesResponse} from './browser-contract.js';
import type {EntityName} from './api-contract.js';
import {hoy, prepararRegla, reglasChocan, sqlFechasLibresDelAlumno, sqlReglasDeClases, type ReglaClaseRow} from './busqueda-docentes.js';
import {avisar, bloquearAlumnos, estadosActivos, participantesActivos, sacarDeSolicitud} from './participaciones.js';
import {ocurrenciaValida as calcularOcurrenciaValida, quedanFechasDesde} from './ocurrencias.js';
import {myContext, myEntities} from './system.js';

const clases = entitySql('clases');
const alumnos = entitySql('alumnos');
const docentes = entitySql('docentes');
const usuarios = entitySql('usuarios');
const participantes = entitySql('participantes');
const reglas = entitySql('reglas_horarias');
const cancelaciones = entitySql('cancelaciones');
const ausencias = entitySql('ausencias');
const cancelacionEntity = completeEntity(myContext, myEntities.cancelaciones);
const claseEntity = completeEntity(myContext, myEntities.clases);

type ClaseRow = Pick<DocenteClase, 'id' | 'estado' | 'materia' | 'presencial' | 'ubicacion' | 'motivoCancelacion' | 'causaCierre'>;
type ParticipanteRow = DocenteClaseParticipante & {clase: string};
type ReglaRow = Omit<DocenteClaseHorario, 'cancelaciones' | 'ausencias'> & {clase: string};
type CancelacionRow = {clase: string; fechaInicio: string; horaInicio: string; fecha: string; motivo: string};
type AusenciaRow = DocenteClaseAusencia & {clase: string; fechaInicio: string; horaInicio: string};

function leerId(value: unknown, campo: string): string {
    if (typeof value !== 'string' || !value || value.trim() !== value || value.length > 100) {
        throw new ApiFailure(400, `El campo ${campo} es inválido.`);
    }
    return value;
}

function leerFecha(value: unknown, campo: string): string {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
        Number.isNaN(Date.parse(`${value}T00:00:00Z`)) ||
        new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value) {
        throw new ApiFailure(400, `El campo ${campo} debe ser una fecha válida.`);
    }
    return value;
}

function leerHora(value: unknown): string {
    if (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(value)) {
        throw new ApiFailure(400, 'El horario seleccionado es inválido.');
    }
    return value;
}

function leerMotivo(value: unknown, nullable = false): string | null {
    if (nullable && (value === null || (typeof value === 'string' && !value.trim()))) return null;
    if (typeof value !== 'string' || !value.trim() || value.trim().length > 200) {
        throw new ApiFailure(400, 'El motivo debe tener entre 1 y 200 caracteres.');
    }
    return value.trim();
}

function ocurrenciaValida(fechaInicio: string, fecha: string, intervalo: number, repeticiones: number | null): boolean {
    return calcularOcurrenciaValida(
        {fechaInicio, intervalo, repeticiones},
        Temporal.PlainDate.from(fecha),
    );
}

function claveRegla(clase: string, fechaInicio: string, horaInicio: string): string {
    return `${clase}\u0000${fechaInicio}\u0000${horaInicio.slice(0, 8)}`;
}

/* El grupo está armado cuando ningún participante sigue pendiente: todos los amigos invitados ya
   aceptaron o rechazaron. Recién entonces el docente ve la solicitud y la decide, para la clase
   entera y con los que aceptaron. */
const grupoArmado = `NOT EXISTS (SELECT 1 FROM ${participantes.table} AS invitado ` +
    `WHERE invitado.${participantes.column('clase')} = ${clases.table}.${clases.column('id')} ` +
    `AND invitado.${participantes.column('estado')} = 'pendiente')`;

async function listarClases(
    pool: Pick<Pool, 'query'>, docente: string, estado: 'aceptada' | 'pendiente' | 'cerrada' | 'cancelada',
): Promise<DocenteClase[]> {
    const {rows: filasClases} = await pool.query<ClaseRow>(
        `SELECT ${clases.column('id')} AS id, ${clases.column('estado')} AS estado, ` +
        `${clases.column('materia')} AS materia, ` +
        `${clases.column('presencial')} AS presencial, ${clases.column('ubicacion')} AS ubicacion, ` +
        `${clases.column('motivo_cancelacion')} AS "motivoCancelacion", ${clases.column('causa_cierre')} AS "causaCierre" ` +
        `FROM ${clases.table} ` +
        `WHERE ${clases.column('docente')} = $1 AND ${clases.column('estado')} = $2 ` +
        // las solicitudes se muestran recién con el grupo armado
        (estado === 'pendiente' ? `AND ${grupoArmado} ` : '') +
        `ORDER BY ${clases.column('materia')}, ${clases.column('id')}`,
        [docente, estado],
    );
    if (!filasClases.length) return [];

    const ids = filasClases.map(clase => clase.id);
    const [filasParticipantes, filasReglas, filasCancelaciones, filasAusencias] = await Promise.all([
        pool.query<ParticipanteRow>(
            `SELECT participante.${participantes.column('clase')} AS clase, ` +
            `participante.${participantes.column('alumno')} AS alumno, usuario.${usuarios.column('nombre')} AS nombre, ` +
            `usuario.${usuarios.column('apellido')} AS apellido, participante.${participantes.column('estado')} AS estado ` +
            `FROM ${participantes.table} AS participante ` +
            `JOIN ${alumnos.table} AS alumno ON ${participantes.joinFk('alumno', 'participante', 'alumno')} ` +
            `JOIN ${usuarios.table} AS usuario ON ${alumnos.joinFk('usuario', 'alumno', 'usuario')} ` +
            `WHERE participante.${participantes.column('clase')} = ANY($1::text[]) ` +
            `AND participante.${participantes.column('estado')} IN ('aceptado', 'pendiente') ` +
            `AND ${sqlCuentaActiva('usuario')} ` +
            `ORDER BY usuario.${usuarios.column('apellido')}, usuario.${usuarios.column('nombre')}`,
            [ids],
        ),
        pool.query<ReglaRow>(
            `SELECT ${reglas.column('clase')} AS clase, ${reglas.column('fecha_inicio')}::text AS "fechaInicio", ` +
            `${reglas.column('hora_inicio')}::text AS "horaInicio", ${reglas.column('hora_fin')}::text AS "horaFin", ` +
            `${reglas.column('intervalo')} AS intervalo, ${reglas.column('repeticiones')} AS repeticiones ` +
            `FROM ${reglas.table} WHERE ${reglas.column('clase')} = ANY($1::text[]) ` +
            `ORDER BY ${reglas.column('fecha_inicio')}, ${reglas.column('hora_inicio')}`,
            [ids],
        ),
        pool.query<CancelacionRow>(
            `SELECT ${cancelaciones.column('clase')} AS clase, ` +
            `${cancelaciones.column('fecha_inicio')}::text AS "fechaInicio", ` +
            `${cancelaciones.column('hora_inicio')}::text AS "horaInicio", ` +
            `${cancelaciones.column('fecha')}::text AS fecha, ${cancelaciones.column('motivo')} AS motivo ` +
            `FROM ${cancelaciones.table} WHERE ${cancelaciones.column('clase')} = ANY($1::text[]) ` +
            `ORDER BY ${cancelaciones.column('fecha')}`,
            [ids],
        ),
        // las ausencias de hoy en adelante: las pasadas ya no le sirven al docente
        pool.query<AusenciaRow>(
            `SELECT ausencia.${ausencias.column('clase')} AS clase, ` +
            `ausencia.${ausencias.column('fecha_inicio')}::text AS "fechaInicio", ` +
            `ausencia.${ausencias.column('hora_inicio')}::text AS "horaInicio", ` +
            `ausencia.${ausencias.column('fecha')}::text AS fecha, ausencia.${ausencias.column('alumno')} AS alumno, ` +
            `usuario.${usuarios.column('nombre')} AS nombre, usuario.${usuarios.column('apellido')} AS apellido, ` +
            `ausencia.${ausencias.column('motivo')} AS motivo ` +
            `FROM ${ausencias.table} AS ausencia ` +
            `JOIN ${participantes.table} AS participante ON ${ausencias.joinFk('participante', 'ausencia', 'participante')} ` +
            `JOIN ${alumnos.table} AS alumno ON ${participantes.joinFk('alumno', 'participante', 'alumno')} ` +
            `JOIN ${usuarios.table} AS usuario ON ${alumnos.joinFk('usuario', 'alumno', 'usuario')} ` +
            `WHERE ausencia.${ausencias.column('clase')} = ANY($1::text[]) AND ausencia.${ausencias.column('fecha')} >= $2 ` +
            `AND participante.${participantes.column('estado')} = 'aceptado' ` +
            `AND ${sqlCuentaActiva('usuario')} ` +
            `ORDER BY ausencia.${ausencias.column('fecha')}, usuario.${usuarios.column('apellido')}, usuario.${usuarios.column('nombre')}`,
            [ids, hoy().toString()],
        ),
    ]);
    const participantesPorClase = new Map<string, DocenteClaseParticipante[]>();
    for (const {clase, ...participante} of filasParticipantes.rows) {
        const lista = participantesPorClase.get(clase) ?? [];
        lista.push(participante);
        participantesPorClase.set(clase, lista);
    }
    const cancelacionesPorRegla = new Map<string, {fecha: string; motivo: string}[]>();
    for (const {clase, fechaInicio, horaInicio, fecha, motivo} of filasCancelaciones.rows) {
        const key = claveRegla(clase, fechaInicio, horaInicio);
        const lista = cancelacionesPorRegla.get(key) ?? [];
        lista.push({fecha, motivo});
        cancelacionesPorRegla.set(key, lista);
    }
    const ausenciasPorRegla = new Map<string, DocenteClaseAusencia[]>();
    for (const {clase, fechaInicio, horaInicio, ...ausencia} of filasAusencias.rows) {
        const key = claveRegla(clase, fechaInicio, horaInicio);
        ausenciasPorRegla.set(key, [...ausenciasPorRegla.get(key) ?? [], ausencia]);
    }
    const horariosPorClase = new Map<string, DocenteClaseHorario[]>();
    for (const {clase, ...regla} of filasReglas.rows) {
        const lista = horariosPorClase.get(clase) ?? [];
        lista.push({
            ...regla,
            cancelaciones: cancelacionesPorRegla.get(claveRegla(clase, regla.fechaInicio, regla.horaInicio)) ?? [],
            ausencias: ausenciasPorRegla.get(claveRegla(clase, regla.fechaInicio, regla.horaInicio)) ?? [],
        });
        horariosPorClase.set(clase, lista);
    }
    return filasClases.map(clase => ({
        ...clase,
        participantes: participantesPorClase.get(clase.id) ?? [],
        horarios: horariosPorClase.get(clase.id) ?? [],
    }));
}

type ParticipacionConRegla = Omit<ReglaClaseRow, 'docente' | 'estado'> & {
    clase: string;
    docente: string;
    alumno: string;
    estadoClase: 'pendiente' | 'aceptada';
};

/** La clase `clase` se está aceptando, con estos alumnos (los aceptados, ya bloqueados por quien
    llama). La primera que se acepta gana: de cada otra solicitud suya que se superpone sale ese
    alumno solo, y la que se queda sin nadie pasa a rechazada. Si alguno ya tiene otra clase
    aceptada en ese horario, no se puede aceptar. */
async function resolverChoques(db: Pick<Pool, 'query'>, clase: string, alumnosDeClase: readonly string[]): Promise<void> {
    if (!alumnosDeClase.length) return;
    const {rows: filasPropias} = await db.query<ReglaClaseRow>(
        sqlReglasDeClases(`clase.${clases.column('id')} = $1`), [clase],
    );
    const propias = filasPropias.map(prepararRegla);
    const {rows: otras} = await db.query<ParticipacionConRegla>(
        `SELECT clase.${clases.column('id')} AS clase, clase.${clases.column('docente')} AS docente, ` +
        `clase.${clases.column('estado')} AS "estadoClase", participante.${participantes.column('alumno')} AS alumno, ` +
        `regla.${reglas.column('fecha_inicio')}::text AS "fechaInicio", ` +
        `regla.${reglas.column('hora_inicio')} AS "horaInicio", ` +
        `regla.${reglas.column('hora_fin')} AS "horaFin", ` +
        `regla.${reglas.column('intervalo')} AS intervalo, ` +
        `regla.${reglas.column('repeticiones')} AS repeticiones, ` +
        // las fechas a las que el alumno falta en la otra clase quedan libres para esta
        `${sqlFechasLibresDelAlumno} AS cancelaciones ` +
        `FROM ${participantes.table} AS participante ` +
        `JOIN ${clases.table} AS clase ON ${participantes.joinFk('clase', 'participante', 'clase')} ` +
        `JOIN ${reglas.table} AS regla ON ${reglas.joinFk('clase', 'regla', 'clase')} ` +
        `WHERE participante.${participantes.column('alumno')} = ANY($1::text[]) ` +
        `AND participante.${participantes.column('estado')} = ANY($2::text[]) ` +
        `AND clase.${clases.column('estado')} IN ('pendiente', 'aceptada') ` +
        `AND clase.${clases.column('id')} <> $3`,
        [alumnosDeClase, estadosActivos, clase],
    );
    // de qué solicitud sale cada alumno, sin repetir el par aunque se pisen varias reglas
    const salidas = new Map<string, {clase: string; docente: string; alumno: string}>();
    for (const otra of otras) {
        const regla = prepararRegla(otra);
        if (!propias.some(propia => reglasChocan(propia, regla))) continue;
        if (otra.estadoClase === 'aceptada') {
            throw new ApiFailure(409, 'Un alumno de la solicitud ya tiene otra clase aceptada en ese horario.');
        }
        salidas.set(`${otra.clase}\u0000${otra.alumno}`, {clase: otra.clase, docente: otra.docente, alumno: otra.alumno});
    }
    if (!salidas.size) return;

    // las solicitudes afectadas, bloqueadas en orden de id; alguna pudo cerrarse mientras tanto
    const afectadas = [...new Set([...salidas.values()].map(salida => salida.clase))].sort();
    const {rows: bloqueadas} = await db.query<{id: string}>(
        `SELECT ${clases.column('id')} AS id FROM ${clases.table} WHERE ${clases.column('id')} = ANY($1::text[]) ` +
        `AND ${clases.column('estado')} = 'pendiente' ORDER BY ${clases.column('id')} FOR UPDATE`,
        [afectadas],
    );
    const siguenPendientes = new Set(bloqueadas.map(fila => fila.id));
    const ordenadas = [...salidas.values()].sort((a, b) =>
        a.clase < b.clase ? -1 : a.clase > b.clase ? 1 : a.alumno < b.alumno ? -1 : a.alumno > b.alumno ? 1 : 0);
    for (const salida of ordenadas) {
        if (!siguenPendientes.has(salida.clase)) continue;
        await sacarDeSolicitud(db, salida.clase, salida.docente, salida.alumno, 'choque', 'rechazada');
    }
}

/** Después de cancelar una fecha (la del docente o una sin alumnos): si a la clase, que quien llama
    ya bloqueó, no le queda ninguna fecha sin cancelar desde hoy en ninguno de sus horarios, se
    cancela entera con ese motivo. Devuelve si la canceló. */
export async function cancelarSiNoQuedanFechas(
    db: Pick<Pool, 'query'>, clase: string, motivo: string, causa: CausaCierre,
): Promise<boolean> {
    const {rows} = await db.query<ReglaClaseRow>(sqlReglasDeClases(`clase.${clases.column('id')} = $1`), [clase]);
    if (quedanFechasDesde(rows, hoy())) return false;
    const {rowCount} = await db.query(
        `UPDATE ${clases.table} SET ${clases.column('estado')} = 'cancelada', ${clases.column('motivo_cancelacion')} = $1, ` +
        `${clases.column('causa_cierre')} = $3 ` +
        `WHERE ${clases.column('id')} = $2 AND ${clases.column('estado')} = 'aceptada'`,
        [motivo, clase, causa],
    );
    return rowCount === 1;
}

/** Las clases aceptadas que cumplen `filtro` (sobre el alias clase) y ya no tienen fechas por
    delante pasan a cerrada, en un solo UPDATE. Se llama al listar, para el alumno y para el docente,
    así lo que ve uno no depende de que el otro haya entrado. Devuelve si cerró alguna. */
export async function cerrarClasesTerminadas(
    db: Pick<Pool, 'query'>, filtro: string, params: readonly unknown[],
): Promise<boolean> {
    const {rows} = await db.query<ReglaClaseRow>(
        sqlReglasDeClases(`clase.${clases.column('estado')} = 'aceptada' AND ${filtro}`), [...params]);
    const reglasPorClase = new Map<string, ReglaClaseRow[]>();
    for (const row of rows) reglasPorClase.set(row.clase, [...reglasPorClase.get(row.clase) ?? [], row]);
    const fechaHoy = hoy();
    const terminadas = [...reglasPorClase].filter(([, reglasClase]) => !quedanFechasDesde(reglasClase, fechaHoy))
        .map(([clase]) => clase);
    if (!terminadas.length) return false;
    const {rowCount} = await db.query(
        `UPDATE ${clases.table} SET ${clases.column('estado')} = 'cerrada' ` +
        `WHERE ${clases.column('id')} = ANY($1::text[]) AND ${clases.column('estado')} = 'aceptada'`,
        [terminadas],
    );
    return (rowCount ?? 0) > 0;
}

export function registerDocenteClassesApi(
    app: Express, pool: Pick<Pool, 'query' | 'connect'>, auth: Authentication,
    publish: (name: EntityName) => void = () => {},
): void {
    const router = express.Router();
    router.use(auth.requireUser, auth.requireRol('docente'));
    router.use(express.json({limit: '8kb'}));

    const cerrarTerminadasDelDocente = async (docente: string): Promise<void> => {
        if (await cerrarClasesTerminadas(pool, `clase.${clases.column('docente')} = $1`, [docente])) publish('clases');
    };

    router.get('/', async (_req, res) => {
        await cerrarTerminadasDelDocente(principal(res).id);
        res.json({clases: await listarClases(pool, principal(res).id, 'aceptada')} satisfies DocenteClasesResponse);
    });

    router.get('/solicitudes', async (_req, res) => {
        res.json({clases: await listarClases(pool, principal(res).id, 'pendiente')} satisfies DocenteClasesResponse);
    });

    router.get('/finalizadas', async (_req, res) => {
        const docente = principal(res).id;
        await cerrarTerminadasDelDocente(docente);
        const [cerradas, canceladas] = await Promise.all([
            listarClases(pool, docente, 'cerrada'),
            listarClases(pool, docente, 'cancelada'),
        ]);
        res.json({clases: [...cerradas, ...canceladas]} satisfies DocenteClasesResponse);
    });

    router.put('/solicitudes/:clase', async (req, res) => {
        const clase = leerId(req.params['clase'], 'clase');
        // ubicacion: la URL de una clase virtual, que el docente indica al aceptarla
        const body = readObject(req.body, ['decision'], ['motivo', 'ubicacion']);
        if (body['decision'] !== 'aceptar' && body['decision'] !== 'rechazar') {
            throw new ApiFailure(400, 'La decisión de la solicitud es inválida.');
        }
        const motivo = body['motivo'] === undefined ? null : leerMotivo(body['motivo'], true);
        if (body['decision'] === 'aceptar' && motivo !== null) {
            throw new ApiFailure(400, 'No se puede indicar un motivo al aceptar una solicitud.');
        }
        if (body['decision'] === 'rechazar' && body['ubicacion'] !== undefined) {
            throw new ApiFailure(400, 'La ubicación se indica solo al aceptar una solicitud.');
        }
        const decision = body['decision'] === 'aceptar' ? 'aceptada' : 'rechazada';
        const docente = principal(res).id;
        const noDisponible = 'La solicitud ya no está pendiente, todavía espera la respuesta de los invitados o no pertenece a tu perfil.';
        const client = await pool.connect();
        let transactionStarted = false;
        try {
            await client.query('BEGIN');
            transactionStarted = true;
            if (decision === 'aceptada') {
                /* Primero los alumnos y después la clase, el orden de participaciones.ts. Los alumnos
                   de la clase son sus aceptados: con el grupo armado no queda ningún pendiente. Se leen
                   antes de bloquear la clase y se confirman después: si cambiaron, se vuelve a intentar. */
                const leerAceptados = async (): Promise<string[]> =>
                    (await participantesActivos(client, clase)).flatMap(({alumno, estado}) => estado === 'aceptado' ? [alumno] : []);
                const candidatos = await leerAceptados();
                await bloquearAlumnos(client, candidatos);
                /* La clase aceptada la valida el SSOT, como cualquier escritura: ya necesita su
                   ubicación (ubicacionSegunModalidad). Se parte de la fila guardada, con la URL nueva
                   si vino, o con la dirección del docente si la presencial es en su lugar. */
                const campos = (['docente', 'materia', 'presencial', 'ubicacion', 'estado', 'motivo_cancelacion'] as const)
                    .map(campo => clases.column(campo)).join(', ');
                const {rows} = await client.query<Record<string, unknown>>(
                    `SELECT ${campos} FROM ${clases.table} ` +
                    `WHERE ${clases.column('id')} = $1 AND ${clases.column('docente')} = $2 ` +
                    `AND ${clases.column('estado')} = 'pendiente' AND ${grupoArmado} FOR UPDATE`,
                    [clase, docente],
                );
                const guardada = rows[0];
                if (!guardada) throw new ApiFailure(409, noDisponible);
                const aceptados = await leerAceptados();
                if (aceptados.some(alumno => !candidatos.includes(alumno))) {
                    throw new ApiFailure(409, 'La solicitud cambió mientras la aceptabas. Volvé a intentar.');
                }
                let ubicacion = body['ubicacion'];
                if (ubicacion === undefined && guardada['presencial'] === true && guardada['ubicacion'] === null) {
                    // en su lugar: su dirección de hoy queda como la acordada
                    const {rows: [suya]} = await client.query<{direccion: string | null}>(
                        `SELECT ${docentes.column('direccion')} AS direccion FROM ${docentes.table} ` +
                        `WHERE ${docentes.column('id')} = $1`,
                        [docente],
                    );
                    ubicacion = suya?.direccion?.trim() || undefined;
                    if (ubicacion === undefined) {
                        throw new ApiFailure(409, 'La clase es en tu lugar: cargá tu dirección en Configuración, Datos personales, para aceptarla.');
                    }
                }
                const aceptada = await prepareEntityWrite(claseEntity, {
                    ...guardada,
                    estado: decision,
                    motivo_cancelacion: null,
                    causa_cierre: null,
                    ...(ubicacion === undefined ? {} : {ubicacion}),
                }, 'update');
                await client.query(
                    `UPDATE ${clases.table} SET ${clases.column('estado')} = $1, ${clases.column('ubicacion')} = $2, ` +
                    `${clases.column('motivo_cancelacion')} = NULL, ${clases.column('causa_cierre')} = NULL ` +
                    `WHERE ${clases.column('id')} = $3`,
                    [aceptada['estado'], aceptada['ubicacion'], clase],
                );
                // la primera que se acepta gana: sus alumnos salen de sus otras solicitudes en ese horario
                await resolverChoques(client, clase, aceptados);
                for (const alumno of aceptados) {
                    await avisar(client, [alumno], clase, alumno, 'aceptacion');
                }
            } else {
                const result = await client.query(
                    `UPDATE ${clases.table} SET ${clases.column('estado')} = $1, ` +
                    `${clases.column('motivo_cancelacion')} = $2, ${clases.column('causa_cierre')} = 'docente' ` +
                    `WHERE ${clases.column('id')} = $3 AND ${clases.column('docente')} = $4 ` +
                    `AND ${clases.column('estado')} = 'pendiente' AND ${grupoArmado}`,
                    [decision, motivo, clase, docente],
                );
                if (result.rowCount !== 1) throw new ApiFailure(409, noDisponible);
            }
            await client.query('COMMIT');
            transactionStarted = false;
        } catch (error) {
            if (transactionStarted) await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
        publish('clases');
        if (decision === 'aceptada') {
            publish('participantes');
            publish('avisos');
        }
        res.sendStatus(204);
    });

    router.post('/:clase/cancelaciones', async (req, res) => {
        const clase = leerId(req.params['clase'], 'clase');
        const body = readObject(req.body, ['fecha_inicio', 'hora_inicio', 'fecha', 'motivo']);
        const fechaInicio = leerFecha(body['fecha_inicio'], 'fecha_inicio');
        const horaInicio = leerHora(body['hora_inicio']);
        const fecha = leerFecha(body['fecha'], 'fecha');
        // la misma regla que el calendario del docente: solo fechas que todavía no llegaron
        if (Temporal.PlainDate.compare(Temporal.PlainDate.from(fecha), hoy()) <= 0) {
            throw new ApiFailure(400, 'Solo se pueden cancelar fechas a partir de mañana.');
        }
        const motivo = leerMotivo(body['motivo'])!;
        const docente = principal(res).id;
        let claseCancelada = false;
        const client = await pool.connect();
        let transactionStarted = false;
        try {
            await client.query('BEGIN');
            transactionStarted = true;
            const regla = await client.query<{
                fechaInicio: string; horaInicio: string; intervalo: number; repeticiones: number | null;
            }>(
                `SELECT regla.${reglas.column('fecha_inicio')}::text AS "fechaInicio", ` +
                `regla.${reglas.column('hora_inicio')}::text AS "horaInicio", ` +
                `regla.${reglas.column('intervalo')} AS intervalo, regla.${reglas.column('repeticiones')} AS repeticiones ` +
                `FROM ${clases.table} AS clase JOIN ${reglas.table} AS regla ` +
                `ON ${reglas.joinFk('clase', 'regla', 'clase')} ` +
                `WHERE clase.${clases.column('id')} = $1 AND clase.${clases.column('docente')} = $2 ` +
                `AND clase.${clases.column('estado')} = 'aceptada' ` +
                `AND regla.${reglas.column('fecha_inicio')} = $3 AND regla.${reglas.column('hora_inicio')} = $4 ` +
                `FOR UPDATE OF clase, regla`,
                [clase, docente, fechaInicio, horaInicio],
            );
            const ocurrencia = regla.rows[0];
            if (!ocurrencia) throw new ApiFailure(404, 'No se encontró ese horario para una clase aceptada.');
            if (!ocurrenciaValida(ocurrencia.fechaInicio, fecha, ocurrencia.intervalo, ocurrencia.repeticiones)) {
                throw new ApiFailure(400, 'La fecha no corresponde a una repetición de ese horario.');
            }
            const cancelacion = await prepareEntityWrite(cancelacionEntity, {
                clase,
                fecha_inicio: ocurrencia.fechaInicio,
                hora_inicio: ocurrencia.horaInicio,
                fecha,
                motivo,
                cancelada_por: docente,
            }, 'create');
            await insertPreparedRow(client, cancelacionEntity, cancelacion);
            claseCancelada = await cancelarSiNoQuedanFechas(client, clase, motivo, 'docente');
            const aceptados = (await participantesActivos(client, clase)).filter(participante => participante.estado === 'aceptado');
            for (const participante of aceptados) {
                await avisar(client, [participante.alumno], clase, participante.alumno, 'cancelacion_puntual',
                    {desde: fecha, hasta: fecha});
            }
            await client.query('COMMIT');
            transactionStarted = false;
        } catch (error) {
            if (transactionStarted) await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
        publish('cancelaciones');
        publish('avisos');
        if (claseCancelada) publish('clases');
        res.sendStatus(204);
    });

    router.put('/:clase/cancelar', async (req, res) => {
        const clase = leerId(req.params['clase'], 'clase');
        const body = readObject(req.body, ['motivo']);
        const motivo = leerMotivo(body['motivo'], true);
        const docente = principal(res).id;
        const client = await pool.connect();
        let transactionStarted = false;
        try {
            await client.query('BEGIN');
            transactionStarted = true;
            const {rows} = await client.query<{id: string}>(
                `SELECT ${clases.column('id')} AS id FROM ${clases.table} ` +
                `WHERE ${clases.column('id')} = $1 AND ${clases.column('docente')} = $2 ` +
                `AND ${clases.column('estado')} = 'aceptada' FOR UPDATE`,
                [clase, docente],
            );
            if (!rows.length) throw new ApiFailure(409, 'La clase ya no está aceptada o no pertenece a tu perfil.');
            const aceptados = (await participantesActivos(client, clase)).filter(participante => participante.estado === 'aceptado');
            await client.query(
                `UPDATE ${clases.table} SET ${clases.column('estado')} = 'cancelada', ` +
                `${clases.column('motivo_cancelacion')} = $1, ${clases.column('causa_cierre')} = 'docente' ` +
                `WHERE ${clases.column('id')} = $2`,
                [motivo, clase],
            );
            for (const participante of aceptados) {
                await avisar(client, [participante.alumno], clase, participante.alumno, 'cancelacion');
            }
            await client.query('COMMIT');
            transactionStarted = false;
        } catch (error) {
            if (transactionStarted) await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
        publish('clases');
        publish('avisos');
        res.sendStatus(204);
    });

    router.use(apiErrorHandler);
    app.use('/api/docentes/clases', router);
}
