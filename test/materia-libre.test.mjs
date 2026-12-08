import assert from 'node:assert/strict';
import test from 'node:test';
import * as front from '../dist/frontend/materia-libre.js';
import {filasDelSistema, materiaLibre} from '../dist/backend/system.js';

// el navegador no importa el back: su nombre de la materia especial tiene que ser el del SSOT
test('the browser names the special materia like the SSOT, and it is a system row', () => {
    assert.equal(front.materiaLibre, materiaLibre);
    assert.deepEqual(filasDelSistema.materias, [{materia: materiaLibre}]);
});

test('Libre is shown apart: with its note and at the end', () => {
    assert.equal(front.nombreMateria(materiaLibre), 'Libre (tema a convenir)');
    assert.equal(front.nombreMateria('Álgebra'), 'Álgebra');
    assert.deepEqual(front.ordenarMaterias([materiaLibre, 'Física', 'Álgebra']), ['Física', 'Álgebra', materiaLibre]);
});
