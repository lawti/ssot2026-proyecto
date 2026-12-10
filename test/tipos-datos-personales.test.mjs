/* Los datos personales con forma propia, en el SSOT: el email es del tipo email, la descripción del
   docente es textoLargo, y la fecha de nacimiento no puede ser posterior a hoy (fechaNacimientoPasada).
   Se prueban por donde pasan todas las escrituras: prepareEntityWrite, el mismo camino que el
   registro, Mis datos y la planilla. */
import assert from 'node:assert/strict';
import test from 'node:test';
import {completeEntity} from 'system-definition';
import {myContext, myEntities} from '../dist/backend/system.js';
import {appTypeBehaviours} from '../dist/backend/value-types.js';
import {prepareEntityWrite} from '../dist/backend/entity-write.js';

const usuarios = completeEntity(myContext, myEntities.usuarios);
const alta = cambios => prepareEntityWrite(usuarios, {
    usuario: 'ana.gomez', nombre: 'Ana', apellido: 'Gómez', email: null, telefono: null,
    fecha_nacimiento: null, rol: 'alumno', contrasena: 'una-contrasena-larga', ...cambios,
}, 'create');
const campoConProblema = async promesa => {
    try { await promesa; } catch (error) { return error.problems?.map(problem => [problem.field, problem.messageKey]); }
    return [];
};

test('the SSOT gives email and the teacher description their own types', () => {
    assert.equal(myEntities.usuarios.fields.email.type, 'email');
    assert.equal(myEntities.docentes.fields.descripcion.type, 'textoLargo');
});

test('an email needs the shape name@domain.tld', async () => {
    for (const valido of ['ana@ejemplo.com', 'a.b+c@sub.dominio.com.ar']) assert.equal(appTypeBehaviours.email.check(valido), true, valido);
    for (const invalido of ['no-es-un-email', 'ana@', '@ejemplo.com', 'ana @ejemplo.com', 'ana@ejemplo', '']) {
        assert.equal(appTypeBehaviours.email.check(invalido), false, invalido);
    }
    assert.deepEqual(await campoConProblema(alta({email: 'ana@ejemplo.com'})), []);
    assert.deepEqual(await campoConProblema(alta({email: 'no-es-un-email'})), [['email', 'field.notOfItsType']]);
});

test('nobody is born in the future', async () => {
    const enDias = dias => new Date(Date.now() + dias * 86_400_000).toISOString().slice(0, 10);
    assert.deepEqual(await campoConProblema(alta({fecha_nacimiento: '2001-05-04'})), []);
    assert.deepEqual(await campoConProblema(alta({fecha_nacimiento: enDias(-2)})), []);
    assert.deepEqual(await campoConProblema(alta({fecha_nacimiento: enDias(3)})), [['fecha_nacimiento', 'usuario.fechaNacimientoFutura']]);
});
