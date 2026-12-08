import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp, writeFile, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {withTestDatabase} from './helpers/database.mjs';
import {loadTabData} from '../dist/backend/tab-data.js';

/* Por .tab se carga lo que tiene clave natural: los ids de usuarios, clases o solicitudes los genera
   el servidor, así que un archivo no puede referirlos. La docente del caso de fks se crea antes. */
test('tab-plus imports use SSOT types, FK order and atomic app-user writes', async () => {
    await withTestDatabase(async ({pool}) => {
        assert.equal(await loadTabData(pool, 'examples/data'), 9);
        assert.ok((await pool.query("SELECT 1 FROM ssot.materias WHERE materia = 'Análisis matemático'")).rowCount);
        const materias = async () => (await pool.query('SELECT materia FROM ssot.materias ORDER BY materia')).rows;
        const before = await materias();
        await assert.rejects(loadTabData(pool, 'examples/data'), {code: '23505'});
        assert.deepEqual(await materias(), before);

        await pool.query(
            `INSERT INTO ssot.usuarios (id, usuario, nombre, apellido, rol, contrasena_hash, recuperacion_hashes, version_sesion) ` +
            `VALUES ('d1', 'pia.rios', 'Pía', 'Ríos', 'docente', 'hash', '[]', 'v')`,
        );
        await pool.query("INSERT INTO ssot.docentes (id, rol, disponibilidad, descripcion, direccion) VALUES ('d1', 'docente', NULL, NULL, NULL)");
        const directory = await mkdtemp(join(tmpdir(), 'ssot-tab-'));
        try {
            // materias se carga antes que dictados (orden de fks); si un dictado falla, la materia nueva tampoco queda
            await writeFile(join(directory, 'materias.tab'), 'materia\nGeografía\n');
            await writeFile(join(directory, 'dictados.tab'), 'docente|materia\nd1|Inexistente\n');
            await assert.rejects(loadTabData(pool, directory), {code: '23503'});
            assert.deepEqual(await materias(), before);
            await writeFile(join(directory, 'dictados.tab'), 'docente|materia\nd1|Geografía\n');
            assert.equal(await loadTabData(pool, directory), 2);
            assert.deepEqual((await pool.query('SELECT docente, materia FROM ssot.dictados')).rows, [{docente: 'd1', materia: 'Geografía'}]);
            await rm(join(directory, 'dictados.tab'));

            // los valores se leen con los tipos del SSOT, y las columnas son las de creación de la API
            await writeFile(join(directory, 'materias.tab'), 'materia\n');
            await writeFile(join(directory, 'amistades.tab'), 'alumno_a|alumno_b|enviada_por|estado\na1|a2|a1|no-existe\n');
            await assert.rejects(loadTabData(pool, directory), /valor inválido/);
            await rm(join(directory, 'amistades.tab'));
            await writeFile(join(directory, 'materias.tab'), 'materia|secret\nBad|x\n');
            await assert.rejects(loadTabData(pool, directory), /columnas/);
            await writeFile(join(directory, 'planes.tab'), 'plan|descripcion\n1|Plan viejo\n');
            await assert.rejects(loadTabData(pool, directory), /planilla desconocida/);
        } finally {
            // Exact temporary directory created by this test; no repository or DB data removed.
            await rm(directory, {recursive: true, force: true});
        }
    });
});
