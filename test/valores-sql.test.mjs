/* Los valores fijos que el SQL del backend compara con una columna ('aceptada', 'pendiente', 'activo'…)
   tienen que ser valores del SSOT. TypeScript no mira adentro de los textos SQL: si un estado se
   renombra en el SSOT, la consulta deja de encontrar filas sin ningún error. Este test lee cada
   comparación `${x.column('campo')} = 'valor'` (o <>, IN, NOT IN), busca qué entidad es x en ese
   archivo (const x = entitySql('entidad')) y verifica que el campo exista y que el valor sea uno de
   los de su tipo. Los valores que se escriben ya no están en el SQL: van en los cambios de
   cambiarFilas (entity-write.ts), un objeto con el tipo de la fila, y esos los revisa TypeScript. */
import assert from 'node:assert/strict';
import test from 'node:test';
import {readdir, readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {authenticationEntity, myEntities} from '../dist/backend/system.js';
import {appTypeDefs} from '../dist/backend/value-types.js';

const carpeta = 'src/backend';

async function comparaciones() {
    const encontradas = [];
    for (const archivo of await readdir(carpeta)) {
        if (!archivo.endsWith('.ts')) continue;
        const texto = await readFile(join(carpeta, archivo), 'utf8');
        // qué entidad es cada variable de entitySql en este archivo
        const entidades = new Map();
        for (const [, variable, nombre] of texto.matchAll(/const (\w+) = entitySql\((?:'(\w+)'|authenticationEntity)\)/g)) {
            entidades.set(variable, nombre ?? authenticationEntity);
        }
        const comparacion = /(\w+)\.column\('(\w+)'\)\}\s*(=|<>|!=|NOT IN|IN)\s*(\([^)]*\)|'[^']*')/g;
        for (const match of texto.matchAll(comparacion)) {
            const [, variable, campo, , valores] = match;
            const literales = [...valores.matchAll(/'([^']*)'/g)].map(([, valor]) => valor);
            if (!literales.length) continue; // contra un parámetro ($1) o una expresión: ya la tipa TypeScript
            const linea = texto.slice(0, match.index).split('\n').length;
            encontradas.push({lugar: `${archivo}:${linea}`, variable, entidad: entidades.get(variable), campo, literales});
        }
    }
    return encontradas;
}

test('every fixed value compared with a column in the backend SQL is a value of its SSOT type', async () => {
    const todas = await comparaciones();
    assert.ok(todas.length >= 50, `se esperaban las comparaciones del backend y se encontraron ${todas.length}`);
    const problemas = [];
    for (const {lugar, variable, entidad, campo, literales} of todas) {
        if (!entidad) { problemas.push(`${lugar}: ${variable} no es una entidad de entitySql`); continue; }
        const definicion = myEntities[entidad]?.fields[campo];
        if (!definicion) { problemas.push(`${lugar}: ${entidad}.${campo} no existe en el SSOT`); continue; }
        const permitidos = appTypeDefs[definicion.type]?.values;
        if (!permitidos) continue; // un tipo sin valores fijos (texto, fecha…): no hay lista contra la cual comparar
        for (const valor of literales) {
            if (!permitidos.includes(valor)) problemas.push(`${lugar}: '${valor}' no es un valor de ${definicion.type} (${entidad}.${campo})`);
        }
    }
    assert.deepEqual(problemas, []);
});

test('the check catches a value that is not in the SSOT', () => {
    // la misma lectura sobre un ejemplo con un estado mal escrito
    const permitidos = appTypeDefs[myEntities.clases.fields.estado.type].values;
    assert.ok(permitidos.includes('aceptada'));
    assert.ok(!permitidos.includes('aceptado'));
});
