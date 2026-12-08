/* Los avisos de las acciones se borran solos (issue #30): src/frontend/mensajes-temporales.ts,
   con un temporizador simulado. */
import assert from 'node:assert/strict';
import test from 'node:test';
import {crearBorradoTemporal, segundosVisibles} from '../dist/frontend/mensajes-temporales.js';

function temporizadorSimulado() {
    let siguiente = 0;
    const pendientes = new Map();
    return {
        esperar(accion, ms) { pendientes.set(++siguiente, {accion, ms}); return siguiente; },
        cancelar(id) { pendientes.delete(id); },
        pendientes,
        cumplir() { const todos = [...pendientes.values()]; pendientes.clear(); todos.forEach(({accion}) => accion()); },
    };
}

test('an action message disappears after the visible time', () => {
    const reloj = temporizadorSimulado();
    const programar = crearBorradoTemporal(reloj);
    const aviso = {textContent: 'Le enviaste una solicitud a Ana.'};
    programar(aviso);
    assert.deepEqual([...reloj.pendientes.values()].map(({ms}) => ms), [segundosVisibles * 1000]);
    reloj.cumplir();
    assert.equal(aviso.textContent, '');
});

test('progress messages and empty texts are not scheduled', () => {
    const reloj = temporizadorSimulado();
    const programar = crearBorradoTemporal(reloj);
    for (const textContent of ['Guardando…', '', '   ', null]) programar({textContent});
    assert.equal(reloj.pendientes.size, 0);
});

test('a new message restarts the count, and a changed text is not erased by an old timer', () => {
    const reloj = temporizadorSimulado();
    const programar = crearBorradoTemporal(reloj);
    const aviso = {textContent: 'Guardado'};
    programar(aviso);
    aviso.textContent = 'Fila agregada correctamente.';
    programar(aviso);
    assert.equal(reloj.pendientes.size, 1, 'the first timer was cancelled');
    // si alguien cambió el texto sin avisar, el temporizador viejo no lo borra
    aviso.textContent = 'Otro mensaje';
    reloj.cumplir();
    assert.equal(aviso.textContent, 'Otro mensaje');
});

test('going back to a progress message cancels the pending erase', () => {
    const reloj = temporizadorSimulado();
    const programar = crearBorradoTemporal(reloj);
    const aviso = {textContent: 'Rechazaste la solicitud.'};
    programar(aviso);
    aviso.textContent = 'Guardando tu respuesta…';
    programar(aviso);
    assert.equal(reloj.pendientes.size, 0);
});
