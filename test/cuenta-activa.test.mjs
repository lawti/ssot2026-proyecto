/* La regla de cuenta activa vive en un solo lugar (src/backend/cuenta-activa.ts). Si una consulta la
   vuelve a escribir a mano, este test lo marca: una copia es la que después alguien se olvida. */
import assert from 'node:assert/strict';
import test from 'node:test';
import {readdir, readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {cuentaActiva, sqlCuentaActiva} from '../dist/backend/cuenta-activa.js';

test('the active-account rule reads the SSOT field', () => {
    assert.equal(sqlCuentaActiva('usuario'), 'usuario."eliminada" IS NOT TRUE');
    assert.equal(sqlCuentaActiva(), '"eliminada" IS NOT TRUE');
    assert.equal(cuentaActiva({eliminada: null}), true);
    assert.equal(cuentaActiva({eliminada: false}), true);
    assert.equal(cuentaActiva({eliminada: true}), false);
});

test('no backend module writes the active-account rule by hand', async () => {
    const carpeta = 'src/backend';
    const copias = [];
    for (const archivo of await readdir(carpeta)) {
        if (!archivo.endsWith('.ts') || archivo === 'cuenta-activa.ts') continue;
        const texto = await readFile(join(carpeta, archivo), 'utf8');
        texto.split('\n').forEach((linea, indice) => {
            if (/column\('eliminada'\)\}\s*IS NOT TRUE|\.eliminada\b(?!')/.test(linea)) copias.push(`${archivo}:${indice + 1}`);
        });
    }
    assert.deepEqual(copias, [], 'usá sqlCuentaActiva / cuentaActiva de cuenta-activa.ts');
});
