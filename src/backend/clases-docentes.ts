import express, {type Express} from 'express';
import type {Pool} from 'pg';
import {completeEntity} from 'system-definition';
import {principal, type Authentication} from './auth.js';
import {ApiFailure, apiErrorHandler, readObject} from './api-errors.js';
import {entitySql} from './entity-sql.js';
import {insertPreparedRow, prepareEntityWrite} from './entity-write.js';
import type {DocenteClase, DocenteClaseHorario, DocenteClaseParticipante, DocenteClasesResponse} from './browser-contract.js';
import type {EntityName} from './api-contract.js';
import {myContext, myEntities} from './system.js';

const clases = entitySql('clases');
const alumnos = entitySql('alumnos');
const usuarios = entitySql('usuarios');
const participantes = entitySql('participantes');
const reglas = entitySql('reglas_horarias');
const cancelaciones = entitySql('cancelaciones');
const cancelacionEntity = completeEntity(myContext, myEntities.cancelaciones);
const claseEntity = completeEntity(myContext, myEntities.clases);

type ClaseRow = Pick<DocenteClase, 'id' | 'materia' | 'presencial' | 'ubicacion' | 'motivoCancelacion'>;
type ParticipanteRow = DocenteClaseParticipante & {clase: string};
type ReglaRow = Omit<DocenteClaseHorario, 'cancelaciones'> & {clase: string};
type CancelacionRow = {clase: string; fechaInicio: string; horaInicio: string; fecha: string; motivo: string};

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
    const dias = (Date.parse(`${fecha}T00:00:00Z`) - Date.parse(`${fechaInicio}T00:00:00Z`)) / 86_400_000;
    if (dias < 0 || dias % 7 !== 0) return false;
    const semana = dias / 7;
    return semana % intervalo === 0 && (repeticiones === null || semana / intervalo < repeticiones);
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
    pool: Pick<Pool, 'query'>, docente: string, estado: 'aceptada' | 'pendiente',
): Promise<DocenteClase[]> {
    const {rows: filasClases} = await pool.query<ClaseRow>(
        `SELECT ${clases.column('id')} AS id, ${clases.column('materia')} AS materia, ` +
        `${clases.column('presencial')} AS presencial, ${clases.column('ubicacion')} AS ubicacion, ` +
        `${clases.column('motivo_cancelacion')} AS "motivoCancelacion" FROM ${clases.table} ` +
        `WHERE ${clases.column('docente')} = $1 AND ${clases.column('estado')} = $2 ` +
        // las solicitudes se muestran recién con el grupo armado
        (estado === 'pendiente' ? `AND ${grupoArmado} ` : '') +
        `ORDER BY ${clases.column('materia')}, ${clases.column('id')}`,
        [docente, estado],
    );
    if (!filasClases.length) return [];

    const ids = filasClases.map(clase => clase.id);
    const [filasParticipantes, filasReglas, filasCancelaciones] = await Promise.all([
        pool.query<ParticipanteRow>(
            `SELECT participante.${participantes.column('clase')} AS clase, ` +
            `participante.${participantes.column('alumno')} AS alumno, usuario.${usuarios.column('nombre')} AS nombre, ` +
            `usuario.${usuarios.column('apellido')} AS apellido, participante.${participantes.column('estado')} AS estado ` +
            `FROM ${participantes.table} AS participante ` +
            `JOIN ${alumnos.table} AS alumno ON ${participantes.joinFk('alumno', 'participante', 'alumno')} ` +
            `JOIN ${usuarios.table} AS usuario ON ${alumnos.joinFk('usuario', 'alumno', 'usuario')} ` +
            `WHERE participante.${participantes.column('clase')} = ANY($1::text[]) ` +
            `AND participante.${participantes.column('estado')} IN ('aceptado', 'pendiente') ` +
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
    const horariosPorClase = new Map<string, DocenteClaseHorario[]>();
    for (const {clase, ...regla} of filasReglas.rows) {
        const lista = horariosPorClase.get(clase) ?? [];
        lista.push({
            ...regla,
            cancelaciones: cancelacionesPorRegla.get(claveRegla(clase, regla.fechaInicio, regla.horaInicio)) ?? [],
        });
        horariosPorClase.set(clase, lista);
    }
    return filasClases.map(clase => ({
        ...clase,
        participantes: participantesPorClase.get(clase.id) ?? [],
        horarios: horariosPorClase.get(clase.id) ?? [],
    }));
}

export function registerDocenteClassesApi(
    app: Express, pool: Pick<Pool, 'query' | 'connect'>, auth: Authentication,
    publish: (name: EntityName) => void = () => {},
): void {
    const router = express.Router();
    router.use(auth.requireUser, auth.requireRol('docente'));
    router.use(express.json({limit: '8kb'}));

    router.get('/', async (_req, res) => {
        res.json({clases: await listarClases(pool, principal(res).id, 'aceptada')} satisfies DocenteClasesResponse);
    });

    router.get('/solicitudes', async (_req, res) => {
        res.json({clases: await listarClases(pool, principal(res).id, 'pendiente')} satisfies DocenteClasesResponse);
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
                /* La clase aceptada la valida el SSOT, como cualquier escritura: una virtual necesita
                   su URL (ubicacionSegunModalidad). Se parte de la fila guardada, con la URL nueva si vino. */
                const campos = (['docente', 'materia', 'presencial', 'ubicacion', 'estado', 'motivo_cancelacion'] as const)
                    .map(campo => clases.column(campo)).join(', ');
                const {rows} = await client.query<Record<string, unknown>>(
                    `SELECT ${campos} FROM ${clases.table} ` +
                    `WHERE ${clases.column('id')} = $1 AND ${clases.column('docente')} = $2 ` +
                    `AND ${clases.column('estado')} = 'pendiente' AND ${grupoArmado} FOR UPDATE`,
                    [clase, docente],
                );
                if (!rows[0]) throw new ApiFailure(409, noDisponible);
                const aceptada = await prepareEntityWrite(claseEntity, {
                    ...rows[0],
                    estado: decision,
                    motivo_cancelacion: null,
                    ...(body['ubicacion'] === undefined ? {} : {ubicacion: body['ubicacion']}),
                }, 'update');
                await client.query(
                    `UPDATE ${clases.table} SET ${clases.column('estado')} = $1, ${clases.column('ubicacion')} = $2, ` +
                    `${clases.column('motivo_cancelacion')} = NULL WHERE ${clases.column('id')} = $3`,
                    [aceptada['estado'], aceptada['ubicacion'], clase],
                );
            } else {
                const result = await client.query(
                    `UPDATE ${clases.table} SET ${clases.column('estado')} = $1, ` +
                    `${clases.column('motivo_cancelacion')} = $2 ` +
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
        res.sendStatus(204);
    });

    router.post('/:clase/cancelaciones', async (req, res) => {
        const clase = leerId(req.params['clase'], 'clase');
        const body = readObject(req.body, ['fecha_inicio', 'hora_inicio', 'fecha', 'motivo']);
        const fechaInicio = leerFecha(body['fecha_inicio'], 'fecha_inicio');
        const horaInicio = leerHora(body['hora_inicio']);
        const fecha = leerFecha(body['fecha'], 'fecha');
        const motivo = leerMotivo(body['motivo'])!;
        const docente = principal(res).id;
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
            await client.query('COMMIT');
            transactionStarted = false;
        } catch (error) {
            if (transactionStarted) await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
        publish('cancelaciones');
        res.sendStatus(204);
    });

    router.put('/:clase/cancelar', async (req, res) => {
        const clase = leerId(req.params['clase'], 'clase');
        const body = readObject(req.body, ['motivo']);
        const motivo = leerMotivo(body['motivo'], true);
        const {rowCount} = await pool.query(
            `UPDATE ${clases.table} SET ${clases.column('estado')} = 'cancelada', ` +
            `${clases.column('motivo_cancelacion')} = $1 ` +
            `WHERE ${clases.column('id')} = $2 AND ${clases.column('docente')} = $3 ` +
            `AND ${clases.column('estado')} = 'aceptada'`,
            [motivo, clase, principal(res).id],
        );
        if (rowCount !== 1) throw new ApiFailure(409, 'La clase ya no está aceptada o no pertenece a tu perfil.');
        publish('clases');
        res.sendStatus(204);
    });

    router.use(apiErrorHandler);
    app.use('/api/docentes/clases', router);
}
