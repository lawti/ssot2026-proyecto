import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import {createAuthentication} from '../dist/backend/auth.js';
import {registerAvisosClasesApi} from '../dist/backend/avisos-clases.js';
import {contenidoAvisoClase, textoAvisoClase} from '../dist/frontend/clases-alumno.js';

const secret = 'test-only-signing-key-with-at-least-32-bytes';
const user = {id: 'alumno-1', usuario: 'ana', rol: 'alumno', version_sesion: 'v1'};

async function start(t, responder) {
    const calls = [];
    const pool = {
        query: async (sql, values) => {
            if (sql.includes('FROM "ssot"."usuarios"') && sql.includes('WHERE "id" = $1')) {
                return {rows: [user], rowCount: 1};
            }
            calls.push({sql, values});
            return responder(sql, values);
        },
    };
    const auth = createAuthentication(pool, secret);
    const app = express();
    registerAvisosClasesApi(app, pool, auth);
    const server = await new Promise(resolve => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    t.after(() => new Promise(resolve => server.close(resolve)));
    const {token} = await auth.issueToken(user);
    return {
        calls,
        request: () => fetch(`http://127.0.0.1:${server.address().port}/api/clases/avisos`, {
            headers: {Authorization: `Bearer ${token}`},
        }),
    };
}

const avisoBase = {
    id: 'aviso-1',
    motivo: 'cancelacion',
    clase: 'c1',
    materia: 'Álgebra',
    estadoClase: 'cancelada',
    motivoCancelacion: 'Viaje imprevisto',
    docenteNombre: 'Pía',
    docenteApellido: 'Ríos',
    alumnoUsuario: 'ana',
    alumnoNombre: 'Ana',
    alumnoApellido: 'López',
    paraMi: true,
    desde: null,
    hasta: null,
};

test('class notices select the cancellation reason for full and punctual cancellations', async t => {
    const {calls, request} = await start(t, () => ({rows: [avisoBase], rowCount: 1}));
    const response = await request();
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {avisos: [avisoBase]});
    const [{sql, values}] = calls;
    assert.match(sql, /WHEN aviso\."motivo" = 'cancelacion' THEN clase\."motivo_cancelacion"/);
    assert.match(sql, /WHEN aviso\."motivo" = 'cancelacion_puntual' THEN \(SELECT cancelacion\."motivo" FROM "ssot"\."cancelaciones"/);
    assert.match(sql, /AS "motivoCancelacion"/);
    assert.deepEqual(values, ['alumno-1', 200]);
});

test('cancellation notice text includes the cancellation reason when present', () => {
    assert.equal(
        textoAvisoClase(avisoBase, false),
        'Pía Ríos canceló la clase de Álgebra con Pía Ríos.\nMotivo: Viaje imprevisto',
    );
    assert.equal(
        textoAvisoClase({
            ...avisoBase,
            motivo: 'cancelacion_puntual',
            estadoClase: 'aceptada',
            motivoCancelacion: 'Feriado nacional',
            desde: '2026-12-16',
            hasta: '2026-12-16',
        }, false),
        'Se canceló una fecha de la clase de Álgebra con Pía Ríos el miércoles, 16 de diciembre de 2026.\nMotivo: Feriado nacional',
    );
    assert.equal(
        textoAvisoClase({...avisoBase, motivoCancelacion: null}, false),
        'Pía Ríos canceló la clase de Álgebra con Pía Ríos.',
    );
    assert.equal(
        textoAvisoClase({...avisoBase, motivoCancelacion: '   '}, false),
        'Pía Ríos canceló la clase de Álgebra con Pía Ríos.',
    );
});

test('cancellation notice renders the reason on a new line with bold label and italic text', () => {
    const previousDocument = globalThis.document;
    globalThis.document = {
        createElement: tag => ({tagName: tag.toUpperCase(), textContent: ''}),
    };
    try {
        assert.deepEqual(contenidoAvisoClase(avisoBase, false), [
            'Pía Ríos canceló la clase de Álgebra con Pía Ríos.',
            {tagName: 'BR', textContent: ''},
            {tagName: 'STRONG', textContent: 'Motivo'},
            ': ',
            {tagName: 'EM', textContent: 'Viaje imprevisto'},
        ]);
        assert.deepEqual(contenidoAvisoClase({
            ...avisoBase,
            motivo: 'cancelacion_puntual',
            estadoClase: 'aceptada',
            motivoCancelacion: 'Feriado nacional',
            desde: '2026-12-16',
            hasta: '2026-12-16',
        }, false), [
            'Se canceló una fecha de la clase de Álgebra con Pía Ríos el miércoles, 16 de diciembre de 2026.',
            {tagName: 'BR', textContent: ''},
            {tagName: 'STRONG', textContent: 'Motivo'},
            ': ',
            {tagName: 'EM', textContent: 'Feriado nacional'},
        ]);
        assert.deepEqual(contenidoAvisoClase({...avisoBase, motivoCancelacion: null}, false), [
            'Pía Ríos canceló la clase de Álgebra con Pía Ríos.',
        ]);
    } finally {
        globalThis.document = previousDocument;
    }
});
