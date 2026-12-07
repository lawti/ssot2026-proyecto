import {Temporal} from '@js-temporal/polyfill';

export type ReglaOcurrencias = {
    fechaInicio: string;
    intervalo: number;
    repeticiones: number | null;
};

export function ocurrenciasEntre(
    regla: ReglaOcurrencias,
    desde: Temporal.PlainDate,
    hasta: Temporal.PlainDate,
): string[] {
    const inicio = Temporal.PlainDate.from(regla.fechaInicio);
    const paso = regla.intervalo * 7;
    const diasHastaDesde = inicio.until(desde, {largestUnit: 'days'}).days;
    const indiceInicial = Math.max(0, Math.ceil(diasHastaDesde / paso));
    const fechas: string[] = [];

    for (let indice = indiceInicial;; indice++) {
        if (regla.repeticiones !== null && indice >= regla.repeticiones) break;
        const fecha = inicio.add({days: indice * paso});
        if (Temporal.PlainDate.compare(fecha, hasta) > 0) break;
        if (Temporal.PlainDate.compare(fecha, desde) >= 0) fechas.push(fecha.toString());
    }

    return fechas;
}

export function ocurrenciaValida(
    regla: ReglaOcurrencias,
    fecha: Temporal.PlainDate,
): boolean {
    return ocurrenciasEntre(regla, fecha, fecha).includes(fecha.toString());
}

export function ultimaOcurrencia(regla: ReglaOcurrencias): string | null {
    if (regla.repeticiones === null) return null;
    if (regla.repeticiones < 1) return null;
    const inicio = Temporal.PlainDate.from(regla.fechaInicio);
    return inicio.add({days: (regla.repeticiones - 1) * regla.intervalo * 7}).toString();
}

/** Si a la clase le queda alguna fecha sin cancelar desde `desde` (inclusive), en cualquiera de sus
    reglas. Una regla sin fin siempre tiene. Sin fechas por delante, la clase terminó. */
export function quedanFechasDesde(
    reglas: readonly (ReglaOcurrencias & {cancelaciones: readonly string[]})[],
    desde: Temporal.PlainDate,
): boolean {
    return reglas.some(regla => {
        if (regla.repeticiones === null) return true;
        const ultima = ultimaOcurrencia(regla);
        if (ultima === null) return false;
        const canceladas = new Set(regla.cancelaciones);
        return ocurrenciasEntre(regla, desde, Temporal.PlainDate.from(ultima)).some(fecha => !canceladas.has(fecha));
    });
}
