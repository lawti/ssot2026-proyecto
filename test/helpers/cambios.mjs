/* Lo que cambiarFilas (entity-write.ts) le manda a la base, para los tests que la simulan. Primero
   bloquea y lee las filas enteras que cumplen la condición; después escribe cada una, con su clave
   y repitiendo la condición. Acá se reconocen esas dos sentencias y la escritura se devuelve como
   {tabla, cambios, clave}, que se lee mejor que los parámetros sueltos. */

const lectura = /^SELECT to_jsonb\((\w+)\) AS fila FROM "ssot"\."(\w+)" AS \1 WHERE /;
const escritura = /^UPDATE "ssot"\."(\w+)" AS (\w+) SET (.*?) WHERE (.*)$/s;

/** La tabla que cambiarFilas lee para cambiar, o null si la sentencia no es esa lectura. */
export function lecturaParaCambiar(sql) {
    return lectura.exec(sql)?.[2] ?? null;
}

/** La escritura de una fila por cambiarFilas: qué tabla, qué campos con qué valores y de qué fila. */
export function escrituraDeCambio(sql, values) {
    const match = escritura.exec(sql);
    if (!match) return null;
    const [, tabla, alias, asignaciones, condicion] = match;
    const valor = numero => values[Number(numero) - 1];
    const cambios = Object.fromEntries([...asignaciones.matchAll(/"(\w+)" = \$(\d+)/g)].map(([, campo, n]) => [campo, valor(n)]));
    // la clave va primero; después, entre paréntesis, la condición repetida
    const enLaClave = condicion.slice(0, condicion.indexOf(' AND ('));
    const clave = Object.fromEntries([...enLaClave.matchAll(new RegExp(`${alias}\\."(\\w+)" = \\$(\\d+)`, 'g'))]
        .map(([, campo, n]) => [campo, valor(n)]));
    return {tabla, cambios, clave};
}

/** Responde por un mock a las dos sentencias de cambiarFilas, o devuelve null si es otra. `filas`
    dice qué filas enteras hay para cada tabla (una lista, o una función de los parámetros), y lo
    que se escribe se agrega a `escritos`. */
export function responderCambio(sql, values, {filas = {}, escritos = [], rowCount = 1} = {}) {
    const tabla = lecturaParaCambiar(sql);
    if (tabla) {
        const lista = typeof filas[tabla] === 'function' ? filas[tabla](values) : filas[tabla] ?? [];
        return {rows: lista.map(fila => ({fila: structuredClone(fila)})), rowCount: lista.length};
    }
    const cambio = escrituraDeCambio(sql, values);
    if (!cambio) return null;
    escritos.push(cambio);
    return {rows: [], rowCount: typeof rowCount === 'function' ? rowCount(cambio) : rowCount};
}

const instante = '2026-11-01T12:00:00.000Z';

/** Filas enteras y válidas para el SSOT, para que las lea cambiarFilas; se ajusta lo que importa. */
export const filaCompleta = {
    clases: (cambios = {}) => ({id: 'c1', docente: 'docente-1', materia: 'Álgebra', presencial: false, ubicacion: null,
        estado: 'pendiente', motivo_cancelacion: null, causa_cierre: null, ...cambios}),
    participantes: (cambios = {}) => ({clase: 'c1', alumno: 'a1', estado: 'aceptado', ...cambios}),
    amistades: (cambios = {}) => ({alumno_a: 'a', alumno_b: 'b', enviada_por: 'a', estado: 'pendiente', creada: instante,
        respuesta_vista: null, ...cambios}),
    solicitantes: (cambios = {}) => ({solicitud: 's1', docente: 'docente-1', estado: 'activo', ...cambios}),
    solicitudes: (cambios = {}) => ({id: 's1', materia: 'Astronomía', estado: 'abierta', creada: instante, fecha_cierre: null,
        ...cambios}),
    avisos: (cambios = {}) => ({id: 'v1', usuario: 'u1', clase: 'c1', alumno: 'a1', motivo: 'baja', desde: null, hasta: null,
        creado: instante, visto: null, ...cambios}),
};
