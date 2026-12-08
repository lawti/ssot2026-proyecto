/* Las fechas de los horarios de una clase en el front, en un solo lugar. El backend tiene su
   versión con Temporal (src/backend/ocurrencias.ts); acá alcanza con fechas YYYY-MM-DD. */

const diaMs = 86_400_000;

type Horario = {fechaInicio: string; intervalo: number; repeticiones: number | null};

/** Hoy como YYYY-MM-DD, en la fecha local de quien usa la página (no la de UTC). */
export function hoy(): string {
    const ahora = new Date();
    return new Date(Date.UTC(ahora.getFullYear(), ahora.getMonth(), ahora.getDate())).toISOString().slice(0, 10);
}

/** La fecha `dias` días después de `fecha`. */
export function sumarDias(fecha: string, dias: number): string {
    return new Date(Date.parse(`${fecha}T00:00:00Z`) + dias * diaMs).toISOString().slice(0, 10);
}

/** Las próximas `cantidad` fechas del horario desde `desde` (inclusive), sin mirar cancelaciones. */
export function proximasFechas(horario: Horario, desde: string, cantidad: number): string[] {
    const inicio = Date.parse(`${horario.fechaInicio}T00:00:00Z`);
    const paso = horario.intervalo * 7 * diaMs;
    let indice = Math.max(0, Math.ceil((Date.parse(`${desde}T00:00:00Z`) - inicio) / paso));
    const fechas: string[] = [];
    while (fechas.length < cantidad && (horario.repeticiones === null || indice < horario.repeticiones)) {
        fechas.push(new Date(inicio + indice * paso).toISOString().slice(0, 10));
        indice++;
    }
    return fechas;
}

/** La primera fecha del horario desde `desde` que no está en `salteadas` (canceladas, o a las que
    el alumno falta), o null si ya no le quedan. Alcanza con mirar una fecha más que las salteadas. */
export function proximaFecha(horario: Horario, desde: string, salteadas: ReadonlySet<string>): string | null {
    return proximasFechas(horario, desde, salteadas.size + 1).find(fecha => !salteadas.has(fecha)) ?? null;
}

/** Si `fecha` es una de las fechas del horario: la primera desde ese día es ella misma. */
export function esFechaDelHorario(horario: Horario, fecha: string): boolean {
    return proximasFechas(horario, fecha, 1)[0] === fecha;
}
