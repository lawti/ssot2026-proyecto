/* El calendario de "Mis clases" (issue #34): qué cae en cada semana. src/frontend/calendario-clases.ts */
import assert from 'node:assert/strict';
import test from 'node:test';
import {agruparSolapados, categoriaDe, categoriaDeGrupo, eventosDeLaSemana, franjaVisible, invitadosSinResponder, lineasQueEntran, lunesDe} from '../dist/frontend/calendario-clases.js';

const clase = (id, estado, horarios) => ({
    id, estado, materia: `Materia ${id}`, docenteUsuario: 'pia', docenteNombre: 'Pía', docenteApellido: 'Ríos',
    presencial: false, ubicacion: null, motivoCancelacion: null, companeros: [],
    horarios: horarios.map(horario => ({horaFin: '19:00:00', intervalo: 1, repeticiones: null, cancelaciones: [], ausencias: [], ...horario})),
});

test('the week starts on monday', () => {
    assert.equal(lunesDe('2026-12-07'), '2026-12-07'); // lunes
    assert.equal(lunesDe('2026-12-13'), '2026-12-07'); // domingo
    assert.equal(lunesDe('2026-12-09'), '2026-12-07');
});

test('accepted classes and pending requests appear on their day; closed ones do not', () => {
    const eventos = eventosDeLaSemana([
        clase('a', 'aceptada', [{fechaInicio: '2026-11-30', horaInicio: '18:00:00'}]),        // lunes, todas las semanas
        clase('p', 'pendiente', [{fechaInicio: '2026-12-10', horaInicio: '10:00:00', horaFin: '11:30:00'}]), // jueves
        clase('c', 'cancelada', [{fechaInicio: '2026-12-08', horaInicio: '18:00:00'}]),
        clase('t', 'cerrada', [{fechaInicio: '2026-12-08', horaInicio: '18:00:00'}]),
    ], '2026-12-07');
    assert.deepEqual(eventos.map(({clase, fecha, dia, inicioMinutos, finMinutos, tipo}) => ({clase, fecha, dia, inicioMinutos, finMinutos, tipo})), [
        {clase: 'a', fecha: '2026-12-07', dia: 0, inicioMinutos: 18 * 60, finMinutos: 19 * 60, tipo: 'aceptada'},
        {clase: 'p', fecha: '2026-12-10', dia: 3, inicioMinutos: 10 * 60, finMinutos: 11 * 60 + 30, tipo: 'pendiente'},
    ]);
});

test('frequency, repetitions, cancelled dates and absences shape each week', () => {
    const clases = [
        clase('cada2', 'aceptada', [{fechaInicio: '2026-11-30', horaInicio: '18:00:00', intervalo: 2}]),
        clase('dos', 'aceptada', [{fechaInicio: '2026-11-24', horaInicio: '09:00:00', repeticiones: 2}]),
        clase('martes', 'aceptada', [{fechaInicio: '2026-12-01', horaInicio: '12:00:00', cancelaciones: ['2026-12-08'], ausencias: ['2026-12-15']}]),
    ];
    const semana = lunes => eventosDeLaSemana(clases, lunes).map(({clase, fechaEstado}) => `${clase}:${fechaEstado}`);
    // cada 2 semanas desde el 30/11: no el 7/12, sí el 14/12; "dos" ya terminó (24/11 y 1/12)
    assert.deepEqual(semana('2026-12-07'), ['martes:cancelada']);
    assert.deepEqual(semana('2026-12-14'), ['cada2:normal', 'martes:falta']);
    assert.deepEqual(semana('2026-11-30'), ['cada2:normal', 'dos:normal', 'martes:normal']);
});

test('a shared request waits for the invited friends who have not answered', () => {
    const amigo = (usuario, estado) => ({usuario, nombre: usuario, apellido: 'X', estado});
    const horario = [{fechaInicio: '2026-12-08', horaInicio: '18:00:00'}];
    const esperando = {...clase('e', 'pendiente', horario), companeros: [amigo('ana', 'aceptado'), amigo('beto', 'pendiente')]};
    const armada = {...clase('g', 'pendiente', horario), companeros: [amigo('ana', 'aceptado')]};
    const aceptada = {...clase('k', 'aceptada', horario), companeros: [amigo('beto', 'pendiente')]};
    assert.deepEqual(invitadosSinResponder(esperando).map(companero => companero.usuario), ['beto']);
    assert.deepEqual(invitadosSinResponder(armada), []);
    assert.deepEqual(invitadosSinResponder(aceptada), []); // una clase aceptada ya no espera a nadie
    assert.deepEqual(eventosDeLaSemana([esperando, armada, aceptada], '2026-12-07')
        .map(({clase, esperandoAmigos}) => [clase, esperandoAmigos]).sort(), [['e', true], ['g', false], ['k', false]]);
});

test('overlapping events on the same day go side by side', () => {
    const eventos = eventosDeLaSemana([
        clase('x', 'aceptada', [{fechaInicio: '2026-12-07', horaInicio: '18:00:00', horaFin: '19:00:00'}]),
        clase('y', 'pendiente', [{fechaInicio: '2026-12-07', horaInicio: '18:30:00', horaFin: '19:30:00'}]),
        clase('z', 'pendiente', [{fechaInicio: '2026-12-07', horaInicio: '19:30:00', horaFin: '20:00:00'}]),
    ], '2026-12-07');
    assert.deepEqual(eventos.map(({clase, carril, carriles}) => [clase, carril, carriles]), [['x', 0, 2], ['y', 1, 2], ['z', 0, 1]]);
});

test('the grid shows an hour of margin and at least six hours, inside the day', () => {
    const franja = (...horas) => franjaVisible(horas.map(([inicio, fin]) => ({inicioMinutos: inicio * 60, finMinutos: fin * 60})));
    assert.deepEqual(franjaVisible([]), {desde: 8 * 60, hasta: 20 * 60});
    assert.deepEqual(franja([18, 19]), {desde: 15 * 60, hasta: 21 * 60});         // una sola clase: seis horas alrededor
    assert.deepEqual(franja([9, 10], [17, 18.5]), {desde: 8 * 60, hasta: 20 * 60}); // margen de una hora, redondeado
    assert.deepEqual(franja([0.5, 1.5]), {desde: 0, hasta: 6 * 60});              // no empieza antes de las 0
    assert.deepEqual(franja([22.5, 23.5]), {desde: 18 * 60, hasta: 24 * 60});     // ni termina después de las 24
});

test('short events keep fewer lines instead of being cut', () => {
    assert.equal(lineasQueEntran(60), 4);  // materia (hasta dos líneas), horario, docente
    assert.equal(lineasQueEntran(45), 3);
    assert.equal(lineasQueEntran(30), 2);  // materia y horario
    assert.equal(lineasQueEntran(15), 1);  // "hora materia"
});

test('classes that overlap are grouped into one block; touching ones are not', () => {
    const ev = (id, inicio, fin) => ({id, inicioMinutos: inicio * 60, finMinutos: fin * 60});
    const grupos = eventos => agruparSolapados(eventos).map(grupo => grupo.map(evento => evento.id).join('+'));
    assert.deepEqual(grupos([ev('a', 10, 11), ev('b', 10, 11)]), ['a+b']);
    assert.deepEqual(grupos([ev('a', 10, 11), ev('b', 11, 12)]), ['a', 'b']);                       // se tocan, no se pisan
    assert.deepEqual(grupos([ev('c', 12, 13), ev('a', 9, 10.5), ev('b', 10, 11)]), ['a+b', 'c']);    // en orden
    assert.deepEqual(grupos([ev('a', 9, 12), ev('b', 9.5, 10), ev('c', 11, 13)]), ['a+b+c']);        // encadenadas
    assert.deepEqual(grupos([]), []);
});

test('each event gets a category: overlapping classes the student attends are a conflict', () => {
    const eventos = eventosDeLaSemana([
        clase('ok', 'aceptada', [{fechaInicio: '2026-12-07', horaInicio: '10:00:00', horaFin: '11:00:00'}]),
        clase('x', 'aceptada', [{fechaInicio: '2026-12-07', horaInicio: '18:00:00', horaFin: '19:00:00'}]),
        clase('y', 'pendiente', [{fechaInicio: '2026-12-07', horaInicio: '18:30:00', horaFin: '19:30:00'}]),
        clase('espera', 'pendiente', [{fechaInicio: '2026-12-08', horaInicio: '18:00:00'}]),
        // se pisa con "espera", pero ese día falta: no hay conflicto
        clase('falto', 'aceptada', [{fechaInicio: '2026-12-08', horaInicio: '18:30:00', ausencias: ['2026-12-08']}]),
        clase('cancel', 'aceptada', [{fechaInicio: '2026-12-09', horaInicio: '18:00:00', cancelaciones: ['2026-12-09']}]),
    ], '2026-12-07');
    assert.deepEqual(Object.fromEntries(eventos.map(evento => [evento.clase, categoriaDe(evento)])), {
        ok: 'aceptada', x: 'conflicto', y: 'conflicto', espera: 'esperando', falto: 'falta', cancel: 'cancelada',
    });
    assert.equal(categoriaDeGrupo(eventos.filter(evento => ['x', 'y'].includes(evento.clase))), 'conflicto');
    assert.equal(categoriaDeGrupo(eventos.filter(evento => ['espera', 'falto'].includes(evento.clase))), 'esperando');
});
