/* cambiarFilas (entity-write.ts): un cambio sobre filas que ya existen pasa por el SSOT como
   cualquier escritura. Se valida la fila entera, así que un cambio de estado que rompe una regla de
   fila no se escribe. */
import assert from 'node:assert/strict';
import test from 'node:test';
import {cambiarFilas} from '../dist/backend/entity-write.js';
import {filaCompleta, responderCambio} from './helpers/cambios.mjs';

function base(filas) {
    const statements = [];
    const escritos = [];
    const db = {query: async (sql, values) => {
        statements.push({sql, values});
        return responderCambio(sql, values, {filas, escritos}) ?? (() => { throw new Error(`Consulta inesperada: ${sql}`); })();
    }};
    return {db, statements, escritos};
}

const aceptada = filaCompleta.clases({estado: 'aceptada', ubicacion: 'https://meet.ejemplo.com/c1'});

test('the locked rows are validated whole and only the changed fields are written, repeating the condition', async () => {
    const {db, statements, escritos} = base({clases: [aceptada]});
    const cambiadas = await cambiarFilas(db, 'clases', {donde: 'fila."id" = $1 AND fila."estado" = \'aceptada\'', valores: ['c1']},
        {estado: 'cancelada', motivo_cancelacion: 'Viaje', causa_cierre: 'docente'});
    assert.deepEqual(cambiadas, [{...aceptada, estado: 'cancelada', motivo_cancelacion: 'Viaje', causa_cierre: 'docente'}]);
    const [lectura, escritura] = statements;
    assert.equal(lectura.sql, 'SELECT to_jsonb(fila) AS fila FROM "ssot"."clases" AS fila ' +
        'WHERE fila."id" = $1 AND fila."estado" = \'aceptada\' ORDER BY fila."id" FOR UPDATE OF fila');
    // la clave de la fila, y la condición otra vez: si alguien la cambió en el medio, no se pisa
    assert.equal(escritura.sql, 'UPDATE "ssot"."clases" AS fila SET "estado" = $2, "motivo_cancelacion" = $3, "causa_cierre" = $4 ' +
        'WHERE fila."id" = $5 AND (fila."id" = $1 AND fila."estado" = \'aceptada\')');
    assert.deepEqual(escritos, [{tabla: 'clases', clave: {id: 'c1'},
        cambios: {estado: 'cancelada', motivo_cancelacion: 'Viaje', causa_cierre: 'docente'}}]);
});

test('a state change that breaks a row rule of the SSOT is not written', async () => {
    // cancelada sin causa: lo prohíbe causaSegunEstado
    const sinCausa = base({clases: [aceptada]});
    await assert.rejects(cambiarFilas(sinCausa.db, 'clases', {donde: 'true'}, {estado: 'cancelada'}),
        error => error.status === 400 && error.problems.some(({messageKey}) => messageKey === 'clase.causaSegunEstado'));
    assert.deepEqual(sinCausa.escritos, []);

    // aceptada virtual sin URL: lo prohíbe ubicacionSegunModalidad
    const sinUrl = base({clases: [filaCompleta.clases()]});
    await assert.rejects(cambiarFilas(sinUrl.db, 'clases', {donde: 'true'}, {estado: 'aceptada'}),
        error => error.problems.some(({messageKey}) => messageKey === 'ubicacion.virtualRequiereUrl'));
    assert.deepEqual(sinUrl.escritos, []);

    // un estado que no es del tipo del SSOT
    const inventado = base({participantes: [filaCompleta.participantes()]});
    await assert.rejects(cambiarFilas(inventado.db, 'participantes', {donde: 'true'}, {estado: 'ausente'}),
        error => error.problems.some(({field, messageKey}) => field === 'estado' && messageKey === 'field.notOfItsType'));
    assert.deepEqual(inventado.escritos, []);
});

test('the rules that compare fields see the stored ones too', async () => {
    // una solicitud no se cierra antes de haberse creado (cierrePosterior compara con creada, que no se escribe)
    const {db, escritos} = base({solicitudes: [filaCompleta.solicitudes({creada: '2026-11-01T12:00:00.123456-03:00'})]});
    await assert.rejects(cambiarFilas(db, 'solicitudes', {donde: 'true'}, {estado: 'retirada', fecha_cierre: '2026-11-01T12:00:00.000Z'}),
        error => error.problems.some(({messageKey}) => messageKey === 'solicitud.cierreAnteriorACreacion'));
    assert.deepEqual(escritos, []);
    // el mismo instante con otro desplazamiento no es anterior
    const despues = base({solicitudes: [filaCompleta.solicitudes({creada: '2026-11-01T12:00:00.123456-03:00'})]});
    await cambiarFilas(despues.db, 'solicitudes', {donde: 'true'}, {estado: 'retirada', fecha_cierre: '2026-11-01T15:00:01.000Z'});
    assert.equal(despues.escritos.length, 1);
});

test('a row that someone else changed in between is left out', async () => {
    const statements = [];
    const db = {query: async (sql, values) => {
        statements.push({sql, values});
        if (sql.startsWith('SELECT')) return {rows: [{fila: aceptada}], rowCount: 1};
        return {rows: [], rowCount: 0};
    }};
    const cambiadas = await cambiarFilas(db, 'clases', {donde: 'fila."estado" = \'aceptada\''}, {estado: 'cerrada'});
    assert.deepEqual(cambiadas, []);
    assert.equal(statements.length, 2);
});
